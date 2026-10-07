/**
 * 32 náhodných bajtů jako hex.
 *
 * Pozor na `Buffer.from(new Uint32Array(n))` - ten z každého 32bitového čísla
 * ustřihne spodní bajt, takže z 32 slov vznikne 32 bajtů s výrazně nižší
 * entropií, než to na první pohled vypadá. Uint8Array je tady to správné.
 */
function GenerateSessionKey(): string {
    return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
}

/**
 * Jak dlouho sig přežije **bez použití**. Měří se od posledního sáhnutí, ne od
 * vytvoření: u hodinového videa si přehrávač řekne o další stopu nebo o jinou
 * kvalitu klidně po dvaceti minutách a dřív mu do té doby sig odumřel.
 */
const IDLE_MS = 5 * 60 * 1000;

/**
 * Strop, přes který sig nežije, ani když se používá pořád. Podepsané URL od
 * googlevideo stejně déle neplatí a nechat záznam v paměti navždy je past.
 */
const MAX_LIFETIME_MS = 6 * 60 * 60 * 1000;

interface Session {
    data: any;
    bornAt: number;
    timer: ReturnType<typeof setTimeout>;
}

export class SessionManager {
    private sessions = new Map<string, Session>();

    /** Uloží data pod nový náhodný sig a vrátí ho. */
    create(data: any): string {
        const key = GenerateSessionKey();
        this.saveSession(key, data);
        return key;
    }

    saveSession(key: string, data: any): void {
        this.removeSession(key);
        this.sessions.set(key, { data, bornAt: Date.now(), timer: this.expireIn(key, IDLE_MS) });
    }

    private expireIn(key: string, ms: number): ReturnType<typeof setTimeout> {
        const timer = setTimeout(() => this.removeSession(key), ms);
        // Čekající sig nemá držet proces naživu (v Bunu i Node).
        (timer as { unref?: () => void }).unref?.();
        return timer;
    }

    getSession(key: string): any | undefined {
        const session = this.sessions.get(key);
        if (!session) return undefined;

        // Posunout vypršení - ale nikdy přes strop od založení.
        const left = MAX_LIFETIME_MS - (Date.now() - session.bornAt);
        if (left <= 0) { this.removeSession(key); return undefined; }

        clearTimeout(session.timer);
        session.timer = this.expireIn(key, Math.min(IDLE_MS, left));
        return session.data;
    }

    removeSession(key: string): boolean {
        const session = this.sessions.get(key);
        if (!session) return false;
        clearTimeout(session.timer);
        return this.sessions.delete(key);
    }

    /** Kolik sigů je právě živých - ukazuje se v Tool Suite panelu. */
    count(): number {
        return this.sessions.size;
    }
}
