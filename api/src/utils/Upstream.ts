/** Cizí server, co neodpoví do 15 s, nás nesmí držet na otevřeném spojení. */
const UPSTREAM_TIMEOUT_MS = 15_000;

/**
 * `fetch` na cizí služby (SoundCloud, HeroHero, CDN) s timeoutem.
 *
 * `wholeBody: false` hlídá jen dobu do hlaviček - pro odpovědi, které se
 * streamují rovnou klientovi. Tam čtení těla trvá tak dlouho, jak rychle
 * odebírá klient, a timeout na celé tělo by delší stahování useknul.
 */
export async function Upstream(url: string | URL | Request, init: RequestInit = {}, wholeBody = true): Promise<Response> {
    if (wholeBody) return fetch(url, { ...init, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}
