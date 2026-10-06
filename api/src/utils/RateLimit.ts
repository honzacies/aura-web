import { isIP } from "node:net";
import { FastifyReply, FastifyRequest } from "fastify";

const WINDOW_MS = 60 * 1000;
/**
 * Požadavků na IP za minutu. Přehrání HeroHero videa stojí 3 (download +
 * obraz + zvuk), stažení další 2 - na normální používání je to s rezervou.
 */
const LIMIT = 60;

/**
 * Skutečná IP uživatele. Před aurou je Cloudflare → Caddy → web → api, takže
 * `request.ip` je IP uzlu Cloudflare (sdílí ji všichni z okolí - jeden člověk
 * by vyčerpal limit všem). Cloudflare posílá klienta v `CF-Connecting-IP`.
 *
 * Hlavičku si ale podvrhne kdokoliv, kdo jde na server mimo Cloudflare - proto
 * má Caddy pouštět jen rozsahy Cloudflare, a proto platí i globální stropy níž.
 * Bez hlavičky (lokální vývoj) IP spojení.
 */
export function ClientIp(request: FastifyRequest): string {
    const raw = request.headers["cf-connecting-ip"];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    return value && isIP(value) ? value : request.ip;
}

// ponytail: in-memory fixed window, jeden proces.
const hits = new Map<string, { count: number; resetAt: number }>();

// Prošlá okna se mažou, jinak by mapa rostla s každou novou IP donekonečna.
setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits) if (entry.resetAt <= now) hits.delete(ip);
}, WINDOW_MS).unref();

/**
 * Souběžné /stream. Minutový limit je nezachytí - stream běží dlouho, takže by
 * šlo každou minutu otevřít dalších 60 a nikdy je nečíst (každý drží blok
 * z upstreamu v paměti; ověřeno 2026-09-27: 20 pomalých streamů ≈ +120 MB).
 * Přehrání HeroHero = obraz + zvuk (2), k tomu stažení (2) - 6 je s rezervou.
 */
const STREAMS_PER_IP = 6;
/** Celkový strop - neplatí pro uživatele s invite kódem. */
const STREAMS_TOTAL = 40;
const openStreams = new Map<string, number>();
let openTotal = 0;

/**
 * false = plno. Místo se uvolní samo, až se odpověď zavře (i při odpojení klienta).
 * `isMember` (platný invite kód) = celkový strop se ho netýká, limit na IP ano.
 */
export function AcquireStreamSlot(request: FastifyRequest, reply: FastifyReply, isMember: boolean): boolean {
    const ip = ClientIp(request);
    const mine = openStreams.get(ip) ?? 0;
    if (mine >= STREAMS_PER_IP || (!isMember && openTotal >= STREAMS_TOTAL)) return false;

    openStreams.set(ip, mine + 1);
    if (!isMember) openTotal++;
    reply.raw.once("close", () => {
        const left = (openStreams.get(ip) ?? 1) - 1;
        if (left > 0) openStreams.set(ip, left); else openStreams.delete(ip);
        if (!isMember) openTotal--;
    });
    return true;
}

/**
 * Globální strop na /download pro všechny BEZ invite kódu dohromady. Každé
 * stažení = několik požadavků na YouTube přes jeden sdílený účet (a PO token),
 * takže i pod limitem na IP by mnoho IP (botnet, podvržená CF-Connecting-IP)
 * server i účet zahltilo. S invite kódem se nepočítá.
 */
const DOWNLOADS_PER_MINUTE = 300;
let downloads = { count: 0, resetAt: 0 };

export function TakeGlobalDownload(): boolean {
    const now = Date.now();
    if (downloads.resetAt <= now) downloads = { count: 0, resetAt: now + WINDOW_MS };
    return ++downloads.count <= DOWNLOADS_PER_MINUTE;
}

export async function RateLimit(request: FastifyRequest, reply: FastifyReply) {
    if (request.method === "OPTIONS" || request.url === "/status") return;

    const now = Date.now();
    const ip = ClientIp(request);
    const entry = hits.get(ip);

    if (!entry || entry.resetAt <= now) {
        hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
        return;
    }

    if (++entry.count > LIMIT) {
        return reply
            .code(429)
            .header("Retry-After", Math.ceil((entry.resetAt - now) / 1000))
            .send({ err: "error.rate_limited", msg: "Too many requests, slow down." });
    }
}
