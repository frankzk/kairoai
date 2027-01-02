// Servidor del conector MCP de Kairo: la petición HTTP y el lector interno
// (04/12/2026). El protocolo está en lib/kairo-mcp.ts; las herramientas, en
// lib/kairo-mcp-marketing.ts; quién puede leer qué, en lib/kairo-mcp-acceso.ts.
//
// Solo servidor (firma la sesión de servicio): no importar desde el navegador.
import { firmarSesion, SESSION_COOKIE } from "./auth";
import { handleMcpBody, mcpTokenFrom, mcpTokenOk, type McpTool } from "./kairo-mcp";
import { mcpBaseUrl, mcpClaims, mcpPuedeLeer, mcpStores, mcpStoresDe, MCP_SESSION_S } from "./kairo-mcp-acceso";
import { esClaveMcp, MCP_TOPE_DIARIO_USD, SIN_TOPES, topeQueVale, type TopesEnVivo } from "./kairo-mcp-claves";
import { findActiveMcpKey, touchMcpKey } from "./kairo-mcp-claves-db";
import { MARKETING_TOOLS, type MarketingReader, type McpStore } from "./kairo-mcp-marketing";
import { instruccionesDeOperar, OPERADOR_TOOLS, type McpOperadorContext } from "./kairo-mcp-operador";
import { instruccionesDePublicar, PUBLICADOR_TOOLS } from "./kairo-mcp-publicador";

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
// Una sesión de servicio por conjunto de tiendas: cada clave lee solo las suyas.
const sesiones = new Map<string, { exp: number; cookie: Promise<string> }>();

function sesionDeServicio(stores: string[], nowS: number): Promise<string> {
  const id = stores.join(",");
  let sesion = sesiones.get(id);
  if (!sesion || sesion.exp - nowS < 60) {
    sesion = { exp: nowS + MCP_SESSION_S, cookie: firmarSesion(mcpClaims(stores, nowS)) };
    sesiones.set(id, sesion);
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
  sesiones.clear();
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

type Acceso =
  | {
      ok: true;
      stores: McpStore[];
      /** Tiendas donde además puede crear anuncios en pausa (permiso marketing_publicar). Vacío = solo lectura. */
      publicar: McpStore[];
      /** Tiendas donde opera en vivo: activar, pausar, duplicar y presupuestos. Vacío = no opera. */
      operar: McpStore[];
      /** Lo más, en USD al día, que puede poner o encender por campaña o conjunto. */
      tope: number;
      /** Topes opcionales al subir o encender. */
      topes: TopesEnVivo;
      quien: string;
      /** Quién queda anotado en lo que crea. */
      autor: string;
      keyId: number | null;
    }
  | { ok: false; status: 401 | 503 };

/**
 * Quién llama. Dos clases de clave:
 *  - las creadas en Kairo (Usuarios y accesos › Claves para asistentes), cada
 *    una con sus tiendas, que se apagan desde la misma pantalla;
 *  - la de la variable KAIRO_MCP_TOKEN (32 caracteres o más), si existe:
 *    siempre de solo lectura.
 * Publicar (crear anuncios en pausa) y operar en vivo son dos permisos aparte:
 * solo las claves a las que se les marcó, y nunca en una tienda que no leen.
 */
export async function mcpAcceso(provided: string | null, env: Record<string, string | undefined> = process.env): Promise<Acceso> {
  if (!provided) return { ok: false, status: 401 };
  if (mcpTokenOk(provided, env.KAIRO_MCP_TOKEN))
    return { ok: true, stores: mcpStores(env.KAIRO_MCP_STORES), publicar: [], operar: [], tope: MCP_TOPE_DIARIO_USD, topes: SIN_TOPES, quien: "variable", autor: "mcp-0:variable", keyId: null };
  if (!esClaveMcp(provided)) return { ok: false, status: 401 };
  try {
    const key = await findActiveMcpKey(provided);
    const stores = key ? mcpStoresDe(key.tiendas) : [];
    if (!key || !stores.length) return { ok: false, status: 401 };
    return {
      ok: true,
      stores,
      publicar: mcpStoresDe(key.publicar.filter((c) => key.tiendas.includes(c))),
      operar: mcpStoresDe(key.operar.filter((c) => key.tiendas.includes(c))),
      tope: topeQueVale(key.tope),
      topes: key.topes ?? SIN_TOPES,
      quien: `clave#${key.id}`,
      autor: `mcp-${key.id}:${key.nombre}`.slice(0, 200),
      keyId: key.id,
    };
  } catch {
    // La base no respondió: no es una clave mala.
    return { ok: false, status: 503 };
  }
}

/** POST /api/mcp (clave en el encabezado) y POST /api/mcp/<clave>. */
export async function handleMcpRequest(req: Request, pathToken?: string | null): Promise<Response> {
  const acceso = await mcpAcceso(mcpTokenFrom(req.headers, pathToken));
  if (!acceso.ok)
    return acceso.status === 503
      ? json({ error: "No se pudo comprobar la clave del conector. Vuelve a intentarlo en unos segundos." }, 503)
      : json({ error: "Clave del conector inválida o apagada." }, 401, { "WWW-Authenticate": 'Bearer realm="kairo-mcp"' });

  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BODY_CHARS)
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Petición demasiado grande." } }, 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido." } }, 400);
  }

  const { stores, publicar, operar, tope, topes, autor, keyId } = acceso;
  const started = Date.now();
  const ctx: McpOperadorContext = { stores, publicar, operar, tope, topes, autor, keyId, inicio: started, read: marketingReader(stores.map((s) => s.code)) };
  // Sin su permiso, las herramientas de publicar o de operar no existen: ni se listan ni se pueden llamar.
  // Quien solo opera necesita las dos que consultan (recursos y estado de un lote), sin poder crear.
  const tools: McpTool<McpOperadorContext>[] = [...MARKETING_TOOLS, ...(publicar.length ? PUBLICADOR_TOOLS : operar.length ? PUBLICADOR_TOOLS.filter((t) => !t.escribe) : []), ...(operar.length ? OPERADOR_TOOLS : [])];
  const extra = (publicar.length ? instruccionesDePublicar(publicar, operar.length > 0) : "") + (operar.length ? instruccionesDeOperar(operar, tope, topes) : "");
  const reply = await handleMcpBody(body, tools, ctx, extra);
  // Registro mínimo: quién, qué pidió y cuánto tardó. Nunca la clave ni los datos.
  console.info(`[mcp] ${acceso.quien} ${metodos(body)} ${Date.now() - started}ms`);
  if (acceso.keyId != null) await touchMcpKey(acceso.keyId);
  if (reply === null) return new Response(null, { status: 202, headers: NO_STORE });
  return json(reply);
}

/** GET/DELETE: este servidor no abre un canal de eventos ni guarda sesiones. */
export function mcpMethodNotAllowed(): Response {
  return json({ error: "El conector MCP de Kairo se usa con POST (JSON-RPC 2.0)." }, 405, { Allow: "POST" });
}
