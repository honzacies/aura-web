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

// Co vidí Tool Suite: vyhodnocené, bez funkcí. Renderer zná jen tyhle typy a
// cokoli jiného zahodí. Vlastní HTML/JS jde jen přes `html`, a to v iframe se
// sandboxem — do stránky Tool Suite se nedostane.
export type WireItem =
  | { type: "text"; text: string }
  | { type: "stat"; label: string; value: Cell }
  | { type: "switch"; label: string; env: string; value?: boolean }
  | { type: "input"; label: string; env: string; value?: string }
  | { type: "secret"; label: string; env: string; isSet?: boolean }
  | { type: "button"; label: string; id: string; confirm?: boolean | undefined }
  | { type: "table"; columns: string[]; rows: Cell[][] }
  | { type: "tiles"; tiles: WireTile[] }
  | WireHtml
  | {
      type: "events";
      limit: number;
      rows?: { level: Level; message: string; at: string }[];
    };

export interface HtmlEnvKey {
  key: string;
  /** write-only: stránka se dozví jen jestli je nastavený */
  secret?: boolean | undefined;
}

export interface HtmlState {
  data: unknown;
  /** hodnoty deklarovaných `env` klíčů, u secretu jen true/false */
  env: Record<string, string | boolean>;
  vars: Record<string, Cell>;
  events: { level: Level; message: string; at: string }[];
  canManage: boolean;
  theme: "light" | "dark";
}

// Vlastní stránka projektu. Tool Suite ji vykreslí v iframe se sandboxem
// (bez allow-same-origin), s daty a akcemi mluví jen přes `window.toolSuite`
// (HTML_BRIDGE níž). `env`, `events` a `vars` doplní Tool Suite sám.
export interface WireHtml {
  type: "html";
  html: string;
  data?: unknown;
  env?: HtmlEnvKey[] | undefined;
  /** kolik posledních událostí z `event()` stránka dostane */
  events?: number | undefined;
  state?: Omit<HtmlState, "canManage" | "theme"> | undefined;
}

export interface WirePanel {
  title?: string | undefined;
  vars?: Record<string, Cell>;
  sections: { title: string; items: WireItem[] }[];
}

// Co píšeš v projektu: hodnoty smí být funkce, tlačítko má `run`.
export type Item =
  | Exclude<WireItem, { type: "stat" | "table" | "button" | "tiles" | "html" }>
  | { type: "stat"; label: string; value: Lazy<Cell> }
  | { type: "table"; columns: string[]; rows: Lazy<Cell[][]> }
  | { type: "tiles"; tiles: Lazy<WireTile[]> }
  | {
      type: "html";
      html: Lazy<string>;
      data?: Lazy<unknown> | undefined;
      env?: HtmlEnvKey[] | undefined;
      events?: number | undefined;
    }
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
  // Akce pro `ui.html`: stránka volá `toolSuite.action("jmeno")`.
  actions?: Record<string, Action> | undefined;
}

type Action = () => void | string | Promise<void | string>;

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
  // Celá stránka z projektu (HTML/CSS/JS) — viz WireHtml a HTML_BRIDGE.
  html: (o: {
    html: Lazy<string>;
    data?: Lazy<unknown>;
    env?: HtmlEnvKey[];
    events?: number;
  }): Item => ({ type: "html", ...o }),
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
    if (item.type === "html")
      return {
        type: "html",
        html: await Resolve(item.html),
        data: item.data === undefined ? null : await Resolve(item.data),
        env: item.env,
        events: item.events,
      };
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
        return Response.json(await RunAction(tool, String(body.id)));
      }
      return notFound();
    },
  };
}

// `id` = jméno z `tool.actions` (ui.html), nebo "sekce.položka" tlačítka.
async function RunAction(
  tool: Tool,
  id: string,
): Promise<{ ok: boolean; message?: string | undefined; error?: string }> {
  let run: Action | undefined;
  if (tool.actions && Object.hasOwn(tool.actions, id)) {
    run = tool.actions[id];
  } else {
    const [si, ii] = id.split(".").map(Number);
    const item =
      si === undefined || ii === undefined
        ? undefined
        : tool.sections[si]?.items[ii];
    if (item?.type === "button") run = item.run;
  }
  if (!run) return { ok: false, error: "Neznámá akce." };
  try {
    return { ok: true, message: (await run()) ?? undefined };
  } catch (error) {
    return { ok: false, error: (error as Error).message.slice(0, 200) };
  }
}

// Skript, který Tool Suite (i náhled) vloží do stránky z `ui.html`:
//   toolSuite.onUpdate(state => …)   data, env, vars, events, canManage, theme
//   await toolSuite.action("jmeno")  → { ok, message?, error? }
//   await toolSuite.setEnv("KLIC", "hodnota")  → { ok, message?, error? }
// Výšku iframe hlásí sám (ResizeObserver).
export const HTML_BRIDGE = `(() => {
  const pending = new Map(), listeners = [];
  let seq = 0;
  const send = (msg) => parent.postMessage({ toolSuite: true, ...msg }, "*");
  const call = (type, payload) => new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    send({ type, id, ...payload });
  });
  const api = window.toolSuite = {
    state: null,
    onUpdate(cb) { listeners.push(cb); if (api.state) cb(api.state); },
    action: (name) => call("action", { name }),
    setEnv: (key, value) => call("env", { key, value: String(value) }),
  };
  addEventListener("message", (e) => {
    if (e.source !== parent || !e.data || !e.data.toolSuite) return;
    if (e.data.type === "update") {
      api.state = e.data.state;
      document.documentElement.dataset.theme = api.state.theme;
      for (const cb of listeners) cb(api.state);
    } else if (e.data.type === "reply") {
      pending.get(e.data.id)?.(e.data.result);
      pending.delete(e.data.id);
    }
  });
  const size = () => send({ type: "resize", height: document.documentElement.scrollHeight });
  addEventListener("load", () => { size(); new ResizeObserver(size).observe(document.body); });
  send({ type: "ready" });
})();`;

export function WithBridge(html: string): string {
  const script = `<script>${HTML_BRIDGE}</script>`;
  return /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (head) => head + script)
    : script + html;
}

// Náhled `ui.html` bez Tool Suite, pro lokální vývoj: stejný můstek, akce se
// volají přímo, `setEnv` jen přepíše process.env (nic nezapisuje). Připoj ho
// jen v dev (je bez podpisu!), např. když TOOL_SUITE_PREVIEW=1.
export function createPreview(tool: Tool) {
  const htmlItem = () =>
    tool.sections
      .flatMap((s) => s.items)
      .find((i): i is Extract<Item, { type: "html" }> => i.type === "html");

  async function State(): Promise<HtmlState> {
    const item = htmlItem();
    return {
      data: item?.data === undefined ? null : await Resolve(item.data),
      env: Object.fromEntries(
        (item?.env ?? []).map(({ key, secret }) => [
          key,
          secret ? Boolean(process.env[key]) : (process.env[key] ?? ""),
        ]),
      ),
      vars: { serviceName: tool.title ?? "náhled", status: "náhled" },
      events: [],
      canManage: true,
      theme: "dark",
    };
  }

  return async (request: Request): Promise<Response> => {
    if (request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        kind?: string;
        name?: string;
        key?: string;
        value?: string;
      } | null;
      if (body?.kind === "state") return Response.json(await State());
      if (body?.kind === "action")
        return Response.json(await RunAction(tool, String(body.name)));
      if (body?.kind === "env" && typeof body.key === "string") {
        process.env[body.key] = String(body.value);
        return Response.json({ ok: true, message: "Jen v paměti (náhled)." });
      }
      return Response.json({ ok: false, error: "Neznámý požadavek." });
    }

    const item = htmlItem();
    const srcdoc = WithBridge(
      item ? await Resolve(item.html) : "Žádné ui.html.",
    )
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;");
    return new Response(
      `<!doctype html><meta charset="utf-8"><title>Náhled správy</title>
<body style="margin:0;padding:24px;background:#0b0b0c;color-scheme:dark">
<iframe id="f" sandbox="allow-scripts" srcdoc="${srcdoc}" style="width:100%;border:0;height:200px"></iframe>
<script>
const f = document.getElementById("f");
const post = (msg) => f.contentWindow.postMessage({ toolSuite: true, ...msg }, "*");
const api = (body) => fetch(location.pathname, { method: "POST", body: JSON.stringify(body) }).then(r => r.json());
const refresh = async () => post({ type: "update", state: await api({ kind: "state" }) });
addEventListener("message", async (e) => {
  if (e.source !== f.contentWindow || !e.data?.toolSuite) return;
  const m = e.data;
  if (m.type === "ready") refresh();
  if (m.type === "resize") f.style.height = Math.min(Math.max(m.height, 50), 5000) + "px";
  if (m.type === "action" || m.type === "env") {
    post({ type: "reply", id: m.id, result: await api({ kind: m.type, name: m.name, key: m.key, value: m.value }) });
    refresh();
  }
});
setInterval(refresh, 10000);
</script>`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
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
