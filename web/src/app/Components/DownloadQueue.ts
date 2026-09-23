"use client";

/**
 * Fronta stahování - sdílený stav mezi kartami obsahu (které stahování
 * spouští) a panelem Queue (který ho ukazuje).
 *
 * Záměrně mimo React strom: stahování musí doběhnout i když uživatel kartu
 * zavře nebo vloží další odkaz a komponenta se odmountuje.
 */

import { useSyncExternalStore } from "react";

export type QueuePhase = "waiting" | "downloading" | "remuxing" | "saving" | "done" | "error" | "cancelled";

export type TrackKind = "video" | "audio";

export interface QueueTrack {
    kind: TrackKind;
    bytes: number;
    /**
     * Odhad velikosti z bitrate × délky - server u HLS velikost předem nezná
     * (segmenty slévá za běhu), takže přesné číslo není odkud vzít.
     */
    estimate: number | null;
    isDone: boolean;
}

export interface QueueItem {
    id: string;
    title: string;
    source: "soundcloud" | "herohero" | "youtube" | "remux";
    phase: QueuePhase;
    /** Celkem stažené (součet stop), u remuxu velikost souboru. */
    bytes: number;
    tracks: QueueTrack[];
    /** 0-1, známé jen u remuxu. */
    ratio: number | null;
    error: string | null;
}

export interface QueueContext {
    report: (update: Partial<Pick<QueueItem, "phase" | "bytes" | "ratio">>) => void;
    /** Průběh jedné stopy; `isDone` až po jejím dostažení. */
    progress: (kind: TrackKind, bytes: number, isDone?: boolean) => void;
    /** Zrušení z fronty - předat do fetch, ať se spojení opravdu zavře. */
    signal: AbortSignal;
}

const EMPTY: QueueItem[] = [];
let items: QueueItem[] = EMPTY;
const listeners = new Set<() => void>();
/** Mimo `items`, ať stav fronty zůstane čistá data. */
const controllers = new Map<string, AbortController>();

function Emit() {
    for (const listener of listeners) listener();
}

function Update(id: string, change: (item: QueueItem) => Partial<QueueItem>) {
    items = items.map(item => item.id === id ? { ...item, ...change(item) } : item);
    Emit();
}

function Subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function useQueue(): QueueItem[] {
    return useSyncExternalStore(Subscribe, () => items, () => EMPTY);
}

/** bitrate (bit/s) × délka (s) -> bajty; bez jednoho z nich odhad není. */
export function EstimateBytes(bitsPerSecond: number | null | undefined, seconds: number | null | undefined): number | null {
    return bitsPerSecond && seconds ? Math.round(bitsPerSecond * seconds / 8) : null;
}

export function IsFinished(item: QueueItem): boolean {
    return item.phase === "done" || item.phase === "error" || item.phase === "cancelled";
}

/** Zrušit jde jen stahování - remux sdílí jednu instanci ffmpeg se všemi ostatními. */
export function IsCancellable(item: QueueItem): boolean {
    return item.phase === "waiting" || item.phase === "downloading";
}

export function CancelItem(id: string) {
    controllers.get(id)?.abort();
}

export function DismissItem(id: string) {
    items = items.filter(item => item.id !== id);
    Emit();
}

export function DismissFinished() {
    items = items.filter(item => !IsFinished(item));
    Emit();
}

/**
 * Přidá položku do fronty a spustí `task`. Průběh hlásí přes kontext,
 * konec (hotovo / chyba / zrušeno) nastaví fronta sama.
 */
export async function RunQueued(
    title: string,
    source: QueueItem["source"],
    tracks: Array<{ kind: TrackKind; estimate: number | null }>,
    task: (context: QueueContext) => Promise<void>,
): Promise<void> {
    const id = crypto.randomUUID();
    const controller = new AbortController();
    controllers.set(id, controller);

    items = [{
        id, title, source, phase: "waiting", bytes: 0, ratio: null, error: null,
        tracks: tracks.map(track => ({ ...track, bytes: 0, isDone: false })),
    }, ...items];
    Emit();

    const context: QueueContext = {
        report: update => Update(id, () => update),
        progress: (kind, bytes, isDone = false) => Update(id, item => {
            const next = item.tracks.map(track => track.kind === kind ? { ...track, bytes, isDone: isDone || track.isDone } : track);
            return { tracks: next, bytes: next.reduce((sum, track) => sum + track.bytes, 0) };
        }),
        signal: controller.signal,
    };

    try {
        await task(context);
        Update(id, () => ({ phase: "done", ratio: 1 }));
    } catch (err) {
        if (controller.signal.aborted) {
            Update(id, () => ({ phase: "cancelled" }));
        } else {
            console.error("Stažení selhalo", err);
            Update(id, () => ({ phase: "error", error: err instanceof Error ? err.message : "Download failed." }));
        }
    } finally {
        controllers.delete(id);
    }
}
