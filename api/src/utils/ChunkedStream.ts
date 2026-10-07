import { Upstream } from "./Upstream.js";

/**
 * googlevideo odmítá holý GET i otevřený `Range: bytes=0-` (403) a vydá data
 * jen na range s konkrétním koncem. Proto se soubor tahá po blocích.
 *
 * **Začíná se opatrně a zrychluje, až když to drží.** Jeden pruh = dnešní
 * chování: tělo odpovědi se čte po kouscích a každý jde rovnou klientovi, v
 * paměti nezůstane nic. Když pár sekund teče všechno čistě, přidá se pruh
 * (další spojení na další rozsah) - googlevideo totiž škrtí jednotlivá
 * spojení, ne celou IP, takže víc pruhů znamená víc rychlosti. Při prvním
 * náznaku problémů se jde zpátky na jeden pruh.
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
const STALL_MS = 5_000;

/** Kolikrát se smí navázat po zaseknutí, než to vzdáme. */
const MAX_RESUMES = 20;

/**
 * Strop pruhů pro lidi s invite kódem. Bez kódu se jede **jedním proudem** -
 * pomaleji, zato se tím nedá zatížit infrastruktura (Honzovo rozhodnutí).
 */
export const MEMBER_LANES = 4;

/**
 * Kolik si smí pruh načíst napřed, než počká. Týká se jen pruhů, na které
 * ještě nedošla řada - ten, co zrovna jede, teče rovnou ven. Paměť na jedno
 * stahování je tedy nejvýš (pruhy - 1) × tahle hodnota.
 */
const LANE_BUFFER = 1_000_000;

/**
 * Čelní pruh (ten, co zrovna jde klientovi) si nedrží skoro nic - jeden kousek
 * ze socketu, aby měl `pull` co podat. Tím pádem teče rovnou ven.
 */
const HEAD_BUFFER = 64 * 1024;

/** Jak dlouho musí téct čistě, než se přidá pruh. */
const RAMP_AFTER_MS = 3_000;

/** O kolik musí přidaný pruh zrychlit, aby se nechal. */
const RAMP_GAIN = 1.15;

/** Po couvnutí se chvíli nezkouší nic nového. */
const COOLDOWN_MS = 30_000;

/**
 * Strop pruhů navíc pro **celý server**. Bez něj by 40 souběžných stahování
 * (STREAMS_TOTAL) × 4 pruhy znamenalo 160 spojení ven a ~120 MB předčítání.
 * Když je rozpočet vyčerpaný, stahování prostě zůstane na jednom pruhu.
 */
const MAX_EXTRA_LANES = 24;
let extraLanesInUse = 0;

/** Kolik pruhů navíc má server právě rozdané (diagnostika, test). */
export function ExtraLanesInUse(): number {
    return extraLanesInUse;
}

function WithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`ticho ${ms} ms`)), ms);
        promise.then(resolve, reject).finally(() => clearTimeout(timer));
    });
}

/** Jeden otevřený rozsah. `buffered` zůstává prázdné, dokud na pruh nedojde řada. */
interface Lane {
    start: number;
    end: number;
    reader: ReadableStreamDefaultReader<Uint8Array> | null;
    buffered: Uint8Array[];
    bufferedBytes: number;
    /** Kolik si smí načíst napřed - čelní pruh skoro nic, ostatní LANE_BUFFER. */
    cap: number;
    /** Běží čtečka? Na jeden pruh smí být **jen jedna**, jinak se kousky promíchají. */
    pumping: boolean;
    /** Čeká `pull` na data? Tímhle se probudí. */
    wake: (() => void) | null;
    done: boolean;
    failed: unknown;
}

export function ChunkedStream(
    initialUrl: string,
    size: number,
    refresh?: () => Promise<string | null>,
    /** Hlášení o pruzích pro frontu ve webu (viz StreamStatus.ts). */
    onLanes?: (lanes: number, event: "single" | "added" | "backoff") => void,
    /** Kolik pruhů si smí vzít. Výchozí jeden = nikdo nic nepřetíží omylem. */
    maxLanes = 1,
): ReadableStream<Uint8Array> {
    let url = initialUrl;
    /** Kolik bajtů už šlo klientovi. */
    let delivered = 0;
    /** Odkud se otevře další pruh. */
    let opened = 0;
    let resumes = 0;

    const lanes: Lane[] = [];
    onLanes?.(1, "single");

    // --- zrychlování ---------------------------------------------------------
    let wantLanes = 1;
    let since = Date.now();
    let bytesInWindow = 0;
    /** Rychlost před přidáním pruhu - podle ní se pozná, jestli pomohl. */
    let rateBefore = 0;
    let cooldownUntil = 0;
    /** Kolik pruhů navíc si tohle stahování vzalo ze serverového rozpočtu. */
    let myExtra = 0;

    function ReleaseExtra(count = myExtra) {
        const give = Math.min(count, myExtra);
        myExtra -= give;
        extraLanesInUse -= give;
    }

    /** Zpátky na jeden pruh - stalo se něco, co nemá cenu přetlačovat. */
    function Backoff(why: string) {
        if (wantLanes > 1) {
            console.log(`ChunkedStream: zpátky na 1 pruh (${why})`);
            onLanes?.(1, "backoff");
        }
        ReleaseExtra();
        wantLanes = 1;
        cooldownUntil = Date.now() + COOLDOWN_MS;
        since = Date.now();
        bytesInWindow = 0;
        rateBefore = 0;
    }

    /**
     * Po každém poslaném kousku: když to pár sekund teče čistě, přidá pruh.
     * Když přidaný pruh nezrychlil, zase ho ubere a na chvíli dá pokoj.
     */
    function Rethink(bytes: number) {
        bytesInWindow += bytes;
        const elapsed = Date.now() - since;
        if (elapsed < RAMP_AFTER_MS) return;

        const rate = bytesInWindow / (elapsed / 1000);
        since = Date.now();
        bytesInWindow = 0;

        if (Date.now() < cooldownUntil) return;

        // Vyhodnocení pruhu, který se přidal v minulém okně
        if (rateBefore > 0) {
            if (rate < rateBefore * RAMP_GAIN) {
                wantLanes = Math.max(1, wantLanes - 1);
                ReleaseExtra(1);
                cooldownUntil = Date.now() + COOLDOWN_MS;
                console.log(`ChunkedStream: pruh navíc nezrychlil (${(rate / 1e6).toFixed(1)} vs ${(rateBefore / 1e6).toFixed(1)} MB/s), zůstávám na ${wantLanes}`);
                onLanes?.(wantLanes, wantLanes === 1 ? "single" : "added");
            }
            rateBefore = 0;
            return;
        }

        if (wantLanes < maxLanes && opened < size && extraLanesInUse < MAX_EXTRA_LANES) {
            wantLanes++;
            myExtra++;
            extraLanesInUse++;
            rateBefore = rate;
            console.log(`ChunkedStream: přidávám pruh (${wantLanes}), teď ${(rate / 1e6).toFixed(1)} MB/s`);
            onLanes?.(wantLanes, "added");
        }
    }

    // --- pruhy ---------------------------------------------------------------

    /** Otevře rozsah; tělo zůstává nepřečtené. Při neúspěchu zkusí čerstvou URL. */
    async function OpenRange(start: number, end: number): Promise<ReadableStreamDefaultReader<Uint8Array>> {
        for (let attempt = 0; attempt <= MAX_REFRESH_ATTEMPTS; attempt++) {
            const res = await Upstream(url, { headers: { Range: `bytes=${start}-${end}` } }, false)
                .catch(() => null);

            if (res?.ok && res.body) return res.body.getReader();
            // tělo neúspěšné odpovědi zahodit, ať spojení nezůstane viset
            await res?.body?.cancel().catch(() => undefined);

            if (!refresh || attempt === MAX_REFRESH_ATTEMPTS) break;

            console.log(`ChunkedStream: ${res?.status ?? "chyba"} na bytes=${start}-${end}, obnovuju URL`);
            Backoff("obnova URL");
            const fresh = await refresh().catch(() => null);
            if (!fresh) break;
            url = fresh;
        }

        throw new Error(`Stahování selhalo na bytes=${start}-${end}`);
    }

    function Wake(lane: Lane) {
        const wake = lane.wake;
        lane.wake = null;
        wake?.();
    }

    /**
     * Čte pruh, dokud se vejde do jeho `cap`. Na jeden pruh smí běžet jen
     * jedna taková smyčka - dva čtenáři nad jedním tělem odpovědi by si kousky
     * rozebrali mezi sebe a data by vyšla přeházená.
     */
    function Pump(lane: Lane) {
        if (lane.pumping || lane.done || lane.failed) return;
        lane.pumping = true;

        void (async () => {
            try {
                lane.reader ??= await OpenRange(lane.start, lane.end);
                while (!lane.done && lane.bufferedBytes < lane.cap) {
                    const { done, value } = await WithTimeout(lane.reader.read(), STALL_MS);
                    if (done) { lane.done = true; break; }
                    lane.buffered.push(value);
                    lane.bufferedBytes += value.length;
                    Wake(lane);
                }
            } catch (err) {
                lane.failed = err;
            } finally {
                lane.pumping = false;
                Wake(lane);
            }
        })();
    }

    /** Doplní pruhy do počtu `wantLanes` a rozjede jejich předčítání. */
    function Fill() {
        while (lanes.length < wantLanes && opened < size) {
            const start = opened;
            const end = Math.min(start + CHUNK_SIZE, size) - 1;
            opened = end + 1;
            const head = lanes.length === 0;
            const lane: Lane = {
                start, end, reader: null, buffered: [], bufferedBytes: 0,
                cap: head ? HEAD_BUFFER : LANE_BUFFER,
                pumping: false, wake: null, done: false, failed: null,
            };
            lanes.push(lane);
            Pump(lane);
        }
    }

    /** Čelní pruh znovu od `delivered` - po zaseknutí nebo pádu spojení. */
    function Restart(lane: Lane): boolean {
        void lane.reader?.cancel().catch(() => undefined);
        Backoff("navazování");

        if (++resumes > MAX_RESUMES) return false;
        console.log(`ChunkedStream: navazuju od ${delivered}`);

        // Pruhy za ním zahodit - rozdělení se po navázání počítá znovu.
        for (const other of lanes.slice(1)) void other.reader?.cancel().catch(() => undefined);
        lanes.length = 1;

        lane.reader = null;
        lane.buffered = [];
        lane.bufferedBytes = 0;
        lane.done = false;
        lane.failed = null;
        lane.pumping = false;
        lane.wake = null;
        lane.cap = HEAD_BUFFER;
        lane.start = delivered;
        lane.end = Math.min(delivered + CHUNK_SIZE, size) - 1;
        opened = lane.end + 1;
        return true;
    }

    return new ReadableStream({
        start: Fill,
        async pull(controller) {
            while (true) {
                if (delivered >= size) { ReleaseExtra(); controller.close(); return; }

                Fill();
                const lane = lanes[0];
                if (!lane) { ReleaseExtra(); controller.close(); return; }
                lane.cap = HEAD_BUFFER;

                const ready = lane.buffered.shift();
                if (ready) {
                    lane.bufferedBytes -= ready.length;
                    delivered += ready.length;
                    Rethink(ready.length);
                    Pump(lane);
                    controller.enqueue(ready);
                    return;
                }

                if (lane.failed) {
                    if (Restart(lane)) { Pump(lane); continue; }
                    ReleaseExtra();
                    controller.error(new Error(`Stahování se zaseklo na bajtu ${delivered}`));
                    return;
                }

                if (lane.done) {
                    lanes.shift();
                    // další v pořadí teď jede jako čelní - předčítání mu stačí minimální
                    const next = lanes[0];
                    if (next) { next.cap = HEAD_BUFFER; Pump(next); }
                    continue;
                }

                // Nic k odeslání - počkat, až čtečka něco přinese.
                Pump(lane);
                await new Promise<void>(resolve => { lane.wake = resolve; });
            }
        },
        cancel(reason) {
            ReleaseExtra();
            for (const lane of lanes) void lane.reader?.cancel(reason).catch(() => undefined);
        },
    });
}
