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
