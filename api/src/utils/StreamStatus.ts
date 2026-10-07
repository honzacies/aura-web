/**
 * Co zrovna dělá stahování na straně serveru - kolik má otevřených pruhů a co
 * se naposledy stalo. Do těla odpovědi to propašovat nejde (tečou tudy syrová
 * data média), takže si to web vyzvedne zvlášť přes `POST /stream-status`.
 *
 * Jen pro ukecanost v UI: když se záznam ztratí, nic se nerozbije.
 */

export type StreamEvent = "single" | "added" | "backoff";

export interface StreamStatus {
    lanes: number;
    event: StreamEvent;
}

/** Po téhle době bez zápisu je záznam k ničemu - stahování už dávno skončilo. */
const TTL_MS = 60_000;

const statuses = new Map<string, { status: StreamStatus; at: number }>();

export function SetStreamStatus(key: string, status: StreamStatus): void {
    statuses.set(key, { status, at: Date.now() });

    // Úklid při zápisu - fronta se ptá jen na to, co zrovna běží.
    if (statuses.size > 100) {
        const now = Date.now();
        for (const [id, entry] of statuses) if (now - entry.at > TTL_MS) statuses.delete(id);
    }
}

export function ClearStreamStatus(key: string): void {
    statuses.delete(key);
}

/** Stavy k zadaným sigům; neznámé a prošlé se vynechají. */
export function GetStreamStatuses(keys: string[]): Record<string, StreamStatus> {
    const now = Date.now();
    const out: Record<string, StreamStatus> = {};

    for (const key of keys) {
        const entry = statuses.get(key);
        if (!entry) continue;
        if (now - entry.at > TTL_MS) { statuses.delete(key); continue; }
        out[key] = entry.status;
    }

    return out;
}
