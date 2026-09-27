import { Upstream } from "../../utils/Upstream.js";

/**
 * PO token + visitor data z externího session serveru.
 *
 * Bez nich googlevideo vydá z adaptivních formátů jen ~16 MB a pak vrací 403
 * (ověřeno: nepomůžou menší bloky, `&range=` v URL ani čerstvá session).
 * Stejné řešení má cobalt - `getYouTubeSession()` POSTuje na `/get_pot`.
 *
 * Token generuje BotGuard, což je samostatná služba (např. bgutil pot
 * provider); tenhle soubor je jen její klient. Bez `YT_SESSION_SERVER`
 * se nic nerozbije, jen platí ten 16MB strop.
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

async function Fetch(): Promise<YouTubeSession | null> {
    const server = process.env["YT_SESSION_SERVER"];
    if (!server) {
        // Pokus: token přímo tady přes bgutils-js (PoToken.ts), jen na výslovné zapnutí
        if (process.env["YT_LOCAL_PO_TOKEN"] !== "1") return null;
        // dynamicky - jsdom je velký a bez přepínače se nemá vůbec načítat
        return import("./PoToken.js").then(m => m.GenerateLocalSession()).catch(err => {
            console.error("YouTube session: lokální PO token selhal:", err?.message ?? err);
            return null;
        });
    }

    const res = await Upstream(new URL("/get_pot", server), { method: "POST" }).catch(() => null);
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
