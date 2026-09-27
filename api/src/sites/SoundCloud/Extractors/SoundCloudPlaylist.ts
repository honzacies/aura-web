import { SeshManager, SoundCloudCli } from "../../../../index.js";
import { ExtractFailed, type ExtractorResult } from "../../../utils/FetchMetadataBasedOffContentType.js";

interface PlaylistTrack {
    id: number;
    title?: string;
    [key: string]: unknown;
}

/**
 * Playlist (set): metadata + seznam skladeb pro kartu. Stahuje se po skladbách —
 * web si pro každou řekne o vlastní sig přes /download (sig platí 5 min, dlouhý
 * playlist by ve frontě vypršel), takže session playlistu nic nestreamuje.
 */
export default async function SoundCloudPlaylistExtractor(url: string): Promise<ExtractorResult> {
    const res = await SoundCloudCli.requestStartDownloadTransaction(url);

    if (typeof res === "string" || !res) {
        return ExtractFailed(`err.${typeof res === "string" ? res : "soundcloud_invalid_content_url"}`);
    }

    // Pahýly `{ id, kind }` (bez názvu) doplnit plnými detaily, pořadí zůstává podle playlistu.
    const tracks = (res.tracks ?? []) as PlaylistTrack[];
    const stubIds = tracks.filter((t) => !t.title).map((t) => t.id);
    const filled = new Map((await SoundCloudCli.fetchTracks(stubIds)).map((t) => [t.id, t]));
    res.tracks = tracks.map((t) => (t.title ? t : filled.get(t.id))).filter(Boolean);

    const key = SeshManager.create({ content: "SoundCloudPlaylist", codecs: [] });

    return { res: res, key: key };
}
