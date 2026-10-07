"use client";

/**
 * Sdílené pro služby s HLS videem (obraz a zvuk zvlášť): HeroHero, YouTube.
 * Přehrávač přes MSE, menu kvalit a stažení do MP4 přes frontu.
 */

import { Button, Popover, Spinner } from "@heroui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { FetchStreamBytes } from "./api";
import { EstimateBytes, RunQueued, type QueueItem } from "./DownloadQueue";
import { FetchCover, type MediaTags, RemuxAudio, RemuxVideoWithAudio, SaveBlob } from "./Ffmpeg";
import { MediaControls, PlayFlash } from "./MediaControls";
import { MaterialIcon } from "./PlayerIcons";
import type { PlayerQuality } from "./PlayerSettings";
import { AttachMseStream } from "./MsePlayer";

export interface HlsQuality {
    id: string;
    label: string;
    height: number | null;
    /** Šířka / výška - podle něj karta tvaruje přehrávač (4:3, 1:1, shorts 9:16…). */
    aspect?: number | null;
    bandwidth: number;
    codecs: string | null;
}

/** Kvalita zvuku (YouTube): `id` = `audio-<itag>`, label „Very High · ~256 kbps · opus". */
export interface AudioQuality {
    id: string;
    label: string;
    bandwidth: number;
    codecs: string;
    mimeType: string;
}

export interface HlsStream {
    /** Klient ho posílá do /stream jako `index`. */
    index: number;
    duration: number | null;
    qualities: HlsQuality[];
    hasAudioOnly: boolean;
    /** Jen YouTube: zvuk na výběr, od nejlepšího. Bez něj jen „Audio only". */
    audioQualities?: AudioQuality[];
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

/**
 * h264 (`avc1` v HLS, `h264` u YouTube). vp9 ani av1 většina prohlížečů přes MSE
 * nepřehraje, takže se k nim sáhne, jen když h264 vůbec není.
 */
const IsH264 = (quality: HlsQuality) => quality.codecs?.startsWith("avc1") || quality.codecs === "h264";

/** Nejlepší kvalita do 1080p, vždycky h264, pokud existuje. */
function PlaybackQuality(qualities: HlsQuality[]): HlsQuality | undefined {
    const fits = (q: HlsQuality) => q.height !== null && q.height <= PLAYBACK_MAX_HEIGHT;
    // qualities jsou z API seřazené od nejlepší
    return qualities.find(q => fits(q) && IsH264(q))
        ?? qualities.find(fits)
        ?? qualities.at(-1);
}

/**
 * Kvality do menu nastavení: jedna na výšku, jen do PLAYBACK_MAX_HEIGHT.
 * Jakmile je v nabídce aspoň jedno h264, ostatní kodeky se do menu nedostanou -
 * přepnutím na vp9/av1 by si uživatel jen rozbil přehrávání.
 */
function PlaybackQualities(qualities: HlsQuality[]): PlayerQuality[] {
    const playable = qualities.some(IsH264) ? qualities.filter(IsH264) : qualities;
    const byLabel = new Map<string, HlsQuality>();
    for (const q of playable) {
        if (q.height === null || q.height > PLAYBACK_MAX_HEIGHT) continue;
        // „1080p Premium" (YouTube, vyšší bitrate) je vlastní položka jako na YouTube
        const label = `${q.height}p${q.id.includes("-premium") ? " Premium" : ""}`;
        if (!byLabel.has(label)) byLabel.set(label, q);
    }
    // qualities jsou z API seřazené od nejlepší, Map drží pořadí vložení
    return [{ id: "auto", label: "Auto" }, ...[...byLabel].map(([label, q]) => ({ id: q.id, label }))];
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
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const [qualityId, setQualityId] = useState("auto");
    const settingsClosedAtRef = useRef(0);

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

    const areControlsHidden = isIdle && isPlaying && !isSettingsOpen;

    /**
     * `resume` = přepnutí kvality: nový stream začne od nuly (proxy posílá
     * segmenty od začátku), takže se jen skočí na původní čas a přehrávač
     * počká, až tam stahování dojde (ukáže „Buffering…").
     */
    function Load(nextQualityId = qualityId, resume?: { time: number; isPaused: boolean }) {
        const element = videoRef.current;
        if (!element) return;

        const qualities = stream?.qualities ?? [];
        const playback = qualities.find(q => q.id === nextQualityId) ?? PlaybackQuality(qualities);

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
            onPlayable: () => {
                setIsPlayable(true);
                if (resume) element.currentTime = resume.time;
            },
            onError: err => { setError(err.message); setIsOpen(false); },
            autoplay: !resume?.isPaused,
        });
    }

    function TogglePlay() {
        const video = videoRef.current;
        // klik mimo otevřené nastavení ho jen zavře (pointerdown ho zavřel těsně před tímhle clickem)
        if (!video || Date.now() - settingsClosedAtRef.current < 300) return;
        if (video.paused) void video.play(); else video.pause();
    }

    function ToggleFullscreen() {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void containerRef.current?.requestFullscreen();
    }

    function ChangeQuality(id: string) {
        const element = videoRef.current;
        if (!element || id === qualityId) return;
        setQualityId(id);
        Load(id, { time: element.currentTime, isPaused: element.paused });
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
            data-player-frame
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
                // klik do obrazu = play/pause, dvojklik = celá obrazovka (jako YouTube);
                // dvojklik odešle i dva kliky, ty se navzájem zruší
                onClick={TogglePlay}
                onDoubleClick={ToggleFullscreen}
                onSeeking={CheckOutsideBuffer}
                onWaiting={CheckOutsideBuffer}
                onCanPlay={() => setIsOutsideBuffer(false)}
                onPlaying={() => setIsOutsideBuffer(false)}
                className={`h-full w-full object-contain ${isPlayable ? "" : "hidden"}`}
            />

            <PlayFlash mediaRef={videoRef} />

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
                    <MediaControls
                        mediaRef={videoRef}
                        fallbackDuration={stream?.duration ?? undefined}
                        fullscreenRef={containerRef}
                        qualities={stream ? PlaybackQualities(stream.qualities) : undefined}
                        quality={qualityId}
                        onQualityChange={ChangeQuality}
                        onSettingsOpenChange={open => {
                            setIsSettingsOpen(open);
                            if (!open) settingsClosedAtRef.current = Date.now();
                        }}
                    />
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
                            <button type="button" aria-label="Play" onClick={() => Load()} className="cursor-pointer transition-transform hover:scale-110">
                                <MaterialIcon name="play" className="size-12 text-white" />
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
    /** Obal do stahovaného zvuku (YouTube Music = čtvercový obal alba). */
    cover?: string | undefined;
}

/**
 * Stažení do fronty. Server posílá obraz a zvuk odděleně (MPEG-TS + ADTS)
 * - ani jedno není samo o sobě použitelný soubor, spojí se až tady přes
 * ffmpeg.wasm, `-c copy`, takže se nic nepřekódovává.
 */
export function QueueVideoDownload({ sig, stream, quality, isAudio, name, tags, source, cover }: QueueVideoDownloadOptions) {
    const index = stream?.index ?? 0;

    // BANDWIDTH varianty v masteru zahrnuje obraz i zvuk; zvuk se odhadne
    // typickou hodnotou a zbytek připadne obrazu.
    const duration = stream?.duration;
    const variant = stream?.qualities.find(q => q.id === quality);
    const audioVariant = isAudio ? stream?.audioQualities?.find(q => q.id === quality) : undefined;
    const audioEstimate = EstimateBytes(audioVariant?.bandwidth ?? AUDIO_BITRATE_ESTIMATE, duration);
    const totalEstimate = EstimateBytes(variant?.bandwidth, duration);
    const videoEstimate = totalEstimate !== null && audioEstimate !== null ? Math.max(totalEstimate - audioEstimate, 0) : totalEstimate;

    const tracks = isAudio
        ? [{ kind: "audio" as const, estimate: audioEstimate }]
        : [{ kind: "video" as const, estimate: videoEstimate }, { kind: "audio" as const, estimate: audioEstimate }];

    void RunQueued(isAudio ? `${name} · ${audioVariant?.label ?? "audio"}` : `${name} · ${variant?.label ?? quality}`, source, tracks, async ({ report, progress, signal }) => {
        report({ phase: "downloading" });

        if (isAudio) {
            const [audio, coverImage] = await Promise.all([
                FetchStreamBytes({ key: sig, mode: "audio", quality, index, signal }, bytes => progress("audio", bytes)),
                FetchCover(cover),
            ]);
            progress("audio", audio.data.length, true);

            report({ phase: "remuxing", ratio: 0 });
            const blob = await RemuxAudio({ data: audio.data, ext: audio.ext }, { tags, cover: coverImage, onProgress: ratio => report({ ratio }) });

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
    }, sig);
}

/**
 * Tlačítko „download" s výběrem kvality; po výběru se popover zavře a průběh ukáže fronta.
 * `audioFirst` (YouTube Music): nahoře zvuk, video až pod ním - u hudby jde hlavně o zvuk.
 */
export function DownloadMenu({ stream, onDownload, audioFirst = false }: { stream: HlsStream; onDownload: (quality: string, isAudio: boolean) => void; audioFirst?: boolean }) {
    const [isOpen, setIsOpen] = useState(false);

    function Pick(quality: string, isAudio: boolean) {
        setIsOpen(false);
        onDownload(quality, isAudio);
    }

    const option = (key: string, label: string, onClick: () => void) => (
        <button type="button" key={key} onClick={onClick} className="block w-full cursor-pointer rounded-2xl p-2 text-left hover:bg-accent/20">
            <p>{label}</p>
        </button>
    );
    const audio = stream.audioQualities?.length
        ? stream.audioQualities.map(q => option(q.id, q.label, () => Pick(q.id, true)))
        : stream.hasAudioOnly ? [option("audio", "Audio only (m4a)", () => Pick("auto", true))] : [];
    const video = stream.qualities.map(q => option(q.id, q.label, () => Pick(q.id, false)));
    const heading = (text: string) => <h2 className="mt-2 px-2 text-[10px] text-muted">{text}</h2>;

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
                    {audioFirst ? (
                        <>
                            {audio.length > 0 && heading("AUDIO (m4a)")}{audio}
                            {video.length > 0 && heading("MUSIC VIDEO")}{video}
                        </>
                    ) : (
                        <>
                            {video}
                            {stream.audioQualities?.length ? heading("AUDIO ONLY (m4a)") : null}{audio}
                        </>
                    )}
                </Popover.Dialog>
            </Popover.Content>
        </Popover>
    );
}
