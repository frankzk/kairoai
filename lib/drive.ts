// Google Drive para el Publicador de Marketing (15/12/2026). Parte PURA: qué
// carpeta nombra un enlace y qué archivos de esa carpeta sirven como anuncio.
// La lectura real (cuenta de servicio, listar, descargar) está en
// lib/drive-server.ts. Pruebas: tests/drive.test.ts.

/** Lo que Kairo pide de cada archivo al listar una carpeta. */
export interface ArchivoDrive {
  id: string;
  name: string;
  mimeType: string;
  /** Bytes; Drive lo manda como texto. null en documentos de Google (no descargables). */
  size: number | null;
  md5: string | null;
  modifiedTime: string | null;
  width: number | null;
  height: number | null;
  /** Solo videos. */
  durationMs: number | null;
  webViewLink: string | null;
}

export type TipoCreativo = "video" | "imagen";

export interface CreativoDrive extends ArchivoDrive {
  tipo: TipoCreativo;
  /** Por qué no se puede publicar tal cual. Vacío = listo. */
  problemas: string[];
  /** "9:16", "4:5", "1:1", "16:9" u "otra"; null si Drive no dio las medidas. */
  proporcion: string | null;
}

/** Tope que Kairo acepta por archivo. Meta admite más; esto cuida el tiempo de subida. */
export const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
/** El tope que la referencia de Meta da para la imagen de un anuncio ("Not to exceed 8MB"). */
export const MAX_IMAGEN_BYTES = 8 * 1024 * 1024;
/** Un video de anuncio más corto que esto casi siempre es un archivo equivocado. */
export const MIN_VIDEO_MS = 1000;

const VIDEO_MIME = new Set(["video/mp4", "video/quicktime"]);
const IMAGEN_MIME = new Set(["image/jpeg", "image/png"]);
const ID_DRIVE = /^[A-Za-z0-9_-]{10,100}$/;

/**
 * El id de la carpeta que nombra un enlace de Drive (o el id suelto). null si
 * el texto no es una carpeta: un enlace a un archivo suelto no sirve.
 */
export function carpetaDeEnlace(texto: string | null | undefined): string | null {
  const limpio = (texto ?? "").trim();
  if (!limpio) return null;
  if (ID_DRIVE.test(limpio)) return limpio;
  let url: URL;
  try {
    url = new URL(limpio);
  } catch {
    return null;
  }
  if (!/(^|\.)drive\.google\.com$/.test(url.hostname)) return null;
  const enRuta = url.pathname.match(/\/folders\/([A-Za-z0-9_-]{10,100})/);
  if (enRuta) return enRuta[1];
  // Enlaces viejos: drive.google.com/open?id=… o /drive/u/0/folders?id=…
  const enConsulta = url.searchParams.get("id");
  return enConsulta && ID_DRIVE.test(enConsulta) && !/\/file\//.test(url.pathname)
    ? enConsulta
    : null;
}

/** Cuántas palabras de un filtro se mandan a Drive, y cuánto puede medir cada una. */
const MAX_PALABRAS = 6;
const MAX_LARGO_PALABRA = 60;

/**
 * Las palabras de un filtro por nombre, como las compara la pantalla: en
 * minúscula y sin espacios. Acotadas para que la consulta a Drive no crezca.
 */
export function palabrasDeBusqueda(texto: string | null | undefined): string[] {
  return (texto ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_PALABRAS)
    .map((p) => p.slice(0, MAX_LARGO_PALABRA));
}

/** Un texto entre comillas simples para la consulta de Drive. */
const literal = (valor: string) => `'${valor.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/**
 * La consulta `q` de `files.list`: los videos y/o imágenes de la carpeta (sin
 * entrar a subcarpetas) y, si hay filtro, solo los que lo llevan en el nombre.
 * Drive compara por el INICIO de cada palabra, sin distinguir mayúsculas:
 * "sugar" encuentra "GC SUGAR COMPLEX.mp4".
 */
export function consultaDeCarpeta(carpeta: string, palabras: string[] = [], tipo: TipoCreativo | null = null): string {
  const tipos =
    tipo === "video"
      ? "mimeType contains 'video/'"
      : tipo === "imagen"
        ? "mimeType contains 'image/'"
        : "(mimeType contains 'video/' or mimeType contains 'image/')";
  return [`${literal(carpeta)} in parents`, "trashed = false", tipos, ...palabras.map((p) => `name contains ${literal(p)}`)].join(" and ");
}

/** Qué pedirle a Drive para ver las carpetas que hay dentro de una (solo el primer nivel). */
export const consultaDeSubcarpetas = (carpeta: string): string =>
  [`${literal(carpeta)} in parents`, "trashed = false", "mimeType = 'application/vnd.google-apps.folder'"].join(" and ");

/** La proporción más cercana de las que usa Meta; "otra" si no se parece a ninguna. */
export function proporcionDe(width: number | null, height: number | null): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const razon = width / height;
  const conocidas: Array<[string, number]> = [
    ["9:16", 9 / 16],
    ["4:5", 4 / 5],
    ["1:1", 1],
    ["16:9", 16 / 9],
  ];
  for (const [nombre, valor] of conocidas) {
    if (Math.abs(razon - valor) / valor <= 0.03) return nombre;
  }
  return "otra";
}

const numero = (valor: unknown): number | null => {
  const n = typeof valor === "string" && valor.trim() !== "" ? Number(valor) : typeof valor === "number" ? valor : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const texto = (valor: unknown): string | null => (typeof valor === "string" && valor ? valor : null);
const objeto = (valor: unknown): Record<string, unknown> =>
  valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};

/** Una fila de `files.list` de Drive → ArchivoDrive. null si no trae id o nombre. */
export function archivoDeDrive(fila: unknown): ArchivoDrive | null {
  const f = objeto(fila);
  const id = texto(f.id);
  const name = texto(f.name);
  if (!id || !name) return null;
  const video = objeto(f.videoMediaMetadata);
  const imagen = objeto(f.imageMediaMetadata);
  return {
    id,
    name,
    mimeType: texto(f.mimeType) ?? "",
    size: numero(f.size),
    md5: texto(f.md5Checksum),
    modifiedTime: texto(f.modifiedTime),
    width: numero(video.width) ?? numero(imagen.width),
    height: numero(video.height) ?? numero(imagen.height),
    durationMs: numero(video.durationMillis),
    webViewLink: texto(f.webViewLink),
  };
}

const megas = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

/**
 * ¿Este archivo es un creativo? Devuelve null para lo que no es video ni
 * imagen (carpetas, documentos, PDF…): eso no se lista. Un video o imagen con
 * un problema sí se lista, con el motivo, para que la persona sepa por qué no
 * lo puede elegir.
 */
export function creativoDe(archivo: ArchivoDrive): CreativoDrive | null {
  const tipo: TipoCreativo | null = archivo.mimeType.startsWith("video/")
    ? "video"
    : archivo.mimeType.startsWith("image/")
      ? "imagen"
      : null;
  if (!tipo) return null;
  const problemas: string[] = [];
  const admitidos = tipo === "video" ? VIDEO_MIME : IMAGEN_MIME;
  if (!admitidos.has(archivo.mimeType))
    problemas.push(tipo === "video" ? "Formato no admitido: usa MP4 o MOV." : "Formato no admitido: usa JPG o PNG.");
  if (archivo.size == null || archivo.size === 0) problemas.push("Drive no informa el tamaño del archivo.");
  else if (tipo === "video" && archivo.size > MAX_VIDEO_BYTES)
    problemas.push(`Pesa ${megas(archivo.size)}; el máximo es ${megas(MAX_VIDEO_BYTES)}.`);
  else if (tipo === "imagen" && archivo.size > MAX_IMAGEN_BYTES)
    problemas.push(`Pesa ${megas(archivo.size)}; el máximo es ${megas(MAX_IMAGEN_BYTES)}.`);
  if (tipo === "video" && archivo.durationMs != null && archivo.durationMs < MIN_VIDEO_MS)
    problemas.push("El video dura menos de un segundo.");
  return { ...archivo, tipo, problemas, proporcion: proporcionDe(archivo.width, archivo.height) };
}

/** Los creativos de una página de `files.list`, por nombre. */
export function creativosDeCarpeta(filas: unknown[]): CreativoDrive[] {
  return filas
    .map(archivoDeDrive)
    .filter((a): a is ArchivoDrive => a !== null)
    .map(creativoDe)
    .filter((c): c is CreativoDrive => c !== null)
    .sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));
}

/** Nombre del archivo sin la extensión, para proponer el nombre del anuncio. */
export function sinExtension(nombre: string): string {
  const limpio = nombre.trim();
  const punto = limpio.lastIndexOf(".");
  return punto > 0 && limpio.length - punto <= 6 ? limpio.slice(0, punto) : limpio;
}
