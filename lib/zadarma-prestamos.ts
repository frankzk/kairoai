// Extensiones de Zadarma dinámicas (migraciones 20261119120000 y
// 20261226190000): la tiene quien llama, no quien tiene Kairo abierto. Al abrir
// se presta una si hay libres; al pulsar «Llamar» sin tener, se toma la de quien
// lleva más tiempo sin llamar (nunca la de alguien en llamada). Quedan libres al
// cerrar la página o a los 2 min sin señal de vida. El historial
// (zadarma_prestamos) dice quién tenía cada extensión a cada hora, para atribuir
// las llamadas.

import { getDB } from "@/lib/db";

/** Sin señal de vida en este tiempo, la extensión vuelve al grupo. */
export const PRESTAMO_VENCE_SEG = 120;
/** Cada cuánto el teléfono avisa que sigue abierto. */
export const LATIDO_MS = 60_000;

/** La función todavía no existe: falta la migración 20261226190000. */
const faltaFuncion = (error: { code?: string }) => ["42883", "PGRST202"].includes(String(error.code));

/** Presta (o renueva) una extensión; null = ninguna disponible. */
export async function prestarExtension(opts: {
  userId: number;
  staffId: number | null;
  storeId: number;
  /** Pulsó «Llamar»: si no hay libres, toma la de quien lleva más tiempo sin llamar. */
  llamar?: boolean;
  /** Señal de vida en plena llamada: nadie se la puede tomar. */
  enLlamada?: boolean;
  /** Esa página sabe recuperar una extensión al llamar (components/ZadarmaPhone.tsx). */
  dinamica?: boolean;
}): Promise<string | null> {
  const base = {
    p_user: opts.userId,
    p_staff: opts.staffId,
    p_store: opts.storeId,
    p_vence_seg: PRESTAMO_VENCE_SEG,
  };
  let { data, error } = await getDB().rpc("zadarma_prestar_extension", {
    ...base,
    p_llamar: opts.llamar === true,
    p_en_llamada: opts.enLlamada === true,
    p_dinamica: opts.dinamica === true,
  });
  if (error && faltaFuncion(error)) ({ data, error } = await getDB().rpc("zadarma_prestar", base));
  if (error) throw new Error(`No se pudo asignar una extensión de Zadarma: ${error.message}`);
  return typeof data === "string" && data ? data : null;
}

/**
 * Justo antes de marcar: ¿la extensión sigue siendo suya? Si sí, queda protegida
 * mientras marca. Sin `sip` (página abierta antes de este cambio) solo se anota
 * que llamó. Un fallo de la base no impide llamar.
 */
export async function usarExtension(userId: number, sip: string | null): Promise<boolean> {
  const { data, error } = await getDB().rpc("zadarma_usar", { p_user: userId, p_sip: sip });
  if (error) {
    if (!faltaFuncion(error)) console.warn(`[zadarma] no se pudo confirmar la extensión: ${error.message}`);
    return true;
  }
  return data !== false;
}

/** Colgó: la extensión deja de estar protegida, pero sigue siendo suya. */
export async function terminarLlamada(userId: number, sip: string): Promise<void> {
  const { error } = await getDB().rpc("zadarma_fin_llamada", { p_user: userId, p_sip: sip });
  if (error && !faltaFuncion(error)) console.warn(`[zadarma] no se pudo cerrar la llamada de ${sip}: ${error.message}`);
}

export async function devolverExtension(userId: number, sip: string): Promise<void> {
  const { error } = await getDB().rpc("zadarma_devolver", { p_user: userId, p_sip: sip });
  if (error) console.warn(`[zadarma] no se pudo devolver ${sip}: ${error.message}`);
}

/** Cuántas extensiones del grupo sirven a la tienda (para el mensaje "todas en uso"). */
export async function extensionesDeTienda(storeId: number): Promise<number> {
  const { count } = await getDB()
    .from("zadarma_extensiones")
    .select("sip", { count: "exact", head: true })
    .eq("activa", true)
    .or(`store_id.is.null,store_id.eq.${Number(storeId)}`);
  return count ?? 0;
}

/**
 * Quién tenía la extensión a esa hora (asesora de la planilla), o null. `sip`
 * puede venir corto ("101", como lo manda el webhook) o completo.
 */
export async function asesoraConExtension(sip: string, at: string | null): Promise<number | null> {
  const corto = sip.trim();
  if (!/^[0-9-]{3,20}$/.test(corto)) return null;
  const momento = at && Number.isFinite(Date.parse(at)) ? new Date(at) : new Date();
  // Un minuto de margen: el aviso de Zadarma puede llegar justo después de
  // cerrar la página.
  const tope = new Date(momento.getTime() - 60_000).toISOString();
  // La hora de Zadarma viene sin fracciones de segundo y la extensión se toma un
  // instante antes de marcar: sin esta tolerancia, la llamada quedaría a nombre
  // de quien la tenía antes. No confunde a dos personas: una extensión recién
  // usada no se puede tomar en 10 s (zadarma_prestar_extension).
  const inicio = new Date(momento.getTime() + 5_000).toISOString();
  let q = getDB()
    .from("zadarma_prestamos")
    .select("staff_id")
    .lte("desde", inicio)
    .or(`hasta.is.null,hasta.gte.${tope}`)
    .order("desde", { ascending: false })
    .limit(1);
  q = corto.includes("-") ? q.eq("sip", corto) : q.like("sip", `%-${corto}`);
  const { data, error } = await q;
  if (error) return null;
  const staff = (data?.[0] as { staff_id: number | null } | undefined)?.staff_id;
  return staff ?? null;
}
