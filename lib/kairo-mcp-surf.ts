// Lo del surf scaling para el conector MCP (02/01/2027): los campos nuevos de
// marketing_campanas, marketing_productos y marketing_anuncios, y las
// herramientas marketing_intradia y marketing_historial_cambios. Solo lectura.
//
// Lee de las rutas internas /api/marketing/ventas, metricas e historial. Si una
// no responde o falta la migración, los campos nuevos van en null, con una nota, y
// lo que ya existía sigue igual. null = sin dato; nunca 0.
import { McpToolError, type McpTool } from "./kairo-mcp";
import type { CampaignActionRow } from "./marketing-actions";
import type { UsdRate } from "./marketing-charlie-types";
import { marketingDate, periodQuery, shiftDate, type MarketingPeriod } from "./marketing-dates";
import type { CambioHistorial } from "./marketing-historial";
import {
  aprendizajeDe,
  isoConZona,
  momentoEn,
  roasPixel,
  salidaMeta,
  sumarDias,
  sumarMetricas,
  tasasDeVideo,
  type FilaMetricas,
  type MetricasDelDia,
  type NivelMeta,
  type SalidaMeta,
} from "./marketing-meta-metricas";
import type { MetricasCuerpo } from "./marketing-metricas-server";
import { assignedCampaigns, campaignSpendRows, estimateAdRealOrders, type AdSpendRow, type SpendRow } from "./marketing-real-cpa";
import type { RealOrderDay } from "./marketing-real-orders";
import { campaignKey, type MarketingSettings } from "./marketing-settings-types";
import type { MarketingSources } from "./marketing-source-types";
import type { MarketingSummary } from "./marketing";
import { curvaDeGasto, decidirSurf, gastoEsperado, type SalidaSurf } from "./marketing-surf";
import type { BaseMeta, ObjetoMeta } from "./marketing-surf-db";
import type { TasaDeVenta } from "./marketing-tasa";
import { asUsd } from "./marketing-usd-rate";
import { estimarVentas, gastoPorHora, horasDelDia, MEDIDAS, SIN_VENTAS, ventaDeCampana, type EstimadosPorMedida, type Medida, type VentaCampana, type VentasCuerpo } from "./marketing-ventas";
import type { MarketingReader, McpContext, McpStore } from "./kairo-mcp-marketing";

const r1 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const div = (a: number | null, b: number | null) => (a === null || b === null || !(b > 0) ? null : a / b);

export type Ventas = VentasCuerpo & { cambio: TasaDeVenta | null };
export interface Extras {
  ventas: Ventas | null;
  metricas: MetricasCuerpo | null;
  notas: string[];
}

export const NOTAS_SURF = [
  "null = Kairo no tiene ese dato. Nunca quiere decir 0.",
  "ventas_reales y unidades se reparten igual que pedidos_reales: con UTM van a su campaña (pedidos_por_utm); el resto, por producto según el gasto del día (pedidos_por_reparto).",
  "alcance y frecuencia son las que da Meta para esa ventana completa: no se pueden sumar entre días, horas ni campañas.",
];

async function leer<T extends object>(read: MarketingReader, ruta: string): Promise<{ cuerpo: T | null; pendiente: string | null }> {
  try {
    const c = (await read(ruta)) as T & { pendiente?: string };
    return c?.pendiente ? { cuerpo: null, pendiente: c.pendiente } : { cuerpo: c ?? null, pendiente: null };
  } catch {
    return { cuerpo: null, pendiente: null };
  }
}

/** Ventas y métricas a la vez. Lo que falte se dice en `notas`; nunca lanza. */
export async function extrasDe(ctx: McpContext, store: McpStore, ventas: string, metricas: string): Promise<Extras> {
  const [v, m] = await Promise.all([
    leer<Ventas>(ctx.read, `/api/marketing/ventas?store=${store.code}&${ventas}`),
    leer<MetricasCuerpo>(ctx.read, `/api/marketing/metricas?store=${store.code}&${metricas}`),
  ]);
  const notas: string[] = [];
  if (!v.cuerpo) notas.push("No se pudieron leer las ventas de los pedidos: van en null.");
  else {
    if (!v.cuerpo.cambio) notas.push(`No hay tipo de cambio de ${v.cuerpo.moneda} a USD: las ventas van solo en moneda local.`);
    if (v.cuerpo.origenes !== "ok") notas.push("No se pudo leer el origen (UTM) de los pedidos: por ahora todos cuentan como reparto.");
  }
  if (!m.cuerpo) notas.push(m.pendiente ? `Métricas de Meta por hora: ${m.pendiente}` : "No se pudieron leer las métricas de Meta guardadas: van en null.");
  else if (!m.cuerpo.cuentas.length) notas.push("Kairo todavía no ha guardado métricas de Meta de esta tienda.");
  return { ventas: v.cuerpo, metricas: m.cuerpo, notas };
}

/** El tipo de cambio usado, para que cada cifra local se pueda comprobar. */
export const cambioOut = (v: Ventas | null) => (v ? { moneda_local: v.moneda, tipo_de_cambio: v.cambio ? { unidades_por_usd: v.cambio.por_usd, fecha: v.cambio.fecha || null, fuente: v.cambio.fuente } : null } : null);

export interface CamposNuevos extends SalidaMeta {
  ventas_reales_usd: number | null;
  ventas_reales_local: number | null;
  ticket_promedio_usd: number | null;
  unidades: number | null;
  pedidos_multi_unidad: number | null;
  roas_real: number | null;
  roas_pixel: number | null;
  pedidos_por_utm: number | null;
  pedidos_por_reparto: number | null;
}
/** Los campos nuevos de un bloque (hoy, ayer, 3 o 7 días). */
export function camposNuevos(v: VentaCampana, cambio: TasaDeVenta | null, gastoUsd: number | null, m: MetricasDelDia | null, aUsd: (n: number) => number | null): CamposNuevos {
  const ventasUsd = v.valor !== null && cambio ? v.valor / cambio.por_usd : null;
  return {
    ventas_reales_usd: r2(ventasUsd),
    ventas_reales_local: r2(v.valor),
    ticket_promedio_usd: r2(div(ventasUsd, v.reales)),
    unidades: r1(v.unidades),
    pedidos_multi_unidad: r1(v.multi),
    roas_real: r2(div(ventasUsd, gastoUsd)),
    roas_pixel: roasPixel(m),
    ...salidaMeta(m, aUsd),
    pedidos_por_utm: r1(v.por_utm),
    pedidos_por_reparto: r1(v.por_reparto),
  };
}

const unDia = (desde: string, hasta: string): string[] => {
  const dias: string[] = [];
  for (let d = desde; d <= hasta; d = sumarDias(d, 1)) dias.push(d);
  return dias;
};

/* ----------------------------------------------------------- Por campaña */

export interface PreparadoCampanas {
  de(row: CampaignActionRow): {
    raiz: Record<string, unknown>;
    hoy: CamposNuevos;
    ayer: CamposNuevos;
    ultimos_3_dias: CamposNuevos;
    ultimos_7_dias: CamposNuevos;
    surf: (SalidaSurf & { aplica_a: { tipo: "campaign" | "adset"; id: string } | null }) | null;
  };
  tienda: Record<string, unknown>;
}

const metaFila = (m: FilaMetricas | undefined): MetricasDelDia | null => (m ? sumarMetricas([m]) : null);

/** Quién tiene el presupuesto de una campaña: ella (CBO) o su único conjunto activo (ABO). */
export function dueñoDelPresupuesto(campana: ObjetoMeta | undefined, conjuntos: readonly ObjetoMeta[]): { objeto: ObjetoMeta | null; en: "campana" | "conjunto" | "varios_conjuntos" | null } {
  if (!campana) return { objeto: null, en: null };
  if (campana.tipo_presupuesto === "CBO") return { objeto: campana, en: "campana" };
  const activos = conjuntos.filter((c) => c.effective_status === "ACTIVE");
  const suyos = activos.length ? activos : conjuntos.filter((c) => c.configured_status === "ACTIVE");
  if (suyos.length === 1) return { objeto: suyos[0], en: "conjunto" };
  return { objeto: null, en: suyos.length ? "varios_conjuntos" : null };
}

export function actualizadoA(x: Extras, cuentaId: string | null, store: McpStore) {
  const cuenta = x.metricas?.cuentas.find((c) => c.account_id === cuentaId);
  const zona = cuenta?.zona_horaria ?? null;
  return {
    meta: isoConZona(cuenta?.diario_at, zona ?? store.timezone),
    pedidos: isoConZona(x.ventas?.pedidos_actualizados_a, store.timezone),
    zona_de_la_cuenta: zona,
    zona_de_la_tienda: store.timezone,
  };
}

export function prepararCampanas(q: {
  x: Extras;
  store: McpStore;
  today: string;
  summary: MarketingSummary;
  sources: MarketingSources;
  settings: MarketingSettings | null;
  fx: UsdRate | null;
}): PreparadoCampanas {
  const { x, store, today } = q;
  const ventanas = {
    hoy: [today],
    ayer: [shiftDate(today, -1)],
    ultimos_3_dias: unDia(shiftDate(today, -3), shiftDate(today, -1)),
    ultimos_7_dias: unDia(shiftDate(today, -7), shiftDate(today, -1)),
  };
  const asignadas = assignedCampaigns(q.summary, q.sources, q.settings);
  const fechas = x.ventas ? x.ventas.medidas.pedidos.map((d) => d.date) : [];
  const est = x.ventas
    ? estimarVentas(
        x.ventas,
        campaignSpendRows(asignadas, fechas, q.fx),
        new Map(asignadas.map((c) => [c.key, c.members])),
      )
    : null;
  const filas = new Map((x.metricas?.dias ?? []).map((d) => [`${d.object_id}|${d.date}|${Number(d.dias)}`, d]));
  const objetos = x.metricas?.objetos ?? [];
  const campanas = new Map(objetos.filter((o) => o.level === "campaign").map((o) => [o.object_id, o]));
  const conjuntos = new Map<string, ObjetoMeta[]>();
  for (const o of objetos) if (o.level === "adset") conjuntos.set(o.campaign_id, [...(conjuntos.get(o.campaign_id) ?? []), o]);
  const bases = new Map((x.metricas?.bases ?? []).map((b) => [`${b.level}|${b.object_id}`, b]));
  const cambio = x.ventas?.cambio ?? null;
  const totalesDe = (dias: string[]) => {
    const t = (x.ventas?.totales ?? []).filter((c) => dias.includes(c.cubeta));
    if (!t.length) return null;
    const suma = (k: "creados" | "reales" | "valor" | "unidades" | "multi" | "sin_valor") => t.reduce((n, c) => n + c[k], 0);
    const valor = suma("valor");
    return {
      pedidos_reales: suma("reales"),
      pedidos_creados: suma("creados"),
      ventas_reales_usd: r2(cambio ? valor / cambio.por_usd : null),
      ventas_reales_local: r2(valor),
      unidades: r1(suma("unidades")),
      pedidos_multi_unidad: suma("multi"),
      pedidos_sin_precio_guardado: suma("sin_valor"),
    };
  };
  return {
    tienda: Object.fromEntries(Object.entries(ventanas).map(([k, dias]) => [k, totalesDe(dias)])),
    de(row) {
      const cuenta = row.platform === "meta" ? x.metricas?.cuentas.find((c) => c.account_id === row.accountId) : undefined;
      const aUsd = (n: number) => asUsd(n, cuenta?.moneda ?? row.currency, q.fx);
      const ayer = cuenta ? sumarDias(cuenta.hoy, -1) : "";
      const meta = (fecha: string, dias: number) => (cuenta ? metaFila(filas.get(`${row.campaignId}|${fecha}|${dias}`)) : null);
      const bloque = (dias: string[], gasto: number | null, m: MetricasDelDia | null) => camposNuevos(est ? ventaDeCampana(est, row.key, dias) : SIN_VENTAS, cambio, gasto, m, aUsd);
      const objeto = cuenta ? campanas.get(row.campaignId) : undefined;
      const suyos = conjuntos.get(row.campaignId) ?? [];
      const dueño = dueñoDelPresupuesto(objeto, suyos);
      const base = dueño.objeto ? bases.get(`${dueño.objeto.level}|${dueño.objeto.object_id}`) : undefined;
      const aprende = objeto ? aprendizajeDe(suyos.filter((c) => c.effective_status === "ACTIVE").map((c) => c.learning_stage)) : { en_aprendizaje: null, aprendizaje_meta: null };
      const hoy = bloque(ventanas.hoy, row.today.spendUsd, meta(cuenta?.hoy ?? "", 1));
      const enUsd = (centavos: number | null | undefined) => (centavos ? aUsd(Number(centavos) / 100) : null);
      let surf: ReturnType<PreparadoCampanas["de"]>["surf"] = null;
      if (cuenta && objeto && x.metricas) {
        const creado = objeto.creado_en ? momentoEn(cuenta.zona_horaria as string, new Date(objeto.creado_en)).fecha : null;
        surf = {
          ...decidirSurf(
            {
              activa: objeto.effective_status === "ACTIVE",
              cpa_3d: row.days3.cpaReal !== null && Number.isFinite(row.days3.cpaReal) ? row.days3.cpaReal : null,
              pedidos_3d: row.days3.real,
              en_aprendizaje: aprende.en_aprendizaje,
              dias_desde_lanzamiento: creado ? Math.round((Date.parse(cuenta.hoy) - Date.parse(creado)) / 86_400_000) : null,
              hora: cuenta.hora,
              gasto_hoy: row.today.spendUsd,
              pedidos_hoy: row.today.real,
              presupuesto: enUsd(dueño.objeto?.daily_budget),
              base: enUsd(base?.daily_budget),
              subidas_hoy: x.metricas.subidas && dueño.objeto ? (x.metricas.subidas[dueño.objeto.object_id] ?? 0) : null,
              cpa_ayer: row.yesterday.cpaReal !== null && Number.isFinite(row.yesterday.cpaReal) ? row.yesterday.cpaReal : null,
              pedidos_ayer: row.yesterday.real,
              base_cambiada_hoy: Boolean(base && base.origen === "manual" && momentoEn(cuenta.zona_horaria as string, new Date(base.updated_at)).fecha === cuenta.hoy),
            },
            x.metricas.reglas,
          ),
          aplica_a: dueño.objeto ? { tipo: dueño.objeto.level as "campaign" | "adset", id: dueño.objeto.object_id } : null,
        };
        if (dueño.en === "varios_conjuntos" && surf.accion === "sin_datos") surf.motivo = "El presupuesto está en varios conjuntos: revísalos uno por uno con marketing_intradia, nivel «adset».";
      }
      return {
        raiz: {
          campana_id: row.campaignId,
          ad_account_id: row.accountId,
          en_aprendizaje: aprende.en_aprendizaje,
          aprendizaje_meta: aprende.aprendizaje_meta,
          presupuesto_base_usd: r2(enUsd(base?.daily_budget)),
          presupuesto_base_origen: base?.origen ?? null,
          presupuesto_en: dueño.en,
          datos_actualizados_a: actualizadoA(x, row.platform === "meta" ? row.accountId : null, store),
        },
        hoy,
        ayer: bloque(ventanas.ayer, row.yesterday.spendUsd, meta(ayer, 1)),
        ultimos_3_dias: bloque(ventanas.ultimos_3_dias, row.days3.spendUsd, meta(ayer, 3)),
        ultimos_7_dias: bloque(ventanas.ultimos_7_dias, row.days7.spendUsd, meta(ayer, 7)),
        surf,
      };
    },
  };
}

/* ----------------------------------------------------------- Por producto */

/**
 * Los campos nuevos de un producto: las ventas de SUS renglones y las métricas de
 * sus campañas de Meta. Métricas solo si Kairo guardó todos los días del período.
 */
export function camposDeProducto(q: { x: Extras; miembros: readonly string[]; campanas: ReadonlyArray<{ platform: string; accountId: string; id: string }>; gastoUsd: number | null; periodo: MarketingPeriod; fx: UsdRate | null }): CamposNuevos & { campanas_de_meta: number } {
  const { x } = q;
  let venta = SIN_VENTAS;
  if (x.ventas) {
    const t = { reales: 0, creados: 0, por_utm: 0, valor: 0, unidades: 0, multi: 0 };
    for (const dia of Object.values(x.ventas.productos))
      for (const k of q.miembros) {
        const p = dia[k];
        if (p) for (const campo of Object.keys(t) as Array<keyof typeof t>) t[campo] += p[campo];
      }
    venta = { ...t, por_reparto: t.reales - t.por_utm };
  }
  const deMeta = q.campanas.filter((c) => c.platform === "meta");
  const ids = new Set(deMeta.map((c) => c.id));
  const cuentas = (x.metricas?.cuentas ?? []).filter((c) => deMeta.some((m) => m.accountId === c.account_id));
  const completo = cuentas.length > 0 && deMeta.every((m) => cuentas.some((c) => c.account_id === m.accountId)) && cuentas.every((c) => c.diario_desde !== null && c.diario_desde <= q.periodo.from);
  const filas = completo ? (x.metricas?.dias ?? []).filter((d) => ids.has(d.object_id)) : [];
  // En dólares antes de sumar: un producto puede tener campañas en cuentas de otra moneda.
  const enUsd = filas.map((f) => {
    const moneda = cuentas.find((c) => c.account_id === f.account_id)?.moneda ?? null;
    const spend = asUsd(Number(f.spend), moneda, q.fx);
    return spend === null ? null : { ...f, spend, purchase_value: f.purchase_value == null ? null : asUsd(Number(f.purchase_value), moneda, q.fx) };
  });
  const suma = enUsd.every((f) => f !== null) ? sumarMetricas(enUsd as FilaMetricas[]) : null;
  const m = suma && { ...suma, reach: null, frequency: null };
  return { ...camposNuevos(venta, x.ventas?.cambio ?? null, q.gastoUsd, m, (n) => n), campanas_de_meta: ids.size };
}

/* ------------------------------------------------------------- Por anuncio */

export function camposDeAnuncio(q: {
  x: Extras;
  anuncio: { id: string; plataforma: "meta" | "tiktok" };
  ventana: { dias: 7 | 30; fechas: string[] };
  gastoUsd: number | null;
  fx: UsdRate | null;
}): CamposNuevos & { hook_rate: number | null; hold_rate: number | null } {
  const { x } = q;
  const fila = q.anuncio.plataforma === "meta" ? (x.metricas?.dias ?? []).find((d) => d.object_id === q.anuncio.id && Number(d.dias) === q.ventana.dias && d.date === x.metricas?.cuentas.find((c) => c.account_id === d.account_id)?.hoy) : undefined;
  const moneda = x.metricas?.cuentas.find((c) => c.account_id === fila?.account_id)?.moneda ?? null;
  const m = metaFila(fila);
  // A un anuncio solo se le cuentan los pedidos cuyo origen lo nombra: es un piso.
  const por = (medida: Medida): number | null =>
    x.ventas && x.ventas.origenes === "ok"
      ? x.ventas.medidas[medida].filter((d) => q.ventana.fechas.includes(d.date)).reduce((n, d) => n + (d.byAd[`${q.anuncio.plataforma}:${q.anuncio.id}`] ?? 0), 0)
      : null;
  const utm = por("pedidos");
  return {
    ...camposNuevos({ reales: utm, creados: null, por_utm: utm, por_reparto: null, valor: por("valor"), unidades: por("unidades"), multi: por("multi") }, x.ventas?.cambio ?? null, q.gastoUsd, m, (n) => asUsd(n, moneda, q.fx)),
    ...tasasDeVideo(m),
  };
}

/* --------------------------------------------------------------- Intradía */

interface FuentesIntradia {
  x: Extras & { metricas: MetricasCuerpo };
  store: McpStore;
  nivel: NivelMeta;
  fecha: string;
  ids: string[];
  limite: number;
  summary: MarketingSummary;
  sources: MarketingSources;
  settings: MarketingSettings | null;
  fx: UsdRate | null;
  /** Primer día con gasto leído: el mismo de marketing_campanas. */
  desde: string;
}

/** Pedidos y ventas de cada conjunto o anuncio: los suyos por UTM, y su parte del resto de la campaña según su gasto. */
function estimadorDeHijos(est: EstimadosPorMedida, ventas: Ventas, nivel: "adset" | "ad", gasto: AdSpendRow[], adsetDe: Map<string, string>): Record<Medida, ReturnType<typeof estimateAdRealOrders>> {
  const porConjunto = (r: Record<string, number>) => {
    const s: Record<string, number> = {};
    for (const [k, v] of Object.entries(r)) {
      const [plataforma, ad] = k.split(":");
      const conjunto = plataforma === "meta" ? adsetDe.get(ad) : undefined;
      if (conjunto) s[`meta:${conjunto}`] = (s[`meta:${conjunto}`] ?? 0) + v;
    }
    return s;
  };
  const dias = (d: RealOrderDay[]) => (nivel === "ad" ? d : d.map((x) => ({ ...x, byAd: porConjunto(x.byAd), ...(x.all ? { all: { ...x.all, byAd: porConjunto(x.all.byAd) } } : {}) })));
  return Object.fromEntries(MEDIDAS.map((m) => [m, estimateAdRealOrders({ days: dias(ventas.medidas[m]), campaigns: est[m], ads: gasto })])) as Record<Medida, ReturnType<typeof estimateAdRealOrders>>;
}

const CERO: FilaMetricas = {
  spend: 0, impressions: 0, clicks: 0, inline_link_clicks: 0, outbound_clicks: 0, landing_page_view: 0, add_to_cart: 0, initiate_checkout: 0, purchase: 0, purchase_value: 0, messaging_started: 0, video_3s_views: 0,
};

export function construirIntradia(q: FuentesIntradia) {
  const { x, nivel, fecha, fx, store } = q;
  const { metricas, ventas } = x;
  const horas = horasDelDia(fecha);
  const porObjeto = new Map<string, Map<string, FilaMetricas>>();
  for (const h of metricas.horas) {
    const m = porObjeto.get(h.object_id) ?? new Map<string, FilaMetricas>();
    m.set(`${h.date}T${String(h.hour).padStart(2, "0")}`, h);
    porObjeto.set(h.object_id, m);
  }
  const gastoDelDia = (id: string) => horas.reduce((n, h) => n + Number(porObjeto.get(id)?.get(h)?.spend ?? 0), 0);
  const cuentas = new Map(metricas.cuentas.map((c) => [c.account_id, c]));
  const objetos = metricas.objetos.filter((o) => o.level === nivel && cuentas.has(o.account_id));
  const elegidos = objetos
    .filter((o) => (q.ids.length ? q.ids.includes(o.object_id) : o.effective_status === "ACTIVE" || gastoDelDia(o.object_id) > 0))
    .sort((a, b) => gastoDelDia(b.object_id) - gastoDelDia(a.object_id));

  // El reparto: el gasto del día de cada campaña, el mismo que usa marketing_campanas.
  const asignadas = assignedCampaigns(q.summary, q.sources, q.settings);
  const gasto: SpendRow[] = campaignSpendRows(asignadas, unDia(q.desde, fecha), fx);
  const est = ventas ? estimarVentas(ventas, gastoPorHora(gasto, fecha), new Map(asignadas.map((c) => [c.key, c.members]))) : null;
  const adsetDe = new Map(metricas.objetos.filter((o) => o.level === "ad" && o.adset_id).map((o) => [o.object_id, o.adset_id as string]));
  const hijos =
    est && ventas && nivel !== "campaign"
      ? estimadorDeHijos(
          est,
          ventas,
          nivel,
          Array.from(porObjeto.keys()).flatMap((id) => {
            const fila = metricas.horas.find((h) => h.object_id === id);
            if (!fila) return [];
            const usd = asUsd(gastoDelDia(id), cuentas.get(fila.account_id)?.moneda ?? null, fx);
            return horas.map((h) => ({ platform: "meta" as const, accountId: fila.account_id, campaignId: fila.campaign_id, adId: id, date: h, spendUsd: usd }));
          }),
          adsetDe,
        )
      : null;
  const ventaDe = (o: ObjetoMeta, cubetas: string[]): VentaCampana => {
    if (!est) return SIN_VENTAS;
    if (nivel === "campaign") return ventaDeCampana(est, campaignKey("meta", o.account_id, o.campaign_id), cubetas);
    const suma = (m: Medida, campo: "orders" | "created"): number | null => {
      let n = 0;
      for (const c of cubetas) {
        const v = hijos?.[m]("meta", o.account_id, o.campaign_id, o.object_id, c)?.[campo];
        if (v == null) return null;
        n += v;
      }
      return n;
    };
    return { ...SIN_VENTAS, reales: suma("pedidos", "orders"), creados: suma("pedidos", "created"), valor: suma("valor", "orders"), unidades: suma("unidades", "orders"), multi: suma("multi", "orders") };
  };

  const dias7 = unDia(sumarDias(fecha, -7), sumarDias(fecha, -1));
  const curvaDe = (ids: string[]) =>
    curvaDeGasto(
      ids.flatMap((id) => dias7.map((d) => horasDelDia(d).map((h) => Number(porObjeto.get(id)?.get(h)?.spend ?? 0)))),
    );
  const curvaCuenta = new Map<string, number[] | null>();
  const bases = new Map(metricas.bases.map((b: BaseMeta) => [`${b.level}|${b.object_id}`, b]));

  const filas = elegidos.slice(0, q.limite).map((o) => {
    const cuenta = cuentas.get(o.account_id)!;
    const zona = cuenta.zona_horaria as string;
    const esHoy = fecha === cuenta.hoy;
    const aUsd = (n: number) => asUsd(n, cuenta.moneda, fx);
    const suyas = porObjeto.get(o.object_id);
    // Hasta qué hora leyó Kairo: una hora leída sin entrega es un 0 de verdad.
    const leida = cuenta.horas_at ? momentoEn(zona, new Date(cuenta.horas_at)) : null;
    const cubierta = (h: number) =>
      leida !== null && cuenta.diario_desde !== null && fecha >= cuenta.diario_desde && (fecha < leida.fecha || (fecha === leida.fecha && h <= leida.hora));
    const deHora = (h: number): FilaMetricas | null => suyas?.get(horas[h]) ?? (cubierta(h) ? CERO : null);
    const ultima = esHoy ? cuenta.hora : 23;
    const hijosAbo = metricas.objetos.filter((c) => c.level === "adset" && c.campaign_id === o.object_id && c.effective_status === "ACTIVE");
    const centavos =
      o.level === "ad" ? null : o.daily_budget ?? (o.level === "campaign" && o.tipo_presupuesto === "ABO" && hijosAbo.length && hijosAbo.every((c) => c.daily_budget) ? hijosAbo.reduce((n, c) => n + Number(c.daily_budget), 0) : null);
    const presupuesto = esHoy && centavos ? aUsd(Number(centavos) / 100) : null;
    const base = bases.get(`${o.level}|${o.object_id}`);
    let curva = curvaDe([o.object_id]);
    const propia = curva !== null;
    if (!curva) {
      if (!curvaCuenta.has(o.account_id)) curvaCuenta.set(o.account_id, curvaDe(metricas.objetos.filter((c) => c.level === nivel && c.account_id === o.account_id).map((c) => c.object_id)));
      curva = curvaCuenta.get(o.account_id) ?? null;
    }
    const cambio = ventas?.cambio ?? null;
    const acumuladas: FilaMetricas[] = [];
    let falta = false;
    const porHora = horas.slice(0, ultima + 1).map((cubeta, h) => {
      const fila = deHora(h);
      if (fila) acumuladas.push(fila);
      else falta = true;
      const bloque = (v: VentaCampana, m: MetricasDelDia | null) => {
        const gastoUsd = m ? aUsd(m.spend) : null;
        // El alcance y la frecuencia no existen por hora en Meta: no se ponen en null sin explicar, se omiten (ver notas).
        const { alcance: _a, frecuencia: _f, ...metaOut } = salidaMeta(m, aUsd);
        void _a, _f;
        return {
          gasto_usd: r2(gastoUsd),
          pedidos_reales: r1(v.reales),
          pedidos_creados: r1(v.creados),
          ventas_reales_usd: r2(v.valor !== null && cambio ? v.valor / cambio.por_usd : null),
          cpa_real: r2(div(gastoUsd, v.reales)),
          ...metaOut,
        };
      };
      // Con una hora sin leer antes, el acumulado sería más bajo de lo real.
      const total = falta ? null : sumarMetricas(acumuladas);
      const suma = bloque(ventaDe(o, horas.slice(0, h + 1)), total);
      return {
        hora: h,
        ...bloque(ventaDe(o, [cubeta]), fila ? sumarMetricas([fila]) : null),
        acumulado: { ...suma, gasto_esperado_usd: r2(gastoEsperado(curva, presupuesto, h, esHoy && leida?.fecha === fecha && h === leida.hora ? leida.minuto : 59)) },
      };
    });
    const cierre = porHora[porHora.length - 1]?.acumulado;
    const horaLeida = esHoy && leida?.fecha === fecha ? leida : null;
    const ritmo = esHoy ? (horaLeida ? gastoEsperado(curva, presupuesto, horaLeida.hora, horaLeida.minuto) : null) : null;
    return {
      tipo: o.level,
      id: o.object_id,
      nombre: o.nombre,
      campana_id: o.campaign_id,
      conjunto_id: o.level === "campaign" ? undefined : o.adset_id,
      ad_account_id: o.account_id,
      estado: o.effective_status,
      en_aprendizaje: o.level === "adset" ? aprendizajeDe([o.learning_stage]).en_aprendizaje : undefined,
      presupuesto_actual: presupuesto === null ? null : { usd: r2(presupuesto), en_la_moneda_de_la_cuenta: Number(centavos) / 100, moneda: cuenta.moneda },
      presupuesto_base_usd: base ? r2(aUsd(Number(base.daily_budget) / 100)) : null,
      porcentaje_presupuesto_gastado: r1(cierre?.gasto_usd != null && presupuesto ? (cierre.gasto_usd / presupuesto) * 100 : null),
      ritmo_esperado: r2(ritmo),
      ritmo_esperado_sale_de: curva ? (propia ? "sus 7 días anteriores" : "los 7 días anteriores de la cuenta") : null,
      subidas_hoy: esHoy && metricas.subidas && o.level !== "ad" ? (metricas.subidas[o.object_id] ?? 0) : null,
      acumulado_del_dia: cierre ?? null,
      por_hora: porHora,
      datos_actualizados_a: { ...actualizadoA(x, o.account_id, store), meta: isoConZona(cuenta.horas_at, zona) },
    };
  });
  return { filas, encontrados: elegidos.length };
}

/* ------------------------------------------------------------ Herramientas */

const FECHA = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
function idsDe(v: unknown, que: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 50 || v.some((i) => !/^\d{1,40}$/.test(String(i)))) throw new McpToolError(`«${que}» es una lista de hasta 50 ids de Meta (solo números, como texto).`);
  return Array.from(new Set(v.map(String)));
}

export interface AyudasSurf {
  tienda: Record<string, unknown>;
  storeOf: (args: Record<string, unknown>, ctx: McpContext) => McpStore;
  summaryOf: (ctx: McpContext, store: McpStore, p: MarketingPeriod) => Promise<MarketingSummary>;
  sourcesOf: (ctx: McpContext, store: McpStore, p: MarketingPeriod, scope: "basic" | "actions") => Promise<MarketingSources>;
  settingsOf: (ctx: McpContext, store: McpStore) => Promise<MarketingSettings | null>;
  fx: (ctx: McpContext, store: McpStore) => Promise<UsdRate | null>;
  windowPeriod: (today: string) => MarketingPeriod;
  periodOf: (args: Record<string, unknown>, today: string) => MarketingPeriod;
}

export function herramientasSurf(h: AyudasSurf): McpTool<McpContext>[] {
  return [
    {
      name: "marketing_intradia",
      title: "CPA y gasto hora por hora",
      description:
        "Un día hora por hora (0 a 23, en la zona de la cuenta publicitaria) de campañas, conjuntos o anuncios de Meta: gasto, pedidos reales y creados, ventas, CPA real de la hora y acumulado, impresiones, CPM, CTR, CPC, clics en el enlace, vistas de página, inicios de pago y mensajes. Trae además el presupuesto actual, el % gastado, el ritmo de gasto esperado a esta hora y cuándo se leyó cada fuente. Kairo lee Meta cada 15 minutos. Solo lectura.",
      inputSchema: {
        type: "object",
        properties: {
          tienda: h.tienda,
          ad_account_id: { type: "string", description: "Solo esa cuenta publicitaria. Por defecto, todas las de la tienda." },
          nivel: { type: "string", enum: ["campaign", "adset", "ad"], description: "Campañas (por defecto), conjuntos o anuncios." },
          fecha: { type: "string", description: "AAAA-MM-DD, en la zona de la cuenta. Por defecto, hoy. Hasta 10 días atrás." },
          ids: { type: "array", items: { type: "string" }, maxItems: 50, description: "Solo esos ids. Por defecto, lo activo o con gasto ese día." },
          limite: { type: "integer", minimum: 1, maximum: 50, description: "Cuántos devolver, de mayor a menor gasto. Por defecto 15." },
        },
        additionalProperties: false,
      },
      run: async (args, ctx) => {
        const ahora = ctx.now ?? new Date();
        const today = marketingDate(ahora);
        const store = h.storeOf(args, ctx);
        const nivel = (args.nivel ?? "campaign") as NivelMeta;
        if (!["campaign", "adset", "ad"].includes(nivel)) throw new McpToolError("«nivel» es campaign, adset o ad.");
        const ids = idsDe(args.ids, "ids");
        const cuenta = args.ad_account_id === undefined ? null : String(args.ad_account_id).trim().replace(/^act_/, "");
        if (cuenta !== null && !/^\d{1,40}$/.test(cuenta)) throw new McpToolError("«ad_account_id» son solo números.");
        const pedida = typeof args.fecha === "string" && args.fecha ? args.fecha : null;
        if (pedida && (!FECHA.test(pedida) || pedida > shiftDate(today, 1) || pedida < shiftDate(today, -10))) throw new McpToolError("«fecha» va como AAAA-MM-DD, de hoy a 10 días atrás.");
        const m = await leer<MetricasCuerpo>(ctx.read, `/api/marketing/metricas?store=${store.code}&vista=horas&nivel=${nivel}${pedida ? `&fecha=${pedida}` : ""}${cuenta ? `&cuenta=${cuenta}` : ""}`);
        if (!m.cuerpo) throw new McpToolError(m.pendiente ?? "No se pudieron leer las métricas por hora. Intenta en unos minutos.");
        const metricas = m.cuerpo;
        if (!metricas.cuentas.length)
          throw new McpToolError(cuenta ? `Kairo no tiene métricas por hora de la cuenta ${cuenta} en ${store.label}. Revisa el id con marketing_gasto_por_cuenta.` : `Kairo todavía no ha guardado métricas por hora de ${store.label}.`);
        const zonas = Array.from(new Set(metricas.cuentas.map((c) => c.zona_horaria as string)));
        // Cada cuenta corta el día en su zona: dos zonas no caben en la misma tabla.
        if (zonas.length > 1) throw new McpToolError(`Las cuentas de ${store.label} usan zonas distintas: pide una con ad_account_id (${metricas.cuentas.map((c) => `${c.account_id}: ${c.zona_horaria}`).join(", ")}).`);
        const zona = zonas[0];
        const fecha = pedida ?? metricas.cuentas[0].hoy;
        if (fecha > metricas.cuentas[0].hoy) throw new McpToolError(`«fecha» no puede ser futura: hoy es ${metricas.cuentas[0].hoy} en la cuenta.`);
        const ventana = h.windowPeriod(today);
        const [v, summary, sources, settings, fx] = await Promise.all([
          leer<Ventas>(ctx.read, `/api/marketing/ventas?store=${store.code}&from=${fecha}&to=${fecha}&grano=hora&zona=${encodeURIComponent(zona)}`),
          h.summaryOf(ctx, store, ventana),
          h.sourcesOf(ctx, store, ventana, "actions"),
          h.settingsOf(ctx, store),
          h.fx(ctx, store),
        ]);
        const notas: string[] = [];
        if (!v.cuerpo) notas.push("No se pudieron leer los pedidos: pedidos, ventas y CPA van en null.");
        else if (!v.cuerpo.cambio) notas.push(`No hay tipo de cambio de ${v.cuerpo.moneda} a USD: las ventas en USD van en null.`);
        for (const c of metricas.cuentas) if (c.error) notas.push(`Cuenta ${c.nombre || c.account_id}: la última lectura de Meta tuvo un problema (${c.error}).`);
        const pedido = Number(args.limite);
        const limite = Number.isInteger(pedido) && pedido >= 1 ? Math.min(pedido, 50) : 15;
        const r = construirIntradia({ x: { ventas: v.cuerpo, metricas, notas: [] }, store, nivel, fecha, ids, limite, summary, sources, settings, fx, desde: ventana.from });
        const faltan = ids.filter((i) => !metricas.objetos.some((o) => o.object_id === i && o.level === nivel));
        return {
          tienda: store.code,
          fecha,
          es_hoy: fecha === metricas.cuentas[0].hoy,
          nivel,
          zona_de_la_cuenta: zona,
          zona_de_la_tienda: store.timezone,
          ahora: isoConZona(ahora, zona),
          ventas: cambioOut(v.cuerpo),
          objetos_encontrados: r.encontrados,
          objetos: r.filas,
          ids_que_kairo_no_tiene: faltan.length ? faltan : undefined,
          notas: [
            ...notas,
            "Los pedidos de cada hora son los creados en esa hora, con su estado de ahora. Los que no traen UTM se reparten por producto según el gasto de todo el día: por eso las horas suman el día.",
            ...(nivel === "campaign" ? [] : ["En conjuntos y anuncios: sus pedidos con UTM más su parte del resto de la campaña, según su gasto del día."]),
            "Meta no da por hora el alcance, la frecuencia ni las reproducciones de video.",
            "cpa_real de una hora es null cuando no tuvo pedidos reales: mira el acumulado.",
            "ritmo_esperado = lo que a esta hora se suele llevar gastado, según la curva de los 7 días anteriores y el presupuesto actual.",
            "null = sin dato; 0 = Kairo leyó esa hora y no hubo nada.",
          ],
        };
      },
    },
    {
      name: "marketing_historial_cambios",
      title: "Historial de cambios de presupuesto y estado",
      description:
        "Cada cambio de presupuesto o de estado de campañas, conjuntos y anuncios de Meta: cuánto o cómo estaba, cómo quedó, a qué hora, quién lo hizo (una clave de Kairo, alguien desde la pantalla de Kairo, alguien desde Ads Manager, o Meta) y el motivo si se anotó. Solo lectura.",
      inputSchema: {
        type: "object",
        properties: {
          tienda: h.tienda,
          desde: { type: "string", description: "Primer día, AAAA-MM-DD. Por defecto, hace 2 días." },
          hasta: { type: "string", description: "Último día, AAAA-MM-DD. Por defecto, hoy." },
          ids: { type: "array", items: { type: "string" }, maxItems: 50, description: "Solo esas campañas, conjuntos o anuncios." },
          tipo: { type: "string", enum: ["presupuesto", "presupuesto_base", "estado", "copia"], description: "Solo ese tipo de cambio." },
          limite: { type: "integer", minimum: 1, maximum: 500, description: "Cuántos devolver, los más nuevos primero. Por defecto 100." },
        },
        additionalProperties: false,
      },
      run: async (args, ctx) => {
        const today = marketingDate(ctx.now);
        const store = h.storeOf(args, ctx);
        const p = h.periodOf({ desde: args.desde || shiftDate(today, -2), hasta: args.hasta }, today);
        const ids = idsDe(args.ids, "ids");
        const r = (await ctx.read(`/api/marketing/historial?${periodQuery(p, store.code)}${ids.length ? `&ids=${ids.join(",")}` : ""}`)) as {
          zona: string;
          cambios: CambioHistorial[];
          total: number;
          meta_actualizado_a: string | null;
        };
        const filtrados = r.cambios.filter((c) => !args.tipo || c.tipo === args.tipo);
        const pedido = Number(args.limite);
        const limite = Number.isInteger(pedido) && pedido >= 1 ? Math.min(pedido, 500) : 100;
        return {
          tienda: store.code,
          periodo: { desde: p.from, hasta: p.to },
          zona_horaria: r.zona,
          cambios_encontrados: filtrados.length,
          cambios: filtrados.slice(0, limite).map((c) => ({
            cuando: isoConZona(c.cambiado_en, r.zona),
            tipo: c.tipo,
            objeto: c.nivel,
            id: c.objeto_id,
            nombre: c.nombre,
            ad_account_id: c.ad_account_id,
            antes: c.antes,
            despues: c.despues,
            moneda: c.moneda,
            quien: c.quien,
            desde_donde: c.desde === "conector" ? "conector de Kairo" : c.desde === "kairo" ? "pantalla de Kairo" : "Meta",
            motivo: c.motivo,
            resultado: c.resultado === true ? "hecho" : c.resultado === false ? "rechazado: no cambió" : "no se supo",
          })),
          datos_actualizados_a: { meta: isoConZona(r.meta_actualizado_a, r.zona), kairo: isoConZona(ctx.now ?? new Date(), r.zona) },
          notas: [
            ...(r.total > r.cambios.length ? [`Hay ${r.total} cambios en el período: pide menos días para verlos todos.`] : []),
            ...(r.meta_actualizado_a ? ["Lo que se cambia desde Ads Manager aparece con hasta una hora de atraso. Lo hecho desde Kairo, en un par de minutos."] : ["Kairo todavía no lee el historial de Meta: aquí solo sale lo hecho desde Kairo."]),
            "Los presupuestos van en la moneda de la cuenta.",
          ],
        };
      },
    },
  ];
}
