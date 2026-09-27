import { Upstream } from "../../utils/Upstream.js";

const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

interface Instance {
    version?: string | undefined,
    id?: string | undefined,
    /** odkud je `id` - ukazuje se v panelu Tool Suite */
    kind?: "web" | "mobile_safari" | undefined
}

/**
 * on.soundcloud.com/<id> -> https://soundcloud.com/<artist>/<track>
 *
 * Redirect se NEnásleduje (`manual`) - zajímá nás jen Location, ne obsah
 * cílové stránky. Volající musí výsledek znovu prohnat ValidateURL: cíl
 * přesměrování neřídíme my, takže nesmí vést mimo soundcloud.com.
 */
export async function ResolveSoundCloudShortlink(url: string): Promise<string | null> {
    const res = await Upstream(url, { method: "GET", redirect: "manual" }).catch(() => null);
    const location = res?.headers.get("Location");
    await res?.body?.cancel().catch(() => { });
    if (!location) return null;

    try {
        return new URL(location, url).toString();
    } catch {
        return null;
    }
}

export class SoundCloud {
    public Instance: Instance

    constructor() {
        this.Instance = {}
    }

    /**
     * entry point - při chybě vrací kód (bez `err.`), podle kterého web
     * pozná, jestli je problém v odkazu, nebo na straně SoundCloudu.
     */
    async requestStartDownloadTransaction(url: string) {
        if (!this.Instance.id) await this.getClientId();
        if (!this.Instance.id) { return "soundcloud_broken_instance" }

        let res = await this.resolve(url);
        // client_id mohl vypršet - jednou zkusit čerstvý z desktopu, pak
        // z mobilního webu (2026-09-23 desktopové id dávalo 401, mobilní šlo)
        for (const next of [() => this.getClientId(), () => this.getMobileClientId()]) {
            if (res?.status !== 401 && res?.status !== 403) break;
            this.Instance = {};
            await next();
            if (!this.Instance.id) continue;
            res = await this.resolve(url);
        }
        if (!this.Instance.id) { return "soundcloud_broken_instance" }

        if (!res) return "soundcloud_unavailable";
        if (res.status === 401 || res.status === 403) return "soundcloud_unauthorized";
        if (res.status === 404) return "soundcloud_invalid_content_url";
        if (!res.ok) return "soundcloud_unavailable";
        return res.json().catch(() => "soundcloud_unavailable");
    }

    async getClientId(): Promise<string | undefined> {
        const html = await Upstream('https://soundcloud.com/').then(r => r.text()).catch(() => null);
        if (!html) return;

        const version = html.match(/window\.__sc_version="([0-9]{10})"/)?.[1];

        // cache hit — máme id pro stejnou verzi
        if (version && this.Instance.version === version && this.Instance.id) {
            return this.Instance.id;
        }

        // 1) inline hydratable apiClient
        let clientId = html.match(/"hydratable"\s*:\s*"apiClient"\s*,\s*"data"\s*:\s*\{\s*"id"\s*:\s*"([^"]+)"/)?.[1];

        // 2) fallback: prohledej a-v2 skripty na client_id
        if (!clientId) {
            const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)];
            for (const [, url] of scripts) {
                if (!url?.startsWith('https://a-v2.sndcdn.com/')) continue;
                const js = await Upstream(url).then(r => r.text()).catch(() => null);
                const id = js?.match(/client_id:"([A-Za-z0-9]{32})"/)?.[1];
                if (id) { clientId = id; break; }
            }
        }

        this.Instance = { version, id: clientId, kind: "web" };
        return clientId;
    }

    /**
     * Veřejné id mobilního webu (m.soundcloud.com, Next.js) - je v
     * `__NEXT_DATA__` jako `clientId`. Stránka ho dá jen mobilnímu prohlížeči.
     */
    async getMobileClientId(): Promise<string | undefined> {
        const html = await Upstream('https://m.soundcloud.com/', { headers: { 'user-agent': MOBILE_UA } })
            .then(r => r.text()).catch(() => null);
        const clientId = html?.match(/"clientId"\s*:\s*"([A-Za-z0-9]{32})"/)?.[1];
        this.Instance = { id: clientId, kind: "mobile_safari" };
        return clientId;
    }

    /**
     * Plné detaily skladeb podle id. Playlist z /resolve má kompletní jen prvních
     * ~5 skladeb, zbytek jsou pahýly `{ id, kind }` — doplní se tady, po 50 (limit API).
     * Chybějící/nedostupné skladby se prostě nevrátí.
     */
    async fetchTracks(ids: number[]): Promise<Record<string, unknown>[]> {
        if (!this.Instance.id || !ids.length) return [];
        const out: Record<string, unknown>[] = [];
        for (let i = 0; i < ids.length; i += 50) {
            const u = new URL("https://api-v2.soundcloud.com/tracks");
            u.searchParams.set("ids", ids.slice(i, i + 50).join(","));
            u.searchParams.set("client_id", this.Instance.id);
            const res = await Upstream(u).catch(() => null);
            const batch = res?.ok ? await res.json().catch(() => []) : [];
            if (Array.isArray(batch)) out.push(...batch);
        }
        return out;
    }

    /** resolves the track/playlist; null = SoundCloud neodpověděl (síť, timeout) */
    private async resolve(url: string): Promise<Response | null> {
        if (!this.Instance.id) return null;
        const u = new URL("https://api-v2.soundcloud.com/resolve");
        u.searchParams.set("url", url);
        u.searchParams.set("client_id", this.Instance.id);
        return Upstream(u).catch(() => null);
    }
}
