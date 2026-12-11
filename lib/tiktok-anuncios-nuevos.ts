// Anuncios nuevos de TikTok por día (solo servidor). Ver
// supabase/migrations/20261211120000_tiktok_anuncios_nuevos.sql.
//
// TikTok llega por Make como una fila por anuncio y día con entrega, sin fecha
// de creación: "nuevo" = primer día en que el anuncio aparece. Un anuncio
// creado que nunca entregó no existe en esos datos.
import { getDB } from "./db";
import { TABLA_ANUNCIOS } from "./tiktok-anuncios";
import type { AnuncioCreado } from "./marketing-anuncios-creados";

export interface TiktokNuevos {
  /** ok = hay datos · sin_datos = la tienda no recibe TikTok · pendiente = falta la migración. */
  estado: "ok" | "sin_datos" | "pendiente";
  /** Último día con datos de TikTok de la tienda (Make manda el día cerrado). */
  hasta: string | null;
  anuncios: AnuncioCreado[];
}

const faltaFuncion = (error: { code?: string; message?: string } | null) =>
  ["PGRST202", "42883", "PGRST205", "42P01"].includes(String(error?.code)) ||
  /could not find the function|does not exist/i.test(String(error?.message ?? ""));

export async function leerAnunciosNuevosTiktok(storeId: number, from: string, to: string): Promise<TiktokNuevos> {
  const db = getDB();
  const ultimo = await db
    .from(TABLA_ANUNCIOS)
    .select("fecha")
    .eq("store_id", storeId)
    .order("fecha", { ascending: false })
    .limit(1);
  if (ultimo.error) {
    if (faltaFuncion(ultimo.error)) return { estado: "sin_datos", hasta: null, anuncios: [] };
    throw new Error(`tiktok ultimo dia: ${ultimo.error.message}`);
  }
  const hasta = String((ultimo.data?.[0] as { fecha?: string } | undefined)?.fecha ?? "").slice(0, 10) || null;
  if (!hasta) return { estado: "sin_datos", hasta: null, anuncios: [] };

  const { data, error } = await db.rpc("tiktok_anuncios_nuevos", { p_store_id: storeId, p_from: from, p_to: to });
  if (error) {
    if (faltaFuncion(error)) return { estado: "pendiente", hasta, anuncios: [] };
    throw new Error(`tiktok_anuncios_nuevos: ${error.message}`);
  }
  const anuncios: AnuncioCreado[] = ((data ?? []) as Array<Record<string, unknown>>).map((r) => {
    const date = String(r.primer_dia ?? "").slice(0, 10);
    const spend = Number(r.spend);
    return {
      platform: "tiktok" as const,
      id: String(r.ad_id ?? ""),
      name: String(r.ad_name ?? "") || String(r.ad_id ?? ""),
      accountId: String(r.advertiser_id ?? ""),
      accountName: String(r.advertiser_name ?? "") || "TikTok",
      campaign: String(r.campaign_name ?? ""),
      status: "",
      // Solo se sabe el día: se ordena al mediodía UTC de ese día.
      createdAt: `${date}T12:00:00.000Z`,
      date,
      spend: Number.isFinite(spend) ? spend : null,
      currency: /^[A-Z]{3}$/.test(String(r.currency ?? "")) ? String(r.currency) : "USD",
    };
  });
  return { estado: "ok", hasta, anuncios: anuncios.filter((a) => a.id && a.date) };
}
