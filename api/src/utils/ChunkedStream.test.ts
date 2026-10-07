import { describe, expect, it } from "bun:test";
import { ChunkedStream } from "./ChunkedStream.js";

/**
 * Falešný googlevideo: umí poslat rozsah celý, nebo se uprostřed zaseknout
 * (pošle kousek a přestane posílat, spojení nechá otevřené - přesně tak škrtí
 * googlevideo, když z jedné IP běží víc streamů).
 */
function Serve(data: Uint8Array, options: { stallAfter?: number } = {}) {
    let stalls = options.stallAfter ?? 0;

    return Bun.serve({
        port: 0,
        // ať spojení drží otevřené a zaseknutí ukončí až naše hlídání ticha
        idleTimeout: 60,
        fetch(request) {
            const range = request.headers.get("range")?.match(/bytes=(\d+)-(\d+)/);
            if (!range) return new Response("bez rozsahu", { status: 400 });

            const start = Number(range[1]);
            const end = Math.min(Number(range[2]), data.length - 1);
            const slice = data.subarray(start, end + 1);
            const stall = stalls-- > 0;

            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    if (!stall) {
                        controller.enqueue(slice);
                        controller.close();
                        return;
                    }
                    // kousek pošle a pak mlčí - stream se nikdy nezavře
                    controller.enqueue(slice.subarray(0, 1024));
                },
            });

            return new Response(body, { status: 206, headers: { "content-type": "application/octet-stream" } });
        },
    });
}

async function Collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const reader = stream.getReader();
    const parts: Uint8Array[] = [];
    let length = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        length += value.length;
    }
    const all = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { all.set(part, at); at += part.length; }
    return all;
}

describe("ChunkedStream", () => {
    const data = new Uint8Array(20_000_000).map((_, i) => i % 251);

    it("stáhne soubor po blocích a ve správném pořadí", async () => {
        const server = Serve(data);
        try {
            const got = await Collect(ChunkedStream(server.url.href, data.length));
            expect(got.length).toBe(data.length);
            expect(got).toEqual(data);
        } finally {
            await server.stop(true);
        }
    });

    it("naváže na zaseknutém spojení od stejného bajtu", async () => {
        // první rozsah se zasekne po kilobajtu a spojení nechá viset,
        // takže navázat musí naše hlídání ticha (ne pád spojení)
        const server = Serve(data, { stallAfter: 1 });
        try {
            const got = await Collect(ChunkedStream(server.url.href, data.length));
            expect(got.length).toBe(data.length);
            expect(got).toEqual(data);
        } finally {
            await server.stop(true);
        }
    }, 120_000);
});
