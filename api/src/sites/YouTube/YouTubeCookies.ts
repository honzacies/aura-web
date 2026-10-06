import { Href, Upstream } from "../../utils/Upstream.js";

/**
 * Cookie jar účtu YouTube pro klienta WEB - dostanou ho jen požadavky
 * s platným invite kódem (viz HasAccessKey), ostatní jdou přes TV.
 *
 * Výchozí cookies jsou v `YOUTUBE_COOKIES` (secret ve správě, hlavička `Cookie`
 * zkopírovaná z DevTools, ne `document.cookie` - tomu chybí HttpOnly cookies).
 * Od startu procesu se drží JEN TADY v paměti: každá odpověď youtube.com
 * přepíše, co poslala v `Set-Cookie`, a jednou za čas si o rotaci řekneme
 * sami (RotateCookies jako prohlížeč). Po novém nasazení se jede znovu z .env,
 * takže tam patří čerstvé cookies.
 *
 * NIKDY nelogovat ani nevracet hodnoty - ven jde jen počet a stav rotace.
 */
const jar = new Map<string, string>();
for (const pair of (process.env["YOUTUBE_COOKIES"] ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
}

/** Bez SAPISID nejde spočítat SAPISIDHASH - takové cookies k přihlášení nestačí. */
export function HasYouTubeCookies(): boolean {
    return jar.has("SAPISID");
}

export function CookieHeader(): string {
    return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

/** Jen youtube.com - jar je pro tuhle doménu, cizí Set-Cookie (google.com) by ho rozbily. */
function IsYouTubeHost(url: string): boolean {
    return URL.canParse(url) && /(^|\.)youtube\.com$/i.test(new URL(url).hostname);
}

function AbsorbSetCookies(response: Response): void {
    if (!IsYouTubeHost(response.url)) return;
    for (const line of response.headers.getSetCookie()) {
        const [pair = "", ...attrs] = line.split(";");
        const at = pair.indexOf("=");
        if (at <= 0) continue;
        const name = pair.slice(0, at).trim();
        const expires = attrs.map(a => a.trim()).find(a => /^expires=/i.test(a))?.slice(8);
        const deleted = attrs.some(a => /^\s*max-age=0\s*$/i.test(a)) || (expires !== undefined && Date.parse(expires) < Date.now());
        if (deleted) jar.delete(name);
        else jar.set(name, pair.slice(at + 1).trim());
    }
}

/**
 * `fetch` pro Innertube s cookies: youtubei.js má cookie řetězec z doby
 * založení session, tady ho na youtube.com vyměníme za aktuální z jaru.
 */
export async function CookieFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    if (IsYouTubeHost(Href(input))) {
        const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
        if (headers.has("cookie")) headers.set("cookie", CookieHeader());
        init = { ...init, headers };
    }
    const response = await Upstream(input, init);
    AbsorbSetCookies(response);
    return response;
}

/**
 * Prohlížeč rotuje zhruba jednou za hodinu; po 10 min hlásil Google 429
 * (2026-10-06). Po 429 se interval zdvojí (max 6 h), po úspěchu se vrátí.
 */
const ROTATE_EVERY_MS = 60 * 60_000;
const ROTATE_MAX_MS = 6 * 60 * 60_000;
let rotateDelay = ROTATE_EVERY_MS;
const rotation: { at: string | null; status: string } = { at: null, status: "zatím ne" };

/**
 * To, co dělá youtube.com v prohlížeči (iframe accounts.youtube.com/RotateCookiesPage):
 * Google vrátí nové `__Secure-*PSIDTS`/`SIDCC`. Bez toho by vázané cookies
 * po čase vypršely a účet by se odhlásil.
 */
async function RotateCookies(): Promise<void> {
    if (!HasYouTubeCookies()) return;
    try {
        const response = await CookieFetch("https://accounts.youtube.com/RotateCookies", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                origin: "https://www.youtube.com",
                cookie: CookieHeader(),
            },
            body: '[000,"-0000000000000000000"]',
        });
        await response.body?.cancel().catch(() => undefined);
        // Google „neobvyklý provoz" = přesměrování na /sorry/ (captcha) - hlavně IP z VPN jako WARP
        const isCaptcha = new URL(response.url || "https://x/").pathname.startsWith("/sorry/");
        rotation.status = response.ok ? "OK" : isCaptcha ? `captcha (Google /sorry/, HTTP ${response.status})` : `HTTP ${response.status}`;
        rotateDelay = response.ok ? ROTATE_EVERY_MS : response.status === 429 ? Math.min(rotateDelay * 2, ROTATE_MAX_MS) : rotateDelay;
    } catch (err: any) {
        rotation.status = `chyba (${err?.name ?? "?"})`;
    }
    rotation.at = new Date().toISOString();
}

/** Další rotace až po doběhnutí předchozí - interval se mění podle odpovědi (429). */
function ScheduleRotation() {
    setTimeout(() => void RotateCookies().finally(ScheduleRotation), rotateDelay).unref();
}

if (HasYouTubeCookies()) {
    void RotateCookies().finally(ScheduleRotation);
}

/** Pro správu - nikdy hodnoty, jen kolik jich je a jak dopadla rotace. */
export function CookieStatus() {
    return { count: jar.size, usable: HasYouTubeCookies(), rotatedAt: rotation.at, rotation: rotation.status };
}
