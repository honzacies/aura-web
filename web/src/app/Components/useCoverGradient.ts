"use client";

import * as ColorThief from "colorthief";
import { useEffect, useRef, useState } from "react";

/**
 * Měkký gradient pozadí karty z barev obalu / náhledu. `imgRef` patří na
 * skrytý <img> se stejnou URL - ColorThief čte pixely z načteného obrázku.
 */
export function useCoverGradient(url: string) {
    const imgRef = useRef<HTMLImageElement>(null);
    const [gradientCSS, setGradientCSS] = useState("");

    useEffect(() => {
        const img = imgRef.current;
        if (!img || !url) return;
        // Bez CORS by canvas byl „tainted" a ColorThief by pixely nepřečetl
        img.crossOrigin = "Anonymous";

        const HandleLoad = async () => {
            try {
                // ColorThief typuje Color bez _r/_g/_b, i když je za běhu vrací
                const palette = await ColorThief.getPalette(img) as unknown as Array<{ _r: number; _g: number; _b: number }>;
                if (!palette) return;
                const [c0, c1, c2, c3, c4] = palette.map(rgb => `rgb(${rgb._r}, ${rgb._g}, ${rgb._b})`);
                setGradientCSS(`
                    radial-gradient(circle at 20% 20%, ${c0} 0%, transparent 100%),
                    radial-gradient(circle at 80% 20%, ${c1} 0%, transparent 100%),
                    radial-gradient(circle at 80% 80%, ${c2} 0%, transparent 100%),
                    radial-gradient(circle at 20% 80%, ${c3} 0%, transparent 100%),
                    ${c4}
                `);
            } catch (err) {
                console.error("Chyba při parsování barev přes ColorThief", err);
            }
        };

        if (img.complete) void HandleLoad();
        else img.onload = HandleLoad;
    }, [url]);

    return { imgRef, gradientCSS };
}
