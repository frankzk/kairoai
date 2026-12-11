// Acciones del equipo de pauta en Meta (11/12/2026).
//
// POR QUE EXISTE:
// 1. La gráfica "Anuncios creados por día" contaba los anuncios que Meta
//    todavía lista, y Meta no devuelve los ELIMINADOS: el equipo sube lotes y
//    días después los borra, así que esos días salían en cero. El historial de
//    cambios de la cuenta (GET /act_X/activities) sí guarda cada "anuncio
//    creado", aunque después se haya borrado.
// 2. El mismo historial dice QUIÉN hizo cada cosa y a qué hora: con eso se
//    arma la productividad diaria de cada persona (Detalle › Equipo de pauta).
//
// Aquí se decide qué evento de Meta es una acción de una persona y de qué
// tipo. Lo que hace Meta solo (revisión de anuncios, entrega, cobros) y los
// pasos automáticos de un anuncio recién creado ("en proceso → en revisión")
// NO cuentan: inflarían a quien más anuncios sube. Puro: se prueba en
// tests/marketing-pauta.test.ts. La lectura está en
// lib/marketing-pauta-server.ts.

export type TipoAccion =
  | "anuncio_creado"
  | "conjunto_creado"
  | "campana_creada"
  | "presupuesto"
  | "puja"
  | "activado"
  | "pausado"
  | "eliminado"
  | "edicion";

export const TIPOS_ACCION: readonly TipoAccion[] = [
  "anuncio_creado",
  "conjunto_creado",
  "campana_creada",
  "presupuesto",
  "puja",
  "activado",
  "pausado",
  "eliminado",
  "edicion",
];

export const TIPO_LABEL: Record<TipoAccion, string> = {
  anuncio_creado: "Anuncios creados",
  conjunto_creado: "Conjuntos creados",
  campana_creada: "Campañas creadas",
  presupuesto: "Cambios de presupuesto",
  puja: "Cambios de puja",
  activado: "Activaciones",
  pausado: "Pausas",
  eliminado: "Eliminaciones",
  edicion: "Otras ediciones",
};

/** Texto de UNA acción, para el detalle ("Creó el anuncio …"). */
export const TIPO_VERBO: Record<TipoAccion, string> = {
  anuncio_creado: "Creó el anuncio",
  conjunto_creado: "Creó el conjunto",
  campana_creada: "Creó la campaña",
  presupuesto: "Cambió el presupuesto de",
  puja: "Cambió la puja de",
  activado: "Activó",
  pausado: "Pausó",
  eliminado: "Eliminó",
  edicion: "Editó",
};

export interface AccionPauta {
  /** Momento en ISO UTC. */
  at: string;
  /** Día en la hora de la tienda (YYYY-MM-DD). */
  date: string;
  accountId: string;
  accountName: string;
  actorId: string;
  actorName: string;
  tipo: TipoAccion;
  objectId: string;
  objectName: string;
  /** "anuncio" | "conjunto" | "campaña" | "" */
  objeto: string;
  /** Campaña o conjunto padre que Meta anota en el evento, si viene. */
  padreId: string | null;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const texto = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

/** `extra_data` llega como texto JSON o como objeto. */
export function extraDeEvento(value: unknown): Json {
  if (typeof value === "string") {
    try {
      return obj(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return obj(value);
}

type Estado = "activo" | "pausado" | "eliminado" | "revision" | "";

/** Estado de entrega a partir del texto o el código que manda Meta. */
function estadoDe(valor: unknown, codigo: unknown): Estado {
  const t = texto(valor).toLowerCase();
  if (t) {
    if (/inactiv|paus/.test(t)) return "pausado";
    if (/delet|elimin|archiv/.test(t)) return "eliminado";
    if (/^activ/.test(t)) return "activo";
    return "revision";
  }
  const n = Number(texto(codigo));
  if (n === 1) return "activo";
  if (n === 2 || n === 15) return "pausado";
  if (n === 3 || n === 5) return "eliminado";
  return Number.isFinite(n) && n > 0 ? "revision" : "";
}

/**
 * Tipo de acción de un evento del historial de Meta, o null si no es algo que
 * una persona decidió (revisión, entrega, cobros, pasos automáticos).
 */
export function clasificarEvento(eventType: string, extra: Json = {}): TipoAccion | null {
  const type = eventType.toLowerCase();
  if (type === "create_ad") return "anuncio_creado";
  if (type === "create_campaign_group") return "campana_creada";
  if (type === "create_ad_set" || type === "create_campaign_legacy" || type === "create_campaign") return "conjunto_creado";
  // El estado que el anuncio tomará al salir de revisión lo fija Meta al crear o editar.
  if (/run_status_to_be_set_after_review/.test(type)) return null;
  if (/run_status/.test(type)) {
    const codigos = obj(extra.run_status);
    const antes = estadoDe(extra.old_value, codigos.old_value);
    const despues = estadoDe(extra.new_value, codigos.new_value);
    if (despues === "eliminado") return "eliminado";
    if (despues === "pausado") return "pausado";
    // Encender algo pausado: queda activo o entra a revisión.
    if (antes === "pausado" && (despues === "activo" || despues === "revision")) return "activado";
    return null;
  }
  if (/budget|spend_cap/.test(type)) return "presupuesto";
  if (/bid/.test(type)) return "puja";
  if (/^delete_(ad|ad_set|campaign)/.test(type)) return "eliminado";
  if (/^update_(ad|ad_set|campaign)/.test(type)) return "edicion";
  return null;
}

/** "anuncio" | "conjunto" | "campaña" según el objeto del evento. */
export function objetoDeEvento(objectType: string, eventType: string): string {
  // Nombres viejos de Graph: CAMPAIGN_GROUP es la campaña, CAMPAIGN el conjunto y ADGROUP el anuncio.
  const o = objectType.toUpperCase();
  if (o === "CAMPAIGN_GROUP") return "campaña";
  if (o === "CAMPAIGN" || o === "AD_SET" || o === "ADSET") return "conjunto";
  if (o === "ADGROUP" || o === "AD") return "anuncio";
  const e = eventType.toLowerCase();
  if (/ad_set/.test(e)) return "conjunto";
  if (/campaign/.test(e)) return "campaña";
  if (/(^|_)ad(_|$)/.test(e)) return "anuncio";
  return "";
}

/** Id del padre (campaña o conjunto) que Meta anota en `extra_data`. */
export function padreDeEvento(extra: Json): string | null {
  for (const clave of ["campaign_id", "campaign_group_id", "adset_id"]) {
    const v = extra[clave];
    const id = texto(typeof v === "object" && v ? (obj(v).new ?? obj(v).mutation_input ?? obj(v).new_value) : v);
    if (/^\d{5,40}$/.test(id)) return id;
  }
  return null;
}

export interface ResumenDia {
  date: string;
  total: number;
  porTipo: Partial<Record<TipoAccion, number>>;
  /** Primera y última acción del día, en ISO UTC. */
  primera: string | null;
  ultima: string | null;
}

export interface ResumenPersona {
  actorId: string;
  nombre: string;
  total: number;
  porTipo: Record<TipoAccion, number>;
  diasActivos: number;
  cuentas: string[];
  dias: ResumenDia[];
}

const ceros = (): Record<TipoAccion, number> =>
  Object.fromEntries(TIPOS_ACCION.map((t) => [t, 0])) as Record<TipoAccion, number>;

/**
 * Productividad por persona: totales por tipo, días con actividad y el detalle
 * de cada día pedido (los días sin acciones quedan en cero). Ordena por quien
 * más hizo.
 */
export function resumirPorPersona(acciones: AccionPauta[], dates: string[]): ResumenPersona[] {
  const personas = new Map<string, { nombre: string; acciones: AccionPauta[] }>();
  for (const a of acciones) {
    const p = personas.get(a.actorId) ?? { nombre: a.actorName, acciones: [] };
    if (!p.nombre && a.actorName) p.nombre = a.actorName;
    p.acciones.push(a);
    personas.set(a.actorId, p);
  }
  const enRango = new Set(dates);
  return Array.from(personas.entries())
    .map(([actorId, p]) => {
      const porTipo = ceros();
      const porDia = new Map<string, AccionPauta[]>();
      const cuentas = new Set<string>();
      for (const a of p.acciones) {
        if (!enRango.has(a.date)) continue;
        porTipo[a.tipo] += 1;
        cuentas.add(a.accountName);
        porDia.set(a.date, [...(porDia.get(a.date) ?? []), a]);
      }
      const dias: ResumenDia[] = dates.map((date) => {
        const del = porDia.get(date) ?? [];
        const tipos: Partial<Record<TipoAccion, number>> = {};
        for (const a of del) tipos[a.tipo] = (tipos[a.tipo] ?? 0) + 1;
        const horas = del.map((a) => a.at).sort();
        return { date, total: del.length, porTipo: tipos, primera: horas[0] ?? null, ultima: horas.at(-1) ?? null };
      });
      const total = dias.reduce((s, d) => s + d.total, 0);
      return {
        actorId,
        nombre: p.nombre || `Usuario ${actorId}`,
        total,
        porTipo,
        diasActivos: dias.filter((d) => d.total > 0).length,
        cuentas: Array.from(cuentas).sort(),
        dias,
      };
    })
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre));
}

/** Acciones de una persona en un día, las más recientes primero. */
export function accionesDe(acciones: AccionPauta[], actorId: string, date: string): AccionPauta[] {
  return acciones.filter((a) => a.actorId === actorId && a.date === date).sort((a, b) => b.at.localeCompare(a.at));
}

/** Días (YYYY-MM-DD) entre dos fechas, ambas incluidas (hasta 93). */
export function diasEntre(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end && out.length < 93; t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** El historial se pide como mucho de 31 días: más es lento y Meta lo recorta. */
export const MAX_DIAS_HISTORIAL = 31;

/** Recorta el rango a los últimos 31 días. */
export function rangoDeHistorial(from: string, to: string): { from: string; to: string; recortado: boolean } {
  const fin = Date.parse(`${to}T00:00:00Z`);
  const dias = Math.round((fin - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  if (!Number.isFinite(dias) || dias <= MAX_DIAS_HISTORIAL) return { from, to, recortado: false };
  return { from: new Date(fin - (MAX_DIAS_HISTORIAL - 1) * 86_400_000).toISOString().slice(0, 10), to, recortado: true };
}

/** Respuesta de /api/marketing/pauta-equipo. */
export interface PautaEquipoResultado {
  configured: boolean;
  mensaje?: string;
  from: string;
  to: string;
  /** El período pedido era más largo y se recortó a los últimos 31 días. */
  recortado: boolean;
  dias: string[];
  personas: ResumenPersona[];
  /** Cuentas de Meta leídas. */
  cuentas: number;
  noLeidas: Array<{ accountId: string; motivo: string }>;
}

/** Respuesta de /api/marketing/pauta-equipo?actor=…&dia=… (detalle de una persona en un día). */
export interface PautaDetalleResultado {
  actorId: string;
  date: string;
  acciones: AccionPauta[];
}
