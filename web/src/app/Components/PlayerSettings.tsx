"use client";

/**
 * Nastavení přehrávače jako ozubené kolečko na YouTube: rychlost, kvalita,
 * časovač vypnutí a opakování. Bez stabilní hlasitosti, zesílení hlasu
 * a kinematického osvětlení (výslovně nechtěné).
 *
 * Menu se vykresluje uvnitř ovládání, ne v portálu - ve fullscreenu je vidět
 * jen obsah fullscreen prvku, portál do <body> by zmizel.
 */

import { type RefObject, useEffect, useRef, useState } from "react";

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

type Page = "main" | "speed" | "quality" | "sleep";

interface PlayerSettingsProps {
    mediaRef: RefObject<HTMLMediaElement | null>;
    /** Bez `qualities` (třeba zvuk ze SoundCloudu) se řádek Quality neukáže. */
    qualities?: PlayerQuality[] | undefined;
    quality?: string | undefined;
    onQualityChange?: ((id: string) => void) | undefined;
    /** Rodič drží ovládání viditelné, dokud je menu otevřené. */
    onOpenChange?: ((isOpen: boolean) => void) | undefined;
}

export function PlayerSettings({ mediaRef, qualities, quality, onQualityChange, onOpenChange }: PlayerSettingsProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [page, setPage] = useState<Page>("main");
    const [speed, setSpeed] = useState(1);
    const [isLooping, setIsLooping] = useState(false);
    const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const rootRef = useRef<HTMLDivElement>(null);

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
                className="cursor-pointer flex items-center justify-center shrink-0"
            >
                <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" aria-hidden="true" className={`fill-white transition-transform duration-200 ${isOpen ? "rotate-45" : ""}`}><path d="M433-80q-27 0-46.5-18T363-142l-9-66q-13-5-24.5-12T307-235l-62 26q-25 11-50 2t-39-32l-47-82q-14-23-8-49t27-43l53-40q-1-7-1-13.5v-27q0-6.5 1-13.5l-53-40q-21-17-27-43t8-49l47-82q14-23 39-32t50 2l62 26q11-8 23-15t24-12l9-66q4-26 23.5-44t46.5-18h94q27 0 46.5 18t23.5 44l9 66q13 5 24.5 12t22.5 15l62-26q25-11 50-2t39 32l47 82q14 23 8 49t-27 43l-53 40q1 7 1 13.5v27q0 6.5-2 13.5l53 40q21 17 27 43t-8 49l-48 82q-14 23-39 32t-50-2l-60-26q-11 8-23 15t-24 12l-9 66q-4 26-23.5 44T527-80h-94Zm49-260q58 0 99-41t41-99q0-58-41-99t-99-41q-59 0-99.5 41T342-480q0 58 40.5 99t99.5 41Z" /></svg>
            </button>

            {isOpen && (
                <div
                    role="menu"
                    style={{ maxHeight }}
                    className="absolute right-0 bottom-9 z-20 w-64 overflow-y-auto rounded-xl bg-black/85 py-2 text-sm text-white shadow-2xl backdrop-blur"
                >
                    {page === "main" && (
                        <>
                            <Row label="Playback speed" value={SpeedLabel(speed)} onSelect={() => setPage("speed")} />
                            {qualities && qualities.length > 0 && (
                                <Row label="Quality" value={qualityLabel} onSelect={() => setPage("quality")} />
                            )}
                            <Row label="Sleep timer" value={sleepLeft === null ? "Off" : `${sleepLeft} min`} onSelect={() => setPage("sleep")} />
                            <Row label="Loop" value={isLooping ? "On" : "Off"} onSelect={ToggleLoop} isToggle />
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
                            {SLEEP_MINUTES.map(minutes => (
                                <Option
                                    key={minutes}
                                    label={`${minutes} minutes`}
                                    isSelected={false}
                                    onSelect={() => { setNow(Date.now()); setSleepEndsAt(Date.now() + minutes * 60_000); setPage("main"); }}
                                />
                            ))}
                        </SubMenu>
                    )}
                </div>
            )}
        </div>
    );
}

function Row({ label, value, onSelect, isToggle = false }: { label: string; value: string; onSelect: () => void; isToggle?: boolean }) {
    return (
        <button
            type="button"
            {...(isToggle ? { role: "menuitemcheckbox", "aria-checked": value === "On" } : { role: "menuitem" })}
            onClick={onSelect}
            className="flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-2 text-left hover:bg-white/10"
        >
            <span>{label}</span>
            <span className="flex items-center gap-1 text-white/70">
                {value}
                {!isToggle && <span aria-hidden="true">›</span>}
            </span>
        </button>
    );
}

function SubMenu({ title, onBack, children }: { title: string; onBack: () => void; children: React.ReactNode }) {
    return (
        <>
            <button
                type="button"
                onClick={onBack}
                className="mb-1 flex w-full cursor-pointer items-center gap-2 border-b border-white/15 px-4 pt-1 pb-2 text-left font-medium hover:bg-white/10"
            >
                <span aria-hidden="true">‹</span>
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
            <span aria-hidden="true" className="w-4 text-center">{isSelected ? "✓" : ""}</span>
            {label}
        </button>
    );
}
