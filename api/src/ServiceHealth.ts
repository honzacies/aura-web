import { SoundCloudCli, HeroHeroCli } from "../index.js";
import { GetVideoInfo, IsYouTubeError } from "./sites/YouTube/YouTubeClient.js";

/**
 * Stav integrací pro dlaždice v Tool Suite.
 *
 * Kontrola běží na pozadí nejvýš jednou za minutu - panel se načítá každých
 * 10 s a na odpověď čeká 5 s, takže čekat na SoundCloud (až 15 s timeout)
 * přímo v něm nejde. První načtení proto ukáže "unknown" (ověřuji…).
 */

export type HealthStatus = "ok" | "error" | "unknown";

const CHECK_INTERVAL_MS = 60_000;

function Cached(check: () => Promise<boolean>): () => HealthStatus {
    let status: HealthStatus = "unknown";
    let checkedAt = 0;
    let running = false;
    return () => {
        if (!running && Date.now() - checkedAt > CHECK_INTERVAL_MS) {
            running = true;
            check()
                .then(ok => { status = ok ? "ok" : "error"; }, () => { status = "error"; })
                .finally(() => { checkedAt = Date.now(); running = false; });
        }
        return status;
    };
}

/** Veřejná skladba, která existuje roky - jde jen o to, jestli projde API. */
const SOUNDCLOUD_TEST_TRACK = "https://soundcloud.com/forss/flickermood";
/** "Me at the zoo" - první video na YouTube. */
const YOUTUBE_TEST_VIDEO = "jNQXAC9IVRw";

// celá cesta jako při stahování, včetně záložního mobilního client_id
export const SoundCloudHealth = Cached(async () =>
    typeof await SoundCloudCli.requestStartDownloadTransaction(SOUNDCLOUD_TEST_TRACK) === "object");

// neexistující post: odpověď "not found" znamená, že API odpovídá
export const HeroHeroHealth = Cached(async () =>
    await HeroHeroCli.getPost("aura-health-check") === "herohero_post_not_found");

export const YouTubeHealth = Cached(async () =>
    !IsYouTubeError(await GetVideoInfo(YOUTUBE_TEST_VIDEO)));
