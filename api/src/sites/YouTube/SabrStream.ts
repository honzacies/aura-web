import { SabrStream } from "googlevideo/sabr-stream";
import { EnabledTrackTypes } from "googlevideo/utils";
import type { SabrFormat } from "googlevideo/shared-types";
import { Upstream } from "../../utils/Upstream.js";
import { GetYouTubeSession } from "./YouTubeSession.js";
import type { SabrSession, YouTubeFormat } from "./YouTubeClient.js";

/**
 * SABR (Server-side Adaptive Bitrate) - cesta, na kterou YouTube postupně
 * převádí všechno. Formát nemá vlastní URL; místo toho se na jednu adresu
 * posílá protobuf požadavek („chci tenhle itag od téhle vteřiny") a odpověď
 * chodí jako UMP stream, ze kterého se skládají segmenty.
 *
 * Protokol neimplementujeme - dělá to `googlevideo` od autora youtubei.js.
 * Nám z něj padá rovnou `ReadableStream`, takže zbytek cesty (pipe klientovi,
 * spojení stop v prohlížeči přes ffmpeg.wasm) zůstává stejný jako u HLS.
 *
 * PO token je tady povinný - bez něj SABR neprojde vůbec.
 */

/** Náš formát -> formát, jak ho čeká googlevideo. */
function ToSabrFormat(format: YouTubeFormat): SabrFormat {
    return {
        itag: format.itag,
        lastModified: format.lastModified,
        bitrate: format.bitrate,
        approxDurationMs: format.durationMs,
        mimeType: format.mimeType,
        contentLength: format.size,
        ...(format.xtags ? { xtags: format.xtags } : {}),
        ...(format.height !== null ? { height: format.height } : {}),
    };
}

/**
 * Stáhne jednu stopu (obraz nebo zvuk) přes SABR.
 *
 * googlevideo vybírá vždycky dvojici obraz + zvuk, i když se posílá jen jedna
 * stopa - tu druhou pak zahodí podle `enabledTrackTypes`. Proto se mu předávají
 * oba seznamy a jako protějšek se bere nejlepší dostupný formát.
 */
export async function SabrTrackStream(
    sabr: SabrSession,
    video: YouTubeFormat[],
    audio: YouTubeFormat[],
    target: YouTubeFormat,
    wantsAudio: boolean,
): Promise<ReadableStream<Uint8Array>> {
    const session = await GetYouTubeSession();
    if (!session) throw new Error("SABR potřebuje PO token (kontejner potoken, YT_SESSION_SERVER).");

    const counterpart = (wantsAudio ? video : audio)[0];
    if (!counterpart) throw new Error("SABR potřebuje obraz i zvuk, jeden z nich chybí.");

    const stream = new SabrStream({
        // přes Upstream = přes WARP a s timeoutem do hlaviček (tělo se streamuje dlouho)
        fetch: (input, init) => Upstream(input as string | URL | Request, init as RequestInit, false),
        serverAbrStreamingUrl: sabr.url,
        videoPlaybackUstreamerConfig: sabr.ustreamerConfig,
        clientInfo: sabr.clientInfo,
        poToken: session.poToken,
        durationMs: target.durationMs,
        formats: [...video, ...audio].map(ToSabrFormat),
    });

    const { videoStream, audioStream } = await stream.start({
        videoFormat: wantsAudio ? counterpart.itag : target.itag,
        audioFormat: wantsAudio ? target.itag : counterpart.itag,
        enabledTrackTypes: wantsAudio ? EnabledTrackTypes.AUDIO_ONLY : EnabledTrackTypes.VIDEO_ONLY,
    });

    // Session vypršela - další pokus si musí vyžádat čerstvou player response
    stream.on("reloadPlayerResponse", () => console.error("YouTube SABR: session vypršela, stream končí"));

    return wantsAudio ? audioStream : videoStream;
}
