// Las métricas de Meta que Kairo guarda por hora, por día y por ventana de días
// (02/01/2027). Puro: pasa una fila de /insights a las columnas de
// meta_insights_hourly y meta_insights_daily, suma filas y saca las tasas.
//
// Meta no da por hora el alcance, la frecuencia (métricas únicas) ni los campos
// video_*: solo se piden sin el desglose por hora.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/insights/breakdowns
//
// Un objeto que Meta devuelve sin una acción no tuvo ninguna: es 0. Un objeto que
// Meta no devuelve no tiene fila: es null. Pruebas: tests/marketing-surf.test.ts.
import { purchasesOf } from "./marketing-sources";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "" || !["string", "number"].includes(typeof v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export type NivelMeta = "campaign" | "adset" | "ad";
export const NIVELES_META: readonly NivelMeta[] = ["campaign", "adset", "ad"];

/** Lo que se puede sumar entre horas, días y campañas. */
export interface MetricasMeta {
  spend: number;
  impressions: number;
  clicks: number;
  inline_link_clicks: number;
  outbound_clicks: number | null;
  landing_page_view: number | null;
  add_to_cart: number | null;
  initiate_checkout: number | null;
  purchase: number | null;
  purchase_value: number | null;
  messaging_started: number | null;
  video_3s_views: number | null;
}
/** Además, lo que solo viene sin el desglose por hora. El alcance y la frecuencia no se suman. */
export interface MetricasDelDia extends MetricasMeta {
  reach: number | null;
  frequency: number | null;
  video_play: number | null;
  video_p25: number | null;
  video_p50: number | null;
  video_p75: number | null;
  video_p100: number | null;
  video_thruplay: number | null;
}

const COMUNES = ["spend", "impressions", "clicks", "inline_link_clicks", "outbound_clicks", "actions", "action_values"];
export const CAMPOS_POR_HORA = COMUNES;
export const CAMPOS_DEL_DIA = [
  ...COMUNES,
  "reach",
  "frequency",
  "video_play_actions",
  "video_p25_watched_actions",
  "video_p50_watched_actions",
  "video_p75_watched_actions",
  "video_p100_watched_actions",
  "video_thruplay_watched_actions",
];

/** La primera clase de acción que traiga la fila: nunca se cuenta dos veces la misma. Sin ninguna, 0. */
function accion(lista: unknown, tipos: readonly string[]): number {
  const filas = arr(lista).map(obj);
  for (const tipo of tipos) {
    const fila = filas.find((f) => f.action_type === tipo);
    if (fila) return num(fila.value) ?? 0;
  }
  return 0;
}
const video = (lista: unknown): number => arr(lista).reduce<number>((n, f) => n + (num(obj(f).value) ?? 0), 0);

const VISTA_PAGINA = ["omni_landing_page_view", "landing_page_view"];
const CARRITO = ["omni_add_to_cart", "add_to_cart", "offsite_conversion.fb_pixel_add_to_cart"];
const INICIO_PAGO = ["omni_initiated_checkout", "initiate_checkout", "offsite_conversion.fb_pixel_initiate_checkout"];
// Las mismas clases, en el mismo orden, que las compras del píxel (purchasesOf).
const COMPRA = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];
const MENSAJE = ["onsite_conversion.messaging_conversation_started_7d"];

/** Una fila de /insights con desglose por hora. Lanza si no trae el gasto: no se guarda un 0 inventado. */
export function metricasDeFila(fila: unknown): MetricasMeta {
  const f = obj(fila);
  const spend = num(f.spend);
  if (spend === null) throw new Error("Fila de Meta sin gasto");
  return {
    spend,
    impressions: num(f.impressions) ?? 0,
    clicks: num(f.clicks) ?? 0,
    inline_link_clicks: num(f.inline_link_clicks) ?? 0,
    outbound_clicks: accion(f.outbound_clicks, ["outbound_click"]),
    landing_page_view: accion(f.actions, VISTA_PAGINA),
    add_to_cart: accion(f.actions, CARRITO),
    initiate_checkout: accion(f.actions, INICIO_PAGO),
    purchase: purchasesOf(f),
    purchase_value: accion(f.action_values, COMPRA),
    messaging_started: accion(f.actions, MENSAJE),
    video_3s_views: accion(f.actions, ["video_view"]),
  };
}

/** Una fila de /insights sin el desglose por hora. */
export function metricasDelDia(fila: unknown): MetricasDelDia {
  const f = obj(fila);
  return {
    ...metricasDeFila(f),
    reach: num(f.reach),
    frequency: num(f.frequency),
    video_play: video(f.video_play_actions),
    video_p25: video(f.video_p25_watched_actions),
    video_p50: video(f.video_p50_watched_actions),
    video_p75: video(f.video_p75_watched_actions),
    video_p100: video(f.video_p100_watched_actions),
    video_thruplay: video(f.video_thruplay_watched_actions),
  };
}

const SUMABLES = [
  "spend", "impressions", "clicks", "inline_link_clicks", "outbound_clicks", "landing_page_view", "add_to_cart", "initiate_checkout",
  "purchase", "purchase_value", "messaging_started", "video_3s_views", "video_play", "video_p25", "video_p50", "video_p75", "video_p100", "video_thruplay",
] as const;

/** Lo que llega de la base: numeric viaja como texto. */
export type FilaMetricas = Partial<Record<(typeof SUMABLES)[number] | "reach" | "frequency", number | string | null>>;

/** Suma de varias filas. null = ninguna fila, o ninguna con ese dato. El alcance solo sale cuando la fila es una. */
export function sumarMetricas(filas: readonly FilaMetricas[]): MetricasDelDia | null {
  if (!filas.length) return null;
  const total = Object.fromEntries(
    SUMABLES.map((campo) => {
      const valores = filas.map((f) => num(f[campo])).filter((v): v is number => v !== null);
      return [campo, valores.length ? valores.reduce((a, b) => a + b, 0) : null];
    }),
  ) as unknown as MetricasDelDia;
  const una = filas.length === 1 ? filas[0] : null;
  return {
    ...total,
    spend: total.spend ?? 0,
    impressions: total.impressions ?? 0,
    clicks: total.clicks ?? 0,
    inline_link_clicks: total.inline_link_clicks ?? 0,
    reach: una ? num(una.reach) : null,
    frequency: una ? num(una.frequency) : null,
  };
}

const r2 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const r4 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10_000) / 10_000);
const entre = (a: number | null, b: number | null) => (a === null || b === null || !(b > 0) ? null : a / b);

export interface SalidaMeta {
  impresiones: number | null;
  alcance: number | null;
  frecuencia: number | null;
  cpm: number | null;
  clics: number | null;
  ctr: number | null;
  cpc: number | null;
  clics_enlace: number | null;
  ctr_enlace: number | null;
  cpc_enlace: number | null;
  vistas_pagina: number | null;
  inicios_pago: number | null;
  mensajes_iniciados: number | null;
}

/** Los campos de Meta como los ve el asistente. `aUsd` pasa de la moneda de la cuenta a dólares. */
export function salidaMeta(m: MetricasDelDia | null, aUsd: (v: number) => number | null): SalidaMeta {
  const gasto = m ? aUsd(m.spend) : null;
  return {
    impresiones: m?.impressions ?? null,
    alcance: m?.reach ?? null,
    frecuencia: r2(m?.frequency ?? null),
    cpm: r2(gasto === null ? null : entre(gasto * 1000, m!.impressions)),
    clics: m?.clicks ?? null,
    ctr: r2(m ? entre(m.clicks * 100, m.impressions) : null),
    cpc: r2(gasto === null ? null : entre(gasto, m!.clicks)),
    clics_enlace: m?.inline_link_clicks ?? null,
    ctr_enlace: r2(m ? entre(m.inline_link_clicks * 100, m.impressions) : null),
    cpc_enlace: r2(gasto === null ? null : entre(gasto, m!.inline_link_clicks)),
    vistas_pagina: r2(m?.landing_page_view ?? null),
    inicios_pago: r2(m?.initiate_checkout ?? null),
    mensajes_iniciados: r2(m?.messaging_started ?? null),
  };
}

/** Hook: vistas de 3 s ÷ impresiones. Hold: ThruPlay ÷ vistas de 3 s. En %; null en un anuncio sin video. */
export function tasasDeVideo(m: MetricasDelDia | null): { hook_rate: number | null; hold_rate: number | null } {
  if (!m || !(m.video_play || m.video_3s_views)) return { hook_rate: null, hold_rate: null };
  return {
    hook_rate: r2(entre((m.video_3s_views ?? 0) * 100, m.impressions)),
    hold_rate: r2(m.video_thruplay === null ? null : entre(m.video_thruplay * 100, m.video_3s_views)),
  };
}

/** Valor de las compras del píxel ÷ gasto, los dos en la moneda de la cuenta. */
export const roasPixel = (m: MetricasDelDia | null): number | null => r2(m ? entre(m.purchase_value, m.spend) : null);

export interface Cuadre {
  horas: number;
  diario: number;
  dif_pct: number | null;
}

/** El gasto por hora contra el del día, para dejar registrada la diferencia. */
export function cuadrar(horas: ReadonlyArray<{ date: string; spend: number }>, dias: ReadonlyArray<{ date: string; spend: number }>): Record<string, Cuadre> {
  const suma = (filas: ReadonlyArray<{ date: string; spend: number }>, fecha: string) => filas.filter((f) => f.date === fecha).reduce((n, f) => n + f.spend, 0);
  const fechas = Array.from(new Set([...horas, ...dias].map((f) => f.date))).sort();
  return Object.fromEntries(
    fechas.map((fecha) => {
      const h = suma(horas, fecha);
      const d = suma(dias, fecha);
      return [fecha, { horas: r4(h) as number, diario: r4(d) as number, dif_pct: d > 0 ? r2(((h - d) / d) * 100) : h > 0 ? null : 0 }];
    }),
  );
}

/* ------------------------------------------------------------ Estado y zona */

/** La etapa de aprendizaje de un conjunto, como la dice Meta. */
export const ETAPA_APRENDIZAJE: Record<string, string> = {
  LEARNING: "En aprendizaje",
  FAIL: "Aprendizaje limitado",
  SUCCESS: "Aprendizaje terminado",
};

/** De una campaña: aprende si alguno de sus conjuntos activos aprende. null = Meta no lo dijo. */
export function aprendizajeDe(etapas: ReadonlyArray<string | null | undefined>): { en_aprendizaje: boolean | null; aprendizaje_meta: string | null } {
  const conocidas = etapas.filter((e): e is string => Boolean(e));
  const peor = ["LEARNING", "FAIL", "SUCCESS"].find((e) => conocidas.includes(e));
  return peor ? { en_aprendizaje: peor === "LEARNING", aprendizaje_meta: ETAPA_APRENDIZAJE[peor] } : { en_aprendizaje: null, aprendizaje_meta: null };
}

/** El resultado de la revisión de un anuncio. */
export function revisionDe(effectiveStatus: string, motivo: string | null): string | null {
  if (effectiveStatus === "DISAPPROVED" || (motivo && effectiveStatus !== "ACTIVE")) return "rechazado";
  if (["PENDING_REVIEW", "IN_PROCESS"].includes(effectiveStatus)) return "en_revision";
  if (effectiveStatus === "WITH_ISSUES") return "con_problemas";
  return ["ACTIVE", "PAUSED", "ADSET_PAUSED", "CAMPAIGN_PAUSED", "PREAPPROVED"].includes(effectiveStatus) ? "aprobado" : null;
}

const formatos = new Map<string, Intl.DateTimeFormat>();
function formato(zona: string): Intl.DateTimeFormat {
  let f = formatos.get(zona);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: zona, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatos.set(zona, f);
  }
  return f;
}

/** ¿Es una zona horaria que el servidor conoce? */
export function zonaValida(zona: unknown): zona is string {
  if (typeof zona !== "string" || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(zona)) return false;
  try {
    formato(zona);
    return true;
  } catch {
    return false;
  }
}

/** Día y hora de un momento en la zona de la cuenta. */
export function momentoEn(zona: string, cuando: Date | number): { fecha: string; hora: number; minuto: number } {
  const p = Object.fromEntries(formato(zona).formatToParts(cuando).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour), minuto: Number(p.minute) };
}

/** ISO 8601 con la diferencia horaria de la zona: "2027-01-02T10:15:00-06:00". */
export function isoConZona(cuando: string | Date | null | undefined, zona: string): string | null {
  if (!cuando) return null;
  const t = new Date(cuando).getTime();
  if (!Number.isFinite(t)) return null;
  const p = Object.fromEntries(formato(zona).formatToParts(t).map((x) => [x.type, x.value]));
  const local = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
  const minutos = Math.round((local - Math.floor(t / 1000) * 1000) / 60_000);
  const abs = Math.abs(minutos);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${minutos < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** El momento en que empieza un día en una zona. */
export function inicioDelDia(fecha: string, zona: string): Date {
  // Se prueba con UTC y se corrige con la diferencia de la zona ese día.
  const utc = Date.parse(`${fecha}T00:00:00Z`);
  const iso = isoConZona(new Date(utc), zona) as string;
  const local = Date.parse(`${iso.slice(0, 19)}Z`);
  return new Date(utc - (local - utc));
}

/** La fecha `dias` días después (o antes). Solo calendario, sin zona. */
export const sumarDias = (fecha: string, dias: number): string => new Date(Date.parse(`${fecha}T12:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);
