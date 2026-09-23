"use client";

import React, { useState, useRef, useCallback, useEffect } from "react";

interface SliderProps {
    value?: number;
    bufferedValue?: number; // Nově: kolik sekund je natrženo/buffered
    min?: number;
    max?: number;
    step?: number;
    onChange?: (value: number) => void;
    className?: string;
}

export function Slider({
    value = 0,
    bufferedValue = 0,
    min = 0,
    max = 100,
    step = 1,
    onChange,
    className = "",
}: SliderProps) {
    const [isDragging, setIsDragging] = useState(false);
    const [isHovered, setIsHovered] = useState(false);
    const [dragValue, setDragValue] = useState<number | null>(null);
    const trackRef = useRef<HTMLDivElement>(null);

    const currentValue = isDragging && dragValue !== null ? dragValue : value;

    const calculateValueFromPosition = useCallback(
        (clientX: number) => {
            if (!trackRef.current) return;
            const rect = trackRef.current.getBoundingClientRect();
            const width = rect.width;
            const offsetX = clientX - rect.left;

            let rawPercentage = Math.min(Math.max(offsetX / width, 0), 1);

            const rawValue = min + rawPercentage * (max - min);
            const steppedValue = Math.round((rawValue - min) / step) * step + min;

            return Math.min(Math.max(steppedValue, min), max);
        },
        [min, max, step]
    );

    useEffect(() => {
        if (!isDragging) return;

        const handleGlobalPointerMove = (e: PointerEvent) => {
            const newValue = calculateValueFromPosition(e.clientX);
            if (newValue !== undefined) {
                setDragValue(newValue);
                onChange?.(newValue);
            }
        };

        const handleGlobalPointerUp = () => {
            setIsDragging(false);
            setDragValue(null);
        };

        window.addEventListener("pointermove", handleGlobalPointerMove);
        window.addEventListener("pointerup", handleGlobalPointerUp);

        return () => {
            window.removeEventListener("pointermove", handleGlobalPointerMove);
            window.removeEventListener("pointerup", handleGlobalPointerUp);
        };
    }, [isDragging, calculateValueFromPosition, onChange]);

    const handlePointerDown = (e: React.PointerEvent) => {
        setIsDragging(true);
        const newValue = calculateValueFromPosition(e.clientX);
        if (newValue !== undefined) {
            setDragValue(newValue);
            onChange?.(newValue);
        }
    };

    const safeMax = max > min ? max : min + 1;
    const percentage = Math.min(Math.max(((currentValue - min) / (safeMax - min)) * 100, 0), 100);
    const bufferedPercentage = Math.min(Math.max(((bufferedValue - min) / (safeMax - min)) * 100, 0), 100);

    return (
        <div
            ref={trackRef}
            className={`relative flex items-center h-4 cursor-pointer group select-none touch-none ${className}`}
            onPointerDown={handlePointerDown}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
        >
            {/* Hlavní trať */}
            <div className="absolute w-full h-1 bg-white/20 rounded-full overflow-hidden transition-all duration-100 group-hover:h-1.5">
                {/* Vrstva pro Buffered data (světlejší / šedivější podklad) */}
                <div
                    className="absolute top-0 left-0 h-full bg-white/30 transition-all duration-200"
                    style={{ width: `${bufferedPercentage}%` }}
                />

                {/* Červená výplň (aktuální pozice přehrávání) */}
                <div
                    className="absolute top-0 left-0 h-full bg-accent z-10"
                    style={{ width: `${percentage}%` }}
                />
            </div>

            {/* Thumb (kolečko) */}
            <div
                className={`absolute h-3 w-3 bg-accent rounded-full shadow-md transition-transform duration-100 ease-out pointer-events-none z-20 scale-100 ${
                    isHovered || isDragging ? "scale-125" : ""
                }`}
                style={{
                    left: `calc(${percentage}% - 6px)`,
                }}
            />
        </div>
    );
}