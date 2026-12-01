// Cliente de la API de iComfly: lecturas y creación manual con líneas de
// catálogo. Multi-tienda: cada llamada recibe la tienda explícitamente.
//
// Autenticacion: si ICOMFLY_TOKEN esta definido se usa directo; si no, se hace
// login con ICOMFLY_EMAIL/ICOMFLY_PASSWORD (POST /auth/login) y se cachea el
// token en memoria. (Mismo flujo que scripts/icomfly-probe.mjs.)

import { esDeLaTiendaIcomfly } from "./icomfly-tienda";
import type { AttributionActor, NormalizedIcomflyOrder } from "./dispatch";
import {
  DEFAULT_FINANCE_STORE_CODE,
  DEFAULT_FINANCE_STORE_ID,
  FINANCE_STORES,
  getFinanceStore,
  getFinanceStoreById,
  type FinanceStoreCode,
  type FinanceStorePublic,
} from "./store-config";

const BASE = process.env.ICOMFLY_BASE || "https://api.icomfly.com/api";

// Token de login cacheado por credencial (ver credencialIcomfly).
const cachedTokens = new Map<string, { token: string; expiresAt: number }>();

const ICOMFLY_STORE_ENV_BY_CODE: Record<FinanceStoreCode, string[]> = {
  "mireva-cr": ["ICOMFLY_CR_STORE_ID", "ICOMFLY_STORE_ID"],
  "mireva-hn": ["ICOMFLY_HN_STORE_ID"],
  // El Salvador: sin valor por defecto (es 3988). Sin esta variable y su clave
  // propia la tienda queda apagada (ver icomflyConfigurado).
  "mireva-sv": ["ICOMFLY_SV_STORE_ID"],
};

export function defaultStoreId(): number {
  const raw = process.env.ICOMFLY_STORE_ID;
  return raw && !Number.isNaN(Number(raw)) ? Number(raw) : 71;
}

export interface IcomflyStoreContext {
  store: FinanceStorePublic;
  externalStoreId: number;
}

function numeroDeTiendaEnEnv(storeCode: FinanceStoreCode, env: Record<string, string | undefined>): number | null {
  const envNames = ICOMFLY_STORE_ENV_BY_CODE[storeCode] ?? [];
  for (const envName of envNames) {
    const raw = env[envName]?.trim();
    if (raw && /^[1-9]\d*$/.test(raw)) return Number(raw);
  }
  if (storeCode === DEFAULT_FINANCE_STORE_CODE) return defaultStoreId();
  return null;
}

/**
 * Numero de la tienda en iComfly, o null si la tienda no esta configurada en
 * este entorno. Una tienda que exige clave propia (El Salvador) sin esa clave
 * tambien da null: asi los crons la saltan y nada la consulta con la clave
 * compartida, que "ve" otra tienda.
 */
export function getIcomflyExternalStoreId(
  storeCode: FinanceStoreCode,
  env: Record<string, string | undefined> = process.env
): number | null {
  const numero = numeroDeTiendaEnEnv(storeCode, env);
  if (numero == null) return null;
  if (ICOMFLY_CREDENCIAL_PROPIA_OBLIGATORIA.has(storeCode) && !credencialPropia(storeCode, env)) return null;
  return numero;
}

/** Nombres (nunca valores) de las variables que le faltan a la tienda para usar iComfly. */
export function faltanEnvIcomfly(
  storeCode: FinanceStoreCode,
  env: Record<string, string | undefined> = process.env
): string[] {
  const faltan: string[] = [];
  if (numeroDeTiendaEnEnv(storeCode, env) == null) faltan.push(ICOMFLY_STORE_ENV_BY_CODE[storeCode]?.[0] ?? "ICOMFLY_STORE_ID");
  const propia = ICOMFLY_CRED_ENV_BY_CODE[storeCode];
  if (propia && ICOMFLY_CREDENCIAL_PROPIA_OBLIGATORIA.has(storeCode) && !credencialPropia(storeCode, env)) {
    faltan.push(`${propia.token} (o ${propia.email} + ${propia.password})`);
  }
  return faltan;
}

/** La tienda tiene iComfly configurado en este entorno (numero y, si la exige, clave propia). */
export function icomflyConfigurado(
  storeCode: FinanceStoreCode,
  env: Record<string, string | undefined> = process.env
): boolean {
  return getIcomflyExternalStoreId(storeCode, env) != null;
}

export function resolveIcomflyStoreContext(opts: {
  store?: string | null;
  storeId?: number | null;
  externalStoreId?: number | null;
} = {}): IcomflyStoreContext {
  let store: FinanceStorePublic;
  if (opts.storeId != null) {
    const internalStore = getFinanceStoreById(opts.storeId);
    const externalStore = FINANCE_STORES.find(
      (candidate) => getIcomflyExternalStoreId(candidate.code) === opts.storeId
    );
    const resolvedStore = internalStore ?? externalStore;
    if (!resolvedStore) {
      throw new Error(
        `Tienda iComfly no reconocida para store_id=${opts.storeId}. Envia store=${FINANCE_STORES.map((s) => s.code).join(", store=")}.`
      );
    }
    store = resolvedStore;
  } else {
    store = getFinanceStore(opts.store ?? DEFAULT_FINANCE_STORE_CODE);
  }
  const externalStoreId = opts.externalStoreId ?? getIcomflyExternalStoreId(store.code);
  if (externalStoreId == null) {
    const faltan = faltanEnvIcomfly(store.code);
    const expectedEnv = faltan.length ? faltan.join(" y ") : ICOMFLY_STORE_ENV_BY_CODE[store.code]?.[0] ?? "ICOMFLY_STORE_ID";
    throw new Error(`iComfly no configurado para ${store.label}: define ${expectedEnv}.`);
  }
  return { store, externalStoreId };
}

/**
 * La tienda esta encendida en este entorno: las de siempre, si; una que
 * requiereActivacion (El Salvador), solo con su iComfly configurado.
 */
export function tiendaActiva(
  store: Pick<FinanceStorePublic, "code" | "requiereActivacion">,
  env: Record<string, string | undefined> = process.env
): boolean {
  return !store.requiereActivacion || icomflyConfigurado(store.code, env);
}

/** Tiendas encendidas, para crons y listas del servidor que recorren todas. */
export function tiendasActivas(env: Record<string, string | undefined> = process.env): FinanceStorePublic[] {
  return FINANCE_STORES.filter((store) => tiendaActiva(store, env));
}

export function listConfiguredIcomflyStoreContexts(): IcomflyStoreContext[] {
  return FINANCE_STORES.flatMap((store) => {
    const externalStoreId = getIcomflyExternalStoreId(store.code);
    return externalStoreId == null ? [] : [{ store, externalStoreId }];
  });
}

// Credenciales POR TIENDA. Cada tienda de iComfly puede tener su propia clave:
// una clave que solo "ve" una tienda contesta con esa aunque se pida otra (asi
// Honduras recibio los pedidos de Costa Rica desde julio). Orden: la clave de
// la tienda, su correo y contrasena, y si no hay, las compartidas de siempre.
const ICOMFLY_CRED_ENV_BY_CODE: Record<FinanceStoreCode, { token: string; email: string; password: string }> = {
  "mireva-cr": { token: "ICOMFLY_CR_TOKEN", email: "ICOMFLY_CR_EMAIL", password: "ICOMFLY_CR_PASSWORD" },
  "mireva-hn": { token: "ICOMFLY_HN_TOKEN", email: "ICOMFLY_HN_EMAIL", password: "ICOMFLY_HN_PASSWORD" },
  "mireva-sv": { token: "ICOMFLY_SV_TOKEN", email: "ICOMFLY_SV_EMAIL", password: "ICOMFLY_SV_PASSWORD" },
};

/**
 * Tiendas que SOLO usan su clave propia, nunca la compartida (ICOMFLY_TOKEN /
 * ICOMFLY_EMAIL): la compartida no "ve" El Salvador y contestaria con los
 * pedidos de otra tienda. Sin clave propia la tienda queda sin configurar.
 */
export const ICOMFLY_CREDENCIAL_PROPIA_OBLIGATORIA: ReadonlySet<FinanceStoreCode> = new Set<FinanceStoreCode>(["mireva-sv"]);

function credencialPropia(
  storeCode: FinanceStoreCode,
  env: Record<string, string | undefined>
): CredencialIcomfly | null {
  const propia = ICOMFLY_CRED_ENV_BY_CODE[storeCode];
  if (!propia) return null;
  if (env[propia.token]) return { origen: propia.token, token: env[propia.token] };
  if (env[propia.email] && env[propia.password]) {
    return { origen: propia.email, email: env[propia.email], password: env[propia.password] };
  }
  return null;
}

export interface CredencialIcomfly {
  /** Nombre de la variable de entorno que se usa: para errores, nunca el valor. */
  origen: string;
  token?: string;
  email?: string;
  password?: string;
}

export function credencialIcomfly(
  storeCode: FinanceStoreCode,
  env: Record<string, string | undefined> = process.env
): CredencialIcomfly {
  const propia = credencialPropia(storeCode, env);
  if (propia) return propia;
  // Sin clave propia, una tienda que la exige no cae en la compartida: queda
  // sin credencial y getToken lo dice con el nombre de la variable.
  if (ICOMFLY_CREDENCIAL_PROPIA_OBLIGATORIA.has(storeCode)) {
    return { origen: ICOMFLY_CRED_ENV_BY_CODE[storeCode]?.token ?? "ICOMFLY_TOKEN" };
  }
  if (env.ICOMFLY_TOKEN) return { origen: "ICOMFLY_TOKEN", token: env.ICOMFLY_TOKEN };
  return { origen: "ICOMFLY_EMAIL", email: env.ICOMFLY_EMAIL, password: env.ICOMFLY_PASSWORD };
}

function codigoDeTienda(storeId: number | undefined): FinanceStoreCode {
  return (storeId != null ? getFinanceStoreById(storeId)?.code : undefined) ?? DEFAULT_FINANCE_STORE_CODE;
}

async function getToken(storeCode: FinanceStoreCode): Promise<string> {
  const cred = credencialIcomfly(storeCode);
  if (cred.token) return cred.token;
  const cached = cachedTokens.get(cred.origen);
  if (cached && cached.expiresAt > Date.now()) return cached.token;

  const { email, password } = cred;
  if (!email || !password) {
    if (ICOMFLY_CREDENCIAL_PROPIA_OBLIGATORIA.has(storeCode)) {
      const propia = ICOMFLY_CRED_ENV_BY_CODE[storeCode];
      throw new Error(`iComfly no configurado para ${getFinanceStore(storeCode).label}: define ${propia.token} o ${propia.email} + ${propia.password}.`);
    }
    throw new Error("iComfly no configurado: define ICOMFLY_TOKEN o ICOMFLY_EMAIL + ICOMFLY_PASSWORD.");
  }
  const res = await fetch(`${BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`iComfly login error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const data = (body.data as Record<string, unknown>) ?? {};
  const token =
    (body.token as string) ||
    (body.accessToken as string) ||
    (body.access_token as string) ||
    (body.jwt as string) ||
    (data.token as string) ||
    (data.accessToken as string);
  if (!token) throw new Error("iComfly login: no se encontro token en la respuesta.");
  // Cache conservador (50 min); el token real suele durar mas.
  cachedTokens.set(cred.origen, { token, expiresAt: Date.now() + 50 * 60 * 1000 });
  return token;
}

async function icomflyFetch(path: string, storeCode: FinanceStoreCode, timeoutMs = 15000): Promise<unknown> {
  const token = await getToken(storeCode);
  const res = await fetch(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401) {
    // Token expirado: invalida cache y reintenta una vez.
    cachedTokens.delete(credencialIcomfly(storeCode).origen);
    const retryToken = await getToken(storeCode);
    const retry = await fetch(`${BASE}${path}`, {
      headers: { Authorization: `Bearer ${retryToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!retry.ok) throw new Error(`iComfly API error ${retry.status}: ${(await retry.text()).slice(0, 200)}`);
    return retry.json();
  }
  if (!res.ok) throw new Error(`iComfly API error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// Extrae el array de pedidos sin importar la forma de la respuesta.
function extractArray(body: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
  const b = (body ?? {}) as Record<string, unknown>;
  const arr = b.data ?? b.orders ?? b.results ?? b.items;
  return Array.isArray(arr) ? (arr as Array<Record<string, unknown>>) : [];
}

export interface IcomflyOrdersPage {
  orders: NormalizedIcomflyOrder[];
  raw: Array<Record<string, unknown>>;
  hasMore: boolean;
}

/**
 * El pedido tal como esta AHORA en iComfly (solo el detalle, sin completar las
 * lineas): para leer notas y etiquetas al abrir la ficha. Rechaza el de otra tienda.
 */
export async function getIcomflyOrderDetalle(
  store: FinanceStoreCode,
  id: string,
  timeoutMs = 4000
): Promise<Record<string, unknown>> {
  if (!/^[1-9]\d*$/.test(id)) throw new Error("ID de pedido inválido.");
  const result = (await icomflyFetch(`/orders/${id}`, store, timeoutMs)) as Record<string, unknown>;
  const order = (result.data ?? result) as Record<string, unknown>;
  if (String(order.id) !== id || !esDeLaTiendaIcomfly(order.store_id, getIcomflyExternalStoreId(store))) {
    throw new Error("El pedido no pertenece a esta tienda.");
  }
  return order;
}

/**
 * Anuncio de Meta que inició el chat de WhatsApp del pedido (Click-to-WhatsApp):
 * GET /orders/{id}/whatsapp-ad-origin. Devuelve el status y el cuerpo sin
 * interpretar (lib/icomfly-whatsapp-ad.ts lo lee) y nunca lanza por un status
 * no-2xx: el cron lo cuenta como error. El token va solo en la cabecera; el
 * cuerpo de un error no se devuelve (podría traer datos del pedido).
 */
export async function getIcomflyWhatsappAdOrigin(
  storeCode: FinanceStoreCode,
  id: string,
  timeoutMs = 8000
): Promise<{ status: number; body: unknown }> {
  if (!/^[1-9]\d*$/.test(id)) throw new Error("ID de pedido inválido.");
  const storeId = getIcomflyExternalStoreId(storeCode);
  if (storeId == null) throw new Error("iComfly no configurado para la tienda.");
  const pedir = async (token: string) =>
    fetch(`${BASE}/orders/${id}/whatsapp-ad-origin`, {
      headers: { Authorization: `Bearer ${token}`, "X-Active-Store-Ids": String(storeId) },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  let res = await pedir(await getToken(storeCode));
  if (res.status === 401) {
    cachedTokens.delete(credencialIcomfly(storeCode).origen);
    res = await pedir(await getToken(storeCode));
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, body: null };
  }
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** Read the exact internal ID independently and reject another store's order. */
export async function getIcomflyOrder(store: FinanceStoreCode, id: string): Promise<Record<string, unknown>> {
  if (!/^[1-9]\d*$/.test(id)) throw new Error("ID de pedido inválido.");
  const result = await icomflyFetch(`/orders/${id}`, store) as Record<string, unknown>;
  const order = (result.data ?? result) as Record<string, unknown>;
  if (String(order.id) !== id || !esDeLaTiendaIcomfly(order.store_id, getIcomflyExternalStoreId(store))) {
    throw new Error("El pedido no pertenece a esta tienda.");
  }
  if (Array.isArray(order.items) && order.items.length > 0) return order;
  // The detail endpoint can omit the joined catalog lines. Read the complete
  // current order from the same live listing used by sync, never stale cache.
  for (let page = 1; page <= 20; page++) {
    const result = await listOrdersWithAttribution({
      storeId: getFinanceStore(store).id, externalStoreId: getIcomflyExternalStoreId(store)!, page, limit: 100,
    });
    const found = result.raw.find(row => String(row.id) === id && esDeLaTiendaIcomfly(row.store_id, getIcomflyExternalStoreId(store)));
    if (found && Array.isArray(found.items) && found.items.length > 0) return found;
    if (found || !result.hasMore) break;
  }
  throw new Error("iComfly no devolvió las líneas completas de este pedido en su listado. Actualiza la gestión y vuelve a intentarlo.");
}

export async function getIcomflyCatalogProduct(storeCode: FinanceStoreCode, productId: number) {
  if (!Number.isSafeInteger(productId) || productId <= 0) throw new Error("Producto inválido.");
  const response = await icomflyFetch(`/products/${productId}`, storeCode) as Record<string, unknown>;
  const product = (response.data ?? response) as import("./icomfly-manual-order").IcomflyCatalogProduct;
  if (Number(product.id) !== productId || !esDeLaTiendaIcomfly(product.store_id, getIcomflyExternalStoreId(storeCode))) {
    throw new Error("El producto no pertenece a esta tienda.");
  }
  return product;
}

/** Creación nativa: un único POST. Nunca reintentar una escritura tras timeout. */
export async function createManualIcomflyOrder(storeCode: FinanceStoreCode, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const storeId = getIcomflyExternalStoreId(storeCode);
  if (storeId == null || Number(payload.store_id) !== storeId) throw new Error("La tienda del pedido no corresponde al conector.");
  const token = await getToken(storeCode);
  const response = await fetch(`${BASE}/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Active-Store-Ids": String(storeId) },
    body: JSON.stringify(payload), cache: "no-store", signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`iComfly rechazó la creación del pedido (HTTP ${response.status}).`);
  const result = await response.json() as Record<string, unknown>;
  if (result.success === false) throw new Error("iComfly no confirmó la creación del pedido.");
  return (result.data ?? result) as Record<string, unknown>;
}

export async function listOrdersWithAttribution(opts: {
  storeId?: number;
  externalStoreId?: number;
  page?: number;
  limit?: number;
}): Promise<IcomflyOrdersPage> {
  const storeId = opts.storeId ?? DEFAULT_FINANCE_STORE_ID;
  const externalStoreId = opts.externalStoreId ?? defaultStoreId();
  const page = opts.page ?? 1;
  const limit = opts.limit ?? 100;
  const params = new URLSearchParams({
    store_id: String(externalStoreId),
    withAttribution: "1",
    withAdOrigin: "1",
    page: String(page),
    limit: String(limit),
  });
  const body = await icomflyFetch(`/orders?${params.toString()}`, codigoDeTienda(opts.storeId));
  const raw = extractArray(body);
  const orders = raw.map((r) => normalizeIcomflyOrder(r, storeId));
  // Si vino una pagina llena, asumimos que puede haber mas.
  const hasMore = raw.length >= limit;
  return { orders, raw, hasMore };
}

export interface IcomflyAgent {
  userId: number;
  name: string;
  email: string;
  metrics: Record<string, unknown>;
}

export async function listAgents(opts: {
  storeId?: number;
  externalStoreId?: number;
  from?: string;
  to?: string;
}): Promise<IcomflyAgent[]> {
  const externalStoreId = opts.externalStoreId ?? defaultStoreId();
  const params = new URLSearchParams({ store_id: String(externalStoreId) });
  if (opts.from) params.set("from", opts.from);
  if (opts.to) params.set("to", opts.to);
  const body = await icomflyFetch(`/metrics/agents?${params.toString()}`, codigoDeTienda(opts.storeId));
  const raw = extractArray(body);
  return raw
    .map((r) => {
      const userId = pickNumber(r, ["user_id", "userId", "id", "agent_id"]);
      return {
        userId: userId ?? 0,
        name: pickString(r, ["name", "nombre", "full_name", "user_name"]),
        email: pickString(r, ["email", "correo", "mail"]),
        metrics: r,
      };
    })
    .filter((a) => a.userId > 0);
}

// ─── Normalizacion tolerante de un pedido de iComfly ─────────────────────────

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (v != null && v !== "") return String(v);
  }
  return "";
}

function pickNumber(obj: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (v != null && v !== "" && !Number.isNaN(Number(v))) return Number(v);
  }
  return null;
}

function pickRaw(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] != null) return obj[k];
  }
  return null;
}

function parseActor(raw: unknown): AttributionActor | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const name = pickString(o, ["name", "nombre", "full_name", "user_name", "usuario"]);
  const email = pickString(o, ["email", "correo", "mail"]);
  const userId = pickNumber(o, ["user_id", "userId", "id", "agent_id"]);
  const at = pickString(o, ["at", "date", "fecha", "created_at", "createdAt", "timestamp"]) || null;
  if (!name && !email && userId == null) return undefined;
  return { userId, name, email, at };
}

export function normalizeIcomflyOrder(
  raw: Record<string, unknown>,
  storeId: number
): NormalizedIcomflyOrder {
  const attrRaw = (pickRaw(raw, ["atribucion", "attribution"]) ?? {}) as Record<string, unknown>;
  const attribution: NormalizedIcomflyOrder["attribution"] = {};
  for (const key of ["creo", "confirmo", "genero_guia", "envio", "cancelo"] as const) {
    const actor = parseActor(attrRaw[key]);
    if (actor) attribution[key] = actor;
  }

  return {
    storeId,
    icomflyOrderId: pickString(raw, ["id", "_id", "orderId", "uuid", "order_id"]),
    orderNumber: pickString(raw, ["order_number", "numero", "number", "code", "codigo", "reference"]),
    shopifyDisplayNumber: pickString(raw, ["shopify_display_number", "shopify_order_name", "shopify_name", "store_order_number", "external_number"]),
    status: pickString(raw, ["status", "estado", "order_status", "state"]),
    carrierName: pickString(raw, ["carrier", "courier", "transportadora", "carrier_name", "shipping_carrier"]),
    trackingNumber: pickString(raw, ["tracking_number", "tracking", "guia", "guide", "waybill", "guide_number"]),
    shippedAt: pickString(raw, ["shipped_at", "fecha_envio", "sent_at", "dispatched_at"]) || null,
    createdAt: pickString(raw, ["created_at", "createdAt", "fecha", "fecha_creacion", "date"]) || null,
    attribution,
    cancelledAt: pickString(raw, ["cancelled_at", "canceled_at"]) || null,
    cancellationReason: pickString(raw, ["cancellation_reason", "cancel_reason"]).trim() || null,
  };
}
