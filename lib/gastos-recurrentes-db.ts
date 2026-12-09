// Gastos recurrentes en la base (lib/gastos-recurrentes.ts tiene la lógica).
// Solo servidor.
import { getDB } from "./db";
import { getFinanceStoreById } from "./store-config";
import { getMarketingUsdRate } from "./marketing-usd-rate";
import { convertirAMonedaTienda, gastoQueToca, notaDelGasto, type GastoRecurrente } from "./gastos-recurrentes";

const TABLA = "recurring_expenses";

export class GastoRecurrenteError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "GastoRecurrenteError";
  }
}

function sinTabla(message: string | undefined): boolean {
  return /recurring_expenses/.test(message ?? "") && /does not exist|schema cache|not find/i.test(message ?? "");
}

const fila = (r: Record<string, unknown>): GastoRecurrente => ({
  id: Number(r.id),
  store_id: Number(r.store_id),
  platform: String(r.platform ?? ""),
  category: String(r.category ?? ""),
  description: String(r.description ?? ""),
  amount: Number(r.amount ?? 0),
  currency: String(r.currency ?? "USD"),
  rate: r.rate == null ? null : Number(r.rate),
  day_of_month: Number(r.day_of_month ?? 1),
  active: Boolean(r.active),
  last_month: r.last_month ? String(r.last_month) : null,
});

export async function listarRecurrentes(storeId?: number): Promise<GastoRecurrente[]> {
  let q = getDB().from(TABLA).select("*").order("platform");
  if (storeId != null) q = q.eq("store_id", storeId);
  const { data, error } = await q;
  if (error) {
    if (sinTabla(error.message))
      throw new GastoRecurrenteError("Falta aplicar la migración 20261209130000_recurring_expenses.sql en Supabase.", 503);
    throw new Error(`listarRecurrentes: ${error.message}`);
  }
  return ((data ?? []) as Record<string, unknown>[]).map(fila);
}

export async function crearRecurrente(
  storeId: number,
  input: Pick<GastoRecurrente, "platform" | "category" | "description" | "amount" | "currency" | "rate" | "day_of_month">,
  actor: string,
): Promise<GastoRecurrente> {
  const { data, error } = await getDB()
    .from(TABLA)
    .insert({ store_id: storeId, ...input, created_by: actor })
    .select()
    .single();
  if (error) {
    if (sinTabla(error.message))
      throw new GastoRecurrenteError("Falta aplicar la migración 20261209130000_recurring_expenses.sql en Supabase.", 503);
    throw new Error(`crearRecurrente: ${error.message}`);
  }
  return fila(data as Record<string, unknown>);
}

export async function actualizarRecurrente(
  storeId: number,
  id: number,
  cambios: Partial<Pick<GastoRecurrente, "active" | "amount" | "rate" | "day_of_month" | "platform" | "category" | "description">>,
): Promise<void> {
  const { data, error } = await getDB()
    .from(TABLA)
    .update({ ...cambios, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("store_id", storeId)
    .select("id");
  if (error) throw new Error(`actualizarRecurrente: ${error.message}`);
  if (!data?.length) throw new GastoRecurrenteError("Gasto recurrente no encontrado.", 404);
}

export async function borrarRecurrente(storeId: number, id: number): Promise<void> {
  const { error } = await getDB().from(TABLA).delete().eq("id", id).eq("store_id", storeId);
  if (error) throw new Error(`borrarRecurrente: ${error.message}`);
}

/** Hoy en la zona horaria de la tienda, "YYYY-MM-DD". */
function hoyEn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export interface ResultadoRecurrente {
  id: number;
  tienda: string;
  estado: "creado" | "no_toca" | "error";
  detalle: string;
}

/**
 * Crea el gasto del mes de cada recurrente al que le toca (lo llama el cron
 * diario). Marca el mes ANTES de insertar, con una condición, para que dos
 * corridas a la vez no lo creen dos veces; si el insert falla, lo desmarca.
 */
export async function generarGastosRecurrentes(now = new Date()): Promise<ResultadoRecurrente[]> {
  let lista: GastoRecurrente[];
  try {
    lista = await listarRecurrentes();
  } catch (e) {
    if (e instanceof GastoRecurrenteError && e.status === 503) return [];
    throw e;
  }
  const out: ResultadoRecurrente[] = [];
  let hacienda: number | null | undefined;
  for (const rec of lista) {
    const tienda = getFinanceStoreById(rec.store_id);
    if (!tienda) continue;
    const toca = gastoQueToca(rec, hoyEn(tienda.timezone, now));
    if (!toca) continue;
    if (hacienda === undefined && rec.currency === "USD" && tienda.currency === "CRC" && !rec.rate) {
      hacienda = await getMarketingUsdRate()
        .then((r) => r.rate)
        .catch(() => null);
    }
    const conv = convertirAMonedaTienda(rec, tienda.currency, hacienda ?? null);
    if ("error" in conv) {
      out.push({ id: rec.id, tienda: tienda.code, estado: "error", detalle: conv.error });
      continue;
    }
    const anterior = rec.last_month;
    let marca = getDB().from(TABLA).update({ last_month: toca.month, updated_at: new Date().toISOString() }).eq("id", rec.id);
    marca = anterior ? marca.eq("last_month", anterior) : marca.is("last_month", null);
    const { data: marcado, error: e1 } = await marca.select("id");
    if (e1 || !marcado?.length) continue; // otra corrida lo tomó
    const { error: e2 } = await getDB().from("business_expenses").insert({
      store_id: rec.store_id,
      type: "misc",
      expense_date: toca.fecha,
      month: toca.month,
      platform: rec.platform,
      category: rec.category,
      description: rec.description,
      amount: conv.monto,
      currency: tienda.currency,
      notes: notaDelGasto(rec, tienda.currency, conv.tasa),
      updated_at: new Date().toISOString(),
    });
    if (e2) {
      await getDB().from(TABLA).update({ last_month: anterior }).eq("id", rec.id);
      out.push({ id: rec.id, tienda: tienda.code, estado: "error", detalle: e2.message.slice(0, 200) });
      continue;
    }
    out.push({ id: rec.id, tienda: tienda.code, estado: "creado", detalle: `${toca.fecha}: ${conv.monto} ${tienda.currency}` });
  }
  return out;
}
