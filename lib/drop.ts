// Drop (app.soydrop.com, de Boxful): la API oficial de integraciones, solo
// lectura (02/12/2026). Mireva El Salvador sube sus pedidos a Drop desde
// iComfly (con esta misma clave) y Drop los despacha con Forza (guías FD…).
// Kairo lee de Drop el estado del pedido, la guía, los costos y el stock del
// catálogo. NUNCA llama a los endpoints que escriben (crear o cancelar
// pedidos): Drop es de iComfly y del equipo.
//
// Este módulo es puro salvo `fetch`: firma, cliente y normalización. Lo que
// toca la base vive en lib/drop-db.ts. Se prueba en tests/drop.test.ts.
//
// FIRMA (HMAC-SHA256, docs.soydrop.com): cinco campos unidos por "\n":
//   MÉTODO, /ruta?query-canónica, timestamp (segundos), nonce, sha256(cuerpo)
// La query canónica codifica claves y valores (RFC 3986), ordena por clave
// codificada (empate: valor codificado) y repite la clave en las listas
// (ids=a&ids=b, nunca ids[]). Se manda exactamente la query que se firma.
//
// Por tienda: cada tienda con Drop tiene su prefijo de variables
// (DROP_SV_KEY_ID, DROP_SV_SECRET y opcional DROP_SV_API_URL). Honduras se
// suma agregando "mireva-hn": "DROP_HN" a DROP_ENV_PREFIX. Sin las dos
// variables la tienda queda apagada para Drop: el cron y las pantallas la
// saltan sin error. El secreto nunca se escribe en logs ni respuestas.

import { createHash, createHmac, randomUUID } from "node:crypto";
import type { ItemInventario } from "./inventario";
import { FINANCE_STORES, type FinanceStoreCode, type FinanceStorePublic } from "./store-config";

export const DROP_API_URL = "https://api.soydrop.com";
export const DROP_API_PREFIX = "/integrations/v1";
/** sha256 del cuerpo vacío (todas las lecturas son GET sin cuerpo). */
export const EMPTY_BODY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/** Tope de la API por página. */
export const DROP_MAX_LIMIT = 100;
const TIMEOUT_MS = 10_000;

// ─── Configuración por tienda ────────────────────────────────────────────────

/** Tiendas que despachan por Drop y el prefijo de sus variables. */
export const DROP_ENV_PREFIX: Partial<Record<FinanceStoreCode, string>> = {
  "mireva-sv": "DROP_SV",
};

export interface DropConfig {
  keyId: string;
  secret: string;
  baseUrl: string;
}

type Env = Record<string, string | undefined>;

/** La tienda despacha por Drop (tenga o no las variables puestas). */
export function tieneDrop(code: string | null | undefined): boolean {
  return Boolean(code && DROP_ENV_PREFIX[code as FinanceStoreCode]);
}

/** Credenciales de Drop de la tienda, o null si falta alguna variable. */
export function dropConfig(code: string | null | undefined, env: Env = process.env): DropConfig | null {
  const prefix = code ? DROP_ENV_PREFIX[code as FinanceStoreCode] : undefined;
  if (!prefix) return null;
  const keyId = env[`${prefix}_KEY_ID`]?.trim();
  const secret = env[`${prefix}_SECRET`]?.trim();
  if (!keyId || !secret) return null;
  const override = env[`${prefix}_API_URL`]?.trim();
  // Solo https: una URL rara en la variable no puede mandar la firma a otro lado en claro.
  const baseUrl = override && /^https:\/\/[^\s/]+/i.test(override) ? override.replace(/\/+$/, "") : DROP_API_URL;
  return { keyId, secret, baseUrl };
}

export function dropConfigurado(code: string | null | undefined, env: Env = process.env): boolean {
  return dropConfig(code, env) !== null;
}

/** Nombres de las variables que faltan (para mensajes; nunca valores). */
export function faltanEnvDrop(code: string | null | undefined, env: Env = process.env): string[] {
  const prefix = code ? DROP_ENV_PREFIX[code as FinanceStoreCode] : undefined;
  if (!prefix) return [];
  return [`${prefix}_KEY_ID`, `${prefix}_SECRET`].filter((name) => !env[name]?.trim());
}

/** Tiendas con Drop configurado en este entorno. */
export function tiendasConDrop(env: Env = process.env): FinanceStorePublic[] {
  return FINANCE_STORES.filter((s) => dropConfigurado(s.code, env));
}

// ─── Firma ───────────────────────────────────────────────────────────────────

export type QueryValue = string | number | boolean | null | undefined | Array<string | number | boolean>;
export type QueryParams = Record<string, QueryValue>;

/** Codificación RFC 3986: encodeURIComponent más !'()* (que deja sin codificar). */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Query canónica: pares codificados, ordenados por clave y valor codificados
 * (orden de bytes, no de idioma), listas como claves repetidas. Los valores
 * null/undefined no viajan. Sin pares, "".
 */
export function canonicalQuery(params: QueryParams = {}): string {
  const pairs: Array<[string, string]> = [];
  for (const [key, raw] of Object.entries(params)) {
    const values = Array.isArray(raw) ? raw : [raw];
    for (const v of values) {
      if (v === null || v === undefined) continue;
      pairs.push([percentEncode(key), percentEncode(String(v))]);
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  pairs.sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]));
  return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

export function sha256Hex(body: string | Uint8Array = ""): string {
  return createHash("sha256").update(body).digest("hex");
}

/** "/integrations/v1/ping" o "/integrations/v1/orders?limit=1&page=1" (sin "?" si no hay query). */
export function pathWithQuery(path: string, query: string): string {
  return query ? `${path}?${query}` : path;
}

export function canonicalString(input: {
  method: string;
  path: string;
  query?: string;
  timestamp: number | string;
  nonce: string;
  body?: string;
}): string {
  return [
    input.method.toUpperCase(),
    pathWithQuery(input.path, input.query ?? ""),
    String(input.timestamp),
    input.nonce,
    input.body ? sha256Hex(input.body) : EMPTY_BODY_SHA256,
  ].join("\n");
}

/** hex en minúsculas de HMAC_SHA256(secreto, canónica). */
export function signCanonical(secret: string, canonical: string): string {
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

/** Nonce de 8 a 128 caracteres [A-Za-z0-9_.-]: un UUID sirve. */
export function nuevoNonce(): string {
  return randomUUID();
}

export function dropAuthHeaders(input: {
  keyId: string;
  secret: string;
  method: string;
  path: string;
  query?: string;
  body?: string;
  timestamp?: number;
  nonce?: string;
}): Record<string, string> {
  const timestamp = input.timestamp ?? Math.floor(Date.now() / 1000);
  const nonce = input.nonce ?? nuevoNonce();
  const canonical = canonicalString({ ...input, timestamp, nonce });
  return {
    "X-Drop-Key": input.keyId,
    "X-Drop-Timestamp": String(timestamp),
    "X-Drop-Nonce": nonce,
    "X-Drop-Signature": signCanonical(input.secret, canonical),
  };
}

// ─── Cliente (solo GET) ──────────────────────────────────────────────────────

export class DropApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Código de error de Drop (INVALID_SIGNATURE, IP_NOT_ALLOWED…), si lo trae. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "DropApiError";
  }
}

export interface DropDeps {
  fetcher?: typeof fetch;
  timeoutMs?: number;
  /** Segundos unix (para pruebas). */
  now?: () => number;
  nonce?: () => string;
}

function codigoDeError(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const o = body as Record<string, unknown>;
  const inner = o.error && typeof o.error === "object" ? (o.error as Record<string, unknown>) : null;
  const code = inner?.code ?? o.code ?? (typeof o.error === "string" ? o.error : null);
  return typeof code === "string" && /^[A-Z0-9_]{2,60}$/.test(code) ? code : null;
}

/**
 * GET firmado a /integrations/v1{ruta}. Lanza DropApiError con el estado HTTP
 * y el código de Drop (sin el cuerpo: puede traer datos de clientes).
 */
export async function dropGet<T = unknown>(
  config: DropConfig,
  ruta: string,
  query: QueryParams = {},
  deps: DropDeps = {},
): Promise<T> {
  const path = `${DROP_API_PREFIX}${ruta.startsWith("/") ? ruta : `/${ruta}`}`;
  const q = canonicalQuery(query);
  const headers = dropAuthHeaders({
    keyId: config.keyId,
    secret: config.secret,
    method: "GET",
    path,
    query: q,
    timestamp: deps.now ? deps.now() : undefined,
    nonce: deps.nonce ? deps.nonce() : undefined,
  });
  const fetcher = deps.fetcher ?? fetch;
  let res: Response;
  try {
    res = await fetcher(`${config.baseUrl}${pathWithQuery(path, q)}`, {
      method: "GET",
      headers: { ...headers, Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new DropApiError(timeout ? "Drop no respondió a tiempo." : "No se pudo conectar con Drop.", 0);
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const code = codigoDeError(body);
    const motivo =
      res.status === 401 ? "Drop rechazó la firma o la clave (401)"
      : res.status === 403 ? "Drop no permite esta conexión (403)"
      : res.status === 429 ? "Drop pidió esperar (429)"
      : `Drop respondió ${res.status}`;
    throw new DropApiError(code ? `${motivo}: ${code}.` : `${motivo}.`, res.status, code);
  }
  return body as T;
}

// ─── Forma de los datos (tolerante: campos nuevos se ignoran) ────────────────

const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const textoONull = (v: unknown): string | null => texto(v) || null;
const numeroONull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
const fechaONull = (v: unknown): string | null => {
  const t = texto(v);
  if (!t) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const objeto = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export interface DropOrder {
  id: string;
  /** Número visible en Drop ("DRP-10482"). */
  orderNumber: string | null;
  /** El id que mandó quien creó el pedido (iComfly). */
  externalOrderId: string | null;
  /** Vocabulario público (registered_in_courier, delivered…); uno desconocido se guarda tal cual. */
  status: string;
  /** Texto para mostrar (puede cambiar). */
  statusLabel: string | null;
  shipmentNumber: string | null;
  trackingUrl: string | null;
  courierName: string | null;
  cod: boolean | null;
  codAmount: number | null;
  shippingCost: number | null;
  codCommissionAmount: number | null;
  /** Fracción (0.03 = 3 %). */
  codCommissionPercentage: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  /** El pedido tal como vino (para `drop_orders.raw`). */
  raw: Record<string, unknown>;
}

export function normalizeDropOrder(raw: unknown): DropOrder | null {
  const o = objeto(raw);
  if (!o) return null;
  const id = texto(o.id ?? o._id);
  if (!id) return null;
  const courier = objeto(o.courier);
  const courierName = courier ? texto(courier.name ?? courier.label ?? courier.code) : texto(o.courier);
  const commission =
    numeroONull(o.codCommissionAmount) ?? numeroONull(o.estimatedCodCommissionAmount);
  return {
    id,
    orderNumber: textoONull(o.orderNumber),
    externalOrderId: textoONull(o.externalOrderId),
    status: texto(o.status).toLowerCase(),
    statusLabel: textoONull(o.statusLabel),
    shipmentNumber: textoONull(o.shipmentNumber),
    trackingUrl: urlSegura(o.trackingUrl),
    courierName: courierName || null,
    cod: typeof o.cod === "boolean" ? o.cod : null,
    codAmount: numeroONull(o.codAmount),
    shippingCost: numeroONull(o.shippingCost),
    codCommissionAmount: commission,
    codCommissionPercentage: numeroONull(o.codCommissionPercentage),
    createdAt: fechaONull(o.createdAt),
    updatedAt: fechaONull(o.updatedAt),
    raw: o,
  };
}

/** Solo enlaces http(s): la URL se pinta como link en la pantalla. */
function urlSegura(v: unknown): string | null {
  const t = texto(v);
  return /^https?:\/\/\S+$/i.test(t) ? t : null;
}

export interface DropProduct {
  id: string;
  name: string;
  sku: string | null;
  imageUrl: string | null;
  /** Precio de venta del dropshipper. */
  price: number | null;
  /** Costo por unidad del dropshipper. */
  cost: number | null;
  suggestedPrice: number | null;
  currency: string | null;
  /** Unidades disponibles; null = Drop no lo dijo. */
  stock: number | null;
  isInStock: boolean | null;
  active: boolean | null;
  variants: number;
}

export function normalizeDropProduct(raw: unknown): DropProduct | null {
  const o = objeto(raw);
  if (!o) return null;
  const id = texto(o.id ?? o.catalogId ?? o._id);
  if (!id) return null;
  const stock = objeto(o.stock);
  const currency = objeto(o.currency);
  const images = Array.isArray(o.images) ? o.images : [];
  return {
    id,
    name: texto(o.name) || id,
    sku: textoONull(o.sku),
    imageUrl: urlSegura(o.imageUrl) ?? urlSegura(images[0]),
    price: numeroONull(o.price),
    cost: numeroONull(o.cost),
    suggestedPrice: numeroONull(o.suggestedPrice),
    currency: currency ? textoONull(currency.symbol ?? currency.name) : textoONull(o.currency),
    stock: stock ? numeroONull(stock.quantity) : numeroONull(o.stock),
    isInStock: stock && typeof stock.isInStock === "boolean" ? stock.isInStock : typeof o.isInStock === "boolean" ? o.isInStock : null,
    active: typeof o.active === "boolean" ? o.active : null,
    variants: Array.isArray(o.variants) ? o.variants.length : 0,
  };
}

export interface DropPage<T> {
  data: T[];
  /** Hay otra página después de esta. */
  hasMore: boolean;
  total: number | null;
}

/**
 * Lee `{ data, meta }` sin depender de los nombres exactos de la paginación:
 * totalPages / pages / hasNextPage / total; si no dice nada, una página llena
 * significa que puede haber otra.
 */
export function readPage<T>(
  body: unknown,
  page: number,
  limit: number,
  normalize: (raw: unknown) => T | null,
): DropPage<T> {
  const o = objeto(body);
  const rawList = Array.isArray(body) ? body : Array.isArray(o?.data) ? (o!.data as unknown[]) : [];
  const data = rawList.map(normalize).filter((x): x is T => x !== null);
  const meta = objeto(o?.meta) ?? objeto(o?.pagination) ?? {};
  const total = numeroONull(meta.total ?? meta.totalItems ?? meta.count);
  const totalPages = numeroONull(meta.totalPages ?? meta.pages ?? meta.lastPage);
  let hasMore: boolean;
  if (typeof meta.hasNextPage === "boolean") hasMore = meta.hasNextPage;
  else if (typeof meta.hasNext === "boolean") hasMore = meta.hasNext;
  else if (totalPages !== null) hasMore = page < totalPages;
  else if (total !== null) hasMore = page * limit < total;
  else hasMore = rawList.length >= limit;
  // Una página vacía nunca promete otra (evita vueltas infinitas).
  if (!rawList.length) hasMore = false;
  return { data, hasMore, total };
}

export async function dropPing(config: DropConfig, deps: DropDeps = {}): Promise<Record<string, unknown>> {
  const body = await dropGet<unknown>(config, "/ping", {}, deps);
  return objeto(body) ?? {};
}

export async function listDropOrdersPage(
  config: DropConfig,
  opts: { page: number; limit?: number; updatedSince?: string | null; status?: string | null },
  deps: DropDeps = {},
): Promise<DropPage<DropOrder>> {
  const limit = Math.min(DROP_MAX_LIMIT, Math.max(1, opts.limit ?? DROP_MAX_LIMIT));
  const body = await dropGet<unknown>(
    config,
    "/orders",
    { page: opts.page, limit, updatedSince: opts.updatedSince ?? undefined, status: opts.status ?? undefined },
    deps,
  );
  return readPage(body, opts.page, limit, normalizeDropOrder);
}

export async function listDropProductsPage(
  config: DropConfig,
  opts: { page: number; limit?: number; active?: boolean; search?: string },
  deps: DropDeps = {},
): Promise<DropPage<DropProduct>> {
  const limit = Math.min(DROP_MAX_LIMIT, Math.max(1, opts.limit ?? DROP_MAX_LIMIT));
  const body = await dropGet<unknown>(
    config,
    "/products",
    { page: opts.page, limit, active: opts.active, search: opts.search || undefined },
    deps,
  );
  return readPage(body, opts.page, limit, normalizeDropProduct);
}

/** El catálogo activo entero, hasta `maxPages` páginas de 100. */
export async function listAllDropProducts(
  config: DropConfig,
  opts: { maxPages?: number; deadline?: number } = {},
  deps: DropDeps = {},
): Promise<{ products: DropProduct[]; complete: boolean }> {
  const maxPages = opts.maxPages ?? 10;
  const products: DropProduct[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    if (opts.deadline && Date.now() >= opts.deadline) return { products, complete: false };
    const res = await listDropProductsPage(config, { page, active: true }, deps);
    products.push(...res.data);
    if (!res.hasMore) return { products, complete: true };
  }
  return { products, complete: false };
}

// ─── Inventario ──────────────────────────────────────────────────────────────

/**
 * El catálogo de Drop como filas de la pantalla Inventario: lo disponible es
 * el stock de Drop (no hay reservado ni en camino); costo y precio son los del
 * dropshipper. Un producto sin stock informado cuenta como agotado.
 */
export function itemsDeDrop(products: readonly DropProduct[]): ItemInventario[] {
  return products.map((p) => {
    const disponible = Math.max(0, p.stock ?? (p.isInStock ? 1 : 0));
    return {
      sku: p.sku || p.id,
      nombre: p.name,
      disponible,
      enBodega: disponible,
      reservado: 0,
      pendientes: null,
      enCamino: null,
      costo: p.cost,
      precio: p.price,
    };
  });
}
