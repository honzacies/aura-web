import { SeshManager, SoundCloudCli } from "../../../../index.js";
import { GenerateSessionKey } from "../../../utils/SessionManager.js";

export default async function SoundCloudPlaylistExtractor(url: string) {
    const res = await SoundCloudCli.requestStartDownloadTransaction(url);

    if (typeof res === "string" || !res) {
        return { res: null, key: null, err: `err.${typeof res === "string" ? res : "soundcloud_invalid_content_url"}` };
    }

    const key = GenerateSessionKey();
    SeshManager.saveSession(key, { content: "SoundCloudPlaylist", codecs: res.media?.transcodings });

    return { res: res, key: key };
}
