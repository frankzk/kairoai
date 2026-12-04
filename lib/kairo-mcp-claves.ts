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
