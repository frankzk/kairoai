"use client";
// Piezas compartidas de los gráficos de Marketing: líneas con cruz y tooltip,
// columnas (simples, apiladas o agrupadas) con tooltip por columna, leyenda.
// Marcas finas, un solo eje, colores por rol; el texto usa tokens de texto.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  bandIndex,
  columnPath,
  labelsFit,
  nearestIndex,
  niceTicks,
  shortName,
  xLabelIndexes,
} from "@/lib/marketing-chart";
import { count } from "./format";
import c from "./charts.module.css";

/** Orden fijo de la paleta categórica (theme.module.css). Nunca se cicla. */
export const SERIES_COLORS = [
  "var(--mk-series-1)",
  "var(--mk-series-2)",
  "var(--mk-series-3)",
  "var(--mk-series-4)",
] as const;

/** El color sigue a la entidad: Meta y TikTok tienen el suyo en todo el módulo. */
export const ENTITY_COLORS = {
  meta: "var(--mk-meta)",
  tiktok: "var(--mk-tiktok)",
  other: "var(--mk-other)",
} as const;

const GAP = 2;
const MAX_BAR = 24;

/** Ancho real del contenedor, para dibujar a tamaño de píxel (texto legible en móvil). */
function useWidth(initial = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Punto activo compartido por puntero y teclado (flechas, Inicio, Fin). */
function useCursor(n: number, onActive?: (index: number | null) => void) {
  const [active, setActiveState] = useState<number | null>(null);
  const setActive = useCallback(
    (index: number | null) => {
      setActiveState(index);
      onActive?.(index);
    },
    [onActive],
  );
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!n) return;
    const current = active ?? n - 1;
    const next =
      event.key === "ArrowLeft"
        ? Math.max(0, current - 1)
        : event.key === "ArrowRight"
          ? Math.min(n - 1, current + 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? n - 1
              : event.key === "Escape"
                ? null
                : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  };
  return {
    active: active != null && active < n ? active : null,
    setActive,
    frameProps: {
      tabIndex: 0,
      onKeyDown,
      onFocus: () => {
        if (n) setActive(n - 1);
      },
      onBlur: () => setActive(null),
    },
  };
}

const pointerX = (event: PointerEvent<SVGSVGElement>) =>
  event.clientX - event.currentTarget.getBoundingClientRect().left;

export type TooltipRow = {
  key: string;
  color?: string;
  value: string;
  label: string;
};

/** Tooltip: el valor manda, el nombre acompaña; clave de línea, no caja. */
export function ChartTooltip(props: Parameters<typeof Tooltip>[0]) {
  return <Tooltip {...props} />;
}

function Tooltip({
  x,
  y,
  width,
  title,
  rows,
  notes,
}: {
  x: number;
  y: number;
  width: number;
  title: string;
  rows: TooltipRow[];
  notes?: string[];
}) {
  const flip = x > width - 200;
  return (
    <div
      className={c.tooltip}
      style={{
        left: flip ? x - 12 : x + 12,
        top: y,
        transform: flip ? "translateX(-100%)" : undefined,
      }}
      aria-hidden="true"
    >
      <p className={c.tooltipTitle}>{title}</p>
      <ul className={c.tooltipRows}>
        {rows.map((row) => (
          <li key={row.key}>
            <span
              className={c.lineKey}
              style={{ background: row.color ?? "transparent" }}
            />
            <strong>{row.value}</strong>
            <span>{row.label}</span>
          </li>
        ))}
      </ul>
      {notes?.filter(Boolean).map((note) => (
        <p key={note} className={c.tooltipNote}>
          {note}
        </p>
      ))}
    </div>
  );
}

const describe = (title: string, rows: TooltipRow[], notes?: string[]) =>
  [title, ...rows.map((row) => `${row.label}: ${row.value}`), ...(notes ?? [])]
    .filter(Boolean)
    .join(". ");

function YAxis({
  ticks,
  y,
  left,
  right,
  format,
}: {
  ticks: number[];
  y: (value: number) => number;
  left: number;
  right: number;
  format: (value: number) => string;
}) {
  return (
    <g aria-hidden="true">
      {ticks.map((tick) => (
        <g key={tick}>
          {tick > 0 && (
            <line
              className={c.grid}
              x1={left}
              x2={right}
              y1={Math.round(y(tick)) + 0.5}
              y2={Math.round(y(tick)) + 0.5}
            />
          )}
          <text
            className={c.tick}
            x={left - 8}
            y={y(tick) + 4}
            textAnchor="end"
          >
            {format(tick)}
          </text>
        </g>
      ))}
      <line
        className={c.axis}
        x1={left}
        x2={right}
        y1={Math.round(y(0)) + 0.5}
        y2={Math.round(y(0)) + 0.5}
      />
    </g>
  );
}

const tickRoom = (ticks: number[], format: (value: number) => string) =>
  Math.ceil(Math.max(...ticks.map((tick) => format(tick).length)) * 6.6) + 12;

export type LineSeries = {
  key: string;
  name: string;
  color: string;
  values: number[];
};

/**
 * Líneas en el tiempo, un eje. Cruz que busca la fecha más cercana y un
 * tooltip con todas las series visibles. Etiqueta directa al final de cada
 * línea solo si hay sitio y no se pisan; si no, la leyenda y el tooltip.
 */
export function LineChart({
  dates,
  dateLabel,
  series,
  ariaLabel,
  format = count,
  height = 220,
}: {
  dates: string[];
  dateLabel: (date: string) => string;
  series: LineSeries[];
  ariaLabel: string;
  format?: (value: number) => string;
  height?: number;
}) {
  const [ref, width] = useWidth();
  const n = dates.length;
  const { active, setActive, frameProps } = useCursor(n);
  const max = Math.max(0, ...series.flatMap((s) => s.values));
  const ticks = niceTicks(max, 4, true);
  const top = ticks[ticks.length - 1];
  const ml = tickRoom(ticks, format);
  const mt = 10;
  const bottom = height - 26;
  const y = (value: number) => bottom - (value / top) * (bottom - mt);
  const lastYs = series.map((s) => y(s.values[n - 1] ?? 0));
  const endLabels =
    n > 1 &&
    series.length > 0 &&
    series.length <= 4 &&
    width >= 480 &&
    labelsFit(lastYs, 14);
  const mr = endLabels ? 132 : 12;
  const plotW = Math.max(10, width - ml - mr);
  const x = (index: number) =>
    n <= 1 ? ml + plotW / 2 : ml + (index / (n - 1)) * plotW;
  const rows = (index: number): TooltipRow[] =>
    [...series]
      .sort((a, b) => (b.values[index] ?? 0) - (a.values[index] ?? 0))
      .map((s) => ({
        key: s.key,
        color: s.color,
        value: format(s.values[index] ?? 0),
        label: s.name,
      }));
  return (
    <div
      ref={ref}
      className={c.frame}
      role="group"
      aria-label={`${ariaLabel}. Usa las flechas para recorrer las fechas.`}
      {...frameProps}
    >
      <svg
        className={c.svg}
        width={width}
        height={height}
        data-plot
        aria-hidden="true"
        onPointerMove={(event) =>
          setActive(nearestIndex(pointerX(event), n, ml, plotW))
        }
        onPointerDown={(event) =>
          setActive(nearestIndex(pointerX(event), n, ml, plotW))
        }
        onPointerLeave={() => setActive(null)}
      >
        <YAxis
          ticks={ticks}
          y={y}
          left={ml}
          right={ml + plotW}
          format={format}
        />
        {xLabelIndexes(n, plotW, 60).map((index) => (
          <text
            key={dates[index]}
            className={c.tick}
            x={x(index)}
            y={height - 6}
            textAnchor={
              n > 1 && index === 0
                ? "start"
                : n > 1 && index === n - 1
                  ? "end"
                  : "middle"
            }
          >
            {dateLabel(dates[index])}
          </text>
        ))}
        {active != null && (
          <line
            className={c.crosshair}
            x1={Math.round(x(active)) + 0.5}
            x2={Math.round(x(active)) + 0.5}
            y1={mt}
            y2={bottom}
          />
        )}
        {series.map((s) => (
          <g key={s.key}>
            {n > 1 && (
              <polyline
                points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}
            {(n === 1 || active == null) && (
              <circle
                cx={x(n - 1)}
                cy={y(s.values[n - 1] ?? 0)}
                r={4}
                fill={s.color}
                stroke="var(--mk-surface)"
                strokeWidth={4}
                paintOrder="stroke"
              />
            )}
            {active != null && (
              <circle
                cx={x(active)}
                cy={y(s.values[active] ?? 0)}
                r={4}
                fill={s.color}
                stroke="var(--mk-surface)"
                strokeWidth={4}
                paintOrder="stroke"
              />
            )}
          </g>
        ))}
        {endLabels &&
          series.map((s) => (
            <text
              key={s.key}
              x={x(n - 1) + 10}
              y={y(s.values[n - 1] ?? 0) + 4}
            >
              <tspan className={c.label}>
                {format(s.values[n - 1] ?? 0)}
              </tspan>
              <tspan className={c.labelName} dx={5}>
                {shortName(s.name)}
              </tspan>
            </text>
          ))}
      </svg>
      {active != null && series.length > 0 && (
        <Tooltip
          x={x(active)}
          y={mt}
          width={width}
          title={dateLabel(dates[active])}
          rows={rows(active)}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {active != null
          ? describe(dateLabel(dates[active]), rows(active))
          : ""}
      </p>
    </div>
  );
}

export type Segment = {
  key: string;
  label: string;
  value: number | null;
  color: string;
};

/**
 * Una columna por categoría. `stacks` es la lista de barras de la categoría:
 * una barra (serie única), una barra con varios segmentos (apilada) o varias
 * barras (agrupada). Los segmentos se apilan de abajo hacia arriba.
 */
export type ColumnBin = {
  key: string;
  /** Texto del eje X. */
  label: string;
  /** Encabezado del tooltip. */
  title: string;
  stacks: Segment[][];
  notes?: string[];
};

const stackTotal = (stack: Segment[]) =>
  stack.reduce((sum, seg) => sum + (seg.value ?? 0), 0);

/**
 * Columnas finas (≤ 24 px) con punta redondeada sobre una sola línea base,
 * 2 px de superficie entre segmentos y entre barras vecinas, tooltip por
 * columna (la columna entera es el blanco) y la cifra solo en el pico.
 */
export function ColumnChart({
  bins,
  ariaLabel,
  format = count,
  tickFormat,
  height = 190,
  integer = true,
  reference,
  labelPeak = true,
  onActive,
}: {
  bins: ColumnBin[];
  ariaLabel: string;
  format?: (value: number) => string;
  tickFormat?: (value: number) => string;
  height?: number;
  integer?: boolean;
  reference?: { value: number; label: string };
  labelPeak?: boolean;
  onActive?: (index: number | null) => void;
}) {
  const [ref, width] = useWidth();
  const n = bins.length;
  const { active, setActive, frameProps } = useCursor(n, onActive);
  const totals = bins.map((bin) => Math.max(0, ...bin.stacks.map(stackTotal)));
  const max = Math.max(0, reference?.value ?? 0, ...totals);
  const ticks = niceTicks(max, 4, integer);
  const top = ticks[ticks.length - 1];
  const axisFormat = tickFormat ?? format;
  const ml = tickRoom(ticks, axisFormat);
  const mr = 8;
  const mt = labelPeak ? 20 : 10;
  const bottom = height - 26;
  const plotW = Math.max(10, width - ml - mr);
  const band = n ? plotW / n : plotW;
  const y = (value: number) => bottom - (value / top) * (bottom - mt);
  const groups = Math.max(1, ...bins.map((bin) => bin.stacks.length));
  const barW = Math.max(
    2,
    Math.min(MAX_BAR, (band * 0.72 - GAP * (groups - 1)) / groups),
  );
  const groupW = barW * groups + GAP * (groups - 1);
  const peak = labelPeak && max > 0 ? totals.indexOf(Math.max(...totals)) : -1;
  // The peak label sits over the tallest bar of its group, kept inside the frame.
  const peakX = (index: number) => {
    const stacks = bins[index].stacks.map(stackTotal);
    const s = stacks.indexOf(Math.max(...stacks));
    const center =
      ml + index * band + (band - groupW) / 2 + s * (barW + GAP) + barW / 2;
    const half = (format(totals[index]).length * 6.6) / 2;
    return Math.min(width - half, Math.max(ml + half, center));
  };
  const rows = (bin: ColumnBin): TooltipRow[] => {
    // A stacked bar lists its segments top → bottom, as they are drawn.
    const out: TooltipRow[] = bin.stacks.flatMap((stack) =>
      [...stack].reverse().map((seg) => ({
        key: seg.key,
        color: seg.color,
        value: seg.value == null ? "Sin datos" : format(seg.value),
        label: seg.label,
      })),
    );
    if (bin.stacks.length === 1 && bin.stacks[0].length > 1)
      out.push({
        key: "total",
        value: format(stackTotal(bin.stacks[0])),
        label: "Total",
      });
    return out;
  };
  const current = active != null ? bins[active] : null;
  return (
    <div
      ref={ref}
      className={c.frame}
      role="group"
      aria-label={`${ariaLabel}. Usa las flechas para recorrer las columnas.`}
      {...frameProps}
    >
      <svg
        className={c.svg}
        width={width}
        height={height}
        data-plot
        aria-hidden="true"
        onPointerMove={(event) =>
          setActive(bandIndex(pointerX(event), n, ml, plotW))
        }
        onPointerDown={(event) =>
          setActive(bandIndex(pointerX(event), n, ml, plotW))
        }
        onPointerLeave={() => setActive(null)}
      >
        {active != null && (
          <rect
            className={c.wash}
            x={ml + active * band}
            y={mt}
            width={band}
            height={bottom - mt}
            rx={3}
          />
        )}
        <YAxis
          ticks={ticks}
          y={y}
          left={ml}
          right={ml + plotW}
          format={axisFormat}
        />
        {bins.map((bin, index) => {
          const x0 = ml + index * band + (band - groupW) / 2;
          return (
            <g
              key={bin.key}
              className={index === active ? c.activeMark : undefined}
            >
              {bin.stacks.map((stack, s) => {
                const visible = stack.filter((seg) => (seg.value ?? 0) > 0);
                let base = 0;
                return visible.map((seg, i) => {
                  const from = y(base);
                  base += seg.value ?? 0;
                  const to = y(base);
                  const last = i === visible.length - 1;
                  const h = from - to - (last || from - to <= GAP ? 0 : GAP);
                  const bx = x0 + s * (barW + GAP);
                  return last ? (
                    <path
                      key={seg.key}
                      d={columnPath(bx, to, barW, h)}
                      fill={seg.color}
                    />
                  ) : (
                    <rect
                      key={seg.key}
                      x={bx}
                      y={from - h}
                      width={barW}
                      height={Math.max(0, h)}
                      fill={seg.color}
                    />
                  );
                });
              })}
            </g>
          );
        })}
        {reference && reference.value <= top && (
          <g aria-hidden="true">
            <line
              className={c.reference}
              x1={ml}
              x2={ml + plotW}
              y1={Math.round(y(reference.value)) + 0.5}
              y2={Math.round(y(reference.value)) + 0.5}
            />
            <text
              className={c.tick}
              x={ml + plotW}
              y={y(reference.value) - 5}
              textAnchor="end"
            >
              {reference.label}
            </text>
          </g>
        )}
        {peak >= 0 && (
          <text
            className={c.label}
            x={peakX(peak)}
            y={y(totals[peak]) - 6}
            textAnchor="middle"
          >
            {format(totals[peak])}
          </text>
        )}
        {xLabelIndexes(n, plotW, 52).map((index) => (
          <text
            key={bins[index].key}
            className={c.tick}
            x={ml + index * band + band / 2}
            y={height - 6}
            textAnchor="middle"
          >
            {bins[index].label}
          </text>
        ))}
      </svg>
      {current && active != null && (
        <Tooltip
          x={ml + active * band + band / 2}
          y={mt}
          width={width}
          title={current.title}
          rows={rows(current)}
          notes={current.notes}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {current ? describe(current.title, rows(current), current.notes) : ""}
      </p>
    </div>
  );
}

export type LegendItem = {
  key: string;
  name: ReactNode;
  color?: string;
  /** Mismo dibujo que la marca: rectángulo (barras), línea, línea a trazos, o regla (referencia). */
  mark?: "rect" | "line" | "dash" | "rule";
  hidden?: boolean;
};

/**
 * Leyenda: siempre con dos o más series. Con `onToggle` cada nombre
 * muestra u oculta su serie (los demás conservan su color).
 */
export function ChartLegend({
  items,
  onToggle,
  label = "Leyenda",
}: {
  items: LegendItem[];
  onToggle?: (key: string) => void;
  label?: string;
}) {
  return (
    <ul className={c.legend} aria-label={label}>
      {items.map((item) => {
        const mark = item.mark ?? "rect";
        const swatch = (
          <span
            className={
              mark === "line"
                ? c.swatchLine
                : mark === "dash"
                  ? c.swatchDash
                  : mark === "rule"
                  ? c.swatchRule
                  : c.swatchRect
            }
            style={
              mark === "rule"
                ? undefined
                : mark === "dash"
                  ? { borderTopColor: item.color }
                  : { background: item.color }
            }
            aria-hidden="true"
          />
        );
        return (
          <li key={item.key}>
            {onToggle ? (
              <button
                type="button"
                className={c.legendItem}
                aria-pressed={!item.hidden}
                onClick={() => onToggle(item.key)}
              >
                {swatch}
                {item.name}
              </button>
            ) : (
              <span className={c.legendItem}>
                {swatch}
                {item.name}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export type SparkPoint = {
  key: string;
  value: number;
  /** Encabezado del tooltip (la fecha). */
  title: string;
  /** Día en curso: punto hueco y nota en el tooltip. */
  open?: boolean;
  rows?: TooltipRow[];
  notes?: string[];
};

/**
 * Tendencia mínima detrás de una cifra grande: línea de 2 px con lavado
 * suave, la meta como regla fina, el último punto marcado (hueco si el día
 * sigue en curso), cruz y tooltip al pasar o con las flechas. Sin ejes: la
 * cifra del mosaico ya da el valor; la tabla oculta da cada día.
 */
export function Sparkline({
  points,
  ariaLabel,
  format = count,
  reference,
  height = 64,
  color = SERIES_COLORS[0],
  zoom = false,
  openNote = "Día en curso",
}: {
  points: SparkPoint[];
  ariaLabel: string;
  format?: (value: number) => string;
  reference?: { value: number; label: string };
  height?: number;
  color?: string;
  /**
   * Escala ajustada a los valores (no desde cero) y sin lavado: para una
   * medida que se mueve en una franja angosta, como un CPA. La línea marca
   * posición, no largo, así que no necesita la base en cero.
   */
  zoom?: boolean;
  /** Nota del tooltip en un punto `open` ("" = ninguna). */
  openNote?: string;
}) {
  const [ref, width] = useWidth(320);
  const n = points.length;
  const { active, setActive, frameProps } = useCursor(n);
  const values = points.map((p) => p.value);
  const top = Math.max(1, reference?.value ?? 0, ...values) * 1.08;
  const inRange = reference ? [...values, reference.value] : values;
  const hi = Math.max(...inRange, 0),
    lo = Math.min(...inRange, hi);
  const pad = (hi - lo) * 0.18 || Math.max(1, hi * 0.1);
  // La etiqueta de la meta va del lado libre: debajo de la regla si la línea termina por encima.
  const labelBelow = zoom && reference != null && (values[n - 1] ?? 0) > reference.value;
  const mt = zoom && reference && !labelBelow ? 16 : 6,
    mb = labelBelow ? 16 : 6,
    ml = 4,
    mr = 6;
  const plotW = Math.max(10, width - ml - mr);
  const bottom = height - mb;
  const x = (index: number) =>
    n <= 1 ? ml + plotW / 2 : ml + (index / (n - 1)) * plotW;
  const y = (value: number) =>
    zoom
      ? bottom - ((value - (lo - pad)) / (hi - lo + 2 * pad)) * (bottom - mt)
      : bottom - (value / top) * (bottom - mt);
  const line = values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const area =
    n > 1 ? `${x(0)},${bottom} ${line} ${x(n - 1)},${bottom}` : "";
  const last = points[n - 1];
  const rowsOf = (p: SparkPoint): TooltipRow[] =>
    p.rows ?? [{ key: "value", color, value: format(p.value), label: ariaLabel }];
  const current = active != null ? points[active] : null;
  return (
    <div
      ref={ref}
      className={c.frame}
      role="group"
      aria-label={`${ariaLabel}. Usa las flechas para recorrer los días.`}
      {...frameProps}
    >
      <svg
        className={c.svg}
        width={width}
        height={height}
        data-plot
        aria-hidden="true"
        onPointerMove={(event) =>
          setActive(nearestIndex(pointerX(event), n, ml, plotW))
        }
        onPointerDown={(event) =>
          setActive(nearestIndex(pointerX(event), n, ml, plotW))
        }
        onPointerLeave={() => setActive(null)}
      >
        {reference && (
          <g>
            <line
              className={c.reference}
              x1={ml}
              x2={ml + plotW}
              y1={Math.round(y(reference.value)) + 0.5}
              y2={Math.round(y(reference.value)) + 0.5}
            />
            <text
              className={c.tick}
              x={ml + plotW}
              y={labelBelow ? y(reference.value) + 12 : y(reference.value) - 4}
              textAnchor="end"
            >
              {reference.label}
            </text>
          </g>
        )}
        {active != null && (
          <line
            className={c.crosshair}
            x1={Math.round(x(active)) + 0.5}
            x2={Math.round(x(active)) + 0.5}
            y1={mt}
            y2={bottom}
          />
        )}
        {n > 1 && !zoom && <polygon points={area} fill={color} opacity={0.1} />}
        {n > 1 && (
          <polyline
            points={line}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {last && (active == null || active === n - 1) && (
          <circle
            cx={x(n - 1)}
            cy={y(last.value)}
            r={last.open ? 3.5 : 4}
            fill={last.open ? "var(--mk-surface)" : color}
            stroke={last.open ? color : "var(--mk-surface)"}
            strokeWidth={last.open ? 2 : 4}
            paintOrder="stroke"
          />
        )}
        {current && active != null && active !== n - 1 && (
          <circle
            cx={x(active)}
            cy={y(current.value)}
            r={4}
            fill={color}
            stroke="var(--mk-surface)"
            strokeWidth={4}
            paintOrder="stroke"
          />
        )}
      </svg>
      {current && active != null && (
        <Tooltip
          x={x(active)}
          y={0}
          width={width}
          title={current.title}
          rows={rowsOf(current)}
          notes={[...(current.notes ?? []), current.open ? openNote : ""]}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {current ? describe(current.title, rowsOf(current), current.notes) : ""}
      </p>
      <table className="sr-only">
        <caption>{ariaLabel}</caption>
        <tbody>
          {points.map((p) => (
            <tr key={p.key}>
              <th scope="row">{p.title}</th>
              <td>{format(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type CpaSpendDay = {
  key: string;
  /** Texto del eje X. */
  label: string;
  /** Encabezado del tooltip. */
  title: string;
  /** CPA del día; null = sin dato (falta gasto o pedidos). */
  cpa: number | null;
  /** Segunda medida del mismo eje (CPA con todos los pedidos); null = sin dato. */
  cpaAlt?: number | null;
  /** Día abierto: punto hueco (todavía puede cambiar). */
  open?: boolean;
  /** Sin datos suficientes: punto gris, fuera de la línea. */
  weak?: boolean;
  /** Gasto del día, apilado de abajo hacia arriba; null = sin dato. */
  spend: Segment[];
  /** Tercer panel opcional: anuncios nuevos ese día, apilados por plataforma. */
  created?: Segment[];
  rows: TooltipRow[];
  notes?: string[];
};

/**
 * CPA y gasto por día, uno sobre otro con el MISMO eje de días (dos medidas de
 * escala distinta nunca comparten eje Y: dos paneles). Arriba, el CPA como
 * línea con la meta de regla; abajo, el gasto en columnas. Una sola banda de
 * cursor cruza los dos paneles y un tooltip dice todo lo del día. La línea se
 * corta donde no hay dato o no hay muestra: no se une lo que no se puede leer.
 */
export function CpaSpendChart({
  days,
  ariaLabel,
  reference,
  cpaFormat,
  spendFormat,
  cpaTitle = "CPA real por día",
  spendTitle = "Gasto por día",
  color = SERIES_COLORS[1],
  altColor = SERIES_COLORS[2],
  createdTitle = "Anuncios nuevos por día",
  onPick,
}: {
  days: CpaSpendDay[];
  ariaLabel: string;
  reference?: { value: number; label: string };
  cpaFormat: (value: number) => string;
  spendFormat: (value: number) => string;
  cpaTitle?: string;
  spendTitle?: string;
  color?: string;
  /** Color de la segunda línea (`cpaAlt`), que además va a trazos. */
  altColor?: string;
  /** Título del tercer panel (solo se dibuja si algún día trae `created`). */
  createdTitle?: string;
  /** Clic o Enter sobre un día. */
  onPick?: (index: number) => void;
}) {
  const [ref, width] = useWidth(720);
  const n = days.length;
  const { active, setActive, frameProps } = useCursor(n);
  // Escala del CPA ajustada a lo que se puede leer (días con dato y muestra)
  // más la meta: una línea marca posición, no largo, y desde cero la franja
  // donde se mueve el CPA quedaría aplastada. Las marcas van en números redondos.
  const solid = days.filter((d) => d.cpa != null && !d.weak).map((d) => d.cpa as number);
  const alt = days.filter((d) => d.cpaAlt != null && !d.weak).map((d) => d.cpaAlt as number);
  const inRange = [...solid, ...alt, ...(reference ? [reference.value] : [])];
  const cpaHi = inRange.length ? Math.max(...inRange) : 1;
  const cpaLo = inRange.length ? Math.min(...inRange) : 0;
  const step = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100].find((v) => (cpaHi - cpaLo) / v <= 4) ?? 250;
  const cpaBase = Math.max(0, Math.floor((cpaLo - step * 0.25) / step) * step);
  const cpaTop = Math.max(cpaBase + step, Math.ceil((cpaHi + step * 0.25) / step) * step);
  const cpaTicks: number[] = [];
  for (let v = cpaBase; v <= cpaTop + step / 1000; v += step) cpaTicks.push(Math.round(v * 100) / 100);
  const spendTotals = days.map((d) => stackTotal(d.spend));
  const spendTicks = niceTicks(Math.max(0, ...spendTotals), 2, true);
  const spendTop = spendTicks[spendTicks.length - 1];
  const withCreated = days.some((d) => d.created !== undefined);
  const createdTotals = days.map((d) => stackTotal(d.created ?? []));
  const createdTicks = withCreated ? niceTicks(Math.max(1, ...createdTotals), 2, true) : [0];
  const createdTop = createdTicks[createdTicks.length - 1] || 1;
  const createdFormat = (value: number) => String(Math.round(value));
  const ml = Math.max(
    tickRoom(cpaTicks, cpaFormat),
    tickRoom(spendTicks, spendFormat),
    withCreated ? tickRoom(createdTicks, createdFormat) : 0,
  );
  const mr = 12;
  const a0 = 24,
    a1 = a0 + 132;
  const b0 = a1 + 46,
    b1 = b0 + 78;
  // Tercer panel: misma banda de días, su propio eje (otra medida, otra escala).
  const c0 = b1 + 46,
    c1 = c0 + 64;
  const bottom = withCreated ? c1 : b1;
  const height = bottom + 26;
  const plotW = Math.max(10, width - ml - mr);
  const band = n ? plotW / n : plotW;
  const cx = (index: number) => ml + (index + 0.5) * band;
  const yCpa = (value: number) => a1 - ((value - cpaBase) / (cpaTop - cpaBase)) * (a1 - a0);
  const ySpend = (value: number) => b1 - (value / spendTop) * (b1 - b0);
  const yCreated = (value: number) => c1 - (value / createdTop) * (c1 - c0);
  const barW = Math.max(2, Math.min(MAX_BAR, band * 0.6));
  // Tramos de la línea: días seguidos con dato y con muestra.
  const runs: number[][] = [];
  let run: number[] = [];
  days.forEach((d, i) => {
    if (d.cpa != null && !d.weak) run.push(i);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  });
  if (run.length) runs.push(run);
  const lastSolid = runs.length ? runs[runs.length - 1].at(-1)! : -1;
  // La segunda línea usa los mismos días (se corta donde se corta la principal).
  const altRuns = runs.map((indexes) => indexes.filter((i) => days[i].cpaAlt != null));
  const lastAlt = lastSolid >= 0 && days[lastSolid].cpaAlt != null ? lastSolid : -1;
  // Las dos cifras del final no se pisan: la de arriba sube, la de abajo baja.
  const altBelow = lastAlt >= 0 && (days[lastAlt].cpaAlt as number) <= (days[lastSolid].cpa as number);
  // La etiqueta de la meta va del lado libre de la regla.
  const refBelow =
    reference != null && lastSolid >= 0 && (days[lastSolid].cpa as number) > reference.value;
  const current = active != null ? days[active] : null;
  return (
    <div
      ref={ref}
      className={c.frame}
      role="group"
      aria-label={`${ariaLabel}. Usa las flechas para recorrer los días.`}
      {...frameProps}
      onKeyDown={(event) => {
        if (onPick && event.key === "Enter" && active != null) {
          event.preventDefault();
          onPick(active);
          return;
        }
        frameProps.onKeyDown(event);
      }}
    >
      <svg
        className={c.svg}
        width={width}
        height={height}
        data-plot
        aria-hidden="true"
        onPointerMove={(event) => setActive(bandIndex(pointerX(event), n, ml, plotW))}
        onPointerDown={(event) => setActive(bandIndex(pointerX(event), n, ml, plotW))}
        onPointerLeave={() => setActive(null)}
        onClick={(event) => {
          if (!onPick || !n) return;
          const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
          onPick(bandIndex(x, n, ml, plotW));
        }}
        style={onPick ? { cursor: "pointer" } : undefined}
      >
        {active != null && (
          <rect className={c.wash} x={ml + active * band} y={a0} width={band} height={bottom - a0} rx={3} />
        )}
        <text className={c.panelTitle} x={0} y={12}>
          {cpaTitle}
        </text>
        <g>
          {cpaTicks.map((tick) => (
            <g key={tick}>
              <line
                className={c.grid}
                x1={ml}
                x2={ml + plotW}
                y1={Math.round(yCpa(tick)) + 0.5}
                y2={Math.round(yCpa(tick)) + 0.5}
              />
              <text className={c.tick} x={ml - 8} y={yCpa(tick) + 4} textAnchor="end">
                {cpaFormat(tick)}
              </text>
            </g>
          ))}
        </g>
        {reference && reference.value <= cpaTop && (
          <g>
            <line
              className={c.reference}
              x1={ml}
              x2={ml + plotW}
              y1={Math.round(yCpa(reference.value)) + 0.5}
              y2={Math.round(yCpa(reference.value)) + 0.5}
            />
            <text
              className={c.tick}
              x={ml + plotW}
              y={refBelow ? yCpa(reference.value) + 13 : yCpa(reference.value) - 5}
              textAnchor="end"
            >
              {reference.label}
            </text>
          </g>
        )}
        {altRuns.map(
          (indexes) =>
            indexes.length > 1 && (
              <polyline
                key={`alt-${indexes[0]}`}
                points={indexes.map((i) => `${cx(i)},${yCpa(days[i].cpaAlt as number)}`).join(" ")}
                fill="none"
                stroke={altColor}
                strokeWidth={2}
                strokeDasharray="5 4"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ),
        )}
        {active != null && days[active].cpaAlt != null && !days[active].weak && (
          <circle
            cx={cx(active)}
            cy={yCpa(days[active].cpaAlt as number)}
            r={4}
            fill={altColor}
            stroke="var(--mk-surface)"
            strokeWidth={2}
          />
        )}
        {runs.map(
          (indexes) =>
            indexes.length > 1 && (
              <polyline
                key={`run-${indexes[0]}`}
                points={indexes.map((i) => `${cx(i)},${yCpa(days[i].cpa as number)}`).join(" ")}
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ),
        )}
        {days.map((d, i) =>
          d.cpa == null ? null : d.weak ? (
            <circle key={d.key} className={c.weakMark} cx={cx(i)} cy={a1 - 7} r={3.5} />
          ) : (
            <circle
              key={d.key}
              cx={cx(i)}
              cy={yCpa(d.cpa)}
              r={i === active ? 5 : 4}
              fill={d.open ? "var(--mk-surface)" : color}
              stroke={d.open ? color : "var(--mk-surface)"}
              strokeWidth={2}
            />
          ),
        )}
        {lastSolid >= 0 && active == null && (
          <text
            className={c.label}
            x={cx(lastSolid)}
            y={yCpa(days[lastSolid].cpa as number) + (lastAlt >= 0 && !altBelow ? 18 : -10)}
            textAnchor={lastSolid > n - 3 ? "end" : "middle"}
          >
            {cpaFormat(days[lastSolid].cpa as number)}
          </text>
        )}
        {lastAlt >= 0 && active == null && (
          <text
            className={c.label}
            x={cx(lastAlt)}
            y={yCpa(days[lastAlt].cpaAlt as number) + (altBelow ? 18 : -10)}
            textAnchor={lastAlt > n - 3 ? "end" : "middle"}
          >
            {cpaFormat(days[lastAlt].cpaAlt as number)}
          </text>
        )}
        <text className={c.panelTitle} x={0} y={b0 - 14}>
          {spendTitle}
        </text>
        <YAxis ticks={spendTicks} y={ySpend} left={ml} right={ml + plotW} format={spendFormat} />
        {days.map((d, index) => {
          const visible = d.spend.filter((seg) => (seg.value ?? 0) > 0);
          const bx = cx(index) - barW / 2;
          let base = 0;
          return (
            <g key={d.key} className={index === active ? c.activeMark : undefined}>
              {visible.map((seg, i) => {
                const from = ySpend(base);
                base += seg.value ?? 0;
                const to = ySpend(base);
                const last = i === visible.length - 1;
                const h = from - to - (last || from - to <= GAP ? 0 : GAP);
                return last ? (
                  <path key={seg.key} d={columnPath(bx, to, barW, h)} fill={seg.color} />
                ) : (
                  <rect key={seg.key} x={bx} y={from - h} width={barW} height={Math.max(0, h)} fill={seg.color} />
                );
              })}
            </g>
          );
        })}
        {withCreated && (
          <>
            <text className={c.panelTitle} x={0} y={c0 - 14}>
              {createdTitle}
            </text>
            <YAxis ticks={createdTicks} y={yCreated} left={ml} right={ml + plotW} format={createdFormat} />
            {days.map((d, index) => {
              const visible = (d.created ?? []).filter((seg) => (seg.value ?? 0) > 0);
              if (!visible.length) return null;
              const bx = cx(index) - barW / 2;
              const top = yCreated(createdTotals[index]);
              let base = 0;
              return (
                <g key={d.key} className={index === active ? c.activeMark : undefined}>
                  {visible.map((seg, i) => {
                    const from = yCreated(base);
                    base += seg.value ?? 0;
                    const to = yCreated(base);
                    const last = i === visible.length - 1;
                    const h = from - to - (last || from - to <= GAP ? 0 : GAP);
                    return last ? (
                      <path key={seg.key} d={columnPath(bx, to, barW, h)} fill={seg.color} />
                    ) : (
                      <rect key={seg.key} x={bx} y={from - h} width={barW} height={Math.max(0, h)} fill={seg.color} />
                    );
                  })}
                  {active == null && band >= 22 && (
                    <text className={c.tick} x={cx(index)} y={top - 4} textAnchor="middle">
                      {createdTotals[index]}
                    </text>
                  )}
                </g>
              );
            })}
          </>
        )}
        {xLabelIndexes(n, plotW, 52).map((index) => (
          <text key={days[index].key} className={c.tick} x={cx(index)} y={height - 6} textAnchor="middle">
            {days[index].label}
          </text>
        ))}
      </svg>
      {current && active != null && (
        <Tooltip x={cx(active)} y={a0} width={width} title={current.title} rows={current.rows} notes={current.notes} />
      )}
      <p className="sr-only" aria-live="polite">
        {current ? describe(current.title, current.rows, current.notes) : ""}
      </p>
    </div>
  );
}
