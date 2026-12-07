// Anuncios de Meta y TikTok para el conector MCP de Kairo (07/12/2026).
//
// POR QUE EXISTE: el conector bajaba solo hasta la campaña (marketing_campanas).
// Para comparar ángulos de un producto (p. ej. Fat Burn contra Cayenne) hace
// falta ver cada anuncio: su conjunto, gasto, compras, CPA, frecuencia y CTR en
// 7 y 30 días. Kairo ya leía eso para el panel de creativos
// (/api/marketing/charlie, insights level=ad por día); esto solo lo resume.
//
// - Compras: las del píxel (7 días clic / 1 día vista), como Ads Manager.
// - Pedidos con UTM del anuncio: pedidos reales cuyo origen nombra ese anuncio
//   (MarketingControl.byAd). No incluye los pedidos de la campaña sin UTM, así
//   que es un piso, no el total.
// - Frecuencia: promedio diario ponderado por impresiones. No es la frecuencia
//   del período de Ads Manager (esa pide el alcance del período, que no se lee).
// - CTR: clics (todos) / impresiones.
//
// Puro: se prueba en tests/kairo-mcp.test.ts.
import type { CharlieAccount, CharlieDay } from "./marketing-charlie-types";
import type { MarketingControl } from "./marketing-real-orders";
import type { UsdRate } from "./marketing-charlie-types";
import { asUsd } from "./marketing-usd-rate";
import { shiftDate } from "./marketing-dates";

const r2 = (v: number | null) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

export interface AdWindowOut {
  gasto: number;
  gasto_usd: number | null;
  impresiones: number;
  clics_todos: number;
  ctr_pct: number | null;
  frecuencia_promedio_diaria: number | null;
  compras_pixel: number;
  cpa_pixel_usd: number | null;
  pedidos_con_utm_del_anuncio: number | null;
  cpa_por_pedidos_con_utm_usd: number | null;
}

export interface AdRowOut {
  anuncio: string;
  anuncio_id: string;
  conjunto: string | null;
  campana: string | null;
  plataforma: "meta" | "tiktok";
  cuenta: string;
  estado: string | null;
  moneda: string;
  publicacion: string | null;
  ultimos_7_dias: AdWindowOut;
  ultimos_30_dias: AdWindowOut;
}

function windowOf(
  days: CharlieDay[],
  from: string,
  currency: string,
  fx: UsdRate | null,
  utm: number | null,
): AdWindowOut {
  const inside = days.filter((d) => d.date >= from);
  const spend = inside.reduce((n, d) => n + d.spend, 0);
  const impressions = inside.reduce((n, d) => n + d.impressions, 0);
  const clicks = inside.reduce((n, d) => n + d.clicks, 0);
  const purchases = inside.reduce((n, d) => n + d.purchases, 0);
  const weighted = inside.filter((d) => d.frequency != null && d.impressions > 0);
  const weight = weighted.reduce((n, d) => n + d.impressions, 0);
  const spendUsd = asUsd(spend, currency, fx);
  return {
    gasto: r2(spend) ?? 0,
    gasto_usd: r2(spendUsd),
    impresiones: impressions,
    clics_todos: clicks,
    ctr_pct: impressions > 0 ? r2((clicks / impressions) * 100) : null,
    frecuencia_promedio_diaria: weight > 0 ? r2(weighted.reduce((n, d) => n + d.frequency! * d.impressions, 0) / weight) : null,
    compras_pixel: Math.round(purchases * 100) / 100,
    cpa_pixel_usd: spendUsd != null && purchases > 0 ? r2(spendUsd / purchases) : null,
    pedidos_con_utm_del_anuncio: utm,
    cpa_por_pedidos_con_utm_usd: spendUsd != null && utm != null && utm > 0 ? r2(spendUsd / utm) : null,
  };
}

/** Pedidos reales con UTM de cada anuncio desde `from` (clave "meta:<id>"). */
function utmCounter(control: MarketingControl | null) {
  return (platform: string, adId: string, from: string): number | null => {
    if (!control) return null;
    return control.days
      .filter((d) => d.date >= from)
      .reduce((n, d) => n + (d.byAd?.[`${platform}:${adId}`] ?? 0), 0);
  };
}

export function buildAdRows(input: {
  accounts: CharlieAccount[];
  today: string;
  fx: UsdRate | null;
  control: MarketingControl | null;
  accountName?: (platform: "meta" | "tiktok", id: string, fallback: string) => string;
}): AdRowOut[] {
  const from7 = shiftDate(input.today, -6);
  const from30 = shiftDate(input.today, -29);
  const utm = utmCounter(input.control);
  const rows: AdRowOut[] = [];
  for (const account of input.accounts) {
    const platform = account.platform === "tiktok" ? "tiktok" : "meta";
    const sets = new Map(account.adsets.map((s) => [s.id, s.name]));
    const cuenta = input.accountName ? input.accountName(platform, account.id, account.name) : account.name;
    for (const ad of account.ads) {
      if (!ad.daily.length) continue;
      rows.push({
        anuncio: ad.name,
        anuncio_id: ad.id,
        conjunto: ad.adsetName ?? sets.get(ad.adsetId) ?? null,
        campana: ad.campaignName ?? null,
        plataforma: platform,
        cuenta,
        estado: ad.effectiveStatus || null,
        moneda: account.currency,
        publicacion: platform === "meta" && ad.postId ? `https://www.facebook.com/${ad.postId}` : null,
        ultimos_7_dias: windowOf(ad.daily, from7, account.currency, input.fx, utm(platform, ad.id, from7)),
        ultimos_30_dias: windowOf(ad.daily, from30, account.currency, input.fx, utm(platform, ad.id, from30)),
      });
    }
  }
  return rows;
}

/** Texto sin tildes ni mayúsculas, para buscar "cayena" o "Cayenne" igual. */
export const normalizar = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function filtrarAnuncios(rows: AdRowOut[], buscar: string, soloConGasto: boolean): AdRowOut[] {
  const terminos = normalizar(buscar).split(/[,|]/).map((t) => t.trim()).filter(Boolean);
  return rows
    .filter((r) => !soloConGasto || r.ultimos_30_dias.gasto > 0)
    .filter(
      (r) =>
        !terminos.length ||
        terminos.some((t) => normalizar(`${r.campana ?? ""} ${r.conjunto ?? ""} ${r.anuncio}`).includes(t)),
    )
    .sort(
      (a, b) =>
        (b.ultimos_7_dias.gasto_usd ?? b.ultimos_7_dias.gasto) - (a.ultimos_7_dias.gasto_usd ?? a.ultimos_7_dias.gasto) ||
        (b.ultimos_30_dias.gasto_usd ?? 0) - (a.ultimos_30_dias.gasto_usd ?? 0),
    );
}
