"use client";

/**
 * Nastavení přehrávače jako ozubené kolečko na YouTube: rychlost, kvalita,
 * časovač vypnutí, opakování a ambient mode (Ambient.tsx). Bez stabilní
 * hlasitosti a zesílení hlasu (výslovně nechtěné).
 *
 * Menu se vykresluje uvnitř ovládání, ne v portálu - ve fullscreenu je vidět
 * jen obsah fullscreen prvku, portál do <body> by zmizel.
 */

import { type RefObject, useEffect, useRef, useState } from "react";
import { SetAmbient, useAmbientMode } from "./Ambient";
import { type IconName, MaterialIcon } from "./PlayerIcons";

export const PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const SLEEP_MINUTES = [10, 15, 20, 30, 45, 60, 90];

export interface PlayerQuality {
    id: string;
    label: string;
}

/** `<`/`>` jako na YouTube - o krok v PLAYBACK_SPEEDS. */
export function StepSpeed(media: HTMLMediaElement, direction: 1 | -1) {
    const current = PLAYBACK_SPEEDS.findIndex(speed => speed >= media.playbackRate);
    const next = PLAYBACK_SPEEDS[Math.min(Math.max((current === -1 ? PLAYBACK_SPEEDS.length - 1 : current) + direction, 0), PLAYBACK_SPEEDS.length - 1)];
    if (next !== undefined) SetSpeed(media, next);
}

function SetSpeed(media: HTMLMediaElement, speed: number) {
    media.playbackRate = speed;
    // nové načtení zdroje (přepnutí kvality) vrací playbackRate na default
    media.defaultPlaybackRate = speed;
}

const SpeedLabel = (speed: number) => (speed === 1 ? "Normal" : `${speed}×`);

/**
 * Červený štítek na kolečku jako na YouTube. „Auto" bere nejlepší dostupnou
 * kvalitu - ta se stejně vybere, pokud se stihne stáhnout.
 */
function QualityBadge(qualities: PlayerQuality[] | undefined, quality: string | undefined): string | null {
    const active = quality && quality !== "auto"
        ? qualities?.find(q => q.id === quality)
        : qualities?.find(q => q.id !== "auto");
    const height = Number.parseInt(active?.label ?? "", 10); // „1080p" i „1080p Premium"
    if (!Number.isFinite(height)) return null;
    return height >= 2160 ? "4K" : height >= 720 ? "HD" : null;
}

type Page = "main" | "speed" | "quality" | "sleep";

interface PlayerSettingsProps {
    mediaRef: RefObject<HTMLMediaElement | null>;
    /** Bez `qualities` (třeba zvuk ze SoundCloudu) se řádek Quality neukáže. */
    qualities?: PlayerQuality[] | undefined;
    quality?: string | undefined;
    onQualityChange?: ((id: string) => void) | undefined;
    /** Délka stopy v sekundách (už dopočítaná rodičem) - kvůli časovači do konce videa. */
    duration?: number | undefined;
    /** Rodič drží ovládání viditelné, dokud je menu otevřené. */
    onOpenChange?: ((isOpen: boolean) => void) | undefined;
}

export function PlayerSettings({ mediaRef, qualities, quality, onQualityChange, duration, onOpenChange }: PlayerSettingsProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [page, setPage] = useState<Page>("main");
    const [speed, setSpeed] = useState(1);
    const [isLooping, setIsLooping] = useState(false);
    const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const rootRef = useRef<HTMLDivElement>(null);
    const isAmbient = useAmbientMode();

    const [maxHeight, setMaxHeight] = useState(288);

    function Open(open: boolean) {
        // Přehrávač ořezává přetečení (zaoblené rohy) - menu se musí vejít nad
        // tlačítko uvnitř rámu, na mobilu je video nízké. Zbytek se posouvá.
        const frame = rootRef.current?.closest("[data-player-frame]");
        const button = rootRef.current?.getBoundingClientRect();
        if (open && frame && button) {
            // menu sedí 16 px nad horní hranou tlačítka (bottom-9 = 36 px od spodku 20px tlačítka) + 8 px okraj
            setMaxHeight(Math.max(120, Math.min(288, button.top - frame.getBoundingClientRect().top - 24)));
        }
        setIsOpen(open);
        setPage("main");
        onOpenChange?.(open);
    }

    // Rychlost jde změnit i klávesou (<, >) - stav se čte z elementu.
    useEffect(() => {
        const media = mediaRef.current;
        if (!media) return;
        setSpeed(media.playbackRate);
        setIsLooping(media.loop);
        const OnRate = () => setSpeed(media.playbackRate);
        media.addEventListener("ratechange", OnRate);
        return () => media.removeEventListener("ratechange", OnRate);
    }, [mediaRef]);

    // Časovač: po uplynutí pozastaví, mezitím tiká kvůli zbývajícímu času v menu.
    useEffect(() => {
        if (sleepEndsAt === null) return;
        const tick = window.setInterval(() => {
            setNow(Date.now());
            if (Date.now() >= sleepEndsAt) {
                mediaRef.current?.pause();
                setSleepEndsAt(null);
            }
        }, 1000);
        return () => window.clearInterval(tick);
    }, [sleepEndsAt, mediaRef]);

    // Zavřít kliknutím mimo menu nebo Esc (Esc ve fullscreenu ukončí i fullscreen - to dělá i YouTube).
    useEffect(() => {
        if (!isOpen) return;
        const OnPointer = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) Open(false);
        };
        const OnKey = (event: KeyboardEvent) => { if (event.key === "Escape") Open(false); };
        document.addEventListener("pointerdown", OnPointer);
        document.addEventListener("keydown", OnKey);
        return () => {
            document.removeEventListener("pointerdown", OnPointer);
            document.removeEventListener("keydown", OnKey);
        };
    });

    const media = mediaRef.current;
    const sleepLeft = sleepEndsAt === null ? null : Math.max(0, Math.ceil((sleepEndsAt - now) / 60_000));
    const qualityLabel = qualities?.find(q => q.id === quality)?.label ?? "Auto";
    const badge = QualityBadge(qualities, quality);

    /**
     * Kolik videa zbývá. Bez délky (slité HLS bez `mvhd.duration`) vyjde 0 a menu
     * pak ukáže všechny časy - lepší než schovat všechno.
     */
    const remaining = duration && media ? duration - media.currentTime : 0;
    const StartSleep = (minutes: number) => {
        setNow(Date.now());
        setSleepEndsAt(Date.now() + minutes * 60_000);
        setPage("main");
    };

    function ToggleLoop() {
        if (!media) return;
        media.loop = !media.loop;
        setIsLooping(media.loop);
    }

    return (
        <div ref={rootRef} className="relative flex">
            <button
                type="button"
                aria-label="Settings"
                aria-expanded={isOpen}
                onClick={() => Open(!isOpen)}
                className="relative cursor-pointer flex size-10 items-center justify-center shrink-0"
            >
                <MaterialIcon name="settings" className={`size-6 text-white transition-transform duration-200 ${isOpen ? "rotate-45" : ""}`} />
                {badge && (
                    <span className="absolute -top-0.5 -right-1 rounded-[3px] bg-danger px-[3px] text-[8px] font-bold leading-[11px] text-white">{badge}</span>
                )}
            </button>

            {isOpen && (
                <div
                    role="menu"
                    style={{ maxHeight }}
                    className="absolute right-0 bottom-9 z-20 w-72 max-w-[calc(100vw-3rem)] origin-bottom-right animate-player-menu overflow-x-hidden overflow-y-auto rounded-xl bg-black/85 py-2 text-sm text-white shadow-2xl backdrop-blur"
                >
                    {/* key = nová animace při přepnutí stránky menu */}
                    <div key={page} className="animate-player-page">
                    {page === "main" && (
                        <>
                            <Row icon="speed" label="Playback speed" value={SpeedLabel(speed)} onSelect={() => setPage("speed")} />
                            {qualities && qualities.length > 0 && (
                                <Row icon="quality" label="Quality" value={qualityLabel} onSelect={() => setPage("quality")} />
                            )}
                            <Row icon="sleep" label="Sleep timer" value={sleepLeft === null ? "Off" : `${sleepLeft} min`} onSelect={() => setPage("sleep")} />
                            <Row icon="loop" label="Loop" value={isLooping ? "On" : "Off"} onSelect={ToggleLoop} isToggle />
                            <Row icon="ambient" label="Ambient mode" value={isAmbient ? "On" : "Off"} onSelect={() => SetAmbient(!isAmbient)} isToggle />
                        </>
                    )}

                    {page === "speed" && (
                        <SubMenu title="Playback speed" onBack={() => setPage("main")}>
                            {PLAYBACK_SPEEDS.map(option => (
                                <Option
                                    key={option}
                                    label={SpeedLabel(option)}
                                    isSelected={option === speed}
                                    onSelect={() => { if (media) SetSpeed(media, option); setPage("main"); }}
                                />
                            ))}
                        </SubMenu>
                    )}

                    {page === "quality" && qualities && (
                        <SubMenu title="Quality" onBack={() => setPage("main")}>
                            {qualities.map(option => (
                                <Option
                                    key={option.id}
                                    label={option.label}
                                    isSelected={option.id === quality}
                                    onSelect={() => { onQualityChange?.(option.id); Open(false); }}
                                />
                            ))}
                        </SubMenu>
                    )}

                    {page === "sleep" && (
                        <SubMenu title="Sleep timer" onBack={() => setPage("main")}>
                            <Option label="Off" isSelected={sleepEndsAt === null} onSelect={() => { setSleepEndsAt(null); setPage("main"); }} />
                            {remaining > 0 && (
                                <Option label={`End of video (${Math.ceil(remaining / 60)}m)`} isSelected={false} onSelect={() => StartSleep(remaining / 60)} />
                            )}
                            {/* delší časy než zbytek videa nemají smysl - stopa skončí dřív */}
                            {SLEEP_MINUTES.filter(minutes => remaining <= 0 || minutes * 60 < remaining).map(minutes => (
                                <Option
                                    key={minutes}
                                    label={`${minutes} minutes`}
                                    isSelected={false}
                                    onSelect={() => StartSleep(minutes)}
                                />
                            ))}
                        </SubMenu>
                    )}
                    </div>
                </div>
            )}
        </div>
    );
}

function Row({ icon, label, value, onSelect, isToggle = false }: { icon: IconName; label: string; value: string; onSelect: () => void; isToggle?: boolean }) {
    const isOn = isToggle && value === "On";
    return (
        <button
            type="button"
            {...(isToggle ? { role: "menuitemcheckbox", "aria-checked": isOn } : { role: "menuitem" })}
            onClick={onSelect}
            className="flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left hover:bg-white/10"
        >
            <MaterialIcon name={icon} />
            <span className="flex-1 whitespace-nowrap">{label}</span>
            {isToggle ? (
                // přepínač jako na YouTube místo textu On/Off
                <span aria-hidden="true" className={`relative h-4 w-8 shrink-0 rounded-full transition-colors ${isOn ? "bg-accent" : "bg-white/30"}`}>
                    <span className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-white transition-transform ${isOn ? "translate-x-4" : ""}`} />
                </span>
            ) : (
                <span className="flex items-center text-white/70">
                    {value}
                    <MaterialIcon name="chevronRight" />
                </span>
            )}
        </button>
    );
}

function SubMenu({ title, onBack, children }: { title: string; onBack: () => void; children: React.ReactNode }) {
    return (
        <>
            <button
                type="button"
                onClick={onBack}
                className="mb-1 flex w-full cursor-pointer items-center gap-2 border-b border-white/15 px-3 pt-1 pb-2 text-left font-medium hover:bg-white/10"
            >
                <MaterialIcon name="chevronLeft" />
                {title}
            </button>
            {children}
        </>
    );
}

function Option({ label, isSelected, onSelect }: { label: string; isSelected: boolean; onSelect: () => void }) {
    return (
        <button
            type="button"
            role="menuitemradio"
            aria-checked={isSelected}
            onClick={onSelect}
            className="flex w-full cursor-pointer items-center gap-3 px-4 py-1.5 text-left hover:bg-white/10"
        >
            {isSelected ? <MaterialIcon name="check" /> : <span aria-hidden="true" className="size-5 shrink-0" />}
            {label}
        </button>
    );
}
