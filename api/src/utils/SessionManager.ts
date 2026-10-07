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

/** Strop, přes který sig nežije, ani když se používá pořád. */
const MAX_LIFETIME_MS = 60 * 60 * 1000;

/**
 * Kdy se dá sig vyměnit za nový. Jen těsně před koncem - jinak by si kdokoliv
 * mohl ze zásoby sigů dělat nekonečnou frontu čerstvých.
 */
const RENEW_WINDOW_MS = 10 * 60 * 1000;

/** Kolikrát po sobě se dá vyměnit. Dvanáct hodin koukání v kuse stačí. */
const MAX_RENEWALS = 11;

interface Session {
    data: any;
    bornAt: number;
    /** IP, která si sig vyzvedla - jen ona ho smí vyměnit. */
    owner: string | null;
    renewals: number;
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
        this.sessions.set(key, {
            data,
            bornAt: Date.now(),
            owner: null,
            renewals: 0,
            timer: this.expireIn(key, IDLE_MS),
        });
    }

    /**
     * Zapíše k sigu IP, která si ho vyzvedla (volá `/download`). Zapíše se jen
     * poprvé - jinak by si cizí požadavek mohl sig „přepsat na sebe".
     */
    claim(key: string, owner: string): void {
        const session = this.sessions.get(key);
        if (session && session.owner === null) session.owner = owner;
    }

    private expireIn(key: string, ms: number): ReturnType<typeof setTimeout> {
        const timer = setTimeout(() => this.removeSession(key), ms);
        // Čekající sig nemá držet proces naživu (v Bunu i Node).
        (timer as { unref?: () => void }).unref?.();
        return timer;
    }

    private peek(key: string): Session | undefined {
        const session = this.sessions.get(key);
        if (!session) return undefined;
        if (Date.now() - session.bornAt >= MAX_LIFETIME_MS) { this.removeSession(key); return undefined; }
        return session;
    }

    getSession(key: string): any | undefined {
        const session = this.peek(key);
        if (!session) return undefined;

        // Posunout vypršení - ale nikdy přes strop od založení.
        const left = MAX_LIFETIME_MS - (Date.now() - session.bornAt);
        clearTimeout(session.timer);
        session.timer = this.expireIn(key, Math.min(IDLE_MS, left));
        return session.data;
    }

    /** Za jak dlouho sig zanikne natvrdo (ms). `null` = neexistuje. */
    expiresIn(key: string): number | null {
        const session = this.peek(key);
        return session ? MAX_LIFETIME_MS - (Date.now() - session.bornAt) : null;
    }

    /**
     * Výměna sigu za nový, aby šlo dokoukat dlouhé video. Nový sig dostane jen
     * ten, kdo předloží **živý** sig (32 náhodných bajtů, uhodnout se nedá),
     * ze **stejné IP**, a jen **těsně před vypršením**. Starý sig tím hned
     * umírá, takže z jednoho nejdou vyrobit dva.
     */
    renew(key: string, owner: string): string | null {
        const session = this.peek(key);
        if (!session) return null;
        if (session.owner !== null && session.owner !== owner) return null;
        if (session.renewals >= MAX_RENEWALS) return null;

        const left = MAX_LIFETIME_MS - (Date.now() - session.bornAt);
        if (left > RENEW_WINDOW_MS) return null;

        const next = GenerateSessionKey();
        this.removeSession(key);
        this.sessions.set(next, {
            data: session.data,
            bornAt: Date.now(),
            owner,
            renewals: session.renewals + 1,
            timer: this.expireIn(next, IDLE_MS),
        });
        return next;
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
