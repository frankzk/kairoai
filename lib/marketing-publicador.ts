// Publicador de Marketing (15/12/2026): crea anuncios en Meta a partir de los
// videos e imágenes de una carpeta de Drive. Parte PURA: los tipos, qué se
// puede pedir en un lote, cómo se llama cada anuncio, cómo se arma el creativo
// nuevo a partir del anuncio plantilla y cómo se traduce un error de Meta.
//
// Es la tercera escritura de Kairo en Meta y la única que crea anuncios desde
// cero. Reglas que no se negocian (y que estas funciones hacen cumplir):
//   · Un anuncio por archivo; cada anuncio es UN video o UNA imagen.
//   · Todo nace EN PAUSA. Activar es otro clic, de una persona.
//   · Un lote lo pide una persona (o un asistente con permiso de publicar) y lo
//     avanza el servidor (lib/marketing-publicador-cola.ts, 30/12/2026). No hay
//     carpeta vigilada: nadie sube nada que no se haya pedido.
//   · Un lote tiene tope, y un conjunto no pasa de los 50 anuncios de Meta.
//   · Un conjunto nuevo lleva presupuesto propio solo si la campaña es ABO.
//
// Lo que habla con Meta está en lib/marketing-publicador-server.ts.
// Pruebas: tests/marketing-publicador.test.ts.
import { sinExtension, type TipoCreativo } from "./drive";

/** Anuncios por lote desde la pantalla. Motion pone 50; aquí menos, y siempre en pausa. */
export const LOTE_MAX = 20;
/** Anuncios por lote desde el servidor (conector MCP): se reparten en conjuntos de hasta 50. */
export const LOTE_MAX_SERVIDOR = 200;
/**
 * Ritmo preventivo: como mucho tantas creaciones (conjuntos, creativos y
 * anuncios) por cuenta publicitaria en una ventana móvil de cinco minutos.
 */
export const CREACIONES_MAX = 25;
export const VENTANA_CREACIONES_SEG = 300;
export type TipoCreacion = "conjunto" | "creativo" | "anuncio";
/** Tope de Meta de anuncios por conjunto (sin contar los borrados). */
export const ANUNCIOS_POR_CONJUNTO = 50;
export const NOMBRE_MAX = 200;
/**
 * Opciones de texto por anuncio: Meta admite hasta 5 textos principales, 5
 * títulos y 5 descripciones. Con más, la API a veces crea el anuncio igual,
 * pero Ads Manager ya no deja editarlo («Demasiados activos del mismo tipo»).
 */
export const TEXTOS_MAX = 5;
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
  /** null = el conjunto nuevo del lote todavía no existe en Meta (ver `conjunto_id`). */
  adset_id: string | null;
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
  /** El renglón de marketing_publicador_conjuntos, si el lote pidió conjuntos nuevos. */
  conjunto_id: number | null;
  /** true = lo avanza el servidor (cron marketing-publicador). */
  en_cola: boolean;
  /** Un solo texto y sin mejoras de Advantage+. */
  simple: boolean;
  /** Fallos pasajeros seguidos. */
  intentos: number;
  siguiente_intento: string | null;
}

/** Un conjunto nuevo que pidió un lote (marketing_publicador_conjuntos). */
export interface ConjuntoPorCrear {
  id: number;
  store_id: number;
  lote: string;
  account_id: string;
  campaign_id: string;
  adset_origen: string;
  adset_origen_nombre: string;
  nombre: string;
  /** En la unidad mínima de la moneda de la cuenta. null = campaña CBO. */
  daily_budget: number | null;
  destino: string;
  whatsapp: string | null;
  adset_id: string | null;
  /** copiado = ya existe en Meta y le falta el nombre o el presupuesto. */
  estado: "pendiente" | "copiado" | "listo" | "error";
  intentado_en: string | null;
  error: string | null;
  aviso: string | null;
}
export type ConjuntoNuevo = Pick<
  ConjuntoPorCrear,
  "lote" | "account_id" | "campaign_id" | "adset_origen" | "adset_origen_nombre" | "nombre" | "daily_budget" | "destino" | "whatsapp"
>;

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
> & {
  /** La posición de su conjunto nuevo en la lista de conjuntos del lote. */
  conjunto: number | null;
};

/* ------------------------------------------------------------- Pedido */

export type DestinoPedido =
  /** Anuncios nuevos en un conjunto que ya existe. */
  | { tipo: "conjunto"; adsetId: string }
  /**
   * Un conjunto nuevo dentro de una campaña que ya existe, copiado de
   * `adsetOrigen`. `presupuesto` es el diario del conjunto, en la unidad mínima
   * de la moneda de la cuenta: obligatorio en una campaña ABO y prohibido en
   * una CBO (se comprueba al leer la campaña). Si el original es de mensajes a
   * WhatsApp, `whatsapp` es el número al que llegan los chats (solo dígitos);
   * sin él, el del original.
   */
  | { tipo: "conjunto_nuevo"; campaignId: string; adsetOrigen: string; nombre: string; whatsapp?: string; presupuesto?: number };

export interface PedidoLote {
  cuenta: string;
  destino: DestinoPedido;
  plantillaAd: string;
  /** `nombre` vacío = el del archivo en Drive. */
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

/**
 * Valida lo que pide la pantalla o el conector (que admite más archivos y no
 * manda nombres: salen de Drive). Todo se vuelve a comprobar contra Meta y
 * Drive en el servidor.
 */
export function validarPedido(cuerpo: Record<string, unknown>, { maximo = LOTE_MAX, sinNombres = false }: { maximo?: number; sinNombres?: boolean } = {}): { pedido: PedidoLote } | { error: string } {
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
    if (d.whatsapp !== undefined && d.whatsapp !== null && d.whatsapp !== "") {
      const whatsapp = numeroWhatsapp(d.whatsapp);
      if (!whatsapp) return { error: "El número de WhatsApp no es válido." };
      destino.whatsapp = whatsapp;
    }
    if (d.presupuesto !== undefined && d.presupuesto !== null && d.presupuesto !== "") {
      const presupuesto = presupuestoMinimo(d.presupuesto);
      if (presupuesto == null) return { error: PRESUPUESTO_INVALIDO };
      destino.presupuesto = presupuesto;
    }
  } else return { error: "Destino no reconocido." };

  if (!Array.isArray(cuerpo.archivos) || cuerpo.archivos.length === 0) return { error: "Elige al menos un archivo." };
  if (cuerpo.archivos.length > maximo) return { error: `Un lote admite hasta ${maximo} anuncios. Publica el resto en otro lote.` };
  const archivos: PedidoLote["archivos"] = [];
  const vistos = new Set<string>();
  const nombres = new Set<string>();
  for (const crudo of cuerpo.archivos) {
    const a = objeto(crudo);
    const id = typeof a.id === "string" && ID_DRIVE.test(a.id) ? a.id : null;
    const nombre = limpiarNombre(a.nombre);
    if (!id) return { error: "Un archivo no tiene un id de Drive válido." };
    if (!nombre && !sinNombres) return { error: "Cada anuncio necesita un nombre." };
    if (vistos.has(id)) return { error: "El mismo archivo está dos veces en el lote." };
    if (nombre && nombres.has(nombre.toLowerCase())) return { error: `Dos anuncios se llaman «${nombre}». Cambia uno.` };
    vistos.add(id);
    nombres.add(nombre.toLowerCase());
    archivos.push({ id, nombre });
  }

  const textos = validarTextos(cuerpo.textos);
  if ("error" in textos) return textos;
  return { pedido: { cuenta, destino, plantillaAd, archivos, textos: textos.textos } };
}

/* ------------------------------------------------ Presupuesto del conjunto */

export const PRESUPUESTO_INVALIDO =
  "El presupuesto diario debe ser un número entero mayor a 0, en la unidad mínima de la moneda de la cuenta (en USD, centavos: 1500 son USD 15,00).";

/** Un monto en la unidad mínima de la moneda, o null si no lo es. */
function presupuestoMinimo(valor: unknown): number | null {
  const n = typeof valor === "number" ? valor : typeof valor === "string" && /^\d{1,12}$/.test(valor.trim()) ? Number(valor) : NaN;
  return Number.isSafeInteger(n) && n > 0 && n < 1e12 ? n : null;
}

/** Monedas que Meta maneja sin centavos (tabla «currencies» de la Marketing API, 30/12/2026). */
const SIN_CENTAVOS = new Set(["CLP", "COP", "CRC", "HUF", "IDR", "ISK", "JPY", "KRW", "PYG", "TWD", "VND"]);
/** Cuántas unidades mínimas tiene una unidad de la moneda: 100 en USD, 1 en CRC. */
export const factorDeMoneda = (moneda: string | null | undefined): number => (SIN_CENTAVOS.has((moneda ?? "").toUpperCase()) ? 1 : 100);

/** 1500 en USD → «USD 15,00»; 5000 en CRC → «CRC 5.000». */
export function presupuestoEnTexto(minimo: number, moneda: string | null | undefined): string {
  const factor = factorDeMoneda(moneda);
  const entero = String(Math.floor(minimo / factor)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${moneda ? `${moneda} ` : ""}${entero}${factor === 100 ? `,${String(minimo % 100).padStart(2, "0")}` : ""}`;
}

/** Lo que la persona escribe («15», «15,50») en unidades de la moneda → unidad mínima, o null. */
export function presupuestoDeTexto(texto: string, moneda: string | null | undefined): number | null {
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(texto.trim());
  if (!m) return null;
  const factor = factorDeMoneda(moneda);
  if (factor === 1) return m[2] ? null : presupuestoMinimo(Number(m[1]));
  return presupuestoMinimo(Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")));
}

/**
 * ¿El presupuesto pedido va con la campaña? ABO (el presupuesto está en los
 * conjuntos): obligatorio y no menor al mínimo de la cuenta. CBO: prohibido.
 * null = está bien.
 */
export function problemaDePresupuesto(datos: {
  cbo: boolean;
  presupuesto: number | undefined;
  /** Mínimo diario de la cuenta en Meta (unidad mínima); null si no lo dijo. */
  minimo: number | null;
  moneda: string | null;
}): string | null {
  const { cbo, presupuesto, minimo, moneda } = datos;
  if (cbo)
    return presupuesto === undefined
      ? null
      : "Esa campaña tiene el presupuesto en la campaña (CBO): un conjunto nuevo ahí no lleva presupuesto propio.";
  if (presupuesto === undefined)
    return "Esa campaña tiene el presupuesto en los conjuntos (ABO): falta el presupuesto diario del conjunto nuevo.";
  // Sin dato de Meta, al menos una unidad de la moneda.
  const piso = Math.max(minimo ?? 0, factorDeMoneda(moneda));
  return presupuesto < piso ? `El presupuesto diario mínimo de esta cuenta es ${presupuestoEnTexto(piso, moneda)}; pediste ${presupuestoEnTexto(presupuesto, moneda)}.` : null;
}

/* ---------------------------------------------------- Lotes grandes */

/**
 * Los conjuntos nuevos de un lote: uno por cada 50 archivos (el tope de Meta).
 * Con uno solo queda el nombre pedido; con varios, «Nombre 1/4», «Nombre 2/4»…
 */
export function conjuntosDelLote(nombre: string, archivos: number): string[] {
  const cuantos = Math.max(1, Math.ceil(archivos / ANUNCIOS_POR_CONJUNTO));
  if (cuantos === 1) return [nombre];
  return Array.from({ length: cuantos }, (_, i) => {
    const marca = ` ${i + 1}/${cuantos}`;
    return `${nombre.slice(0, NOMBRE_MAX - marca.length).trimEnd()}${marca}`;
  });
}

/** Nombres sin repetir para un lote: «Video», «Video (2)». */
export function nombresUnicos(nombres: string[]): string[] {
  const usados = new Set<string>();
  return nombres.map((nombre) => {
    let final = nombre;
    for (let i = 2; usados.has(final.toLowerCase()); i++) {
      const marca = ` (${i})`;
      final = `${nombre.slice(0, NOMBRE_MAX - marca.length)}${marca}`;
    }
    usados.add(final.toLowerCase());
    return final;
  });
}

/** Con `n` creaciones por hacer, los minutos que pide como mínimo el ritmo por cuenta. */
export const minutosAlRitmo = (n: number): number => (n <= 0 ? 0 : Math.floor((n - 1) / CREACIONES_MAX) * (VENTANA_CREACIONES_SEG / 60));
export const minutosAlRitmoTexto = (n: number): string =>
  `Hasta ${CREACIONES_MAX} creaciones en Meta cada ${VENTANA_CREACIONES_SEG / 60} minutos por cuenta: este lote necesita ${n} y tarda al menos ${Math.max(1, minutosAlRitmo(n))} min, más lo que demore subir los archivos.`;

/** Cuántas veces se pregunta por un video en proceso antes de rendirse (más de una hora). */
export const CONSULTAS_MAX = 90;
/** Un fallo pasajero (red, Meta o Drive caídos) se reintenta solo hasta tantas veces. */
export const INTENTOS_MAX = 5;
/** Segundos antes del intento siguiente: 1, 2, 5, 10 y 20 minutos. */
export const esperaDeReintento = (intentos: number): number => [60, 120, 300, 600, 1200][Math.max(0, Math.min(intentos, INTENTOS_MAX) - 1)];

/* ------------------------------------------------ WhatsApp del conjunto */

/** Un número de WhatsApp al que pueden llegar los chats de un conjunto de mensajes. */
export interface NumeroWhatsapp {
  /** Solo dígitos, con el código del país: 51918201844. */
  numero: string;
  /** Como se llama en iComfly; vacío si Kairo no lo conoce. */
  nombre: string;
  /** El número principal de la tienda en iComfly. */
  principal?: boolean;
}

/**
 * Los números de WhatsApp de cada tienda que la página de Meta deja elegir en
 * un anuncio y que reciben los chats en iComfly. Kairo no lee iComfly en vivo:
 * es una copia hecha a mano el 17/12/2026 (números de iComfly y selector del
 * Administrador de anuncios). Si cambia el número principal en iComfly, se
 * cambia aquí.
 *
 * Mireva Honduras: fuera quedan +504 8962-9422 (Meta lo bloqueó),
 * +51 912 777 754 (no está en iComfly) y «Mireva Apera» y «Mireva Historias»
 * (están en iComfly pero no conectados a la página en Meta).
 */
export const NUMEROS_WHATSAPP: Partial<Record<string, NumeroWhatsapp[]>> = {
  "mireva-hn": [
    { numero: "51918201844", nombre: "Mireva", principal: true },
    { numero: "50433773645", nombre: "Mireva Satya" },
  ],
};

/** El número en dígitos (con el código del país), o null si no parece un número de WhatsApp. */
export function numeroWhatsapp(valor: unknown): string | null {
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const digitos = String(valor).replace(/[\s()+.-]/g, "");
  return /^[1-9]\d{7,14}$/.test(digitos) ? digitos : null;
}

/**
 * +51 918 201 844, +504 3377-3645, +1 555-754-9381; si no conoce el país,
 * +dígitos. Con espacios y guiones que no parten la línea: el número no se
 * corta en dos renglones.
 */
export function formatoWhatsapp(numero: string): string {
  const e = "\u00a0";
  const g = "\u2011";
  const centroamerica = /^(50[2-7])(\d{4})(\d{4})$/.exec(numero);
  if (centroamerica) return `+${centroamerica[1]}${e}${centroamerica[2]}${g}${centroamerica[3]}`;
  const peru = /^(51)(\d{3})(\d{3})(\d{3})$/.exec(numero);
  if (peru) return `+${peru[1]}${e}${peru[2]}${e}${peru[3]}${e}${peru[4]}`;
  const norteamerica = /^(1)(\d{3})(\d{3})(\d{4})$/.exec(numero);
  if (norteamerica) return `+1${e}${norteamerica[2]}${g}${norteamerica[3]}${g}${norteamerica[4]}`;
  return `+${numero}`;
}

/** «Mireva Satya · +504 3377-3645», o solo el número si Kairo no sabe cómo se llama. */
export const etiquetaWhatsapp = (n: Pick<NumeroWhatsapp, "numero" | "nombre">): string =>
  n.nombre ? `${n.nombre} · ${formatoWhatsapp(n.numero)}` : formatoWhatsapp(n.numero);

/**
 * Los números que se ofrecen para un conjunto nuevo: los conocidos de la
 * tienda y, después, los que ya usan los conjuntos de la campaña.
 */
export function opcionesDeWhatsapp(store: string, enUso: Array<string | null | undefined>): NumeroWhatsapp[] {
  const lista = [...(NUMEROS_WHATSAPP[store] ?? [])];
  for (const valor of enUso) {
    const numero = numeroWhatsapp(valor);
    if (numero && !lista.some((n) => n.numero === numero)) lista.push({ numero, nombre: "" });
  }
  return lista;
}

/** El número que se propone: el principal de la tienda en iComfly; si Kairo no lo conoce, el del conjunto copiado. */
export const whatsappPorOmision = (store: string, delOrigen: string | null | undefined): string | null =>
  NUMEROS_WHATSAPP[store]?.find((n) => n.principal)?.numero ?? numeroWhatsapp(delOrigen);

const EVENTOS_ATRIBUCION: Record<string, string> = {
  CLICK_THROUGH: "por clic",
  VIEW_THROUGH: "por visualización",
  ENGAGED_VIDEO_VIEW: "por visualización de video con interacción",
};

/** «7 días por clic y 1 día por visualización», de la `attribution_spec` de Meta (null si no hay). */
export function textoDeAtribucion(spec: unknown): string | null {
  const partes = (Array.isArray(spec) ? spec : [])
    .map((v) => objeto(v))
    .map((v) => {
      const dias = Number(v.window_days);
      if (!Number.isInteger(dias) || dias <= 0) return null;
      const evento = typeof v.event_type === "string" ? (EVENTOS_ATRIBUCION[v.event_type] ?? v.event_type.toLowerCase()) : "";
      return `${dias} ${dias === 1 ? "día" : "días"}${evento ? ` ${evento}` : ""}`;
    })
    .filter((p): p is string => Boolean(p));
  if (!partes.length) return null;
  return partes.length === 1 ? partes[0] : `${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}`;
}

/** ¿Caben `nuevos` anuncios en un conjunto que ya tiene `actuales`? */
export function cabenEnConjunto(actuales: number, nuevos: number): { ok: boolean; libres: number } {
  const libres = Math.max(0, ANUNCIOS_POR_CONJUNTO - actuales);
  return { ok: nuevos <= libres, libres };
}

/* ----------------------------------------------------- Anuncio plantilla */

type Json = Record<string, unknown>;
const texto = (valor: unknown): string => (typeof valor === "string" ? valor.trim() : "");
const lista = (valor: unknown): unknown[] => (Array.isArray(valor) ? valor : []);
const textosDe = (valor: unknown): string[] =>
  lista(valor)
    .map((t) => texto(objeto(t).text))
    .filter(Boolean);
/**
 * Los textos de una lista de la plantilla, sin repetidos y solo los
 * `TEXTOS_MAX` primeros: la API de Meta devuelve a veces más de los que admite
 * (los que escribió la persona van primero; después, variaciones que agrega Meta).
 */
function primerosTextos(valor: unknown): { textos: string[]; deMas: number } {
  const unicos = Array.from(new Set(textosDe(valor)));
  return { textos: unicos.slice(0, TEXTOS_MAX), deMas: Math.max(0, unicos.length - TEXTOS_MAX) };
}

export interface Boton {
  type: string;
  value: Json;
}

/** Lo que se copia de un anuncio que ya existe. Nunca su video ni su imagen. */
export interface PlantillaCreativo {
  adId: string;
  adName: string;
  creativeId: string;
  tipo: TipoCreativo;
  pageId: string;
  instagramUserId: string | null;
  boton: Boton | null;
  /** A dónde lleva: el sitio (web) o el enlace de WhatsApp. */
  enlace: string | null;
  destino: "whatsapp" | "web" | "otro";
  cuerpos: string[];
  titulos: string[];
  descripciones: string[];
  /** El anuncio guarda varias opciones de texto (como las arma Ads Manager). */
  variosTextos: boolean;
  /**
   * Cuántas opciones de cada tipo traía la plantilla por encima de `TEXTOS_MAX`
   * y no se copian. `null` cuando no sobró ninguna.
   */
  textosDeMas: { cuerpos: number; titulos: number; descripciones: number } | null;
  urlTags: string | null;
  /** Mejoras de Advantage+ creative tal como están en la plantilla. */
  mejoras: Record<string, { enroll_status: string }> | null;
  /**
   * Dominio de conversión del anuncio plantilla. Meta lo exige en el anuncio
   * cuando la campaña comparte datos con un píxel (compras en el sitio).
   */
  dominioConversion: string | null;
  /**
   * El mensaje de bienvenida del chat (el saludo o el texto prellenado de un
   * anuncio a WhatsApp o Messenger), tal como lo guarda Meta. Se copia igual.
   */
  bienvenida: string | null;
  /** El enlace que se muestra bajo la imagen (`caption` de `link_data`). */
  enlaceVisible: string | null;
  miniatura: string | null;
}

/** Lo que la pantalla muestra de un archivo ya publicado: cuántas veces y la última. */
export interface PublicadoEnCarpeta {
  veces: number;
  ultimo: { fecha: string; anuncio: string; conjunto: string };
}

/**
 * Marca como publicados los archivos de la carpeta con un anuncio en
 * `publicaciones` que la lectura de la carpeta todavía no trae: la carpeta se
 * lee al abrirla y lo publicado después no aparece hasta volver a leerla.
 * Cuenta como `publicadosPorMd5`: en curso, creado o activo; con error o
 * cancelado, no. Si la carpeta ya trae ese anuncio, o uno más nuevo, el
 * archivo queda como vino (sin contarlo dos veces).
 */
export function marcarPublicados<C extends { id: string; publicado: PublicadoEnCarpeta | null }>(
  creativos: C[],
  publicaciones: Array<{ archivo: { id: string }; anuncio: string; conjunto: { nombre: string }; estado: string; creado: string }>,
): C[] {
  const ultimos = new Map<string, PublicadoEnCarpeta["ultimo"]>();
  for (const p of publicaciones) {
    if (p.estado === "error" || p.estado === "cancelado" || !Number.isFinite(Date.parse(p.creado))) continue;
    const previo = ultimos.get(p.archivo.id);
    if (!previo || Date.parse(p.creado) > Date.parse(previo.fecha))
      ultimos.set(p.archivo.id, { fecha: p.creado, anuncio: p.anuncio, conjunto: p.conjunto.nombre });
  }
  if (!ultimos.size) return creativos;
  return creativos.map((c) => {
    const aqui = ultimos.get(c.id);
    if (!aqui || (c.publicado && Date.parse(c.publicado.ultimo.fecha) >= Date.parse(aqui.fecha))) return c;
    return { ...c, publicado: { veces: (c.publicado?.veces ?? 0) + 1, ultimo: aqui } };
  });
}

/**
 * `standard_enhancements` quedó obsoleta en la v22 de la API: cada mejora se
 * declara por separado. Si se reenvía, Meta puede rechazar el creativo.
 */
const MEJORAS_OBSOLETAS = new Set(["standard_enhancements"]);

/**
 * Mejoras que Meta solo acepta en anuncios con catálogo, y el Publicador no
 * usa catálogos. El Administrador de anuncios las deja activadas en la
 * plantilla, pero al crear el creativo por la API Meta lo rechaza
 * (16/12/2026: «generación de fondos de imágenes», código 100, subcódigo 3858293).
 */
const MEJORAS_DE_CATALOGO = new Set(["image_background_gen"]);

/**
 * Lee un anuncio de Meta (con su `creative`) como plantilla. Devuelve el
 * motivo cuando no sirve: carrusel, catálogo, creatividad dinámica o flexible
 * (varios videos o imágenes en un mismo anuncio), o sin página.
 */
export function plantillaDeAnuncio(fila: unknown): { plantilla: PlantillaCreativo } | { error: string } {
  const ad = objeto(fila);
  const creativo = objeto(ad.creative);
  const adId = idMeta(ad.id);
  const creativeId = idMeta(creativo.id);
  if (!adId || !creativeId) return { error: "El anuncio no tiene creativo." };
  const historia = objeto(creativo.object_story_spec);
  const pageId = idMeta(historia.page_id);
  if (!pageId)
    return { error: "Este anuncio usa una publicación ya existente o un catálogo: no sirve de plantilla. Elige otro." };
  const video = objeto(historia.video_data);
  const enlaceDatos = objeto(historia.link_data);
  const esVideo = Object.keys(video).length > 0;
  const esImagen = Object.keys(enlaceDatos).length > 0;
  if (!esVideo && !esImagen) return { error: "Este anuncio no es de un video ni de una imagen: no sirve de plantilla." };
  if (lista(enlaceDatos.child_attachments).length) return { error: "Este anuncio es un carrusel: no sirve de plantilla." };

  const feed = objeto(creativo.asset_feed_spec);
  if (lista(feed.videos).length > 1 || lista(feed.images).length > 1 || lista(feed.asset_customization_rules).length)
    return { error: "Este anuncio combina varios videos o imágenes: no sirve de plantilla. Elige uno de un solo creativo." };

  const datos = esVideo ? video : enlaceDatos;
  const botonCrudo = objeto(datos.call_to_action);
  const boton: Boton | null = texto(botonCrudo.type) ? { type: texto(botonCrudo.type), value: objeto(botonCrudo.value) } : null;
  const enlace = texto(enlaceDatos.link) || texto(boton?.value.link) || null;
  if (!boton && !enlace) return { error: "Este anuncio no tiene botón ni enlace: no sirve de plantilla." };

  const cuerposFeed = primerosTextos(feed.bodies);
  const titulosFeed = primerosTextos(feed.titles);
  const descripcionesFeed = primerosTextos(feed.descriptions);
  const deMas = { cuerpos: cuerposFeed.deMas, titulos: titulosFeed.deMas, descripciones: descripcionesFeed.deMas };
  const uno = (valor: unknown) => (texto(valor) ? [texto(valor)] : []);

  const mejorasCrudas = objeto(objeto(creativo.degrees_of_freedom_spec).creative_features_spec);
  const mejoras: Record<string, { enroll_status: string }> = {};
  for (const [nombre, valor] of Object.entries(mejorasCrudas)) {
    const estado = texto(objeto(valor).enroll_status);
    if (!MEJORAS_OBSOLETAS.has(nombre) && !MEJORAS_DE_CATALOGO.has(nombre) && /^[a-z0-9_]{1,80}$/.test(nombre) && (estado === "OPT_IN" || estado === "OPT_OUT"))
      mejoras[nombre] = { enroll_status: estado };
  }

  const esWhatsapp = boton?.type === "WHATSAPP_MESSAGE" || /(^|\/\/)(api\.whatsapp\.com|wa\.me)\b/.test(enlace ?? "");
  return {
    plantilla: {
      adId,
      adName: texto(ad.name),
      creativeId,
      tipo: esVideo ? "video" : "imagen",
      pageId,
      instagramUserId: idMeta(historia.instagram_user_id) ?? idMeta(historia.instagram_actor_id),
      boton,
      enlace,
      destino: esWhatsapp ? "whatsapp" : /^https:\/\//.test(enlace ?? "") ? "web" : "otro",
      cuerpos: cuerposFeed.textos.length ? cuerposFeed.textos : uno(datos.message),
      titulos: titulosFeed.textos.length ? titulosFeed.textos : uno(esVideo ? datos.title : datos.name),
      descripciones: descripcionesFeed.textos.length ? descripcionesFeed.textos : uno(esVideo ? datos.link_description : datos.description),
      variosTextos: cuerposFeed.textos.length + titulosFeed.textos.length + descripcionesFeed.textos.length > 0,
      textosDeMas: deMas.cuerpos + deMas.titulos + deMas.descripciones > 0 ? deMas : null,
      urlTags: texto(creativo.url_tags) || null,
      mejoras: Object.keys(mejoras).length ? mejoras : null,
      dominioConversion: /^[a-z0-9.-]{3,200}$/i.test(texto(ad.conversion_domain)) ? texto(ad.conversion_domain) : null,
      bienvenida: bienvenidaDe(datos.page_welcome_message),
      enlaceVisible: !esVideo && texto(enlaceDatos.caption).length <= 300 ? texto(enlaceDatos.caption) || null : null,
      miniatura: texto(creativo.thumbnail_url) || null,
    },
  };
}

/** Meta lo devuelve como texto (JSON) o ya como objeto: se guarda como texto. */
function bienvenidaDe(valor: unknown): string | null {
  const crudo = typeof valor === "string" ? valor.trim() : valor && typeof valor === "object" ? JSON.stringify(valor) : "";
  return crudo && crudo !== "{}" && crudo.length <= 8000 ? crudo : null;
}

export type MedioNuevo =
  /** `miniaturaHash`: la portada del video, ya subida a la cuenta como imagen. */
  | { tipo: "video"; videoId: string; miniaturaHash: string }
  | { tipo: "imagen"; imageHash: string };

/**
 * Los parámetros de `POST /act_X/adcreatives` para el anuncio nuevo: lo de la
 * plantilla (página, Instagram, botón, enlace, textos, UTM) con el video o la
 * imagen nuevos.
 *
 * `simple` = un solo texto y sin mejoras de Advantage+: es la forma más básica
 * que acepta la API, para reintentar cuando Meta rechaza la forma completa.
 */
export function creativoNuevo(
  plantilla: PlantillaCreativo,
  medio: MedioNuevo,
  opciones: { nombre: string; textos?: TextosAnuncio; simple?: boolean },
): Record<string, string> {
  const textos = opciones.textos ?? {};
  // Nunca más de los que admite Meta, aunque vengan de un lote armado antes del tope.
  const cuerpos = (textos.cuerpos ?? plantilla.cuerpos).slice(0, TEXTOS_MAX);
  const titulos = (textos.titulos ?? plantilla.titulos).slice(0, TEXTOS_MAX);
  const descripciones = (textos.descripciones ?? plantilla.descripciones).slice(0, TEXTOS_MAX);
  // El enlace solo se cambia en anuncios a sitio web: el de WhatsApp es fijo.
  const enlace = plantilla.destino === "web" && textos.enlace ? textos.enlace : plantilla.enlace;
  const boton: Boton | null = plantilla.boton
    ? {
        type: plantilla.boton.type,
        value: plantilla.destino === "web" && enlace ? { ...plantilla.boton.value, link: enlace } : { ...plantilla.boton.value },
      }
    : null;
  const varios =
    !opciones.simple && (plantilla.variosTextos || cuerpos.length > 1 || titulos.length > 1 || descripciones.length > 1);

  const comunes = {
    ...(boton ? { call_to_action: boton } : {}),
    ...(plantilla.bienvenida ? { page_welcome_message: plantilla.bienvenida } : {}),
  };
  const historia: Json = {
    page_id: plantilla.pageId,
    ...(plantilla.instagramUserId ? { instagram_user_id: plantilla.instagramUserId } : {}),
  };
  if (medio.tipo === "video") {
    historia.video_data = {
      video_id: medio.videoId,
      image_hash: medio.miniaturaHash,
      ...comunes,
      ...(varios
        ? {}
        : {
            ...(cuerpos[0] ? { message: cuerpos[0] } : {}),
            ...(titulos[0] ? { title: titulos[0] } : {}),
            ...(descripciones[0] ? { link_description: descripciones[0] } : {}),
          }),
    };
  } else {
    historia.link_data = {
      image_hash: medio.imageHash,
      ...(enlace ? { link: enlace } : {}),
      // El enlace visible es del sitio de la plantilla: si se cambió el enlace, no se arrastra.
      ...(plantilla.enlaceVisible && enlace === plantilla.enlace ? { caption: plantilla.enlaceVisible } : {}),
      ...comunes,
      ...(varios
        ? {}
        : {
            ...(cuerpos[0] ? { message: cuerpos[0] } : {}),
            ...(titulos[0] ? { name: titulos[0] } : {}),
            ...(descripciones[0] ? { description: descripciones[0] } : {}),
          }),
    };
  }

  const parametros: Record<string, string> = {
    name: limpiarNombre(opciones.nombre),
    object_story_spec: JSON.stringify(historia),
  };
  if (varios) {
    const enLista = (valores: string[]) => valores.map((text) => ({ text }));
    parametros.asset_feed_spec = JSON.stringify({
      ...(cuerpos.length ? { bodies: enLista(cuerpos) } : {}),
      ...(titulos.length ? { titles: enLista(titulos) } : {}),
      ...(descripciones.length ? { descriptions: enLista(descripciones) } : {}),
      optimization_type: "DEGREES_OF_FREEDOM",
    });
  }
  if (!opciones.simple && plantilla.mejoras)
    parametros.degrees_of_freedom_spec = JSON.stringify({ creative_features_spec: plantilla.mejoras });
  if (plantilla.urlTags) parametros.url_tags = plantilla.urlTags;
  return parametros;
}

/**
 * Las formas de la plantilla que se prueban, en orden, cuando Meta rechaza las
 * mejoras de Advantage+ que trae: primero todas; después solo las que la
 * plantilla apaga (activar una que pide algo que el anuncio no tiene es lo que
 * Meta rechaza; apagarla no); al final, sin ninguna. Los textos van en todas.
 */
export function formasDeMejoras(plantilla: PlantillaCreativo): PlantillaCreativo[] {
  const mejoras = plantilla.mejoras;
  if (!mejoras) return [plantilla];
  const apagadas = Object.fromEntries(Object.entries(mejoras).filter(([, valor]) => valor.enroll_status === "OPT_OUT"));
  const cuantas = Object.keys(apagadas).length;
  return [
    plantilla,
    ...(cuantas && cuantas < Object.keys(mejoras).length ? [{ ...plantilla, mejoras: apagadas }] : []),
    { ...plantilla, mejoras: null },
  ];
}

/* ------------------------------------------------------- Errores de Meta */

export type FalloPublicador =
  | "token"
  | "permiso"
  | "limite"
  /** Meta retuvo la cuenta por muchas creaciones seguidas y pide autenticarla (31 / 3858385). */
  | "autenticar"
  /** El ritmo propio de Kairo: esta cuenta ya llegó a CREACIONES_MAX en la ventana. */
  | "ritmo"
  | "temporal"
  | "rechazado";

/** Hay que esperar; el anuncio no tiene ningún error y no se le cuenta como intento. */
export const esFreno = (fallo: string): boolean => fallo === "limite" || fallo === "autenticar" || fallo === "ritmo";

/**
 * Cuánto se pausa la cuenta tras 31 / 3858385. Se duplica en cada retención
 * seguida, hasta 4 horas (publicador_pausar_cuenta en la base).
 */
export const ESPERA_AUTENTICAR_SEG = 30 * 60;
export const CODIGO_AUTENTICAR = 31;
export const SUBCODIGO_AUTENTICAR = 3858385;

const TEXTO_FALLO: Record<FalloPublicador, string> = {
  token: "El token de Meta de esta tienda venció o no es válido.",
  permiso: "El token de Meta no tiene permiso para esto en esa cuenta o página.",
  limite: "Meta está limitando las solicitudes de esta cuenta. Espera unos minutos antes de seguir.",
  autenticar:
    "Meta retuvo esta cuenta publicitaria y pide autenticarla: suele pasar tras muchas creaciones seguidas. " +
    "Entra al Administrador de anuncios con la cuenta de Facebook que la administra y completa el aviso «Autentica tu cuenta».",
  ritmo: "Kairo espera un momento para no crear demasiados anuncios seguidos en esta cuenta.",
  temporal: "Meta no respondió a tiempo. No se sabe si lo creó: revisa antes de reintentar.",
  rechazado: "Meta rechazó la solicitud.",
};

/** Lo que Meta escribe para la persona en un error (título y explicación), acotado. */
const paraPersona = (valor: unknown): string =>
  typeof valor === "string"
    ? valor
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 220)
    : "";

/**
 * Traduce un error del Graph. Para un rechazo se muestra el título y la
 * explicación que Meta escribe PARA la persona (`error_user_title` y
 * `error_user_msg`): sin eso no se sabe qué corregir. El mensaje técnico
 * (`message`) no se muestra nunca: va solo al registro del servidor.
 */
export function falloDeMeta(error: {
  http: number;
  code?: number | null;
  subcode?: number | null;
  transient?: boolean;
  userTitle?: unknown;
  userMsg?: unknown;
}): { fallo: FalloPublicador; texto: string } {
  const { http, code } = error;
  const fallo: FalloPublicador =
    // Antes que todo: llega con http 400 y, a veces, marcado como pasajero.
    code === CODIGO_AUTENTICAR || error.subcode === SUBCODIGO_AUTENTICAR
      ? "autenticar"
      : code === 190 || http === 401
      ? "token"
      : code === 10 || code === 3 || code === 294 || (code != null && code >= 200 && code <= 299) || http === 403
        ? "permiso"
        : code === 4 || code === 17 || code === 32 || code === 613 || (code != null && code >= 80000 && code <= 80014) || http === 429
          ? "limite"
          : error.transient || code === 1 || code === 2 || http === 0 || http >= 500
            ? "temporal"
            : "rechazado";
  if (fallo !== "rechazado") return { fallo, texto: TEXTO_FALLO[fallo] };
  const detalle = [paraPersona(error.userTitle), paraPersona(error.userMsg)].filter(Boolean).join(": ");
  return { fallo, texto: detalle ? `Meta rechazó la solicitud. ${detalle}` : TEXTO_FALLO.rechazado };
}

/* --------------------------------------------------- Límites de Meta */

/**
 * Sin dato de Meta, cuánto se espera antes de volver a intentar. Con el
 * acceso de desarrollo de la app, Meta contestaba con el límite (código 17,
 * subcódigo 2446079) sin decir cuánto faltaba y seguía bloqueando más de
 * dos minutos (17/12/2026): reintentar antes solo suma otro error.
 */
export const ESPERA_SIN_DATO_SEG = 300;

const json = (valor: string | null | undefined): unknown => {
  if (!valor) return null;
  try {
    return JSON.parse(valor);
  } catch {
    return null;
  }
};

/**
 * Cuánto pide Meta esperar, según las cabeceras de uso de su respuesta:
 * `x-business-use-case-usage` (`estimated_time_to_regain_access`, en minutos)
 * y `x-ad-account-usage` (`reset_time_duration`, en segundos). Devuelve
 * también el nivel de acceso de la app de Meta (`ads_api_access_tier`): con
 * acceso de desarrollo el cupo es mucho más bajo.
 */
export function esperaDeMeta(cabeceras: { negocio?: string | null; cuenta?: string | null }): { segundos: number | null; acceso: string | null } {
  let segundos = 0;
  let acceso: string | null = null;
  for (const usos of Object.values(objeto(json(cabeceras.negocio)))) {
    for (const uso of Array.isArray(usos) ? usos : []) {
      const minutos = Number(objeto(uso).estimated_time_to_regain_access);
      if (Number.isFinite(minutos) && minutos > 0) segundos = Math.max(segundos, minutos * 60);
      acceso ??= texto(objeto(uso).ads_api_access_tier) || null;
    }
  }
  const cuenta = objeto(json(cabeceras.cuenta));
  const reinicio = Number(cuenta.reset_time_duration);
  if (Number.isFinite(reinicio) && reinicio > 0) segundos = Math.max(segundos, reinicio);
  acceso ??= texto(cuenta.ads_api_access_tier) || null;
  return { segundos: segundos > 0 ? Math.min(Math.ceil(segundos), 24 * 3600) : null, acceso };
}

/** «medio minuto», «3 minutos», «1 hora y 5 minutos». */
export function duracionEnTexto(segundos: number): string {
  if (segundos <= 45) return "medio minuto";
  const minutos = Math.ceil(segundos / 60);
  const enMinutos = (n: number) => (n === 1 ? "1 minuto" : `${n} minutos`);
  if (minutos < 60) return enMinutos(minutos);
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return `${horas === 1 ? "1 hora" : `${horas} horas`}${resto ? ` y ${enMinutos(resto)}` : ""}`;
}

/** El aviso del límite de solicitudes: con el tiempo que dio Meta, si lo dio. */
export const textoDeLimite = (segundos: number | null): string =>
  segundos ? `Meta está limitando las solicitudes de esta cuenta. Vuelve a intentarlo en ${duracionEnTexto(segundos)}.` : TEXTO_FALLO.limite;

/* ------------------------------------------------- Cupo de Meta por cuenta */

/**
 * Acceso de la app de Kairo a la API de anuncios. Con «limitado» (development
 * access, 17/12/2026) Meta frena cada cuenta tras pocas solicitudes; «completo»
 * (standard access) llega con la revisión de la app en Meta.
 */
export type AccesoMeta = "limitado" | "completo";

/** El cupo de solicitudes de una cuenta publicitaria, tal como lo cuenta Meta en cada respuesta. */
export interface CupoCuenta {
  cuenta: string;
  /** Cuánto del cupo va gastado, de 0 a 100: lo más alto que informa Meta. Null si no lo dijo. */
  uso: number | null;
  /** Segundos que Meta pide no enviarle nada; null si la cuenta no está frenada. */
  espera: number | null;
  /** Segundos hasta que el uso de la cuenta vuelve a cero, si Meta lo dijo. */
  reinicio: number | null;
  acceso: AccesoMeta | null;
}

/** Desde este uso Kairo deja más aire entre solicitudes. */
export const USO_ALTO = 75;
/** Desde este uso Kairo va al mínimo: un tramo del video por vez y una pausa entre uno y otro. */
export const USO_FRENAR = 90;

const accesoDe = (nivel: unknown): AccesoMeta | null => {
  const t = texto(nivel);
  return t === "development_access" ? "limitado" : /standard|advanced/.test(t) ? "completo" : null;
};
const numeroDe = (valor: unknown): number | null => {
  const n = typeof valor === "number" ? valor : typeof valor === "string" && valor.trim() ? Number(valor) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * El cupo de cada cuenta de la tienda según las cabeceras de una respuesta de Meta:
 * `x-business-use-case-usage` (por cuenta; se mira el uso "ads_management", que
 * es el del Publicador) y `x-ad-account-usage` (de la cuenta de la URL, si la
 * URL es de una cuenta). Las cuentas que no son de la tienda se ignoran.
 */
export function cupoDeCabeceras(
  cabeceras: { negocio?: string | null; cuenta?: string | null },
  cuentas: string[],
  cuentaDeLaUrl: string | null,
): CupoCuenta[] {
  const porCuenta = new Map<string, CupoCuenta>();
  const de = (id: string) => {
    let c = porCuenta.get(id);
    if (!c) porCuenta.set(id, (c = { cuenta: id, uso: null, espera: null, reinicio: null, acceso: null }));
    return c;
  };
  const mayor = (a: number | null, b: number) => (a == null ? b : Math.max(a, b));
  for (const [clave, usos] of Object.entries(objeto(json(cabeceras.negocio)))) {
    const id = clave.replace(/^act_/, "");
    if (!cuentas.includes(id) || !Array.isArray(usos)) continue;
    const filas = usos.map(objeto);
    const deAnuncios = filas.filter((u) => texto(u.type) === "ads_management");
    for (const u of deAnuncios.length ? deAnuncios : filas) {
      const c = de(id);
      for (const campo of ["call_count", "total_cputime", "total_time"]) {
        const n = numeroDe(u[campo]);
        if (n != null) c.uso = mayor(c.uso, n);
      }
      const minutos = numeroDe(u.estimated_time_to_regain_access);
      if (minutos) c.espera = mayor(c.espera, minutos * 60);
      c.acceso ??= accesoDe(u.ads_api_access_tier);
    }
  }
  const deLaCuenta = objeto(json(cabeceras.cuenta));
  if (cuentaDeLaUrl && cuentas.includes(cuentaDeLaUrl) && Object.keys(deLaCuenta).length) {
    const c = de(cuentaDeLaUrl);
    const pct = numeroDe(deLaCuenta.acc_id_util_pct);
    if (pct != null) c.uso = mayor(c.uso, pct);
    // Lo que falta para que el uso vuelva a cero: es espera solo si la cuenta ya llegó al tope.
    const reinicio = numeroDe(deLaCuenta.reset_time_duration);
    if (reinicio) {
      c.reinicio = reinicio;
      if ((pct ?? 0) >= 100) c.espera = mayor(c.espera, reinicio);
    }
    c.acceso ??= accesoDe(deLaCuenta.ads_api_access_tier);
  }
  const tope = (s: number | null) => (s ? Math.min(Math.ceil(s), 24 * 3600) : null);
  return Array.from(porCuenta.values(), (c) => ({
    ...c,
    uso: c.uso == null ? null : Math.min(100, Math.round(c.uso)),
    espera: tope(c.espera),
    reinicio: tope(c.reinicio),
  }));
}

/**
 * Lo que la ruta devuelve en `cupo`: lo último que Meta dijo de cada cuenta y,
 * si Meta frenó la cuenta de esta solicitud (aunque no mandara cabeceras), esa espera.
 */
export function cupoParaPantalla(leidos: Iterable<CupoCuenta>, freno: { cuenta: string; espera: number } | null): CupoCuenta[] {
  const porCuenta = new Map(Array.from(leidos, (c) => [c.cuenta, c] as const));
  if (freno && freno.espera > 0) {
    const c = porCuenta.get(freno.cuenta) ?? { cuenta: freno.cuenta, uso: null, espera: null, reinicio: null, acceso: null };
    porCuenta.set(freno.cuenta, { ...c, espera: Math.max(c.espera ?? 0, Math.ceil(freno.espera)) });
  }
  return Array.from(porCuenta.values());
}

/** Anuncios activos o en revisión de una página, contra el tope que le pone Meta. */
export interface VolumenPagina {
  id: string;
  nombre: string;
  activos: number;
  limite: number | null;
}

/** Las filas de `GET /act_X/ads_volume?show_breakdown_by_actor=true`, una por página. */
export function volumenDePaginas(filas: unknown[]): VolumenPagina[] {
  const salida: VolumenPagina[] = [];
  for (const fila of filas) {
    const f = objeto(fila);
    const id = texto(f.actor_id) || String(f.actor_id ?? "");
    const activos = Number(f.ads_running_or_in_review_count);
    if (!/^\d+$/.test(id) || !Number.isFinite(activos) || salida.some((p) => p.id === id)) continue;
    const limite = Number(f.limit_on_ads_running_or_in_review);
    salida.push({ id, nombre: texto(f.actor_name) || `Página ${id}`, activos, limite: Number.isFinite(limite) && limite > 0 ? limite : null });
  }
  return salida;
}

/** Desde qué parte del tope se avisa que falta poco. */
const CERCA_DEL_TOPE = 0.9;

/**
 * Lo que se dice antes de activar `nuevos` anuncios: cuántos tiene cada página
 * y si con estos se acerca al tope de Meta o lo pasa. Los anuncios en pausa no
 * cuentan; al activarlos, sí. Kairo no sabe de qué página es cada anuncio: con
 * varias páginas en la cuenta, el aviso vale para la página de esos anuncios.
 */
export function avisoDeVolumen(paginas: VolumenPagina[], nuevos: number): { nivel: "ok" | "cerca" | "pasa"; lineas: string[]; consejo: string | null } | null {
  if (!paginas.length) return null;
  const varias = paginas.length > 1;
  const pasa = paginas.some((p) => p.limite != null && p.activos + nuevos > p.limite);
  const cerca = paginas.some((p) => p.limite != null && p.activos + nuevos >= p.limite * CERCA_DEL_TOPE);
  const nivel = pasa ? "pasa" : cerca ? "cerca" : "ok";
  const lineas = paginas.map((p) => {
    const tope = p.limite != null ? ` de ${p.limite}` : "";
    const con = nuevos ? `; con ${nuevos === 1 ? "este" : `estos ${nuevos}`}${varias ? ", si son de esta página," : ""} quedarían ${p.activos + nuevos}` : "";
    return `«${p.nombre}» tiene ${p.activos}${tope} anuncios activos o en revisión${con}.`;
  });
  const consejo =
    nivel === "pasa"
      ? "Pasarías el tope de Meta y no se activarían todos. Apaga primero los anuncios que no funcionan para dejar lugar."
      : nivel === "cerca"
        ? "Te acercas al tope de Meta: apaga los anuncios que no funcionan para dejar lugar."
        : null;
  return { nivel, lineas, consejo };
}

/** Los parámetros de `POST /act_X/ads` del anuncio nuevo: siempre EN PAUSA. */
export function anuncioNuevo(
  plantilla: Pick<PlantillaCreativo, "dominioConversion">,
  datos: { nombre: string; adsetId: string; creativeId: string },
): Record<string, string> {
  return {
    name: limpiarNombre(datos.nombre),
    adset_id: datos.adsetId,
    creative: JSON.stringify({ creative_id: datos.creativeId }),
    status: "PAUSED",
    ...(plantilla.dominioConversion ? { conversion_domain: plantilla.dominioConversion } : {}),
  };
}

/** Por qué rechazó Meta un anuncio (`ad_review_feedback.global`), en un texto corto. */
export function motivoDeRechazo(feedback: unknown): string | null {
  const global = objeto(objeto(feedback).global);
  const partes = Object.entries(global)
    .map(([clave, valor]) => paraPersona(typeof valor === "string" && valor ? valor : clave))
    .filter(Boolean);
  return partes.length ? partes.join(" · ").slice(0, 400) : null;
}

/** El resultado de la revisión de Meta, en una palabra para la pantalla. */
export function estadoEnMeta(effectiveStatus: unknown): { clave: string; etiqueta: string } {
  switch (texto(effectiveStatus)) {
    case "ACTIVE":
      return { clave: "activo", etiqueta: "Activo" };
    case "PAUSED":
      return { clave: "pausa", etiqueta: "En pausa" };
    case "ADSET_PAUSED":
      return { clave: "pausa", etiqueta: "En pausa (conjunto en pausa)" };
    case "CAMPAIGN_PAUSED":
      return { clave: "pausa", etiqueta: "En pausa (campaña en pausa)" };
    case "PENDING_REVIEW":
    case "IN_PROCESS":
      return { clave: "revision", etiqueta: "En revisión de Meta" };
    case "PREAPPROVED":
      return { clave: "pausa", etiqueta: "Aprobado, sin activar" };
    case "DISAPPROVED":
      return { clave: "rechazado", etiqueta: "Rechazado por Meta" };
    case "WITH_ISSUES":
      return { clave: "rechazado", etiqueta: "Con problemas" };
    case "PENDING_BILLING_INFO":
      return { clave: "rechazado", etiqueta: "Falta método de pago" };
    case "DELETED":
    case "ARCHIVED":
      return { clave: "borrado", etiqueta: "Borrado o archivado en Meta" };
    default:
      return { clave: "desconocido", etiqueta: "Sin dato de Meta" };
  }
}
