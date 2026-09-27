import { FastifyReply, FastifyRequest } from "fastify";

const WINDOW_MS = 60 * 1000;
/**
 * Požadavků na IP za minutu. Přehrání HeroHero videa stojí 3 (download +
 * obraz + zvuk), stažení další 2 - na normální používání je to s rezervou.
 */
const LIMIT = 60;

// ponytail: in-memory fixed window, jeden proces. Za reverse proxy je potřeba
// `trustProxy` ve fastify(), jinak mají všichni stejnou IP a sdílí jeden limit.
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
const STREAMS_TOTAL = 40;
const openStreams = new Map<string, number>();
let openTotal = 0;

/** false = plno. Místo se uvolní samo, až se odpověď zavře (i při odpojení klienta). */
export function AcquireStreamSlot(request: FastifyRequest, reply: FastifyReply): boolean {
    const ip = request.ip;
    const mine = openStreams.get(ip) ?? 0;
    if (mine >= STREAMS_PER_IP || openTotal >= STREAMS_TOTAL) return false;

    openStreams.set(ip, mine + 1);
    openTotal++;
    reply.raw.once("close", () => {
        const left = (openStreams.get(ip) ?? 1) - 1;
        if (left > 0) openStreams.set(ip, left); else openStreams.delete(ip);
        openTotal--;
    });
    return true;
}

export async function RateLimit(request: FastifyRequest, reply: FastifyReply) {
    if (request.method === "OPTIONS" || request.url === "/status") return;

    const now = Date.now();
    const entry = hits.get(request.ip);

    if (!entry || entry.resetAt <= now) {
        hits.set(request.ip, { count: 1, resetAt: now + WINDOW_MS });
        return;
    }

    if (++entry.count > LIMIT) {
        return reply
            .code(429)
            .header("Retry-After", Math.ceil((entry.resetAt - now) / 1000))
            .send({ err: "error.rate_limited", msg: "Too many requests, slow down." });
    }
}
