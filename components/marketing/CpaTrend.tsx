"use client";
// Tendencia del CPA real (04/12/2026): una miniatura en el mosaico «CPA real»
// del Resumen y, al abrirla, el detalle en tres capas, de lo general a lo
// puntual: 1) qué está pasando (una oración), 2) por día: CPA y gasto con el
// mismo eje, para ver si sube por escalar o sin gastar más, 3) dónde está el
// dinero: los pocos productos que concentran el gasto sobre la meta. Lo que
// no tiene muestra no se evalúa: se dice qué le falta.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Hourglass, LineChart as LineIcon, X } from "lucide-react";
import {
  buildOverspend,
  comparableDays,
  readCpaTrend,
  trendReadingText,
  TREND_PLATFORM_LABEL,
  type CpaTrendDay,
} from "@/lib/marketing-cpa-trend";
import type { ProductHighlight } from "@/lib/marketing-resumen";
import type { MarketingView } from "@/lib/marketing-loading";
import { MARKETING_TARGETS as t } from "@/lib/marketing-targets";
import {
  ChartLegend,
  CpaSpendChart,
  ENTITY_COLORS,
  SERIES_COLORS,
  Sparkline,
  type CpaSpendDay,
  type TooltipRow,
} from "./charts";
import { count, money, percentage, shortDate } from "./format";
import a from "./acciones.module.css";
import rs from "./resumen.module.css";
import s from "./cpa-trend.module.css";
import { useMarketingGoal } from "./GoalContext";
import { useMarketingStore } from "./MarketingStoreContext";
import {
  anunciosDelDia,
  estadoParaLista,
  PLATAFORMA_LABEL,
  type AnuncioCreado,
  type AnunciosCreadosResultado,
} from "@/lib/marketing-anuncios-creados";

const usd = (value: number | null | undefined) => money(value ?? null, "USD");
/** El CPA real tiene su color en todo el módulo (el segundo de la serie). */
const CPA_COLOR = SERIES_COLORS[1];
/** «CPA con todos los pedidos» (anulados incluidos): tercer color de la serie y línea a trazos. */
const CPA_ALL_COLOR = SERIES_COLORS[2];

type Creados =
  | { estado: "cargando" }
  | { estado: "error"; mensaje: string }
  | { estado: "listo"; datos: AnunciosCreadosResultado };

/** Anuncios de Meta creados en los días del gráfico (se piden al abrir el detalle). */
function useAnunciosCreados(from: string | undefined, to: string | undefined): Creados {
  const store = useMarketingStore();
  const [creados, setCreados] = useState<Creados>({ estado: "cargando" });
  useEffect(() => {
    if (!from || !to) return;
    let vivo = true;
    setCreados({ estado: "cargando" });
    fetch(`/api/marketing/anuncios-creados?store=${encodeURIComponent(store)}&from=${from}&to=${to}`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (AnunciosCreadosResultado & { error?: string }) | null;
        if (!vivo) return;
        if (!res.ok || !json || !Array.isArray(json.dias))
          setCreados({ estado: "error", mensaje: json?.error || "No se pudieron leer los anuncios de Meta." });
        else setCreados({ estado: "listo", datos: json });
      })
      .catch(() => vivo && setCreados({ estado: "error", mensaje: "No se pudieron leer los anuncios de Meta." }));
    return () => {
      vivo = false;
    };
  }, [store, from, to]);
  return creados;
}
const SHOWN = 6;

const dayNotes = (d: CpaTrendDay): string[] => {
  const notes: string[] = [];
  if (d.missing.length)
    notes.push(`Falta el gasto de ${d.missing.map((p) => TREND_PLATFORM_LABEL[p]).join(" y ")}: sin CPA.`);
  else if (d.real === 0 && (d.spendUsd ?? 0) > 0) notes.push("Gasto sin pedidos reales.");
  else if (!d.enough) notes.push("Todavía sin datos suficientes para evaluar este día.");
  if (d.today) notes.push("Hoy: el día sigue en curso.");
  else if (d.open) notes.push("Día abierto: aún pueden anularse pedidos y el CPA puede subir.");
  return notes;
};

const dayRows = (d: CpaTrendDay): TooltipRow[] => [
  { key: "cpa", color: CPA_COLOR, value: d.cpa == null ? "Sin dato" : usd(d.cpa), label: "CPA real" },
  {
    key: "cpaAll",
    color: CPA_ALL_COLOR,
    value: d.cpaAll == null ? "Sin dato" : usd(d.cpaAll),
    label: "CPA con todos los pedidos",
  },
  { key: "real", value: count(d.real), label: `pedidos reales (${count(d.created)} creados)` },
  { key: "meta", color: ENTITY_COLORS.meta, value: d.meta == null ? "Sin dato" : usd(d.meta), label: "gasto en Meta" },
  ...(d.tiktok === 0
    ? []
    : [
        {
          key: "tiktok",
          color: ENTITY_COLORS.tiktok,
          value: d.tiktok == null ? "Sin dato" : usd(d.tiktok),
          label: "gasto en TikTok",
        },
      ]),
];

/** Miniatura: el CPA real por día y el botón que abre el detalle. */
export function CpaTrendThumb({
  days,
  loading,
  products,
  periodText,
  onNavigate,
}: {
  days: CpaTrendDay[] | null;
  loading: boolean;
  products: ProductHighlight[];
  periodText: string;
  onNavigate: (view: MarketingView, anchor?: string) => void;
}) {
  const { targets: t } = useMarketingGoal();
  const [open, setOpen] = useState(false);
  const points = useMemo(() => (days ?? []).filter((d) => !d.today && d.cpa != null && d.enough), [days]);
  if (!days) return loading ? <small className={rs.note}>Consultando la tendencia…</small> : null;
  return (
    <div className={s.thumb}>
      <div className={s.thumbHead}>
        <p className={rs.sparkLabel}>CPA real por día · {count(days.length)} días</p>
        <button type="button" className={s.open} onClick={() => setOpen(true)}>
          <LineIcon aria-hidden="true" />
          Ver tendencia
        </button>
      </div>
      {points.length > 1 ? (
        <Sparkline
          ariaLabel="CPA real por día"
          color={CPA_COLOR}
          height={58}
          zoom
          openNote=""
          format={(value) => usd(value)}
          reference={{ value: t.cpaUsd, label: `Meta ${usd(t.cpaUsd)}` }}
          points={points.map((d) => ({
            key: d.date,
            value: d.cpa as number,
            title: shortDate(d.date),
            open: d.open,
            rows: dayRows(d).filter((row) => row.key === "cpa" || row.key === "cpaAll" || row.key === "real"),
            notes: d.open ? ["Día abierto: aún puede subir."] : undefined,
          }))}
        />
      ) : (
        <small className={rs.note}>Aún no hay dos días completos para dibujar la tendencia.</small>
      )}
      {open && (
        <CpaTrendDialog
          days={days}
          products={products}
          periodText={periodText}
          onClose={() => setOpen(false)}
          onNavigate={(view, anchor) => {
            setOpen(false);
            onNavigate(view, anchor);
          }}
        />
      )}
    </div>
  );
}

function CpaTrendDialog({
  days,
  products,
  periodText,
  onClose,
  onNavigate,
}: {
  days: CpaTrendDay[];
  products: ProductHighlight[];
  periodText: string;
  onClose: () => void;
  onNavigate: (view: MarketingView, anchor?: string) => void;
}) {
  const { targets: t } = useMarketingGoal();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !ref.current) return;
      const focusable = Array.from(
        ref.current.querySelectorAll<HTMLElement>("button:not([disabled]), summary, [href], [tabindex='0']"),
      );
      if (!focusable.length) return;
      const first = focusable[0],
        last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const reading = useMemo(() => readCpaTrend(days, t), [days, t]);
  const text = trendReadingText(reading, t);
  const overspend = useMemo(() => buildOverspend(products, t), [products, t]);
  const usable = comparableDays(days);
  const lastUsable = usable.at(-1) ?? null;
  const hasTiktok = days.some((d) => d.tiktok !== 0);
  const creados = useAnunciosCreados(days[0]?.date, days.at(-1)?.date);
  // Sin Meta configurado igual puede haber anuncios de TikTok.
  const datosCreados = creados.estado === "listo" ? creados.datos : null;
  const conTiktokNuevos = datosCreados?.tiktok.estado === "ok";
  const conCreadoPor = Boolean(datosCreados?.anuncios.some((a) => a.creadoPor));
  const creadosPorDia = new Map(datosCreados?.dias.map((d) => [d.date, d]) ?? []);
  const [diaElegido, setDiaElegido] = useState<string | null>(null);
  const anunciosElegidos: AnuncioCreado[] =
    datosCreados && diaElegido ? anunciosDelDia(datosCreados.anuncios, diaElegido) : [];
  const chartDays: CpaSpendDay[] = days.map((d) => ({
    key: d.date,
    label: shortDate(d.date),
    title: shortDate(d.date),
    cpa: d.today ? null : d.cpa,
    cpaAlt: d.today ? null : d.cpaAll,
    open: d.open,
    weak: !d.enough,
    spend: [
      { key: "meta", label: "gasto en Meta", value: d.meta, color: ENTITY_COLORS.meta },
      { key: "tiktok", label: "gasto en TikTok", value: d.tiktok, color: ENTITY_COLORS.tiktok },
    ],
    created: datosCreados
      ? [
          { key: "meta", label: "anuncios creados en Meta", value: creadosPorDia.get(d.date)?.meta ?? 0, color: ENTITY_COLORS.meta },
          {
            key: "tiktok",
            label: "anuncios nuevos en TikTok",
            value: creadosPorDia.get(d.date)?.tiktok ?? 0,
            color: ENTITY_COLORS.tiktok,
          },
        ]
      : undefined,
    rows: [
      ...dayRows(d),
      ...(datosCreados
        ? [
            {
              key: "ads-meta",
              color: ENTITY_COLORS.meta,
              value: count(creadosPorDia.get(d.date)?.meta ?? 0),
              label: "anuncios creados en Meta",
            },
            ...(conTiktokNuevos
              ? [
                  {
                    key: "ads-tiktok",
                    color: ENTITY_COLORS.tiktok,
                    value:
                      datosCreados.tiktok.hasta && d.date > datosCreados.tiktok.hasta
                        ? "Sin dato"
                        : count(creadosPorDia.get(d.date)?.tiktok ?? 0),
                    label: "anuncios nuevos en TikTok",
                  },
                ]
              : []),
          ]
        : []),
    ],
    notes: dayNotes(d),
  }));
  const shown = overspend.over.slice(0, SHOWN);
  const maxExcess = Math.max(1, ...shown.map((r) => r.excessUsd));

  return (
    <div
      className={a.overlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className={`${a.dialog} ${s.dialog}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className={a.dialogHead}>
          <h3 id={titleId}>
            <LineIcon aria-hidden="true" />
            Tendencia del CPA
          </h3>
          <button type="button" className={a.dialogClose} onClick={onClose} aria-label="Cerrar">
            <X aria-hidden="true" />
          </button>
        </header>

        <div className={`${a.dialogBody} ${s.body}`}>
          <section className={s.reading} aria-label="Qué está pasando">
            <p className={s.readingTitle}>{text.title}</p>
            <p className={s.readingDetail}>{text.detail}</p>
            {text.all && <p className={s.readingDetail}>{text.all}</p>}
            <div className={s.chips}>
              {reading.streakOver >= 2 ? (
                <span className={rs.status} data-tone="bad">
                  <AlertTriangle aria-hidden="true" />
                  {count(reading.streakOver)} días seguidos sobre la meta
                </span>
              ) : lastUsable && (lastUsable.cpa as number) <= t.cpaUsd ? (
                <span className={rs.status} data-tone="good">
                  <CheckCircle2 aria-hidden="true" />
                  Último día completo dentro de la meta
                </span>
              ) : lastUsable ? (
                <span className={rs.status} data-tone="bad">
                  <AlertTriangle aria-hidden="true" />
                  Último día completo sobre la meta por {usd((lastUsable.cpa as number) - t.cpaUsd)}
                </span>
              ) : null}
              {lastUsable && (
                <span className={s.rule}>
                  Último día completo ({shortDate(lastUsable.date)}): CPA real {usd(lastUsable.cpa)} · con todos los
                  pedidos {usd(lastUsable.cpaAll)}
                </span>
              )}
              <span className={s.rule}>
                Meta {usd(t.cpaUsd)} (CPA real) · se evalúa desde {count(t.evalMinRealOrders)} pedidos reales o{" "}
                {usd(t.evalSpendMultiple * t.cpaUsd)} de gasto
              </span>
            </div>
          </section>

          <section aria-labelledby={`${titleId}-dia`}>
            <div className={s.sectionHead}>
              <h4 id={`${titleId}-dia`}>Por día</h4>
              <p>Últimos {count(days.length)} días · USD · gasto del día ÷ pedidos creados ese día</p>
            </div>
            <CpaSpendChart
              days={chartDays}
              ariaLabel="CPA real y gasto por día"
              reference={{ value: t.cpaUsd, label: `Meta ${usd(t.cpaUsd)}` }}
              cpaTitle="CPA por día"
              altColor={CPA_ALL_COLOR}
              cpaFormat={(value) => usd(value)}
              spendFormat={(value) => usd(value).replace(/[,.]00$/, "")}
              createdTitle={conTiktokNuevos ? "Anuncios nuevos por día (Meta y TikTok)" : "Anuncios creados en Meta por día"}
              onPick={datosCreados ? (index) => setDiaElegido(days[index]?.date ?? null) : undefined}
            />
            <ChartLegend
              items={[
                { key: "cpa", name: "CPA real (sin anulados)", color: CPA_COLOR, mark: "line" },
                { key: "cpaAll", name: "CPA con todos los pedidos", color: CPA_ALL_COLOR, mark: "dash" },
                { key: "meta-rule", name: `Meta ${usd(t.cpaUsd)}`, color: "", mark: "rule" },
                {
                  key: "meta",
                  name: datosCreados ? "Meta (gasto y anuncios)" : "Gasto en Meta",
                  color: ENTITY_COLORS.meta,
                },
                ...(hasTiktok || conTiktokNuevos
                  ? [
                      {
                        key: "tiktok",
                        name: conTiktokNuevos ? "TikTok (gasto y anuncios)" : "Gasto en TikTok",
                        color: ENTITY_COLORS.tiktok,
                      },
                    ]
                  : []),
              ]}
            />
            {creados.estado === "cargando" ? (
              <p className={s.caption}>Leyendo los anuncios nuevos…</p>
            ) : creados.estado === "error" ? (
              <p className={s.caption}>Anuncios nuevos: {creados.mensaje}</p>
            ) : (
              <>
                {!creados.datos.configured && <p className={s.caption}>Anuncios de Meta: {creados.datos.mensaje}</p>}
                {creados.datos.configured && creados.datos.historial === "sin_historial" && (
                  <p className={s.caption}>
                    No se pudo leer el historial de cambios de Meta: se cuentan solo los anuncios que siguen existiendo
                    (los eliminados no aparecen).
                  </p>
                )}
                {creados.datos.noLeidas.length > 0 && (
                  <p className={s.caption}>
                    Anuncios creados sin {count(creados.datos.noLeidas.length)}{" "}
                    {creados.datos.noLeidas.length === 1 ? "cuenta" : "cuentas"} de Meta que no se pudieron leer.
                  </p>
                )}
                {creados.datos.tiktok.estado === "pendiente" && (
                  <p className={s.caption}>
                    Anuncios nuevos de TikTok: falta aplicar la migración 20261211120000_tiktok_anuncios_nuevos.sql.
                  </p>
                )}
                {creados.datos.tiktok.estado === "error" && (
                  <p className={s.caption}>Anuncios nuevos de TikTok: no se pudieron leer.</p>
                )}
                <details
                  className={s.table}
                  open={diaElegido != null}
                  onToggle={(event) => {
                    if (!(event.currentTarget as HTMLDetailsElement).open) setDiaElegido(null);
                    else if (!diaElegido) setDiaElegido(days.at(-1)?.date ?? null);
                  }}
                >
                  <summary>
                    {diaElegido
                      ? `Anuncios nuevos el ${shortDate(diaElegido)}: ${count(anunciosElegidos.length)}`
                      : "Ver los anuncios nuevos (toca un día del gráfico)"}
                  </summary>
                  {diaElegido && (
                    <div className={s.tableScroll}>
                      {(creadosPorDia.get(diaElegido)?.porCuenta.length ?? 0) > 1 && (
                        <p className={s.caption}>
                          {creadosPorDia
                            .get(diaElegido)!
                            .porCuenta.map((c) => `${c.name}: ${count(c.count)}`)
                            .join(" · ")}
                        </p>
                      )}
                      {anunciosElegidos.length ? (
                        <table>
                          <thead>
                            <tr>
                              <th scope="col">Anuncio</th>
                              <th scope="col">Plataforma</th>
                              <th scope="col">Campaña</th>
                              <th scope="col">Cuenta</th>
                              {conCreadoPor && <th scope="col">Lo creó</th>}
                              <th scope="col">Estado</th>
                              <th scope="col">Gasto desde entonces</th>
                            </tr>
                          </thead>
                          <tbody>
                            {anunciosElegidos.map((ad) => (
                              <tr key={`${ad.platform}-${ad.id}`}>
                                <th scope="row">{ad.name}</th>
                                <td>{PLATAFORMA_LABEL[ad.platform]}</td>
                                <td>{ad.campaign || "—"}</td>
                                <td>{ad.accountName}</td>
                                {conCreadoPor && <td>{ad.creadoPor || "—"}</td>}
                                <td>{estadoParaLista(ad)}</td>
                                <td>{ad.spend == null ? "Sin dato" : money(ad.spend, ad.currency)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <p className={s.caption}>Ese día no hubo anuncios nuevos.</p>
                      )}
                    </div>
                  )}
                </details>
              </>
            )}
            <p className={s.caption}>
              La distancia entre las dos líneas son los anulados de ese día. La escala del CPA no parte de cero:
              está ajustada para ver el cambio. Punto hueco: día abierto,
              todavía pueden anularse pedidos. Círculo punteado: día sin datos suficientes. La línea se corta donde
              falta el gasto o no hay datos suficientes. Hoy no se dibuja: sigue en curso. Anuncios nuevos: en
              Meta, los creados ese día (hora de la tienda) según su historial de cambios, también los que después se
              eliminaron.
              {conTiktokNuevos &&
                ` En TikTok, el primer día en que el anuncio tuvo entrega (TikTok no informa la fecha de creación)${
                  datosCreados?.tiktok.hasta ? `; datos hasta el ${shortDate(datosCreados.tiktok.hasta)}` : ""
                }.`}
            </p>
            <details className={s.table}>
              <summary>Ver los datos por día</summary>
              <div className={s.tableScroll}>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Día</th>
                      <th scope="col">Pedidos reales</th>
                      <th scope="col">Gasto</th>
                      <th scope="col">CPA real</th>
                      <th scope="col">CPA con todos</th>
                      {datosCreados && <th scope="col">Anuncios nuevos</th>}
                      <th scope="col">Nota</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...days].reverse().map((d) => (
                      <tr key={d.date}>
                        <th scope="row">{shortDate(d.date)}</th>
                        <td>
                          {count(d.real)} de {count(d.created)}
                        </td>
                        <td>{d.spendUsd == null ? "Sin dato" : usd(d.spendUsd)}</td>
                        <td>{d.cpa == null ? "Sin dato" : usd(d.cpa)}</td>
                        <td>{d.cpaAll == null ? "Sin dato" : usd(d.cpaAll)}</td>
                        {datosCreados && <td>{count(creadosPorDia.get(d.date)?.total ?? 0)}</td>}
                        <td>{dayNotes(d).join(" ") || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>

          <section aria-labelledby={`${titleId}-donde`}>
            <div className={s.sectionHead}>
              <h4 id={`${titleId}-donde`}>Dónde se va el gasto sobre la meta</h4>
              <p>{periodText} · gasto de las campañas de cada producto menos lo que costarían sus pedidos a la meta</p>
            </div>
            {overspend.over.length ? (
              <>
                <p className={s.pareto}>
                  {overspend.cut === 1 ? (
                    <>
                      <strong>1 producto</strong> concentra
                    </>
                  ) : (
                    <>
                      <strong>{count(overspend.cut)} productos</strong> concentran
                    </>
                  )}{" "}
                  el <strong>{percentage(overspend.cutShare)}</strong> de los {usd(overspend.totalExcessUsd)} gastados
                  por encima de la meta. Empieza por {overspend.cut === 1 ? "ese" : "esos"}.
                </p>
                <ol className={s.products}>
                  {shown.map((row, index) => (
                    <li key={row.key} data-key={index < overspend.cut ? "true" : undefined}>
                      <div className={s.productName}>
                        <strong>{row.name}</strong>
                        <small>
                          {count(row.realOrders)} pedidos reales de {count(row.created)} creados · gasto{" "}
                          {usd(row.spendUsd)} · CPA real{" "}
                          {row.cpaReal == null ? "sin pedidos" : `${row.approximate ? "≈ " : ""}${usd(row.cpaReal)}`} ·
                          con todos los pedidos{" "}
                          {row.cpaAll == null ? "sin pedidos" : `${row.approximate ? "≈ " : ""}${usd(row.cpaAll)}`}
                        </small>
                      </div>
                      <div className={s.excess}>
                        <span
                          className={s.bar}
                          style={{ width: `${Math.max(2, (row.excessUsd / maxExcess) * 100)}%` }}
                          aria-hidden="true"
                        />
                      </div>
                      <div className={s.excessValue}>
                        <strong>{usd(row.excessUsd)}</strong>
                        <small>{percentage(row.share)}</small>
                      </div>
                    </li>
                  ))}
                </ol>
                {overspend.over.length > shown.length && (
                  <p className={s.caption}>
                    Y {count(overspend.over.length - shown.length)} más con menos gasto sobre la meta.
                  </p>
                )}
              </>
            ) : (
              <p className={s.empty}>
                <CheckCircle2 aria-hidden="true" />
                Ningún producto con datos suficientes gasta por encima de la meta en este período.
              </p>
            )}
            <ul className={s.tally}>
              <li>
                <strong>{count(overspend.within)}</strong> dentro de la meta
              </li>
              <li>
                <strong>{count(overspend.pending.length)}</strong> todavía sin datos suficientes
              </li>
              {overspend.unassigned > 0 && (
                <li>
                  <strong>{count(overspend.unassigned)}</strong> sin campaña asignada
                </li>
              )}
            </ul>
            {overspend.pending.length > 0 && (
              <details className={s.pending}>
                <summary>
                  <Hourglass aria-hidden="true" />
                  Todavía sin datos suficientes: no los apagues ni los escales aún
                </summary>
                <ul>
                  {overspend.pending.map((p) => (
                    <li key={p.key}>
                      <strong>{p.name}</strong>
                      <span>
                        Lleva {count(p.realOrders)} {p.realOrders === 1 ? "pedido real" : "pedidos reales"} y{" "}
                        {usd(p.spendUsd)} de gasto. Le faltan {count(p.missingOrders)}{" "}
                        {p.missingOrders === 1 ? "pedido" : "pedidos"} o {usd(p.missingSpendUsd)} de gasto para
                        evaluarlo.
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </div>

        <footer className={a.dialogFoot}>
          <button type="button" className={a.secondary} onClick={onClose}>
            Cerrar
          </button>
          <button type="button" className={a.primary} onClick={() => onNavigate("cpa")}>
            Ver CPA por producto
          </button>
        </footer>
      </div>
    </div>
  );
}
