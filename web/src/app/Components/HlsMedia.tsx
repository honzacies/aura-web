"use client";

/**
 * Sdílené pro služby s HLS videem (obraz a zvuk zvlášť): HeroHero, YouTube.
 * Přehrávač přes MSE, menu kvalit a stažení do MP4 přes frontu.
 */

import { Button, Popover, Spinner } from "@heroui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { FetchStreamBytes } from "./api";
import { EstimateBytes, RunQueued, type QueueItem } from "./DownloadQueue";
import { type MediaTags, RemuxAudio, RemuxVideoWithAudio, SaveBlob } from "./Ffmpeg";
import { MediaControls } from "./MediaControls";
import { AttachMseStream } from "./MsePlayer";

export interface HlsQuality {
    id: string;
    label: string;
    height: number | null;
    bandwidth: number;
    codecs: string | null;
}

export interface HlsStream {
    /** Klient ho posílá do /stream jako `index`. */
    index: number;
    duration: number | null;
    qualities: HlsQuality[];
    hasAudioOnly: boolean;
}

/**
 * Strop kvality pro přehrávání v kartě: 1440p/4K by 60 s dopředu nacpalo přes
 * ~150 MB limit SourceBufferu v Chromu. Plnou kvalitu dává stažení.
 */
const PLAYBACK_MAX_HEIGHT = 1080;

/** Jak dlouho bez pohybu myši, než se ovládání přes hrající video schová. */
const CONTROLS_IDLE_MS = 2500;

/** Zvuk bitrate v masteru neudává - typická hodnota jen pro odhad velikosti ve frontě. */
const AUDIO_BITRATE_ESTIMATE = 128_000;

/** Nejlepší kvalita do 1080p, h264 přednostně (vp9 z HLS prohlížeče přes MSE nepřehrají všechny). */
function PlaybackQuality(qualities: HlsQuality[]): HlsQuality | undefined {
    const fits = (q: HlsQuality) => q.height !== null && q.height <= PLAYBACK_MAX_HEIGHT;
    // qualities jsou z API seřazené od nejlepší
    return qualities.find(q => fits(q) && q.codecs?.startsWith("avc1"))
        ?? qualities.find(fits)
        ?? qualities.at(-1);
}

interface VideoPlayerProps {
    sig: string;
    /** `null` = API k assetu metadata neposlalo, přehraje se v kvalitě „auto". */
    stream: HlsStream | null;
    index: number;
    thumbnail: string;
    title: string;
}

/**
 * Přehrávač přes MSE - nečeká se na stažení celého souboru, segmenty jdou do
 * bufferu průběžně a jakmile prohlížeč hlásí `canplay`, video se rozjede.
 * Při přepnutí na jiné video ho rodič přemountuje (`key`), stav tím začne načisto.
 */
export function VideoPlayer({ sig, stream, index, thumbnail, title }: VideoPlayerProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [isPlayable, setIsPlayable] = useState(false);
    const [loadedBytes, setLoadedBytes] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [isOutsideBuffer, setIsOutsideBuffer] = useState(false);
    const [isPlaying, setIsPlaying] = useState(false);
    const [isIdle, setIsIdle] = useState(false);

    const videoRef = useRef<HTMLVideoElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const detachRef = useRef<(() => void) | null>(null);
    const idleTimerRef = useRef<number | undefined>(undefined);

    // Stahování musí skončit i při odchodu z komponenty, ne až samo doběhne.
    useEffect(() => () => { detachRef.current?.(); detachRef.current = null; }, []);

    /** Ovládání se schová po chvíli bez myši/klávesnice - ale jen když video hraje. */
    const WakeControls = useCallback(() => {
        setIsIdle(false);
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = window.setTimeout(() => setIsIdle(true), CONTROLS_IDLE_MS);
    }, []);

    // klávesové zkratky (MediaControls) mají ovládání taky ukázat
    useEffect(() => {
        document.addEventListener("keydown", WakeControls);
        return () => {
            document.removeEventListener("keydown", WakeControls);
            window.clearTimeout(idleTimerRef.current);
        };
    }, [WakeControls]);

    const areControlsHidden = isIdle && isPlaying;

    function Load() {
        const element = videoRef.current;
        if (!element) return;

        const playback = PlaybackQuality(stream?.qualities ?? []);

        detachRef.current?.();
        setError(null);
        setLoadedBytes(0);
        setIsPlayable(false);
        setIsOpen(true);

        detachRef.current = AttachMseStream(element, {
            sig,
            index,
            quality: playback?.id ?? "auto",
            codecs: playback?.codecs ?? null,
            duration: stream?.duration ?? undefined,
            onProgress: setLoadedBytes,
            onPlayable: () => setIsPlayable(true),
            onError: err => { setError(err.message); setIsOpen(false); },
        });
    }

    /**
     * Stojí přehrávací hlava mimo načtené úseky? Proxy posílá segmenty od
     * začátku po sobě, takže skok dopředu čeká, než tam stahování dojde.
     * Krátké zaseknutí uvnitř načteného úseku se za „mimo" nepočítá.
     */
    function CheckOutsideBuffer() {
        const video = videoRef.current;
        if (!video) return;
        const { buffered, currentTime } = video;
        let isCovered = false;
        for (let i = 0; i < buffered.length; i++) {
            if (buffered.start(i) <= currentTime && currentTime < buffered.end(i) - 0.5) isCovered = true;
        }
        setIsOutsideBuffer(!isCovered);
    }

    return (
        // biome-ignore lint/a11y/noStaticElementInteractions: jen ukazuje ovládání, samo nic neovládá
        <div
            ref={containerRef}
            onMouseMove={WakeControls}
            onTouchStart={WakeControls}
            onMouseLeave={() => setIsIdle(true)}
            className={`relative flex h-full w-full items-center justify-center bg-black/40 [&:fullscreen]:bg-black ${areControlsHidden ? "cursor-none" : ""}`}
        >
            {/* Element musí existovat dřív, než na něj MSE sáhne - proto se jen schovává */}
            {/* biome-ignore lint/a11y/useMediaCaption: titulky zdroje nedodávají */}
            <video
                ref={videoRef}
                playsInline
                onPlay={() => { setIsPlaying(true); WakeControls(); }}
                onPause={() => setIsPlaying(false)}
                onSeeking={CheckOutsideBuffer}
                onWaiting={CheckOutsideBuffer}
                onCanPlay={() => setIsOutsideBuffer(false)}
                onPlaying={() => setIsOutsideBuffer(false)}
                className={`h-full w-full object-contain ${isPlayable ? "" : "hidden"}`}
            />

            {/* pointer-events-none: posuvník pod tím musí jít dál ovládat (třeba vrátit se zpátky) */}
            {isPlayable && isOutsideBuffer && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/40 p-6 text-center">
                    <Spinner size="lg" />
                    <p className="max-w-sm text-xs text-white/80">
                        Buffering… The proxy streams the video in chunks from the start, so it
                        probably hasn't reached this part yet. If you're waiting too long, the
                        data just didn't arrive yet - give it a moment or seek back.
                    </p>
                </div>
            )}

            {isOpen && isPlayable && (
                <div className={`absolute right-0 bottom-0 left-0 z-10 bg-gradient-to-b from-transparent to-black/90 p-2 transition-opacity duration-300 ${areControlsHidden ? "pointer-events-none opacity-0" : "opacity-100"}`}>
                    <MediaControls mediaRef={videoRef} fallbackDuration={stream?.duration ?? undefined} fullscreenRef={containerRef} />
                </div>
            )}

            {!isPlayable && thumbnail && (
                <img src={thumbnail} alt={title} draggable={false} className="absolute inset-0 h-full w-full object-cover" />
            )}

            {!isPlayable && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/30 p-4 text-center">
                    {isOpen ? (
                        <>
                            <Spinner size="lg" />
                            <p className="text-xs text-white">{(loadedBytes / 1024 / 1024).toFixed(1)} MB</p>
                        </>
                    ) : (
                        <>
                            <button type="button" aria-label="Play" onClick={Load} className="cursor-pointer transition-transform hover:scale-110">
                                <svg xmlns="http://www.w3.org/2000/svg" height="48px" viewBox="0 -960 960 960" width="48px" aria-hidden="true" className="fill-white"><path d="M320-258v-450q0-14 9-22t21-8q4 0 8 1t8 3l354 226q7 5 10.5 11t3.5 14q0 8-3.5 14T720-458L366-232q-4 2-8 3t-8 1q-12 0-21-8t-9-22Z" /></svg>
                            </button>
                            {error && <p className="max-w-sm rounded-xl bg-danger/80 px-3 py-1 text-xs text-white">{error}</p>}
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

interface QueueVideoDownloadOptions {
    sig: string;
    stream: HlsStream | null;
    quality: string;
    isAudio: boolean;
    /** Název souboru bez přípony. */
    name: string;
    tags: MediaTags;
    source: QueueItem["source"];
}

/**
 * Stažení do fronty. Server posílá obraz a zvuk odděleně (MPEG-TS + ADTS)
 * - ani jedno není samo o sobě použitelný soubor, spojí se až tady přes
 * ffmpeg.wasm, `-c copy`, takže se nic nepřekódovává.
 */
export function QueueVideoDownload({ sig, stream, quality, isAudio, name, tags, source }: QueueVideoDownloadOptions) {
    const index = stream?.index ?? 0;

    // BANDWIDTH varianty v masteru zahrnuje obraz i zvuk; zvuk se odhadne
    // typickou hodnotou a zbytek připadne obrazu.
    const duration = stream?.duration;
    const variant = stream?.qualities.find(q => q.id === quality);
    const audioEstimate = EstimateBytes(AUDIO_BITRATE_ESTIMATE, duration);
    const totalEstimate = EstimateBytes(variant?.bandwidth, duration);
    const videoEstimate = totalEstimate !== null && audioEstimate !== null ? Math.max(totalEstimate - audioEstimate, 0) : totalEstimate;

    const tracks = isAudio
        ? [{ kind: "audio" as const, estimate: audioEstimate }]
        : [{ kind: "video" as const, estimate: videoEstimate }, { kind: "audio" as const, estimate: audioEstimate }];

    void RunQueued(isAudio ? `${name} (audio)` : `${name} · ${variant?.label ?? quality}`, source, tracks, async ({ report, progress, signal }) => {
        report({ phase: "downloading" });

        if (isAudio) {
            const audio = await FetchStreamBytes({ key: sig, mode: "audio", quality, index, signal }, bytes => progress("audio", bytes));
            progress("audio", audio.data.length, true);

            report({ phase: "remuxing", ratio: 0 });
            const blob = await RemuxAudio({ data: audio.data, ext: audio.ext }, { tags, onProgress: ratio => report({ ratio }) });

            report({ phase: "saving" });
            SaveBlob(blob, `${name}.m4a`);
            return;
        }

        const [video, audio] = await Promise.all([
            FetchStreamBytes({ key: sig, mode: "video", quality, index, signal }, bytes => progress("video", bytes))
                .then(result => { progress("video", result.data.length, true); return result; }),
            FetchStreamBytes({ key: sig, mode: "audio", quality, index, signal }, bytes => progress("audio", bytes))
                .then(result => { progress("audio", result.data.length, true); return result; })
                .catch(err => { console.warn("Zvuk se nestáhl, bude jen obraz", err); return null; }),
        ]);
        // Zvuk chybu polyká (video bez něj jde) - zrušení se proto musí ověřit zvlášť
        signal.throwIfAborted();

        report({ phase: "remuxing", ratio: 0 });
        const blob = await RemuxVideoWithAudio(
            { data: video.data, ext: video.ext },
            audio ? { data: audio.data, ext: audio.ext } : null,
            { tags, onProgress: ratio => report({ ratio }) },
        );

        report({ phase: "saving" });
        SaveBlob(blob, `${name}-${quality}.mp4`);
    });
}

/** Tlačítko „download" s výběrem kvality; po výběru se popover zavře a průběh ukáže fronta. */
export function DownloadMenu({ stream, onDownload }: { stream: HlsStream; onDownload: (quality: string, isAudio: boolean) => void }) {
    const [isOpen, setIsOpen] = useState(false);

    function Pick(quality: string, isAudio: boolean) {
        setIsOpen(false);
        onDownload(quality, isAudio);
    }

    return (
        <Popover isOpen={isOpen} onOpenChange={setIsOpen}>
            <Popover.Trigger>
                <Button>
                    <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" aria-hidden="true" className="fill-accent-foreground"><path d="M480-320 280-520l56-58 104 104v-326h80v326l104-104 56 58-200 200ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z" /></svg>
                    download
                </Button>
            </Popover.Trigger>
            <Popover.Content placement="top">
                <Popover.Dialog className="max-h-[60dvh] overflow-y-auto">
                    <h1 className="text-[10px]">SELECT A QUALITY TO DOWNLOAD</h1>
                    {stream.qualities.map(q => (
                        <button type="button" key={q.id} onClick={() => Pick(q.id, false)} className="block w-full cursor-pointer rounded-2xl p-2 text-left hover:bg-accent/20">
                            <p>{q.label}</p>
                        </button>
                    ))}
                    {stream.hasAudioOnly && (
                        <button type="button" onClick={() => Pick("auto", true)} className="block w-full cursor-pointer rounded-2xl p-2 text-left hover:bg-accent/20">
                            <p>Audio only (m4a)</p>
                        </button>
                    )}
                </Popover.Dialog>
            </Popover.Content>
        </Popover>
    );
}
