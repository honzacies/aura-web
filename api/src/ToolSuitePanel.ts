import { SeshManager, SoundCloudCli } from "../index.js";
import { createHandler, defineTool, ui } from "./sdk/tool-suite.js";
import { HeroHeroHealth, SoundCloudHealth, YouTubeHealth } from "./ServiceHealth.js";
import { HeroHeroIcon, SoundCloudIcon, YouTubeIcon } from "./ServiceIcons.js";
import { PeekYouTubeSession } from "./sites/YouTube/YouTubeSession.js";

/**
 * Panel aury v Tool Suite.
 *
 * `env:` widgety jsou jen deklarace - hodnotu čte a zapisuje agent Tool Suite
 * přímo v `.env` projektu, tenhle proces ji nevidí ani nemění. Statistiky
 * naopak ukazují stav BĚŽÍCÍHO procesu, takže když se po změně `.env`
 * neshodují, znamená to, že služba ještě nebyla reloadnutá.
 */
const Present = (key: string) => (process.env[key] ? "nastaveno" : "chybí");

export const AuraTool = defineTool({
    title: "aura",
    sections: [
        {
            title: "Služby",
            items: [
                ui.tiles(() => {
                    const poToken = PeekYouTubeSession()?.poToken;
                    return [
                        {
                            title: "SoundCloud",
                            icon: SoundCloudIcon,
                            status: SoundCloudHealth(),
                            rows: [
                                { label: "Zvolený client", value: SoundCloudCli.Instance.kind ?? "—" },
                                { label: "ClientId", value: SoundCloudCli.Instance.id ?? "—" },
                            ],
                        },
                        {
                            title: "HeroHero",
                            icon: HeroHeroIcon,
                            status: HeroHeroHealth(),
                            rows: [],
                        },
                        {
                            title: "YouTube",
                            icon: YouTubeIcon,
                            status: YouTubeHealth(),
                            rows: [
                                { label: "PoToken", value: poToken ? `${poToken.slice(0, 20)}…` : "nemám" },
                            ],
                        },
                    ];
                }),
            ],
        },
        {
            title: "Kontroly",
            items: [
                ui.stat("Invite brána", () => Present("AURA_ACCESS_KEY")),
                ui.stat("Živých sigů", () => SeshManager.count()),
                ui.button({
                    label: "Obnovit SoundCloud client_id",
                    run: async () => {
                        const id = await SoundCloudCli.getClientId();
                        return id ? `Nové client_id: ${id.slice(0, 8)}…` : "Nepodařilo se získat.";
                    },
                }),
            ],
        },
        {
            title: "Turnstile",
            items: [
                ui.text("Aura zatím Turnstile nepoužívá - klíče se projeví, až bude nasazený."),
                ui.stat("Stav", () =>
                    process.env["TURNSTILE_SECRET_KEY"] && process.env["TURNSTILE_SITE_KEY"] ? "aktivní" : "nenakonfigurováno"),
                ui.input({ label: "Site key (veřejný)", env: "TURNSTILE_SITE_KEY" }),
                ui.secret({ label: "Secret key", env: "TURNSTILE_SECRET_KEY" }),
            ],
        },
        {
            title: "Nastavení",
            items: [
                ui.secret({ label: "Invite kód do aury", env: "AURA_ACCESS_KEY" }),
                ui.secret({ label: "HeroHero cookie", env: "HEROHERO_COOKIE" }),
                ui.input({ label: "YouTube session server", env: "YT_SESSION_SERVER" }),
                ui.input({ label: "Obnova session (s)", env: "YT_SESSION_RELOAD_SECONDS" }),
            ],
        },
        { title: "Události", items: [ui.events(10)] },
    ],
});

export const { POST: ToolSuitePost } = createHandler(AuraTool);
