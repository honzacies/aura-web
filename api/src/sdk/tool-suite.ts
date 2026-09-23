// Tool Suite SDK — jeden soubor bez závislostí, kopíruje se do projektu beze
// změn (drží se i `exactOptionalPropertyTypes: true`, proto `| undefined`).
//
// SERVEROVÝ kód: importuje node:crypto a čte tajný klíč z env. Do prohlížeče
// se nikdy dostat nesmí (build by na node:crypto spadl a klíč není NEXT_PUBLIC).
// Události a akce z prohlížeče tedy vždycky vedou přes tvůj server (server
// action / route handler), který teprve zavolá `event()`.
//
// Protokol (oba směry): hlavičky
//   x-ts-timestamp  ms od epochy (platnost ±5 min)
//   x-ts-signature  HMAC-SHA256(key, `${timestamp}.${rawBody}`) v hex
// Klíč je per projekt: DeriveKey(SDK_MASTER_SECRET, slug). Projekt zná jen svůj.
import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_SKEW_MS = 5 * 60_000;

export function Sign(key: string, timestamp: string, body: string): string {
  return createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex");
}

export function Verify(
  key: string,
  timestamp: string | null,
  signature: string | null,
  body: string,
): boolean {
  if (!timestamp || !signature) return false;
  if (!(Math.abs(Date.now() - Number(timestamp)) <= MAX_SKEW_MS)) return false;
  const expected = Buffer.from(Sign(key, timestamp, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function DeriveKey(masterSecret: string, slug: string): string {
  return createHmac("sha256", masterSecret)
    .update(`service:${slug}`)
    .digest("hex");
}

export type Level = "info" | "warn" | "error";
type Cell = string | number;

// Ikona jako data, ne SVG markup: renderer z toho postaví <svg> sám a barvy
// pustí jen jako #hex, takže ani ikona nedovolí propašovat HTML.
// `fill: "gradient"` = přechod z `gradient`, `background` = čtverec pod ikonou
// (1 barva, nebo 2 = přechod).
export interface WireIcon {
  viewBox: string;
  paths: { d: string; fill?: string | undefined }[];
  gradient?: [string, string] | undefined;
  background?: string[] | undefined;
}

export interface WireTile {
  title: string;
  icon?: WireIcon | undefined;
  /** ok = funguje, error = nefunguje, unknown = zatím nezjištěno */
  status: "ok" | "error" | "unknown";
  rows: { label: string; value: Cell }[];
}
type Lazy<T> = T | (() => T | Promise<T>);

// Co vidí Tool Suite: vyhodnocené, bez funkcí. Renderer zná jen tyhle typy —
// cokoli jiného zahodí, projekt tedy nemůže propašovat HTML ani JS.
export type WireItem =
  | { type: "text"; text: string }
  | { type: "stat"; label: string; value: Cell }
  | { type: "switch"; label: string; env: string; value?: boolean }
  | { type: "input"; label: string; env: string; value?: string }
  | { type: "secret"; label: string; env: string; isSet?: boolean }
  | { type: "button"; label: string; id: string; confirm?: boolean | undefined }
  | { type: "table"; columns: string[]; rows: Cell[][] }
  | { type: "tiles"; tiles: WireTile[] }
  | {
      type: "events";
      limit: number;
      rows?: { level: Level; message: string; at: string }[];
    };

export interface WirePanel {
  title?: string | undefined;
  vars?: Record<string, Cell>;
  sections: { title: string; items: WireItem[] }[];
}

// Co píšeš v projektu: hodnoty smí být funkce, tlačítko má `run`.
export type Item =
  | Exclude<WireItem, { type: "stat" | "table" | "button" | "tiles" }>
  | { type: "stat"; label: string; value: Lazy<Cell> }
  | { type: "table"; columns: string[]; rows: Lazy<Cell[][]> }
  | { type: "tiles"; tiles: Lazy<WireTile[]> }
  | {
      type: "button";
      label: string;
      confirm?: boolean;
      run: () => void | string | Promise<void | string>;
    };

export interface Tool {
  title?: string | undefined;
  // Vlastní proměnné do textů jako {pingsToday}; vestavěné ({serverPort},
  // {usageRam}, {usageCpu}, {status}, {serviceName}, {domain}) mají přednost.
  vars?: Record<string, Lazy<Cell>>;
  sections: { title: string; items: Item[] }[];
}

export const defineTool = (tool: Tool) => tool;

// `env` = hodnota v .env projektu (switch: true/false). Zapisuje ji agent na
// serveru a projekt pak reloadne, funkce v projektu se tím nevolají.
export const ui = {
  text: (text: string): Item => ({ type: "text", text }),
  stat: (label: string, value: Lazy<Cell>): Item => ({
    type: "stat",
    label,
    value,
  }),
  switch: (o: { label: string; env: string }): Item => ({
    type: "switch",
    ...o,
  }),
  input: (o: { label: string; env: string }): Item => ({ type: "input", ...o }),
  secret: (o: { label: string; env: string }): Item => ({
    type: "secret",
    ...o,
  }),
  button: (o: {
    label: string;
    confirm?: boolean;
    run: Extract<Item, { type: "button" }>["run"];
  }): Item => ({ type: "button", ...o }),
  table: (columns: string[], rows: Lazy<Cell[][]>): Item => ({
    type: "table",
    columns,
    rows,
  }),
  // Dlaždice vedle sebe (např. stav integrací); sekce s nimi jde přes celou šířku.
  tiles: (tiles: Lazy<WireTile[]>): Item => ({ type: "tiles", tiles }),
  events: (limit = 10): Item => ({ type: "events", limit }),
};

const Resolve = <T>(value: Lazy<T>): Promise<T> =>
  Promise.resolve(typeof value === "function" ? (value as () => T)() : value);

async function ToWire(item: Item, id: string): Promise<WireItem> {
  try {
    if (item.type === "stat")
      return { ...item, value: await Resolve(item.value) };
    if (item.type === "table")
      return { ...item, rows: await Resolve(item.rows) };
    if (item.type === "tiles")
      return { ...item, tiles: await Resolve(item.tiles) };
    if (item.type === "button")
      return { type: "button", label: item.label, confirm: item.confirm, id };
    return item;
  } catch (error) {
    // Chyba jednoho widgetu nesmí shodit celý panel ani prozradit stack.
    return {
      type: "text",
      text: `⚠ ${(error as Error).message}`.slice(0, 200),
    };
  }
}

// Next: `export const { POST } = createHandler(tool);` v app/api/tool-suite/route.ts.
// Neplatný podpis, špatný tvar i neznámá operace = holé 404 (endpoint zvenku
// nejde odlišit od neexistující stránky).
export function createHandler(tool: Tool, key = process.env.TOOL_SUITE_KEY) {
  const notFound = () => new Response(null, { status: 404 });
  return {
    async POST(request: Request): Promise<Response> {
      const raw = await request.text();
      const signed =
        key &&
        raw.length <= 4096 &&
        Verify(
          key,
          request.headers.get("x-ts-timestamp"),
          request.headers.get("x-ts-signature"),
          raw,
        );
      if (!signed) return notFound();

      let body: { op?: string; id?: string };
      try {
        body = JSON.parse(raw);
      } catch {
        return notFound();
      }

      if (body.op === "panel") {
        const sections = await Promise.all(
          tool.sections.map(async (s, si) => ({
            title: s.title,
            items: await Promise.all(
              s.items.map((item, ii) => ToWire(item, `${si}.${ii}`)),
            ),
          })),
        );
        const vars = Object.fromEntries(
          await Promise.all(
            Object.entries(tool.vars ?? {}).map(
              async ([k, v]) => [k, await Resolve(v)] as const,
            ),
          ),
        );
        return Response.json({
          title: tool.title,
          vars,
          sections,
        } satisfies WirePanel);
      }

      if (body.op === "action") {
        const [si, ii] = String(body.id).split(".").map(Number);
        const item =
          si === undefined || ii === undefined
            ? undefined
            : tool.sections[si]?.items[ii];
        if (item?.type !== "button")
          return Response.json({ ok: false, error: "Neznámá akce." });
        try {
          return Response.json({
            ok: true,
            message: (await item.run()) ?? undefined,
          });
        } catch (error) {
          return Response.json({
            ok: false,
            error: (error as Error).message.slice(0, 200),
          });
        }
      }
      return notFound();
    },
  };
}

// Zpráva do feedu v Tool Suite. Nikdy nehází a nikdy nečeká déle než 2 s, takže
// ji lze volat uprostřed kódu: `void event("Pingnul jsem zámek")`.
// Neposílej osobní údaje zákazníků — `data` se ukládá do DB Tool Suite.
export async function event(
  message: string,
  opts: { level?: Level; data?: Record<string, unknown> } = {},
): Promise<void> {
  const {
    TOOL_SUITE_URL: url,
    TOOL_SUITE_SLUG: slug,
    TOOL_SUITE_KEY: key,
  } = process.env;
  if (!url || !slug || !key) return;
  const body = JSON.stringify({
    level: opts.level ?? "info",
    message,
    data: opts.data,
  });
  const timestamp = String(Date.now());
  await fetch(`${url}/api/sdk/events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-ts-slug": slug,
      "x-ts-timestamp": timestamp,
      "x-ts-signature": Sign(key, timestamp, body),
    },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(2000),
  }).catch(() => {});
}
