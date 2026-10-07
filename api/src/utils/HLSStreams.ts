import { FastifyReply } from "fastify";
import { FetchPlaylist, HLSAudioRendition, HLSVariant, ParseMasterPlaylist, PipeHLS } from "./HLS.js";

/**
 * Sdílené pro všechny služby, které dávají HLS master s oddělenými zvukovými
 * stopami (HeroHero, YouTube): rozbalení masteru na kvality, co z toho smí
 * vidět frontend a výběr správné stopy při /stream.
 */

/**
 * Kvalita podle kratší strany (svislé 1080×1920 = 1080p, ne 1920p) a poměr
 * stran pro tvar přehrávače. Sdílí HLS i adaptivní formáty YouTube.
 */
export function Dimensions(width: number | null | undefined, height: number | null | undefined) {
    return width && height
        ? { side: Math.min(width, height), aspect: width / height }
        : { side: height ?? null, aspect: null };
}

/** Co o kvalitě smí vědět frontend. Žádné URL. */
export interface PublicQuality {
    /** Tohle klient posílá zpátky do /stream jako `quality`. */
    id: string;
    label: string;
    height: number | null;
    /** Šířka / výška (4:3, 1:1, shorts 9:16…) - podle toho se tvaruje přehrávač. */
    aspect?: number | null;
    bandwidth: number;
    codecs: string | null;
}

/** Serverová podoba - tady URL žijí a dál než do SessionManageru se nedostanou. */
interface SessionQuality extends PublicQuality {
    uri: string;
    /** GROUP-ID zvukové stopy, která k téhle kvalitě patří. */
    audioGroup: string | null;
}

export interface SessionStream {
    index: number;
    qualities: SessionQuality[];
    audio: HLSAudioRendition[];
}

export interface PublicStreamParts {
    qualities: PublicQuality[];
    hasAudioOnly: boolean;
}

/** avc1.640028 -> h264, vp09.00.40.08 -> vp9 */
function CodecFamily(codecs: string | null): string | null {
    const video = codecs?.split(",")[0]?.trim() ?? "";
    if (video.startsWith("avc1")) return "h264";
    if (video.startsWith("vp09") || video === "vp9") return "vp9";
    if (video.startsWith("av01")) return "av1";
    if (video.startsWith("hvc1") || video.startsWith("hev1")) return "h265";
    return null;
}

/**
 * Varianty -> kvality. Když master míchá kodeky (YouTube: 1080p v h264 i vp9),
 * dostane id i popisek kodek, jinak by se dvě 1080p nedaly rozlišit.
 * Varianty jsou seřazené od nejlepší, takže u duplicit (stejné rozlišení,
 * jen jiný zvuk) vyhrává ta první = s vyšším bitrate.
 */
function BuildQualities(variants: HLSVariant[]): SessionQuality[] {
    const isMixed = new Set(variants.map(v => CodecFamily(v.codecs))).size > 1;
    const seen = new Set<string>();
    const qualities: SessionQuality[] = [];

    variants.forEach((variant, i) => {
        const family = CodecFamily(variant.codecs);
        const { side, aspect } = Dimensions(variant.width, variant.height);
        const base = side ? `${side}p` : `v${i}`;
        const id = isMixed && family ? `${base}-${family}` : base;
        if (seen.has(id)) return;
        seen.add(id);

        qualities.push({
            id,
            label: side
                ? (isMixed && family ? `${side}p · ${family}` : `${side}p`)
                : `Stream ${i + 1}`,
            height: side,
            aspect,
            bandwidth: variant.bandwidth,
            codecs: variant.codecs,
            uri: variant.uri,
            audioGroup: variant.audioGroup,
        });
    });

    return qualities;
}

/** Stáhne master playlist a rozbalí ho. `null` = nedostupný nebo prázdný. */
export async function LoadHlsStream(
    masterUrl: string,
    index: number,
): Promise<{ session: SessionStream; public: PublicStreamParts } | null> {
    const masterPlaylist = await FetchPlaylist(masterUrl);
    if (!masterPlaylist) return null;

    const { variants, audio } = ParseMasterPlaylist(masterPlaylist, masterUrl);
    if (variants.length === 0 && audio.length === 0) return null;

    const qualities = BuildQualities(variants);

    return {
        session: { index, qualities, audio },
        public: {
            qualities: qualities.map(({ uri, audioGroup, ...publicFields }) => publicFields),
            hasAudioOnly: audio.some(a => a.uri !== null),
        },
    };
}

export interface HlsPipeParams {
    mode: "auto" | "video" | "audio";
    quality: string;
    index?: number | undefined;
    /** Sig požadavku - pod ním se hlásí stav stahování do fronty ve webu. */
    key?: string | undefined;
    /** S invite kódem se smí stahovat víc proudy, bez něj jedním. */
    isMember?: boolean | undefined;
}

/**
 * /stream pro session se `streams`. `filename` je název BEZ přípony
 * (u videa se k němu přidá id kvality).
 */
export async function PipeSessionStream(
    streams: SessionStream[],
    params: HlsPipeParams,
    filename: string,
    reply: FastifyReply,
): Promise<FastifyReply> {
    const stream = params.index === undefined
        ? streams[0]
        : streams.find(s => s.index === params.index);

    if (!stream) return reply.code(404).send({ err: "err.hls_asset_not_found" });

    const quality = params.quality || "auto";
    const target = quality === "auto"
        // qualities jsou už seřazené od nejlepší (viz ParseMasterPlaylist)
        ? stream.qualities[0]
        : stream.qualities.find(q => q.id === quality || q.label === quality);

    if (!target) return reply.code(400).send({ err: "err.hls_invalid_quality" });

    if (params.mode === "audio") {
        // Zvuk je samostatná stopa ke KAŽDÉ kvalitě zvlášť, takže se musí vzít
        // ta, co patří k vybrané variantě - jinak by se k 1440p videu pustil
        // zvuk od 360p.
        const audio =
            stream.audio.find(a => a.uri && a.groupId === target.audioGroup)
            ?? stream.audio.find(a => a.isDefault && a.uri)
            ?? stream.audio.find(a => a.uri);

        if (!audio?.uri) return reply.code(400).send({ err: "err.hls_no_audio_only_rendition" });

        console.log(`HLS: piping audio asset ${stream.index} (${target.id})`);
        return PipeHLS(audio.uri, reply, { filename });
    }

    console.log(`HLS: piping asset ${stream.index} v kvalitě ${target.id}`);
    return PipeHLS(target.uri, reply, { filename: `${filename}-${target.id}` });
}
