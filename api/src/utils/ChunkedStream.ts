import { Upstream } from "./Upstream.js";

/**
 * googlevideo odmítá holý GET i otevřený `Range: bytes=0-` (403) a vydá data
 * jen na range s konkrétním koncem. Proto se soubor tahá po blocích.
 *
 * **Nic se nedrží v paměti serveru.** Blok se neukládá celý a teprve pak
 * neposílá - tělo odpovědi se čte po kouscích a každý jde rovnou klientovi.
 * Rychlost tím řídí ten, kdo stahuje: když přestane odebírat, zastaví se i
 * čtení od googlevideo (zpětný tlak), a v serveru nezůstane viset ani MB.
 *
 * Podepsané URL navíc po pár blocích přestane platit (ověřeno: 403 už po
 * ~16 MB), takže `refresh` si vyžádá čerstvou a pokračuje od stejného offsetu
 * - cobalt tomu říká transplant.
 */
const CHUNK_SIZE = 8_000_000;
const MAX_REFRESH_ATTEMPTS = 3;

/**
 * Když z otevřeného spojení nepřijde ani bajt, je mrtvé. googlevideo takhle
 * škrtí, když z jedné IP běží víc streamů naráz (typicky když se u stahování
 * zároveň přehrává) - spojení nezavře, jen přestane posílat. Timeout má jinak
 * jen hlavička, takže bez tohohle by stahování viselo navždy.
 */
const STALL_MS = 15_000;

/** Kolikrát se smí navázat po zaseknutí, než to vzdáme. */
const MAX_RESUMES = 20;

function WithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`ticho ${ms} ms`)), ms);
        promise.then(resolve, reject).finally(() => clearTimeout(timer));
    });
}

export function ChunkedStream(
    initialUrl: string,
    size: number,
    refresh?: () => Promise<string | null>,
): ReadableStream<Uint8Array> {
    let url = initialUrl;
    /** Kolik bajtů už šlo klientovi - odtud se navazuje po zaseknutí. */
    let delivered = 0;
    let current: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let resumes = 0;

    /** Otevře blok od `delivered`; tělo zůstává nepřečtené, čte se až v `pull`. */
    async function Open(): Promise<ReadableStreamDefaultReader<Uint8Array>> {
        const end = Math.min(delivered + CHUNK_SIZE, size) - 1;

        for (let attempt = 0; attempt <= MAX_REFRESH_ATTEMPTS; attempt++) {
            const res = await Upstream(url, { headers: { Range: `bytes=${delivered}-${end}` } }, false)
                .catch(() => null);

            if (res?.ok && res.body) return res.body.getReader();
            // tělo neúspěšné odpovědi zahodit, ať spojení nezůstane viset
            await res?.body?.cancel().catch(() => undefined);

            if (!refresh || attempt === MAX_REFRESH_ATTEMPTS) break;

            console.log(`ChunkedStream: ${res?.status ?? "chyba"} na bytes=${delivered}-${end}, obnovuju URL`);
            const fresh = await refresh().catch(() => null);
            if (!fresh) break;
            url = fresh;
        }

        throw new Error(`Stahování selhalo na bytes=${delivered}-${end}`);
    }

    return new ReadableStream({
        async pull(controller) {
            // Smyčka jen kvůli koncům bloků a navazování; jakmile je co poslat,
            // pošle se to hned a `pull` končí.
            while (true) {
                if (delivered >= size) { controller.close(); return; }
                if (!current) current = await Open();

                let result: Awaited<ReturnType<typeof current.read>>;
                try {
                    result = await WithTimeout(current.read(), STALL_MS);
                } catch (err) {
                    // Zaseknuté nebo spadlé spojení - navázat od stejného bajtu.
                    void current.cancel().catch(() => undefined);
                    current = null;

                    if (++resumes > MAX_RESUMES) {
                        controller.error(new Error(`Stahování se zaseklo na bajtu ${delivered}`));
                        return;
                    }
                    console.log(`ChunkedStream: navazuju od ${delivered} (${(err as Error)?.message})`);
                    continue;
                }

                if (result.done) { current = null; continue; }

                delivered += result.value.length;
                controller.enqueue(result.value);
                return;
            }
        },
        cancel(reason) {
            void current?.cancel(reason);
        },
    });
}
