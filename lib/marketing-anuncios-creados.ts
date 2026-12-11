// Anuncios creados por día (11/12/2026).
//
// POR QUE EXISTE: en la Tendencia del CPA se veía el CPA y el gasto por día,
// pero no cuántos anuncios nuevos se lanzaron. Una subida del CPA el día que
// se crean muchos anuncios (aprendizaje) se lee distinto de una sin cambios.
//
// De dónde sale cada número:
// - Meta: la lista de anuncios de la cuenta (`created_time`) MÁS el historial
//   de cambios ("anuncio creado"). La lista sola no alcanza: Meta no devuelve
//   los anuncios eliminados y el equipo borra lotes enteros, así que esos días
//   salían en cero (lib/marketing-pauta.ts).
// - TikTok: llega por Make sin fecha de creación; "nuevo" es el primer día en
//   que el anuncio aparece con entrega (lib/tiktok-anuncios-nuevos.ts).
//
// Puro: se prueba en tests/marketing-anuncios-creados.test.ts. La lectura está
// en lib/marketing-anuncios-creados-server.ts.

export interface AnuncioCreado {
  platform: "meta" | "tiktok";
  id: string;
  name: string;
  accountId: string;
  accountName: string;
  campaign: string;
  /** `effective_status` de Meta (ACTIVE, PAUSED, …); DELETED si solo quedó en el historial; "" en TikTok. */
  status: string;
  /** Quién lo creó, según el historial de Meta (si se sabe). */
  creadoPor?: string;
  /** Momento de creación en ISO UTC. */
  createdAt: string;
  /** Día de creación en la hora de la tienda (YYYY-MM-DD); en TikTok, primer día con entrega. */
  date: string;
  /** Gasto del anuncio en el rango pedido, en la moneda de la cuenta; null = sin dato. */
  spend: number | null;
  currency: string;
}

export interface AnunciosCreadosDia {
  date: string;
  total: number;
  meta: number;
  tiktok: number;
  porCuenta: Array<{ accountId: string; name: string; count: number }>;
}

/** Respuesta de /api/marketing/anuncios-creados. */
export interface AnunciosCreadosResultado {
  configured: boolean;
  /** Si Meta no está configurado: qué falta (solo nombres de variables). */
  mensaje?: string;
  dias: AnunciosCreadosDia[];
  anuncios: AnuncioCreado[];
  noLeidas: Array<{ accountId: string; motivo: string }>;
  /**
   * "ok": Meta se contó con su historial (incluye eliminados).
   * "sin_historial": el historial no se pudo leer; solo se cuentan los anuncios que siguen existiendo.
   */
  historial: "ok" | "sin_historial";
  tiktok: {
    estado: "ok" | "sin_datos" | "pendiente" | "error";
    /** Último día con datos de TikTok. */
    hasta: string | null;
  };
}

/** Día (YYYY-MM-DD) de un instante en la zona horaria dada. */
export function diaEnZona(iso: string, timeZone: string): string | null {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(time));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Cuenta los anuncios creados en cada uno de los días pedidos (en orden), por cuenta. */
export function contarPorDia(ads: AnuncioCreado[], dates: string[]): AnunciosCreadosDia[] {
  const porDia = new Map<string, Map<string, { accountId: string; name: string; count: number }>>();
  for (const ad of ads) {
    const cuentas = porDia.get(ad.date) ?? new Map();
    const actual = cuentas.get(ad.accountId) ?? { accountId: ad.accountId, name: ad.accountName, count: 0 };
    actual.count += 1;
    cuentas.set(ad.accountId, actual);
    porDia.set(ad.date, cuentas);
  }
  return dates.map((date) => {
    const porCuenta = Array.from(porDia.get(date)?.values() ?? []).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
    const delDia = ads.filter((a) => a.date === date);
    const tiktok = delDia.filter((a) => a.platform === "tiktok").length;
    return { date, total: delDia.length, meta: delDia.length - tiktok, tiktok, porCuenta };
  });
}

/**
 * Une los anuncios que Meta todavía lista con los "anuncio creado" de su
 * historial. El de la lista manda (trae estado y campaña); el que solo está en
 * el historial ya no existe: queda como eliminado.
 */
export function unirConHistorial(
  listados: AnuncioCreado[],
  delHistorial: Array<Pick<AnuncioCreado, "id" | "name" | "accountId" | "accountName" | "campaign" | "createdAt" | "date" | "currency" | "creadoPor">>,
): AnuncioCreado[] {
  const porId = new Map(listados.map((a) => [a.id, a]));
  for (const h of delHistorial) {
    const listado = porId.get(h.id);
    if (listado) {
      if (h.creadoPor && !listado.creadoPor) listado.creadoPor = h.creadoPor;
      continue;
    }
    porId.set(h.id, { ...h, platform: "meta", status: "DELETED", spend: null });
  }
  return Array.from(porId.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Anuncios de un día, los más recientes primero. */
export function anunciosDelDia(ads: AnuncioCreado[], date: string): AnuncioCreado[] {
  return ads.filter((a) => a.date === date).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const ESTADO: Record<string, string> = {
  ACTIVE: "Activo",
  PAUSED: "Pausado",
  ADSET_PAUSED: "Conjunto pausado",
  CAMPAIGN_PAUSED: "Campaña pausada",
  PENDING_REVIEW: "En revisión",
  IN_PROCESS: "En proceso",
  DISAPPROVED: "Rechazado",
  WITH_ISSUES: "Con problemas",
  ARCHIVED: "Archivado",
  DELETED: "Eliminado",
  PENDING_BILLING_INFO: "Falta pago",
  PREAPPROVED: "Preaprobado",
};

export function estadoAnuncio(status: string): string {
  return ESTADO[status] ?? (status ? status.toLowerCase() : "—");
}

export const PLATAFORMA_LABEL: Record<AnuncioCreado["platform"], string> = { meta: "Meta", tiktok: "TikTok" };

/** Estado para la lista: en TikTok no hay estado, solo se sabe que empezó a entregar. */
export function estadoParaLista(ad: Pick<AnuncioCreado, "platform" | "status">): string {
  return ad.platform === "tiktok" ? "Primera entrega" : estadoAnuncio(ad.status);
}
