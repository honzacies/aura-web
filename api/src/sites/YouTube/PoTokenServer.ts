import { createServer } from "node:http";
import { GenerateLocalSession } from "./PoToken.js";

/**
 * Izolovaný generátor PO tokenu - kontejner `potoken` v compose aury.
 * Nemá .env aury (žádné secrety), ven jde jen přes WARP (YOUTUBE_PROXY)
 * a do sítě ho vidí jen API. Protokol jako bgutil pot provider, takže ho
 * YouTubeSession.ts čte beze změn: POST /get_pot -> { potoken, visitor_data }.
 */

const PORT = Number(process.env["PORT"] ?? 4416);

// Jeden běh naráz - BotGuard sdílí globální jsdom a souběžné volání by se prolínalo.
let inFlight: Promise<{ poToken: string; visitorData: string }> | null = null;

createServer(async (request, response) => {
    const send = (status: number, body: unknown) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
    };

    if (request.method === "GET" && request.url === "/ping") return send(200, { ok: true });
    if (request.method !== "POST" || request.url !== "/get_pot") return send(404, { error: "not_found" });
    // tělo (content_binding apod.) nepoužíváme - token je vázaný na visitor data
    request.resume();

    inFlight ??= GenerateLocalSession().finally(() => { inFlight = null; });
    try {
        const { poToken, visitorData } = await inFlight;
        send(200, { potoken: poToken, visitor_data: visitorData });
    } catch (err) {
        // Detail jen do logu kontejneru, ven stačí, že se to nepovedlo.
        console.error("PoToken: generování selhalo:", (err as Error)?.message ?? err);
        send(502, { error: "po_token_failed" });
    }
}).listen(PORT, "0.0.0.0", () => console.log(`PoToken server na :${PORT}`));
