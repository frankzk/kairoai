// Las tablas del surf scaling (migración 20270102120000): métricas de Meta,
// estado de cada objeto, cambios, presupuesto base, reglas y pedidos con valor.
// Solo servidor. Sin la migración, todo lanza SurfSinTabla y quien llama sigue
// como antes. Nada de aquí lleva datos de clientes.
import { getDB } from "./db";
import { isMissingColumn, isMissingRelation } from "./marketing-inventory-db";
import type { Cuadre, FilaMetricas, NivelMeta } from "./marketing-meta-metricas";

export const MIGRACION_SURF = "Pendiente: aplicar la migración 20270102120000_marketing_surf_scaling.sql.";
export class SurfSinTabla extends Error {
  constructor() {
    super(MIGRACION_SURF);
    this.name = "SurfSinTabla";
  }
}

type Falla = { code?: string; message?: string } | null;
function revisar(error: Falla, que: string): void {
  if (!error) return;
  if (isMissingRelation(error) || isMissingColumn(error)) throw new SurfSinTabla();
  throw new Error(`No se pudo ${que} (${error.code ?? "sin código"})`);
}

const LOTE = 500;
const PAGINA = 1000;
// Un tope para que una consulta mal hecha no lea la tabla entera.
const PAGINAS = 80;

/** Guarda por lotes. Cada tabla trae su clave: volver a guardar lo mismo no duplica. */
export async function guardar(tabla: string, filas: ReadonlyArray<Record<string, unknown>>, clave: string, ignorarRepetidas = false): Promise<number> {
  for (let i = 0; i < filas.length; i += LOTE) {
    const { error } = await getDB().from(tabla).upsert(filas.slice(i, i + LOTE) as never, { onConflict: clave, ignoreDuplicates: ignorarRepetidas });
    revisar(error, `guardar en ${tabla}`);
  }
  return filas.length;
}

interface Consulta {
  eq(c: string, v: unknown): Consulta;
  in(c: string, v: readonly unknown[]): Consulta;
  gte(c: string, v: unknown): Consulta;
  lte(c: string, v: unknown): Consulta;
  order(c: string, o?: { ascending?: boolean }): Consulta;
  range(a: number, b: number): PromiseLike<{ data: unknown; error: Falla }>;
}

/** Todas las filas de una consulta, por páginas y con un orden fijo (la clave). */
async function todas<T>(tabla: string, columnas: string, filtrar: (q: Consulta) => Consulta, orden: readonly string[]): Promise<T[]> {
  const filas: T[] = [];
  for (let p = 0; p < PAGINAS; p++) {
    let q = filtrar(getDB().from(tabla).select(columnas) as unknown as Consulta);
    for (const c of orden) q = q.order(c);
    const { data, error } = await q.range(p * PAGINA, (p + 1) * PAGINA - 1);
    revisar(error, `leer ${tabla}`);
    const pagina = (data ?? []) as T[];
    filas.push(...pagina);
    if (pagina.length < PAGINA) return filas;
  }
  throw new Error(`Demasiadas filas en ${tabla}`);
}

/* ---------------------------------------------------------------- Métricas */

export interface FilaHora extends FilaMetricas {
  account_id: string;
  object_id: string;
  campaign_id: string;
  adset_id: string | null;
  date: string;
  hour: number;
  synced_at: string;
}
export interface FilaDia extends FilaMetricas {
  account_id: string;
  object_id: string;
  campaign_id: string;
  adset_id: string | null;
  date: string;
  dias: number;
  synced_at: string;
}
const SUMAS = "spend,impressions,clicks,inline_link_clicks,outbound_clicks,landing_page_view,add_to_cart,initiate_checkout,purchase,purchase_value,messaging_started,video_3s_views";

export const leerHoras = (f: { cuentas: string[]; nivel: NivelMeta; desde: string; hasta: string }) =>
  todas<FilaHora>(
    "meta_insights_hourly",
    `account_id,object_id,campaign_id,adset_id,date,hour,synced_at,${SUMAS}`,
    (q) => q.in("account_id", f.cuentas).eq("level", f.nivel).gte("date", f.desde).lte("date", f.hasta),
    ["object_id", "date", "hour"],
  );

export const leerDias = (f: { cuentas: string[]; nivel: NivelMeta; desde: string; hasta: string }) =>
  todas<FilaDia>(
    "meta_insights_daily",
    `account_id,object_id,campaign_id,adset_id,date,dias,synced_at,reach,frequency,video_play,video_p25,video_p50,video_p75,video_p100,video_thruplay,${SUMAS}`,
    (q) => q.in("account_id", f.cuentas).eq("level", f.nivel).gte("date", f.desde).lte("date", f.hasta),
    ["object_id", "date", "dias"],
  );

/* ------------------------------------------------------- Objetos y cuentas */

export interface ObjetoMeta {
  level: NivelMeta;
  object_id: string;
  store_id: number;
  account_id: string;
  campaign_id: string;
  adset_id: string | null;
  nombre: string;
  configured_status: string | null;
  effective_status: string | null;
  daily_budget: number | null;
  lifetime_budget: number | null;
  tipo_presupuesto: "CBO" | "ABO" | null;
  bid_strategy: string | null;
  learning_stage: string | null;
  estado_revision: string | null;
  motivo_rechazo: string | null;
  creado_en: string | null;
  synced_at: string;
}
const COLUMNAS_OBJETO =
  "level,object_id,store_id,account_id,campaign_id,adset_id,nombre,configured_status,effective_status,daily_budget,lifetime_budget,tipo_presupuesto,bid_strategy,learning_stage,estado_revision,motivo_rechazo,creado_en,synced_at";

export const leerObjetos = (f: { cuentas: string[]; niveles: readonly NivelMeta[] }) =>
  todas<ObjetoMeta>("meta_objetos", COLUMNAS_OBJETO, (q) => q.in("account_id", f.cuentas).in("level", f.niveles), ["level", "object_id"]);

/** Lo que Meta ya no devuelve en una lectura completa está archivado o eliminado. */
export async function archivarAusentes(cuenta: string, nivel: NivelMeta, antesDe: string): Promise<void> {
  const { error } = await getDB()
    .from("meta_objetos")
    .update({ effective_status: "ARCHIVED" } as never)
    .eq("account_id", cuenta)
    .eq("level", nivel)
    .lt("synced_at", antesDe)
    .neq("effective_status", "ARCHIVED");
  revisar(error, "actualizar meta_objetos");
}

export interface CuentaSync {
  account_id: string;
  store_id: number;
  nombre: string;
  moneda: string | null;
  zona_horaria: string | null;
  horas_at: string | null;
  diario_at: string | null;
  estado_at: string | null;
  completa_at: string | null;
  cambios_at: string | null;
  diario_desde: string | null;
  cierre_fecha: string | null;
  cuadre: Record<string, Cuadre>;
  error: string | null;
  error_at: string | null;
}
const COLUMNAS_CUENTA =
  "account_id,store_id,nombre,moneda,zona_horaria,horas_at,diario_at,estado_at,completa_at,cambios_at,diario_desde,cierre_fecha,cuadre,error,error_at";

export const leerCuentas = (storeId?: number) =>
  todas<CuentaSync>("meta_sync_cuentas", COLUMNAS_CUENTA, (q) => (storeId === undefined ? q : q.eq("store_id", storeId)), ["account_id"]);

export const guardarCuenta = (fila: Partial<CuentaSync> & { account_id: string; store_id: number }) =>
  guardar("meta_sync_cuentas", [{ ...fila, updated_at: new Date().toISOString() }], "account_id");

/* ------------------------------------------------- Cambios, base y reglas */

export interface CambioMeta {
  store_id: number;
  account_id: string;
  level: NivelMeta;
  object_id: string;
  nombre: string;
  tipo: "presupuesto" | "estado";
  antes: string;
  despues: string;
  moneda: string | null;
  cambiado_en: string;
  actor_id: string;
  actor_nombre: string;
  evento: string;
}
export const leerCambiosMeta = (f: { storeId: number; desde: string; hasta: string; ids?: string[] }) =>
  todas<CambioMeta & { id: number }>(
    "meta_cambios",
    "id,store_id,account_id,level,object_id,nombre,tipo,antes,despues,moneda,cambiado_en,actor_id,actor_nombre,evento",
    (q) => {
      const r = q.eq("store_id", f.storeId).gte("cambiado_en", f.desde).lte("cambiado_en", f.hasta);
      return f.ids?.length ? r.in("object_id", f.ids) : r;
    },
    ["cambiado_en", "id"],
  );

export interface BaseMeta {
  level: "campaign" | "adset";
  object_id: string;
  store_id: number;
  account_id: string;
  daily_budget: number;
  moneda: string;
  origen: "manual" | "cierre" | "primera_subida";
  por: string;
  motivo: string | null;
  updated_at: string;
}
export const leerBases = (f: { cuentas?: string[]; ids?: string[] }) =>
  todas<BaseMeta>(
    "meta_presupuesto_base",
    "level,object_id,store_id,account_id,daily_budget,moneda,origen,por,motivo,updated_at",
    (q) => {
      const r = f.cuentas ? q.in("account_id", f.cuentas) : q;
      return f.ids ? r.in("object_id", f.ids) : r;
    },
    ["level", "object_id"],
  );
export const guardarBases = (filas: ReadonlyArray<Omit<BaseMeta, "updated_at">>, soloSiFalta = false) =>
  guardar("meta_presupuesto_base", filas.map((f) => ({ ...f, updated_at: new Date().toISOString() })), "level,object_id", soloSiFalta);

/** Las reglas que guardó la tienda. null = valen las de fábrica. */
export async function leerReglas(storeId: number): Promise<Record<string, unknown> | null> {
  const { data, error } = await getDB().from("marketing_surf_reglas").select("reglas").eq("store_id", storeId).maybeSingle();
  revisar(error, "leer las reglas");
  return ((data as { reglas?: Record<string, unknown> } | null)?.reglas ?? null) as Record<string, unknown> | null;
}
export const guardarReglas = (storeId: number, reglas: Record<string, unknown>, por: string) =>
  guardar("marketing_surf_reglas", [{ store_id: storeId, reglas, updated_by: por.slice(0, 200), updated_at: new Date().toISOString() }], "store_id");

/* -------------------------------------- Cambios en vivo hechos por claves */

export interface CambioClave {
  id: number;
  created_at: string;
  autor: string;
  tool_name: string;
  meta_account_id: string;
  resource_type: NivelMeta;
  resource_id: string;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  ok: boolean | null;
  motivo: string | null;
}
/** Lo que las claves del conector cambiaron en vivo. Sin la columna `motivo` (migración pendiente), sin motivo. */
export async function leerCambiosClave(f: { storeId: number; desde: string; hasta: string; ids?: string[] }): Promise<CambioClave[]> {
  const columnas = "id,created_at,autor,tool_name,meta_account_id,resource_type,resource_id,before_json,after_json,ok";
  const filtrar = (q: Consulta) => {
    const r = q.eq("store_id", f.storeId).gte("created_at", f.desde).lte("created_at", f.hasta);
    return f.ids?.length ? r.in("resource_id", f.ids) : r;
  };
  try {
    return await todas<CambioClave>("kairo_mcp_audit_log", `${columnas},motivo`, filtrar, ["id"]);
  } catch (error) {
    if (!(error instanceof SurfSinTabla)) throw error;
    return (await todas<CambioClave>("kairo_mcp_audit_log", columnas, filtrar, ["id"])).map((c) => ({ ...c, motivo: null }));
  }
}

/* --------------------------------------------------------------- Pedidos */

export interface PedidoGuardado {
  order_key: string;
  huella: string;
}
export const leerHuellas = (storeId: number, desde: string) =>
  todas<PedidoGuardado>("marketing_pedidos", "order_key,huella", (q) => q.eq("store_id", storeId).gte("creado_en", desde), ["order_key"]);

export async function borrarPedidos(storeId: number, claves: readonly string[]): Promise<void> {
  for (let i = 0; i < claves.length; i += 100) {
    const { error } = await getDB().from("marketing_pedidos").delete().eq("store_id", storeId).in("order_key", claves.slice(i, i + 100) as string[]);
    revisar(error, "actualizar marketing_pedidos");
  }
}

export async function leerSyncTienda(storeId: number): Promise<{ pedidos_at: string | null; rentabilidad_fecha: string | null } | null> {
  const { data, error } = await getDB().from("marketing_sync_tiendas").select("pedidos_at,rentabilidad_fecha").eq("store_id", storeId).maybeSingle();
  revisar(error, "leer marketing_sync_tiendas");
  return data as { pedidos_at: string | null; rentabilidad_fecha: string | null } | null;
}
export const guardarSyncTienda = (storeId: number, campos: Record<string, unknown>) =>
  guardar("marketing_sync_tiendas", [{ store_id: storeId, ...campos, updated_at: new Date().toISOString() }], "store_id");

/** Cuándo se armó por última vez la tabla de pedidos (la que cuenta pedidos reales). */
export async function pedidosActualizadosA(storeId: number): Promise<string | null> {
  const { data, error } = await getDB().from("finance_dataset_cache").select("refreshed_at").eq("store_id", storeId).eq("section", "rows").maybeSingle();
  return error ? null : ((data as { refreshed_at?: string } | null)?.refreshed_at ?? null);
}

/* ----------------------------------------------------------- Turno en vivo */

export async function tomarTurno(cuenta: string, quien: string, segundos: number): Promise<boolean> {
  const { data, error } = await getDB().rpc("mcp_tomar_turno", { p_cuenta: cuenta, p_quien: quien, p_segundos: segundos });
  revisar(error, "tomar el turno de la cuenta");
  return data === true;
}
export async function soltarTurno(cuenta: string, quien: string): Promise<void> {
  // Si no se pudo soltar, vence solo.
  await getDB().rpc("mcp_soltar_turno", { p_cuenta: cuenta, p_quien: quien }).then(() => undefined, () => undefined);
}
