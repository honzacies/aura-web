import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Innertube } from "youtubei.js";

/**
 * Přihlášení YouTube účtu přes OAuth2 „kód na zařízení" (jako na televizi):
 * YouTube bez přihlášení vrací `youtube_bot_check` z IP serveru i z WARPu
 * (2026-09-27, všichni klienti). Honza se přihlásí vedlejším účtem.
 *
 * Údaje (i refresh token) jsou v souboru na svazku jen v kontejneru api,
 * práva 0600. Do logu ani do správy se nedostanou - správa vidí jen stav
 * a jednorázový kód k přihlášení.
 */

type Credentials = Parameters<Innertube["session"]["signIn"]>[0];

const DATA_DIR = process.env["AURA_DATA_DIR"] ?? path.resolve("data");
const FILE = path.join(DATA_DIR, "youtube-oauth.json");

export type AuthState =
    | { status: "none" }
    | { status: "pending"; code: string; url: string; expiresAt: number }
    | { status: "signed_in"; since: string }
    | { status: "error"; error: string };

let state: AuthState = existsSync(FILE) ? { status: "signed_in", since: "uloženo dřív" } : { status: "none" };

export function AuthStatus(): AuthState {
    if (state.status === "pending" && Date.now() > state.expiresAt) state = { status: "error", error: "Kód vypršel, spusť přihlášení znovu." };
    return state;
}

function Save(credentials: Credentials) {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify(credentials));
    chmodSync(FILE, 0o600);
}

function Load(): Credentials | undefined {
    try {
        return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Napojí session na přihlášení: s uloženými údaji se rovnou přihlásí,
 * obnovené tokeny průběžně ukládá. Volá se u každé nové Innertube session.
 */
export async function AttachAuth(yt: Innertube): Promise<void> {
    yt.session.on("update-credentials", ({ credentials }) => Save(credentials));
    const saved = Load();
    if (!saved) return;
    try {
        await yt.session.signIn(saved);
    } catch (err: any) {
        // Neplatné/odvolané údaje - dál bez přihlášení, ať YouTube úplně nepadne
        console.error("YouTube: uložené přihlášení nejde použít:", err?.message ?? err);
        state = { status: "error", error: "Uložené přihlášení je neplatné, přihlas se znovu." };
    }
}

/**
 * Spustí přihlášení na pozadí (agent Tool Suite čeká na akci jen 5 s).
 * Kód a adresu vystaví do stavu, po potvrzení na zařízení uloží údaje.
 */
export function StartSignIn(yt: Innertube): void {
    state = { status: "pending", code: "…", url: "", expiresAt: Date.now() + 5 * 60_000 };
    yt.session.once("auth-pending", data => {
        state = { status: "pending", code: data.user_code, url: data.verification_url, expiresAt: Date.now() + data.expires_in * 1000 };
    });
    yt.session.once("auth", ({ credentials }) => {
        Save(credentials);
        state = { status: "signed_in", since: new Date().toISOString() };
    });
    yt.session.once("auth-error", err => {
        state = { status: "error", error: String(err?.message ?? err).slice(0, 200) };
    });
    yt.session.signIn().catch(err => {
        state = { status: "error", error: String(err?.message ?? err).slice(0, 200) };
    });
}

export async function SignOut(yt: Innertube | null): Promise<void> {
    await yt?.session.signOut().catch(() => undefined);
    rmSync(FILE, { force: true });
    state = { status: "none" };
}
