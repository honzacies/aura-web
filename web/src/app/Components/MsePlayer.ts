/**
 * Streamování videa přes MediaSource Extensions.
 *
 * Blob tady nestačí - `URL.createObjectURL(blob)` je neměnný, takže by se
 * muselo čekat na poslední bajt (u hodinového videa stovky MB). MSE umí
 * segmenty přidávat za běhu, takže se hraje od prvních fragmentů.
 *
 * HeroHero dodává zvuk jako SAMOSTATNOU stopu (obraz MPEG-TS, zvuk ADTS/AAC),
 * proto dva SourceBuffery a dva paralelní requesty.
 */

import { RequestStream, StreamErrorText, type StreamRequest } from "./api";

/** Dokdy dopředu se smí plnit buffer, než se čtení pozastaví (sekundy). */
const BUFFER_AHEAD_SECONDS = 60;
/** Kolik odehraného obsahu se nechává za přehrávací hlavou (sekundy). */
const KEEP_BEHIND_SECONDS = 30;

export interface MseOptions {
    sig: string;
    index: number;
    quality: string;
    /** CODECS z master playlistu, např. `avc1.42c01e,mp4a.40.2`. */
    codecs: string | null;
    /** Délka z metadat - MSE ji sám nezjistí, bez ní nefunguje posuvník. */
    duration?: number | undefined;
    onProgress?: (bytes: number) => void;
    onPlayable?: () => void;
    onError?: (error: Error) => void;
    /** false = po načtení nechat stát (přepnutí kvality u pozastaveného videa). */
    autoplay?: boolean;
}

function SplitCodecs(codecs: string | null): { video: string; audio: string } {
    const parts = (codecs ?? "").split(",").map(c => c.trim()).filter(Boolean);
    const video = parts.find(c => c.startsWith("avc1") || c.startsWith("hvc1") || c.startsWith("hev1"));
    const audio = parts.find(c => c.startsWith("mp4a") || c.startsWith("opus"));
    // Fallback na nejběžnější kombinaci, kdyby master playlist CODECS neuvedl
    return { video: video ?? "avc1.42c01e", audio: audio ?? "mp4a.40.2" };
}

/**
 * Kontejner se pozná z prvních bajtů stopy, ne z playlistu.
 *
 * HLS se liší zdroj od zdroje: SoundCloud posílá fMP4, HeroHero MPEG-TS pro
 * obraz a holé ADTS/AAC pro zvuk. Podstrčit MSE špatný MIME znamená, že
 * segmenty tiše spolkne a nic nezabufferuje.
 */
function SniffMime(chunk: Uint8Array, kind: "video" | "audio", codecs: string | null): string | null {
    const { video, audio } = SplitCodecs(codecs);

    // MPEG-TS - pakety po 188 B začínají sync bajtem 0x47
    if (chunk[0] === 0x47) {
        return kind === "video" ? `video/mp2t; codecs="${video}"` : null;
    }

    // ISO BMFF - `ftyp` (init segment) nebo `styp` (fragment)
    const box = String.fromCharCode(...Array.from(chunk.subarray(4, 8)));
    if (box === "ftyp" || box === "styp") {
        return kind === "video" ? `video/mp4; codecs="${video}"` : `audio/mp4; codecs="${audio}"`;
    }

    // WebM/Matroska - EBML hlavička. YouTube takhle posílá vp9 obraz a opus zvuk.
    // Přesný řetězec kodeku tu stačí hrubý („vp9", „opus"), MSE ho takhle bere.
    if (chunk[0] === 0x1a && chunk[1] === 0x45 && chunk[2] === 0xdf && chunk[3] === 0xa3) {
        return kind === "video" ? 'video/webm; codecs="vp9"' : 'audio/webm; codecs="opus"';
    }

    // ADTS AAC, případně uvozené ID3 tagem
    const isId3 = chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33;
    const isAdts = chunk[0] === 0xff && ((chunk[1] ?? 0) & 0xf6) === 0xf0;
    if (isId3 || isAdts) return "audio/aac";

    // MPEG audio (MP3)
    if (chunk[0] === 0xff && ((chunk[1] ?? 0) & 0xe0) === 0xe0) return "audio/mpeg";

    return null;
}

function WaitForUpdateEnd(buffer: SourceBuffer): Promise<void> {
    return new Promise(resolve => {
        if (!buffer.updating) { resolve(); return; }
        const done = () => { buffer.removeEventListener("updateend", done); resolve(); };
        buffer.addEventListener("updateend", done);
    });
}

function BufferedEnd(buffer: SourceBuffer): number {
    const ranges = buffer.buffered;
    return ranges.length > 0 ? ranges.end(ranges.length - 1) : 0;
}

interface OpenTrack {
    reader: ReadableStreamDefaultReader<Uint8Array>;
    mime: string;
    first: Uint8Array;
}

/**
 * Připojí stream k <video>. Vrací funkci, která všechno zruší (odpojí
 * requesty i MediaSource) - volat při přepnutí assetu nebo odchodu.
 */
export function AttachMseStream(video: HTMLVideoElement, options: MseOptions): () => void {
    const controller = new AbortController();
    const mediaSource = new MediaSource();
    const objectUrl = URL.createObjectURL(mediaSource);
    let totalBytes = 0;
    let announcedPlayable = false;

    video.src = objectUrl;

    const Fail = (err: unknown) => {
        if (controller.signal.aborted) return;
        console.error("MSE: stream selhal", err);
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
    };

    /** Přidá chunk a poradí si s tím, že se buffer zaplní. */
    async function Append(buffer: SourceBuffer, chunk: Uint8Array): Promise<void> {
        await WaitForUpdateEnd(buffer);
        if (controller.signal.aborted) return;

        try {
            buffer.appendBuffer(chunk as BufferSource);
        } catch (err) {
            if (!(err instanceof DOMException) || err.name !== "QuotaExceededError") throw err;

            // Buffer je plný - zahodit, co je za přehrávací hlavou, a zkusit znovu.
            const cutoff = Math.max(0, video.currentTime - KEEP_BEHIND_SECONDS);
            if (cutoff > 0) {
                buffer.remove(0, cutoff);
                await WaitForUpdateEnd(buffer);
            }
            if (controller.signal.aborted) return;
            buffer.appendBuffer(chunk as BufferSource);
        }

        await WaitForUpdateEnd(buffer);
    }

    /** Otevře stopu a přečte první chunk, aby šel poznat kontejner. */
    async function OpenTrack(kind: "video" | "audio", request: StreamRequest): Promise<OpenTrack | null> {
        const response = await RequestStream({ ...request, signal: controller.signal });
        if (!response.ok) {
            const body = await response.json().catch(() => null);
            throw new Error(StreamErrorText(body?.err, response.status));
        }
        if (!response.body) throw new Error("The server sent no data.");

        const reader = response.body.getReader();
        const first = await reader.read();
        if (first.done || !first.value) return null;

        const mime = SniffMime(first.value, kind, options.codecs);
        if (!mime) {
            const head = [...first.value.subarray(0, 4)].map(b => b.toString(16)).join(" ");
            throw new Error(`Unknown ${kind} container (first bytes: ${head})`);
        }
        if (!MediaSource.isTypeSupported(mime)) throw new Error(`Your browser can't play ${mime}`);

        return { reader, mime, first: first.value };
    }

    /** Dočte zbytek stopy do jejího bufferu. */
    async function Pump(buffer: SourceBuffer, track: OpenTrack) {
        totalBytes += track.first.length;
        options.onProgress?.(totalBytes);
        await Append(buffer, track.first);

        while (!controller.signal.aborted) {
            // Nestahovat donekonečna dopředu - jinak se zbytečně pálí data
            // a u dlouhých videí se naráží na limit bufferu.
            while (!controller.signal.aborted && BufferedEnd(buffer) - video.currentTime > BUFFER_AHEAD_SECONDS) {
                await new Promise(r => setTimeout(r, 500));
            }
            if (controller.signal.aborted) break;

            const { done, value } = await track.reader.read();
            if (done || !value) break;

            totalBytes += value.length;
            options.onProgress?.(totalBytes);
            await Append(buffer, value);
        }
    }

    const OnCanPlay = () => {
        if (announcedPlayable) return;
        announcedPlayable = true;
        options.onPlayable?.();
        if (options.autoplay === false) return;
        void video.play().catch(() => { /* autoplay může být zakázaný, ovládání zůstává */ });
    };
    video.addEventListener("canplay", OnCanPlay);

    async function Start() {
        // Délka musí být známá dřív, než začnou chodit segmenty - fMP4 z HLS
        // ji v sobě nemá (mvhd.duration = 0) a posuvník by byl k ničemu.
        if (options.duration && Number.isFinite(options.duration)) {
            mediaSource.duration = options.duration;
        }

        const base = { key: options.sig, index: options.index, quality: options.quality } as const;

        // Obě stopy se musí otevřít DŘÍV, než se založí jakýkoli SourceBuffer:
        // jakmile do prvního bufferu něco přiteče, Chrome už další nepřijme
        // (addSourceBuffer spadne na QuotaExceededError). Proto se nejdřív jen
        // přečte první chunk z obou, teprve pak se zakládají buffery.
        const [videoTrack, audioTrack] = await Promise.all([
            OpenTrack("video", { ...base, mode: "video" }),
            // Zvuk je volitelný - když ho zdroj nemá, obraz poběží bez něj.
            OpenTrack("audio", { ...base, mode: "audio" }).catch(err => {
                console.warn("MSE: zvuková stopa se nepřipojila", err);
                return null;
            }),
        ]);

        if (controller.signal.aborted) return;
        if (!videoTrack) throw new Error("The video track never arrived.");

        const videoBuffer = mediaSource.addSourceBuffer(videoTrack.mime);
        const audioBuffer = audioTrack ? mediaSource.addSourceBuffer(audioTrack.mime) : null;

        await Promise.all([
            Pump(videoBuffer, videoTrack),
            audioBuffer && audioTrack ? Pump(audioBuffer, audioTrack) : Promise.resolve(),
        ]);

        if (!controller.signal.aborted && mediaSource.readyState === "open") mediaSource.endOfStream();
    }

    mediaSource.addEventListener("sourceopen", () => {
        if (controller.signal.aborted) return;
        Start().catch(Fail);
    });

    return () => {
        controller.abort();
        video.removeEventListener("canplay", OnCanPlay);
        try {
            if (mediaSource.readyState === "open") mediaSource.endOfStream();
        } catch { /* už zavřený */ }
        URL.revokeObjectURL(objectUrl);
        video.removeAttribute("src");
        video.load();
    };
}
