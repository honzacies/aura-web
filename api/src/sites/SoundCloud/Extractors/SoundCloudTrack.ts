import { Upstream, UPSTREAM_FAILED } from "../../../utils/Upstream.js";
import { FastifyReply } from "fastify";
import { UserAgent } from "../../../../exports.js";
import { SeshManager, SoundCloudCli } from "../../../../index.js";
import { ExtractFailed, type ExtractorResult } from "../../../utils/FetchMetadataBasedOffContentType.js";
import { PipeHLS, StreamThrough } from "../../../utils/HLS.js";

interface Transcoding {
    url: string;
    preset: string;
    quality: string;
    format: { protocol: string; mime_type: string };
}

/** Od nejlepšího k nejhoršímu - podle toho se vybírá `quality: "auto"`. */
const PRESET_RANKING = ["aac_256k", "aac_160k", "aac_96k", "mp3_1_0", "mp3_0_1", "mp3_0_0", "opus_0_0"];

export default async function SoundCloudTrackExtractor(url: string): Promise<ExtractorResult> {
    const res = await SoundCloudCli.requestStartDownloadTransaction(url);

    // requestStartDownloadTransaction vrací při chybě string, ne objekt.
    if (typeof res === "string" || !res || !res.media?.transcodings) {
        return ExtractFailed(`err.${typeof res === "string" ? res : "soundcloud_invalid_content_url"}`);
    }

    const key = SeshManager.create({
        content: "SoundCloudTrack",
        codecs: res.media.transcodings,
        trackAuthorization: res.track_authorization,
        title: res.title ?? null,
    });

    return { res: res, key: key };
}

function RankOf(preset: string): number {
    const rank = PRESET_RANKING.indexOf(preset);
    return rank === -1 ? PRESET_RANKING.length : rank;
}

/** Nejlepší dostupný preset; protokol se řeší až potom. */
export function getTheBest(codecs: Transcoding[]): Transcoding | undefined {
    // abr_sq (master playlist, audio/mpegurl) SoundCloud anonymně nevydá - 404
    const usable = codecs.filter(c => (c.format.protocol === "hls" || c.format.protocol === "progressive") && !c.format.mime_type.includes("mpegurl"));
    if (usable.length === 0) return undefined;

    return [...usable].sort((a, b) => RankOf(a.preset) - RankOf(b.preset))[0];
}

/**
 * U stejného presetu je progressive vždycky lepší volba - je to hotový soubor
 * s korektními metadaty, takže odpadá jakékoli skládání i remux.
 */
function PickTranscoding(codecs: Transcoding[], quality: string): Transcoding | undefined {
    const preset = quality === "auto" ? getTheBest(codecs)?.preset : quality;
    if (!preset) return undefined;

    const matching = codecs.filter(c => c.preset === preset);
    return matching.find(c => c.format.protocol === "progressive")
        ?? matching.find(c => c.format.protocol === "hls");
}

export async function SoundCloudTrackPipe(session: any, quality: string, reply: FastifyReply): Promise<FastifyReply> {
    const { codecs, trackAuthorization, title } = session as {
        codecs: Transcoding[];
        trackAuthorization: string;
        title: string | null;
    };

    const targetQuality = PickTranscoding(codecs, quality);

    if (!targetQuality) {
        return reply.code(400).send({ err: "err.soundcloud_invalid_quality" });
    }

    if (!SoundCloudCli.Instance.id) {
        // ať je instance připravená na další pokus
        SoundCloudCli.getClientId();
        return reply.code(503).send({ err: "err.soundcloud_wasnt_ready_try_again" });
    }

    const u = new URL(targetQuality.url);
    u.searchParams.set("client_id", SoundCloudCli.Instance.id);
    u.searchParams.set("track_authorization", trackAuthorization);

    // Tenhle endpoint nevrací playlist, ale JSON s podepsanou URL na něj.
    const fuRes = await Upstream(u, { method: "GET", headers: { "User-Agent": UserAgent } }).catch(() => null);
    if (!fuRes || !fuRes.ok) return reply.code(UPSTREAM_FAILED).send({ err: "err.soundcloud_file_url_empty" });

    const fuJson = await fuRes.json().catch(() => null) as { url?: string } | null;
    if (!fuJson?.url) return reply.code(UPSTREAM_FAILED).send({ err: "err.soundcloud_file_url_empty" });

    const mimeType = targetQuality.format.mime_type || "audio/mp4";
    const isMp3 = mimeType.includes("mpeg");
    const name = title ?? "soundcloud";

    // 1) Hotový soubor od SoundCloudu - nic neskládáme ani neremuxujeme.
    //    Tělo posíláme rovnou dál, ať klient nečeká na doběhnutí celého souboru.
    if (targetQuality.format.protocol === "progressive") {
        console.log(`progressive passthrough: ${targetQuality.preset}`);

        const fileRes = await Upstream(fuJson.url, { headers: { "User-Agent": UserAgent } }, false).catch(() => null);
        if (!fileRes || !fileRes.ok || !fileRes.body) {
            return reply.code(UPSTREAM_FAILED).send({ err: "err.soundcloud_file_unreachable" });
        }

        return StreamThrough(reply, fileRes, mimeType, `${name}.mp3`);
    }

    console.log(`hls pipe: ${targetQuality.preset}`);

    // 2) Zbytek jedou segmenty rovnou skrz. Kontejner se cestou needituje -
    //    AAC tím pádem odchází jako fMP4 s nulovou délkou v mvhd/mdhd
    //    a metadata (délku, tagy) si dopisuje klient.
    return PipeHLS(fuJson.url, reply, {
        mimeType,
        filename: name,
    });
}
