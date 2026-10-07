import { describe, expect, it } from "bun:test";
import { SessionManager } from "./SessionManager.js";

/**
 * Sig musí přežít dlouhé koukání: platnost se počítá od posledního použití,
 * ne od založení. Čas se posouvá přes `Bun.sleep` jen o kousek - vypršení se
 * tu testuje přes vnitřní konstanty, takže test běží v milisekundách.
 */
describe("SessionManager", () => {
    it("sig vydrží, dokud se používá", async () => {
        const manager = new SessionManager();
        const key = manager.create({ content: "YouTubeVideo" });

        // zkrátit nečinnost na pár ms, ať se nečeká pět minut
        const quick = manager as unknown as { expireIn: (key: string, ms: number) => unknown };
        const original = quick.expireIn.bind(manager);
        quick.expireIn = (k: string, _ms: number) => original(k, 40);

        for (let i = 0; i < 5; i++) {
            await Bun.sleep(25);
            expect(manager.getSession(key)).toBeDefined();
        }

        // bez sáhnutí zmizí
        await Bun.sleep(80);
        expect(manager.getSession(key)).toBeUndefined();
        expect(manager.count()).toBe(0);
    });

    it("vyměnit jde jen těsně před koncem, ze stejné IP a jednou", () => {
        const manager = new SessionManager();
        const key = manager.create({ content: "YouTubeVideo" });
        manager.claim(key, "1.2.3.4");

        // čerstvý sig se nevyměňuje - do konce je daleko
        expect(manager.renew(key, "1.2.3.4")).toBeNull();

        // posunout založení těsně před strop (hodina mínus pět minut)
        const inside = manager as unknown as { sessions: Map<string, { bornAt: number }> };
        const session = inside.sessions.get(key)!;
        session.bornAt = Date.now() - (60 - 5) * 60 * 1000;

        // cizí IP nedostane nic
        expect(manager.renew(key, "9.9.9.9")).toBeNull();

        const next = manager.renew(key, "1.2.3.4");
        expect(next).toBeString();
        expect(next).not.toBe(key);
        // starý sig tím umírá, takže z jednoho nejdou vyrobit dva
        expect(manager.getSession(key)).toBeUndefined();
        expect(manager.getSession(next!)).toEqual({ content: "YouTubeVideo" });
        expect(manager.count()).toBe(1);
    });

    it("řetěz výměn má strop", () => {
        const manager = new SessionManager();
        let key = manager.create({ content: "YouTubeVideo" });
        manager.claim(key, "1.2.3.4");
        const inside = manager as unknown as { sessions: Map<string, { bornAt: number }> };

        let renewals = 0;
        for (let i = 0; i < 20; i++) {
            inside.sessions.get(key)!.bornAt = Date.now() - 59 * 60 * 1000;
            const next = manager.renew(key, "1.2.3.4");
            if (!next) break;
            key = next;
            renewals++;
        }
        expect(renewals).toBe(11);
    });

    it("smazaný sig se nevrací a nepočítá", () => {
        const manager = new SessionManager();
        const key = manager.create({ content: "SoundCloudTrack" });

        expect(manager.count()).toBe(1);
        expect(manager.removeSession(key)).toBe(true);
        expect(manager.getSession(key)).toBeUndefined();
        expect(manager.removeSession(key)).toBe(false);
        expect(manager.count()).toBe(0);
    });
});
