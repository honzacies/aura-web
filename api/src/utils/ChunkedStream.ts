import { Upstream } from "./Upstream.js";

/**
 * googlevideo odmítá holý GET i otevřený `Range: bytes=0-` (403) a vydá data
 * jen na range s konkrétním koncem. Proto se soubor tahá po blocích.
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
    let read = 0;

    return new ReadableStream({
        async pull(controller) {
            if (read >= size) { controller.close(); return; }

            const end = Math.min(read + CHUNK_SIZE, size) - 1;

            for (let attempt = 0; attempt <= MAX_REFRESH_ATTEMPTS; attempt++) {
                const res = await Upstream(url, { headers: { Range: `bytes=${read}-${end}` } }, false)
                    .catch(() => null);

                if (res?.ok) {
                    const chunk = new Uint8Array(await res.arrayBuffer());
                    if (chunk.length === 0) { controller.close(); return; }
                    read += chunk.length;
                    controller.enqueue(chunk);
                    return;
                }

                if (!refresh || attempt === MAX_REFRESH_ATTEMPTS) break;

                console.log(`ChunkedStream: ${res?.status ?? "chyba"} na bytes=${read}-${end}, obnovuju URL`);
                const fresh = await refresh().catch(() => null);
                if (!fresh) break;
                url = fresh;
            }

            controller.error(new Error(`Stahování selhalo na bytes=${read}-${end}`));
        },
    });
}
