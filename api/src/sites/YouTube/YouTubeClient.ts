import { Constants, Innertube, Log, Platform, type Types, YTNodes } from "youtubei.js";
import { Upstream } from "../../utils/Upstream.js";
import { GetVideoPoToken, GetYouTubeSession } from "./YouTubeSession.js";
import { AttachAuth, SignOut, StartSignIn } from "./YouTubeAuth.js";
import { SabrProbe } from "./SabrStream.js";
import { CookieFetch, CookieHeader, HasYouTubeCookies } from "./YouTubeCookies.js";

/**
 * YouTube přes Innertube (interní API jejich aplikací), stejně jako cobalt.
 *
 * Výchozí klient je TV - ze serveru jako jediný projde. Vrací šifrované odkazy,
 * takže je potřeba player JS; spouští se v kontejneru `potoken`, ne tady.
 * Klient IOS odkazy bez šifry má, ale jen z domácí IP (viz sekce 8 v poznámce).
 *
 * Vracíme obě cesty a extraktor si vybere:
 *  - `hls_manifest_url` - preferovaný, bez bajtového stropu, ale má ho jen
 *    část videí (60fps 4K, staré nahrávky a spousta dalších ho nemají).
 *  - `adaptive_formats` - má je prakticky každé video, jenže googlevideo z nich
 *    bez PO tokenu vydá ~16 MB a pak 403. Ověřeno 2026-09-22: strop neobejdou
 *    menší bloky, `&range=` v URL ani čerstvá Innertube session. Zvedne ho
 *    jedině PO token z YT_SESSION_SERVER (viz YouTubeSession.ts).
 *
 * Pozn.: URL jsou vázané na IP, která si je vyžádala - funguje to jen proto,
 * že data tahá tenhle server, ne prohlížeč.
 */

export type YouTubeError =
    | "youtube_unavailable"
    | "youtube_private"
    | "youtube_age_restricted"
    | "youtube_region_locked"
    | "youtube_live"
    | "youtube_bot_check"
    | "youtube_rate_limited"
    | "youtube_no_streams"
    | "youtube_api_error";

/**
 * Dešifrování URL (klient TV - jediný, co projde s přihlášeným účtem - vrací
 * šifrované `signatureCipher`/`n`). youtubei.js z player JS YouTube vyextrahuje
 * skript a chce ho spustit; to se děje v izolovaném kontejneru `potoken`
 * (`POST /eval`), ne tady - v API by cizí JS viděl secrety z .env.
 */
Platform.shim.eval = async (data: Types.BuildScriptResult) => {
    const server = process.env["YT_SESSION_SERVER"];
    if (!server) throw new Error("Dešifrování YouTube URL potřebuje kontejner potoken (YT_SESSION_SERVER).");
    const res = await Upstream(new URL("/eval", server), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ output: data.output }),
    });
    if (!res.ok) throw new Error(`potoken /eval vrátil ${res.status}`);
    return await res.json() as Record<string, unknown>;
};

// youtubei.js varuje u každého prvku stránky, který ještě nezná (YouTube je mění
// průběžně) a vypíše k tomu celou vygenerovanou třídu - v logu jen šum.
Log.setLevel(Log.Level.ERROR);

/** Klienti, pro které platí přihlášení přes TV kód. */
const TV_CLIENTS = new Set<string>(["TV", "TV_SIMPLY", "TV_EMBEDDED"]);

/** Session Innertube (visitor data, klíče) - založí se jednou a sdílí. */
let innertube: Promise<Innertube> | null = null;

function GetInnertube(): Promise<Innertube> {
    innertube ??= GetYouTubeSession()
        .then(session => Innertube.create({
            // player JS je potřeba k dešifrování URL (klient TV), viz Platform.shim.eval výš
            retrieve_player: true,
            fetch: (input, init) => Upstream(input, init),
            // Bez PO tokenu platí na adaptivních formátech ~16MB strop.
            ...(session ? { po_token: session.poToken, visitor_data: session.visitorData } : {}),
        }))
        /**
         * Přihlášený účet (OAuth2 z TV kódu), pokud je uložený - viz YouTubeAuth.ts.
         * Token z TV kódu platí **jen pro klienty TV**; s IOS/WEB/ANDROID na něj
         * YouTube odpoví chybou z `/youtubei/v1/player` (ověřeno 2026-09-29 testem
         * klientů). Takže se přihlášení přidá jen tehdy, když se tahá přes TV.
         */
        .then(async yt => { if (TV_CLIENTS.has(VideoClient())) await AttachAuth(yt); return yt; })
        .catch(err => {
            // Při neúspěchu zkusit příště znovu, ne si napořád pamatovat chybu
            innertube = null;
            throw err;
        });
    return innertube;
}

/**
 * Session s cookies účtu (klient WEB) - jen pro požadavky s invite kódem.
 * Bez PO tokenu/visitor data z kontejneru potoken: ty patří k anonymní
 * návštěvě, ne k účtu. SABR si token na video bere sám (GetVideoPoToken).
 */
let cookieInnertube: Promise<Innertube> | null = null;
let cookieInnertubeAt = 0;
/** PO token na účet platí hodiny; session (a s ní token) se obnoví po čtvrt hodině jako ostatní. */
const COOKIE_SESSION_MS = 15 * 60_000;

function GetCookieInnertube(): Promise<Innertube> {
    if (cookieInnertube && Date.now() - cookieInnertubeAt > COOKIE_SESSION_MS) cookieInnertube = null;
    if (!cookieInnertube) {
        cookieInnertubeAt = Date.now();
        cookieInnertube = Innertube.create({ retrieve_player: true, cookie: CookieHeader(), fetch: CookieFetch })
            .then(async yt => { await AttachAccountPoToken(yt); return yt; })
            .catch(err => { cookieInnertube = null; throw err; });
    }
    return cookieInnertube;
}

/**
 * Webové klienty (WEB, YTMUSIC = WEB_REMIX) bez PO tokenu v URL (`pot`)
 * googlevideo odmítne (403 → err.youtube_stream_unavailable; 2026-10-06 na
 * YouTube Music s cookies). Přihlášenému účtu musí být token vázaný na účet
 * (`datasyncId` z odpovědi Innertube, jako v yt-dlp), ne na anonymní návštěvu.
 * youtubei.js pak `pot` přidá do každé dešifrované URL sám (Player.decipher).
 */
async function AttachAccountPoToken(yt: Innertube): Promise<void> {
    try {
        const res = await yt.actions.execute("/guide", { client: "WEB" });
        const datasyncId: string | undefined = (res.data as any)?.responseContext?.mainAppWebResponseContext?.datasyncId;
        const accountId = datasyncId?.split("||")[0];
        if (!accountId) {
            console.error("YouTube: odpověď s cookies nemá datasyncId - cookies nejspíš neplatné nebo odhlášené");
            return;
        }
        const token = await GetVideoPoToken(accountId);
        if (!token) return;
        yt.session.po_token = token;
        if (yt.session.player) yt.session.player.po_token = token;
    } catch (err: any) {
        console.error("YouTube: PO token pro účet s cookies selhal:", err?.message ?? err);
    }
}

/** Přihlášení ze správy - kód se objeví v AuthStatus() za pár sekund. */
export async function SignInYouTube(): Promise<void> {
    StartSignIn(await GetInnertube());
}

export async function SignOutYouTube(): Promise<void> {
    await SignOut(await innertube?.catch(() => null) ?? null);
    innertube = null; // další požadavek založí session bez přihlášení
}

/**
 * Klient Innertube pro video. **Výchozí je TV** - na serveru jako jediný projde
 * a odpoví formáty (Honza, 2026-09-29); jeho URL bývají šifrované, dešifrování
 * běží v kontejneru `potoken` (viz `Platform.shim.eval` výš). IOS/ANDROID_VR
 * dávají hotové URL, ale jen z domácí IP. Přepíná se ve správě (`YOUTUBE_CLIENT`)
 * podle testu klientů; neznámá hodnota = TV.
 */
function VideoClient(): Types.InnerTubeClient {
    const wanted = process.env["YOUTUBE_CLIENT"]?.trim().toUpperCase() ?? "";
    return PROBE_CLIENTS.find(c => c === wanted) ?? "TV";
}

/**
 * Diagnostika ze správy (Tool Suite): který klient Innertube projde bot
 * kontrolou z které trasy. Lokálně (domácí IP) YouTube bota neřeší, takže se
 * to dá zjistit jen na serveru. Běží na pozadí - agent Tool Suite čeká na
 * akci jen 5 s; výsledek je v `ProbeResult()`.
 */
const PROBE_CLIENTS: Types.InnerTubeClient[] = ["IOS", "WEB", "MWEB", "ANDROID", "ANDROID_VR", "TV", "TV_SIMPLY", "TV_EMBEDDED", "WEB_EMBEDDED", "YTMUSIC"];
const PROBE_ROUTES: Array<[label: string, proxy: string | undefined]> = [["napřímo", undefined], ["WARP", "http://warp:1080"]];
const PROBE_VIDEO = "jNQXAC9IVRw"; // „Me at the zoo" - existuje odjakživa

let probe: { running: boolean; at: string | null; lines: string[] } = { running: false, at: null, lines: [] };

export function ProbeResult() {
    return probe;
}

export function StartClientProbe(): boolean {
    if (probe.running) return false;
    probe = { running: true, at: null, lines: [] };
    void RunClientProbe().finally(() => {
        probe.running = false;
        probe.at = new Date().toISOString();
    });
    return true;
}

async function RunClientProbe() {
    const session = await GetYouTubeSession().catch(() => null);
    probe.lines.push(`PoToken: ${session ? `ano (${session.poToken.length} znaků)` : "ne"}`);

    for (const [route, proxy] of PROBE_ROUTES) {
      // Přihlášení přes TV kód platí jen pro klienta TV - ostatním klientům
      // YouTube na ten token odpoví chybou. Proto každá trasa třikrát:
      // anonymně (jen PO token), s TV účtem a s cookies (pro WEB).
      for (const mode of ["anonymně", "s TV účtem", "s cookies"] as const) {
        if (mode === "s cookies" && !HasYouTubeCookies()) {
            probe.lines.push(`${route} (s cookies): přeskočeno - cookies nejsou nahrané`);
            continue;
        }
        let yt: Innertube;
        try {
            yt = await Innertube.create({
                retrieve_player: true, // kvůli zkušebnímu dešifrování níž
                // trasa natvrdo pro test - nezávisle na YOUTUBE_PROXY běžícího API
                fetch: (input, init) => fetch(input, { ...init, ...(proxy ? { proxy } : {}), signal: AbortSignal.timeout(15_000) } as RequestInit),
                ...(mode === "s cookies"
                    ? { cookie: CookieHeader() }
                    : session ? { po_token: session.poToken, visitor_data: session.visitorData } : {}),
            });
            if (mode === "s TV účtem") await AttachAuth(yt);
        } catch (err: any) {
            probe.lines.push(`${route} (${mode}): session nejde založit (${err?.message ?? err})`);
            continue;
        }
        if (mode !== "anonymně" && !yt.session.logged_in) {
            probe.lines.push(`${route} (${mode}): přeskočeno - účet není přihlášený`);
            continue;
        }

        for (const client of PROBE_CLIENTS) {
            try {
                const info = await yt.getBasicInfo(PROBE_VIDEO, { client });
                const status = info.playability_status?.status ?? "?";
                if (status !== "OK") {
                    probe.lines.push(`${route} ${client} (${mode}): ${status} - ${info.playability_status?.reason ?? ""}`);
                    continue;
                }
                const formats = (info.streaming_data?.adaptive_formats ?? []) as any[];
                const direct = formats.filter(f => f.url);
                const ciphered = formats.filter(f => !f.url && (f.signature_cipher || f.cipher));
                // bez URL i bez šifry = stream jen přes SABR, to aura neumí
                const none = formats.length - direct.length - ciphered.length;
                const sabr = direct.length === 0 && ciphered.length === 0 && info.streaming_data?.server_abr_streaming_url ? ", jen SABR" : "";
                let line = `${route} ${client} (${mode}): OK (url ${direct.length}, šifrované ${ciphered.length}, bez URL ${none}${sabr}${info.streaming_data?.hls_manifest_url ? ", HLS" : ""})`;

                // Jen SABR - ověřit rovnou, jestli YouTube náš PO token uzná
                if (!direct.length && !ciphered.length && session) {
                    const probeSabr = await SabrFrom(info, yt, client).catch(() => null);
                    // token vázaný na video - session token YouTube pro SABR neuzná
                    const videoToken = await GetVideoPoToken(PROBE_VIDEO).catch(() => null);
                    line += probeSabr && videoToken
                        ? ` → ${await SabrProbe(probeSabr, (info.streaming_data?.adaptive_formats ?? []) as any[], videoToken)}`
                        : " → SABR: chybí adresa, ustreamer config nebo token na video";
                }

                // Zkusit opravdu stáhnout první bajty - dešifrovanou (přes potoken /eval) nebo přímou URL
                const sample = direct[0] ?? ciphered[0];
                if (sample) {
                    try {
                        const url: string = direct[0] ? sample.url : await sample.decipher(yt.session.player);
                        const res = await fetch(url, { headers: { Range: "bytes=0-1" }, ...(proxy ? { proxy } : {}), signal: AbortSignal.timeout(15_000) } as RequestInit);
                        await res.body?.cancel().catch(() => undefined);
                        line += ` → ${direct[0] ? "" : "dešifrováno, "}stažení ${res.status}`;
                    } catch (err: any) {
                        line += ` → stažení selhalo: ${String(err?.message ?? err).slice(0, 60)}`;
                    }
                }
                probe.lines.push(line);
            } catch (err: any) {
                probe.lines.push(`${route} ${client} (${mode}): chyba - ${String(err?.message ?? err).replace(/\s+/g, " ").slice(0, 200)}`);
            }
        }
      }
    }
}

/** watch?v=<id>, youtu.be/<id>, /shorts/<id> -> <id> */
export function ExtractVideoId(url: string): string | null {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split("/").filter(Boolean);
        const id = parsed.hostname.endsWith("youtu.be")
            ? segments[0]
            : segments[0] === "shorts" ? segments[1] : parsed.searchParams.get("v");
        // ID videa je vždy 11 znaků z base64url abecedy
        return id && /^[\w-]{11}$/.test(id) ? id : null;
    } catch {
        return null;
    }
}

/** Důvod nepřehratelnosti -> náš chybový kód. Texty jsou z cobaltu (youtube.js). */
function PlayabilityError(playability: any): YouTubeError {
    const reason: string = playability?.reason ?? "";
    const screenReason: string = playability?.error_screen?.reason?.text ?? "";
    const subreason: string = playability?.error_screen?.subreason?.text ?? "";

    if (reason.endsWith("bot")) return "youtube_bot_check";
    if (playability?.status === "AGE_VERIFICATION_REQUIRED" || reason.endsWith("age") || reason.endsWith("inappropriate for some users.")) return "youtube_age_restricted";
    if (screenReason === "Private video" || reason === "This video is private") return "youtube_private";
    if (reason.endsWith("request limit.")) return "youtube_rate_limited";
    if (subreason.endsWith("in your country")) return "youtube_region_locked";
    return "youtube_unavailable";
}

export interface YouTubeFormat {
    /** `null` u formátů, které jdou jen přes SABR - viz SabrStream.ts. */
    url: string | null;
    itag: number;
    lastModified: string;
    xtags?: string;
    durationMs: number;
    size: number;
    mimeType: string;
    codec: string;
    width: number | null;
    height: number | null;
    bitrate: number;
    /** „1080p Premium" - vyšší bitrate pro účty s Premium (WEB s cookies). */
    premium: boolean;
    /** Jen zvuk: `AUDIO_QUALITY_HIGH` / `_MEDIUM` / `_LOW` - úrovně High/Normal/Low z YouTube Music. */
    audioQuality: string | null;
}

/** Co SABR potřebuje navíc k formátům; platí pro celou player response. */
export interface SabrSession {
    url: string;
    ustreamerConfig: string;
    clientInfo: { clientName: number; clientVersion: string };
}

/** `basic_info` přesně tak, jak ho vrací youtubei.js (videoDetails z YouTube). */
export type YouTubeBasicInfo = Awaited<ReturnType<Innertube["getBasicInfo"]>>["basic_info"];

export interface YouTubeVideoInfo {
    /**
     * Popisné údaje beze změn - názvy polí jsou YouTube/youtubei.js (`title`,
     * `author`, `channel_id`, `view_count`, `short_description`, `thumbnail[]`…).
     * Ručně se upravuje jen seznam formátů (`video`, `audio`).
     */
    details: YouTubeBasicInfo;
    /** Když ho video má, je to lepší cesta - nemá bajtový strop (viz níž). */
    hlsManifestUrl: string | null;
    /** Když je vyplněná, formáty bez `url` se dají stáhnout protokolem SABR. */
    sabr: SabrSession | null;
    video: YouTubeFormat[];
    audio: YouTubeFormat[];
}

/** `video/mp4; codecs="avc1.640028"` -> `h264` */
function CodecName(mimeType: string): string {
    const codec = mimeType.match(/codecs="([^".]+)/)?.[1] ?? "";
    if (codec.startsWith("avc1")) return "h264";
    if (codec.startsWith("av01")) return "av1";
    if (codec.startsWith("vp09") || codec.startsWith("vp9")) return "vp9";
    return codec || "unknown";
}

async function ToFormat(raw: any, yt: Innertube, allowSabr: boolean): Promise<YouTubeFormat | null> {
    if (!raw?.content_length) return null;
    // IOS/ANDROID_VR dávají hotovou URL; TV (s přihlášením) šifrovanou -
    // dešifruje se přes player JS v kontejneru potoken (Platform.shim.eval).
    let url: string | null = raw.url ?? null;
    if (!url && (raw.signature_cipher || raw.cipher)) {
        url = await raw.decipher(yt.session.player).catch((err: any) => {
            console.error("YouTube: dešifrování URL selhalo:", err?.message ?? err);
            return null;
        });
    }
    // Bez URL i bez šifry zbývá SABR - formát si necháme, jen když ho umíme pustit
    if (!url && !allowSabr) return null;

    return {
        url,
        itag: Number(raw.itag),
        lastModified: String(raw.last_modified_ms ?? ""),
        ...(raw.xtags ? { xtags: String(raw.xtags) } : {}),
        durationMs: Number(raw.approx_duration_ms ?? 0),
        size: Number(raw.content_length),
        mimeType: String(raw.mime_type ?? ""),
        codec: CodecName(String(raw.mime_type ?? "")),
        width: raw.width ?? null,
        height: raw.height ?? null,
        bitrate: raw.bitrate ?? 0,
        premium: /premium/i.test(String(raw.quality_label ?? "")),
        audioQuality: raw.audio_quality ?? null,
    };
}

/**
 * SABR data z player response. Adresa bývá s `n` parametrem k dešifrování
 * (stejná cesta jako u formátů - player JS běží v kontejneru potoken).
 * `clientInfo` musí sedět s klientem, kterým jsme si o response řekli.
 */
export async function SabrFrom(info: any, yt: Innertube, client: Types.InnerTubeClient): Promise<SabrSession | null> {
    const url: string | undefined = info.streaming_data?.server_abr_streaming_url;
    const ustreamerConfig: string | undefined = info.player_config?.media_common_config?.media_ustreamer_request_config?.video_playback_ustreamer_config;
    if (!url || !ustreamerConfig) return null;

    const clients = Constants.CLIENTS as Record<string, { NAME: string; VERSION?: string }>;
    const ids = Constants.CLIENT_NAME_IDS as Record<string, string>;
    const meta = clients[client];
    if (!meta) return null;

    // stejně jako u formátů: výpadek dešifrování (potoken) = bez SABR, ne pád celé extrakce
    const deciphered = await Promise.resolve(yt.session.player?.decipher(url)).catch((err: any) => {
        console.error("YouTube: dešifrování SABR adresy selhalo:", err?.message ?? err);
        return null;
    });
    if (deciphered === null) return null;

    return {
        url: deciphered ?? url,
        ustreamerConfig,
        clientInfo: { clientName: Number(ids[meta.NAME] ?? 0), clientVersion: meta.VERSION ?? "1.0" },
    };
}

/** Klient pro popisné údaje, když ten na streamy mlčí. */
const METADATA_CLIENT: Types.InnerTubeClient = "IOS";

async function MetadataFallback(yt: Innertube, videoId: string, client: Types.InnerTubeClient = METADATA_CLIENT) {
    try {
        const info = await yt.getBasicInfo(videoId, { client });
        return info.basic_info.title ? info.basic_info : {};
    } catch (err: any) {
        console.error(`YouTube: metadata z klienta ${client} selhala:`, err?.message ?? err);
        return {};
    }
}

/**
 * YouTube Music: stream jde stejnou cestou jako video (TV klient + přihlášení
 * přes TV kód + SABR - skladba je obyčejné video se stejným ID). Navíc se
 * zkusí popisné údaje z hudebního klienta YTMUSIC (čtvercový obal, interpret
 * „- Topic"); token z TV kódu YTMUSIC nepřijme a na serveru ho může zastavit
 * bot kontrola - pak zůstanou údaje z videa. Prázdný objekt = nepovedlo se.
 */
export async function GetMusicDetails(videoId: string): Promise<Partial<YouTubeBasicInfo>> {
    const yt = await GetAnonymousInnertube().catch(() => null);
    return yt ? MetadataFallback(yt, videoId, "YTMUSIC") : {};
}

/**
 * Co ukazuje stránka videa na YouTube a v `basic_info` (player) není: avatar
 * a odběratelé kanálu, ověřený odznak, datum vydání, lajky. Bere se z `/next`
 * (stejný požadavek, jaký dělá youtube.com pro stránku videa) přes anonymní
 * session - je to jen popis, ne streamy. Nepovede se = karta bez těchhle údajů.
 */
export interface YouTubeWatchPage {
    /** Název, jak ho stránka ukazuje právě teď (může se lišit od playeru kvůli A/B testu názvů). */
    title: string | null;
    published: string | null;
    relativeDate: string | null;
    likeCount: string | null;
    channel: { name: string | null; avatar: string | null; subscribers: string | null; verified: boolean };
}

export async function GetWatchPage(videoId: string): Promise<YouTubeWatchPage | null> {
    try {
        const yt = await GetAnonymousInnertube();
        const next = await yt.actions.execute("/next", { videoId, client: "WEB", parse: true });
        const results = next.contents?.item().as(YTNodes.TwoColumnWatchNextResults).results;
        const primary = results?.firstOfType(YTNodes.VideoPrimaryInfo);
        const owner = results?.firstOfType(YTNodes.VideoSecondaryInfo)?.owner;
        const like = primary?.menu?.top_level_buttons.firstOfType(YTNodes.SegmentedLikeDislikeButtonView);
        const avatar = [...(owner?.author.thumbnails ?? [])].sort((a, b) => b.width - a.width)[0]?.url ?? null;
        const text = (t: { toString(): string } | undefined) => t?.toString().trim() || null;
        return {
            title: text(primary?.title),
            published: text(primary?.published),
            relativeDate: text(primary?.relative_date),
            likeCount: like?.short_like_count ?? null,
            channel: {
                name: owner?.author.name ?? null,
                avatar,
                subscribers: text(owner?.subscriber_count),
                verified: Boolean(owner?.author.is_verified || owner?.author.is_verified_artist),
            },
        };
    } catch (err: any) {
        console.error("YouTube: /next selhal:", err?.message ?? err);
        return null;
    }
}

/**
 * Session BEZ přihlášení - sdílená `GetInnertube()` nese token z TV kódu a ten
 * YouTube u jiných klientů než TV odmítne (viz komentář u GetInnertube).
 */
let anonymous: Promise<Innertube> | null = null;
function GetAnonymousInnertube(): Promise<Innertube> {
    anonymous ??= Innertube.create({ retrieve_player: false, fetch: (input, init) => Upstream(input, init) })
        .catch(err => { anonymous = null; throw err; });
    return anonymous;
}

/**
 * `withCookies` = požadavek s platným invite kódem: klient WEB s cookies
 * účtu (YouTubeCookies.ts). Bez nich, nebo když cookies nejsou nahrané, TV.
 * `isMusic` + cookies = hudební klient YTMUSIC (WEB_REMIX) - jen ten vydá
 * Premium zvuk (itag 774 Opus ~256 kbps, 141 AAC ~256 kbps).
 */
export async function GetVideoInfo(videoId: string, withCookies = false, isMusic = false): Promise<YouTubeVideoInfo | YouTubeError> {
    const useCookies = withCookies && HasYouTubeCookies();
    const client: Types.InnerTubeClient = useCookies ? (isMusic ? "YTMUSIC" : "WEB") : VideoClient();
    let info;
    let yt: Innertube;
    try {
        yt = await (useCookies ? GetCookieInnertube() : GetInnertube());
        info = await yt.getBasicInfo(videoId, { client });
    } catch (err: any) {
        console.error("YouTube: getBasicInfo selhal:", err?.message ?? err);
        if (err?.message === "This video is unavailable") return "youtube_unavailable";
        return "youtube_api_error";
    }

    if (info.playability_status?.status !== "OK") return PlayabilityError(info.playability_status);

    const basicInfo = info.basic_info;

    // Klient, který vydá streamy, nemusí poslat popisné údaje - TV nevrací ani
    // název. Když chybí, doptáme se jedním požadavkem klienta, co je posílá.
    const basic = basicInfo.title ? basicInfo : { ...basicInfo, ...await MetadataFallback(yt, videoId) };
    if (basic.is_live) return "youtube_live";
    // YouTube občas místo videa vrátí „Video Not Available" stub s jiným ID
    if (basic.id !== videoId) return "youtube_unavailable";

    const sabr = await SabrFrom(info, yt, client);

    // Adaptivní formáty, ne HLS: manifest má jen část videí, kdežto adaptive_formats
    // prakticky všechna. Stahují se po blocích (ChunkedStream), nebo - když YouTube
    // URL nedá - protokolem SABR (SabrStream.ts).
    const formats = (await Promise.all((info.streaming_data?.adaptive_formats ?? []).map(raw => ToFormat(raw, yt, sabr !== null))))
        .filter((f): f is YouTubeFormat => f !== null);

    // Stejná výška i kodek se někdy vrací víckrát (různý fps/bitrate). Klient
    // vybírá podle `<výška>p-<kodek>`, takže duplicity by byly nedosažitelné -
    // necháváme z každé dvojice tu s nejvyšším bitrate.
    const video = [...new Map(
        formats
            .filter(f => f.mimeType.startsWith("video/"))
            .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bitrate - a.bitrate)
            .map(f => [`${f.height}p${f.premium ? "-premium" : ""}-${f.codec}`, f] as const),
    ).values()];
    // AAC napřed: do MP4 se zabalí bez řečí a přehraje ho všechno. Opus/WebM
    // zůstává jako záloha pro videa, co AAC nemají.
    const audio = formats
        .filter(f => f.mimeType.startsWith("audio/"))
        .sort((a, b) => Number(b.codec === "mp4a") - Number(a.codec === "mp4a") || b.bitrate - a.bitrate);

    const hlsManifestUrl = info.streaming_data?.hls_manifest_url ?? null;
    if (video.length === 0 && !hlsManifestUrl) return "youtube_no_streams";

    return { details: basic, hlsManifestUrl, sabr, video, audio };
}

export function IsYouTubeError(value: unknown): value is YouTubeError {
    return typeof value === "string" && value.startsWith("youtube_");
}
