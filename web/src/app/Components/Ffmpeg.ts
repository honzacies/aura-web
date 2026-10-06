"use client";

/**
 * Remux a zápis metadat přes ffmpeg.wasm, celé v prohlížeči.
 *
 * Proč vůbec: server posílá stopy tak, jak přijdou ze zdroje - SoundCloud
 * fMP4/AAC bez tagů, HeroHero zvlášť MPEG-TS obraz a ADTS zvuk. Ani jedno
 * není soubor, který by šlo rovnou uložit a otevřít v přehrávači.
 *
 * Remux nepřekódovává (`-c copy`), jen přebaluje do MP4 a dopisuje tagy,
 * takže je to řádově rychlejší než transkódování.
 */

import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { toBlobURL } from "@ffmpeg/util";

/**
 * Jednovláknové jádro - nevyžaduje COOP/COEP hlavičky (SharedArrayBuffer).
 * Musí být UMD: UMD worker ho načítá přes `importScripts` a jeho fallback
 * na `import()` je ve webpack buildu zaslepený (vždy hodí MODULE_NOT_FOUND).
 */
const CORE_BASE = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd";

/**
 * Knihovna se NEimportuje přes bundler, ale načítá se jako UMD skript
 * z `public/ffmpeg/`.
 *
 * Důvod: `@ffmpeg/ffmpeg` zakládá worker přes `new Worker(new URL(...,
 * import.meta.url))`. Turbopack tenhle zápis staticky analyzuje a při
 * runtime hodnotě spadne na „Cannot find module as expression is too
 * dynamic". Z CDN to taky nejde - worker musí být same-origin, a blob URL
 * zase rozbije relativní importy uvnitř ESM workeru.
 *
 * Typy se importují jen jako `import type`, což se při buildu zahodí.
 */
const FFMPEG_SCRIPT = "/ffmpeg/ffmpeg.js";

declare global {
    interface Window {
        FFmpegWASM?: { FFmpeg: new () => FFmpeg };
    }
}

function LoadScript(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
        if (document.querySelector(`script[data-src="${src}"]`)) { resolve(); return; }

        const script = document.createElement("script");
        script.src = src;
        script.dataset["src"] = src;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`Couldn't load ${src}`));
        document.head.appendChild(script);
    });
}

let instance: FFmpeg | null = null;
let loadingPromise: Promise<FFmpeg> | null = null;

export interface MediaTags {
    title?: string | undefined;
    artist?: string | undefined;
    album?: string | undefined;
    genre?: string | undefined;
    date?: string | undefined;
    comment?: string | undefined;
}

export interface TrackInput {
    data: Uint8Array;
    /** Přípona podle kontejneru - ffmpeg se podle ní rozhoduje (ts, aac, m4a, mp3). */
    ext: string;
}

/** Jádro má pár MB, proto se stahuje až při prvním použití a pak drží. */
export function LoadFfmpeg(onLog?: (message: string) => void): Promise<FFmpeg> {
    if (instance?.loaded) return Promise.resolve(instance);
    if (loadingPromise) return loadingPromise;

    loadingPromise = (async () => {
        await LoadScript(FFMPEG_SCRIPT);
        const FFmpegClass = window.FFmpegWASM?.FFmpeg;
        if (!FFmpegClass) throw new Error("ffmpeg.wasm failed to load (window.FFmpegWASM missing)");

        const ffmpeg = new FFmpegClass();
        // Bez tohohle logu se u selhání nedá zjistit, co ffmpeg vlastně vyčítá.
        ffmpeg.on("log", ({ message }) => {
            console.debug("[ffmpeg]", message);
            onLog?.(message);
        });

        // Worker si UMD build najde sám vedle sebe (/ffmpeg/814.ffmpeg.js),
        // jádro může klidně z CDN - do workeru jde jako blob, takže CORS neřeší.
        const [coreURL, wasmURL] = await Promise.all([
            toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, "text/javascript"),
            toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, "application/wasm"),
        ]);

        await ffmpeg.load({ coreURL, wasmURL });

        instance = ffmpeg;
        return ffmpeg;
    })();

    try {
        return loadingPromise;
    } finally {
        // Při neúspěchu se má jít zkusit znovu, ne si napořád pamatovat chybu.
        loadingPromise.catch(() => { loadingPromise = null; });
    }
}

function TagArgs(tags: MediaTags | undefined): string[] {
    if (!tags) return [];
    return Object.entries(tags)
        .filter(([, value]) => typeof value === "string" && value.trim())
        .flatMap(([key, value]) => ["-metadata", `${key}=${value}`]);
}

async function RunFfmpeg(
    files: Array<{ name: string; data: Uint8Array }>,
    args: string[],
    outputName: string,
    mimeType: string,
    onProgress?: (ratio: number) => void,
): Promise<Blob> {
    const ffmpeg = await LoadFfmpeg();

    const OnProgress = ({ progress }: { progress: number }) => onProgress?.(Math.min(Math.max(progress, 0), 1));
    if (onProgress) ffmpeg.on("progress", OnProgress);

    try {
        for (const file of files) await ffmpeg.writeFile(file.name, file.data);

        const code = await ffmpeg.exec(args);
        if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);

        const output = await ffmpeg.readFile(outputName);
        if (typeof output === "string") throw new Error("ffmpeg returned text instead of data");

        return new Blob([output as BlobPart], { type: mimeType });
    } finally {
        if (onProgress) ffmpeg.off("progress", OnProgress);
        // Virtuální FS přežívá mezi běhy, takže po sobě uklízíme.
        for (const file of [...files.map(f => f.name), outputName]) {
            await ffmpeg.deleteFile(file).catch(() => { });
        }
    }
}

/**
 * Obal pro vložení do zvukového souboru. Jen JPEG/PNG - jiný formát (WebP)
 * MP4 jako attached_pic neunese a přehrávače by obal neukázaly.
 * Nepovede se = soubor bez obalu, stažení kvůli tomu nepadá.
 */
export async function FetchCover(url: string | null | undefined): Promise<TrackInput | undefined> {
    if (!url) return undefined;
    try {
        const res = await fetch(url);
        const type = res.headers.get("Content-Type") ?? "";
        if (!res.ok || !/image\/(jpeg|png)/.test(type)) return undefined;
        return { data: new Uint8Array(await res.arrayBuffer()), ext: type.includes("png") ? "png" : "jpg" };
    } catch {
        return undefined;
    }
}

/**
 * Zvuková stopa + tagy (a volitelně obal) do M4A.
 * `-c:a copy` - zvuk se nepřekódovává, jen přebalí.
 */
export async function RemuxAudio(
    audio: TrackInput,
    options: { tags?: MediaTags; cover?: TrackInput | undefined; onProgress?: (ratio: number) => void } = {},
): Promise<Blob> {
    const input = `input.${audio.ext}`;
    const files = [{ name: input, data: audio.data }];
    const args = ["-i", input];

    if (options.cover) {
        const coverName = `cover.${options.cover.ext}`;
        files.push({ name: coverName, data: options.cover.data });
        args.push("-i", coverName);
    }

    args.push("-map", "0:a:0", "-c:a", "copy");

    if (options.cover) {
        // Obal se do MP4 vkládá jako video stopa označená jako attached_pic
        args.push("-map", "1:v:0", "-c:v", "copy", "-disposition:v:0", "attached_pic");
    }

    args.push(
        ...TagArgs(options.tags),
        "-movflags", "+faststart",
        // .m4a by ffmpeg zvolil muxer ipod, který unese jen AAC/ALAC (MP3 preset by spadl)
        "-f", "mp4",
        "output.m4a",
    );

    return RunFfmpeg(files, args, "output.m4a", "audio/mp4", options.onProgress);
}

/**
 * Oddělený obraz a zvuk do jednoho přehratelného MP4.
 *
 * Tohle je jediná cesta, jak z HeroHero dostat použitelný soubor - server
 * posílá MPEG-TS obraz a ADTS zvuk zvlášť a ani jedno samo o sobě není video
 * se zvukem.
 */
export async function RemuxVideoWithAudio(
    video: TrackInput,
    audio: TrackInput | null,
    options: { tags?: MediaTags; onProgress?: (ratio: number) => void } = {},
): Promise<Blob> {
    const videoName = `video.${video.ext}`;
    const files = [{ name: videoName, data: video.data }];
    const args = ["-i", videoName];

    if (audio) {
        const audioName = `audio.${audio.ext}`;
        files.push({ name: audioName, data: audio.data });
        args.push("-i", audioName);
    }

    args.push("-map", "0:v:0", "-c:v", "copy");
    // aac_adtstoasc si MP4 muxer u ADTS vloží sám; ručně by shodil jiné kodeky (MP3)
    if (audio) args.push("-map", "1:a:0", "-c:a", "copy");

    args.push(
        ...TagArgs(options.tags),
        "-movflags", "+faststart",
        "output.mp4",
    );

    return RunFfmpeg(files, args, "output.mp4", "video/mp4", options.onProgress);
}

/**
 * Libovolný soubor od uživatele přebalí do MP4 (video) nebo M4A (jen zvuk).
 * `-c copy` - nic se nepřekódovává. Titulky a přílohy (MKV) se zahazují,
 * MP4 je většinou neunese; `?` u mapy znamená „jestli existuje".
 *
 * Kodek, který MP4 nesnese (třeba Vorbis), skončí chybou ffmpeg - to je
 * správně, remux bez překódování tam prostě nejde.
 */
export async function RemuxFile(
    input: TrackInput,
    isAudioOnly: boolean,
    onProgress?: (ratio: number) => void,
): Promise<Blob> {
    const inputName = `input.${input.ext}`;
    const outputName = isAudioOnly ? "output.m4a" : "output.mp4";
    const args = isAudioOnly
        // -f mp4: přípona .m4a by jinak vybrala muxer ipod, který MP3/FLAC/Opus odmítne
        ? ["-i", inputName, "-map", "0:a", "-c", "copy", "-movflags", "+faststart", "-f", "mp4", outputName]
        : ["-i", inputName, "-map", "0:v?", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart", outputName];

    return RunFfmpeg([{ name: inputName, data: input.data }], args, outputName, isAudioOnly ? "audio/mp4" : "video/mp4", onProgress);
}

/** Uloží blob na disk pod daným jménem. */
export function SaveBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
