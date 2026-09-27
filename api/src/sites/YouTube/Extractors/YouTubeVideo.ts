import { FastifyReply } from "fastify";
import { SeshManager } from "../../../../index.js";
import { GenerateSessionKey } from "../../../utils/SessionManager.js";
import { ChunkedStream } from "../../../utils/ChunkedStream.js";
import { Upstream } from "../../../utils/Upstream.js";
import { type HlsPipeParams, LoadHlsStream, PipeSessionStream } from "../../../utils/HLSStreams.js";
import { ExtractVideoId, GetVideoInfo, IsYouTubeError, type YouTubeFormat } from "../YouTubeClient.js";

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
export default async function YouTubeVideoExtractor(
    url: string,
): Promise<{ res: object | null; key: string | null; err?: string }> {
    const videoId = ExtractVideoId(url);
    if (!videoId) return { res: null, key: null, err: "err.youtube_invalid_url" };

    const info = await GetVideoInfo(videoId);
    if (IsYouTubeError(info)) return { res: null, key: null, err: `err.${info}` };

    const { hlsManifestUrl, video, audio, ...meta } = info;

    if (hlsManifestUrl) {
        const loaded = await LoadHlsStream(hlsManifestUrl, 0);
        if (loaded) {
            const key = GenerateSessionKey();
            SeshManager.saveSession(key, { content: "YouTubeVideo", title: info.title, streams: [loaded.session] });
            return {
                res: { video: meta, stream: { index: 0, duration: info.duration, ...loaded.public } },
                key,
            };
        }
    }

    if (video.length === 0) return { res: null, key: null, err: "err.youtube_no_streams" };

    const key = GenerateSessionKey();
    SeshManager.saveSession(key, { content: "YouTubeVideo", videoId, title: info.title, video, audio });

    return {
        res: {
            video: meta,
            stream: {
                index: 0,
                duration: info.duration,
                hasAudioOnly: audio.length > 0,
                qualities: video.map(f => ({
                    id: `${f.height}p-${f.codec}`,
                    label: `${f.height}p · ${f.codec}`,
                    height: f.height,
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
    for (let attempt = 0; attempt < 2; attempt++) {
        // Upstream = timeout; holý fetch by na zaseklém googlevideo visel donekonečna
        const probe = await Upstream(format.url, { headers: { Range: "bytes=0-1" } }, false).catch(() => null);
        await probe?.body?.cancel().catch(() => { });
        if (probe?.ok) return format.url;

        const fresh = await refresh().catch(() => null);
        if (!fresh) return null;
        format = { ...format, url: fresh };
    }
    return null;
}

export async function YouTubeVideoPipe(session: any, params: HlsPipeParams, reply: FastifyReply): Promise<FastifyReply> {
    if (session.streams) {
        return PipeSessionStream(session.streams, params, session.title ?? "youtube", reply);
    }

    const videos: YouTubeFormat[] = session.video ?? [];
    const audios: YouTubeFormat[] = session.audio ?? [];
    const wantsAudio = params.mode === "audio";

    const target = wantsAudio
        ? audios[0]
        : (params.quality === "auto"
            ? videos[0]
            : videos.find(f => `${f.height}p-${f.codec}` === params.quality));

    if (!target) return reply.code(400).send({ err: "err.youtube_invalid_quality" });

    const extension = target.mimeType.includes("webm") ? "webm" : wantsAudio ? "m4a" : "mp4";
    const name = `${session.title ?? "youtube"}${wantsAudio ? "" : `-${params.quality}`}.${extension}`;

    /** Podepsaná URL se po pár blocích vyčerpá - zkusíme si vyžádat novou. */
    const Refresh = async (): Promise<string | null> => {
        const fresh = await GetVideoInfo(session.videoId);
        if (IsYouTubeError(fresh)) return null;
        const pool = wantsAudio ? fresh.audio : fresh.video;
        return pool.find(f => f.height === target.height && f.codec === target.codec)?.url ?? null;
    };

    const url = await ResolveUrl(target, Refresh);
    if (!url) return reply.code(502).send({ err: "err.youtube_stream_unavailable" });

    reply.header("Content-Type", target.mimeType.split(";")[0] ?? "application/octet-stream");
    reply.header("Content-Length", String(target.size));
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);

    return reply.send(ChunkedStream(url, target.size, Refresh));
}
