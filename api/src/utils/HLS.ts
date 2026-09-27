import { Upstream, UPSTREAM_FAILED } from "./Upstream.js";
import { FastifyReply } from "fastify";
import { UserAgent } from "../../exports.js";

export interface HLSVariant {
    uri: string;
    bandwidth: number;
    averageBandwidth: number | null;
    resolution: string | null;
    width: number | null;
    height: number | null;
    codecs: string | null;
    /** GROUP-ID audio renditionu, který k téhle variantě patří */
    audioGroup: string | null;
}

export interface HLSAudioRendition {
    uri: string | null;
    groupId: string | null;
    name: string | null;
    language: string | null;
    isDefault: boolean;
}

export interface HLSMaster {
    variants: HLSVariant[];
    audio: HLSAudioRendition[];
}

export interface HLSMedia {
    initUrl: string | null;
    segments: string[];
}

/**
 * `BANDWIDTH=123,CODECS="a,b"` -> { BANDWIDTH: "123", CODECS: "a,b" }
 * Ruční parser, protože čárky uvnitř uvozovek (typicky CODECS) nesmí fungovat
 * jako oddělovač atributů - split(",") by je rozsekal.
 */
function ParseAttributeList(input: string): Record<string, string> {
    const out: Record<string, string> = {};
    let key = "";
    let value = "";
    let readingKey = true;
    let inQuotes = false;

    const flush = () => {
        const trimmedKey = key.trim().toUpperCase();
        if (trimmedKey) {
            out[trimmedKey] = value.trim().replace(/^"(.*)"$/s, "$1");
        }
        key = "";
        value = "";
        readingKey = true;
    };

    for (const char of input) {
        if (readingKey) {
            if (char === "=") { readingKey = false; continue; }
            key += char;
            continue;
        }
        if (char === '"') { inQuotes = !inQuotes; value += char; continue; }
        if (char === "," && !inQuotes) { flush(); continue; }
        value += char;
    }
    flush();

    return out;
}

function SplitPlaylist(playlist: string): string[] {
    return playlist.split("\n").map(line => line.trim()).filter(Boolean);
}

/** Master playlist -> seznam kvalit + audio renditionů, absolutní URL. */
export function ParseMasterPlaylist(playlist: string, baseUrl: string): HLSMaster {
    const lines = SplitPlaylist(playlist);
    const variants: HLSVariant[] = [];
    const audio: HLSAudioRendition[] = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;

        if (line.startsWith("#EXT-X-MEDIA:")) {
            const attrs = ParseAttributeList(line.slice("#EXT-X-MEDIA:".length));
            if (attrs["TYPE"] !== "AUDIO") continue;

            const uri = attrs["URI"];
            audio.push({
                uri: uri ? new URL(uri, baseUrl).toString() : null,
                groupId: attrs["GROUP-ID"] ?? null,
                name: attrs["NAME"] ?? null,
                language: attrs["LANGUAGE"] ?? null,
                isDefault: attrs["DEFAULT"] === "YES",
            });
            continue;
        }

        if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;

        // URI varianty je na prvním následujícím řádku, který není komentář
        let uriLine: string | undefined;
        for (let j = i + 1; j < lines.length; j++) {
            const candidate = lines[j];
            if (!candidate || candidate.startsWith("#")) continue;
            uriLine = candidate;
            i = j;
            break;
        }
        if (!uriLine) continue;

        const attrs = ParseAttributeList(line.slice("#EXT-X-STREAM-INF:".length));
        const resolution = attrs["RESOLUTION"] ?? null;
        const dimensions = resolution ? resolution.toLowerCase().split("x") : [];
        const width = dimensions[0] ? Number(dimensions[0]) : null;
        const height = dimensions[1] ? Number(dimensions[1]) : null;
        const averageBandwidth = attrs["AVERAGE-BANDWIDTH"];

        variants.push({
            uri: new URL(uriLine, baseUrl).toString(),
            bandwidth: Number(attrs["BANDWIDTH"] ?? 0),
            averageBandwidth: averageBandwidth ? Number(averageBandwidth) : null,
            resolution,
            width: Number.isFinite(width) ? width : null,
            height: Number.isFinite(height) ? height : null,
            codecs: attrs["CODECS"] ?? null,
            audioGroup: attrs["AUDIO"] ?? null,
        });
    }

    // nejlepší kvalita první
    variants.sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bandwidth - a.bandwidth);

    return { variants, audio };
}

/** Media playlist -> init segment (fMP4) + seznam segmentů, absolutní URL. */
export function ParseMediaPlaylist(playlist: string, baseUrl: string): HLSMedia {
    const lines = SplitPlaylist(playlist);
    let initUrl: string | null = null;
    const segments: string[] = [];

    for (const line of lines) {
        if (line.startsWith("#EXT-X-MAP:")) {
            const uri = ParseAttributeList(line.slice("#EXT-X-MAP:".length))["URI"];
            if (uri) initUrl = new URL(uri, baseUrl).toString();
        } else if (!line.startsWith("#")) {
            segments.push(new URL(line, baseUrl).toString());
        }
    }

    return { initUrl, segments };
}

export async function FetchPlaylist(url: string, headers: Record<string, string> = {}): Promise<string | null> {
    // Do logu jen doména: podepsaná cesta (HeroHero token, sig googlevideo)
    // pouští k celému videu, v logu nemá co dělat.
    const host = URL.canParse(url) ? new URL(url).hostname : "?";
    const res = await Upstream(url, { headers: { "User-Agent": UserAgent, ...headers } })
        .catch((err: unknown) => {
            // Bez tohohle logu se z "playlist nedostupný" nedá zjistit vůbec nic.
            console.error(`HLS: playlist se nepodařilo stáhnout (${host}):`, err);
            return null;
        });
    if (!res) return null;

    if (!res.ok) {
        console.error(`HLS: playlist vrátil ${res.status} ${res.statusText} (${host})`);
        return null;
    }

    return res.text().catch(() => null);
}

export interface PipeOptions {
    /** Když se nevyplní, pozná se z prvních bajtů prvního segmentu. */
    mimeType?: string;
    headers?: Record<string, string>;
    /** Název BEZ přípony - tu doplní pipe podle skutečného kontejneru. */
    filename?: string;
}

/**
 * Kontejner se pozná z obsahu, ne z URL - YouTube segmenty příponu nemají
 * a zvuk je ADTS, i když by URL tvrdila něco jiného. SoundCloud fMP4,
 * HeroHero/YouTube MPEG-TS obraz + ADTS zvuk, YouTube adaptivní fMP4/WebM.
 */
function SniffMimeType(chunk: Uint8Array | null): string {
    if (!chunk || chunk.length < 8) return "application/octet-stream";
    if (chunk[0] === 0x47) return "video/mp2t";
    if (chunk[0] === 0x1a && chunk[1] === 0x45 && chunk[2] === 0xdf && chunk[3] === 0xa3) return "video/webm";
    const box = String.fromCharCode(...chunk.subarray(4, 8));
    if (["ftyp", "styp", "moof", "sidx"].includes(box)) return "video/mp4";
    // ID3 hlavička před ADTS, nebo rovnou ADTS sync (0xFFF)
    if ((chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33) || (chunk[0] === 0xff && ((chunk[1] ?? 0) & 0xf6) === 0xf0)) return "audio/aac";
    return "application/octet-stream";
}

const EXTENSION_BY_MIME: Record<string, string> = {
    "video/mp2t": "ts",
    "video/mp4": "mp4",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/mpeg": "mp3",
    "video/webm": "webm",
    "audio/webm": "webm",
};

function ExtensionFor(mimeType: string): string {
    const base = mimeType.split(";")[0]?.trim() ?? "";
    return EXTENSION_BY_MIME[base] ?? "bin";
}

/**
 * Node validuje hodnoty hlaviček - cokoli mimo ASCII (diakritika v názvu
 * skladby) shodí `writeHead` výjimkou. Kdyby to prasklo až po `reply.hijack()`,
 * odpověď nikdo neuzavře a klient visí donekonečna.
 *
 * Proto RFC 5987: ASCII fallback ve `filename` + plný UTF-8 ve `filename*`.
 */
function BuildContentDisposition(filename: string): string {
    const cleaned = filename
        .replace(/[\r\n"\\]/g, "")
        .replace(/[/?%*:|<>]/g, "-")
        .trim();

    const ascii = cleaned
        .replace(/[^\x20-\x7E]/g, "_")
        .replace(/_{2,}/g, "_")
        .trim() || "download";

    // encodeURIComponent nechává ' ( ) * , která ale attr-char v RFC 5987 není
    const encoded = encodeURIComponent(cleaned)
        .replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

    return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Hlavičky každé /stream odpovědi (i hijacknuté, kam @fastify/cors nesahá).
 * `filename` je i s příponou.
 */
export function StreamHeaders(mimeType: string, filename?: string, length?: string | number | null): Record<string, string> {
    const headers: Record<string, string> = {
        "Content-Type": mimeType,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
    };
    if (length) headers["Content-Length"] = String(length);
    if (filename) headers["Content-Disposition"] = BuildContentDisposition(filename);
    return headers;
}

/**
 * Propustí cizí odpověď rovnou klientovi, aniž by ji celou naparkovala
 * v paměti. Content-Length přebíráme z originálu, takže hráč zná velikost
 * hned a nevidí chunked přenos.
 */
export function StreamThrough(
    reply: FastifyReply,
    source: Response,
    mimeType: string,
    filename?: string,
): FastifyReply {
    reply.headers(StreamHeaders(mimeType, filename, source.headers.get("content-length")));

    // Fastify umí web ReadableStream poslat rovnou (viz kReply send: getReader)
    return reply.send(source.body);
}

/** Kolik segmentů se tahá dopředu, než se stihnou zapsat ven. */
const PREFETCH_WINDOW = 6;

/**
 * Slije seznam URL (HLS segmenty, nebo rozsahy jednoho souboru) za sebe
 * přímo do socketu klienta. Odpověď se hijackne, aby do ní Fastify nesahal.
 *
 * Segmenty se tahají s předstihem (okno PREFETCH_WINDOW) a zapisují v pořadí -
 * sekvenční stahování by jinak stálo RTT × počet segmentů. V paměti je tím
 * pádem nejvýš okno segmentů, ne celá stopa; jakmile segment odteče ven,
 * zahodí se.
 *
 * Hlavičky se posílají až s prvním segmentem - z něj se pozná kontejner.
 *
 * Volající MUSÍ návratovou hodnotu vrátit z handleru (nebo aspoň awaitnout) -
 * jinak se handler resolvne dřív, než se stihne zavolat `reply.hijack()`,
 * a Fastify odpověď ukončí prázdným tělem.
 */
export async function PipeSegments(
    urls: string[],
    reply: FastifyReply,
    options: PipeOptions = {},
): Promise<FastifyReply> {
    const headers = { "User-Agent": UserAgent, ...(options.headers ?? {}) };

    reply.hijack();

    /**
     * Backpressure: čekáme na "drain", ale socket se mezitím může zavřít nebo
     * chcípnout - bez těchhle dvou listenerů by "drain" nikdy nepřišel
     * a pipe by visel navždy.
     */
    function WaitForDrain(): Promise<void> {
        return new Promise(resolve => {
            const done = () => {
                reply.raw.off("drain", done);
                reply.raw.off("close", done);
                reply.raw.off("error", done);
                resolve();
            };
            reply.raw.once("drain", done);
            reply.raw.once("close", done);
            reply.raw.once("error", done);
        });
    }

    /** Segment se stahuje celý do paměti, aby šel pustit napřed; drží se jen do zápisu. */
    async function Fetch(url: string): Promise<Uint8Array | null> {
        const res = await Upstream(url, { headers }).catch(() => null);
        if (!res || !res.ok) {
            console.error(`HLS: segment se nepodařilo stáhnout (${res?.status ?? "síť"})`);
            return null;
        }

        const body = await res.arrayBuffer().catch(() => null);
        if (!body) {
            console.error("HLS: segment se nepodařilo dočíst");
            return null;
        }

        return new Uint8Array(body);
    }

    // Od hijacku dál je za uzavření odpovědi zodpovědný jen tenhle kód - každá
    // výjimka, co by prolezla ven, by klienta nechala viset na otevřeném socketu.
    try {
        const inFlight: Array<Promise<Uint8Array | null>> = [];
        let nextToFetch = 0;

        while (nextToFetch < urls.length && inFlight.length < PREFETCH_WINDOW) {
            inFlight.push(Fetch(urls[nextToFetch++]!));
        }

        while (inFlight.length > 0) {
            const data = await inFlight.shift()!;

            // doplň okno hned, ať se další segment tahá během zápisu tohohle
            if (nextToFetch < urls.length) inFlight.push(Fetch(urls[nextToFetch++]!));

            if (!reply.raw.headersSent) {
                const mimeType = options.mimeType ?? SniffMimeType(data);
                const filename = options.filename ? `${options.filename}.${ExtensionFor(mimeType)}` : undefined;
                reply.raw.writeHead(200, StreamHeaders(mimeType, filename));
            }

            if (reply.raw.destroyed) break;
            if (!data) continue;

            if (!reply.raw.write(data)) await WaitForDrain();
        }
    } catch (err) {
        console.error("HLS: pipe selhal po hijacku:", err);
    } finally {
        if (!reply.raw.headersSent) reply.raw.writeHead(UPSTREAM_FAILED, { "Access-Control-Allow-Origin": "*" });
        if (!reply.raw.writableEnded) reply.raw.end();
    }

    return reply;
}

/** Stáhne media playlist a slije init segment + všechny segmenty (viz PipeSegments). */
export async function PipeHLS(
    playlistUrl: string,
    reply: FastifyReply,
    options: PipeOptions = {},
): Promise<FastifyReply> {
    const headers = { "User-Agent": UserAgent, ...(options.headers ?? {}) };

    const playlist = await FetchPlaylist(playlistUrl, headers);
    if (!playlist) return reply.code(UPSTREAM_FAILED).send({ err: "err.hls_playlist_unreachable" });

    const { initUrl, segments } = ParseMediaPlaylist(playlist, playlistUrl);
    if (segments.length === 0) return reply.code(UPSTREAM_FAILED).send({ err: "err.hls_playlist_empty" });

    return PipeSegments(initUrl ? [initUrl, ...segments] : segments, reply, options);
}
