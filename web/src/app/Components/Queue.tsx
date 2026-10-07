"use client";

import { Button, Card, Chip, CloseButton, ProgressBar, ProgressCircle } from "@heroui/react";
import { CancelItem, DismissFinished, DismissItem, IsCancellable, IsFinished, type QueueItem, type QueueTrack, useQueue } from "./DownloadQueue";
import { useEffect, useState } from "react";

const PHASE: Record<QueueItem["phase"], { label: string; color: "default" | "accent" | "success" | "danger" }> = {
    waiting: { label: "queued", color: "default" },
    downloading: { label: "downloading", color: "accent" },
    remuxing: { label: "remuxing", color: "accent" },
    saving: { label: "saving", color: "accent" },
    done: { label: "done", color: "success" },
    error: { label: "error", color: "danger" },
    cancelled: { label: "cancelled", color: "default" },
};

/** Podíl stahování na celkovém průběhu položky - zbytek připadá na remux. */
const DOWNLOAD_SHARE = 0.9;

function FormatSize(bytes: number): string {
    return bytes < 1024 * 1024
        ? `${Math.max(1, Math.round(bytes / 1024))} KB`
        : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Součet odhadů - jen když ho mají všechny stopy, jinak by procenta lhala. */
function TotalEstimate(tracks: QueueTrack[]): number | null {
    if (tracks.length === 0 || tracks.some(track => track.estimate === null)) return null;
    return tracks.reduce((sum, track) => sum + (track.estimate ?? 0), 0);
}

/** Stažený podíl 0-1. Odhad může být nižší než skutečnost, proto strop 99 % do dokončení. */
function DownloadRatio(item: QueueItem): number | null {
    const estimate = TotalEstimate(item.tracks);
    return estimate ? Math.min(item.bytes / estimate, 0.99) : null;
}

/** Celkový průběh položky 0-1 (pro prstenec). Remux lokálního souboru nemá stahování. */
function ItemProgress(item: QueueItem): number {
    const hasDownload = item.tracks.length > 0;
    switch (item.phase) {
        case "waiting": return 0;
        case "downloading": return (DownloadRatio(item) ?? 0) * DOWNLOAD_SHARE;
        case "remuxing": return hasDownload ? DOWNLOAD_SHARE + (item.ratio ?? 0) * (1 - DOWNLOAD_SHARE) : (item.ratio ?? 0);
        default: return 1;
    }
}

/**
 * Co zrovna dělá server se spojeními. Stahování začíná jedním „pruhem" a
 * přidává další, dokud to drží - viz ChunkedStream v API.
 */
function PipeText(item: QueueItem): string | null {
    if (!item.pipes || item.phase !== "downloading") return null;
    switch (item.pipes.event) {
        case "single": return "currently just one pipe";
        case "added": return `ok everything chill, let's add another pipe (${item.pipes.lanes} now)`;
        case "backoff": return "pipe broke, falling back to one pipe";
    }
}

/** Spojení uškrtil zdroj; server už navazuje, takže to většinou samo naskočí. */
const STALLED_TEXT = "Oh shit the pipe just broke. Don't worry, we're already getting a new one.";

function StatusText(item: QueueItem): string {
    const estimate = TotalEstimate(item.tracks);
    if (item.isStalled && item.phase === "downloading") return STALLED_TEXT;
    switch (item.phase) {
        case "waiting": return "preparing…";
        case "downloading": return `downloading… ${FormatSize(item.bytes)}${estimate ? ` of ~${FormatSize(estimate)}` : ""}${item.speed ? ` (${FormatSize(item.speed)}/s)` : ""}`;
        case "remuxing": return `remuxing… ${Math.round((item.ratio ?? 0) * 100)} %`;
        case "saving": return "saving file…";
        case "done": return `saved · ${FormatSize(item.bytes)}`;
        case "error": return item.error ?? "download failed";
        case "cancelled": return "download cancelled";
    }
}

function QueueRow({ item }: { item: QueueItem }) {
    const phase = PHASE[item.phase];
    const downloadRatio = item.phase === "downloading" ? DownloadRatio(item) : null;
    // Bez odhadu stahování i příprava běží bez konce; remux má procenta z ffmpeg
    const isIndeterminate = item.phase === "waiting" || item.phase === "saving" || (item.phase === "downloading" && downloadRatio === null);
    const value = IsFinished(item) ? 100 : (downloadRatio ?? item.ratio ?? 0) * 100;

    return (
        <li className="motion-safe:animate-queue-in flex flex-col gap-2 p-3">
            <div className="flex flex-row items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                    <p className="truncate text-sm text-foreground" title={item.title}>{item.title}</p>
                    <p className="text-xs text-muted">{item.source}</p>
                </div>
                <div className="flex shrink-0 flex-row items-center gap-1">
                    <Chip size="sm" color={phase.color}>{phase.label}</Chip>
                    {IsFinished(item) && <CloseButton aria-label="Remove from queue" onPress={() => DismissItem(item.id)} />}
                    {IsCancellable(item) && <CloseButton aria-label="Cancel download" onPress={() => CancelItem(item.id)} />}
                </div>
            </div>

            <ProgressBar
                aria-label={StatusText(item)}
                size="sm"
                color={phase.color}
                isIndeterminate={isIndeterminate}
                value={value}
            >
                <ProgressBar.Track><ProgressBar.Fill /></ProgressBar.Track>
            </ProgressBar>

            <p className={`text-xs tabular-nums ${item.phase === "error" ? "text-danger" : item.isStalled ? "text-warning" : "text-muted"}`}>{StatusText(item)}</p>

            {!item.isStalled && PipeText(item) && (
                <p className="text-[11px] text-muted/70">{PipeText(item)}</p>
            )}

            {/* Po stopách, ať je vidět, jestli se ještě tahá obraz, nebo už jen zvuk */}
            {item.phase === "downloading" && item.tracks.length > 0 && (
                <ul className="flex flex-col gap-0.5">
                    {item.tracks.map(track => (
                        <li key={track.kind} className={`flex flex-row justify-between text-xs tabular-nums ${track.isDone ? "text-success" : "text-muted"}`}>
                            <span>{track.kind}{track.isDone ? " ✓" : ""}</span>
                            <span>{FormatSize(track.bytes)}{track.estimate ? ` / ~${FormatSize(track.estimate)}` : ""}</span>
                        </li>
                    ))}
                </ul>
            )}
        </li>
    );
}

/**
 * Fronta stahování vpravo dole, nad overlayem obsahu.
 * Otevřená = box se všemi transakcemi. Zavřená = kolečko s prstencem
 * celkového průběhu aktivních položek; procenta se ukážou při najetí.
 */
export default function Queue() {
    const items = useQueue();
    const [isOpen, setIsOpen] = useState(false);
    const count = items.length;
    const active = items.filter(item => !IsFinished(item));
    const percent = active.length > 0
        ? Math.round(active.reduce((sum, item) => sum + ItemProgress(item), 0) / active.length * 100)
        : null;

    // Nová položka frontu otevře, ať je vidět, že se něco rozjelo
    useEffect(() => { if (count > 0) setIsOpen(true); }, [count]);

    // Když je všechno dokončené, fronta se po chvíli sama zavře jako toast.
    useEffect(() => {
        if (!isOpen || count === 0 || active.length > 0) return;
        const timer = setTimeout(() => setIsOpen(false), 5000);
        return () => clearTimeout(timer);
    }, [isOpen, active.length, count]);

    return (
        <section aria-label="Download queue" aria-live="polite" className="fixed right-4 bottom-4 z-50 flex flex-col items-end">
            {isOpen ? (
                <Card className="motion-safe:animate-queue-in w-[min(20rem,calc(100vw-2rem))] gap-0 p-0">
                    <div className="flex flex-row items-center justify-between gap-2 border-b border-separator py-2 pr-2 pl-3">
                        <p className="whitespace-nowrap text-sm text-foreground">
                            queue <span className="text-xs text-muted">{active.length > 0 ? `· ${active.length} active` : count > 0 ? "· all done" : ""}</span>
                        </p>
                        <div className="flex flex-row items-center gap-1">
                            {items.some(IsFinished) && (
                                <Button size="sm" variant="tertiary" onPress={DismissFinished}>clear finished</Button>
                            )}
                            <Button size="sm" isIconOnly variant="tertiary" aria-label="Close queue" onPress={() => setIsOpen(false)}>
                                <svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" aria-hidden="true" className="fill-current"><path d="M480-344 240-584l56-56 184 184 184-184 56 56-240 240Z" /></svg>
                            </Button>
                        </div>
                    </div>
                    {count > 0 ? (
                        <ul className="flex max-h-[60dvh] flex-col divide-y divide-separator overflow-y-auto">
                            {items.map(item => <QueueRow key={item.id} item={item} />)}
                        </ul>
                    ) : (
                        <p className="p-4 text-center text-xs text-muted">No downloads yet - pick a quality on a track or post.</p>
                    )}
                </Card>
            ) : (
                // Prstenec je MIMO Button - HeroUI Button zmenšuje všechna SVG uvnitř na 16 px
                <div className="group relative size-12">
                    <Button
                        isIconOnly
                        variant="tertiary"
                        aria-label={percent !== null ? `Open download queue, ${percent}% downloaded` : "Open download queue"}
                        onPress={() => setIsOpen(true)}
                        className="size-12 rounded-full shadow-lg [&_svg]:size-6"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" aria-hidden="true" className={`fill-accent ${percent !== null ? "group-hover:hidden group-focus-visible:hidden" : ""}`}><path d="M439-82q-76-8-141.5-42.5t-113.5-88Q136-266 108.5-335T81-481q0-155 102.5-268.5T440-880v80q-121 17-200 107.5T161-481q0 121 79 211.5T439-162v80Zm40-198L278-482l57-57 104 104v-245h80v245l103-103 57 58-200 200Zm40 198v-80q43-6 82.5-23t73.5-43l58 58q-47 37-101 59.5T519-82Zm158-652q-35-26-74.5-43T520-800v-80q59 6 113 28.5T733-792l-56 58Zm112 506-56-57q26-34 42-73.5t22-82.5h82q-8 59-30 113.5T789-228Zm8-293q-6-43-22-82.5T733-677l56-57q38 45 61 99.5T879-521h-82Z" /></svg>
                        {percent !== null && (
                            <span aria-hidden="true" className="hidden text-xs text-accent tabular-nums group-hover:block group-focus-visible:block">{percent}%</span>
                        )}
                    </Button>
                    {percent !== null && (
                        // Prstenec kolem tlačítka = „border", který se plní podle průběhu
                        <ProgressCircle aria-hidden value={percent} className="pointer-events-none absolute inset-0 size-12 [&_svg]:size-12">
                            <ProgressCircle.Track viewBox="0 0 48 48" strokeWidth={3}>
                                <ProgressCircle.TrackCircle cx={24} cy={24} r={22.5} strokeWidth={3} />
                                <ProgressCircle.FillCircle cx={24} cy={24} r={22.5} strokeWidth={3} />
                            </ProgressCircle.Track>
                        </ProgressCircle>
                    )}
                </div>
            )}
        </section>
    );
}
