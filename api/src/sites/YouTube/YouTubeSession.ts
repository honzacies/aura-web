import { Upstream } from "../../utils/Upstream.js";

/**
 * PO token + visitor data z externího session serveru.
 *
 * Bez nich googlevideo vydá z adaptivních formátů jen ~16 MB a pak vrací 403
 * (ověřeno: nepomůžou menší bloky, `&range=` v URL ani čerstvá session).
 * Stejné řešení má cobalt - `getYouTubeSession()` POSTuje na `/get_pot`.
 *
 * Token generuje BotGuard v samostatné službě - v produkci kontejner `potoken`
 * z compose aury (PoTokenServer.ts), jinak třeba bgutil pot provider; tenhle
 * soubor je jen její klient. Bez `YT_SESSION_SERVER` se nic nerozbije, jen
 * se jede bez tokenu.
 */

const RELOAD_INTERVAL_MS = Number(process.env["YT_SESSION_RELOAD_SECONDS"] ?? 900) * 1000;
/** Kratší token bývá známka toho, že ho generátor nevyrobil pořádně. */
const MIN_TOKEN_LENGTH = 160;

export interface YouTubeSession {
    poToken: string;
    visitorData: string;
}

let cached: { session: YouTubeSession; at: number } | null = null;
let inFlight: Promise<YouTubeSession | null> | null = null;

async function Fetch(contentBinding?: string): Promise<YouTubeSession | null> {
    const server = process.env["YT_SESSION_SERVER"];
    if (!server) return null;

    const res = await Upstream(new URL("/get_pot", server), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(contentBinding ? { content_binding: contentBinding } : {}),
    }).catch(() => null);
    if (!res || !res.ok) {
        console.error(`YouTube session: /get_pot vrátil ${res?.status ?? "nic"}`);
        return null;
    }

    const body = await res.json().catch(() => null) as any;
    // Provideři se liší v pojmenování - cobalt čte obě varianty
    const poToken: unknown = body?.potoken ?? body?.poToken;
    const visitorData: unknown = body?.visitor_data ?? body?.contentBinding;

    if (typeof poToken !== "string" || typeof visitorData !== "string" || !poToken || !visitorData) {
        console.error("YouTube session: odpověď nemá potoken/visitor_data");
        return null;
    }
    if (poToken.length < MIN_TOKEN_LENGTH) {
        console.warn(`YouTube session: poToken má jen ${poToken.length} znaků, nejspíš nebude fungovat`);
    }

    return { poToken, visitorData };
}

/** Poslední získaná session bez dotazu na server (panel v Tool Suite). */
export function PeekYouTubeSession(): YouTubeSession | null {
    return cached?.session ?? null;
}

/** Vrací `null`, když server není nastavený nebo neodpověděl. */
export function GetYouTubeSession(): Promise<YouTubeSession | null> {
    if (cached && Date.now() - cached.at < RELOAD_INTERVAL_MS) {
        return Promise.resolve(cached.session);
    }

    inFlight ??= Fetch()
        .then(session => {
            if (session) cached = { session, at: Date.now() };
            return session;
        })
        .finally(() => { inFlight = null; });

    return inFlight;
}

/**
 * Token vázaný na konkrétní video. SABR session token neuzná (ověřeno
 * 2026-09-30: s ním `STREAM_PROTECTION_STATUS` zůstane 2 a stahování se po
 * pár MB zastaví, s tímhle je 1 a stopa dojde celá).
 */
const byVideo = new Map<string, { token: string; at: number }>();

/**
 * Token vázaný na `videoId` (SABR) - nebo na cokoliv jiného, co se předá:
 * pro účet s cookies je to jeho datasyncId (viz AttachAccountPoToken).
 */
export async function GetVideoPoToken(videoId: string): Promise<string | null> {
    const known = byVideo.get(videoId);
    if (known && Date.now() - known.at < RELOAD_INTERVAL_MS) return known.token;

    const session = await Fetch(videoId);
    if (!session) return null;

    // starší záznamy uklidit, ať mapa neroste donekonečna
    for (const [id, entry] of byVideo) if (Date.now() - entry.at > RELOAD_INTERVAL_MS) byVideo.delete(id);
    byVideo.set(videoId, { token: session.poToken, at: Date.now() });
    return session.poToken;
}
