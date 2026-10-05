import SoundCloudTrackExtractor from "../sites/SoundCloud/Extractors/SoundCloudTrack.js";
import SoundCloudPlaylistExtractor from "../sites/SoundCloud/Extractors/SoundCloudPlaylist.js";
import HeroHeroPostExtractor from "../sites/HeroHero/Extractors/HeroHeroPost.js";
import YouTubeVideoExtractor, { YouTubeMusicExtractor } from "../sites/YouTube/Extractors/YouTubeVideo.js";

export interface ExtractorResult {
    res: object | null;
    key: string | null;
    /** Vyplněné jen když extraktor selhal - handler to přeloží na 4xx/5xx. */
    err?: string;
}

/** Neúspěch extraktoru - `err` je kód pro web (`err.…`). */
export function ExtractFailed(err: string): ExtractorResult {
    return { res: null, key: null, err };
}

export async function FetchMetadataBasedOffContentType(
    contentType: string,
    url: string,
): Promise<ExtractorResult> {
    if (contentType === "SoundCloudTrack") {
        return await SoundCloudTrackExtractor(url);
    }
    if (contentType === "SoundCloudPlaylist") {
        return await SoundCloudPlaylistExtractor(url);
    }
    if (contentType === "HeroHeroPost") {
        return await HeroHeroPostExtractor(url);
    }
    if (contentType === "YouTubeVideo") {
        return await YouTubeVideoExtractor(url);
    }
    if (contentType === "YouTubeMusic") {
        return await YouTubeMusicExtractor(url);
    }

    return ExtractFailed("err.unsupported_content_type");
}
