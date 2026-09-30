import { JSDOM } from "jsdom";
import { Innertube } from "youtubei.js";
import { BotGuardClient, getChallenge } from "bgutils-js/botguard";
import { buildURL, getHeaders, parseLooseJSON, USER_AGENT } from "bgutils-js/utils";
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
function EnsureDom(ytConfig?: unknown) {
    if (domReady) return;
    const dom = new JSDOM("<!DOCTYPE html><html lang=\"en\"><head><title></title></head><body></body></html>", {
        url: "https://www.youtube.com",
        referrer: "https://www.youtube.com/",
        resources: { userAgent: USER_AGENT },
    });

    /**
     * BotGuard si otisk počítá i z canvasu. jsdom canvas neumí (`getContext`
     * vrací null a hlásí „not implemented"), takže se podstrčí prázdná náhrada -
     * stejně to dělá příklad v googlevideo. Bez ní VM buď spadne, nebo vyrobí
     * token, kterému YouTube nevěří.
     */
    dom.window.HTMLCanvasElement.prototype.getContext = ((contextId: string) => {
        if (contextId !== "2d") return null;
        const nothing = () => { };
        return {
            fillRect: nothing, clearRect: nothing, putImageData: nothing, setTransform: nothing,
            drawImage: nothing, save: nothing, fillText: nothing, restore: nothing, beginPath: nothing,
            moveTo: nothing, lineTo: nothing, closePath: nothing, stroke: nothing, translate: nothing,
            scale: nothing, rotate: nothing, arc: nothing, fill: nothing, transform: nothing,
            rect: nothing, clip: nothing,
            createImageData: () => [],
            getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
            measureText: () => ({ width: 0 }),
        };
    }) as any;

    // BotGuard si čte `yt.config_` (mimo jiné EVENT_ID) - bez něj poznal, že
    // neběží na stránce YouTube.
    if (ytConfig) (dom.window as any).yt = { config_: ytConfig };

    Object.assign(globalThis, {
        ...(ytConfig ? { yt: (dom.window as any).yt } : {}),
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

/**
 * Výzva BotGuardu tak, jak ji dostane prohlížeč: ze stránky youtube.com
 * (`window.ytAtN(...)`) i s konfigurací (`ytcfg`) a skriptem interpreteru
 * z `interpreterUrl`. Příklad v googlevideo (`examples/downloader`) to dělá
 * takhle; endpoint `Create` z bgutils je jen náhradní cesta.
 */
async function PageChallenge(): Promise<{ interpreter: string; program: string; globalName: string; ytConfig: unknown }> {
    const page = await Upstream("https://www.youtube.com", {
        headers: { accept: "*/*", "accept-language": "en-US,en;q=0.7", "user-agent": USER_AGENT },
    });
    if (!page.ok) throw new Error(`youtube.com vrátil ${page.status}`);
    const html = await page.text();

    const config = html.match(/ytcfg\.set\(({.+?})\);/s)?.[1];
    const attestation = html.match(/window\.ytAtN\(\s*({[\s\S]*?})\s*\)/)?.[1];
    if (!config || !attestation) throw new Error("stránka nemá ytcfg nebo ytAtN");

    const challenge = (parseLooseJSON(attestation) as any)?.R?.bgChallenge;
    const interpreterUrl: string | undefined = challenge?.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
    if (!challenge?.program || !challenge?.globalName || !interpreterUrl) throw new Error("stránka nemá bgChallenge");

    const script = await Upstream(`https:${interpreterUrl}`);
    if (!script.ok) throw new Error(`interpreter vrátil ${script.status}`);

    return {
        interpreter: await script.text(),
        program: challenge.program,
        globalName: challenge.globalName,
        ytConfig: JSON.parse(config),
    };
}

/** Kroky generování se logují - v kontejneru je to jediné, co o tokenu víme. */
function Step(message: string, since?: number) {
    console.log(`[potoken] ${message}${since === undefined ? "" : ` (${Date.now() - since} ms)`}`);
}

/**
 * Razítko (minter) z jednoho běhu BotGuardu. **Nesmí se dělat pro každý token
 * znovu:** ověřeno 2026-09-30, že YouTube uzná jen token z prvního běhu v
 * procesu - druhý a další dostanou ochranu 2 a stahování se po pár MB zastaví.
 * Správně se BotGuard odehraje jednou a stejným minterem se pak razí na cokoliv
 * (stejně to dělá `examples/downloader` v googlevideo).
 */
let minter: { mint: (binding: string) => Promise<string>; visitorData: string; until: number } | null = null;

async function GetMinter(): Promise<NonNullable<typeof minter>> {
    if (minter && Date.now() < minter.until) return minter;
    minter = await CreateMinter();
    return minter;
}

async function CreateMinter(): Promise<NonNullable<typeof minter>> {
    const started = Date.now();

    // Visitor data z čerstvé anonymní session - na ně je token vázaný.
    const yt = await Innertube.create({ retrieve_player: false, fetch: (input, init) => Upstream(input, init) });
    const visitorData = yt.session.context.client.visitorData;
    if (!visitorData) throw new Error("Innertube nevrátil visitor data");
    Step(`visitor data ${visitorData.length} znaků (${visitorData.slice(0, 10)}…)`, started);

    // přes Upstream = přes WARP jako zbytek provozu na Google (a s timeoutem)
    const atChallenge = Date.now();
    const page = await PageChallenge().catch(err => {
        console.warn("[potoken] výzva ze stránky nevyšla, zkusím API:", (err as Error)?.message ?? err);
        return null;
    });
    EnsureDom(page?.ytConfig);

    let interpreter: string | undefined;
    let program: string | undefined;
    let globalName: string | undefined;

    if (page) {
        ({ interpreter, program, globalName } = page);
        Step(`výzva ze stránky: interpreter ${interpreter.length} B, program ${program.length} B, globalName ${globalName}`, atChallenge);
    } else {
        const challenge = await getChallenge({ requestKey: REQUEST_KEY, fetchFunction: Upstream as unknown as typeof fetch });
        interpreter = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;
        program = challenge.program;
        globalName = challenge.globalName;
        Step(`výzva z API: interpreter ${interpreter?.length} B, program ${program?.length} B, globalName ${globalName}`, atChallenge);
    }

    if (!interpreter || !program || !globalName) throw new Error("BotGuard výzva nemá interpreter nebo program");

    // Interpreter je skript od Googlu, který zaregistruje VM pod `globalName`.
    const atVm = Date.now();
    new Function(interpreter)();

    const botguard = await BotGuardClient.create({
        program,
        globalName,
        globalObject: globalThis,
    });

    const webPoSignalOutput: WebPoSignalOutput = [];
    const botguardResponse = await botguard.snapshot({ webPoSignalOutput });
    Step(`VM odehrála program: odpověď ${botguardResponse.length} B, signálů ${webPoSignalOutput.length}`, atVm);
    if (!webPoSignalOutput.length) console.warn("[potoken] BotGuard nevrátil žádný signál - minter nebude mít z čeho razit");

    const atIt = Date.now();
    const itResponse = await Upstream(buildURL("GenerateIT", true), {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify([REQUEST_KEY, botguardResponse]),
    });
    if (!itResponse.ok) throw new Error(`GenerateIT vrátil ${itResponse.status}`);
    // [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] - minter chce jen token
    const [integrityToken, ttlSecs, refreshThreshold, fallbackToken] = await itResponse.json() as [string?, number?, number?, string?];
    if (!integrityToken) throw new Error("GenerateIT nevrátil integrity token");
    Step(`integrity token ${integrityToken.length} B, platnost ${ttlSecs ?? "?"} s, obnovit po ${refreshThreshold ?? "?"} s`, atIt);
    /**
     * Náhradní token posílá YouTube, když prostředí neprošlo kontrolou. Token
     * z něj vyrobit jde, ale googlevideo pak hlásí ochranu 2 a po pár MB
     * přestane posílat data - proto je to varování, ne jen poznámka.
     */
    if (fallbackToken) console.warn(`[potoken] POZOR: YouTube vrátil i náhradní (fallback) token - prostředím BotGuardu jsme neprošli čistě`);

    const atMint = Date.now();
    const created = await WebPoMinter.create({ integrityToken }, webPoSignalOutput);
    Step(`razítko hotové za ${Date.now() - started} ms`, atMint);

    // Platnost bere z `estimatedTtlSecs`, ale nejvýš hodinu - ať se BotGuard
    // občas zopakuje i kdyby YouTube hlásil nesmysl.
    const validFor = Math.min(ttlSecs ?? 3600, 3600) * 1000;
    return {
        mint: (binding: string) => created.mintAsWebsafeString(binding),
        visitorData,
        until: Date.now() + validFor,
    };
}

/**
 * @param contentBinding Na co token vázat. Bez něj visitor data (token pak platí
 *   pro celou session). Pro SABR chce YouTube token vázaný na **ID videa** -
 *   se session tokenem zůstane ochrana na 2 a stopa se nedotáhne.
 */
export async function GenerateLocalSession(contentBinding?: string): Promise<YouTubeSession> {
    const { mint, visitorData } = await GetMinter();
    const poToken = await mint(contentBinding ?? visitorData);
    console.log(`[potoken] token na ${contentBinding ? `„${contentBinding}"` : "visitor data"}: ${poToken.length} znaků`);
    return { poToken, visitorData };
}
