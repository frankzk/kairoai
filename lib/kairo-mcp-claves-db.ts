// Claves del conector MCP en la base (tabla kairo_mcp_keys). Solo servidor.
// Ver lib/kairo-mcp-claves.ts y supabase/migrations/20261204120000_kairo_mcp_keys.sql.
import { getDB } from "./db";
import { isMissingRelation } from "./marketing-inventory-db";
import { hashClaveMcp, MCP_KEYS_MAX_ACTIVE, nuevaClaveMcp } from "./kairo-mcp-claves";

const TABLE = "kairo_mcp_keys";
const SIN_PUBLICAR = "id,nombre,key_prefix,tiendas,created_by,created_at,last_used_at,revoked_at,revoked_by";
const PUBLICAS = `${SIN_PUBLICAR},tiendas_publicar`;
/** Falta la columna `tiendas_publicar` (migración 20261230120000): las claves siguen, de solo lectura. */
const sinColumna = (error: { code?: string } | null) => ["42703", "PGRST204"].includes(String(error?.code));
/** Una clave apagada deja de servir en, como mucho, este tiempo (por instancia). */
export const MCP_KEY_CACHE_MS = 30_000;
const TOUCH_MS = 5 * 60_000;
const CACHE_MAX = 500;

/** Lo que se muestra de una clave. Nunca su huella. */
export interface McpKeyPublica {
  id: number;
  nombre: string;
  key_prefix: string;
  tiendas: string[];
  /** Tiendas donde puede crear anuncios en pausa. Vacío = solo lectura. */
  tiendas_publicar: string[];
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
}

export class McpKeysPendientes extends Error {
  constructor() {
    super("Pendiente: aplicar la migración de las claves del conector.");
  }
}

const textos = (valor: unknown): string[] => (Array.isArray(valor) ? valor.filter((x): x is string => typeof x === "string") : []);
const fila = (row: Record<string, unknown>): McpKeyPublica => ({
  id: Number(row.id),
  nombre: String(row.nombre ?? ""),
  key_prefix: String(row.key_prefix ?? ""),
  tiendas: textos(row.tiendas),
  tiendas_publicar: textos(row.tiendas_publicar),
  created_by: String(row.created_by ?? ""),
  created_at: String(row.created_at ?? ""),
  last_used_at: typeof row.last_used_at === "string" ? row.last_used_at : null,
  revoked_at: typeof row.revoked_at === "string" ? row.revoked_at : null,
  revoked_by: typeof row.revoked_by === "string" ? row.revoked_by : null,
});

/** Todas las claves, las encendidas primero. `available: false` = falta la migración. */
export async function listMcpKeys(): Promise<{ available: boolean; keys: McpKeyPublica[] }> {
  const leer = (columnas: string) => getDB().from(TABLE).select(columnas).order("created_at", { ascending: false }).limit(200);
  let { data, error } = await leer(PUBLICAS);
  if (sinColumna(error)) ({ data, error } = await leer(SIN_PUBLICAR));
  if (error) {
    if (isMissingRelation(error)) return { available: false, keys: [] };
    throw new Error("No se pudieron leer las claves del conector.");
  }
  const keys = ((data ?? []) as unknown as Record<string, unknown>[]).map(fila);
  return { available: true, keys: [...keys.filter((k) => !k.revoked_at), ...keys.filter((k) => k.revoked_at)] };
}

/** Crea una clave y devuelve, esta única vez, la clave completa. */
export async function createMcpKey(input: {
  nombre: string;
  tiendas: string[];
  publicar?: string[];
  by: string;
}): Promise<{ key: McpKeyPublica; clave: string } | { error: string }> {
  const db = getDB();
  const activas = await db.from(TABLE).select("id", { count: "exact", head: true }).is("revoked_at", null);
  if (activas.error) {
    if (isMissingRelation(activas.error)) throw new McpKeysPendientes();
    throw new Error("No se pudieron leer las claves del conector.");
  }
  if ((activas.count ?? 0) >= MCP_KEYS_MAX_ACTIVE)
    return { error: `Ya hay ${MCP_KEYS_MAX_ACTIVE} claves encendidas. Apaga las que no se usen antes de crear otra.` };
  const { clave, hash, prefijo } = nuevaClaveMcp();
  const publicar = input.publicar ?? [];
  const { data, error } = await db
    .from(TABLE)
    .insert({ nombre: input.nombre, key_prefix: prefijo, key_hash: hash, tiendas: input.tiendas, created_by: input.by, ...(publicar.length ? { tiendas_publicar: publicar } : {}) })
    .select(publicar.length ? PUBLICAS : SIN_PUBLICAR)
    .single();
  if (error || !data) {
    if (isMissingRelation(error) || sinColumna(error)) throw new McpKeysPendientes();
    throw new Error("No se pudo crear la clave.");
  }
  return { key: fila(data as unknown as Record<string, unknown>), clave };
}

/** Apaga una clave para siempre. null = no existe o ya estaba apagada. */
export async function revokeMcpKey(id: number, by: string, now = new Date()): Promise<McpKeyPublica | null> {
  const { data, error } = await getDB()
    .from(TABLE)
    .update({ revoked_at: now.toISOString(), revoked_by: by })
    .eq("id", id)
    .is("revoked_at", null)
    .select(SIN_PUBLICAR)
    .maybeSingle();
  if (error) {
    if (isMissingRelation(error)) throw new McpKeysPendientes();
    throw new Error("No se pudo apagar la clave.");
  }
  // En esta instancia deja de servir ya; en las demás, al vencer su copia (30 s).
  cache.clear();
  return data ? fila(data as unknown as Record<string, unknown>) : null;
}

export interface McpKeyActiva {
  id: number;
  nombre: string;
  tiendas: string[];
  /** Tiendas donde puede crear anuncios en pausa. */
  publicar: string[];
}

const cache = new Map<string, { at: number; key: McpKeyActiva | null }>();
const tocadas = new Map<number, number>();

/** Para las pruebas. */
export function limpiarCacheClavesMcp(): void {
  cache.clear();
  tocadas.clear();
}

/**
 * La clave encendida con esa forma, o null (no existe, apagada o falta la
 * migración). Lanza si la base no responde: quien llama contesta 503, no 401,
 * para que un corte de la base no parezca una clave mala.
 */
export async function findActiveMcpKey(clave: string, nowMs = Date.now()): Promise<McpKeyActiva | null> {
  const hash = hashClaveMcp(clave);
  const hit = cache.get(hash);
  if (hit && nowMs - hit.at < MCP_KEY_CACHE_MS) return hit.key;
  const leer = (columnas: string) => getDB().from(TABLE).select(columnas).eq("key_hash", hash).maybeSingle();
  let { data, error } = await leer("id,nombre,tiendas,tiendas_publicar,revoked_at");
  if (sinColumna(error)) ({ data, error } = await leer("id,nombre,tiendas,revoked_at"));
  if (error && !isMissingRelation(error)) throw new Error("No se pudo comprobar la clave del conector.");
  const row = data as unknown as { id: number; nombre: string; tiendas: string[] | null; tiendas_publicar?: string[] | null; revoked_at: string | null } | null;
  const key = row && !row.revoked_at ? { id: Number(row.id), nombre: row.nombre, tiendas: row.tiendas ?? [], publicar: textos(row.tiendas_publicar) } : null;
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(hash, { at: nowMs, key });
  return key;
}

/** Anota el último uso, como mucho cada 5 minutos por clave. Nunca rompe la lectura. */
export async function touchMcpKey(id: number, nowMs = Date.now()): Promise<void> {
  if (nowMs - (tocadas.get(id) ?? 0) < TOUCH_MS) return;
  tocadas.set(id, nowMs);
  try {
    await getDB().from(TABLE).update({ last_used_at: new Date(nowMs).toISOString() }).eq("id", id);
  } catch {
    /* best-effort */
  }
}
