"use client";

import { type RefObject, useEffect, useState } from "react";
import { type PlayerQuality, PlayerSettings, StepSpeed } from "./PlayerSettings";
import { Slider } from "./Slider";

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
            <div className="w-full flex flex-row p-2 items-center justify-between gap-3">
                <div className="flex flex-row gap-2 items-center">
                    <button type="button" aria-label={isPlaying ? "Pause" : "Play"} onClick={TogglePlay} className="cursor-pointer flex items-center justify-center">
                        {isPlaying ? (
                            <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" className="fill-white"><path d="M636-228q-29.7 0-50.85-21.15Q564-270.3 564-300v-360q0-29.7 21.15-50.85Q606.3-732 636-732h24q29.7 0 50.85 21.15Q732-689.7 732-660v360q0 29.7-21.15 50.85Q689.7-228 660-228h-24Zm-336 0q-29.7 0-50.85-21.15Q228-270.3 228-300v-360q0-29.7 21.15-50.85Q270.3-732 300-732h24q29.7 0 50.85 21.15Q396-689.7 396-660v360q0 29.7-21.15 50.85Q353.7-228 324-228h-24Z" /></svg>
                        ) : (
                            <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" className="fill-white"><path d="M336-282.24v-395.52Q336-694 346.93-704t25.5-10q4.55 0 9.56 1.5 5.01 1.5 9.69 4.37L697-510q8 5.32 12.5 13.31 4.5 7.98 4.5 16.85 0 8.87-4.5 16.86Q705-455 697-450L391.67-251.75q-4.68 2.88-9.84 4.31Q376.68-246 372-246q-14.4 0-25.2-10-10.8-10-10.8-26.24Z" /></svg>
                        )}
                    </button>
                    <p className="text-xs text-white/90 tabular-nums">{FormatTime(currentTime)} / {FormatTime(duration)}</p>
                </div>

                {/* gap-4: kolečko posuvníku hlasitosti na maximu přečnívá o půl šířky doprava */}
                <div className="flex flex-row items-center gap-4">
                    <div className="flex flex-row items-center gap-2 w-[120px]">
                        <button type="button" aria-label={isMuted ? "Unmute" : "Mute"} onClick={ToggleMute} className="cursor-pointer flex items-center justify-center shrink-0">
                            {isMuted || volume === 0 ? (
                                <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" className="fill-white"><path d="M792-56 671-177q-25 16-53 27.5T560-131v-62q20-5 39.5-12.5T636-223L480-380v220L280-360H120v-240h150L56-792l42-42 736 736-42 42Zm-8-232-43-43q20-34 29.5-71.5T780-480q0-100-58.5-179T576-763v-62q97 23 158.5 100.5T796-480q0 50-13 97t-35 89l36 36ZM650-422l-70-70v-124q37 17 58.5 50t21.5 74q0 18-3 34t-7 36ZM480-624 376-728l104-104v208Zm-60 336v-98l-79-79H180v120h125l115 115Zm-40-177Z" /></svg>
                            ) : (
                                <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" className="fill-white"><path d="M560-131v-62q97-23 158.5-100.5T780-480q0-109-61.5-186.5T560-767v-62q123 23 201.5 117.5T840-480q0 137-78.5 231.5T560-131ZM120-360v-240h160l200-200v640L280-360H120Zm440 40v-322q47 22 73.5 66t26.5 96q0 51-26.5 94.5T560-320ZM400-606l-86 86H180v120h134l86 86v-292ZM300-480Z" /></svg>
                            )}
                        </button>
                        {/* Schválně vlastní Slider, ne HeroUI - musí vypadat stejně jako
                            posuvník pozice nad ním, HeroUI ho vykresluje jako výraznou pilulku. */}
                        <Slider
                            className="w-full"
                            value={isMuted ? 0 : volume}
                            min={0}
                            max={1}
                            step={0.01}
                            onChange={ChangeVolume}
                        />
                    </div>
                    <PlayerSettings
                        mediaRef={mediaRef}
                        qualities={qualities}
                        quality={quality}
                        onQualityChange={onQualityChange}
                        onOpenChange={onSettingsOpenChange}
                    />
                    {fullscreenRef && (
                        <button type="button" aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={ToggleFullscreen} className="cursor-pointer flex items-center justify-center shrink-0">
                            {isFullscreen ? (
                                <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" aria-hidden="true" className="fill-white"><path d="M240-120v-120H120v-80h200v200h-80Zm400 0v-200h200v80H720v120h-80ZM120-640v-80h120v-120h80v200H120Zm520 0v-200h80v120h120v80H640Z" /></svg>
                            ) : (
                                <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" aria-hidden="true" className="fill-white"><path d="M120-120v-200h80v120h120v80H120Zm520 0v-80h120v-120h80v200H640ZM120-640v-200h200v80H200v120h-80Zm640 0v-120H640v-80h200v200h-80Z" /></svg>
                            )}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
