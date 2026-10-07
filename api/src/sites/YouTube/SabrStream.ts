import { SabrStream } from "googlevideo/sabr-stream";
import { EnabledTrackTypes } from "googlevideo/utils";
import type { SabrFormat } from "googlevideo/shared-types";
import { Upstream } from "../../utils/Upstream.js";
import { GetVideoPoToken } from "./YouTubeSession.js";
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

/**
 * Kolik bajtů pustíme klientovi najednou. Kolik dat pošle YouTube v jedné
 * odpovědi, si řídí server sám (u krátkého videa klidně všechno naráz) - tímhle
 * se to aspoň nepředává dál v jednom obřím kusu.
 */
const CHUNK_BYTES = 8 * 1024 * 1024;

/**
 * Stream, který nespadne na konci stahování.
 *
 * Když od YouTube dorazí všechna data, googlevideo pošle ještě jeden požadavek,
 * dostane prázdnou odpověď a hodí „No media parts or protocol updates received
 * from server" - i když je soubor celý. Tady se proto hlídá, kolik bajtů už
 * prošlo: máme-li všechno, stream se normálně zavře, jinak se chyba pošle dál.
 */
function Resilient(source: ReadableStream<Uint8Array>, expected: number, label: string, stop: () => void): ReadableStream<Uint8Array> {
    const reader = source.getReader();
    /**
     * Jakmile tenhle stream skončí (dojede, spadne, nebo ho klient zavře),
     * musí se zastavit i googlevideo. Bez toho si dál říká o segmenty, cpe je
     * do zavřeného controlleru a logy zasype „Invalid state: Controller is
     * already closed" i s marnými pokusy o zopakování.
     */
    let stopped = false;
    const Stop = () => {
        if (stopped) return;
        stopped = true;
        try { stop(); } catch { /* `abort()` shodí vnitřní stream chybou, ta už nikoho nezajímá */ }
    };
    let sent = 0;
    let rest: Uint8Array | null = null;

    /** Pošle klientovi nejvýš CHUNK_BYTES a zbytek si nechá na příště. */
    const Emit = (controller: ReadableStreamDefaultController<Uint8Array>, data: Uint8Array) => {
        const piece = data.subarray(0, CHUNK_BYTES);
        rest = data.length > CHUNK_BYTES ? data.subarray(CHUNK_BYTES) : null;
        sent += piece.length;
        controller.enqueue(piece);
    };

    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            if (rest) return Emit(controller, rest);

            let result: Awaited<ReturnType<typeof reader.read>>;
            try {
                result = await reader.read();
            } catch (err: any) {
                const complete = expected > 0 && sent >= expected;
                // „attestation required" = YouTube přestal věřit PO tokenu, ne chyba u nás
                const hint = String(err?.message ?? "").includes("attestation") ? " (YouTube chce důvěryhodnější PO token)" : "";
                const message = `YouTube SABR (${label}): ${(sent / 1024 / 1024).toFixed(1)} z ${(expected / 1024 / 1024).toFixed(1)} MB, konec - ${err?.message ?? err}${hint}`;
                Stop();
                if (complete) { console.log(message); controller.close(); } else { console.error(message); controller.error(err); }
                return;
            }

            if (result.done) {
                console.log(`YouTube SABR (${label}): hotovo, ${(sent / 1024 / 1024).toFixed(1)} MB`);
                Stop();
                controller.close();
                return;
            }
            Emit(controller, result.value);
        },
        cancel(reason) {
            const closed = reader.cancel(reason).catch(() => undefined);
            Stop();
            return closed;
        },
    });
}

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
    /** ID videa - PO token musí být vázaný na něj, jinak ho YouTube neuzná. */
    videoId: string,
    /** Jen pro test - jinak se bere skutečný `fetch` přes WARP a token z kontejneru. */
    deps?: { fetch?: typeof fetch; poToken?: string },
): Promise<ReadableStream<Uint8Array>> {
    const poToken = deps?.poToken ?? await GetVideoPoToken(videoId);
    if (!poToken) throw new Error("SABR potřebuje PO token (kontejner potoken, YT_SESSION_SERVER).");

    const counterpart = (wantsAudio ? video : audio)[0];
    if (!counterpart) throw new Error("SABR potřebuje obraz i zvuk, jeden z nich chybí.");

    const stream = new SabrStream({
        // přes Upstream = přes WARP a s timeoutem do hlaviček (tělo se streamuje dlouho)
        fetch: deps?.fetch ?? ((input, init) => Upstream(input as string | URL | Request, init as RequestInit, false)),
        serverAbrStreamingUrl: sabr.url,
        videoPlaybackUstreamerConfig: sabr.ustreamerConfig,
        clientInfo: sabr.clientInfo,
        poToken,
        durationMs: target.durationMs,
        formats: [...video, ...audio].map(ToSabrFormat),
    });

    const { videoStream, audioStream } = await stream.start({
        videoFormat: wantsAudio ? counterpart.itag : target.itag,
        audioFormat: wantsAudio ? target.itag : counterpart.itag,
        enabledTrackTypes: wantsAudio ? EnabledTrackTypes.AUDIO_ONLY : EnabledTrackTypes.VIDEO_ONLY,
        // Výchozích 10 pokusů znamená, že mrtvý stream drží klienta skoro minutu.
        maxRetries: 3,
    });

    // Session vypršela - další pokus si musí vyžádat čerstvou player response
    stream.on("reloadPlayerResponse", () => console.error("YouTube SABR: session vypršela, stream končí"));
    stream.on("streamProtectionStatusUpdate", data => {
        // 1 = token uznaný; vyšší číslo znamená, že YouTube chce lepší PO token
        // a po pár MB přestane posílat data (viz [[youtube-po-token]]).
        if ((data.status ?? 0) > 1) console.warn(`YouTube SABR: PO token neuznaný (ochrana ${data.status}), stream nemusí dojet do konce`);
    });

    const track = wantsAudio ? audioStream : videoStream;
    return Resilient(track, target.size, `${target.itag} ${wantsAudio ? "zvuk" : "obraz"}`, () => stream.abort());
}

/**
 * Ověření PO tokenu v testu klientů: zkusí přes SABR stáhnout kousek videa
 * a vrátí, co na to YouTube. `ochrana 1` = token uznaný; vyšší číslo znamená,
 * že projde jen pár MB a pak server přestane posílat data.
 */
export async function SabrProbe(sabr: SabrSession, rawFormats: any[], poToken: string): Promise<string> {
    const formats: SabrFormat[] = rawFormats
        .filter(f => f?.itag && f?.content_length)
        .map(f => ({
            itag: Number(f.itag),
            lastModified: String(f.last_modified_ms ?? ""),
            bitrate: Number(f.bitrate ?? 0),
            approxDurationMs: Number(f.approx_duration_ms ?? 0),
            mimeType: String(f.mime_type ?? ""),
            contentLength: Number(f.content_length),
            ...(f.xtags ? { xtags: String(f.xtags) } : {}),
            ...(f.height ? { height: Number(f.height) } : {}),
        }));

    const video = formats.find(f => f.mimeType?.startsWith("video/"));
    const audio = formats.find(f => f.mimeType?.startsWith("audio/"));
    if (!video || !audio) return "SABR: chybí obraz nebo zvuk";

    let protection = "?";
    const stream = new SabrStream({
        fetch: (input, init) => Upstream(input as string | URL | Request, init as RequestInit, false),
        serverAbrStreamingUrl: sabr.url,
        videoPlaybackUstreamerConfig: sabr.ustreamerConfig,
        clientInfo: sabr.clientInfo,
        poToken,
        durationMs: video.approxDurationMs,
        formats,
    });
    stream.on("streamProtectionStatusUpdate", data => { protection = String(data.status ?? "?"); });

    try {
        const { videoStream } = await stream.start({
            videoFormat: video.itag,
            audioFormat: audio.itag,
            enabledTrackTypes: EnabledTrackTypes.VIDEO_ONLY,
            maxRetries: 1,
        });
        const reader = videoStream.getReader();
        let bytes = 0;
        while (bytes < 2_000_000) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.length;
        }
        await reader.cancel().catch(() => undefined);
        stream.abort();
        return `SABR ochrana ${protection}, staženo ${(bytes / 1024 / 1024).toFixed(1)} MB`;
    } catch (err: any) {
        stream.abort();
        return `SABR ochrana ${protection}, selhalo: ${String(err?.message ?? err).slice(0, 60)}`;
    }
}
