import { createServer, type IncomingMessage } from "node:http";
import { GenerateLocalSession } from "./PoToken.js";

/**
 * Izolovaný kontejner `potoken` v compose aury - tady (a jen tady) běží JS
 * od Googlu. Nemá .env aury (žádné secrety), ven jde jen přes WARP
 * (YOUTUBE_PROXY) a do sítě ho vidí jen služby aury.
 *
 *   POST /get_pot -> { potoken, visitor_data }   (protokol bgutil pot provideru)
 *   POST /eval { output } -> výsledek skriptu     (dešifrování URL z player JS,
 *        které si API vyžádá přes youtubei.js Platform.shim.eval)
 */

const PORT = Number(process.env["PORT"] ?? 4416);
/** Extrahovaný skript z player JS má desítky kB; strop proti nesmyslům. */
const MAX_EVAL_BYTES = 2 * 1024 * 1024;

// Jeden běh naráz - BotGuard sdílí globální jsdom a souběžné volání by se prolínalo.
let inFlight: Promise<{ poToken: string; visitorData: string }> | null = null;
/** Na co token vázat, pokud si volající neřekl jinak. */
const MAX_BINDING_LENGTH = 256;

function ReadBody(request: IncomingMessage, limit: number): Promise<string> {
    return new Promise((resolve, reject) => {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", chunk => {
            body += chunk;
            if (body.length > limit) { request.destroy(); reject(new Error("too_large")); }
        });
        request.on("end", () => resolve(body));
        request.on("error", reject);
    });
}

createServer(async (request, response) => {
    const send = (status: number, body: unknown) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
    };

    if (request.method === "GET" && request.url === "/ping") return send(200, { ok: true });

    if (request.method === "POST" && request.url === "/eval") {
        try {
            const { output } = JSON.parse(await ReadBody(request, MAX_EVAL_BYTES)) as { output?: unknown };
            if (typeof output !== "string") return send(400, { error: "bad_request" });
            // Skript z player JS YouTube (vyextrahovaný youtubei.js) končí `return process(...)`
            // a vrací { sig, n } - stejné jako `new Function(data.output)()` v dokumentaci ytjs.
            const result = await new Function(output)();
            return send(200, result ?? null);
        } catch (err) {
            console.error("PoToken: eval selhal:", (err as Error)?.message ?? err);
            return send(422, { error: "eval_failed" });
        }
    }

    if (request.method !== "POST" || request.url !== "/get_pot") return send(404, { error: "not_found" });

    const started = Date.now();

    /**
     * `content_binding` (protokol bgutil pot provideru) = na co token vázat.
     * Pro SABR to musí být ID videa, jinak YouTube token neuzná; bez něj se
     * váže na visitor data a slouží jako session token pro Innertube.
     */
    let binding: string | undefined;
    try {
        const body = await ReadBody(request, 4096);
        const parsed = body ? JSON.parse(body) as { content_binding?: unknown } : {};
        if (typeof parsed.content_binding === "string" && parsed.content_binding.length <= MAX_BINDING_LENGTH) {
            binding = parsed.content_binding;
        }
    } catch {
        return send(400, { error: "bad_request" });
    }

    // ID videa do logu ne - co kdo stahuje, se nesbírá
    console.log(`[potoken] /get_pot${binding ? " s vazbou (video/účet)" : ""}${inFlight ? " (čeká se na běžící generování)" : ""}`);

    // Souběh musí počkat - BotGuard má jeden sdílený jsdom.
    const previous = inFlight;
    const run = (async () => {
        await previous?.catch(() => undefined);
        return GenerateLocalSession(binding);
    })();
    inFlight = run;

    try {
        const { poToken, visitorData } = await run;
        console.log(`[potoken] /get_pot hotovo za ${Date.now() - started} ms, token ${poToken.length} znaků`);
        send(200, { potoken: poToken, visitor_data: visitorData });
    } catch (err) {
        // Detail jen do logu kontejneru, ven stačí, že se to nepovedlo.
        console.error(`[potoken] /get_pot selhalo po ${Date.now() - started} ms:`, (err as Error)?.stack ?? err);
        send(502, { error: "po_token_failed" });
    } finally {
        if (inFlight === run) inFlight = null;
    }
}).listen(PORT, "0.0.0.0", () => console.log(`PoToken server na :${PORT}`));
