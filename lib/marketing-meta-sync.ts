// La lectura de Meta del surf scaling (02/01/2027): métricas por hora y por día
// de campañas, conjuntos y anuncios, su estado, y el historial de cambios. La
// llama el cron /api/cron/marketing-meta cada 15 minutos. SOLO LEE de Meta; lo
// que escribe va a las tablas de Kairo.
//
// Cada corrida: las horas y el día de hoy, y el estado. Una vez por hora, además:
// los 3 días anteriores (Meta corrige), las ventanas de 3, 7 y 30 días (el
// alcance no se suma), la foto del estado, los cambios y el cierre del día.
//
// Una cuenta que falla no detiene a las demás: su error queda en
// meta_sync_cuentas, sin el texto del proveedor ni el token.
import { MARKETING_STORE_CODES, marketingStoreInfo } from "./marketing-stores";
import { metaAuthHeaders, metaConfigFor, metaTokenGroups, metaVersionValid } from "./marketing-meta-config";
import { metaTime } from "./marketing-meta-budgets";
import {
  CAMPOS_DEL_DIA,
  CAMPOS_POR_HORA,
  cuadrar,
  inicioDelDia,
  metricasDeFila,
  metricasDelDia,
  momentoEn,
  NIVELES_META,
  revisionDe,
  sumarDias,
  zonaValida,
  type NivelMeta,
} from "./marketing-meta-metricas";
import { ATTRIBUTION_WINDOWS, hourOfBreakdown } from "./marketing-sources";
import { extraDeEvento, objetoDeEvento } from "./marketing-pauta";
import { motivoDeRechazo } from "./marketing-publicador";
import {
  archivarAusentes,
  guardar,
  guardarBases,
  guardarCuenta,
  leerBases,
  leerCambiosClave,
  leerCuentas,
  leerObjetos,
  SurfSinTabla,
  type BaseMeta,
  type CambioMeta,
  type CuentaSync,
  type ObjetoMeta,
} from "./marketing-surf-db";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const txt = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const idDe = (v: unknown): string | null => (/^\d{1,40}$/.test(txt(v)) ? txt(v) : null);
const entero = (v: unknown): number | null => {
  const t = txt(v);
  return /^\d{1,15}$/.test(t) ? Number(t) : null;
};

const LECTURA_MS = 45_000;
const PAGINAS_MAX = 80;
/** Con este uso del cupo de Meta (%) no se hacen las lecturas de una vez por hora. */
const USO_AHORRAR = 75;
/** Con este, se para la cuenta hasta la próxima corrida. */
const USO_PARAR = 95;
/** Días que se vuelven a leer cada hora, además de hoy. La primera vez, 7: los pide la curva de gasto. */
export const DIAS_ATRAS = 3;
export const DIAS_PRIMERA_VEZ = 7;
const CUENTAS_A_LA_VEZ = 3;

export interface SyncDeps {
  env?: Record<string, string | undefined>;
  fetcher?: typeof fetch;
  now?: () => number;
  /** Cuándo dejar de empezar lecturas nuevas. */
  limite?: number;
  log?: (texto: string) => void;
}

/** Una falla que se puede mostrar: nunca lleva el mensaje del proveedor. */
class LecturaMeta extends Error {
  constructor(
    texto: string,
    readonly codigo: number | null = null,
  ) {
    super(texto);
  }
}

/** El % de cupo usado según las cabeceras de Meta. */
export function usoDeCabeceras(h: { get(nombre: string): string | null }): number {
  const json = (nombre: string): Json => {
    try {
      return obj(JSON.parse(h.get(nombre) ?? ""));
    } catch {
      return {};
    }
  };
  const numeros: number[] = [];
  const insights = json("x-fb-ads-insights-throttle");
  numeros.push(Number(insights.app_id_util_pct), Number(insights.acc_id_util_pct));
  for (const filas of Object.values(json("x-business-use-case-usage")))
    for (const fila of arr(filas).map(obj)) numeros.push(Number(fila.call_count), Number(fila.total_cputime), Number(fila.total_time));
  return Math.max(0, ...numeros.filter((n) => Number.isFinite(n)));
}

class Lector {
  uso = 0;
  constructor(
    private readonly base: string,
    private readonly headers: Record<string, string>,
    private readonly fetcher: typeof fetch,
    private readonly now: () => number,
    private readonly limite: number,
  ) {}

  sinTiempo = () => this.now() >= this.limite;

  private async pedir(url: URL): Promise<Json> {
    if (this.uso >= USO_PARAR) throw new LecturaMeta("Meta está al límite de lecturas: sigue en la próxima corrida.");
    if (this.sinTiempo()) throw new LecturaMeta("Se acabó el tiempo de la corrida: sigue en la próxima.");
    let r: Response;
    try {
      r = await this.fetcher(url, { headers: this.headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(LECTURA_MS) });
    } catch {
      throw new LecturaMeta("Meta no respondió a tiempo.");
    }
    this.uso = Math.max(this.uso, usoDeCabeceras(r.headers));
    const cuerpo = obj(await r.json().catch(() => null));
    if (!r.ok || cuerpo.error) {
      const codigo = Number(obj(cuerpo.error).code);
      throw new LecturaMeta(`Meta respondió con un error (HTTP ${r.status}${Number.isFinite(codigo) ? `, código ${codigo}` : ""}).`, Number.isFinite(codigo) ? codigo : null);
    }
    return cuerpo;
  }

  async uno(ruta: string, params: Record<string, string>): Promise<Json> {
    const url = new URL(`${this.base}/${ruta}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return this.pedir(url);
  }

  /** Todas las páginas. Arma cada URL con el cursor: nunca sigue la que manda el proveedor (lleva el token). */
  async todas(ruta: string, params: Record<string, string>, limite = 500): Promise<Json[]> {
    const filas: Json[] = [];
    let after = "";
    for (let p = 0; p < PAGINAS_MAX; p++) {
      let cuerpo: Json;
      try {
        cuerpo = await this.uno(ruta, { ...params, limit: String(limite), ...(after ? { after } : {}) });
      } catch (error) {
        // Códigos 1 y 2: la respuesta era muy grande o tardó. Se pide de a poco, una vez.
        if (p === 0 && limite > 100 && error instanceof LecturaMeta && (error.codigo === 1 || error.codigo === 2)) return this.todas(ruta, params, 100);
        throw error;
      }
      if (!Array.isArray(cuerpo.data)) throw new LecturaMeta("Meta respondió algo inesperado.");
      filas.push(...cuerpo.data.map(obj));
      const paging = obj(cuerpo.paging);
      const sigue = txt(obj(paging.cursors).after);
      if (!paging.next || !sigue || sigue === after) return filas;
      after = sigue;
    }
    throw new LecturaMeta("La cuenta tiene demasiados datos para una sola lectura.");
  }
}

/* ------------------------------------------------------------- De Meta a filas */

const ID_NIVEL: Record<NivelMeta, string> = { campaign: "campaign_id", adset: "adset_id", ad: "ad_id" };
const IDS_NIVEL: Record<NivelMeta, string[]> = { campaign: ["campaign_id"], adset: ["campaign_id", "adset_id"], ad: ["campaign_id", "adset_id", "ad_id"] };

interface Quien {
  store_id: number;
  account_id: string;
}
/** Filas de /insights → filas de la base. `dias` > 1 = una ventana entera. */
export function filasDeInsights(filas: readonly Json[], q: Quien & { nivel: NivelMeta; porHora: boolean; dias?: number; synced_at: string }): Json[] {
  const salida = new Map<string, Json>();
  for (const f of filas) {
    const object_id = idDe(f[ID_NIVEL[q.nivel]]);
    const campaign_id = idDe(f.campaign_id);
    const date = txt(q.dias && q.dias > 1 ? f.date_stop : f.date_start);
    if (!object_id || !campaign_id || !/^20\d{2}-\d{2}-\d{2}$/.test(date)) throw new LecturaMeta("Meta devolvió una métrica sin su campaña o sin su fecha.");
    const hour = q.porHora ? hourOfBreakdown(f.hourly_stats_aggregated_by_advertiser_time_zone) : null;
    if (q.porHora && hour === null) throw new LecturaMeta("Meta devolvió una métrica sin su hora.");
    const clave = `${object_id}|${date}|${hour ?? ""}`;
    if (salida.has(clave)) throw new LecturaMeta("Meta devolvió dos veces la misma métrica.");
    salida.set(clave, {
      store_id: q.store_id,
      account_id: q.account_id,
      level: q.nivel,
      object_id,
      campaign_id,
      adset_id: q.nivel === "campaign" ? null : idDe(f.adset_id),
      date,
      ...(q.porHora ? { hour, ...metricasDeFila(f) } : { dias: q.dias ?? 1, ...metricasDelDia(f) }),
      synced_at: q.synced_at,
    });
  }
  return Array.from(salida.values());
}

function valorDelCambio(v: unknown, clave: string): { valor: string; moneda: string | null } {
  if (v && typeof v === "object") {
    const o = obj(v);
    return { valor: txt(o[clave] ?? o.value), moneda: txt(o.currency) || null };
  }
  return { valor: txt(v), moneda: null };
}
const NIVEL_DE: Record<string, NivelMeta> = { campaña: "campaign", conjunto: "adset", anuncio: "ad" };

/** Los eventos de presupuesto y de estado del registro de actividad. Los demás no interesan aquí. */
export function cambiosDeActividad(eventos: readonly unknown[], q: Quien): CambioMeta[] {
  const vistos = new Map<string, CambioMeta>();
  for (const crudo of eventos) {
    const e = obj(crudo);
    const evento = txt(e.event_type).slice(0, 120);
    const tipo = /budget/i.test(evento) && !/spend_cap|schedul/i.test(evento) ? "presupuesto" : /run_status/i.test(evento) ? "estado" : null;
    const level = NIVEL_DE[objetoDeEvento(txt(e.object_type), evento)];
    const object_id = idDe(e.object_id);
    const cambiado_en = metaTime(e.event_time);
    if (!tipo || !level || !object_id || !cambiado_en) continue;
    const extra = extraDeEvento(e.extra_data);
    const antes = valorDelCambio(extra.old_value, "old_value");
    const despues = valorDelCambio(extra.new_value, "new_value");
    const fila: CambioMeta = {
      ...q,
      level,
      object_id,
      nombre: txt(e.object_name).slice(0, 400),
      tipo,
      antes: antes.valor.slice(0, 120),
      despues: despues.valor.slice(0, 120),
      moneda: tipo === "presupuesto" ? (despues.moneda ?? antes.moneda ?? (txt(extra.currency) || null)) : null,
      cambiado_en,
      actor_id: txt(e.actor_id).slice(0, 60),
      actor_nombre: txt(e.actor_name).slice(0, 120),
      evento,
    };
    vistos.set([object_id, cambiado_en, evento, fila.antes, fila.despues].join("|"), fila);
  }
  return Array.from(vistos.values());
}

/* -------------------------------------------------------- Una cuenta completa */

interface CuentaDe extends Quien {
  token: string;
  version: string;
}
export interface ResultadoCuenta {
  cuenta: string;
  tienda: number;
  completa: boolean;
  horas: number;
  error?: string;
}

const EN_MARCHA = ["ACTIVE", "PENDING_REVIEW", "IN_PROCESS", "DISAPPROVED", "WITH_ISSUES", "PREAPPROVED"];

async function leerEstado(l: Lector, q: Quien, todosLosAnuncios: boolean, ahora: string): Promise<ObjetoMeta[]> {
  const comun = (f: Json) => ({
    store_id: q.store_id,
    account_id: q.account_id,
    nombre: txt(f.name).slice(0, 400),
    configured_status: txt(f.configured_status) || null,
    effective_status: txt(f.effective_status) || null,
    daily_budget: entero(f.daily_budget),
    lifetime_budget: entero(f.lifetime_budget) || null,
    bid_strategy: txt(f.bid_strategy) || null,
    creado_en: metaTime(f.created_time),
    synced_at: ahora,
  });
  const estados = "configured_status,effective_status,created_time";
  const [campanas, conjuntos, anuncios] = await Promise.all([
    l.todas(`act_${q.account_id}/campaigns`, { fields: `id,name,daily_budget,lifetime_budget,bid_strategy,${estados}` }, 200),
    l.todas(`act_${q.account_id}/adsets`, { fields: `id,name,campaign_id,daily_budget,lifetime_budget,bid_strategy,learning_stage_info,${estados}` }, 200),
    l.todas(
      `act_${q.account_id}/ads`,
      { fields: `id,name,campaign_id,adset_id,ad_review_feedback,${estados}`, ...(todosLosAnuncios ? {} : { effective_status: JSON.stringify(EN_MARCHA) }) },
      200,
    ),
  ]);
  const salida: ObjetoMeta[] = [];
  const cbo = new Map<string, boolean>();
  for (const f of campanas) {
    const id = idDe(f.id);
    if (!id) continue;
    const c = comun(f);
    const suyo = Boolean(c.daily_budget || c.lifetime_budget);
    cbo.set(id, suyo);
    salida.push({ ...c, level: "campaign", object_id: id, campaign_id: id, adset_id: null, daily_budget: c.daily_budget || null, tipo_presupuesto: suyo ? "CBO" : "ABO", learning_stage: null, estado_revision: null, motivo_rechazo: null });
  }
  for (const f of conjuntos) {
    const id = idDe(f.id);
    const campana = idDe(f.campaign_id);
    if (!id || !campana) continue;
    const c = comun(f);
    const deCampana = cbo.get(campana);
    salida.push({
      ...c,
      level: "adset",
      object_id: id,
      campaign_id: campana,
      adset_id: id,
      daily_budget: c.daily_budget || null,
      tipo_presupuesto: deCampana === undefined ? null : deCampana ? "CBO" : "ABO",
      learning_stage: txt(obj(f.learning_stage_info).status).toUpperCase() || null,
      estado_revision: null,
      motivo_rechazo: null,
    });
  }
  for (const f of anuncios) {
    const id = idDe(f.id);
    const campana = idDe(f.campaign_id);
    if (!id || !campana) continue;
    const c = comun(f);
    const motivo = motivoDeRechazo(f.ad_review_feedback) || null;
    salida.push({
      ...c,
      level: "ad",
      object_id: id,
      campaign_id: campana,
      adset_id: idDe(f.adset_id),
      daily_budget: null,
      lifetime_budget: null,
      tipo_presupuesto: null,
      bid_strategy: null,
      learning_stage: null,
      estado_revision: revisionDe(c.effective_status ?? "", motivo),
      motivo_rechazo: motivo ? motivo.slice(0, 1000) : null,
    });
  }
  return salida;
}

/** La foto de la hora: lo activo y lo que cambió desde la última lectura. */
export function fotoDeLaHora(ahora: readonly ObjetoMeta[], antes: readonly ObjetoMeta[], momento: { fecha: string; hora: number }): Json[] {
  const previo = new Map(antes.map((o) => [`${o.level}|${o.object_id}`, o]));
  const CAMPOS = ["configured_status", "effective_status", "daily_budget", "learning_stage", "estado_revision"] as const;
  return ahora
    .filter((o) => {
      if (o.effective_status === "ACTIVE") return true;
      const p = previo.get(`${o.level}|${o.object_id}`);
      return Boolean(p) && CAMPOS.some((c) => String(p![c] ?? "") !== String(o[c] ?? ""));
    })
    .map((o) => ({
      level: o.level,
      object_id: o.object_id,
      fecha: momento.fecha,
      hora: momento.hora,
      store_id: o.store_id,
      account_id: o.account_id,
      ...Object.fromEntries(CAMPOS.map((c) => [c, o[c]])),
      tomado_en: o.synced_at,
    }));
}

/**
 * El cierre del día: la base de lo que no la tiene, o la fijó un cierre anterior,
 * pasa a ser su presupuesto de ahora. No se toca lo fijado a mano, ni lo que una
 * clave movió hoy o ayer: ahí el presupuesto de ahora puede ser el de una subida.
 */
export function basesDelCierre(objetos: readonly ObjetoMeta[], bases: readonly BaseMeta[], movidos: ReadonlySet<string>, moneda: string): Array<Omit<BaseMeta, "updated_at">> {
  const previa = new Map(bases.map((b) => [`${b.level}|${b.object_id}`, b]));
  return objetos
    .filter((o) => (o.level === "campaign" ? o.tipo_presupuesto === "CBO" : o.level === "adset" && o.tipo_presupuesto === "ABO"))
    .filter((o) => o.effective_status === "ACTIVE" && o.daily_budget && !movidos.has(o.object_id))
    .filter((o) => {
      const b = previa.get(`${o.level}|${o.object_id}`);
      return !b || (b.origen === "cierre" && Number(b.daily_budget) !== o.daily_budget);
    })
    .map((o) => ({
      level: o.level as "campaign" | "adset",
      object_id: o.object_id,
      store_id: o.store_id,
      account_id: o.account_id,
      daily_budget: o.daily_budget as number,
      moneda,
      origen: "cierre" as const,
      por: "Kairo",
      motivo: null,
    }));
}

async function sincronizarCuenta(c: CuentaDe, previa: CuentaSync | undefined, deps: SyncDeps): Promise<ResultadoCuenta> {
  const now = deps.now ?? Date.now;
  const inicio = now();
  const iso = new Date(inicio).toISOString();
  const quien: Quien = { store_id: c.store_id, account_id: c.account_id };
  const l = new Lector(`https://graph.facebook.com/${c.version}`, metaAuthHeaders({ token: c.token }), deps.fetcher ?? fetch, now, deps.limite ?? inicio + 240_000);
  const fallas: string[] = [];
  const intentar = async <T>(que: string, paso: () => Promise<T>): Promise<T | null> => {
    try {
      return await paso();
    } catch (error) {
      if (error instanceof SurfSinTabla) throw error;
      if (!(error instanceof LecturaMeta)) console.error(`[marketing-meta] ${c.account_id} ${que}:`, error instanceof Error ? error.message : "error");
      fallas.push(`${que}: ${error instanceof LecturaMeta ? error.message : "no se pudo guardar."}`);
      return null;
    }
  };
  const res: ResultadoCuenta = { cuenta: c.account_id, tienda: c.store_id, completa: false, horas: 0 };
  const cambios: Partial<CuentaSync> = {};

  // La zona y la moneda casi nunca cambian: se leen una vez por hora.
  let zona = previa?.zona_horaria ?? null;
  let moneda = previa?.moneda ?? null;
  const horaDe = (t: string | null | undefined, z: string) => (t ? JSON.stringify([momentoEn(z, new Date(t)).fecha, momentoEn(z, new Date(t)).hora]) : "");
  const toca = !zona || horaDe(previa?.completa_at, zona) !== horaDe(iso, zona);
  if (toca) {
    const datos = await intentar("la cuenta", () => l.uno(`act_${c.account_id}`, { fields: "name,currency,timezone_name" }));
    if (datos) {
      if (zonaValida(datos.timezone_name)) zona = datos.timezone_name;
      moneda = /^[A-Z]{3}$/.test(txt(datos.currency)) ? txt(datos.currency) : moneda;
      Object.assign(cambios, { nombre: txt(datos.name).slice(0, 200), zona_horaria: zona, moneda });
    }
  }
  if (!zona) {
    await guardarCuenta({ ...quien, error: (fallas[0] ?? "Meta no dijo la zona horaria de la cuenta.").slice(0, 500), error_at: iso });
    return { ...res, error: fallas[0] ?? "sin zona horaria" };
  }
  const momento = momentoEn(zona, inicio);
  const hoy = momento.fecha;
  const completa = toca && l.uso < USO_AHORRAR;
  const atras = previa?.diario_desde ? DIAS_ATRAS : DIAS_PRIMERA_VEZ;
  const desde = completa ? sumarDias(hoy, -atras) : hoy;

  const insights = (nivel: NivelMeta, extra: Record<string, string>, campos: readonly string[]) =>
    l.todas(`act_${c.account_id}/insights`, { level: nivel, fields: [...IDS_NIVEL[nivel], ...campos].join(","), action_attribution_windows: ATTRIBUTION_WINDOWS, ...extra });
  const rango = (since: string, until: string) => JSON.stringify({ since, until });

  // 1. Estado: lo primero, porque los topes lo miran.
  const antes = completa ? ((await intentar("el estado guardado", () => leerObjetos({ cuentas: [c.account_id], niveles: NIVELES_META }))) ?? []) : [];
  const objetos = await intentar("el estado", async () => {
    const filas = await leerEstado(l, quien, completa, iso);
    await guardar("meta_objetos", filas as unknown as Json[], "level,object_id");
    await archivarAusentes(c.account_id, "campaign", iso);
    await archivarAusentes(c.account_id, "adset", iso);
    if (completa) await archivarAusentes(c.account_id, "ad", iso);
    return filas;
  });
  if (objetos) cambios.estado_at = iso;

  // 2. Horas y días, los tres niveles. Las campañas primero: sin tiempo, lo demás espera.
  const gasto: { horas: Array<{ date: string; spend: number }>; dias: Array<{ date: string; spend: number }> } = { horas: [], dias: [] };
  let horasBien = true;
  let diasBien = true;
  for (const nivel of NIVELES_META) {
    const [horas, dias] = await Promise.all([
      intentar(`las horas (${nivel})`, async () => {
        const filas = filasDeInsights(
          await insights(nivel, { time_range: rango(desde, hoy), time_increment: "1", breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone" }, CAMPOS_POR_HORA),
          { ...quien, nivel, porHora: true, synced_at: iso },
        );
        await guardar("meta_insights_hourly", filas, "level,object_id,date,hour");
        return filas;
      }),
      intentar(`los días (${nivel})`, async () => {
        const filas = filasDeInsights(await insights(nivel, { time_range: rango(desde, hoy), time_increment: "1" }, CAMPOS_DEL_DIA), { ...quien, nivel, porHora: false, synced_at: iso });
        await guardar("meta_insights_daily", filas, "level,object_id,date,dias");
        return filas;
      }),
    ]);
    if (!horas) horasBien = false;
    if (!dias) diasBien = false;
    res.horas += horas?.length ?? 0;
    if (nivel === "campaign" && horas && dias) {
      gasto.horas = horas as never;
      gasto.dias = dias as never;
      const nuevo = cuadrar(gasto.horas, gasto.dias);
      const fuera = Object.entries(nuevo).filter(([fecha, q]) => fecha < hoy && q.dif_pct !== null && Math.abs(q.dif_pct) > 1);
      for (const [fecha, q] of fuera) console.warn(`[marketing-meta] ${c.account_id} ${fecha}: por hora ${q.horas}, por día ${q.diario} (${q.dif_pct} %)`);
      // Se guardan los últimos 14 días.
      cambios.cuadre = Object.fromEntries(Object.entries({ ...(previa?.cuadre ?? {}), ...nuevo }).sort(([a], [b]) => a.localeCompare(b)).slice(-14));
    }
  }
  if (horasBien) cambios.horas_at = iso;
  if (diasBien) cambios.diario_at = iso;

  // 3. Una vez por hora.
  if (completa) {
    if (horasBien && diasBien && !previa?.diario_desde) cambios.diario_desde = desde;
    const ayer = sumarDias(hoy, -1);
    const ventanas: Array<[NivelMeta, number, string]> = [
      ...NIVELES_META.flatMap((n) => [[n, 3, ayer] as [NivelMeta, number, string], [n, 7, ayer] as [NivelMeta, number, string]]),
      // Lo que enseña marketing_anuncios: 7 y 30 días con hoy.
      ["ad", 7, hoy],
      ["ad", 30, hoy],
    ];
    let bien = horasBien && diasBien && Boolean(objetos);
    // Aunque algo falle, lo de una vez por hora se vuelve a intentar a la hora siguiente, no en cada corrida.
    cambios.completa_at = iso;
    for (const [nivel, dias, hasta] of ventanas) {
      const ok = await intentar(`los ${dias} días (${nivel})`, async () => {
        const filas = filasDeInsights(await insights(nivel, { time_range: rango(sumarDias(hasta, 1 - dias), hasta) }, CAMPOS_DEL_DIA), { ...quien, nivel, porHora: false, dias, synced_at: iso });
        await guardar("meta_insights_daily", filas, "level,object_id,date,dias");
        return true;
      });
      if (!ok) bien = false;
    }
    if (objetos) await intentar("la foto de la hora", () => guardar("meta_objetos_hora", fotoDeLaHora(objetos, antes, momento), "level,object_id,fecha,hora"));
    const historial = await intentar("los cambios", async () => {
      const ultima = previa?.cambios_at ? Date.parse(previa.cambios_at) - 2 * 3_600_000 : inicio - 14 * 86_400_000;
      const eventos = await l.todas(`act_${c.account_id}/activities`, {
        fields: "event_time,event_type,object_id,object_name,object_type,actor_id,actor_name,extra_data",
        since: String(Math.floor(ultima / 1000)),
        until: String(Math.floor(inicio / 1000)),
      });
      await guardar("meta_cambios", cambiosDeActividad(eventos, quien) as unknown as Json[], "object_id,cambiado_en,evento,antes,despues", true);
      return true;
    });
    if (historial) cambios.cambios_at = iso;
    else bien = false;
    if (objetos && previa?.cierre_fecha !== ayer && moneda) {
      const cerrado = await intentar("el cierre del día", async () => {
        const [bases, movidos] = await Promise.all([
          leerBases({ cuentas: [c.account_id] }),
          leerCambiosClave({ storeId: c.store_id, desde: inicioDelDia(ayer, zona as string).toISOString(), hasta: iso }),
        ]);
        const ids = new Set(movidos.filter((m) => m.ok !== false && m.after_json?.daily_budget !== undefined).map((m) => String(m.resource_id)));
        await guardarBases(basesDelCierre(objetos, bases, ids, moneda as string));
        return true;
      });
      if (cerrado) cambios.cierre_fecha = ayer;
      else bien = false;
    }
    res.completa = bien;
  }
  await guardarCuenta({ ...quien, ...cambios, error: fallas.length ? fallas.join(" · ").slice(0, 500) : null, ...(fallas.length ? { error_at: iso } : {}) });
  return fallas.length ? { ...res, error: fallas[0] } : res;
}

/** Las cuentas de Meta de todas las tiendas, cada una con el token de su portafolio. */
export function cuentasDeMeta(env: Record<string, string | undefined>): CuentaDe[] {
  const vistas = new Set<string>();
  const salida: CuentaDe[] = [];
  for (const codigo of MARKETING_STORE_CODES) {
    const config = metaConfigFor(codigo, env);
    if (!metaVersionValid(config)) continue;
    let grupos: ReturnType<typeof metaTokenGroups>;
    try {
      grupos = metaTokenGroups(config);
    } catch {
      continue;
    }
    for (const g of grupos)
      for (const id of g.token ? g.ids : []) {
        if (vistas.has(id)) continue;
        vistas.add(id);
        salida.push({ store_id: marketingStoreInfo(codigo).id, account_id: id, token: g.token, version: config.version });
      }
  }
  return salida;
}

export async function sincronizarMeta(deps: SyncDeps = {}): Promise<{ cuentas: ResultadoCuenta[] }> {
  const now = deps.now ?? Date.now;
  const limite = deps.limite ?? now() + 240_000;
  const cuentas = cuentasDeMeta(deps.env ?? process.env);
  const previas = new Map((await leerCuentas()).map((c) => [c.account_id, c]));
  // La que lleva más sin leerse va primero: si falta tiempo, no es siempre la misma la que espera.
  const cola = [...cuentas].sort((a, b) => (previas.get(a.account_id)?.horas_at ?? "").localeCompare(previas.get(b.account_id)?.horas_at ?? ""));
  const resultados: ResultadoCuenta[] = [];
  const obrero = async () => {
    for (let c = cola.shift(); c; c = cola.shift()) {
      if (now() >= limite) {
        resultados.push({ cuenta: c.account_id, tienda: c.store_id, completa: false, horas: 0, error: "Sin tiempo en esta corrida." });
        continue;
      }
      resultados.push(await sincronizarCuenta(c, previas.get(c.account_id), { ...deps, limite }));
    }
  };
  await Promise.all(Array.from({ length: CUENTAS_A_LA_VEZ }, obrero));
  return { cuentas: resultados };
}

