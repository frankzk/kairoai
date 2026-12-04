// Servidor del conector MCP de Kairo: la petición HTTP y el lector interno
// (04/12/2026). El protocolo está en lib/kairo-mcp.ts; las herramientas, en
// lib/kairo-mcp-marketing.ts; quién puede leer qué, en lib/kairo-mcp-acceso.ts.
//
// Solo servidor (firma la sesión de servicio): no importar desde el navegador.
import { firmarSesion, SESSION_COOKIE } from "./auth";
import { handleMcpBody, mcpTokenFrom, mcpTokenOk, MCP_TOKEN_MIN } from "./kairo-mcp";
import { mcpBaseUrl, mcpClaims, mcpPuedeLeer, mcpStores, MCP_SESSION_S } from "./kairo-mcp-acceso";
import { MARKETING_TOOLS, type MarketingReader } from "./kairo-mcp-marketing";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BODY_CHARS = 64_000;
const READ_TIMEOUT_MS = 50_000;
const CACHE_MS = 120_000;
const CACHE_MAX = 200;

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE, ...extra },
  });

// Lo leído se guarda 2 minutos por instancia: un asistente suele pedir varias
// herramientas seguidas sobre el mismo período, y cada lectura va a Meta y a la base.
const cache = new Map<string, { at: number; value: Promise<unknown> }>();
let sesion: { exp: number; cookie: Promise<string> } | null = null;

function sesionDeServicio(stores: string[], nowS: number): Promise<string> {
  if (!sesion || sesion.exp - nowS < 60) {
    const claims = mcpClaims(stores, nowS);
    sesion = { exp: nowS + MCP_SESSION_S, cookie: firmarSesion(claims) };
  }
  return sesion.cookie;
}

/** Lector de las rutas de Marketing con la sesión de servicio. Solo GET, solo las rutas permitidas. */
export function marketingReader(
  stores: string[],
  opts: { base?: string; fetchImpl?: typeof fetch; now?: () => number } = {},
): MarketingReader {
  const base = opts.base ?? mcpBaseUrl(process.env);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const bypass = (process.env.VERCEL_AUTOMATION_BYPASS_SECRET ?? "").trim();
  return (path) => {
    const url = new URL(path, base);
    if (url.origin !== new URL(base).origin || !mcpPuedeLeer(url.pathname, "GET"))
      return Promise.reject(new Error("Ruta no permitida para el conector."));
    const store = url.searchParams.get("store") ?? "";
    if (!stores.includes(store)) return Promise.reject(new Error("Tienda no permitida para el conector."));
    const key = url.pathname + url.search;
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_MS) return hit.value;
    const value = (async () => {
      const cookie = await sesionDeServicio(stores, Math.floor(now() / 1000));
      const res = await fetchImpl(url, {
        method: "GET",
        headers: {
          cookie: `${SESSION_COOKIE}=${cookie}`,
          accept: "application/json",
          // Vista previa con Vercel Authentication: sin esto, Vercel corta la lectura antes de llegar a Kairo.
          ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}),
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      if (!res.ok) {
        // Estado y ruta, nada más: sirve para diagnosticar sin registrar datos.
        console.error(`[mcp] lectura ${url.pathname} → ${res.status}`);
        throw new Error(`Kairo respondió ${res.status} en ${url.pathname}`);
      }
      return res.json() as Promise<unknown>;
    })();
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(key, { at: now(), value });
    // Un fallo no se guarda: la siguiente llamada vuelve a intentarlo.
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  };
}

/** Para las pruebas. */
export function limpiarCacheMcp(): void {
  cache.clear();
  sesion = null;
}

const metodos = (body: unknown): string =>
  (Array.isArray(body) ? body : [body])
    .map((m) => {
      const msg = (m ?? {}) as { method?: unknown; params?: { name?: unknown } };
      const method = typeof msg.method === "string" ? msg.method : "?";
      return method === "tools/call" && typeof msg.params?.name === "string" ? `${method}:${msg.params.name}` : method;
    })
    .slice(0, 20)
    .join(",");

/** POST /api/mcp (clave en el encabezado) y POST /api/mcp/<clave>. */
export async function handleMcpRequest(req: Request, pathToken?: string | null): Promise<Response> {
  const expected = process.env.KAIRO_MCP_TOKEN;
  if ((expected ?? "").trim().length < MCP_TOKEN_MIN)
    return json({ error: "El conector MCP de Kairo está apagado: falta KAIRO_MCP_TOKEN." }, 503);
  if (!mcpTokenOk(mcpTokenFrom(req.headers, pathToken), expected))
    return json({ error: "Clave del conector inválida." }, 401, { "WWW-Authenticate": 'Bearer realm="kairo-mcp"' });

  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BODY_CHARS)
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Petición demasiado grande." } }, 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido." } }, 400);
  }

  const stores = mcpStores(process.env.KAIRO_MCP_STORES);
  const started = Date.now();
  const reply = await handleMcpBody(body, MARKETING_TOOLS, {
    stores,
    read: marketingReader(stores.map((s) => s.code)),
  });
  // Auditoría mínima: qué se pidió y cuánto tardó. Nunca la clave ni los datos.
  console.info(`[mcp] ${metodos(body)} ${Date.now() - started}ms`);
  if (reply === null) return new Response(null, { status: 202, headers: NO_STORE });
  return json(reply);
}

/** GET/DELETE: este servidor no abre un canal de eventos ni guarda sesiones. */
export function mcpMethodNotAllowed(): Response {
  return json({ error: "El conector MCP de Kairo se usa con POST (JSON-RPC 2.0)." }, 405, { Allow: "POST" });
}
