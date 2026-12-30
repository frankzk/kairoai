// La tabla del Publicador (marketing_publicaciones, migración 20261215120000):
// cola y registro de los anuncios que Kairo crea en Meta desde Drive. Desde la
// 20261230120000: los conjuntos por crear, el turno y la pausa de cada cuenta
// publicitaria y el ritmo de creaciones. Solo servidor. Los tipos y lo que
// decide están en lib/marketing-publicador.ts; quién la recorre, en
// lib/marketing-publicador-cola.ts.
import { getDB } from "./db";
import { isMissingRelation } from "./marketing-inventory-db";
import {
  CREACIONES_MAX,
  VENTANA_CREACIONES_SEG,
  type ConjuntoNuevo,
  type ConjuntoPorCrear,
  type EstadoPublicacion,
  type Publicacion,
  type PublicacionNueva,
  type TipoCreacion,
} from "./marketing-publicador";

const TABLA = "marketing_publicaciones";
const CONJUNTOS = "marketing_publicador_conjuntos";
const CUENTAS = "marketing_publicador_cuentas";
const EN_MARCHA: EstadoPublicacion[] = ["pendiente", "subiendo", "procesando"];
const COLUMNAS =
  "id,store_id,lote,account_id,campaign_id,campaign_name,adset_id,adset_name,adset_nuevo,adset_origen," +
  "drive_file_id,drive_file_name,drive_md5,drive_size,tipo,plantilla_ad_id,ad_name,textos,estado,avance," +
  "tomado_hasta,video_id,image_hash,creative_id,ad_id,error,created_by,created_at,updated_at,activated_by,activated_at," +
  "conjunto_id,en_cola,simple,intentos,siguiente_intento";

/** Mientras un servidor trabaja un renglón, otro clic u otra pestaña no lo toma. */
export const TOMA_MS = 6 * 60_000;

export class PublicadorSinTabla extends Error {
  constructor() {
    super("Pendiente: aplicar las migraciones del Publicador (marketing_publicaciones y su cola).");
    this.name = "PublicadorSinTabla";
  }
}

/** Falta una tabla, una función o una columna de la cola: la migración no está aplicada. */
const sinMigrar = (error: { code?: string } | null | undefined) =>
  isMissingRelation(error) || ["42703", "PGRST204"].includes(String(error?.code));

function fallo(error: { message: string; code?: string } | null, donde: string): never {
  if (error && sinMigrar(error)) throw new PublicadorSinTabla();
  throw new Error(`${TABLA} ${donde}: ${error?.message ?? "sin datos"}`);
}

const fila = (dato: unknown) => dato as unknown as Publicacion;

/** ¿Están la tabla y su cola? Para el estado del Publicador. */
export async function tablaLista(): Promise<boolean> {
  const { error } = await getDB().from(TABLA).select("id,en_cola").limit(1);
  if (!error) return true;
  if (sinMigrar(error)) return false;
  throw new Error(`${TABLA}: ${error.message}`);
}

export interface PublicadoAntes {
  veces: number;
  ultimo: { fecha: string; anuncio: string; conjunto: string; estado: EstadoPublicacion };
}

/**
 * Qué archivos de la carpeta ya se publicaron en esta tienda, por contenido
 * (md5) y no por nombre: un video renombrado sigue siendo el mismo video.
 * Los cancelados y los que fallaron no cuentan. Sin la tabla: ninguno.
 */
export async function publicadosPorMd5(storeId: number, md5s: string[]): Promise<Map<string, PublicadoAntes>> {
  const salida = new Map<string, PublicadoAntes>();
  const unicos = Array.from(new Set(md5s.filter(Boolean)));
  for (let i = 0; i < unicos.length; i += 100) {
    const { data, error } = await getDB()
      .from(TABLA)
      .select("drive_md5,created_at,ad_name,adset_name,estado")
      .eq("store_id", storeId)
      .in("drive_md5", unicos.slice(i, i + 100))
      .in("estado", ["pendiente", "subiendo", "procesando", "creado", "activo"])
      .order("created_at", { ascending: false })
      .limit(1000);
    if (error) {
      if (isMissingRelation(error)) return salida;
      fallo(error, "publicados");
    }
    for (const r of (data ?? []) as unknown as Array<{ drive_md5: string; created_at: string; ad_name: string; adset_name: string; estado: EstadoPublicacion }>) {
      const previo = salida.get(r.drive_md5);
      if (previo) previo.veces += 1;
      else salida.set(r.drive_md5, { veces: 1, ultimo: { fecha: r.created_at, anuncio: r.ad_name, conjunto: r.adset_name, estado: r.estado } });
    }
  }
  return salida;
}

/** Los lotes donde están esos archivos, en esa campaña y esos estados (para decir cuál revisar). */
export async function lotesDeArchivos(storeId: number, campana: string, archivos: string[], estados: EstadoPublicacion[]): Promise<string[]> {
  if (!archivos.length) return [];
  const { data, error } = await getDB()
    .from(TABLA)
    .select("lote")
    .eq("store_id", storeId)
    .eq("campaign_id", campana)
    .in("drive_file_id", archivos)
    .in("estado", estados)
    .order("id", { ascending: false })
    .limit(400);
  if (error) fallo(error, "lotes de archivos");
  return Array.from(new Set(((data ?? []) as unknown as Array<{ lote: string }>).map((r) => r.lote)));
}

/** Los conjuntos de Meta que Kairo ya creó en esa campaña, de cualquier lote. */
export async function conjuntosCreadosEn(campana: string): Promise<string[]> {
  const { data, error } = await getDB().from(CONJUNTOS).select("adset_id").eq("campaign_id", campana).not("adset_id", "is", null).order("id", { ascending: false }).limit(1000);
  if (error) fallo(error, "conjuntos creados");
  return ((data ?? []) as unknown as Array<{ adset_id: string }>).map((r) => r.adset_id);
}

/** Los anuncios de Meta que ya son de algún renglón en ese conjunto. */
export async function anunciosDeRenglones(adsetId: string): Promise<string[]> {
  const { data, error } = await getDB().from(TABLA).select("ad_id").eq("adset_id", adsetId).not("ad_id", "is", null).limit(1000);
  if (error) fallo(error, "anuncios de renglones");
  return ((data ?? []) as unknown as Array<{ ad_id: string }>).map((r) => r.ad_id);
}

/** Lo que otros lotes tienen en curso o ya creado con esos archivos en esa campaña. */
export async function mismosArchivos(storeId: number, campana: string, archivos: string[]): Promise<Array<Pick<Publicacion, "id" | "lote" | "drive_file_id">>> {
  if (!archivos.length) return [];
  const { data, error } = await getDB()
    .from(TABLA)
    .select("id,lote,drive_file_id")
    .eq("store_id", storeId)
    .eq("campaign_id", campana)
    .in("drive_file_id", archivos)
    .in("estado", [...EN_MARCHA, "creado", "activo"])
    .order("id", { ascending: false })
    .limit(1000);
  if (error) fallo(error, "mismos archivos");
  return (data ?? []) as unknown as Array<Pick<Publicacion, "id" | "lote" | "drive_file_id">>;
}

/** Cuántos anuncios de la cola van a ese conjunto y todavía no existen en Meta. */
export async function pendientesEnConjunto(storeId: number, adsetId: string): Promise<number> {
  const { count, error } = await getDB()
    .from(TABLA)
    .select("id", { count: "exact", head: true })
    .eq("store_id", storeId)
    .eq("adset_id", adsetId)
    .eq("en_cola", true)
    .in("estado", EN_MARCHA);
  if (error) fallo(error, "pendientes del conjunto");
  return count ?? 0;
}

export type LoteGuardado =
  | { publicaciones: Publicacion[] }
  /** Archivos que ya se están publicando en esa campaña. */
  | { enCurso: string[] }
  /** Archivos que ya se publicaron en esa campaña (solo sin `repetir`). */
  | { creados: string[] };

/**
 * Guarda el lote entero (conjuntos por crear y anuncios) o nada. La base
 * comprueba los repetidos dentro de la misma operación: dos pedidos iguales a
 * la vez, o uno repetido porque se perdió la respuesta, no duplican.
 */
export async function guardarLote(conjuntos: ConjuntoNuevo[], filas: PublicacionNueva[], repetir: boolean): Promise<LoteGuardado> {
  const { data, error } = await getDB().rpc("publicador_crear_lote", { p_conjuntos: conjuntos, p_filas: filas, p_repetir: repetir });
  if (error || !data) fallo(error, "guardar lote");
  const r = data as { ids?: number[]; en_curso?: string[]; creados?: string[] };
  if (r.en_curso) return { enCurso: r.en_curso };
  if (r.creados) return { creados: r.creados };
  return { publicaciones: await leerLote(filas[0].store_id, filas[0].lote) };
}

export async function leerLote(storeId: number, lote: string): Promise<Publicacion[]> {
  const { data, error } = await getDB().from(TABLA).select(COLUMNAS).eq("store_id", storeId).eq("lote", lote).order("id", { ascending: true }).limit(500);
  if (error) fallo(error, "leer lote");
  return ((data ?? []) as unknown[]).map(fila);
}

export async function leerPublicaciones(storeId: number, ids: number[]): Promise<Publicacion[]> {
  if (!ids.length) return [];
  const { data, error } = await getDB().from(TABLA).select(COLUMNAS).eq("store_id", storeId).in("id", ids).order("id", { ascending: true });
  if (error) fallo(error, "leer");
  return ((data ?? []) as unknown[]).map(fila);
}

/** Los últimos renglones de la tienda, para la lista de "Publicados". */
export async function publicacionesRecientes(storeId: number, limite = 100): Promise<Publicacion[]> {
  const { data, error } = await getDB().from(TABLA).select(COLUMNAS).eq("store_id", storeId).order("id", { ascending: false }).limit(limite);
  if (error) {
    if (sinMigrar(error)) return [];
    fallo(error, "recientes");
  }
  return ((data ?? []) as unknown[]).map(fila);
}

/** Los renglones de los lotes que el servidor está trabajando ahora, más los pedidos. */
export async function publicacionesEnMarcha(storeId: number, lotes: string[] = []): Promise<Publicacion[]> {
  const { data, error } = await getDB().from(TABLA).select("lote").eq("store_id", storeId).eq("en_cola", true).in("estado", EN_MARCHA).order("id", { ascending: false }).limit(1000);
  if (error) {
    if (sinMigrar(error)) return [];
    fallo(error, "en marcha");
  }
  const todos = Array.from(new Set([...((data ?? []) as unknown as Array<{ lote: string }>).map((r) => r.lote), ...lotes])).slice(0, 12);
  return (await Promise.all(todos.map((lote) => leerLote(storeId, lote)))).flat();
}

/**
 * Toma el renglón para trabajarlo: solo si nadie lo tiene tomado (o la toma
 * venció). null = otro servidor lo está trabajando ahora.
 */
export async function tomarPublicacion(storeId: number, id: number, ahora = Date.now()): Promise<Publicacion | null> {
  const ahoraIso = new Date(ahora).toISOString();
  const { data, error } = await getDB()
    .from(TABLA)
    .update({ tomado_hasta: new Date(ahora + TOMA_MS).toISOString() })
    .eq("store_id", storeId)
    .eq("id", id)
    .or(`tomado_hasta.is.null,tomado_hasta.lt.${ahoraIso}`)
    .select(COLUMNAS);
  if (error) fallo(error, "tomar");
  return data && data.length ? fila(data[0]) : null;
}

/** Guarda el avance de un renglón. `soltar` libera la toma (por defecto, sí). */
export async function guardarPublicacion(
  storeId: number,
  id: number,
  cambios: Partial<Pick<Publicacion, "estado" | "avance" | "video_id" | "image_hash" | "creative_id" | "ad_id" | "error" | "activated_by" | "activated_at" | "en_cola" | "simple" | "intentos" | "siguiente_intento">>,
  soltar = true,
): Promise<Publicacion> {
  const { data, error } = await getDB()
    .from(TABLA)
    .update({ ...cambios, updated_at: new Date().toISOString(), ...(soltar ? { tomado_hasta: null } : {}) })
    .eq("store_id", storeId)
    .eq("id", id)
    .select(COLUMNAS)
    .single();
  if (error || !data) fallo(error, "guardar");
  return fila(data);
}

/* ------------------------------------------------------- La cola y sus conjuntos */

/** Lo próximo que toca en esa cuenta: hasta 50 renglones libres cuyo momento ya llegó, en orden. */
export async function porTrabajar(storeId: number, cuenta: string, ahora = Date.now()): Promise<Array<Pick<Publicacion, "id" | "estado">>> {
  const iso = new Date(ahora).toISOString();
  const { data, error } = await getDB()
    .from(TABLA)
    .select("id,estado")
    .eq("store_id", storeId)
    .eq("account_id", cuenta)
    .eq("en_cola", true)
    .in("estado", EN_MARCHA)
    .or(`siguiente_intento.is.null,siguiente_intento.lte.${iso}`)
    .or(`tomado_hasta.is.null,tomado_hasta.lt.${iso}`)
    .order("id", { ascending: true })
    .limit(50);
  if (error) fallo(error, "por trabajar");
  return (data ?? []) as unknown as Array<Pick<Publicacion, "id" | "estado">>;
}

/** Cuándo le toca al próximo renglón que está esperando en esa cuenta (ms), o null. */
export async function proximoTurno(storeId: number, cuenta: string): Promise<number | null> {
  const { data, error } = await getDB()
    .from(TABLA)
    .select("siguiente_intento")
    .eq("store_id", storeId)
    .eq("account_id", cuenta)
    .eq("en_cola", true)
    .in("estado", EN_MARCHA)
    .not("siguiente_intento", "is", null)
    .order("siguiente_intento", { ascending: true })
    .limit(1);
  if (error) fallo(error, "próximo turno");
  const iso = ((data ?? []) as unknown as Array<{ siguiente_intento: string }>)[0]?.siguiente_intento;
  return iso ? Date.parse(iso) : null;
}

/**
 * Descarta lo que falta de un lote (lo que se está trabajando ahora termina su
 * paso). `estados`: cuáles; por defecto, todo lo que sigue en marcha. Lo que ya
 * tiene anuncio en Meta no se toca. Devuelve cuántos.
 */
export async function cancelarLoRestante(storeId: number, lote: string, ahora = Date.now(), estados: readonly EstadoPublicacion[] = EN_MARCHA): Promise<number> {
  const { data, error } = await getDB()
    .from(TABLA)
    .update({ estado: "cancelado", error: null, updated_at: new Date(ahora).toISOString() })
    .eq("store_id", storeId)
    .eq("lote", lote)
    .in("estado", [...estados])
    .is("ad_id", null)
    .or(`tomado_hasta.is.null,tomado_hasta.lt.${new Date(ahora).toISOString()}`)
    .select("id");
  if (error) fallo(error, "cancelar lote");
  return data?.length ?? 0;
}

export async function leerConjunto(storeId: number, id: number): Promise<ConjuntoPorCrear | null> {
  const { data, error } = await getDB().from(CONJUNTOS).select("*").eq("store_id", storeId).eq("id", id).maybeSingle();
  if (error) fallo(error, "conjunto");
  return (data as unknown as ConjuntoPorCrear | null) ?? null;
}

export async function conjuntosDeLotes(storeId: number, lotes: string[]): Promise<ConjuntoPorCrear[]> {
  if (!lotes.length) return [];
  const { data, error } = await getDB().from(CONJUNTOS).select("*").eq("store_id", storeId).in("lote", lotes).order("id", { ascending: true });
  if (error) {
    if (sinMigrar(error)) return [];
    fallo(error, "conjuntos");
  }
  return (data ?? []) as unknown as ConjuntoPorCrear[];
}

export async function guardarConjunto(
  id: number,
  cambios: Partial<Pick<ConjuntoPorCrear, "adset_id" | "estado" | "intentado_en" | "error" | "aviso">>,
): Promise<void> {
  const { error } = await getDB().from(CONJUNTOS).update({ ...cambios, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) fallo(error, "guardar conjunto");
}

/** Lo mismo para todos los anuncios sin terminar de un conjunto (su id en Meta, una espera o un error). */
export async function aplicarAConjunto(
  storeId: number,
  conjuntoId: number,
  cambios: Partial<Pick<Publicacion, "adset_id" | "adset_name" | "estado" | "error" | "intentos" | "siguiente_intento">>,
): Promise<void> {
  const { error } = await getDB()
    .from(TABLA)
    .update({ ...cambios, updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("conjunto_id", conjuntoId)
    .in("estado", EN_MARCHA);
  if (error) fallo(error, "aplicar a conjunto");
}

/* --------------------------------------------- Turno, pausa y ritmo por cuenta */

export async function cuentasConTrabajo(): Promise<Array<{ storeId: number; cuenta: string }>> {
  const { data, error } = await getDB().rpc("publicador_cuentas_con_trabajo");
  if (error) fallo(error, "cuentas con trabajo");
  return ((data ?? []) as Array<{ store_id: number; account_id: string }>).map((r) => ({ storeId: Number(r.store_id), cuenta: r.account_id }));
}

/** Toma o renueva el turno de la cuenta. false = la trabaja otra corrida, o está en pausa. */
export async function tomarCuenta(cuenta: string, quien: string, segundos: number): Promise<boolean> {
  const { data, error } = await getDB().rpc("publicador_tomar_cuenta", { p_cuenta: cuenta, p_quien: quien, p_segundos: segundos });
  if (error) fallo(error, "tomar cuenta");
  return data === true;
}

export async function soltarCuenta(cuenta: string, quien: string): Promise<void> {
  const { error } = await getDB().rpc("publicador_soltar_cuenta", { p_cuenta: cuenta, p_quien: quien });
  if (error) fallo(error, "soltar cuenta");
}

/** Reserva una creación en la ventana de la cuenta: 0 = adelante; si no, los segundos que faltan. */
export async function reservarCreacion(cuenta: string, tipo: TipoCreacion): Promise<number> {
  const { data, error } = await getDB().rpc("publicador_reservar_creacion", {
    p_cuenta: cuenta,
    p_tipo: tipo,
    p_max: CREACIONES_MAX,
    p_ventana: VENTANA_CREACIONES_SEG,
  });
  if (error || typeof data !== "number") fallo(error, "reservar creación");
  return data;
}

export type MotivoPausa = "limite" | "autenticar";

/** Pausa la cuenta y dice hasta cuándo. Cada retención seguida («autenticar») dura más. */
export async function pausarCuenta(cuenta: string, motivo: MotivoPausa, segundos: number): Promise<string> {
  const { data, error } = await getDB().rpc("publicador_pausar_cuenta", { p_cuenta: cuenta, p_motivo: motivo, p_segundos: Math.ceil(segundos) });
  if (error) fallo(error, "pausar cuenta");
  return String(data);
}

export interface PausaDeCuenta {
  cuenta: string;
  hasta: string;
  motivo: MotivoPausa;
}

/** Las cuentas que están en pausa ahora mismo. */
export async function pausasDeCuentas(cuentas: string[], ahora = Date.now()): Promise<PausaDeCuenta[]> {
  const unicas = Array.from(new Set(cuentas));
  if (!unicas.length) return [];
  const { data, error } = await getDB().from(CUENTAS).select("account_id,pausa_hasta,pausa_motivo").in("account_id", unicas).gt("pausa_hasta", new Date(ahora).toISOString());
  if (error) {
    if (sinMigrar(error)) return [];
    fallo(error, "pausas");
  }
  return ((data ?? []) as unknown as Array<{ account_id: string; pausa_hasta: string; pausa_motivo: MotivoPausa | null }>).map((r) => ({
    cuenta: r.account_id,
    hasta: r.pausa_hasta,
    motivo: r.pausa_motivo ?? "limite",
  }));
}
