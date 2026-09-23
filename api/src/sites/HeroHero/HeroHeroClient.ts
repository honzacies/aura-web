import { Upstream } from "../../utils/Upstream.js";
import { UserAgent } from "../../../exports.js";
import { GetPostDetailPageQuery } from "./HeroHeroQueries.js";

const GRAPHQL_ENDPOINT = "https://svc-prod.herohero.co/graphql/";

/** Token uvnitř podepsané cesty: `...==,1758000000` */
const TOKEN_REGEX = /[a-zA-Z0-9_\-/+=]+==,\d+/;
/** `/encode/<mediaId>/...` */
const MEDIA_ID_REGEX = /\/encode\/([^/]+)/;

export type HeroHeroError =
    | "herohero_graphql_unreachable"
    | "herohero_graphql_error"
    | "herohero_post_not_found"
    | "herohero_asset_url_untransformable";

/** Chybové stavy chodí jako string, úspěch vždycky jako objekt. */
export function IsHeroHeroError(value: unknown): value is HeroHeroError {
    return typeof value === "string" && value.startsWith("herohero_");
}

/** Formát, který posílá jejich web klient: 21 znaků z base64-url abecedy. */
function GenerateDeviceId(): string {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const bytes = crypto.getRandomValues(new Uint8Array(21));
    let id = "";
    for (const byte of bytes) id += alphabet[byte % alphabet.length];
    return id;
}

export class HeroHero {
    /**
     * PROJECT.md extension má X-Device-Id natvrdo stejné pro všechny uživatele,
     * což je triviálně blokovatelné - generujeme ho tedy per instanci serveru.
     */
    public deviceId: string;

    constructor() {
        this.deviceId = GenerateDeviceId();
    }

    /**
     * Bez těchhle hlaviček jejich API odpovídat nebude.
     *
     * Náš invite kód sem NEPATŘÍ - je to secret aury, ne přihlašovací údaj
     * k HeroHero. Pokud by jejich API vyžadovalo přihlášenou session, patří
     * do `HEROHERO_COOKIE` na serveru; od klienta ji nikdy nepřebíráme.
     */
    private buildHeaders(): Record<string, string> {
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
            "User-Agent": UserAgent,
            "X-Device-Id": this.deviceId,
            "x-graphql-client-name": "graphql-request",
            "x-graphql-client-version": "6.1.0",
        };

        const cookie = process.env["HEROHERO_COOKIE"];
        if (cookie) headers["Cookie"] = cookie;

        return headers;
    }

    /** `https://herohero.co/<user>/post/<postId>` -> `<postId>` */
    static ExtractPostId(url: string): string | null {
        try {
            const segments = new URL(url).pathname.split("/").filter(Boolean);
            const postIndex = segments.indexOf("post");
            if (postIndex === -1) return null;
            return segments[postIndex + 1] ?? null;
        } catch {
            return null;
        }
    }

    async getPost(postId: string): Promise<any | HeroHeroError> {
        const res = await Upstream(GRAPHQL_ENDPOINT, {
            method: "POST",
            headers: this.buildHeaders(),
            body: JSON.stringify({
                operationName: "GetPostDetailPageQuery",
                query: GetPostDetailPageQuery,
                variables: { id: postId },
            }),
        }).catch(() => null);

        if (!res || !res.ok) return "herohero_graphql_unreachable";

        const json = await res.json().catch(() => null) as any;
        if (!json) return "herohero_graphql_unreachable";

        // Chybová odpověď má `data: null` - bez guardu by se sáhlo na undefined.
        if (Array.isArray(json.errors) && json.errors.length > 0) {
            // neexistující post = chyba s vnořeným 404, ne `post: null`
            if (json.errors.some((e: any) => e?.extensions?.response?.status === 404)) {
                return "herohero_post_not_found";
            }
            console.error("HeroHero GraphQL errors:", JSON.stringify(json.errors));
            return "herohero_graphql_error";
        }
        if (!json.data || !json.data.post) return "herohero_post_not_found";

        return json.data.post;
    }

    /**
     * Jádro celého obcházení paywallu.
     *
     * Preview asset (gif/mp4 náhled) je dostupný i nepředplatiteli a redirectne
     * na podepsanou CDN cestu. Z té cesty vytáhneme podpisový token a mediaID
     * a složíme z nich URL na PLNÝ HLS master playlist - token totiž platí pro
     * celý media asset, ne jen pro preview.
     *
     * Pozn.: pokud HeroHero někdy oddělí tokeny per-asset, spadne tím celá
     * podpora platformy (viz PROJECT.md, sekce "Existenční riziko").
     */
    async transformAssetUrlToHls(assetUrl: string): Promise<string | HeroHeroError> {
        // Zajímá nás výhradně finální URL po redirectech, ne obsah náhledu -
        // a ten umí mít klidně 4 MB. Range na první bajt nechá CDN redirect
        // odbavit, ale tělo neposílá; když ho server neumí, spadne se na GET.
        let res = await Upstream(assetUrl, {
            method: "GET",
            redirect: "follow",
            headers: { "User-Agent": UserAgent, Range: "bytes=0-0" },
        }).catch(() => null);

        if (!res || (!res.ok && res.status !== 206)) {
            res = await Upstream(assetUrl, { method: "GET", redirect: "follow", headers: { "User-Agent": UserAgent } })
                .catch(() => null);
        }
        if (!res) return "herohero_asset_url_untransformable";

        await res.body?.cancel().catch(() => { });

        let finalUrl: URL;
        try {
            finalUrl = new URL(res.url);
        } catch {
            return "herohero_asset_url_untransformable";
        }

        // Když už nám CDN vrátila rovnou playlist, není co skládat.
        if (finalUrl.pathname.endsWith(".m3u8")) return finalUrl.toString();

        const token = finalUrl.pathname.match(TOKEN_REGEX)?.[0];
        const mediaId = finalUrl.pathname.match(MEDIA_ID_REGEX)?.[1];
        if (!token || !mediaId) return "herohero_asset_url_untransformable";

        return `${finalUrl.origin}${token}/encode/${mediaId}/hls/master_file.m3u8`;
    }
}
