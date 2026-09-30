import { describe, expect, it } from "bun:test";
import { CompositeBuffer, UmpWriter } from "googlevideo/ump";
import {
    FormatInitializationMetadata,
    MediaHeader,
    NextRequestPolicy,
    StreamProtectionStatus,
    UMPPartId,
    VideoPlaybackAbrRequest,
} from "googlevideo/protos";
import { concatenateChunks } from "googlevideo/utils";
import { SabrTrackStream } from "./SabrStream.js";
import type { SabrSession, YouTubeFormat } from "./YouTubeClient.js";

/**
 * SABR proti falešnému serveru - stejný nápad jako test v googlevideo
 * (`tests/sabr.stream.test.ts`): `fetch` se podstrčí funkce, která poskládá
 * odpověď v UMP formátu podle toho, co si klient v požadavku řekl.
 *
 * Testuje se **naše** část: že se stopa vybere správně, že se data pustí
 * po kouscích do 8 MB a že konec stahování neshodí požadavek.
 *
 * Spouštět `bun test`.
 */

const SEGMENTS = 5;
const SEGMENT_MS = 24_000;
const DURATION_MS = SEGMENTS * SEGMENT_MS;

/** Zvuk schválně přes 8 MB, ať je vidět dělení na kusy. */
const AUDIO: YouTubeFormat = {
    url: null, itag: 140, lastModified: "1700000000", durationMs: DURATION_MS,
    size: 18 * 1024 * 1024, mimeType: 'audio/mp4; codecs="mp4a.40.2"', codec: "mp4a", height: null, bitrate: 128_000,
};

const VIDEO: YouTubeFormat = {
    url: null, itag: 137, lastModified: "1700000000", durationMs: DURATION_MS,
    size: 234_270, mimeType: 'video/mp4; codecs="avc1.640028"', codec: "h264", height: 1080, bitrate: 4_337_000,
};

const SABR: SabrSession = {
    url: "https://test.invalid/sabr",
    ustreamerConfig: "abc",
    clientInfo: { clientName: 1, clientVersion: "2.20690101.00.00" },
};

/**
 * Falešný SABR server. Z požadavku si přečte, které formáty klient chce a co
 * už má v bufferu, a pošle mu další segment - dokud nedojdou.
 */
function MockServer(options: { protection?: number; stopAfter?: number } = {}): typeof fetch {
    const stopAfter = options.stopAfter ?? SEGMENTS;
    let nextHeaderId = 0;

    return (async (_url: string | URL | Request, init?: RequestInit) => {
        const request = new Request("https://test.invalid/sabr", init);
        const body = VideoPlaybackAbrRequest.decode(new Uint8Array(await request.arrayBuffer()));

        const buffer = new CompositeBuffer();
        const writer = new UmpWriter(buffer);
        writer.write(UMPPartId.NEXT_REQUEST_POLICY, NextRequestPolicy.encode({ backoffTimeMs: 0, videoId: "test" }).finish());
        writer.write(UMPPartId.STREAM_PROTECTION_STATUS, StreamProtectionStatus.encode({ status: options.protection ?? 1, maxRetries: 0 }).finish());

        const wanted = [...body.preferredVideoFormatIds, ...body.preferredAudioFormatIds];
        const initialized = body.selectedFormatIds.map(id => id.itag);

        for (const id of wanted) {
            const format = id.itag === VIDEO.itag ? VIDEO : AUDIO;
            // +1 kus navíc je inicializační segment, zbytek se rozdělí rovnoměrně
            const segmentSize = Math.floor(format.size / (SEGMENTS + 1));

            // Kolik už klient má: bere se poslední segment v bufferu, ne součet délek
            // (4.1.1 posílá délku jen posledního rozsahu). MAX_INT32 = formát zahozený.
            const buffered = body.bufferedRanges.find(range => range.formatId?.itag === format.itag);
            const done = buffered ? buffered.endSegmentIndex : 0;

            if (!initialized.includes(format.itag)) {
                writer.write(UMPPartId.FORMAT_INITIALIZATION_METADATA, FormatInitializationMetadata.encode({
                    videoId: "test",
                    formatId: { itag: format.itag, lastModified: format.lastModified },
                    mimeType: format.mimeType,
                    endSegmentNumber: String(SEGMENTS),
                    endTimeMs: String(DURATION_MS),
                    durationUnits: String(DURATION_MS),
                    durationTimescale: "1000",
                }).finish());

                const initId = nextHeaderId++;
                writer.write(UMPPartId.MEDIA_HEADER, MediaHeader.encode({
                    headerId: initId, videoId: "test", itag: format.itag, lmt: format.lastModified,
                    formatId: { itag: format.itag, lastModified: format.lastModified },
                    isInitSeg: true, sequenceNumber: 0,
                    startRange: "0", contentLength: String(segmentSize),
                    startMs: "0", durationMs: "0",
                }).finish());
                writer.write(UMPPartId.MEDIA, new Uint8Array([initId, ...new Uint8Array(segmentSize).fill(1)]));
                writer.write(UMPPartId.MEDIA_END, new Uint8Array([initId]));
            }

            // Po `stopAfter` segmentech server mlčí - tak se chová YouTube, když
            // přestane věřit PO tokenu (a taky když je stopa celá).
            if (done >= Math.min(stopAfter, SEGMENTS)) continue;

            const headerId = nextHeaderId++;
            writer.write(UMPPartId.MEDIA_HEADER, MediaHeader.encode({
                headerId, videoId: "test", itag: format.itag, lmt: format.lastModified,
                formatId: { itag: format.itag, lastModified: format.lastModified },
                isInitSeg: false, sequenceNumber: done + 1,
                startRange: String((done + 1) * segmentSize), contentLength: String(segmentSize),
                startMs: String(done * SEGMENT_MS), durationMs: String(SEGMENT_MS),
            }).finish());
            writer.write(UMPPartId.MEDIA, new Uint8Array([headerId, ...new Uint8Array(segmentSize).fill(2)]));
            writer.write(UMPPartId.MEDIA_END, new Uint8Array([headerId]));
        }

        return new Response(concatenateChunks(buffer.chunks) as BodyInit, {
            status: 200,
            headers: { "content-type": "application/vnd.yt-ump" },
        });
    }) as unknown as typeof fetch;
}

async function Collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
    }
    return chunks;
}

describe("SabrTrackStream", () => {
    const expected = (format: YouTubeFormat) => Math.floor(format.size / (SEGMENTS + 1)) * (SEGMENTS + 1);

    it("stáhne zvukovou stopu celou a po kusech do 8 MB", async () => {
        const stream = await SabrTrackStream(SABR, [VIDEO], [AUDIO], AUDIO, true, "test", { fetch: MockServer(), poToken: "abc" });
        const chunks = await Collect(stream);

        expect(chunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(expected(AUDIO));
        expect(chunks.length).toBeGreaterThan(1);
        expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(8 * 1024 * 1024);
    });

    it("stáhne obrazovou stopu", async () => {
        const stream = await SabrTrackStream(SABR, [VIDEO], [AUDIO], VIDEO, false, "test", { fetch: MockServer(), poToken: "abc" });
        const chunks = await Collect(stream);

        expect(chunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(expected(VIDEO));
    });

    it("stopu s kompletními daty uzavře, i když knihovna na konci zaúpí", async () => {
        // ochrana 2 = googlevideo po poslední (prázdné) odpovědi hodí chybu,
        // ale data jsou celá -> `Resilient` má stream zavřít, ne shodit požadavek
        const stream = await SabrTrackStream(SABR, [VIDEO], [AUDIO], VIDEO, false, "test", { fetch: MockServer({ protection: 2 }), poToken: "abc" });
        const chunks = await Collect(stream);

        expect(chunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(expected(VIDEO));
    }, 60_000);

    it("useknutou stopu nevydává za hotovou", async () => {
        const stream = await SabrTrackStream(SABR, [VIDEO], [AUDIO], VIDEO, false, "test", { fetch: MockServer({ protection: 3, stopAfter: 2 }), poToken: "abc" });

        await expect(Collect(stream)).rejects.toThrow();
    }, 60_000);
});
