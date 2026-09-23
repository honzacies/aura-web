/**
 * 32 náhodných bajtů jako hex.
 *
 * Pozor na `Buffer.from(new Uint32Array(n))` - ten z každého 32bitového čísla
 * ustřihne spodní bajt, takže z 32 slov vznikne 32 bajtů s výrazně nižší
 * entropií, než to na první pohled vypadá. Uint8Array je tady to správné.
 */
export function GenerateSessionKey(): string {
    return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
}

export class SessionManager {
    private sessions: Map<string, any>;

    constructor() {
        this.sessions = new Map<string, any>();
    }

    saveSession(key: string, data: any): void {
        this.sessions.set(key, data);

        // clear every 5 mins (300s)
        setTimeout(() => {
            this.removeSession(key)
        }, 5 * 60 * 1000)
    }

    getSession(key: string): any | undefined {
        return this.sessions.get(key);
    }

    removeSession(key: string): boolean {
        return this.sessions.delete(key);
    }

    /** Kolik sigů je právě živých - ukazuje se v Tool Suite panelu. */
    count(): number {
        return this.sessions.size;
    }
}