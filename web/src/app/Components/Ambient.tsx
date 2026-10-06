"use client";

import { ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Ambient mode jako na YouTube (ověřeno 2026-10-06 na youtube.com, #cinematics):
 * dva canvasy 75×75 px roztažené za přehrávač a zvětšené `scale(1.5, 2)`.
 * Každý takt se horní zkopíruje do spodního a do horního se přikreslí nový
 * snímek - rozmazaný, do středu 45×45 s 15px okrajem (rozmazání tak vybledne
 * do ztracena) - a horní se plynule zviditelní. Malé rozlišení + roztažení
 * prohlížečem = měkká záře skoro zadarmo.
 *
 * YouTube kreslí ze storyboardu (dlaždice náhledů), my z `<video>` ve stejném
 * bloku, a dokud nemá snímek, z obrázku (náhled, obal) - jde to tedy i bez
 * přehrávání a pro všechny služby.
 */

const STORAGE_KEY = "aura.ambient";
const SIZE = 75;
const PAD = 15;
/** YouTube má takt 5 s (podle storyboardu); z živého videa stačí kratší. */
const TICK_MS = 1000;
/** Síla záře - YouTube kreslí snímek s průhledností 0.4. */
const STRENGTH = 0.8;

const listeners = new Set<() => void>();

function ReadAmbient(): boolean {
    try { return window.localStorage.getItem(STORAGE_KEY) === "on"; } catch { return false; }
}

export function SetAmbient(on: boolean) {
    try { window.localStorage.setItem(STORAGE_KEY, on ? "on" : "off"); } catch { /* jen tahle stránka */ }
    for (const listener of listeners) listener();
}

/** Zapnuto/vypnuto - sdílené přes nastavení aplikace i přehrávače. */
export function useAmbientMode(): boolean {
    return useSyncExternalStore(
        listener => { listeners.add(listener); return () => listeners.delete(listener); },
        ReadAmbient,
        () => false,
    );
}

/**
 * Patří jako první dítě do `relative` bloku, který obaluje médium (a nesmí
 * ořezávat - `overflow-hidden` dát až dovnitř). `<video>` v tom bloku najde sama.
 */
export function Ambient({ image }: { image?: string | null | undefined }) {
    const isOn = useAmbientMode();
    const bottomRef = useRef<HTMLCanvasElement>(null);
    const topRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const bottom = bottomRef.current;
        const top = topRef.current;
        if (!isOn || !bottom || !top) return;
        const bottomCtx = bottom.getContext("2d");
        const topCtx = top.getContext("2d");
        if (!bottomCtx || !topCtx) return;

        // cizí obrázek canvas „zašpiní", ale číst z něj nic nepotřebujeme - jen kreslit
        const picture = new Image();
        if (image) picture.src = image;

        function Tick() {
            // skrytou kartu přibrzdí prohlížeč sám (časovače na pozadí), hlídat to netřeba
            if (!top || !bottomCtx || !topCtx) return;
            const video = top.closest("[data-ambient]")?.parentElement?.querySelector("video");
            const source = video && video.readyState >= 2 && video.videoWidth
                ? video
                : picture.complete && picture.naturalWidth ? picture : null;
            if (!source) return;

            bottomCtx.clearRect(0, 0, SIZE, SIZE);
            bottomCtx.drawImage(top, 0, 0);

            top.style.transition = "none";
            top.style.opacity = "0";
            void top.offsetWidth; // ať se nula opravdu použije, než začne přechod

            // smazat, ne kreslit přes - sčítaná průhlednost by z měkkých okrajů udělala hranatý blok
            topCtx.clearRect(0, 0, SIZE, SIZE);
            topCtx.filter = "blur(5px)";
            topCtx.drawImage(source, PAD, PAD, SIZE - 2 * PAD, SIZE - 2 * PAD);

            top.style.transition = `opacity ${TICK_MS}ms linear`;
            top.style.opacity = "1";
        }

        picture.onload = Tick;
        Tick();
        const timer = window.setInterval(Tick, TICK_MS);
        return () => {
            window.clearInterval(timer);
            picture.onload = null;
            bottomCtx.clearRect(0, 0, SIZE, SIZE);
            topCtx.clearRect(0, 0, SIZE, SIZE);
        };
    }, [isOn, image]);

    if (!isOn) return null;
    return (
        <div data-ambient aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10" style={{ transform: "scale(1.5, 2)", opacity: STRENGTH }}>
            <canvas ref={bottomRef} width={SIZE} height={SIZE} className="absolute inset-0 h-full w-full" />
            <canvas ref={topRef} width={SIZE} height={SIZE} className="absolute inset-0 h-full w-full opacity-0" />
        </div>
    );
}

/** Přepínač do nastavení aplikace (stejný prvek jako téma). */
export function AmbientSwitch() {
    const isOn = useAmbientMode();
    return (
        <ToggleButtonGroup
            aria-label="Ambient mode"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[isOn ? "on" : "off"]}
            onSelectionChange={keys => { const [key] = keys; SetAmbient(key === "on"); }}
        >
            <ToggleButton id="off">off</ToggleButton>
            <ToggleButton id="on">on</ToggleButton>
        </ToggleButtonGroup>
    );
}
