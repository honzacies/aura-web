/**
 * Volání aura API. Jedno místo pro base URL, invite kód a stahování streamu,
 * ať to nekaždá contentType komponenta neřeší po svém.
 */

// same-origin, Next to přepošle na API (rewrites v next.config.ts)
export const API_BASE = "";

/**
 * Tajný invite kód do aury. Nastavuje se v Nastavení (Settings.tsx).
 */
export const ACCESS_KEY_STORAGE = "aura.accessKey";

export function ReadAccessKey(): string {
    if (typeof window === "undefined") return "";
    return window.localStorage.getItem(ACCESS_KEY_STORAGE) ?? "";
}

export function GetAccessKeyHeader(): Record<string, string> {
    const key = ReadAccessKey();
    return key ? { "X-Aura-Access-Key": key } : {};
}

export interface StreamRequest {
    key: string;
    mode: "auto" | "video" | "audio";
    quality?: string;
    /** Který asset postu streamovat - jen HeroHero galerie. */
    index?: number;
    /** Přerušení stahování; do těla requestu se neposílá. */
    signal?: AbortSignal;
}

/**
 * Sig platí hodinu. U dlouhého videa by během koukání odumřel, takže si ho web
 * chvíli před koncem vymění za nový (`POST /renew`) a dál používá ten čerstvý.
 * Karty o tom nemusí vědět - `RequestStream` si aktuální sig najde sám.
 *
 * Server vymění jen živý sig ze stejné IP a jen těsně před vypršením; starý
 * tím hned umírá, takže z jednoho nejdou vyrobit dva.
 */
const renewed = new Map<string, string>();
const renewing = new Set<string>();

/** Výměna se spustí minutu před koncem - to už je server ochotný vyměňovat. */
const RENEW_BEFORE_MS = 60_000;

/** Poslední podoba sigu (řetěz výměn může být dlouhý). */
export function CurrentSig(sig: string): string {
    let current = sig;
    const seen = new Set<string>();
    for (let next = renewed.get(current); next && !seen.has(current); next = renewed.get(current)) {
        seen.add(current);
        current = next;
    }
    return current;
}

async function Renew(original: string) {
    const current = CurrentSig(original);
    if (renewing.has(current)) return;
    renewing.add(current);

    try {
        const res = await fetch(`${API_BASE}/renew`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...GetAccessKeyHeader() },
            body: JSON.stringify({ key: current }),
        });
        if (!res.ok) return;

        const { sig, expiresIn } = await res.json() as { sig?: string; expiresIn?: number };
        if (!sig) return;

        renewed.set(current, sig);
        WatchSig(original, expiresIn);
    } catch {
        // Síť zlobí - další pokus nebude, karta si o nový odkaz řekne sama
    } finally {
        renewing.delete(current);
    }
}

/**
 * Rozjede hlídání sigu. Volá se po `/download` a po každé výměně; `expiresIn`
 * je v sekundách, jak ho vrátil server.
 */
export function WatchSig(sig: string, expiresIn?: number) {
    if (!expiresIn || expiresIn <= 0) return;
    const delay = Math.max(expiresIn * 1000 - RENEW_BEFORE_MS, 1000);
    // ponytail: časovač se nikde neruší - zavřená karta znamená jedno zbytečné
    // volání /renew, které server stejně odmítne. Hlídat to by stálo víc kódu.
    setTimeout(() => { void Renew(sig); }, delay);
}

export function RequestStream({ signal, ...body }: StreamRequest): Promise<Response> {
    return fetch(`${API_BASE}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...GetAccessKeyHeader() },
        body: JSON.stringify({ ...body, key: CurrentSig(body.key) }),
        ...(signal ? { signal } : {}),
    });
}

/** Stav stahování na serveru - kolik má pruhů a co se naposledy stalo. */
export interface StreamStatus {
    lanes: number;
    event: "single" | "added" | "backoff";
}

/** Jedním dotazem pro všechna běžící stahování. Neznámé sigy prostě chybí. */
export async function FetchStreamStatuses(keys: string[]): Promise<Record<string, StreamStatus>> {
    if (keys.length === 0) return {};
    try {
        const res = await fetch(`${API_BASE}/stream-status`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...GetAccessKeyHeader() },
            body: JSON.stringify({ keys: keys.map(CurrentSig) }),
        });
        return res.ok ? await res.json() as Record<string, StreamStatus> : {};
    } catch {
        return {};
    }
}

/** Chybové kódy z /stream -> věta pro uživatele (fronta i přehrávač). */
const STREAM_ERROR_TEXT: Record<string, string> = {
    "error.invalid_sig": "This link expired - open it again.",
    "error.invalid_access_key": "HeroHero needs a valid access key - set it in settings.",
    "error.rate_limited": "Too many requests - try again in a minute.",
    "error.internal": "The aura server hit an error.",
    "err.soundcloud_file_url_empty": "SoundCloud refused this quality - try another one.",
    "err.soundcloud_file_unreachable": "SoundCloud refused this quality - try another one.",
    "err.soundcloud_invalid_quality": "This quality isn't available for this track.",
    "err.soundcloud_wasnt_ready_try_again": "SoundCloud wasn't ready yet - try again.",
    "err.hls_playlist_unreachable": "The source didn't send the stream - try again later.",
    "err.hls_playlist_empty": "The source sent an empty stream.",
    "err.hls_asset_not_found": "This video isn't there anymore.",
    "err.hls_invalid_quality": "This quality isn't available for this video.",
    "err.hls_no_audio_only_rendition": "This video has no separate audio track.",
};

/** Neznámý kód se ukáže tak, jak je - lepší než obecná hláška, když se ladí. */
export function StreamErrorText(code: string | undefined, status: number): string {
    return (code && STREAM_ERROR_TEXT[code]) ?? code ?? `Stream failed (HTTP ${status})`;
}

/** Přípona podle kontejneru - ffmpeg se podle ní rozhoduje, co dostal. */
const EXTENSION_BY_MIME: Record<string, string> = {
    "video/mp2t": "ts",
    "video/mp4": "mp4",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/mpeg": "mp3",
};

export function ExtensionForMime(mimeType: string): string {
    const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    return EXTENSION_BY_MIME[base] ?? "bin";
}

/**
 * Stáhne celý stream do paměti.
 *
 * `onProgress` dostává počet stažených bajtů - server u HLS neposílá
 * Content-Length (segmenty se slévají za běhu), takže procenta spočítat nejdou.
 */
export async function FetchStreamBytes(
    body: StreamRequest,
    onProgress?: (bytes: number) => void,
): Promise<{ data: Uint8Array; type: string; ext: string }> {
    const response = await RequestStream(body);

    if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(StreamErrorText(error?.err, response.status));
    }
    if (!response.body) throw new Error("The server sent no data.");

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        chunks.push(value);
        received += value.length;
        onProgress?.(received);
    }

    const data = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }

    const type = response.headers.get("Content-Type") ?? "application/octet-stream";
    return { data, type, ext: ExtensionForMime(type) };
}

/** Stáhne stream a vrátí blob URL k přehrání. */
export async function FetchStreamBlob(
    body: StreamRequest,
    onProgress?: (bytes: number) => void,
): Promise<{ url: string; type: string }> {
    const { data, type } = await FetchStreamBytes(body, onProgress);
    return { url: URL.createObjectURL(new Blob([data as BlobPart], { type })), type };
}

/** POST /download — obsah + sig k odkazu. Sdílí to hlavní formulář i playlist (sig pro každou skladbu). */
// biome-ignore lint/suspicious/noExplicitAny: tvar odpovědi se liší podle contentType, typ si určí karta
export async function PostDownload(url: string, mode: string): Promise<{ ok: boolean; json: any }> {
    const res = await fetch(`${API_BASE}/download`, {
        method: "POST",
        body: JSON.stringify({ url, mode }),
        headers: { "Content-Type": "application/json", ...GetAccessKeyHeader() },
    });
    return { ok: res.ok, json: await res.json().catch(() => null) };
}
