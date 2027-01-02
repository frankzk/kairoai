// Claves del conector MCP creadas desde Kairo (04/12/2026).
//
// Una clave por asistente ("Grok Bot"), que se muestra UNA vez al crearla y se
// puede apagar cuando haga falta. En la base queda solo su huella (sha256): la
// clave es larga y aleatoria, así que la huella no se puede revertir y no hace
// falta un hash lento como el de las contraseñas de las personas.
//
// Sin red ni base: se prueba en tests/kairo-mcp-claves.test.ts. La parte de
// base está en lib/kairo-mcp-claves-db.ts.
import { createHash, randomBytes } from "node:crypto";
import { MARKETING_STORE_CODES } from "./marketing-stores";

/** Con este prefijo se reconoce una clave de Kairo (y se evita consultar la base por cualquier texto). */
export const MCP_KEY_PREFIX = "kmcp_";
/** Caracteres de la clave que se guardan para reconocerla en la lista. */
export const MCP_KEY_VISIBLE = 10;
export const MCP_KEY_NAME_MAX = 60;
/** Claves encendidas a la vez: de sobra para los asistentes de una tienda. */
export const MCP_KEYS_MAX_ACTIVE = 20;

export const hashClaveMcp = (clave: string): string => createHash("sha256").update(clave.trim()).digest("hex");

/** Una clave nueva: `kmcp_` + 43 caracteres aleatorios (256 bits). */
export function nuevaClaveMcp(): { clave: string; hash: string; prefijo: string } {
  const clave = `${MCP_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { clave, hash: hashClaveMcp(clave), prefijo: clave.slice(0, MCP_KEY_VISIBLE) };
}

/** ¿Tiene la forma de una clave creada en Kairo? */
export function esClaveMcp(value: string | null | undefined): value is string {
  return /^kmcp_[A-Za-z0-9_-]{43}$/.test((value ?? "").trim());
}

/** Nombre de la clave, o por qué no sirve. */
export function nombreDeClave(value: unknown): { nombre: string } | { error: string } {
  const nombre = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!nombre) return { error: "Ponle un nombre a la clave (por ejemplo, el del asistente que la va a usar)." };
  if (nombre.length > MCP_KEY_NAME_MAX) return { error: `El nombre puede tener hasta ${MCP_KEY_NAME_MAX} caracteres.` };
  return { nombre };
}

/**
 * Tiendas de una clave nueva: las pedidas que tienen Marketing y que quien la
 * crea puede ver. Nadie da acceso a una tienda que no es suya.
 */
export function tiendasDeClave(pedidas: unknown, propias: readonly string[]): { tiendas: string[] } | { error: string } {
  const lista = Array.isArray(pedidas) ? pedidas.filter((x): x is string => typeof x === "string") : [];
  const limpias = Array.from(new Set(lista.map((c) => c.trim().toLowerCase())));
  if (!limpias.length) return { error: "Elige al menos una tienda." };
  const ajenas = limpias.filter((c) => !(MARKETING_STORE_CODES as readonly string[]).includes(c) || !propias.includes(c));
  if (ajenas.length) return { error: "Solo puedes dar acceso a tiendas con Marketing que tú también ves." };
  return { tiendas: MARKETING_STORE_CODES.filter((c) => limpias.includes(c)) };
}

/**
 * Tiendas de un permiso que escribe (crear en pausa, u operar en vivo). Por
 * defecto, ninguna. Solo dentro de las que la clave lee, y solo si quien la crea
 * también puede hacerlo en ellas: nadie da un permiso que no tiene.
 */
function permisoDeClave(
  pedidas: unknown,
  tiendas: readonly string[],
  propias: readonly string[],
  textos: { invalidas: string; ajenas: string; sinPermiso: string },
): { codigos: string[] } | { error: string } {
  if (pedidas === undefined || pedidas === null) return { codigos: [] };
  if (!Array.isArray(pedidas) || pedidas.some((c) => typeof c !== "string")) return { error: textos.invalidas };
  const limpias = Array.from(new Set((pedidas as string[]).map((c) => c.trim().toLowerCase())));
  if (limpias.some((c) => !tiendas.includes(c))) return { error: textos.ajenas };
  if (limpias.some((c) => !propias.includes(c))) return { error: textos.sinPermiso };
  return { codigos: MARKETING_STORE_CODES.filter((c) => limpias.includes(c)) };
}

/** Tiendas donde la clave nueva podrá crear anuncios en pausa. */
export function publicarDeClave(pedidas: unknown, tiendas: readonly string[], propias: readonly string[]): { publicar: string[] } | { error: string } {
  const r = permisoDeClave(pedidas, tiendas, propias, {
    invalidas: "Las tiendas donde publica no son válidas.",
    ajenas: "Una clave solo puede publicar en tiendas que también lee.",
    sinPermiso: "Para dar el permiso de publicar necesitas tenerlo tú: «Marketing: publicar anuncios» en esa tienda.",
  });
  return "error" in r ? r : { publicar: r.codigos };
}

/** Tiendas donde la clave nueva podrá activar, pausar, duplicar y cambiar presupuestos en vivo. */
export function operarDeClave(pedidas: unknown, tiendas: readonly string[], propias: readonly string[]): { operar: string[] } | { error: string } {
  const r = permisoDeClave(pedidas, tiendas, propias, {
    invalidas: "Las tiendas donde opera no son válidas.",
    ajenas: "Una clave solo puede operar en tiendas que también lee.",
    sinPermiso: "Para dar el permiso de operar en vivo necesitas tener tú «Marketing: publicar anuncios» en esa tienda.",
  });
  return "error" in r ? r : { operar: r.codigos };
}

/** Tope de presupuesto diario (USD) de una clave que no tiene uno propio. */
export const MCP_TOPE_DIARIO_USD = 300;
/** Lo más que se le puede dar a una clave. La base tiene el mismo límite. */
export const MCP_TOPE_DIARIO_MAX_USD = 10_000;

/** El tope de una clave nueva: null = el del servidor. */
export function topeDeClave(valor: unknown): { tope: number | null } | { error: string } {
  if (valor === undefined || valor === null || (typeof valor === "string" && !valor.trim())) return { tope: null };
  const n = typeof valor === "number" ? valor : typeof valor === "string" && /^\d{1,6}([.,]\d{1,2})?$/.test(valor.trim()) ? Number(valor.trim().replace(",", ".")) : NaN;
  if (!Number.isFinite(n) || n < 1 || n > MCP_TOPE_DIARIO_MAX_USD || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6)
    return { error: `El tope de presupuesto diario va de 1 a ${MCP_TOPE_DIARIO_MAX_USD} USD.` };
  return { tope: n };
}

/** El tope que vale: el de la clave si es válido; si no, el del servidor. */
export const topeQueVale = (tope: number | null | undefined): number =>
  typeof tope === "number" && Number.isFinite(tope) && tope > 0 ? Math.min(tope, MCP_TOPE_DIARIO_MAX_USD) : MCP_TOPE_DIARIO_USD;

/* --------------------------------- Topes opcionales de una clave que opera */

/** null = sin ese tope. El de cada campaña o conjunto (`tope`) va siempre y es aparte. */
export interface TopesEnVivo {
  /** Lo más que pueden sumar los presupuestos diarios activos de una cuenta, en USD. */
  cuenta: number | null;
  /** Subidas del mismo objeto en un día. */
  subidas: number | null;
  /** Cuánto puede crecer un presupuesto en un cambio, en %. */
  porcentaje: number | null;
}
export const SIN_TOPES: TopesEnVivo = { cuenta: null, subidas: null, porcentaje: null };
export const MCP_TOPE_CUENTA_MAX_USD = 99_999;

/** Lee los topes opcionales de una solicitud. Vacío o null = sin tope. Lo que no venga queda en `antes`. */
export function topesEnVivoDe(body: Record<string, unknown>, antes: TopesEnVivo = SIN_TOPES): { topes: TopesEnVivo } | { error: string } {
  const campos = [
    { de: "tope_gasto_diario_total_por_cuenta_usd", a: "cuenta", max: MCP_TOPE_CUENTA_MAX_USD, entero: false, que: "El tope de toda la cuenta", unidad: " USD" },
    { de: "max_subidas_por_objeto_por_dia", a: "subidas", max: 24, entero: true, que: "El máximo de subidas al día", unidad: "" },
    { de: "max_porcentaje_por_subida", a: "porcentaje", max: 500, entero: false, que: "El máximo por subida", unidad: " %" },
  ] as const;
  const topes = { ...antes };
  for (const c of campos) {
    const v = body[c.de];
    if (v === undefined) continue;
    if (v === null || (typeof v === "string" && !v.trim())) {
      topes[c.a] = null;
      continue;
    }
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,6}([.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(",", ".")) : NaN;
    if (!Number.isFinite(n) || n < 1 || n > c.max || (c.entero ? !Number.isInteger(n) : Math.abs(n * 100 - Math.round(n * 100)) > 1e-6))
      return { error: `${c.que} va de 1 a ${c.max}${c.unidad}${c.entero ? ", sin decimales" : ""}.` };
    topes[c.a] = n;
  }
  return { topes };
}
