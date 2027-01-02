// Herramientas del conector MCP de Kairo: Marketing, solo lectura (04/12/2026).
//
// Cada herramienta lee las MISMAS rutas que la pantalla de Marketing
// (/api/marketing/summary, sources, control, settings, changes,
// charlie-settings) y arma las cifras con las mismas funciones puras, así el
// asistente ve los números que ve el dueño. `MarketingReader` es quien trae
// cada ruta (en producción, con una sesión de servicio de solo Marketing; en
// las pruebas, datos fijos).
//
// Nada de aquí escribe. Solo agregados: ningún nombre, teléfono ni pedido.
import type { MarketingSummary } from "./marketing";
import { buildActionQueue } from "./marketing-action-queue";
import { accountLabel, buildCampaignActionRows, type CampaignActionRow, type Window } from "./marketing-actions";
import { buildAdRows, filtrarAnuncios } from "./kairo-mcp-anuncios";
import type { CharlieReport } from "./marketing-charlie-types";
import type { UsdRate } from "./marketing-charlie-types";
import {
  buildCpaTrend,
  buildOverspend,
  readCpaTrend,
  trendReadingText,
} from "./marketing-cpa-trend";
import { marketingDate, marketingPeriod, periodQuery, shiftDate, type MarketingPeriod } from "./marketing-dates";
import {
  buildCampaignDecisions,
  decisionChanges,
  decisionRulesFor,
  type DecisionRules,
} from "./marketing-decisions";
import {
  cpaTargetOf,
  cpaTargetText,
  targetsWithCpa,
  type CpaTarget,
} from "./marketing-cpa-target";
import type { MarketingTargets } from "./marketing-targets";
import { buildMarketingIntelligence } from "./marketing-intelligence";
import { periodGoals } from "./marketing-period-goals";
import { cpaByBasis, cpaOrderBases, realCpa } from "./marketing-real-cpa";
import type { MarketingControl } from "./marketing-real-orders";
import { buildProductHighlights, dailyRealSeries } from "./marketing-resumen";
import type { MarketingSettings } from "./marketing-settings-types";
import type { ManualCampaignChange, MarketingSources } from "./marketing-source-types";
import { summaryClockZones } from "./marketing-stores";
import { MARKETING_TARGETS as t } from "./marketing-targets";
import { reportChannel } from "./marketing-team-report";
import { asUsd } from "./marketing-usd-rate";
import { McpToolError, type McpTool } from "./kairo-mcp";
import { actualizadoA, camposDeAnuncio, camposDeProducto, cambioOut, extrasDe, herramientasSurf, NOTAS_SURF, prepararCampanas } from "./kairo-mcp-surf";

/** Trae el JSON de una ruta interna de Marketing (solo GET). */
export type MarketingReader = (path: string) => Promise<unknown>;

export interface McpStore {
  code: string;
  label: string;
  country: string;
  currency: string;
  timezone: string;
}

export interface McpContext {
  stores: McpStore[];
  read: MarketingReader;
  now?: Date;
}

const r2 = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;
const r1 = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? null : Math.round(value * 10) / 10;
const pct = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? null : Math.round(value * 1000) / 10;

const FECHA = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function storeOf(args: Record<string, unknown>, ctx: McpContext): McpStore {
  const pedida = typeof args.tienda === "string" ? args.tienda.trim().toLowerCase() : "";
  if (!pedida && ctx.stores.length === 1) return ctx.stores[0];
  const store = ctx.stores.find((s) => s.code === pedida);
  if (!store)
    throw new McpToolError(
      `Indica la tienda: ${ctx.stores.map((s) => `"${s.code}" (${s.label})`).join(", ")}.`,
    );
  return store;
}

/** Período pedido; por defecto, el mes en curso hasta hoy. Máximo 93 días, sin fechas futuras. */
function periodOf(args: Record<string, unknown>, today: string): MarketingPeriod {
  const desde = typeof args.desde === "string" && args.desde ? args.desde : `${today.slice(0, 8)}01`;
  const hasta = typeof args.hasta === "string" && args.hasta ? args.hasta : today;
  if (!FECHA.test(desde) || !FECHA.test(hasta))
    throw new McpToolError("Las fechas van como AAAA-MM-DD (por ejemplo, 2026-12-01).");
  if (hasta > today) throw new McpToolError(`«hasta» no puede ser futuro (hoy es ${today}).`);
  const period = desde <= hasta ? marketingPeriod(desde, hasta) : null;
  if (!period) throw new McpToolError("El rango debe tener entre 1 y 93 días, con «desde» antes de «hasta».");
  return period;
}

const windowPeriod = (today: string) => marketingPeriod(shiftDate(today, -13), today)!;

async function fx(ctx: McpContext, store: McpStore): Promise<UsdRate | null> {
  const settings = (await ctx.read(`/api/marketing/charlie-settings?store=${store.code}`).catch(() => null)) as {
    fx?: UsdRate | null;
  } | null;
  return settings?.fx ?? null;
}
/**
 * La meta de CPA de la tienda (16 % del ticket promedio de 30 días,
 * lib/marketing-cpa-target.ts) con las metas y las reglas que salen de ella.
 * Sin la ruta, la meta fija.
 */
async function goalOf(
  ctx: McpContext,
  store: McpStore,
): Promise<{ cpa: CpaTarget; t: MarketingTargets; rules: DecisionRules }> {
  const body = (await ctx.read(`/api/marketing/target?store=${store.code}`).catch(() => null)) as {
    target?: CpaTarget | null;
  } | null;
  const cpa = body?.target ?? cpaTargetOf(null, null);
  return { cpa, t: targetsWithCpa(cpa.cpaUsd, store.code), rules: decisionRulesFor(cpa.cpaUsd) };
}

function rulesText(rules: DecisionRules, t: MarketingTargets) {
  return {
    escalar: `CPA real de 3 días ≤ USD ${rules.targetCpaUsd} con ${rules.scaleMinRealOrders} o más pedidos reales`,
    bajar: `CPA real de 3 días sobre USD ${rules.targetCpaUsd} y hasta USD ${rules.lowerMaxCpaUsd}`,
    apagar: `CPA real de 3 días sobre USD ${rules.lowerMaxCpaUsd}, o USD ${rules.killNoOrdersSpendUsd} o más de gasto sin pedidos reales`,
    frenos_para_bajar_o_apagar: `No se baja ni se apaga con menos de USD ${rules.cutMinSpendUsd} de gasto en los 3 días, ni cuando el CPA real de los últimos ${rules.confirmWindowDays} días completos está dentro de la meta (queda en "mantener")`,
    muestra_minima: `Un día o un producto se evalúa con ${t.evalMinRealOrders} o más pedidos reales, o con USD ${r2(t.evalSpendMultiple * t.cpaUsd)} de gasto`,
  };
}

const summaryOf = (ctx: McpContext, store: McpStore, period: MarketingPeriod) =>
  ctx.read(`/api/marketing/summary?${periodQuery(period, store.code)}`) as Promise<MarketingSummary>;
const sourcesOf = (ctx: McpContext, store: McpStore, period: MarketingPeriod, scope: "basic" | "actions") =>
  ctx.read(`/api/marketing/sources?${periodQuery(period, store.code)}&scope=${scope}`) as Promise<MarketingSources>;
const controlOf = (ctx: McpContext, store: McpStore, period: MarketingPeriod) =>
  ctx.read(`/api/marketing/control?${periodQuery(period, store.code)}`) as Promise<MarketingControl>;
const settingsOf = (ctx: McpContext, store: McpStore) =>
  ctx.read(`/api/marketing/settings?store=${store.code}`).catch(() => null) as Promise<MarketingSettings | null>;

const sourceState = (sources: MarketingSources, platform: "meta" | "tiktok") => {
  const source = sources[platform];
  if (source.status === "ready" && source.notConnected) return "no_conectado";
  return source.status === "ready" ? "ok" : source.status === "pending" ? "pendiente" : "sin_datos";
};

/** ¿Gasto y pedidos medidos con el mismo calendario? Si no, las cifras son orientativas (≈). */
function alignedOf(data: MarketingSummary, sources: MarketingSources): boolean {
  const zones = summaryClockZones(data);
  return (
    !sources.meta.data?.unavailable?.length &&
    (["meta", "tiktok"] as const).every(
      (p) => sources[p].status === "ready" && (sources[p].data?.accounts ?? []).every((a) => zones.has(a.timezone)),
    )
  );
}

const DEFINICIONES = {
  pedidos_creados: "Pedidos creados en el período (día de Costa Rica), sin los «Testeos».",
  pedidos_reales: "Creados menos anulados, con el estado de hoy. Los últimos 2 días todavía pueden bajar.",
  gasto: "Gasto en pauta de Meta + TikTok, en USD. TikTok llega con un día de atraso.",
  cpa_real: "Gasto ÷ pedidos reales. Es combinado: todo el gasto contra todos los pedidos reales de la tienda.",
  cpa_con_todos_los_pedidos: "Gasto ÷ pedidos creados, anulados incluidos. Siempre es el más bajo.",
  cpa_por_entregado: "Gasto ÷ pedidos entregados a hoy. Baja a medida que se entregan los abiertos.",
  por_campana: "Los pedidos con UTM van a su campaña; el resto se reparte por producto según el gasto del día. Por eso es una estimación (aproximado = true).",
  no_es: "No es el CPA del píxel de Meta: no usa las compras que reporta la plataforma.",
};

const windowOut = (w: Window) => ({
  gasto_usd: r2(w.spendUsd),
  pedidos_reales: r1(w.real),
  pedidos_creados: r1(w.created),
  cpa_real: r2(w.cpaReal),
  cpa_con_todos_los_pedidos: r2(w.cpaAll),
  compras_pixel: w.pixel,
  cpa_pixel: r2(w.cpaPixel),
  parcial: w.partial,
});

const TIENDA = {
  type: "string",
  description: "Código de la tienda (ver kairo_tiendas), por ejemplo \"mireva-cr\".",
};
const PERIODO = {
  desde: { type: "string", description: "Primer día, AAAA-MM-DD. Por defecto, el día 1 del mes en curso." },
  hasta: { type: "string", description: "Último día, AAAA-MM-DD. Por defecto, hoy. Máximo 93 días." },
};

export const MARKETING_TOOLS: McpTool<McpContext>[] = [
  {
    name: "kairo_tiendas",
    title: "Tiendas, metas y definiciones",
    description:
      "Lista las tiendas disponibles en este conector, las metas de Marketing (CPA, pedidos y gasto por día) y cómo se calcula cada cifra. Úsala primero.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (_args, ctx) => {
      const goals = await Promise.all(ctx.stores.map((s) => goalOf(ctx, s)));
      return {
        hoy: marketingDate(ctx.now),
        zona_horaria_de_los_pedidos: "America/Costa_Rica",
        tiendas: ctx.stores.map((s, i) => ({
          tienda: s.code,
          nombre: s.label,
          pais: s.country,
          moneda_de_venta: s.currency,
          meta_cpa_real_usd: goals[i].cpa.cpaUsd,
          de_donde_sale_la_meta: cpaTargetText(goals[i].cpa),
          reglas_de_decision: rulesText(goals[i].rules, goals[i].t),
        })),
        metas: {
          cpa_real: "Cada tienda tiene la suya: el 16 % de su ticket promedio de los últimos 30 días completos, en USD (ver «tiendas»). Con pocos pedidos o sin tipo de cambio, USD 8.5 fija.",
          pedidos_reales_por_dia: t.dailyOrders,
          gasto_por_dia_usd: t.dailySpendUsd,
          nota: "Pedidos y gasto por día son las metas de Mireva Costa Rica; se usan igual en las demás tiendas.",
        },
        definiciones: DEFINICIONES,
      };
    },
  },
  {
    name: "marketing_resumen",
    title: "Resumen del período",
    description:
      "Pedidos creados, reales, anulados y entregados; gasto en Meta y TikTok; CPA real, CPA con todos los pedidos y CPA por entregado; avance contra las metas y pedidos por día. Es la tarjeta «¿Llegamos a la meta?» de Kairo.",
    inputSchema: {
      type: "object",
      properties: { tienda: TIENDA, ...PERIODO },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const today = marketingDate(ctx.now);
      const store = storeOf(args, ctx);
      const period = periodOf(args, today);
      const [data, sources, rate, goal] = await Promise.all([
        summaryOf(ctx, store, period),
        sourcesOf(ctx, store, period, "basic"),
        fx(ctx, store),
        goalOf(ctx, store),
      ]);
      const meta = reportChannel(sources, "meta", rate),
        tiktok = reportChannel(sources, "tiktok", rate);
      const spend = meta.spend != null && tiktok.spend != null ? meta.spend + tiktok.spend : null;
      const cpa = realCpa(spend, data.totals.generated, data.totals.annulled);
      const bases = cpaOrderBases(data.totals);
      const otros = cpaByBasis(spend, bases);
      const goals = periodGoals({ period: data.period, today, realOrders: cpa.real, spendUsd: spend, cpaReal: cpa.cpaReal, targets: goal.t });
      const aligned = alignedOf(data, sources);
      const pixel = meta.purchases ?? meta.conversions;
      return {
        tienda: store.code,
        periodo: { desde: period.from, hasta: period.to, dias: period.days, incluye_hoy: goals.includesToday },
        pedidos: {
          creados: bases.created,
          reales: bases.real,
          anulados: bases.created - bases.real,
          entregados: bases.delivered,
          aun_sin_cerrar: bases.open,
        },
        gasto_usd: { meta: r2(meta.spend), tiktok: r2(tiktok.spend), total: r2(spend) },
        cpa_usd: {
          real: r2(cpa.cpaReal),
          con_todos_los_pedidos: r2(otros.all),
          por_entregado: r2(otros.delivered),
          pixel_de_meta: r2(meta.spend != null && pixel ? meta.spend / pixel : null),
        },
        metas: {
          cpa_real_usd: goal.cpa.cpaUsd,
          de_donde_sale_la_meta: cpaTargetText(goal.cpa),
          cpa_sobre_la_meta: goals.cpa.over,
          pedidos_reales_meta: goals.orders.goal,
          pedidos_reales_avance_pct: pct(goals.orders.progress),
          gasto_meta_usd: goals.spend.goal,
          gasto_avance_pct: pct(goals.spend.progress),
        },
        aproximado: !aligned,
        nota_aproximado: aligned
          ? null
          : "Alguna cuenta publicitaria usa otra zona horaria o Meta no devolvió una cuenta: el CPA es orientativo.",
        fuentes: { meta: sourceState(sources, "meta"), tiktok: sourceState(sources, "tiktok") },
        por_dia: dailyRealSeries(data.daily, today).map((d) => ({
          fecha: d.date,
          creados: d.created,
          reales: d.real,
          en_curso: d.inProgress,
        })),
      };
    },
  },
  {
    name: "marketing_tendencia_cpa",
    title: "Tendencia del CPA por día (14 días)",
    description:
      "CPA real y CPA con todos los pedidos de cada uno de los últimos 14 días, con el gasto del día en Meta y TikTok, y una lectura: si el CPA sube o baja y si viene con más gasto (escalar) o sin gastar más.",
    inputSchema: { type: "object", properties: { tienda: TIENDA }, additionalProperties: false },
    run: async (args, ctx) => {
      const today = marketingDate(ctx.now);
      const store = storeOf(args, ctx);
      const window = windowPeriod(today);
      const [control, sources, rate, goal] = await Promise.all([
        controlOf(ctx, store, window),
        sourcesOf(ctx, store, window, "actions"),
        fx(ctx, store),
        goalOf(ctx, store),
      ]);
      const days = buildCpaTrend({ days: control.days, sources, fx: rate, today, t: goal.t });
      const reading = readCpaTrend(days, goal.t);
      const text = trendReadingText(reading, goal.t);
      return {
        tienda: store.code,
        meta_cpa_real_usd: goal.cpa.cpaUsd,
        lectura: {
          titulo: text.title,
          detalle: text.detail,
          con_todos_los_pedidos: text.all,
          dias_seguidos_sobre_la_meta: reading.streakOver,
          cambio_cpa_real_pct: pct(reading.cpaChange),
          cambio_cpa_con_todos_pct: pct(reading.cpaAllChange),
          cambio_gasto_diario_pct: pct(reading.spendChange),
        },
        por_dia: days.map((d) => ({
          fecha: d.date,
          pedidos_creados: d.created,
          pedidos_reales: d.real,
          gasto_meta_usd: r2(d.meta),
          gasto_tiktok_usd: r2(d.tiktok),
          gasto_total_usd: r2(d.spendUsd),
          cpa_real: r2(d.cpa),
          cpa_con_todos_los_pedidos: r2(d.cpaAll),
          hoy_en_curso: d.today,
          dia_abierto: d.open,
          datos_suficientes: d.enough,
          falta_gasto_de: d.missing,
        })),
        notas: [
          "dia_abierto = todavía pueden anularse pedidos: el CPA real de ese día puede subir.",
          "datos_suficientes = false: no evalúes ese día (pocos pedidos y poco gasto).",
          "Sin el gasto de una plataforma no hay CPA ese día (null), para no mostrar uno más bajo de lo real.",
        ],
      };
    },
  },
  {
    name: "marketing_productos",
    title: "CPA y stock por producto",
    description:
      "Por producto del período: pedidos reales y creados, gasto de sus campañas, CPA real, CPA con todos los pedidos, cobertura de stock y si conviene empujar o frenar. Incluye qué productos concentran el gasto por encima de la meta y cuáles todavía no tienen datos suficientes.",
    inputSchema: {
      type: "object",
      properties: { tienda: TIENDA, ...PERIODO },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const today = marketingDate(ctx.now);
      const store = storeOf(args, ctx);
      const period = periodOf(args, today);
      const [data, sources, settings, rate, goal, x] = await Promise.all([
        summaryOf(ctx, store, period),
        sourcesOf(ctx, store, period, "basic"),
        settingsOf(ctx, store),
        fx(ctx, store),
        goalOf(ctx, store),
        extrasDe(ctx, store, `from=${period.from}&to=${period.to}`, `vista=dias&nivel=campaign&from=${period.from}&to=${period.to}`),
      ]);
      const model = buildMarketingIntelligence(data, sources, settings, goal.cpa.cpaUsd);
      const products = buildProductHighlights({
        summary: data,
        campaigns: model.campaigns,
        stock: sources.shiphero.status === "ready" ? (sources.shiphero.data?.stock ?? null) : null,
        fx: rate,
        settingsReady: Boolean(settings),
        aligned: alignedOf(data, sources),
        limit: 500,
        t: goal.t,
      });
      const overspend = buildOverspend(products, goal.t);
      return {
        tienda: store.code,
        periodo: { desde: period.from, hasta: period.to, dias: period.days },
        meta_cpa_real_usd: goal.cpa.cpaUsd,
        campanas_sin_producto_asignado: model.unmapped,
        productos: products.map((p) => ({
          producto: p.name,
          pedidos_reales: p.realOrders,
          pedidos_creados: p.created,
          gasto_usd: r2(p.spendUsd),
          cpa_real: p.cpaReal != null && Number.isFinite(p.cpaReal) ? r2(p.cpaReal) : null,
          cpa_con_todos_los_pedidos: r2(p.spendUsd != null && p.created > 0 ? p.spendUsd / p.created : null),
          nota_cpa:
            p.cpaReal != null && !Number.isFinite(p.cpaReal) ? "Gasto sin pedidos reales" : p.cpaNote,
          aproximado: p.approximate,
          etiqueta: p.tag,
          motivo: p.reason,
          stock: { unidades: p.coverage.available, dias_de_cobertura: r1(p.coverage.days), estado: p.coverage.label },
          ...camposDeProducto({ x, miembros: p.members, campanas: p.campaigns.map((i) => model.campaigns[i]), gastoUsd: p.spendUsd, periodo: period, fx: rate }),
        })),
        ventas: cambioOut(x.ventas),
        datos_actualizados_a: (x.metricas?.cuentas ?? []).map((c) => ({ ad_account_id: c.account_id, ...actualizadoA(x, c.account_id, store) })),
        notas: [
          ...x.notas,
          ...NOTAS_SURF.slice(0, 1),
          "Ventas y unidades de un producto: solo sus renglones de cada pedido. Impresiones, clics y demás: la suma de sus campañas de Meta; en null si Kairo no guardó todos los días del período.",
          "alcance y frecuencia van en null: Meta no permite sumarlos entre campañas ni días.",
        ],
        gasto_sobre_la_meta: {
          total_usd: overspend.totalExcessUsd,
          explicacion: "gasto − meta × pedidos reales, solo productos con datos suficientes",
          concentracion: overspend.over.length
            ? `${overspend.cut} producto(s) concentran el ${pct(overspend.cutShare)} % del gasto sobre la meta`
            : "Ningún producto con datos suficientes gasta por encima de la meta",
          productos: overspend.over.map((row) => ({
            producto: row.name,
            exceso_usd: row.excessUsd,
            parte_pct: pct(row.share),
            cpa_real: r2(row.cpaReal),
            cpa_con_todos_los_pedidos: r2(row.cpaAll),
          })),
          dentro_de_la_meta: overspend.within,
          sin_datos_suficientes: overspend.pending.map((p) => ({
            producto: p.name,
            pedidos_reales: p.realOrders,
            gasto_usd: p.spendUsd,
            le_faltan_pedidos: p.missingOrders,
            o_le_falta_gasto_usd: p.missingSpendUsd,
          })),
          sin_campana_asignada: overspend.unassigned,
        },
      };
    },
  },
  {
    name: "marketing_campanas",
    title: "Campañas: gasto, CPA y qué hacer",
    description:
      "Cada campaña de Meta y TikTok con su producto, presupuesto diario y, para hoy, ayer, 3 días y 7 días: gasto, pedidos reales y creados estimados, CPA real, CPA con todos los pedidos y CPA del píxel. Incluye la decisión de Kairo con las reglas de 3 días (escalar, bajar, apagar, en aprendizaje, mantener) y su porqué.",
    inputSchema: {
      type: "object",
      properties: {
        tienda: TIENDA,
        solo_con_gasto: {
          type: "boolean",
          description: "true (por defecto): solo campañas con gasto en los últimos 7 días.",
        },
        plataforma: { type: "string", enum: ["meta", "tiktok"], description: "Solo una plataforma. Por defecto, las dos." },
        limite: {
          type: "integer",
          minimum: 1,
          maximum: 300,
          description: "Cuántas campañas devolver, ordenadas por gasto de 3 días. Por defecto 80.",
        },
      },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const today = marketingDate(ctx.now);
      const store = storeOf(args, ctx);
      const window = windowPeriod(today);
      const [data, sources, control, settings, changes, rate, goal, x] = await Promise.all([
        summaryOf(ctx, store, window),
        sourcesOf(ctx, store, window, "actions"),
        controlOf(ctx, store, window),
        settingsOf(ctx, store),
        ctx.read(`/api/marketing/changes?store=${store.code}&days=30`).catch(() => null) as Promise<{
          changes?: ManualCampaignChange[];
        } | null>,
        fx(ctx, store),
        goalOf(ctx, store),
        extrasDe(ctx, store, `from=${window.from}&to=${window.to}`, "vista=ventanas&nivel=campaign"),
      ]);
      const manual = changes?.changes ?? [];
      const built = buildCampaignActionRows({
        summary: data,
        sources,
        control,
        settings,
        manualChanges: manual,
        fx: rate,
        now: new Date(control.generatedAt),
        targets: goal.t,
      });
      const rows: CampaignActionRow[] = [...built.meta, ...built.tiktok];
      const decisions = buildCampaignDecisions({
        rows,
        changes: decisionChanges(sources.meta.data?.accounts ?? [], manual),
        now: new Date(control.generatedAt),
        rules: goal.rules,
      });
      const queue = new Map(
        buildActionQueue({ campaigns: decisions, creatives: null, rules: goal.rules }).map((i) => [i.key, i]),
      );
      const byKey = new Map(decisions.map((d) => [d.key, d]));
      const nuevo = prepararCampanas({ x, store, today, summary: data, sources, settings, fx: rate });
      const soloConGasto = args.solo_con_gasto !== false;
      const plataforma = args.plataforma === "meta" || args.plataforma === "tiktok" ? args.plataforma : null;
      const pedido = Number(args.limite);
      const limite = Number.isInteger(pedido) && pedido >= 1 ? Math.min(pedido, 300) : 80;
      const visibles = rows
        .filter((row) => !plataforma || row.platform === plataforma)
        .filter((row) => !soloConGasto || (row.days7.spendUsd ?? 0) > 0 || (row.today.spendUsd ?? 0) > 0)
        .sort((a, b) => (b.days3.spendUsd ?? 0) - (a.days3.spendUsd ?? 0));
      return {
        tienda: store.code,
        calculado: control.generatedAt,
        ventana: { desde: window.from, hasta: window.to },
        meta_cpa_real_usd: goal.cpa.cpaUsd,
        reglas_de_decision: rulesText(goal.rules, goal.t),
        campanas_totales: rows.length,
        campanas_que_cumplen_el_filtro: visibles.length,
        campanas: visibles.slice(0, limite).map((row) => {
            const d = byKey.get(row.key);
            const q = queue.get(row.key);
            const n = nuevo.de(row);
            return {
              campana: row.name,
              plataforma: row.platform,
              cuenta: row.accountLabel,
              tipo: row.type,
              estado: row.status,
              producto: row.product?.name ?? null,
              presupuesto_diario: row.dailyBudget,
              moneda_del_presupuesto: row.currency,
              presupuesto_diario_usd: r2(asUsd(row.dailyBudget, row.currency, rate)),
              puja_cost_cap: row.bid,
              puja_cost_cap_usd: r2(asUsd(row.bid, row.currency, rate)),
              pujas_distintas_por_conjunto: row.bidMixed || undefined,
              datos_de_gasto_hasta: row.dataThrough,
              decision: d
                ? {
                    accion: d.action,
                    etiqueta: d.label,
                    porque: q?.why ?? d.detail,
                    presupuesto_sugerido: d.suggestedBudget,
                    aviso_de_hoy: d.todayAlert,
                    aproximado: d.approximate,
                    surf_scaling: n.surf,
                  }
                : null,
              ...n.raiz,
              hoy: { ...windowOut(row.today), ...n.hoy },
              ayer: { ...windowOut(row.yesterday), ...n.ayer },
              ultimos_3_dias: { ...windowOut(row.days3), ...n.ultimos_3_dias },
              ultimos_7_dias: { ...windowOut(row.days7), ...n.ultimos_7_dias },
            };
        }),
        total_de_la_tienda: nuevo.tienda,
        ventas: cambioOut(x.ventas),
        reglas_surf_scaling: x.metricas?.reglas ?? null,
        notas: [
          ...built.notes,
          DEFINICIONES.por_campana,
          ...x.notas,
          ...NOTAS_SURF,
          "total_de_la_tienda son todos los pedidos reales del módulo de pedidos. La suma de las campañas puede ser menor: lo que no tiene campaña asignada no se reparte.",
          "decision.surf_scaling es una sugerencia con las reglas de surf scaling de la tienda. Kairo no cambia el presupuesto solo.",
        ],
        fuentes: {
          meta: built.unavailable.meta ?? "ok",
          tiktok: built.unavailable.tiktok ?? sourceState(sources, "tiktok"),
        },
      };
    },
  },
  {
    name: "marketing_anuncios",
    title: "Anuncios: gasto, compras, CPA, frecuencia y CTR (7 y 30 días)",
    description:
      "Cada anuncio de Meta y TikTok con su conjunto, campaña, cuenta, estado y enlace a la publicación, y para los últimos 7 y 30 días: gasto (moneda de la cuenta y USD), impresiones, clics (todos), CTR, frecuencia promedio diaria, compras del píxel y CPA del píxel, y los pedidos reales con UTM de ese anuncio. Sirve para comparar ángulos y creativos de un producto: usa `buscar` con el nombre del producto o de la campaña (varios separados por coma).",
    inputSchema: {
      type: "object",
      properties: {
        tienda: TIENDA,
        buscar: {
          type: "string",
          description: "Texto a buscar en el nombre de la campaña, el conjunto o el anuncio (sin importar tildes ni mayúsculas). Varios separados por coma, p. ej. \"fat burn, cayena\".",
        },
        solo_con_gasto: { type: "boolean", description: "true (por defecto): solo anuncios con gasto en los últimos 30 días." },
        limite: {
          type: "integer",
          minimum: 1,
          maximum: 300,
          description: "Cuántos anuncios devolver, ordenados por gasto de 7 días. Por defecto 60.",
        },
      },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const today = marketingDate(ctx.now);
      const store = storeOf(args, ctx);
      const from = shiftDate(today, -29);
      const period = marketingPeriod(from, today)!;
      const [report, control, settings, rate, x] = await Promise.all([
        ctx.read(`/api/marketing/charlie?${periodQuery(period, store.code)}&scope=ads`) as Promise<CharlieReport>,
        controlOf(ctx, store, period).catch(() => null),
        settingsOf(ctx, store),
        fx(ctx, store),
        extrasDe(ctx, store, `from=${from}&to=${today}`, "vista=ventanas&nivel=ad"),
      ]);
      if (report.status !== "ready" || !report.data) {
        throw new McpToolError(report.message || "Meta no respondió con los anuncios. Intenta en unos minutos.");
      }
      const labels = settings?.accountLabels ?? [];
      const rows = buildAdRows({
        accounts: report.data.accounts,
        today,
        fx: rate,
        control,
        accountName: (platform, id, name) => accountLabel(platform, id, name, labels),
      });
      const buscar = typeof args.buscar === "string" ? args.buscar : "";
      const visibles = filtrarAnuncios(rows, buscar, args.solo_con_gasto !== false);
      const objetos = new Map((x.metricas?.objetos ?? []).filter((o) => o.level === "ad").map((o) => [o.object_id, o]));
      const fechasDe = (dias: number) => Array.from({ length: dias }, (_, i) => shiftDate(today, -i));
      const pedido = Number(args.limite);
      const limite = Number.isInteger(pedido) && pedido >= 1 ? Math.min(pedido, 300) : 60;
      return {
        tienda: store.code,
        ventana: { ultimos_30_dias: { desde: from, hasta: today }, ultimos_7_dias: { desde: shiftDate(today, -6), hasta: today } },
        anuncios_totales: rows.length,
        anuncios_que_cumplen_el_filtro: visibles.length,
        anuncios: visibles.slice(0, limite).map((a) => {
          const guardado = a.plataforma === "meta" ? objetos.get(a.anuncio_id) : undefined;
          const de = (dias: 7 | 30, gastoUsd: number | null) =>
            camposDeAnuncio({ x, anuncio: { id: a.anuncio_id, plataforma: a.plataforma }, ventana: { dias, fechas: fechasDe(dias) }, gastoUsd, fx: rate });
          return {
            ...a,
            conjunto_id: guardado?.adset_id ?? null,
            campana_id: guardado?.campaign_id ?? null,
            ad_account_id: guardado?.account_id ?? null,
            estado_revision: guardado?.estado_revision ?? null,
            motivo_rechazo: guardado?.motivo_rechazo ?? null,
            // Lo que ya existía manda: los campos nuevos no lo pisan.
            ultimos_7_dias: { ...de(7, a.ultimos_7_dias.gasto_usd), ...a.ultimos_7_dias },
            ultimos_30_dias: { ...de(30, a.ultimos_30_dias.gasto_usd), ...a.ultimos_30_dias },
          };
        }),
        ventas: cambioOut(x.ventas),
        datos_actualizados_a: (x.metricas?.cuentas ?? []).map((c) => ({ ad_account_id: c.account_id, ...actualizadoA(x, c.account_id, store) })),
        notas: [
          ...x.notas,
          ...NOTAS_SURF.slice(0, 1),
          "ventas_reales, unidades y roas_real de un anuncio: solo los pedidos cuyo origen lo nombra (un piso). Por eso pedidos_por_reparto va en null.",
          "hook_rate = vistas de 3 segundos ÷ impresiones; hold_rate = ThruPlay ÷ vistas de 3 segundos. En %, y null si el anuncio no es un video.",
          "frecuencia y alcance: los de la ventana completa, como Ads Manager.",
          "Compras y CPA del píxel: atribución de Meta (7 días clic / 1 día vista), como Ads Manager.",
          "pedidos_con_utm_del_anuncio: pedidos reales cuyo origen nombra ese anuncio. Es un piso: los pedidos de la campaña sin UTM no se reparten aquí (ver marketing_campanas para el CPA real de la campaña).",
          "frecuencia_promedio_diaria: promedio de la frecuencia de cada día, ponderado por impresiones. No es la frecuencia del período de Ads Manager.",
          "CTR: clics (todos) / impresiones.",
          ...(control ? [] : ["No se pudieron leer los pedidos reales: pedidos_con_utm_del_anuncio queda vacío."]),
        ],
      };
    },
  },
  {
    name: "marketing_gasto_por_cuenta",
    title: "Gasto por cuenta publicitaria",
    description:
      "Gasto del período por cuenta de Meta y de TikTok, en la moneda de la cuenta y en USD, con cuántas campañas tuvieron gasto.",
    inputSchema: {
      type: "object",
      properties: { tienda: TIENDA, ...PERIODO },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const today = marketingDate(ctx.now);
      const store = storeOf(args, ctx);
      const period = periodOf(args, today);
      const [sources, rate] = await Promise.all([sourcesOf(ctx, store, period, "basic"), fx(ctx, store)]);
      const cuentas = (["meta", "tiktok"] as const).flatMap((platform) =>
        sources[platform].status === "ready"
          ? (sources[platform].data?.accounts ?? []).map((account) => {
              const gasto = account.campaigns.reduce((n, c) => n + c.spend, 0);
              return {
                plataforma: platform,
                cuenta: account.accountName || account.accountId,
                id: account.accountId,
                moneda: account.currency,
                zona_horaria: account.timezone,
                gasto: r2(gasto),
                gasto_usd: r2(asUsd(gasto, account.currency, rate)),
                campanas: account.campaigns.length,
                campanas_con_gasto: account.campaigns.filter((c) => c.spend > 0).length,
              };
            })
          : [],
      );
      const total = cuentas.every((c) => c.gasto_usd != null)
        ? r2(cuentas.reduce((n, c) => n + (c.gasto_usd as number), 0))
        : null;
      return {
        tienda: store.code,
        periodo: { desde: period.from, hasta: period.to, dias: period.days },
        gasto_total_usd: total,
        cuentas: cuentas.sort((a, b) => (b.gasto_usd ?? 0) - (a.gasto_usd ?? 0)),
        cuentas_de_meta_sin_respuesta: (sources.meta.data?.unavailable ?? []).length,
        fuentes: { meta: sourceState(sources, "meta"), tiktok: sourceState(sources, "tiktok") },
      };
    },
  },
  ...herramientasSurf({ tienda: TIENDA, storeOf, summaryOf, sourcesOf, settingsOf, fx, windowPeriod, periodOf }),
];
