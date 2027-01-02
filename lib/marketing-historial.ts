// El historial de cambios de presupuesto y de estado (02/01/2027): junta lo que
// una clave del conector hizo en vivo (kairo_mcp_audit_log, con su motivo), lo que
// alguien cambió desde la pantalla de Kairo (marketing_campaign_changes) y lo que
// registra Meta (meta_cambios). Puro: tests/marketing-surf.test.ts.
//
// Un mismo cambio aparece en Kairo y en Meta: se queda el de Kairo, que sabe quién
// y por qué. Meta además pasa por «Pending Process» en cada edición: se une.
import type { CambioClave, CambioMeta } from "./marketing-surf-db";
import type { NivelMeta } from "./marketing-meta-metricas";

export interface CambioHistorial {
  cambiado_en: string;
  tipo: "presupuesto" | "estado" | "copia" | "presupuesto_base";
  nivel: NivelMeta;
  objeto_id: string;
  nombre: string | null;
  ad_account_id: string;
  antes: string | number | null;
  despues: string | number | null;
  moneda: string | null;
  quien: string;
  desde: "conector" | "kairo" | "meta";
  motivo: string | null;
  /** true = Meta lo aceptó. false = lo rechazó: no cambió. null = no se supo. */
  resultado: boolean | null;
  herramienta: string | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : null);
const txt = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** "mcp-3:Grok Honduras" o "7:Ana" → el nombre. El id interno no sale. */
export const nombreDeAutor = (autor: string): string => {
  const i = autor.indexOf(":");
  const nombre = i > 0 && /^(mcp-)?-?\d+$/.test(autor.slice(0, i)) ? autor.slice(i + 1) : autor;
  return autor.startsWith("mcp-") ? `Clave «${nombre}»` : nombre;
};

const centavos = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n) / 100;
};

export function deClave(c: CambioClave): CambioHistorial[] {
  const antes = c.before_json ?? {};
  const despues = c.after_json ?? {};
  const comun = {
    cambiado_en: new Date(c.created_at).toISOString(),
    nivel: c.resource_type,
    objeto_id: String(c.resource_id),
    nombre: txt(antes.nombre) ?? txt(despues.nombre),
    ad_account_id: c.meta_account_id,
    quien: nombreDeAutor(c.autor),
    desde: "conector" as const,
    motivo: c.motivo,
    resultado: c.ok,
    herramienta: c.tool_name,
  };
  // La copia ya sale en su propio renglón; este solo le puso el presupuesto al nacer.
  if (antes.copiada_de !== undefined) return [];
  if (/duplicar/.test(c.tool_name)) return [{ ...comun, tipo: "copia", antes: txt(antes.campaign_base_id), despues: txt(despues.nombre), moneda: null }];
  const salida: CambioHistorial[] = [];
  if (despues.daily_budget !== undefined) salida.push({ ...comun, tipo: "presupuesto", antes: centavos(antes.daily_budget), despues: centavos(despues.daily_budget), moneda: txt(antes.moneda) ?? txt(despues.moneda) });
  if (despues.presupuesto_base !== undefined) salida.push({ ...comun, tipo: "presupuesto_base", antes: centavos(antes.presupuesto_base), despues: centavos(despues.presupuesto_base), moneda: txt(antes.moneda) ?? txt(despues.moneda) });
  if (despues.estado !== undefined) salida.push({ ...comun, tipo: "estado", antes: txt(antes.estado), despues: txt(despues.estado), moneda: null });
  return salida;
}

/** Cuántas veces una clave subió cada objeto. Lo que Meta rechazó no cuenta; lo que no se supo, sí. */
export function subidasPorObjeto(cambios: readonly CambioClave[]): Record<string, number> {
  const n: Record<string, number> = {};
  for (const c of cambios) {
    // Ponerle el presupuesto a una copia recién nacida no es subirlo.
    if (c.ok === false || c.before_json?.copiada_de !== undefined) continue;
    const antes = num(c.before_json?.daily_budget);
    const despues = num(c.after_json?.daily_budget);
    if (antes !== null && despues !== null && despues > antes) n[String(c.resource_id)] = (n[String(c.resource_id)] ?? 0) + 1;
  }
  return n;
}

const DE_PASO = "pending process";
const ESTADO: Record<string, string> = { active: "ACTIVE", inactive: "PAUSED", paused: "PAUSED", archived: "ARCHIVED", deleted: "DELETED" };
/** El texto de Meta, con el nombre del estado cuando se conoce. */
const estadoDe = (v: string): string | null => (v ? (ESTADO[v.toLowerCase()] ?? v) : null);

/** Los cambios de Meta, sin el paso por «Pending Process» que hace en cada edición. */
export function deMeta(cambios: readonly CambioMeta[]): CambioHistorial[] {
  const salida: CambioHistorial[] = [];
  const abiertos = new Map<string, { antes: string; t: number }>();
  for (const c of [...cambios].sort((a, b) => a.cambiado_en.localeCompare(b.cambiado_en))) {
    const t = Date.parse(c.cambiado_en);
    let antes = c.antes;
    if (c.tipo === "estado") {
      if (c.despues.toLowerCase() === DE_PASO) {
        if (!abiertos.has(c.object_id)) abiertos.set(c.object_id, { antes: c.antes, t });
        continue;
      }
      const paso = abiertos.get(c.object_id);
      abiertos.delete(c.object_id);
      if (c.antes.toLowerCase() === DE_PASO) antes = paso && t - paso.t < 3_600_000 ? paso.antes : "";
      if (antes && antes === c.despues) continue;
    }
    salida.push({
      cambiado_en: new Date(t).toISOString(),
      tipo: c.tipo,
      nivel: c.level,
      objeto_id: c.object_id,
      nombre: c.nombre || null,
      ad_account_id: c.account_id,
      antes: c.tipo === "presupuesto" ? centavos(antes) : estadoDe(antes),
      despues: c.tipo === "presupuesto" ? centavos(c.despues) : estadoDe(c.despues),
      moneda: c.moneda,
      quien: c.actor_nombre || (c.actor_id === "0" ? "Meta" : "Sin nombre"),
      desde: "meta",
      motivo: null,
      resultado: true,
      herramienta: null,
    });
  }
  return salida;
}

export interface CambioPantalla {
  account_id: string;
  campaign_id: string;
  campaign_name: string | null;
  kind: string;
  detail: string;
  changed_at: string;
  created_by: string;
}
const MONTO = /([A-Z]{3})\s([\d.,]+)\s→\s[A-Z]{3}\s([\d.,]+)/;
const aNumero = (s: string): number | null => {
  // "1.234,50" o "12.00": el último separador con 2 cifras detrás es el decimal.
  const m = /^(.*?)(?:[.,](\d{2}))?$/.exec(s);
  const n = Number(`${(m?.[1] ?? "").replace(/[.,]/g, "")}.${m?.[2] ?? "0"}`);
  return Number.isFinite(n) ? n : null;
};
/** Los presupuestos cambiados con el botón de Kairo. Los del conector ya vienen de la auditoría. */
export function dePantalla(c: CambioPantalla): CambioHistorial | null {
  if (c.kind !== "presupuesto" || c.created_by.endsWith(" (asistente)")) return null;
  const marca = /presupuesto (camp|conj) (\d{1,40})/.exec(c.detail);
  const monto = MONTO.exec(c.detail);
  if (!marca || !monto) return null;
  const intento = c.detail.startsWith("Intento de cambio");
  return {
    cambiado_en: new Date(c.changed_at).toISOString(),
    tipo: "presupuesto",
    nivel: marca[1] === "camp" ? "campaign" : "adset",
    objeto_id: marca[2],
    nombre: c.campaign_name,
    ad_account_id: c.account_id,
    antes: aNumero(monto[2]),
    despues: aNumero(monto[3]),
    moneda: monto[1],
    quien: nombreDeAutor(c.created_by),
    desde: "kairo",
    motivo: / · Nota: (.+)$/.exec(c.detail)?.[1] ?? null,
    resultado: intento ? null : true,
    herramienta: null,
  };
}

const CERCA_MS = 5 * 60_000;
const igual = (a: CambioHistorial, b: CambioHistorial) =>
  a.objeto_id === b.objeto_id &&
  a.tipo === b.tipo &&
  Math.abs(Date.parse(a.cambiado_en) - Date.parse(b.cambiado_en)) <= CERCA_MS &&
  (a.tipo === "presupuesto" ? a.despues !== null && Math.abs(Number(a.despues) - Number(b.despues)) < 0.011 : a.despues === b.despues);

/** Todo junto, lo más nuevo primero. Lo que Meta repite de Kairo sale una vez. */
export function unirHistorial(kairo: readonly CambioHistorial[], meta: readonly CambioHistorial[]): CambioHistorial[] {
  const usados = new Set<CambioHistorial>();
  const deKairo = kairo.map((k) => {
    if (k.resultado === false) return k;
    const par = meta.find((m) => !usados.has(m) && igual(k, m));
    if (!par) return k;
    usados.add(par);
    // Meta lo registró: entonces sí cambió, aunque Kairo no hubiera sabido el final.
    return { ...k, resultado: true, nombre: k.nombre ?? par.nombre };
  });
  return [...deKairo, ...meta.filter((m) => !usados.has(m))].sort((a, b) => b.cambiado_en.localeCompare(a.cambiado_en));
}
