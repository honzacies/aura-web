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

export function ChunkedStream(
    initialUrl: string,
    size: number,
    refresh?: () => Promise<string | null>,
): ReadableStream<Uint8Array> {
    let url = initialUrl;
    /** Odkud se otevře další blok. */
    let offset = 0;
    /** Rozečtené tělo právě otevřeného bloku. */
    let current: ReadableStreamDefaultReader<Uint8Array> | null = null;

    /** Otevře blok a vrátí odpověď - tělo zůstává nepřečtené, čte se až v `pull`. */
    async function OpenChunk(start: number): Promise<Response> {
        const end = Math.min(start + CHUNK_SIZE, size) - 1;

        for (let attempt = 0; attempt <= MAX_REFRESH_ATTEMPTS; attempt++) {
            const res = await Upstream(url, { headers: { Range: `bytes=${start}-${end}` } }, false)
                .catch(() => null);

            if (res?.ok && res.body) return res;
            // tělo neúspěšné odpovědi zahodit, ať spojení nezůstane viset
            await res?.body?.cancel().catch(() => undefined);

            if (!refresh || attempt === MAX_REFRESH_ATTEMPTS) break;

            console.log(`ChunkedStream: ${res?.status ?? "chyba"} na bytes=${start}-${end}, obnovuju URL`);
            const fresh = await refresh().catch(() => null);
            if (!fresh) break;
            url = fresh;
        }

        throw new Error(`Stahování selhalo na bytes=${start}-${end}`);
    }

    return new ReadableStream({
        async pull(controller) {
            // Smyčka jen proto, že na konci bloku se musí sáhnout pro další;
            // jakmile je co poslat, hned se to pošle a `pull` končí.
            while (true) {
                if (!current) {
                    if (offset >= size) { controller.close(); return; }
                    const res = await OpenChunk(offset);
                    offset += CHUNK_SIZE;
                    current = res.body!.getReader();
                }

                const { done, value } = await current.read();
                if (!done) { controller.enqueue(value); return; }
                current = null;
            }
        },
        cancel(reason) {
            void current?.cancel(reason);
        },
    });
}
