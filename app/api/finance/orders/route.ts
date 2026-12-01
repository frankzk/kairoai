import { NextRequest, NextResponse } from "next/server";
import { toFriendlyErrorMessage } from "@/lib/api-errors";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import {
  buildEnRouteGuides,
  expectsSettlement,
  getEffectiveTrackingStatus,
  getSettlementTracesForLogisticsRow,
  getTrackingFilterFromStatus,
  matchesOrderSearch,
  type SettlementTrace,
  type TrackableOrderRow,
} from "@/lib/finance-orders";
import { mergeDispatchIntoTracking } from "@/lib/dispatch";
import { getDispatchSubstage, parseDispatchSubstage, type DispatchSubstageCounts } from "@/lib/dispatch-substages";
import {
  estadoConfirmacion,
  PLAZOS,
  SUBETAPAS,
  type EstadoConfirmacion,
  type Plazo,
  type Subetapa,
  pedidoDeFila,
} from "@/lib/confirmacion";
import { leerConfigConfirmacion, listConfirmacionEvents } from "@/lib/order-events-db";
import {
  getOrdersDataset,
  isOrdersDatasetUnavailableError,
  type OrdersDataset,
} from "../_shared/orders-dataset";
import { dayKeyFormatter, matchesPeriod } from "@/lib/finance-order-period";
import { readKairoConfirmationIndex } from "@/lib/order-confirmations-db";
import { findKairoConfirmation, type KairoConfirmation } from "@/lib/order-confirmations";
import { buildAdvisorWorkIndex, matchesAdvisorActivity, type AdvisorActivity, type AdvisorWork } from "@/lib/advisor-work";
import { readAdvisorWorkActors, readAdvisorWorkData } from "@/lib/advisor-work-db";
import { historialPorFila, type ClienteHistorial } from "@/lib/cliente-historial";
import { contarEstadosIcomfly, pasaEstadoIcomfly, type EstadoIcomflyCount } from "@/lib/icomfly-estado-lista";
import { ultimasNotasIcomfly } from "@/lib/icomfly-notas-lista-db";
import type { ComentarioIcomfly } from "@/lib/icomfly-comentarios";
import { contarSinMovimiento, diasSinMovimiento, parseSinMovimiento, pasaSinMovimiento, tieneCortes, type SinMovimientoCounts } from "@/lib/sin-movimiento";
import { normalizePhone, phoneConfigForStore } from "@/lib/phone-cr";

export const runtime = "nodejs";
export const maxDuration = 60;

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;
// Tope duro al exportar/all=1 para no devolver una respuesta gigante.
const MAX_EXPORT_ROWS = 25000;

// Filtros del tab Pedidos (mismos valores que page.tsx). El periodo replica
// matchesOrderPeriod (all/month/range); se mantienen tambien today/7d/30d por si
// alguien consume el endpoint con el rango de los KPIs.
type TrackingFilter =
  | "all"
  | "pending"
  | "despacho_solicitado"
  | "recolectado"
  | "en_route"
  | "en_route_retry"
  | "incident_solvable"
  | "incident_unsolvable"
  | "annulled"
  | "delivered"
  | "not_delivered";
type SettlementFilter =
  | "all"
  | "settled"
  | "unsettled"
  | "unsettled_expected"
  | "to_claim"
  | "duplicate";
type PeriodMode = "all" | "month" | "range" | "today" | "7d" | "30d";

const TRACKING_FILTERS: TrackingFilter[] = [
  "all",
  "pending",
  "despacho_solicitado",
  "recolectado",
  "en_route",
  "en_route_retry",
  "incident_solvable",
  "incident_unsolvable",
  "annulled",
  "delivered",
  "not_delivered",
];
const SETTLEMENT_FILTERS: SettlementFilter[] = [
  "all",
  "settled",
  "unsettled",
  "unsettled_expected",
  "to_claim",
  "duplicate",
];
const PERIOD_MODES: PeriodMode[] = ["all", "month", "range", "today", "7d", "30d"];

function parsePeriod(value: string | null): PeriodMode {
  return PERIOD_MODES.includes(value as PeriodMode) ? (value as PeriodMode) : "all";
}

function parseTrackingFilter(value: string | null): TrackingFilter {
  return TRACKING_FILTERS.includes(value as TrackingFilter) ? (value as TrackingFilter) : "all";
}

function parseSettlementFilter(value: string | null): SettlementFilter {
  return SETTLEMENT_FILTERS.includes(value as SettlementFilter) ? (value as SettlementFilter) : "all";
}

function parsePositiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback;
}

type RowWithTraces = TrackableOrderRow & { traces: SettlementTrace[]; confirmacion?: EstadoConfirmacion; confirmation_kairo?: KairoConfirmation; advisor_work?: AdvisorWork; cliente_historial?: ClienteHistorial; icomfly_nota?: ComentarioIcomfly };
type ResolvedRow = { row: TrackableOrderRow; traces: SettlementTrace[]; status: string };

function resolveRows(
  rows: TrackableOrderRow[],
  settlementTraceByKey: OrdersDataset["settlementTraceByKey"]
): ResolvedRow[] {
  return rows.map((row) => {
    const traces = getSettlementTracesForLogisticsRow(row, settlementTraceByKey);
    const status = mergeDispatchIntoTracking(
      getEffectiveTrackingStatus(row, traces),
      row.dispatch_view ?? null,
      row
    );
    return { row, traces, status };
  });
}

function countTracking(rows: ResolvedRow[]): Record<TrackingFilter, number> {
  const counts: Record<TrackingFilter, number> = {
    all: rows.length,
    pending: 0,
    despacho_solicitado: 0,
    recolectado: 0,
    en_route: 0,
    en_route_retry: 0,
    incident_solvable: 0,
    incident_unsolvable: 0,
    annulled: 0,
    delivered: 0,
    not_delivered: 0,
  };
  for (const item of rows) {
    counts[getTrackingFilterFromStatus(item.status, item.row)] += 1;
  }
  return counts;
}

function parseSubetapa(value: string | null): Subetapa | "all" {
  return SUBETAPAS.some((s) => s.value === value) ? (value as Subetapa) : "all";
}
function parsePlazo(value: string | null): Plazo | "all" {
  return PLAZOS.some((p) => p.value === value) ? (value as Plazo) : "all";
}

/**
 * Cola de confirmacion (lib/confirmacion.ts) de los pedidos PENDIENTES: la
 * subetapa y el plazo de cada uno, con su bitacora. Los conteos son por
 * faceta: los de subetapa respetan el plazo elegido y viceversa, para que cada
 * chip diga cuantos quedan si se lo toca.
 */
async function aplicarConfirmacion(
  items: ResolvedRow[],
  store: { id: number; code: string },
  subetapa: Subetapa | "all",
  plazo: Plazo | "all",
  ahora: Date
) {
  const [eventos, config] = await Promise.all([listConfirmacionEvents(store.id), leerConfigConfirmacion(store.id, store.code)]);
  const estados = new Map<string, EstadoConfirmacion>();
  for (const item of items) {
    const clave = String(item.row.shopify_order_name || item.row.order_name || "").trim().toUpperCase();
    estados.set(
      item.row.row_key,
      estadoConfirmacion(
        pedidoDeFila(item.row),
        eventos.get(clave) ?? [],
        config,
        ahora
      )
    );
  }
  const subetapas = Object.fromEntries([["all", 0], ...SUBETAPAS.map((s) => [s.value, 0])]) as Record<Subetapa | "all", number>;
  const plazos = Object.fromEntries([["all", 0], ...PLAZOS.map((p) => [p.value, 0])]) as Record<Plazo | "all", number>;
  for (const item of items) {
    const e = estados.get(item.row.row_key)!;
    if (plazo === "all" || e.plazo === plazo) {
      subetapas.all += 1;
      subetapas[e.subetapa] += 1;
    }
    if (subetapa === "all" || e.subetapa === subetapa) {
      plazos.all += 1;
      if (e.plazo) plazos[e.plazo] += 1;
    }
  }
  const filtrados = items.filter((item) => {
    const e = estados.get(item.row.row_key)!;
    return (subetapa === "all" || e.subetapa === subetapa) && (plazo === "all" || e.plazo === plazo);
  });
  return { estados, filtrados, counts: { subetapa: subetapas, plazo: plazos } };
}

function countSettlements(rows: ResolvedRow[]): Record<SettlementFilter, number> {
  const counts: Record<SettlementFilter, number> = {
    all: rows.length,
    settled: 0,
    unsettled: 0,
    unsettled_expected: 0,
    to_claim: 0,
    duplicate: 0,
  };
  for (const item of rows) {
    if (item.traces.length === 1) counts.settled += 1;
    if (item.traces.length === 0) counts.unsettled += 1;
    if (item.traces.length === 0 && expectsSettlement(item.status)) counts.unsettled_expected += 1;
    if (item.traces.length === 0 && item.status === "delivered") counts.to_claim += 1;
    if (item.traces.length > 1) counts.duplicate += 1;
  }
  return counts;
}

// Aplica el filtro de liquidacion sobre las trazas ya resueltas. Misma logica
// que el useMemo filteredRows de OrdersTab (page.tsx ~1761).
function matchesSettlement(
  filter: SettlementFilter,
  traces: SettlementTrace[],
  effectiveStatus: string
): boolean {
  if (filter === "all") return true;
  if (filter === "settled") return traces.length === 1;
  if (filter === "unsettled") return traces.length === 0;
  if (filter === "unsettled_expected") return traces.length === 0 && expectsSettlement(effectiveStatus);
  if (filter === "to_claim") return traces.length === 0 && effectiveStatus === "delivered";
  return traces.length > 1; // duplicate
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const store = getRequiredStoreFromSearchParams(params);
  if (!store) {
    return NextResponse.json(
      { error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" },
      { status: 400 }
    );
  }

  const page = parsePositiveInt(params.get("page"), 1);
  const pageSize = Math.min(parsePositiveInt(params.get("pageSize"), DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
  const q = (params.get("q") || "").trim();
  const trackingFilter = parseTrackingFilter(params.get("status"));
  const settlementFilter = parseSettlementFilter(params.get("settlement"));
  const subetapaFilter = parseSubetapa(params.get("subetapa"));
  const plazoFilter = parsePlazo(params.get("plazo"));
  const dispatchSubstageFilter = parseDispatchSubstage(params.get("dispatch_subetapa"));
  const sinMovimiento = parseSinMovimiento(params.get("sin_movimiento"), trackingFilter);
  const estadoIcomflyFiltro = (params.get("estado_icomfly") || "").trim().slice(0, 120);
  const period = parsePeriod(params.get("period"));
  const month = (params.get("month") || "").trim();
  const startDate = (params.get("start") || "").trim();
  const endDate = (params.get("end") || "").trim();
  const exportAll = params.get("all") === "1";
  // ?guides=1 se conserva para clientes antiguos. La carga inicial nueva usa
  // metadata=1 y obtiene tabla, conteos y guias en una sola lectura del dataset.
  const includeGuides = params.get("guides") === "1";
  // La primera carga del tab puede pedir conteos y guias globales en la misma
  // respuesta. Asi evitamos tres lecturas concurrentes del dataset completo.
  const includeMetadata = params.get("metadata") === "1";
  const actorParam = params.get("confirmed_by");
  if (actorParam !== null && (!/^[1-9]\d*$/.test(actorParam) || !Number.isSafeInteger(Number(actorParam)))) {
    return NextResponse.json({ error: "Asesora de confirmación inválida." }, { status: 400 });
  }
  const confirmedBy = actorParam === null ? null : Number(actorParam);
  const workParam = params.get("worked_by");
  if (workParam !== null && (!/^[1-9]\d*$/.test(workParam) || !Number.isSafeInteger(Number(workParam)))) {
    return NextResponse.json({ error: "Asesora de gestión inválida." }, { status: 400 });
  }
  if (workParam !== null && actorParam !== null) return NextResponse.json({ error: "Elige un solo filtro de asesora." }, { status: 400 });
  const workedBy = workParam === null ? null : Number(workParam);
  const activity = params.get("advisor_activity") ?? "both";
  if (!["both", "confirmation", "dispatch"].includes(activity)) return NextResponse.json({ error: "Actividad de asesora inválida." }, { status: 400 });
  const workMode = workParam !== null || params.has("advisor_activity");

  try {
    const [{ rows, settlementTraceByKey }, confirmations, workData, workActors] = await Promise.all([getOrdersDataset(store, [
      "rows",
      "settlementTraceByKey",
    ]), confirmedBy !== null || (includeMetadata && !workMode) ? readKairoConfirmationIndex(store.id) : Promise.resolve(null),
    workedBy !== null ? readAdvisorWorkData(store.id, workedBy) : Promise.resolve(null),
    includeMetadata && workMode ? readAdvisorWorkActors(store.id) : Promise.resolve(null)]);
    const workIndex = workedBy !== null && workData ? buildAdvisorWorkIndex(workedBy, rows, workData.events, workData.native) : null;
    const now = new Date();
    const dayKey = dayKeyFormatter(store.timezone);

    // 1) Periodo (Vista actual). Se cuenta aparte para la etiqueta "Vista actual".
    const attributedRows = workedBy !== null && workIndex
      ? rows.filter(row => matchesAdvisorActivity(workIndex.byRow.get(row.row_key), activity as AdvisorActivity))
      : confirmedBy !== null && confirmations
      ? rows.filter(row => findKairoConfirmation(confirmations, confirmedBy, row) !== null) : rows;
    const periodRows = attributedRows.filter((row) =>
      matchesPeriod(row, period, month, startDate, endDate, now, dayKey)
    );

    // 2) Busqueda. trackingCounts se mide sobre este conjunto (= searchedRows).
    const searchedRows = q
      ? periodRows.filter((row) => matchesOrderSearch(row, q))
      : periodRows;

    // Resolvemos trazas + estado una sola vez por fila.
    const withMeta = resolveRows(searchedRows, settlementTraceByKey);

    // Conteos por estado (sobre searchedRows), igual que trackingCounts en la UI.
    const trackingCounts = countTracking(withMeta);

    // 3) Filtro de estado -> sobre este conjunto se miden los settlementCounts.
    const porEstado =
      trackingFilter === "all"
        ? withMeta
        : withMeta.filter((item) => getTrackingFilterFromStatus(item.status, item.row) === trackingFilter);

    // 3b) Pendientes: cola de confirmacion (subetapa + plazo).
    const confirmacion =
      trackingFilter === "pending" ? await aplicarConfirmacion(porEstado, store, subetapaFilter, plazoFilter, now) : null;
    let trackingFiltered = confirmacion ? confirmacion.filtrados : porEstado;
    // Pendientes: estado de hoy en iComfly ("Comprar Después", "Modificar
    // Dirección"...), con su conteo y filtro (lib/icomfly-estado-lista.ts).
    let estadosIcomfly: EstadoIcomflyCount[] | null = null;
    if (trackingFilter === "pending") {
      estadosIcomfly = contarEstadosIcomfly(trackingFiltered.map((item) => item.row));
      if (estadoIcomflyFiltro) trackingFiltered = trackingFiltered.filter((item) => pasaEstadoIcomfly(item.row, estadoIcomflyFiltro));
    }
    let dispatchCounts: DispatchSubstageCounts | null = null;
    if (trackingFilter === "despacho_solicitado") {
      dispatchCounts = { all: porEstado.length, por_solicitar: 0, esperando_guia: 0, esperando_recoleccion: 0 };
      for (const item of porEstado) {
        const substage = getDispatchSubstage(item.status, item.row);
        if (substage) dispatchCounts[substage] += 1;
      }
      if (dispatchSubstageFilter !== "all") {
        trackingFiltered = porEstado.filter(item => getDispatchSubstage(item.status, item.row) === dispatchSubstageFilter);
      }
    }

    // Despacho solicitado, Recolectado, En ruta y Reintento: dias sin
    // movimiento de la transportadora, con cortes por etapa (lib/sin-movimiento.ts).
    let movimientoCounts: SinMovimientoCounts | null = null;
    if (tieneCortes(trackingFilter)) {
      const ahora = new Date();
      const dias = new Map(trackingFiltered.map((item) => [item.row.row_key, diasSinMovimiento(item.row.courier_last_at, ahora)]));
      movimientoCounts = contarSinMovimiento(Array.from(dias.values()), trackingFilter);
      if (sinMovimiento !== "all") {
        trackingFiltered = trackingFiltered.filter((item) => pasaSinMovimiento(dias.get(item.row.row_key) ?? null, sinMovimiento));
      }
    }

    const settlementCounts = countSettlements(trackingFiltered);

    // 4) Filtro de liquidacion -> conjunto final mostrado.
    const finalFiltered = trackingFiltered.filter((item) =>
      matchesSettlement(settlementFilter, item.traces, item.status)
    );

    const total = finalFiltered.length;
    const phoneConfig = phoneConfigForStore(store.code);
    const attachTraces = (item: { row: TrackableOrderRow; traces: SettlementTrace[] }): RowWithTraces => {
      const estado = confirmacion?.estados.get(item.row.row_key);
      const local = confirmations && confirmedBy !== null ? findKairoConfirmation(confirmations, confirmedBy, item.row) : null;
      const work = workIndex?.byRow.get(item.row.row_key);
      const historial = historiales?.get(item.row.row_key);
      const icomflyId = item.row.icomfly_id || /icomfly-(\d+)/.exec(item.row.row_key)?.[1] || "";
      const nota = icomflyId ? notasIcomfly?.get(icomflyId) : undefined;
      return { ...item.row, traces: item.traces, ...(estado ? { confirmacion: estado } : {}), ...(local ? { confirmation_kairo: local } : {}), ...(work ? { advisor_work: work } : {}), ...(historial ? { cliente_historial: historial } : {}), ...(nota ? { icomfly_nota: nota } : {}) };
    };
    // Historial de entrega de cada cliente de la pagina (por telefono, sobre todo
    // el dataset): solo se resuelven los pedidos de esos clientes.
    let historiales: Map<string, ClienteHistorial> | null = null;
    // Ultima nota de iComfly de los pedidos de la pagina (no del export).
    let notasIcomfly: Map<string, ComentarioIcomfly> | null = null;
    const conHistorial = (items: typeof finalFiltered) => {
      const normalizar = (phone: string | null | undefined) => normalizePhone(phone, phoneConfig);
      historiales = historialPorFila(items.map((i) => i.row), rows, normalizar, (cands) =>
        resolveRows(cands, settlementTraceByKey).map(({ row, status }) => ({ row, status }))
      );
      return items;
    };

    if (exportAll) {
      // Export: todas las filas filtradas (con trazas para reconstruir las
      // columnas de liquidacion), con tope de seguridad.
      const allRows = finalFiltered.slice(0, MAX_EXPORT_ROWS).map(attachTraces);
      return NextResponse.json({ rows: allRows, total, trackingCounts, settlementCounts });
    }

    const startIdx = (page - 1) * pageSize;
    const pagina = conHistorial(finalFiltered.slice(startIdx, startIdx + pageSize));
    notasIcomfly = await ultimasNotasIcomfly(
      store.id,
      pagina.map((i) => i.row.icomfly_id || /icomfly-(\d+)/.exec(i.row.row_key)?.[1] || "")
    ).catch(() => null);
    const pageRows = pagina.map(attachTraces);

    // Guias no terminales para clientes antiguos que todavia usan ?guides=1.
    // La UI actual las recibe dentro de operationalMetadata en su primera carga.
    const enRouteGuides = includeGuides
      ? buildEnRouteGuides(rows, settlementTraceByKey, store)
      : undefined;

    const operationalMetadata = includeMetadata
      ? (() => {
          const allRows = resolveRows(rows, settlementTraceByKey);
          return {
            trackingCounts: countTracking(allRows),
            settlementCounts: countSettlements(allRows),
            enRouteGuides: buildEnRouteGuides(rows, settlementTraceByKey, store),
          };
        })()
      : undefined;

    return NextResponse.json({
      rows: pageRows,
      total,
      page,
      pageSize,
      periodCount: periodRows.length,
      searchedCount: searchedRows.length,
      trackingCounts,
      settlementCounts,
      ...(confirmacion ? { confirmacionCounts: confirmacion.counts } : {}),
      ...(dispatchCounts ? { dispatchCounts } : {}),
      ...(movimientoCounts ? { movimientoCounts } : {}),
      ...(estadosIcomfly ? { estadosIcomfly } : {}),
      ...(enRouteGuides ? { enRouteGuides } : {}),
      ...(operationalMetadata ? { operationalMetadata } : {}),
      ...(includeMetadata ? { confirmationActors: confirmations?.actors ?? [] } : {}),
      ...(workActors ? { advisorActors: workActors } : {}),
      ...(workIndex ? { unmatchedAdvisorOrders: workIndex.unmatchedNative } : {}),
    });
  } catch (err) {
    if (isOrdersDatasetUnavailableError(err)) {
      return NextResponse.json(
        {
          error: "Datos operativos temporalmente no disponibles. Reintenta en unos segundos.",
          retryable: true,
        },
        { status: 503, headers: { "Retry-After": "5" } }
      );
    }
    const message = toFriendlyErrorMessage(err, "Error al cargar pedidos");
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
