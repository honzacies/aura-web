import { expect, test } from "bun:test";
import { ClientIp, TakeGlobalDownload } from "./RateLimit.js";

const req = (headers: Record<string, string>, ip = "172.18.0.5") => ({ headers, ip }) as any;

test("skutečná IP z CF-Connecting-IP, nesmysl ani prázdná hlavička neprojde", () => {
    expect(ClientIp(req({ "cf-connecting-ip": "203.0.113.7" }))).toBe("203.0.113.7");
    expect(ClientIp(req({ "cf-connecting-ip": "2001:db8::1" }))).toBe("2001:db8::1");
    expect(ClientIp(req({ "cf-connecting-ip": "evil, 1.2.3.4" }))).toBe("172.18.0.5");
    expect(ClientIp(req({}))).toBe("172.18.0.5");
});

test("globální strop /download: 300 za minutu, pak ne", () => {
    let passed = 0;
    for (let i = 0; i < 310; i++) if (TakeGlobalDownload()) passed++;
    expect(passed).toBe(300);
});
