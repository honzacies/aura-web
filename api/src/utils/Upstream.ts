/** Cizí server, co neodpoví do 15 s, nás nesmí držet na otevřeném spojení. */
const UPSTREAM_TIMEOUT_MS = 15_000;

/**
 * Status pro „cizí služba selhala" (YouTube, SoundCloud, HeroHero, CDN).
 * NE 502: Cloudflare u 502/504 z originu zahodí tělo a pošle vlastní stránku
 * („error code: 502"), takže by web nikdy nedostal náš `err` kód a ukázal jen
 * obecnou chybu. 424 Failed Dependency Cloudflare propustí beze změny.
 */
export const UPSTREAM_FAILED = 424;

/**
 * Provoz na YouTube/Google jde přes Cloudflare WARP (kontejner `warp`
 * v compose aury, HTTP proxy), ostatní (SoundCloud, HeroHero) napřímo.
 * Podepsané URL googlevideo jsou vázané na IP, která si je vyžádala - proto
 * přes proxy musí jít všechno: Innertube, googlevideo i BotGuard (PO token).
 * Bez `YOUTUBE_PROXY` (lokální vývoj) jde všechno napřímo.
 */
const YOUTUBE_PROXY = process.env["YOUTUBE_PROXY"];
const PROXIED_HOST = /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|ytimg\.com|googleapis\.com|google\.com)$/i;

/** Adresa z čehokoliv, co bere `fetch`. */
export function Href(url: string | URL | Request): string {
    return typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
}

function ProxyFor(url: string | URL | Request): string | undefined {
    if (!YOUTUBE_PROXY) return undefined;
    const href = Href(url);
    return URL.canParse(href) && PROXIED_HOST.test(new URL(href).hostname) ? YOUTUBE_PROXY : undefined;
}

/**
 * `fetch` na cizí služby (SoundCloud, HeroHero, YouTube, CDN) s timeoutem.
 *
 * `wholeBody: false` hlídá jen dobu do hlaviček - pro odpovědi, které se
 * streamují rovnou klientovi. Tam čtení těla trvá tak dlouho, jak rychle
 * odebírá klient, a timeout na celé tělo by delší stahování useknul.
 */
export async function Upstream(url: string | URL | Request, init: RequestInit = {}, wholeBody = true): Promise<Response> {
    const proxy = ProxyFor(url);
    // `proxy` je rozšíření fetch v Bunu (není v typech RequestInit)
    const withProxy = (proxy ? { ...init, proxy } : init) as RequestInit;

    if (wholeBody) return fetch(url, { ...withProxy, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
        return await fetch(url, { ...withProxy, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}
