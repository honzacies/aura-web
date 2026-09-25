"use client";

import { type RefObject, useEffect, useState } from "react";
import { MaterialIcon } from "./PlayerIcons";
import { type PlayerQuality, PlayerSettings, StepSpeed } from "./PlayerSettings";
import { Slider } from "./Slider";

/** Obraz v obraze (miniplayer). Jiný prvek v PiP se nejdřív vrátí zpátky. */
async function TogglePip(media: HTMLMediaElement) {
    if (!(media instanceof HTMLVideoElement) || !document.pictureInPictureEnabled) return;
    try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await media.requestPictureInPicture();
    } catch (err) {
        console.error("Obraz v obraze selhal", err);
    }
}

/** Ikona hlasitosti podle úrovně - jako na YouTube (ztlumeno / tiše / nahlas). */
function VolumeIcon(volume: number, isMuted: boolean): "volumeOff" | "volumeDown" | "volumeUp" {
    if (isMuted || volume === 0) return "volumeOff";
    return volume < 0.5 ? "volumeDown" : "volumeUp";
}

export function FormatTime(totalSeconds: number): string {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";

    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);
    const paddedSeconds = seconds < 10 ? `0${seconds}` : `${seconds}`;

    if (hours > 0) {
        const paddedMinutes = minutes < 10 ? `0${minutes}` : `${minutes}`;
        return `${hours}:${paddedMinutes}:${paddedSeconds}`;
    }
    return `${minutes}:${paddedSeconds}`;
}

/** Jak dlouho po načtení streamu se ikona neukazuje - autoplay není akce uživatele. */
const FLASH_QUIET_MS = 1500;

/**
 * Ikona uprostřed po play/pause, jako na YouTube. Poslouchá přímo na elementu,
 * takže blikne i při ovládání odjinud (zkratky, klik do obrazu, systémové ovládání).
 * Stojí nad přehrávačem - patří do prvku s `relative`.
 */
export function PlayFlash({ mediaRef }: { mediaRef: RefObject<HTMLMediaElement | null> }) {
    const [flash, setFlash] = useState<{ icon: "play" | "pause"; key: number } | null>(null);

    useEffect(() => {
        const media = mediaRef.current;
        if (!media) return;

        // Rozjezd streamu (i po přepnutí kvality) se za akci uživatele nepočítá.
        let quietUntil = Date.now() + FLASH_QUIET_MS;
        const OnLoadStart = () => { quietUntil = Date.now() + FLASH_QUIET_MS; };
        const Flash = (icon: "play" | "pause") => () => {
            if (media.ended || !media.currentTime || Date.now() < quietUntil) return;
            setFlash({ icon, key: Date.now() });
        };
        const onPlay = Flash("play");
        const onPause = Flash("pause");

        media.addEventListener("loadstart", OnLoadStart);
        media.addEventListener("play", onPlay);
        media.addEventListener("pause", onPause);
        return () => {
            media.removeEventListener("loadstart", OnLoadStart);
            media.removeEventListener("play", onPlay);
            media.removeEventListener("pause", onPause);
        };
    }, [mediaRef]);

    if (!flash) return null;
    return (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {/* key restartuje animaci i při stejné ikoně */}
            <div key={flash.key} className="flex size-16 animate-player-flash items-center justify-center rounded-full bg-black/60">
                <MaterialIcon name={flash.icon} className="size-9 text-white" />
            </div>
        </div>
    );
}

interface MediaControlsProps {
    mediaRef: RefObject<HTMLMediaElement | null>;
    /**
     * Délka z metadat API. Slité HLS segmenty mají v kontejneru nulovou délku
     * (`mvhd.duration = 0`), takže `media.duration` bývá Infinity/NaN - pak se
     * bere tahle hodnota, jinak by byl posuvník k ničemu.
     */
    fallbackDuration?: number;
    /** Co jde na celou obrazovku - celá scéna i s ovládáním, ne holé <video>. Bez něj tlačítko není. */
    fullscreenRef?: RefObject<HTMLElement | null>;
    /** Kvality do menu nastavení (jen video). */
    qualities?: PlayerQuality[] | undefined;
    quality?: string | undefined;
    onQualityChange?: ((id: string) => void) | undefined;
    onSettingsOpenChange?: ((isOpen: boolean) => void) | undefined;
}

export function MediaControls({ mediaRef, fallbackDuration, fullscreenRef, qualities, quality, onQualityChange, onSettingsOpenChange }: MediaControlsProps) {
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [mediaDuration, setMediaDuration] = useState(0);
    const [bufferedTime, setBufferedTime] = useState(0);
    const [volume, setVolume] = useState(1);
    const [isMuted, setIsMuted] = useState(false);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [canPip, setCanPip] = useState(false);

    // Z fullscreenu jde odejít i Esc - stav se proto bere z události, ne z tlačítka
    useEffect(() => {
        const OnChange = () => setIsFullscreen(document.fullscreenElement !== null);
        document.addEventListener("fullscreenchange", OnChange);
        return () => document.removeEventListener("fullscreenchange", OnChange);
    }, []);

    // Stav se čte z elementu, ne z Reactu - přehrávač se dá ovládat i odjinud
    // (klávesnice, systémové ovládání médií) a tyhle události to podchytí.
    useEffect(() => {
        const media = mediaRef.current;
        if (!media) return;

        // Výchozí stav se musí přečíst z elementu, ne čekat na události.
        // Přehrávání běžně odstartuje dřív, než se tahle komponenta připojí
        // (schová ji spinner), takže první `play` by nám jinak utekl a
        // tlačítko by ukazovalo „přehrát" i u hrající stopy.
        setIsPlaying(!media.paused);
        setCurrentTime(media.currentTime);
        setMediaDuration(media.duration);
        setVolume(media.volume);
        setIsMuted(media.muted);
        // obraz v obraze umí jen <video> a jen když to prohlížeč (a zdroj) dovolí
        setCanPip(media instanceof HTMLVideoElement && document.pictureInPictureEnabled && !media.disablePictureInPicture);

        const onPlay = () => setIsPlaying(true);
        const onPause = () => setIsPlaying(false);
        const onTimeUpdate = () => setCurrentTime(media.currentTime);
        const onDurationChange = () => setMediaDuration(media.duration);
        const onVolumeChange = () => { setVolume(media.volume); setIsMuted(media.muted); };
        const onProgress = () => {
            if (media.buffered.length > 0) setBufferedTime(media.buffered.end(media.buffered.length - 1));
        };

        media.addEventListener("play", onPlay);
        media.addEventListener("pause", onPause);
        media.addEventListener("timeupdate", onTimeUpdate);
        media.addEventListener("durationchange", onDurationChange);
        media.addEventListener("loadedmetadata", onDurationChange);
        media.addEventListener("volumechange", onVolumeChange);
        media.addEventListener("progress", onProgress);

        return () => {
            media.removeEventListener("play", onPlay);
            media.removeEventListener("pause", onPause);
            media.removeEventListener("timeupdate", onTimeUpdate);
            media.removeEventListener("durationchange", onDurationChange);
            media.removeEventListener("loadedmetadata", onDurationChange);
            media.removeEventListener("volumechange", onVolumeChange);
            media.removeEventListener("progress", onProgress);
        };
    }, [mediaRef]);

    const duration = Number.isFinite(mediaDuration) && mediaDuration > 0
        ? mediaDuration
        : (fallbackDuration ?? 0);

    // Zkratky jako na YouTube. Na celém dokumentu - karta s přehrávačem je
    // na stránce vždycky jen jedna, a psaní do políčka (odkaz) se nechává být.
    useEffect(() => {
        function OnKeyDown(event: KeyboardEvent) {
            const media = mediaRef.current;
            const target = event.target;
            if (!media || event.ctrlKey || event.metaKey || event.altKey) return;
            if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']")) return;

            // stejné pravidlo jako `duration` níž - slité HLS mívá duration Infinity
            const end = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : (fallbackDuration ?? 0);
            const seekBy = (seconds: number) => {
                media.currentTime = Math.min(Math.max(media.currentTime + seconds, 0), end || Infinity);
            };
            const volumeBy = (step: number) => {
                media.volume = Math.min(Math.max(Math.round((media.volume + step) * 100) / 100, 0), 1);
                if (media.volume > 0) media.muted = false;
            };

            switch (event.key.toLowerCase()) {
                case " ":
                case "k": if (media.paused) void media.play(); else media.pause(); break;
                case "arrowleft": seekBy(-5); break;
                case "arrowright": seekBy(5); break;
                case "j": seekBy(-10); break;
                case "l": seekBy(10); break;
                case "arrowup": volumeBy(0.05); break;
                case "arrowdown": volumeBy(-0.05); break;
                case "m": media.muted = !media.muted; break;
                case "i": void TogglePip(media); break;
                case ">": StepSpeed(media, 1); break;
                case "<": StepSpeed(media, -1); break;
                case "f":
                    if (!fullscreenRef) return;
                    if (document.fullscreenElement) void document.exitFullscreen();
                    else void fullscreenRef.current?.requestFullscreen();
                    break;
                default:
                    // 0-9 = skok na 0-90 % délky
                    if (/^[0-9]$/.test(event.key) && end > 0) {
                        media.currentTime = end * Number(event.key) / 10;
                        break;
                    }
                    return;
            }
            // mezerník by jinak posunul stránku a znovu "klikl" na zaměřené tlačítko
            event.preventDefault();
        }
        document.addEventListener("keydown", OnKeyDown);
        return () => document.removeEventListener("keydown", OnKeyDown);
    }, [mediaRef, fallbackDuration, fullscreenRef]);

    function TogglePlay() {
        const media = mediaRef.current;
        if (!media) return;
        if (media.paused) void media.play(); else media.pause();
    }

    function ToggleMute() {
        const media = mediaRef.current;
        if (!media) return;
        media.muted = !media.muted;
    }

    function Seek(value: number) {
        const media = mediaRef.current;
        if (!media || !Number.isFinite(value)) return;
        media.currentTime = value;
        setCurrentTime(value);
    }

    function ToggleFullscreen() {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void fullscreenRef?.current?.requestFullscreen();
    }

    function ChangeVolume(value: number) {
        const media = mediaRef.current;
        if (!media) return;
        media.volume = value;
        // Posunutím hlasitosti nahoru se rozumí i zrušení ztlumení.
        if (value > 0 && media.muted) media.muted = false;
    }

    return (
        <div className="flex flex-col w-full">
            <Slider
                value={currentTime}
                bufferedValue={bufferedTime}
                min={0}
                max={duration || 1}
                step={0.1}
                onChange={Seek}
            />
            {/* Rozložení jako na YouTube: vlevo play + hlasitost + čas, vpravo zbytek. */}
            <div className="w-full flex flex-row px-2 pt-1 pb-0.5 items-center justify-between gap-3">
                <div className="flex flex-row items-center">
                    <button type="button" aria-label={isPlaying ? "Pause" : "Play"} onClick={TogglePlay} className="cursor-pointer flex size-10 items-center justify-center">
                        <MaterialIcon name={isPlaying ? "pause" : "play"} className="size-7 text-white" />
                    </button>

                    {/* Posuvník hlasitosti vyjede až po najetí na reproduktor, jako na YouTube. */}
                    <div className="group flex flex-row items-center">
                        <button type="button" aria-label={isMuted ? "Unmute" : "Mute"} onClick={ToggleMute} className="cursor-pointer flex size-10 items-center justify-center shrink-0">
                            <MaterialIcon name={VolumeIcon(volume, isMuted)} className="size-6 text-white" />
                        </button>
                        {/* overflow-hidden: zabalený posuvník nesmí přečnívat kolečkem */}
                        <div className="w-0 overflow-hidden opacity-0 transition-all duration-200 group-hover:w-[76px] group-hover:opacity-100 group-focus-within:w-[76px] group-focus-within:opacity-100">
                            {/* Schválně vlastní Slider, ne HeroUI - musí vypadat stejně jako
                                posuvník pozice nad ním, HeroUI ho vykresluje jako výraznou pilulku. */}
                            <Slider
                                className="mx-1.5 w-16"
                                value={isMuted ? 0 : volume}
                                min={0}
                                max={1}
                                step={0.01}
                                onChange={ChangeVolume}
                            />
                        </div>
                    </div>

                    <p className="ml-2 text-xs text-white/90 tabular-nums">{FormatTime(currentTime)} / {FormatTime(duration)}</p>
                </div>

                <div className="flex flex-row items-center gap-1">
                    <PlayerSettings
                        mediaRef={mediaRef}
                        qualities={qualities}
                        quality={quality}
                        onQualityChange={onQualityChange}
                        duration={duration}
                        onOpenChange={onSettingsOpenChange}
                    />
                    {canPip && (
                        <button type="button" aria-label="Miniplayer" onClick={() => { if (mediaRef.current) void TogglePip(mediaRef.current); }} className="cursor-pointer flex size-10 items-center justify-center shrink-0">
                            <MaterialIcon name="pip" className="size-6 text-white" />
                        </button>
                    )}
                    {fullscreenRef && (
                        <button type="button" aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={ToggleFullscreen} className="cursor-pointer flex size-10 items-center justify-center shrink-0">
                            <MaterialIcon name={isFullscreen ? "fullscreenExit" : "fullscreen"} className="size-6 text-white" />
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
