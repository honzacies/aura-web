import { expect, test } from "bun:test";

// jar se plní z env při importu a hned jednou rotuje - fetch je stub, ven nic nejde
process.env["YOUTUBE_COOKIES"] = "SAPISID=a; SID=b; __Secure-1PSIDTS=old";
const sent: string[] = [];
const urls: string[] = [];
globalThis.fetch = (async (input: any, init: any) => {
    sent.push(new Headers(init?.headers).get("cookie") ?? "");
    const url = typeof input === "string" ? input : input.url;
    urls.push(url);
    const res = new Response("", { headers: [
        ["set-cookie", "__Secure-1PSIDTS=new; Path=/; Secure"],
        ["set-cookie", "SID=x; Expires=Thu, 01 Jan 1990 00:00:00 GMT"],
    ] });
    Object.defineProperty(res, "url", { value: url });
    return res;
}) as typeof fetch;

const { CookieFetch, CookieHeader, HasYouTubeCookies } = await import("./YouTubeCookies.js");

test("rotace při startu přebere Set-Cookie z youtube.com", async () => {
    await Bun.sleep(0);
    expect(HasYouTubeCookies()).toBe(true);
    expect(urls[0]).toBe("https://accounts.youtube.com/RotateCookies");
    expect(sent[0]).toBe("SAPISID=a; SID=b; __Secure-1PSIDTS=old");
    expect(CookieHeader()).toBe("SAPISID=a; __Secure-1PSIDTS=new"); // SID smazaný, PSIDTS otočený
});

test("zastaralý cookie řetězec z youtubei.js se nahradí aktuálním jarem", async () => {
    await CookieFetch("https://www.youtube.com/youtubei/v1/player", { headers: { cookie: "stale=1" } });
    expect(sent.at(-1)).toBe("SAPISID=a; __Secure-1PSIDTS=new");
});

test("cizí doména jar nevidí ani nemění", async () => {
    const before = CookieHeader();
    await CookieFetch("https://example.com/", { headers: { cookie: "foreign=1" } });
    expect(sent.at(-1)).toBe("foreign=1");
    expect(CookieHeader()).toBe(before);
});
