// Publicador de Marketing (15/12/2026): crea anuncios en Meta a partir de los
// videos e imágenes de una carpeta de Drive. Parte PURA: los tipos, qué se
// puede pedir en un lote, cómo se llama cada anuncio, cómo se arma el creativo
// nuevo a partir del anuncio plantilla y cómo se traduce un error de Meta.
//
// Es la tercera escritura de Kairo en Meta y la única que crea anuncios desde
// cero. Reglas que no se negocian (y que estas funciones hacen cumplir):
//   · Un anuncio por archivo; cada anuncio es UN video o UNA imagen.
//   · Todo nace EN PAUSA. Activar es otro clic, de una persona.
//   · Nada es automático: sin cron, sin reintentos solos, sin carpeta vigilada.
//   · Un lote tiene tope, y un conjunto no pasa de los 50 anuncios de Meta.
//
// Lo que habla con Meta está en lib/marketing-publicador-server.ts.
// Pruebas: tests/marketing-publicador.test.ts.
import { sinExtension, type TipoCreativo } from "./drive";

/** Anuncios por lote. Motion pone 50; aquí menos, y siempre en pausa. */
export const LOTE_MAX = 20;
/** Tope de Meta de anuncios por conjunto (sin contar los borrados). */
export const ANUNCIOS_POR_CONJUNTO = 50;
export const NOMBRE_MAX = 200;
/** Opciones de texto por anuncio (Meta admite hasta 5 de cada una al optimizar texto). */
export const TEXTOS_MAX = 10;
export const TEXTO_MAX_CARACTERES = 5000;

export type EstadoPublicacion =
  | "pendiente"
  | "subiendo"
  | "procesando"
  | "creado"
  | "activo"
  | "error"
  | "cancelado";

/** Lo que la persona cambió respecto del anuncio plantilla. Vacío = igual que la plantilla. */
export interface TextosAnuncio {
  cuerpos?: string[];
  titulos?: string[];
  descripciones?: string[];
  /** Solo anuncios a sitio web. */
  enlace?: string;
}

/** Por dónde va la subida por partes de un video. */
export interface AvanceSubida {
  sesion?: string;
  desde?: number;
  hasta?: number;
  /** Cuántas veces se consultó a Meta si ya procesó el video. */
  consultas?: number;
}

/** Un renglón de marketing_publicaciones. */
export interface Publicacion {
  id: number;
  store_id: number;
  lote: string;
  account_id: string;
  campaign_id: string;
  campaign_name: string;
  adset_id: string;
  adset_name: string;
  adset_nuevo: boolean;
  adset_origen: string | null;
  drive_file_id: string;
  drive_file_name: string;
  drive_md5: string | null;
  drive_size: number | null;
  tipo: TipoCreativo;
  plantilla_ad_id: string;
  ad_name: string;
  textos: TextosAnuncio;
  estado: EstadoPublicacion;
  avance: AvanceSubida;
  tomado_hasta: string | null;
  video_id: string | null;
  image_hash: string | null;
  creative_id: string | null;
  ad_id: string | null;
  error: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  activated_by: string | null;
  activated_at: string | null;
}

export type PublicacionNueva = Pick<
  Publicacion,
  | "store_id"
  | "lote"
  | "account_id"
  | "campaign_id"
  | "campaign_name"
  | "adset_id"
  | "adset_name"
  | "adset_nuevo"
  | "adset_origen"
  | "drive_file_id"
  | "drive_file_name"
  | "drive_md5"
  | "drive_size"
  | "tipo"
  | "plantilla_ad_id"
  | "ad_name"
  | "textos"
  | "created_by"
>;

/* ------------------------------------------------------------- Pedido */

export type DestinoPedido =
  /** Anuncios nuevos en un conjunto que ya existe. */
  | { tipo: "conjunto"; adsetId: string }
  /** Un conjunto nuevo dentro de una campaña CBO que ya existe, copiado de `adsetOrigen`. */
  | { tipo: "conjunto_nuevo"; campaignId: string; adsetOrigen: string; nombre: string };

export interface PedidoLote {
  cuenta: string;
  destino: DestinoPedido;
  plantillaAd: string;
  archivos: Array<{ id: string; nombre: string }>;
  textos: TextosAnuncio;
}

const ID_META = /^\d{1,40}$/;
const ID_DRIVE = /^[A-Za-z0-9_-]{10,100}$/;
const idMeta = (valor: unknown): string | null => {
  const texto = typeof valor === "string" ? valor.trim().replace(/^act_/, "") : "";
  return ID_META.test(texto) ? texto : null;
};
const objeto = (valor: unknown): Record<string, unknown> =>
  valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};

/** Quita caracteres de control y espacios repetidos de un nombre. */
export function limpiarNombre(valor: unknown): string {
  return typeof valor === "string"
    ? valor
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, NOMBRE_MAX)
    : "";
}

/** El nombre que se propone para el anuncio: el del archivo, sin extensión. */
export const nombreDeAnuncio = (archivo: string): string => limpiarNombre(sinExtension(archivo));

function listaDeTextos(valor: unknown, campo: string): { lista?: string[]; error?: string } {
  if (valor === undefined) return {};
  if (!Array.isArray(valor)) return { error: `${campo} debe ser una lista de textos.` };
  const lista = valor.map((t) => (typeof t === "string" ? t.trim() : "")).filter(Boolean);
  if (lista.length > TEXTOS_MAX) return { error: `${campo}: como máximo ${TEXTOS_MAX} opciones.` };
  if (lista.some((t) => t.length > TEXTO_MAX_CARACTERES)) return { error: `${campo}: un texto es demasiado largo.` };
  if (new Set(lista).size !== lista.length) return { error: `${campo}: hay opciones repetidas.` };
  return { lista };
}

/** Los textos que mandó la pantalla, ya limpios. Lo que no viene queda como en la plantilla. */
export function validarTextos(valor: unknown): { textos: TextosAnuncio } | { error: string } {
  if (valor === undefined || valor === null) return { textos: {} };
  const crudo = objeto(valor);
  const textos: TextosAnuncio = {};
  for (const [campo, etiqueta] of [
    ["cuerpos", "Textos principales"],
    ["titulos", "Títulos"],
    ["descripciones", "Descripciones"],
  ] as const) {
    const r = listaDeTextos(crudo[campo], etiqueta);
    if (r.error) return { error: r.error };
    if (r.lista) {
      if (campo === "cuerpos" && r.lista.length === 0) return { error: "Hace falta al menos un texto principal." };
      textos[campo] = r.lista;
    }
  }
  if (crudo.enlace !== undefined) {
    const enlace = typeof crudo.enlace === "string" ? crudo.enlace.trim() : "";
    let url: URL | null = null;
    try {
      url = new URL(enlace);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:" || enlace.length > 2000) return { error: "El enlace debe ser una dirección https válida." };
    textos.enlace = enlace;
  }
  return { textos };
}

/** Valida lo que pide la pantalla. Todo se vuelve a comprobar contra Meta y Drive en el servidor. */
export function validarPedido(cuerpo: Record<string, unknown>): { pedido: PedidoLote } | { error: string } {
  const cuenta = idMeta(cuerpo.cuenta);
  const plantillaAd = idMeta(cuerpo.plantillaAd);
  if (!cuenta) return { error: "Falta la cuenta publicitaria." };
  if (!plantillaAd) return { error: "Elige el anuncio que sirve de plantilla." };

  const d = objeto(cuerpo.destino);
  let destino: DestinoPedido;
  if (d.tipo === "conjunto") {
    const adsetId = idMeta(d.adsetId);
    if (!adsetId) return { error: "Elige el conjunto de anuncios de destino." };
    destino = { tipo: "conjunto", adsetId };
  } else if (d.tipo === "conjunto_nuevo") {
    const campaignId = idMeta(d.campaignId);
    const adsetOrigen = idMeta(d.adsetOrigen);
    const nombre = limpiarNombre(d.nombre);
    if (!campaignId) return { error: "Elige la campaña donde va el conjunto nuevo." };
    if (!adsetOrigen) return { error: "Elige el conjunto del que se copia la configuración." };
    if (!nombre) return { error: "Escribe el nombre del conjunto nuevo." };
    destino = { tipo: "conjunto_nuevo", campaignId, adsetOrigen, nombre };
  } else return { error: "Destino no reconocido." };

  if (!Array.isArray(cuerpo.archivos) || cuerpo.archivos.length === 0) return { error: "Elige al menos un archivo." };
  if (cuerpo.archivos.length > LOTE_MAX) return { error: `Un lote admite hasta ${LOTE_MAX} anuncios. Publica el resto en otro lote.` };
  const archivos: PedidoLote["archivos"] = [];
  const vistos = new Set<string>();
  const nombres = new Set<string>();
  for (const crudo of cuerpo.archivos) {
    const a = objeto(crudo);
    const id = typeof a.id === "string" && ID_DRIVE.test(a.id) ? a.id : null;
    const nombre = limpiarNombre(a.nombre);
    if (!id) return { error: "Un archivo no tiene un id de Drive válido." };
    if (!nombre) return { error: "Cada anuncio necesita un nombre." };
    if (vistos.has(id)) return { error: "El mismo archivo está dos veces en el lote." };
    if (nombres.has(nombre.toLowerCase())) return { error: `Dos anuncios se llaman «${nombre}». Cambia uno.` };
    vistos.add(id);
    nombres.add(nombre.toLowerCase());
    archivos.push({ id, nombre });
  }

  const textos = validarTextos(cuerpo.textos);
  if ("error" in textos) return textos;
  return { pedido: { cuenta, destino, plantillaAd, archivos, textos: textos.textos } };
}

/** ¿Caben `nuevos` anuncios en un conjunto que ya tiene `actuales`? */
export function cabenEnConjunto(actuales: number, nuevos: number): { ok: boolean; libres: number } {
  const libres = Math.max(0, ANUNCIOS_POR_CONJUNTO - actuales);
  return { ok: nuevos <= libres, libres };
}
