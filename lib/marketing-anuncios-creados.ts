// Anuncios creados por día (11/12/2026).
//
// POR QUE EXISTE: en la Tendencia del CPA se veía el CPA y el gasto por día,
// pero no cuántos anuncios nuevos se lanzaron. Una subida del CPA el día que
// se crean muchos anuncios (aprendizaje) se lee distinto de una sin cambios.
// Meta da la fecha de creación de cada anuncio (`created_time`); aquí se
// cuenta por día de la tienda. Puro: se prueba en
// tests/marketing-anuncios-creados.test.ts. La lectura a Meta está en
// lib/marketing-anuncios-creados-server.ts.

export interface AnuncioCreado {
  id: string;
  name: string;
  accountId: string;
  accountName: string;
  campaign: string;
  /** `effective_status` de Meta (ACTIVE, PAUSED, …). */
  status: string;
  /** Momento de creación en ISO UTC. */
  createdAt: string;
  /** Día de creación en la hora de la tienda (YYYY-MM-DD). */
  date: string;
  /** Gasto del anuncio en el rango pedido, en la moneda de la cuenta; null = sin dato. */
  spend: number | null;
  currency: string;
}

export interface AnunciosCreadosDia {
  date: string;
  total: number;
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
    return { date, total: porCuenta.reduce((sum, c) => sum + c.count, 0), porCuenta };
  });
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
