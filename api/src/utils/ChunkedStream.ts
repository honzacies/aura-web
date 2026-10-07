import { Upstream } from "./Upstream.js";

/**
 * googlevideo odmítá holý GET i otevřený `Range: bytes=0-` (403) a vydá data
 * jen na range s konkrétním koncem. Proto se soubor tahá po blocích.
 *
 * Bloky se tahají **paralelně** a klientovi se předávají v pořadí. Jedno
 * spojení googlevideo přiškrtí (ověřeno: 4 bloky naráz jdou bez protestů a
 * přenesou čtyřnásobek), takže je to to samé, co dělá yt-dlp s
 * `--concurrent-fragments`. Kolik pruhů se vyplatí, záleží na lince serveru -
 * jde to přenastavit přes `YT_PARALLEL_CHUNKS`.
 *
 * Podepsané URL navíc po pár blocích přestane platit (ověřeno: 403 už po
 * ~16 MB), takže `refresh` si vyžádá čerstvou a pokračuje od stejného offsetu
 * - cobalt tomu říká transplant.
 */
const CHUNK_SIZE = 4_000_000;
const MAX_REFRESH_ATTEMPTS = 3;

/** Kolik bloků se tahá najednou. Paměť v nejhorším: pruhy × CHUNK_SIZE. */
const LANES = Math.min(Math.max(Number(process.env["YT_PARALLEL_CHUNKS"] ?? 4) || 4, 1), 16);

export function ChunkedStream(
    initialUrl: string,
    size: number,
    refresh?: () => Promise<string | null>,
): ReadableStream<Uint8Array> {
    let url = initialUrl;
    /** Odkud se zadá další blok (ne kolik už se poslalo klientovi). */
    let nextOffset = 0;
    let delivered = 0;
    /** Rozpracované bloky v pořadí, v jakém půjdou ven. */
    const lanes: Promise<Uint8Array>[] = [];

    async function FetchChunk(start: number): Promise<Uint8Array> {
        const end = Math.min(start + CHUNK_SIZE, size) - 1;

        for (let attempt = 0; attempt <= MAX_REFRESH_ATTEMPTS; attempt++) {
            const res = await Upstream(url, { headers: { Range: `bytes=${start}-${end}` } }, false).catch(() => null);
            if (res?.ok) return new Uint8Array(await res.arrayBuffer());

            if (!refresh || attempt === MAX_REFRESH_ATTEMPTS) break;

            console.log(`ChunkedStream: ${res?.status ?? "chyba"} na bytes=${start}-${end}, obnovuju URL`);
            const fresh = await refresh().catch(() => null);
            if (!fresh) break;
            url = fresh;
        }

        throw new Error(`Stahování selhalo na bytes=${start}-${end}`);
    }

    function Fill() {
        while (lanes.length < LANES && nextOffset < size) {
            const chunk = FetchChunk(nextOffset);
            // Chyba se vybere, až na blok dojde řada - do té doby ji musí někdo
            // „držet", jinak z toho je unhandled rejection a spadne celý proces.
            chunk.catch(() => undefined);
            lanes.push(chunk);
            nextOffset += CHUNK_SIZE;
        }
    }

    return new ReadableStream({
        start: Fill,
        async pull(controller) {
            const chunk = lanes.shift();
            if (!chunk || delivered >= size) { controller.close(); return; }

            const data = await chunk;
            if (data.length === 0) { controller.close(); return; }

            delivered += data.length;
            controller.enqueue(data);
            // Doplnit pruh, který se právě uvolnil.
            Fill();
        },
    });
}
