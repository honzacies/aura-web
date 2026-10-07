"use client";

/**
 * Fronta stahování - sdílený stav mezi kartami obsahu (které stahování
 * spouští) a panelem Queue (který ho ukazuje).
 *
 * Záměrně mimo React strom: stahování musí doběhnout i když uživatel kartu
 * zavře nebo vloží další odkaz a komponenta se odmountuje.
 */

import { useSyncExternalStore } from "react";
import { CurrentSig, FetchStreamStatuses, type StreamStatus } from "./api";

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
    /** B/s za poslední ~3 s stahování, null než je z čeho počítat. */
    speed: number | null;
    /** Pár sekund nepřišel ani bajt - server mezitím navazuje spojení. */
    isStalled: boolean;
    /** Sig, pod kterým běží stahování - podle něj se zjišťuje stav na serveru. */
    sig: string | null;
    /** Kolik pruhů má server otevřených a co se naposledy stalo. */
    pipes: StreamStatus | null;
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
/** Hlídač ticha - mimo `items`, ať stav fronty zůstane čistá data. */
const stallTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Jak dlouho nesmí přijít ani bajt, než to fronta přizná. Server mezitím
 * zahazuje uškrcené spojení a navazuje od stejného místa (ChunkedStream),
 * takže to většinou samo naskočí - ale uživatel ať nekouká na zamrzlé číslo.
 */
const STALL_MS = 6_000;

/** Jak často se server ptáme, kolik má pruhů. */
const PIPES_POLL_MS = 3_000;
let pipesTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Dokud něco běží, jedním dotazem se zjistí stav všech stahování naráz.
 * Jakmile není co sledovat, hlídání se zastaví.
 */
function WatchPipes() {
    if (pipesTimer) return;

    const timer = setInterval(async () => {
        const running = items.filter(item => item.sig !== null && item.phase === "downloading");
        if (running.length === 0) {
            clearInterval(timer);
            pipesTimer = null;
            return;
        }

        const sigs = running.map(item => item.sig as string);
        const statuses = await FetchStreamStatuses(sigs);
        for (const item of running) {
            const status = statuses[CurrentSig(item.sig as string)];
            if (status) Update(item.id, () => ({ pipes: status }));
        }
    }, PIPES_POLL_MS);
    pipesTimer = timer;
}

/** Po každém kousku dat znovu - ticho delší než STALL_MS se ukáže ve frontě. */
function WatchStall(id: string) {
    clearTimeout(stallTimers.get(id));
    stallTimers.set(id, setTimeout(() => Update(id, () => ({ isStalled: true, speed: null })), STALL_MS));
}

function ClearStall(id: string) {
    clearTimeout(stallTimers.get(id));
    stallTimers.delete(id);
}

/**
 * Rychlost jako rozdíl bajtů přes klouzavé okno - okamžitá hodnota mezi
 * dvěma kusy dat by skákala (chunk dorazí najednou, mezi HLS segmenty pauza).
 */
const SPEED_WINDOW_MS = 3000;
const speedSamples = new Map<string, Array<{ at: number; bytes: number }>>();

function MeasureSpeed(id: string, bytes: number): number | null {
    const now = performance.now();
    const samples = speedSamples.get(id) ?? [];
    samples.push({ at: now, bytes });
    // nejstarší vzorek nechat těsně za oknem, ať okno pokrývá celé 3 s
    while (samples.length > 2 && now - samples[1].at > SPEED_WINDOW_MS) samples.shift();
    speedSamples.set(id, samples);
    const first = samples[0];
    const elapsed = now - first.at;
    return elapsed >= 500 ? (bytes - first.bytes) / elapsed * 1000 : null;
}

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
    /** Bez něj se jen nezjišťuje stav pruhů (remux ho nemá). */
    sig?: string,
): Promise<void> {
    const id = crypto.randomUUID();
    const controller = new AbortController();
    controllers.set(id, controller);

    items = [{
        id, title, source, phase: "waiting", bytes: 0, ratio: null, speed: null, isStalled: false,
        sig: sig ?? null, pipes: null, error: null,
        tracks: tracks.map(track => ({ ...track, bytes: 0, isDone: false })),
    }, ...items];
    Emit();

    const context: QueueContext = {
        report: update => Update(id, () => update),
        progress: (kind, bytes, isDone = false) => {
            WatchStall(id);
            Update(id, item => {
                const next = item.tracks.map(track => track.kind === kind ? { ...track, bytes, isDone: isDone || track.isDone } : track);
                const total = next.reduce((sum, track) => sum + track.bytes, 0);
                return { tracks: next, bytes: total, speed: MeasureSpeed(id, total), isStalled: false };
            });
        },
        signal: controller.signal,
    };

    WatchPipes();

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
        speedSamples.delete(id);
        ClearStall(id);
    }
}
