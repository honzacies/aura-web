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
