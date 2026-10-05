import { readFile } from "node:fs/promises";
import { HeroHeroCli, SeshManager, SoundCloudCli } from "../index.js";
import { createHandler, createPreview, defineTool, ui } from "./sdk/tool-suite.js";
import { HeroHeroHealth, SoundCloudHealth, YouTubeHealth } from "./ServiceHealth.js";
import { PeekYouTubeSession } from "./sites/YouTube/YouTubeSession.js";
import { ProbeResult, SignInYouTube, SignOutYouTube, StartClientProbe } from "./sites/YouTube/YouTubeClient.js";
import { AuthStatus } from "./sites/YouTube/YouTubeAuth.js";
import { CookieStatus } from "./sites/YouTube/YouTubeCookies.js";

/**
 * Správa aury v Tool Suite - celá stránka je v `panel.html` (HTML/CSS/JS),
 * tady jsou jen data, deklarované .env klíče a akce, které smí volat.
 *
 * `env` hodnoty čte a zapisuje agent Tool Suite přímo v `.env` projektu,
 * tenhle proces je nevidí ani nemění. Stav v `data` naopak ukazuje BĚŽÍCÍ
 * proces - když nesedí s .env, služba ještě nebyla reloadnutá.
 */
const Present = (key: string) => Boolean(process.env[key]);

/** Stav přihlášení YouTube účtu - nikdy tokeny, jen stav a jednorázový kód. */
function AccountText(): string {
    const auth = AuthStatus();
    if (auth.status === "pending") {
        return auth.url
            ? `čeká na přihlášení: otevři ${auth.url} a zadej kód ${auth.code}`
            : "připravuji kód…";
    }
    if (auth.status === "signed_in") return "přihlášeno";
    if (auth.status === "error") return `chyba: ${auth.error}`;
    return "nepřihlášeno";
}

/** Cookie jar pro WEB - počet a rotace, nikdy hodnoty. */
function CookiesText(): string {
    const { count, usable, rotatedAt, rotation } = CookieStatus();
    if (!count) return "nenahrané - všichni jedou přes TV";
    if (!usable) return `${count} cookies, ale chybí SAPISID - nepoužívají se`;
    const at = rotatedAt ? ` ${new Date(rotatedAt).toLocaleTimeString("cs-CZ")}` : "";
    return `${count} cookies, rotace${at}: ${rotation}`;
}

/** Výsledek testu YouTube klientů jako text pro <pre> ve správě. */
function ProbeText(): string {
    const { running, at, lines } = ProbeResult();
    if (!running && !at) return "zatím nespuštěno";
    const head = running ? "běží…" : `hotovo ${new Date(at!).toLocaleTimeString("cs-CZ")}`;
    return [head, ...lines].join("\n");
}

// čte se při každém načtení panelu - úprava panel.html nepotřebuje restart
const PANEL_HTML = new URL("./panel.html", import.meta.url);

export const AuraTool = defineTool({
    title: "aura",
    sections: [
        {
            title: "Správa",
            items: [
                ui.html({
                    html: () => readFile(PANEL_HTML, "utf8"),
                    data: () => {
                        const poToken = PeekYouTubeSession()?.poToken;
                        return {
                            services: {
                                soundcloud: {
                                    status: SoundCloudHealth(),
                                    client: SoundCloudCli.Instance.kind ?? null,
                                    clientId: SoundCloudCli.Instance.id ?? null,
                                },
                                // HeroHero nemá client_id - klienta pozná podle X-Device-Id
                                herohero: { status: HeroHeroHealth(), clientId: HeroHeroCli.deviceId },
                                youtube: {
                                    status: YouTubeHealth(),
                                    poToken: poToken ? `${poToken.slice(0, 20)}…` : "nemám",
                                    // co běžící proces opravdu používá (compose z .env při startu)
                                    route: process.env["YOUTUBE_PROXY"] ? `přes proxy (${process.env["YOUTUBE_PROXY"]})` : "napřímo z IP serveru",
                                    probe: ProbeText(),
                                    client: process.env["YOUTUBE_CLIENT"]?.trim().toUpperCase() || "TV",
                                    account: AccountText(),
                                    cookies: CookiesText(),
                                },
                            },
                            checks: {
                                inviteGate: Present("AURA_ACCESS_KEY") ? "nastaveno" : "chybí",
                                liveSigs: SeshManager.count(),
                            },
                            turnstile: {
                                status: Present("TURNSTILE_SECRET_KEY") && Present("TURNSTILE_SITE_KEY") ? "aktivní" : "nenakonfigurováno",
                            },
                        };
                    },
                    env: [
                        { key: "AURA_ACCESS_KEY", secret: true },
                        { key: "HEROHERO_COOKIE", secret: true },
                        { key: "YOUTUBE_COOKIES", secret: true },
                        { key: "YOUTUBE_PROXY" },
                        { key: "YOUTUBE_CLIENT" },
                        { key: "YT_SESSION_RELOAD_SECONDS" },
                        { key: "TURNSTILE_SITE_KEY" },
                        { key: "TURNSTILE_SECRET_KEY", secret: true },
                    ],
                    events: 10,
                }),
            ],
        },
    ],
    actions: {
        youtubeSignIn: async () => {
            await SignInYouTube();
            return "Kód k přihlášení se za pár sekund objeví u YouTube.";
        },
        youtubeSignOut: async () => {
            await SignOutYouTube();
            return "Odhlášeno, uložené údaje smazané.";
        },
        probeYouTubeClients: () =>
            StartClientProbe()
                ? "Test běží (~30 s), výsledek se objeví u YouTube."
                : "Test už běží, počkej na výsledek.",
        refreshClientId: async () => {
            const id = await SoundCloudCli.getClientId();
            return id ? `Nové client_id: ${id.slice(0, 8)}…` : "Nepodařilo se získat.";
        },
    },
});

export const { POST: ToolSuitePost } = createHandler(AuraTool);
export const ToolSuitePreview = createPreview(AuraTool);
