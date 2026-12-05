// Huella del cliente en la red de iComfly (05/12/2026).
//
// Kairo cuenta los pedidos del cliente EN ESTA TIENDA (lib/cliente-historial.ts).
// iComfly, además, sabe cómo le fue a ese teléfono en toda su red: un cliente
// puede no tener nada devuelto con nosotros y haber devuelto dos pedidos a otras
// tiendas. Logística lo veía en iComfly ("Muy baja · 0 entregados · 2
// devueltos") y no en Kairo. El conector de la tienda lo entrega con la
// herramienta `ver_huella_cliente`.
//
// Límites que pone iComfly:
//   - Solo responde por teléfonos que YA tienen un pedido en esta tienda. De un
//     lead sin pedidos no hay huella: no se puede saber antes del primero.
//   - Hay un tope de consultas por hora y por día. Por eso se pide solo al abrir
//     la ficha de un cliente con pedidos, y la respuesta se guarda unas horas.
//   - De las otras tiendas dice cuántos pedidos, nunca cuáles.
import { llamarHerramientaIcomfly } from "./icomfly-mcp";
import type { FinanceStoreCode } from "./store-config";

export type NivelHuella = "alta" | "media" | "baja" | "muy_baja";

export interface HuellaRed {
  nivel: NivelHuella | null;
  /** Como lo escribe iComfly: "Muy baja". */
  nivelTexto: string;
  pedidos: number;
  entregados: number;
  devueltos: number;
  enTransito: number;
  cancelados: number;
  sinDespachar: number;
  /** Pedidos del cliente en otras tiendas de la red (solo el número). */
  otrasTiendas: number;
  /** % de entregados sobre entregados + devueltos; null si nada se resolvió. */
  tasa: number | null;
  transportadoras: Array<{ nombre: string; entregados: number; devueltos: number }>;
}

const n = (value: unknown): number => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
};
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const NIVELES: Record<string, NivelHuella> = { alta: "alta", media: "media", baja: "baja", "muy baja": "muy_baja" };

/** Lo que devuelve `ver_huella_cliente`, o null si iComfly no tiene huella de ese teléfono. */
export function parseHuella(respuesta: unknown): HuellaRed | null {
  const huella = obj(obj(respuesta).huella);
  if (huella.encontrada !== true) return null;
  const red = obj(huella.red);
  const pedidos = n(red.pedidos);
  if (!pedidos) return null;
  const entregados = n(red.entregados);
  const devueltos = n(red.devueltos);
  const nivelTexto = String(huella.nivel_confianza ?? "").trim();
  const resueltos = entregados + devueltos;
  return {
    nivel: NIVELES[nivelTexto.toLowerCase()] ?? null,
    nivelTexto,
    pedidos,
    entregados,
    devueltos,
    enTransito: n(red.en_transito),
    cancelados: n(red.cancelados),
    sinDespachar: n(red.sin_despachar),
    otrasTiendas: n(obj(huella.otras_tiendas).pedidos),
    tasa: resueltos ? Math.round((entregados / resueltos) * 1000) / 10 : null,
    transportadoras: (Array.isArray(huella.por_transportadora) ? huella.por_transportadora : [])
      .map((t) => obj(t))
      .map((t) => ({ nombre: String(t.transportadora ?? "").trim(), entregados: n(t.entregados), devueltos: n(t.devueltos) }))
      .filter((t) => t.nombre && t.entregados + t.devueltos > 0)
      .slice(0, 8),
  };
}

/**
 * ¿La red dice algo que Kairo no ve? Solo cuando hay pedidos en otras tiendas:
 * si todos son de esta, el historial de Kairo ya lo cuenta.
 */
export function huellaAporta(h: HuellaRed | null | undefined): h is HuellaRed {
  return Boolean(h && h.otrasTiendas > 0);
}

/** Cliente que en la red devuelve más de lo que recibe (o que iComfly marca con confianza baja y devoluciones). */
export function huellaEnRiesgo(h: HuellaRed | null | undefined): boolean {
  if (!h || h.devueltos === 0) return false;
  return h.devueltos > h.entregados || ((h.nivel === "baja" || h.nivel === "muy_baja") && h.devueltos >= 2);
}

const plural = (cantidad: number, uno: string, varios: string) => `${cantidad} ${cantidad === 1 ? uno : varios}`;

/** "0 entregados · 2 devueltos" de la red. */
export function resumenHuella(h: HuellaRed): string {
  const resueltos = h.entregados + h.devueltos;
  if (!resueltos) return `${plural(h.pedidos, "pedido", "pedidos")} en la red, ninguno entregado ni devuelto aún`;
  return `${h.entregados}/${resueltos} entregados${h.devueltos ? ` · ${plural(h.devueltos, "devuelto", "devueltos")}` : ""}`;
}

/** Aviso para la asesora. Avisa, no bloquea (igual que el de Kairo). null si no hay nada que avisar. */
export function avisoHuella(h: HuellaRed | null | undefined): string | null {
  if (!huellaAporta(h) || !huellaEnRiesgo(h)) return null;
  const resueltos = h.entregados + h.devueltos;
  return `En otras tiendas de la red de iComfly este cliente devolvió ${h.devueltos} de ${plural(resueltos, "pedido", "pedidos")}. Confirma con supervisión antes de despacharle.`;
}

// ─── Consulta (solo servidor) ────────────────────────────────────────────────

/** iComfly cuenta las consultas: una huella vale estas horas por instancia. */
export const HUELLA_CACHE_MS = 6 * 3_600_000;
/** "No hay huella" o un fallo se reintenta antes: el cliente puede acabar de comprar. */
export const HUELLA_VACIA_CACHE_MS = 5 * 60_000;
const CACHE_MAX = 2_000;

const cache = new Map<string, { at: number; ttl: number; huella: HuellaRed | null }>();

/** Para las pruebas. */
export function limpiarCacheHuella(): void {
  cache.clear();
}

/**
 * La huella del teléfono en la red de iComfly, o null (sin huella, teléfono sin
 * pedidos en la tienda, tope de consultas alcanzado o iComfly caído). Nunca
 * lanza: la ficha se sigue viendo con lo que Kairo sabe.
 */
export async function huellaDeTelefono(
  storeCode: FinanceStoreCode,
  phone: string,
  opts: { now?: number; llamar?: typeof llamarHerramientaIcomfly } = {},
): Promise<HuellaRed | null> {
  const digits = String(phone ?? "").replace(/\D+/g, "");
  if (digits.length < 8) return null;
  const now = opts.now ?? Date.now();
  const key = `${storeCode}:${digits}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < hit.ttl) return hit.huella;
  let huella: HuellaRed | null = null;
  try {
    huella = parseHuella(
      await (opts.llamar ?? llamarHerramientaIcomfly)(storeCode, "ver_huella_cliente", { telefono: digits }, { timeoutMs: 6_000 }),
    );
  } catch (err) {
    // "El número no está en ningún pedido de esta tienda" es lo normal en un
    // lead nuevo; el resto (tope, caída) se anota sin el teléfono.
    const motivo = err instanceof Error ? err.message : "";
    if (!/pedido de esta tienda|clientes propios/i.test(motivo)) console.warn(`[huella iComfly] ${storeCode}: ${motivo.slice(0, 160)}`);
  }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { at: now, ttl: huella ? HUELLA_CACHE_MS : HUELLA_VACIA_CACHE_MS, huella });
  return huella;
}
