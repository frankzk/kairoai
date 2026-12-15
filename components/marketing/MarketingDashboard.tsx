"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  marketingDate,
  marketingPeriod,
  periodFromParams,
  presetPeriod,
  type MarketingPeriod,
  type MarketingPreset,
} from "@/lib/marketing-dates";
import { buildMarketingIntelligence } from "@/lib/marketing-intelligence";
import { leerYo } from "@/lib/sesion-cliente";
import { useMarketing } from "./useMarketing";
import { useCharlie } from "./useCharlie";
import { buildCharlieModel } from "@/lib/marketing-charlie";
import { subtractionRealOrders } from "@/lib/marketing-subtraction-real";
import { MARKETING_TARGETS } from "@/lib/marketing-targets";
import {
  storeRates,
  storeRatesShortText,
  type RateCurrency,
} from "@/lib/marketing-account-status";
import type { CharlieSettings } from "@/lib/marketing-charlie-types";
import { MarketingGoalProvider } from "./GoalContext";
import { UsdProvider } from "./UsdContext";
import {
  CharlieCurrency,
  CharlieExecutive,
  CharlieMatrix,
  CharlieStructure,
  CharlieSubtraction,
} from "./CharliePanels";
import { TeamReport } from "./TeamReport";
import { MarketingAnalysis } from "./MarketingAnalysis";
import { Overview, SourceConnections, Trends } from "./MarketingViews";
import { CampaignWorkspace } from "./CampaignWorkspace";
import AttributionWorkspace from "./AttributionWorkspace";
import { ProductWorkspace } from "./ProductWorkspace";
import CampaignsTable from "./CampaignsTable";
import { money } from "./format";
import { periodIsToday, periodLabelText } from "@/lib/marketing-copy";
import s from "./dashboard.module.css";
import {
  DETAIL_VIEWS,
  marketingLoadPlan,
  marketingTab,
  viewFromParam,
  type MarketingTab,
  type MarketingView,
} from "@/lib/marketing-loading";
import { ResumenView } from "./ResumenView";
import { ActionsView } from "./ActionsView";
import { CpaProductView } from "./CpaProductView";
import { PublicidadView } from "./PublicidadView";
import { EquipoPautaView } from "./EquipoPautaView";
import { PublicadorView } from "./PublicadorView";
import { MarketingStoreProvider } from "./MarketingStoreContext";
import {
  DEFAULT_MARKETING_STORE,
  marketingHourLabel,
  marketingStoreInfo,
} from "@/lib/marketing-stores";
import type { FinanceStoreCode } from "@/lib/store-config";

type View = MarketingView;
const presets: Array<[MarketingPreset, string]> = [
  ["today", "Hoy"],
  ["yesterday", "Ayer"],
  ["2d", "Hoy y ayer"],
  ["3d", "Últimos 3 días"],
  ["week", "Esta semana"],
  ["month", "Este mes"],
  ["last-month", "Mes anterior"],
  ["7d", "Últimos 7 días"],
  ["14d", "Últimos 14 días"],
  ["28d", "Últimos 28 días"],
  ["30d", "Últimos 30 días"],
  ["custom", "Personalizado"],
];
/**
 * Marketing of the store chosen in the menu (Costa Rica or Honduras). Every
 * request carries that store; the page remounts this on a store change.
 */
export default function MarketingDashboard({
  store = DEFAULT_MARKETING_STORE,
}: {
  store?: FinanceStoreCode;
}) {
  return (
    <MarketingStoreProvider value={store}>
      <Dashboard store={store} />
    </MarketingStoreProvider>
  );
}

function Dashboard({ store }: { store: FinanceStoreCode }) {
  const storeInfo = marketingStoreInfo(store);
  const [period, setPeriod] = useState<MarketingPeriod | null>(null);
  const [preset, setPreset] = useState<MarketingPreset>("month");
  const [view, setView] = useState<View>("resumen");
  // Detalle remembers its last sub-tab (the full report the first time).
  const [lastDetail, setLastDetail] = useState<View>("report");
  const [detailView, setDetailView] = useState<"campaigns" | "products">(
    "campaigns",
  );
  const [revision, setRevision] = useState(0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [dateError, setDateError] = useState("");
  const [canViewManagement, setCanViewManagement] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [expandedOverview, setExpandedOverview] = useState(false);
  const [financialRevision, setFinancialRevision] = useState(0);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search),
      initial = periodFromParams(params);
    const key = params.get("preset") as MarketingPreset;
    const dynamicPreset =
      presets.some(([id]) => id === key) && key !== "custom";
    const chosen = dynamicPreset
      ? presetPeriod(key as Exclude<MarketingPreset, "custom">)
      : initial && initial.to <= marketingDate()
        ? initial
        : presetPeriod("month");
    setPeriod(chosen);
    setFrom(chosen.from);
    setTo(chosen.to);
    setPreset(
      dynamicPreset
        ? key
        : initial && initial.to <= marketingDate()
          ? "custom"
          : "month",
    );
    // Every old ?view= keeps opening the same content (view=report is
    // Detalle › Reporte completo); no view (or an unknown one) opens Resumen.
    setView(viewFromParam(params.get("view")));
    const yo = leerYo();
    setCanViewManagement(
      Boolean(
        yo?.permisos.some(
          (permission) => permission === "pedidos" || permission === "finanzas",
        ),
      ),
    );
    setCanEdit(
      Boolean(
        yo?.permisos.includes("marketing") &&
        !(yo.permisos as string[]).includes("solo_lectura"),
      ),
    );
  }, []);
  useEffect(() => {
    if (!period) return;
    const query = new URLSearchParams({
      view,
      preset,
      from: period.from,
      to: period.to,
    });
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}?${query}`,
    );
  }, [period, preset, view]);
  const loadPlan = marketingLoadPlan(view, expandedOverview);
  const api = useMarketing(
    period,
    revision,
    view,
    expandedOverview,
    financialRevision,
  );
  const data = api.summary.data;
  const charlie = useCharlie(
    period,
    revision,
    loadPlan.reportScope,
    {
      data: data?.charlieBusiness ?? null,
      loading: api.summary.loading,
      error: data?.charlieError || api.summary.error,
    },
    () => setFinancialRevision((value) => value + 1),
  );
  const [frequencyDay, setFrequencyDay] = useState("");
  // Módulo 11: after fixing a rate, reload the applied rates so every
  // section converts with the new one (conversion happens in the browser).
  async function saveRate(currency: RateCurrency, rate: number | null) {
    const error = await api.saveRate(currency, rate);
    if (error) return error;
    try {
      const response = await fetch(
        `/api/marketing/charlie-settings?store=${store}`,
        { cache: "no-store" },
      );
      if (response.ok)
        charlie.settings.setState({
          data: (await response.json()) as CharlieSettings,
          loading: false,
          error: "",
        });
    } catch {
      // The saved rate applies on the next update.
    }
    return null;
  }
  useEffect(() => {
    if (marketingTab(view) === "detalle") setLastDetail(view);
  }, [view]);
  // Links from Resumen and the report banner open a view at a section; the
  // section may appear only once its data loads, so every render retries
  // until it is there (or another navigation replaces it).
  const [scrollTo, setScrollTo] = useState("");
  useEffect(() => {
    if (!scrollTo) return;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(scrollTo);
      if (!target) return;
      target.scrollIntoView({ block: "start" });
      setScrollTo("");
    });
    return () => window.cancelAnimationFrame(frame);
  });
  // Acciones opens the queue on the filter of the Resumen link it came from.
  const [actionsFocus, setActionsFocus] = useState<{
    id: string;
    n: number;
  } | null>(null);
  function navigate(next: View, anchor?: string) {
    setView(next);
    setScrollTo(anchor ?? "");
    if (next === "acciones")
      setActionsFocus((current) =>
        anchor ? { id: anchor, n: (current?.n ?? 0) + 1 } : null,
      );
    if (!anchor) window.scrollTo({ top: 0 });
  }
  const tab: MarketingTab = marketingTab(view);
  // Sustracción: real orders per ad (UTM + share by product) once the
  // period's orders, the catalogue and the assignments are loaded.
  const realOrders = useMemo(
    () =>
      view === "subtraction"
        ? subtractionRealOrders({
            report: charlie.report.data,
            sources: api.sources.data,
            summary: data,
            settings: api.settings.data,
            control: api.periodControl.data,
            fx: charlie.settings.data?.fx ?? null,
          })
        : null,
    [
      view,
      charlie.report.data,
      api.sources.data,
      data,
      api.settings.data,
      api.periodControl.data,
      charlie.settings.data,
    ],
  );
  const realStatus = realOrders
    ? ("ready" as const)
    : api.summary.loading || api.settings.loading || api.periodControl.loading
      ? ("loading" as const)
      : ("unavailable" as const);
  // CPA target of the store (16 % of the 30-day ticket); the fixed one while it loads.
  const goalCpa = api.target.data?.target.cpaUsd ?? MARKETING_TARGETS.cpaUsd;
  const charlieModel = useMemo(
    () =>
      period
        ? buildCharlieModel(
            data ?? { period, totals: { generated: 0, delivered: 0 } },
            charlie.business.data,
            api.sources.data,
            charlie.report.data,
            charlie.settings.data,
            frequencyDay,
            undefined,
            realOrders,
            goalCpa,
          )
        : null,
    [
      goalCpa,
      data,
      period,
      charlie.business.data,
      api.sources.data,
      charlie.report.data,
      charlie.settings.data,
      frequencyDay,
      realOrders,
    ],
  );
  const model = useMemo(
    () =>
      data
        ? buildMarketingIntelligence(data, api.sources.data, api.settings.data, goalCpa)
        : null,
    [data, api.sources.data, api.settings.data, goalCpa],
  );
  const missing = (
    [
      ["meta", "Meta Ads"],
      ["tiktok", "TikTok Ads"],
      ["shiphero", "ShipHero"],
    ] as const
  )
    // TikTok and ShipHero only count where the store has them (Costa Rica).
    .filter(([key]) => key === "meta" || storeInfo[key])
    .filter(([key]) => api.sources.data?.[key].status !== "ready")
    .map(([, name]) => name);
  // Meta read, but some account could not be: the spend is partial.
  const metaFaltantes = (api.sources.data?.meta.data?.unavailable ?? []).map((u) => {
    const label = api.settings.data?.accountLabels?.find(
      (l) => l.platform === "meta" && l.account_id === u.accountId,
    )?.label;
    return label || u.accountId;
  });
  const busy =
    api.summary.loading ||
    api.sources.loading ||
    api.settings.loading ||
    api.recent.loading ||
    charlie.settings.loading ||
    charlie.report.loading;
  const settingsReady = Boolean(
    api.settings.data &&
    !api.settings.loading &&
    !api.settings.error &&
    canEdit,
  );
  function selectPreset(key: MarketingPreset) {
    setPreset(key);
    setDateError("");
    if (key !== "custom") {
      const next = presetPeriod(key);
      setPeriod(next);
      setFrom(next.from);
      setTo(next.to);
    }
  }
  return (
    <UsdProvider fx={charlie.settings.data?.fx ?? null}>
      <MarketingGoalProvider cpa={api.target.data?.target ?? null} store={store}>
      <main className={s.workspace}>
        <header className={s.header}>
          <div>
            <h1 className={s.title}>Marketing</h1>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {period
                ? periodLabelText(period, marketingDate(), { withDate: true })
                : "Preparando período"}{" "}
              · {marketingHourLabel(store)}
            </p>
          </div>
          <div className={s.toolbar}>
            <label className={s.field}>
              <span className="sr-only">Período</span>
              <select
                className={`${s.control} min-w-[165px]`}
                value={preset}
                onChange={(event) =>
                  selectPreset(event.target.value as MarketingPreset)
                }
              >
                {presets.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button
              className={s.button}
              onClick={() => {
                if (preset !== "custom") selectPreset(preset);
                setRevision((value) => value + 1);
              }}
              disabled={
                !period ||
                busy ||
                Boolean(api.saving) ||
                Boolean(charlie.saving)
              }
            >
              {busy ? "Actualizando…" : "Actualizar"}
            </button>
            <button
              className={s.button}
              onClick={() => setView(view === "sources" ? "resumen" : "sources")}
              aria-pressed={view === "sources"}
            >
              Conexiones
            </button>
          </div>
        </header>
        {preset === "custom" && (
          <form
            className={`${s.toolbar} mt-5`}
            onSubmit={(event) => {
              event.preventDefault();
              const next = marketingPeriod(from, to);
              if (!next || to > marketingDate()) {
                setDateError(
                  "Elige fechas válidas, sin días futuros y con un máximo de 93 días.",
                );
                return;
              }
              setDateError("");
              setPeriod(next);
            }}
          >
            <label className={s.field}>
              Desde
              <input
                aria-describedby={
                  dateError ? "marketing-date-error" : undefined
                }
                className={s.control}
                type="date"
                min="2020-01-01"
                max={marketingDate()}
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                required
              />
            </label>
            <label className={s.field}>
              Hasta
              <input
                aria-describedby={
                  dateError ? "marketing-date-error" : undefined
                }
                className={s.control}
                type="date"
                min={from || "2020-01-01"}
                max={marketingDate()}
                value={to}
                onChange={(event) => setTo(event.target.value)}
                required
              />
            </label>
            <button
              className={`${s.button} ${s.primary}`}
              type="submit"
              disabled={Boolean(api.saving)}
            >
              Aplicar fechas
            </button>
            {dateError && (
              <p
                id="marketing-date-error"
                role="alert"
                className={`${s.warn} w-full text-xs`}
              >
                {dateError}
              </p>
            )}
          </form>
        )}
        <nav className={s.tabs} aria-label="Vistas de marketing">
          {(
            [
              ["resumen", "Resumen", "resumen"],
              ["acciones", "Acciones", "acciones"],
              ["cpa", "CPA por producto", "cpa"],
              ["publicidad", "Publicidad", "publicidad"],
              ["publicar", "Publicar", "publicar"],
              ["detalle", "Detalle", lastDetail],
            ] as Array<[MarketingTab, string, View]>
          ).map(([key, label, target], index) => (
            <button
              key={key}
              type="button"
              className={s.tab}
              aria-pressed={tab === key}
              onClick={() => navigate(target)}
            >
              {label}
            </button>
          ))}
        </nav>
        {tab === "detalle" && (
          <nav className={s.subtabs} aria-label="Detalle">
            {DETAIL_VIEWS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={s.subtab}
                aria-pressed={view === key}
                onClick={() => {
                  if (key === "details") setDetailView("campaigns");
                  setView(key);
                }}
              >
                {label}
              </button>
            ))}
          </nav>
        )}
        {tab !== "resumen" && tab !== "publicar" && (
          <>
            <div className={`${s.toolbar} mb-5`}>
              <span className={s.muted}>
                {charlie.settings.loading
                  ? "USD · consultando referencia de conversión"
                  : charlie.settings.data?.fx
                    ? storeRatesShortText(
                        storeRates(charlie.settings.data.fx, storeInfo.currency),
                      )
                    : "USD · referencia de conversión pendiente"}
              </span>
            </div>
            {/* Publicidad reads Meta on its own and reports its own failures. */}
            {view !== "publicidad" && (
              <div className={s.notice} role="status">
                <span>
                  {api.sources.loading
                    ? "Consultando inversión y disponibilidad de las conexiones…"
                    : api.sources.error
                      ? "No se pudieron consultar las conexiones. La inversión queda sin datos."
                      : missing.length
                        ? `${missing.join(", ")}: conexión pendiente o consulta no disponible.${missing.some((name) => name !== "ShipHero") ? " La inversión puede ser parcial." : " Inventario sin datos."}`
                        : metaFaltantes.length
                          ? `Meta Ads: no se pudo leer ${metaFaltantes.length === 1 ? "la cuenta" : "las cuentas"} ${metaFaltantes.join(", ")}. La inversión de Meta es parcial (sin ${metaFaltantes.length === 1 ? "esa cuenta" : "esas cuentas"}).`
                          : "Fuentes consultadas. Los pedidos por campaña usan el UTM y, sin UTM, la asignación de producto (≈)."}
                </span>
                {view !== "sources" && (
                  <button className={s.link} onClick={() => setView("sources")}>
                    Ver fuentes
                  </button>
                )}
              </div>
            )}
          </>
        )}
        {(api.settings.error || api.saveError) && (
          <div role="alert" className={`${s.notice} ${s.warn}`}>
            {api.saveError ||
              "No se pudieron cargar las asignaciones y prioridades. Los costos por producto quedan sin datos; vuelve a actualizar."}
          </div>
        )}
        {view === "sources" ? (
          <SourceConnections
            sources={api.sources.data}
            loading={api.sources.loading}
            canEdit={canEdit}
            onChanged={() => setRevision((value) => value + 1)}
          />
        ) : view === "publicidad" ? (
          <PublicidadView
            period={period}
            revision={revision}
            canEdit={canEdit}
          />
        ) : view === "equipo" ? (
          <EquipoPautaView period={period} revision={revision} />
        ) : view === "publicar" ? (
          <PublicadorView />
        ) : ["matrix", "structure", "subtraction"].includes(view) ? (
          charlie.report.loading || !charlieModel || !period ? (
            <div
              className={s.skeleton}
              role="status"
              aria-label="Consultando anuncios de las cuentas"
            />
          ) : charlie.report.error ||
            charlie.report.data?.status !== "ready" ? (
            <div role="alert" className={s.empty}>
              {charlie.report.data?.message ||
                charlie.report.error ||
                "No se pudieron consultar los anuncios."}
            </div>
          ) : (
            <>
              {view === "matrix" ? (
                <CharlieMatrix
                  model={charlieModel}
                  period={period}
                  onDay={setFrequencyDay}
                />
              ) : view === "structure" ? (
                <CharlieStructure
                  model={charlieModel}
                  canEdit={Boolean(canEdit && charlie.settings.data)}
                  saving={charlie.saving}
                  save={charlie.save}
                  error={charlie.error}
                />
              ) : (
                <CharlieSubtraction
                  model={charlieModel}
                  period={period}
                  onDay={setFrequencyDay}
                  real={realStatus}
                />
              )}
            </>
          )
        ) : api.summary.loading ? (
          <div role="status" aria-label="Cargando pedidos y resultados">
            <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className={`${s.skeleton} !h-24`} />
              ))}
            </div>
            <div className="grid gap-6 md:grid-cols-[1.6fr_1fr]">
              <div className={s.skeleton} />
              <div className={s.skeleton} />
            </div>
          </div>
        ) : api.summary.error ? (
          <section role="alert" className={s.empty}>
            <h2 className={s.heading}>No se pudieron consultar los pedidos</h2>
            <p className={`${s.muted} mt-2`}>{api.summary.error}</p>
            <button
              className={`${s.button} mt-4`}
              onClick={() => setRevision((value) => value + 1)}
            >
              Reintentar
            </button>
            {view === "details" && (
              <div className="mt-6">
                <CampaignsTable
                  sources={api.sources.data}
                  loading={api.sources.loading}
                  error={api.sources.error}
                />
              </div>
            )}
          </section>
        ) : data && model ? (
          <>
            {data.totals.generated === 0 && (
              <p className={`${s.muted} mb-5`}>
                No hay pedidos creados en este período. La inversión consultada
                se conserva; el costo por pedido requiere pedidos.
              </p>
            )}
            {view === "resumen" ? (
              <ResumenView
                data={data}
                model={model}
                sources={api.sources.data}
                sourcesLoading={api.sources.loading}
                settings={api.settings.data}
                fx={charlie.settings.data?.fx ?? null}
                control={api.control}
                actions={api.actions}
                changes={api.changes}
                recent={api.recent}
                accounts={api.accounts}
                cancellations={api.cancellations}
                costCapAds={api.costCapAds}
                periodName={
                  preset === "custom"
                    ? null
                    : (presets.find(([key]) => key === preset)?.[1] ?? null)
                }
                onNavigate={navigate}
              />
            ) : view === "acciones" ? (
              <ActionsView
                data={data}
                settings={api.settings.data}
                fx={charlie.settings.data?.fx ?? null}
                actions={api.actions}
                control={api.control}
                changes={api.changes}
                costCapAds={api.costCapAds}
                canEdit={canEdit}
                saving={api.saving}
                save={api.save}
                logChange={api.logChange}
                deleteChange={api.deleteChange}
                reloadChanges={api.reloadChanges}
                focus={actionsFocus}
                filterLabel={
                  period && !periodIsToday(period, marketingDate())
                    ? periodLabelText(period, marketingDate())
                    : null
                }
              />
            ) : view === "cpa" ? (
              <CpaProductView
                data={data}
                sources={api.sources.data}
                settings={api.settings.data}
                fx={charlie.settings.data?.fx ?? null}
                periodControl={api.periodControl}
                loading={api.sources.loading}
                onAssign={() => {
                  setDetailView("campaigns");
                  setView("details");
                }}
              />
            ) : view === "report" ? (
              <TeamReport
                data={data}
                onAssign={() => {
                  setDetailView("campaigns");
                  setView("details");
                }}
                sources={api.sources.data}
                settings={api.settings.data}
                fx={charlie.settings.data?.fx ?? null}
                model={model}
                loading={api.sources.loading}
                revision={revision}
                recent={api.recent}
                control={api.control}
                periodControl={api.periodControl}
                actions={api.actions}
                changes={api.changes}
                inventory={api.inventory}
                logChange={api.logChange}
                canUpload={canEdit}
                onInventorySaved={() => setRevision((value) => value + 1)}
                onOpenSources={() => setView("sources")}
                periodName={
                  preset === "custom"
                    ? null
                    : (presets.find(([key]) => key === preset)?.[1] ?? null)
                }
                canEdit={settingsReady}
                saving={api.saving}
                saved={api.saved}
                save={api.save}
              />
            ) : view === "analysis" ? (
              <MarketingAnalysis
                data={data}
                model={model}
                sources={api.sources}
                settings={api.settings.data}
                fx={charlie.settings.data?.fx ?? null}
                actions={api.actions}
                control={api.control}
                productsInsights={api.productsInsights}
                ordersInsights={api.ordersInsights}
                accounts={api.accounts}
                segmentation={api.segmentation}
                loadSegmentation={api.loadSegmentation}
                saveRate={saveRate}
                canEdit={canEdit}
              />
            ) : view === "summary" ? (
              <>
                {charlieModel && (
                  <CharlieExecutive
                    model={charlieModel}
                    loading={
                      charlie.business.loading ||
                      charlie.settings.loading ||
                      api.sources.loading
                    }
                    error={charlie.business.error || charlie.settings.error}
                    reportLoading={api.sources.loading}
                  />
                )}
                <CharlieCurrency
                  key={charlie.settings.data?.config.crc_per_usd ?? "automatic"}
                  settings={charlie.settings.data}
                  loading={charlie.settings.loading}
                  error={charlie.error}
                  canEdit={Boolean(canEdit && charlie.settings.data)}
                  saving={charlie.saving}
                  save={charlie.save}
                />
                <details
                  className={s.section}
                  onToggle={(event) =>
                    setExpandedOverview(event.currentTarget.open)
                  }
                >
                  <summary className={s.link}>
                    Ver resumen operativo, productos y liquidaciones
                  </summary>
                  {expandedOverview && (
                    <div className="mt-5">
                      <Overview
                        data={data}
                        model={model}
                        sourcesLoading={api.sources.loading}
                        go={setView}
                      />
                    </div>
                  )}
                </details>
              </>
            ) : view === "details" ? (
              <>
                <div className={`${s.toolbar} mb-6`}>
                  <button
                    className={s.button}
                    aria-pressed={detailView === "campaigns"}
                    onClick={() => setDetailView("campaigns")}
                  >
                    Campañas y presupuesto
                  </button>
                  <button
                    className={s.button}
                    aria-pressed={detailView === "products"}
                    onClick={() => setDetailView("products")}
                  >
                    Productos prioritarios
                  </button>
                  <span className={s.muted}>
                    CPA máximo {money(goalCpa)} · Stock: rojo
                    &lt; {MARKETING_TARGETS.stockRedDays} días, amarillo &lt;{" "}
                    {MARKETING_TARGETS.stockYellowDays} días
                  </span>
                </div>
                {detailView === "campaigns" ? (
                  <>
                    <CampaignWorkspace
                      model={model}
                      fx={charlie.settings.data?.fx ?? null}
                      catalog={data.catalog}
                      families={data.productFamilies}
                      ready={settingsReady}
                      loading={api.sources.loading}
                      saving={api.saving}
                      saved={api.saved}
                      save={api.save}
                    />
                    <AttributionWorkspace
                      period={data.period}
                      revision={revision}
                      campaigns={model.campaigns}
                      campaignsLoading={api.sources.loading}
                    />
                  </>
                ) : (
                  <ProductWorkspace
                    products={model.products}
                    ready={settingsReady}
                    saving={api.saving}
                    save={api.save}
                  />
                )}
              </>
            ) : (
              <>
                <Trends data={data} model={model} />
                {api.sources.data?.shiphero.status !== "ready" && (
                  <div className={s.notice}>
                    Puedes configurar proveedores y plazos ahora. Las
                    sugerencias de compra necesitan stock real de ShipHero; no
                    se calculan con inventario desconocido.
                  </div>
                )}
                <ProductWorkspace
                  products={model.products}
                  ready={settingsReady}
                  saving={api.saving}
                  save={api.save}
                  replenishment
                />
              </>
            )}
          </>
        ) : null}
        <footer className={s.footer}>
          Pedidos según su fecha de creación; estados según la última
          sincronización. Presupuesto y stock son actuales. La asignación
          campaña-producto no atribuye pedidos individuales.{" "}
          {data && (
            <>
              Cálculo operativo:{" "}
              {new Intl.DateTimeFormat("es-CR", {
                timeZone: "America/Costa_Rica",
                dateStyle: "short",
                timeStyle: "short",
              }).format(new Date(data.calculatedAt))}
              .
            </>
          )}
          {canViewManagement && (
            <Link
              href={`/admin/finance?store=${store}`}
              className={`${s.link} ml-2`}
            >
              Ir a Gestión
            </Link>
          )}
        </footer>
      </main>
      </MarketingGoalProvider>
    </UsdProvider>
  );
}
