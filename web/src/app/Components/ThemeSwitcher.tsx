"use client";

import { ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

/** Světlo / tma / podle systému - stejný prvek jako přepínač auto/video/audio. */
export function ThemeSwitcher() {
    const [mounted, setMounted] = useState(false);
    const { theme, setTheme } = useTheme();

    // Téma je známé až na klientovi - bez tohohle hydration mismatch
    useEffect(() => { setMounted(true); }, []);
    if (!mounted) return null;

    return (
        <ToggleButtonGroup
            aria-label="Theme"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[theme ?? "system"]}
            onSelectionChange={keys => { const [key] = keys; if (key) setTheme(String(key)); }}
        >
            <ToggleButton id="light">light</ToggleButton>
            <ToggleButton id="dark">dark</ToggleButton>
            <ToggleButton id="system">system</ToggleButton>
        </ToggleButtonGroup>
    );
}
