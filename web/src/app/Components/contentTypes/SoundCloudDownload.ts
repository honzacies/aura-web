import { FetchStreamBytes, PostDownload } from "../api";
import { RemuxAudio, SaveBlob, type TrackInput } from "../Ffmpeg";
import { EstimateBytes, RunQueued } from "../DownloadQueue";
import type { SoundCloudTrack, Transcoding } from "./SoundCloudTrack";

/**
 * Stažení jedné SoundCloud skladby (stream → obal → remux s tagy → uložení).
 * Sdílí ji karta skladby i karta playlistu, ať se to dělá jen jednou.
 */

export const PRESET_LABELS: Record<string, string> = {
    aac_160k: "AAC 160kbps",
    aac_96k: "AAC 96kbps",
    mp3_1_0: "MP3 128kbps",
    mp3_0_1: "MP3 128kbps",
    mp3_0_0: "MP3 128kbps",
};

/**
 * Co jde nabídnout ke stažení. `abr_sq` je master playlist (`audio/mpegurl`)
 * přepínající mezi stejnými AAC variantami - anonymnímu klientovi ho SoundCloud
 * nevydá (404), takže by stažení vždycky spadlo.
 */
export function IsDownloadable(t: Transcoding): boolean {
    return t.format.protocol === "hls" && !t.format.mime_type.includes("mpegurl");
}

/** aac_160k -> 160 kbit/s, mp3_* -> 128 kbit/s. Jen pro odhad velikosti ve frontě. */
export function PresetBitrate(preset: string): number | null {
    const kbps = Number(preset.match(/_(\d+)k$/)?.[1]) || (preset.startsWith("mp3") ? 128 : 0);
    return kbps ? kbps * 1000 : null;
}

/** Nejlepší stažitelná kvalita skladby (podle bitrate). */
export function BestPreset(track: SoundCloudTrack): string | null {
    const options = (track.media?.transcodings ?? []).filter(IsDownloadable);
    options.sort((a, b) => (PresetBitrate(b.preset) ?? 0) - (PresetBitrate(a.preset) ?? 0));
    return options[0]?.preset ?? null;
}

export function ArtworkUrl(track: Pick<SoundCloudTrack, "artwork_url">, size = "t500x500"): string {
    return track.artwork_url ? track.artwork_url.replace("-large", `-${size}`) : "";
}

/** Obal se přibalí do tagů; když ho CDN nepustí přes CORS, jde se bez něj. */
async function FetchCover(artworkUrl: string): Promise<TrackInput | undefined> {
    if (!artworkUrl) return undefined;
    try {
        const res = await fetch(artworkUrl);
        if (!res.ok) return undefined;
        const buffer = new Uint8Array(await res.arrayBuffer());
        const ext = res.headers.get("Content-Type")?.includes("png") ? "png" : "jpg";
        return { data: buffer, ext };
    } catch {
        return undefined;
    }
}

/** Čerstvá skladba + sig z /download (sig platí 5 min, proto až těsně před stažením). */
export async function ResolveTrack(permalinkUrl: string): Promise<{ track: SoundCloudTrack; sig: string }> {
    const { ok, json } = await PostDownload(permalinkUrl, "audio");
    if (!ok || !json?.sig) throw new Error("Couldn't load this track.");
    return { track: json.response as SoundCloudTrack, sig: json.sig as string };
}

/**
 * Přidá skladbu do fronty a stáhne ji. `preset: "best"` vybere nejlepší kvalitu
 * až z čerstvých dat. `after` = na co čekat, než se začne (playlist stahuje
 * po jedné) — položka mezitím visí ve frontě jako „waiting".
 */
export function DownloadSoundCloudTrack(
    track: SoundCloudTrack,
    preset: string | "best",
    resolve: () => Promise<{ track: SoundCloudTrack; sig: string }>,
    after?: Promise<unknown>,
): Promise<void> {
    const estimate = EstimateBytes(PresetBitrate(preset === "best" ? BestPreset(track) ?? "" : preset), track.duration / 1000);

    return RunQueued(track.title, "soundcloud", [{ kind: "audio", estimate }], async ({ report, progress, signal }) => {
        await after;
        signal.throwIfAborted();
        report({ phase: "downloading" });

        const fresh = await resolve();
        const chosen = preset === "best" ? BestPreset(fresh.track) : preset;
        if (!chosen) throw new Error("This track can't be downloaded.");
        const artwork = ArtworkUrl(fresh.track);

        const [audio, cover] = await Promise.all([
            FetchStreamBytes({ key: fresh.sig, mode: "audio", quality: chosen, signal }, bytes => progress("audio", bytes)),
            FetchCover(artwork),
        ]);
        progress("audio", audio.data.length, true);
        signal.throwIfAborted();

        const t = fresh.track;
        report({ phase: "remuxing", ratio: 0 });
        const blob = await RemuxAudio(
            { data: audio.data, ext: audio.ext },
            {
                cover,
                tags: {
                    title: t.title,
                    artist: t.publisher_metadata?.artist || t.user.username,
                    album: t.publisher_metadata?.album_title || undefined,
                    genre: t.genre || undefined,
                    date: t.display_date?.slice(0, 4),
                    comment: t.permalink_url,
                },
                onProgress: ratio => report({ ratio }),
            },
        );

        report({ phase: "saving" });
        SaveBlob(blob, `${t.title}.m4a`);
    });
}
