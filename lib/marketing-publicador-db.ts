// La tabla del Publicador (marketing_publicaciones, migración 20261215120000):
// cola y registro de los anuncios que Kairo crea en Meta desde Drive. Solo
// servidor. Los tipos y lo que decide están en lib/marketing-publicador.ts.
import { getDB } from "./db";
import { isMissingRelation } from "./marketing-inventory-db";
import type { EstadoPublicacion, Publicacion, PublicacionNueva } from "./marketing-publicador";

const TABLA = "marketing_publicaciones";
const COLUMNAS =
  "id,store_id,lote,account_id,campaign_id,campaign_name,adset_id,adset_name,adset_nuevo,adset_origen," +
  "drive_file_id,drive_file_name,drive_md5,drive_size,tipo,plantilla_ad_id,ad_name,textos,estado,avance," +
  "tomado_hasta,video_id,image_hash,creative_id,ad_id,error,created_by,created_at,updated_at,activated_by,activated_at";

/** Mientras un servidor trabaja un renglón, otro clic u otra pestaña no lo toma. */
export const TOMA_MS = 6 * 60_000;

export class PublicadorSinTabla extends Error {
  constructor() {
    super("Pendiente: aplicar la migración del Publicador (marketing_publicaciones).");
    this.name = "PublicadorSinTabla";
  }
}

function fallo(error: { message: string; code?: string } | null, donde: string): never {
  if (error && isMissingRelation(error)) throw new PublicadorSinTabla();
  throw new Error(`${TABLA} ${donde}: ${error?.message ?? "sin datos"}`);
}

const fila = (dato: unknown) => dato as unknown as Publicacion;

/** ¿Existe la tabla? Para el estado del Publicador. */
export async function tablaLista(): Promise<boolean> {
  const { error } = await getDB().from(TABLA).select("id").limit(1);
  if (!error) return true;
  if (isMissingRelation(error)) return false;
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

/**
 * Archivos que YA tienen un anuncio a medio publicar en esa campaña (sin
 * terminar ni descartar). Evita el lote doble cuando la respuesta del primero
 * se perdió, o cuando se arma el mismo desde dos pestañas.
 */
export async function archivosEnCurso(storeId: number, campana: string, archivos: string[]): Promise<string[]> {
  if (!archivos.length) return [];
  const { data, error } = await getDB()
    .from(TABLA)
    .select("drive_file_name")
    .eq("store_id", storeId)
    .eq("campaign_id", campana)
    .in("drive_file_id", archivos)
    .in("estado", ["pendiente", "subiendo", "procesando"])
    .limit(50);
  if (error) fallo(error, "en curso");
  return Array.from(new Set(((data ?? []) as unknown as Array<{ drive_file_name: string }>).map((r) => r.drive_file_name)));
}

export async function insertarLote(filas: PublicacionNueva[]): Promise<Publicacion[]> {
  const { data, error } = await getDB().from(TABLA).insert(filas).select(COLUMNAS);
  if (error || !data) fallo(error, "insertar");
  return (data as unknown[]).map(fila).sort((a, b) => a.id - b.id);
}

export async function leerLote(storeId: number, lote: string): Promise<Publicacion[]> {
  const { data, error } = await getDB().from(TABLA).select(COLUMNAS).eq("store_id", storeId).eq("lote", lote).order("id", { ascending: true }).limit(200);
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
    if (isMissingRelation(error)) return [];
    fallo(error, "recientes");
  }
  return ((data ?? []) as unknown[]).map(fila);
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
  cambios: Partial<Pick<Publicacion, "estado" | "avance" | "video_id" | "image_hash" | "creative_id" | "ad_id" | "error" | "activated_by" | "activated_at">>,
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
