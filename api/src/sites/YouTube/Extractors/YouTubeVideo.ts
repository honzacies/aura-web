import { FastifyReply } from "fastify";
import { SeshManager } from "../../../../index.js";
import { ExtractFailed, type ExtractorResult } from "../../../utils/FetchMetadataBasedOffContentType.js";
import { ChunkedStream, MEMBER_LANES } from "../../../utils/ChunkedStream.js";
import { SetStreamStatus } from "../../../utils/StreamStatus.js";
import { Upstream, UPSTREAM_FAILED } from "../../../utils/Upstream.js";
import { StreamHeaders } from "../../../utils/HLS.js";
import { Dimensions, type HlsPipeParams, LoadHlsStream, PipeSessionStream } from "../../../utils/HLSStreams.js";
import { ExtractVideoId, GetMusicDetails, GetVideoInfo, GetWatchPage, IsYouTubeError, type SabrSession, type YouTubeFormat } from "../YouTubeClient.js";
import { SabrTrackStream } from "../SabrStream.js";

/**
 * Dvě cesty, podle toho, co YouTube u videa dá:
 *
 * 1. HLS manifest - preferovaný, segmenty jdou stáhnout celé. Má ho ale jen
 *    část videí.
 * 2. Adaptivní formáty - má je prakticky každé video, jenže googlevideo z nich
 *    bez PO tokenu vydá jen ~16 MB a pak vrací 403 (ověřeno: strop nezvedne
 *    ani menší bloky, ani `&range=` v URL, ani čerstvá Innertube session).
 *    Kratší videa tím projdou celá, delší se useknou.
 */
export default function YouTubeVideoExtractor(url: string, withCookies: boolean): Promise<ExtractorResult> {
    return ExtractYouTube(url, "YouTubeVideo", withCookies);
}

/**
 * music.youtube.com/watch?v=… - stejná skladba jako video se stejným ID, jen
 * s popisem z hudebního klienta (pokud ho YouTube vydá), viz GetMusicDetails.
 */
export function YouTubeMusicExtractor(url: string, withCookies: boolean): Promise<ExtractorResult> {
    return ExtractYouTube(url, "YouTubeMusic", withCookies);
}

/** `withCookies` = platný invite kód -> klient WEB s cookies účtu, jinak TV. */
/** Kvalita podle kratší strany, jako u HLS: svislé 1440×2358 (shorts) je 1440p. */
function Side(f: YouTubeFormat): number | null {
    return Dimensions(f.width, f.height).side;
}

/** Klient posílá `id` zpátky do /stream jako `quality`. */
function QualityId(f: YouTubeFormat): string {
    return `${Side(f)}p${f.premium ? "-premium" : ""}-${f.codec}`;
}

/**
 * Úroveň zvuku podle YouTube Music (nastavení Low/Normal/High). itag 774 je
 * Opus ~256 kbps jen pro Premium - nad „High" (141 = AAC ~256 kbps, taky Premium).
 */
function AudioLevel(f: YouTubeFormat): string {
    if (f.itag === 774) return "Very High";
    if (f.audioQuality === "AUDIO_QUALITY_HIGH") return "High";
    if (f.audioQuality === "AUDIO_QUALITY_MEDIUM") return "Normal";
    if (f.audioQuality === "AUDIO_QUALITY_LOW") return "Low";
    return "Audio";
}

const AUDIO_ID = "audio-";

/**
 * Kvality zvuku na výběr: z každé úrovně a kodeku ta s nejvyšším bitrate
 * (YouTube dává dvě Low v Opusu), od nejlepší. Id = `audio-<itag>`.
 */
function AudioQualities(audio: YouTubeFormat[]) {
    const best = new Map<string, YouTubeFormat>();
    for (const f of [...audio].sort((a, b) => b.bitrate - a.bitrate)) {
        const key = `${AudioLevel(f)}-${f.codec}`;
        if (!best.has(key)) best.set(key, f);
    }
    return [...best.values()].map(f => ({
        id: `${AUDIO_ID}${f.itag}`,
        label: `${AudioLevel(f)} · ~${Math.round(f.bitrate / 1000)} kbps · ${f.codec === "mp4a" ? "aac" : f.codec}`,
        bandwidth: f.bitrate,
        codecs: f.codec,
        mimeType: f.mimeType.split(";")[0] ?? "",
    }));
}

async function ExtractYouTube(url: string, content: "YouTubeVideo" | "YouTubeMusic", withCookies: boolean): Promise<ExtractorResult> {
    const videoId = ExtractVideoId(url);
    if (!videoId) return ExtractFailed("err.youtube_invalid_url");

    const [info, music, page] = await Promise.all([
        GetVideoInfo(videoId, withCookies, content === "YouTubeMusic"),
        content === "YouTubeMusic" ? GetMusicDetails(videoId) : {},
        GetWatchPage(videoId),
    ]);
    if (IsYouTubeError(info)) return ExtractFailed(`err.${info}`);

    const { hlsManifestUrl, sabr, video, audio } = info;
    // basic_info beze změn; u hudby navrch to, co poslal klient YTMUSIC
    const details = { ...info.details, ...music };
    const title = details.title ?? videoId;
    const duration = details.duration ?? null;

    // Hudba jde přes adaptivní formáty i tam, kde je HLS - to nese jen ~128 kbps AAC
    // a nedá se v něm vybírat kvalita zvuku.
    if (hlsManifestUrl && !(content === "YouTubeMusic" && audio.length > 0)) {
        const loaded = await LoadHlsStream(hlsManifestUrl, 0);
        if (loaded) {
            const key = SeshManager.create({ content, title, streams: [loaded.session] });
            return {
                res: { video: details, page, stream: { index: 0, duration, ...loaded.public } },
                key,
            };
        }
    }

    if (video.length === 0) return ExtractFailed("err.youtube_no_streams");

    const key = SeshManager.create({ content, videoId, withCookies, title, sabr, video, audio });

    return {
        res: {
            video: details,
            page,
            stream: {
                index: 0,
                duration,
                hasAudioOnly: audio.length > 0,
                audioQualities: AudioQualities(audio),
                qualities: video.map(f => ({
                    id: QualityId(f),
                    label: `${Side(f)}p${f.premium ? " Premium" : ""} · ${f.codec}`,
                    height: Side(f),
                    aspect: Dimensions(f.width, f.height).aspect,
                    bandwidth: f.bitrate,
                    codecs: f.codec,
                })),
            },
        },
        key,
    };
}

/**
 * Ověří, že URL ještě žije, a když ne, vyžádá si čerstvou.
 *
 * Dělá se to PŘED odesláním hlaviček - jakmile jednou odejde
 * `Content-Type: video/mp4`, nejde už poslat chybový JSON a klient dostane
 * jen useknutý stream.
 */
async function ResolveUrl(
    format: YouTubeFormat,
    refresh: () => Promise<string | null>,
): Promise<string | null> {
    if (!format.url) return null;

    let status = "síť";
    for (let attempt = 0; attempt < 2; attempt++) {
        // Upstream = timeout; holý fetch by na zaseklém googlevideo visel donekonečna
        const probe = await Upstream(format.url as string, { headers: { Range: "bytes=0-1" } }, false).catch(() => null);
        await probe?.body?.cancel().catch(() => { });
        if (probe?.ok) return format.url as string;
        status = String(probe?.status ?? "síť");

        const fresh = await refresh().catch(() => null);
        if (!fresh) break;
        format = { ...format, url: fresh };
    }
    // jen itag a status, ne URL (podepsaná, s IP)
    console.error(`YouTube: URL formátu ${format.itag} neprošla ani po obnovení (${status})`);
    return null;
}

/** Odkud se stopa bere - session z /download, nebo záložní TV (viz YouTubeVideoPipe). */
interface FormatSource {
    videoId: string;
    withCookies: boolean;
    isMusic: boolean;
    sabr: SabrSession | null;
    video: YouTubeFormat[];
    audio: YouTubeFormat[];
}

/** Otevře jednu stopu: bez URL přes SABR, jinak po blocích z podepsané URL. `null` = nejde. */
async function OpenFormat(src: FormatSource, target: YouTubeFormat, wantsAudio: boolean, sig?: string, isMember?: boolean): Promise<ReadableStream<Uint8Array> | null> {
    // Formát bez URL jde jen přes SABR (YouTube na něj postupně převádí všechno).
    if (!target.url) {
        if (!src.sabr) {
            console.error("YouTube: formát nemá URL a SABR chybí");
            return null;
        }
        return SabrTrackStream(src.sabr, src.video, src.audio, target, wantsAudio, src.videoId).catch((err: any) => {
            console.error("YouTube: SABR stream selhal:", err?.message ?? err);
            return null;
        });
    }

    /** Podepsaná URL se po pár blocích vyčerpá - zkusíme si vyžádat novou. */
    const Refresh = async (): Promise<string | null> => {
        const fresh = await GetVideoInfo(src.videoId, src.withCookies, src.isMusic);
        if (IsYouTubeError(fresh)) return null;
        const pool = wantsAudio ? fresh.audio : fresh.video;
        // itag = přesně tenhle formát (výška+kodek nestačí: dvě AAC stopy mají obě výšku null)
        return pool.find(f => f.itag === target.itag)?.url ?? null;
    };

    const url = await ResolveUrl(target, Refresh);
    if (!url) return null;

    // Hlášky do fronty ve webu: kolik pruhů zrovna jede (viz StreamStatus.ts).
    const Report = sig
        ? (lanes: number, event: "single" | "added" | "backoff") => SetStreamStatus(sig, { lanes, event })
        : undefined;

    // Víc proudů jen pro lidi s invite kódem - viz MEMBER_LANES.
    return ChunkedStream(url, target.size, Refresh, Report, isMember ? MEMBER_LANES : 1);
}

export async function YouTubeVideoPipe(session: any, params: HlsPipeParams, reply: FastifyReply): Promise<FastifyReply> {
    if (session.streams) {
        return PipeSessionStream(session.streams, params, session.title ?? "youtube", reply);
    }

    const videos: YouTubeFormat[] = session.video ?? [];
    const audios: YouTubeFormat[] = session.audio ?? [];
    const wantsAudio = params.mode === "audio";

    // zvuk: konkrétní kvalita (`audio-<itag>`), jinak výchozí - AAC s nejvyšším bitrate
    let target = wantsAudio
        ? (params.quality.startsWith(AUDIO_ID) ? audios.find(f => `${AUDIO_ID}${f.itag}` === params.quality) : audios[0])
        : (params.quality === "auto"
            ? videos[0]
            : videos.find(f => QualityId(f) === params.quality));

    if (!target) return reply.code(400).send({ err: "err.youtube_invalid_quality" });

    const isMusic = session.content === "YouTubeMusic";
    let body = await OpenFormat({ videoId: session.videoId, withCookies: session.withCookies === true, isMusic, sabr: session.sabr ?? null, video: videos, audio: audios }, target, wantsAudio, params.key, params.isMember);

    /**
     * Záloha pro účet s cookies: URL z WEB/YTMUSIC googlevideo u běžných videí
     * (reuploady na YouTube Music) odmítá 403, kdežto oficiální skladby projdou
     * (2026-10-06). Stejná stopa se pak vezme jako u obyčejného YouTube - přes TV.
     * Premium stopu (774) TV nemá → nejbližší se stejným kodekem.
     */
    if (!body && session.withCookies === true) {
        console.error("YouTube: stopa z účtu s cookies neprošla, zkouším TV");
        const tv = await GetVideoInfo(session.videoId, false, false);
        if (!IsYouTubeError(tv)) {
            const pool = wantsAudio ? tv.audio : tv.video;
            const same = pool.find(f => f.itag === target!.itag) ?? pool.find(f => f.codec === target!.codec) ?? pool[0];
            if (same) {
                target = same;
                body = await OpenFormat({ videoId: session.videoId, withCookies: false, isMusic, sabr: tv.sabr, video: tv.video, audio: tv.audio }, same, wantsAudio, params.key, params.isMember);
            }
        }
    }

    if (!body) return reply.code(UPSTREAM_FAILED).send({ err: "err.youtube_stream_unavailable" });

    const extension = target.mimeType.includes("webm") ? "webm" : wantsAudio ? "m4a" : "mp4";
    const name = `${session.title ?? "youtube"}${wantsAudio ? "" : `-${params.quality}`}.${extension}`;
    const mimeType = target.mimeType.split(";")[0] ?? "application/octet-stream";
    // Content-Length jen u URL - SABR se skládá ze segmentů a `content_length`
    // z player response nemusí sedět na bajt; useknutá odpověď by byla horší.
    reply.headers(StreamHeaders(mimeType, name, target.url ? target.size : undefined));
    return reply.send(body);
}
