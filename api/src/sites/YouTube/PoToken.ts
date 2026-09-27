import { JSDOM } from "jsdom";
import { Innertube } from "youtubei.js";
import { BotGuardClient, getChallenge } from "bgutils-js/botguard";
import { buildURL, getHeaders } from "bgutils-js/utils";
import { WebPoMinter } from "bgutils-js/webpo";
import type { WebPoSignalOutput } from "bgutils-js/shared-types";
import { Upstream } from "../../utils/Upstream.js";
import type { YouTubeSession } from "./YouTubeSession.js";

/**
 * PO token přes bgutils-js. Běží JEN v samostatném kontejneru `potoken`
 * (PoTokenServer.ts), ne v API: spouští JS od Googlu a dává jsdom `window`
 * na globalThis - v API by viděl secrety z .env a mátl knihovny, že běží
 * v prohlížeči (Safe Test 2026-09-27). API si token bere přes YT_SESSION_SERVER.
 *
 * Postup podle bgutils-js 4 (README "Research"):
 *  1. výzva BotGuardu (Create) - interpreter JS + bytecode program,
 *  2. interpreter se spustí a VM odehraje program -> BotGuard odpověď,
 *  3. z ní integrity token (GenerateIT),
 *  4. minter z integrity tokenu a `webPoSignalOutput` z kroku 2,
 *  5. token se "vyrazí" na visitor data - session-bound, takže platí pro
 *     všechna videa té session (stejné jako token z bgutil pot provideru).
 *
 * BotGuard kontroluje prostředí, holé `globalThis` v Bunu mu nestačí - proto
 * jsdom. Nezajišťuje to, že BotGuard prostředí přijme; když ne, mint selže
 * a aura jede dál bez tokenu (~16MB strop u adaptivních formátů).
 */

/** Request key webového přehrávače YouTube (stejný používá bgutils-js i yt-dlp). */
const REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";

let domReady = false;

/** Globální window/document z jsdom - BotGuard VM je hledá na globalThis. */
function EnsureDom() {
    if (domReady) return;
    const dom = new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>", {
        url: "https://www.youtube.com/",
        referrer: "https://www.youtube.com/",
    });
    Object.assign(globalThis, {
        window: dom.window,
        document: dom.window.document,
        location: dom.window.location,
        origin: dom.window.origin,
    });
    // navigator je v Bunu jen pro čtení - přepsat přes defineProperty
    if (!Reflect.has(globalThis, "navigator") || !(globalThis as any).navigator?.userAgent?.includes("Mozilla")) {
        Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
    }
    domReady = true;
}

export async function GenerateLocalSession(): Promise<YouTubeSession> {
    // Visitor data z čerstvé anonymní session - na ně je token vázaný.
    const yt = await Innertube.create({ retrieve_player: false, fetch: (input, init) => Upstream(input, init) });
    const visitorData = yt.session.context.client.visitorData;
    if (!visitorData) throw new Error("Innertube nevrátil visitor data");

    EnsureDom();

    // přes Upstream = přes WARP jako zbytek provozu na Google (a s timeoutem)
    const challenge = await getChallenge({ requestKey: REQUEST_KEY, fetchFunction: Upstream as typeof fetch });
    const interpreter = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;
    if (!interpreter || !challenge.program || !challenge.globalName) {
        throw new Error("BotGuard výzva nemá interpreter nebo program");
    }
    // Interpreter je skript od Googlu, který zaregistruje VM pod `globalName`.
    new Function(interpreter)();

    const botguard = await BotGuardClient.create({
        program: challenge.program,
        globalName: challenge.globalName,
        globalObject: globalThis,
    });

    const webPoSignalOutput: WebPoSignalOutput = [];
    const botguardResponse = await botguard.snapshot({ webPoSignalOutput });

    const itResponse = await Upstream(buildURL("GenerateIT", true), {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify([REQUEST_KEY, botguardResponse]),
    });
    if (!itResponse.ok) throw new Error(`GenerateIT vrátil ${itResponse.status}`);
    // [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] - minter chce jen token
    const [integrityToken] = await itResponse.json() as [string?];
    if (!integrityToken) throw new Error("GenerateIT nevrátil integrity token");

    const minter = await WebPoMinter.create({ integrityToken }, webPoSignalOutput);
    const poToken = await minter.mintAsWebsafeString(visitorData);

    return { poToken, visitorData };
}
