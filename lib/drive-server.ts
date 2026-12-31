// Google Drive para el Publicador de Marketing (15/12/2026). Solo servidor.
//
// Kairo entra a Drive con una CUENTA DE SERVICIO de solo lectura: la carpeta
// sigue privada y se comparte (como lector) con el correo de esa cuenta. La
// clave vive en Vercel, en GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON (el archivo JSON
// que descarga Google Cloud, tal cual, marcado como sensible). Nunca sale de
// aquí: ni al navegador, ni a un log, ni a una URL.
//
// No usa la librería de Google: son tres llamadas (token, listar, descargar)
// y el token se firma con node:crypto.
//
// Lo puro (qué carpeta nombra un enlace, qué archivo sirve) está en
// lib/drive.ts. Pruebas: tests/drive-server.test.ts.
import { createSign } from "node:crypto";
import { consultaDeCarpeta, consultaDeSubcarpetas, creativosDeCarpeta, type CreativoDrive, type TipoCreativo } from "./drive";

type Env = Record<string, string | undefined>;
type Fetcher = typeof fetch;

export const DRIVE_ENV = "GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON";
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";
const TIMEOUT_MS = 20_000;
/** Un tramo de video camino a Meta: acotado para que el paso entero quepa en la función. */
const TRAMO_TIMEOUT_MS = 75_000;
/** La reproducción en la pantalla: el cuerpo pasa de largo mientras dure. */
const FLUJO_TIMEOUT_MS = 280_000;
/** Drive devuelve como mucho 1.000 por página; 200 alcanza para una carpeta de creativos. */
const PAGINA = 200;
const MAX_PAGINAS = 5;
const CAMPOS =
  "nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink," +
  "videoMediaMetadata(width,height,durationMillis),imageMediaMetadata(width,height))";

export type DriveFallo = "sin_configurar" | "clave_invalida" | "sin_acceso" | "no_existe" | "limite" | "temporal";

export class DriveError extends Error {
  constructor(
    readonly fallo: DriveFallo,
    readonly correo: string | null = null,
  ) {
    super(fallo);
    this.name = "DriveError";
  }
}

/** Texto para la persona; nunca lleva la clave ni la respuesta de Google. */
export function textoDeFalloDrive(error: DriveError): string {
  const correo = error.correo ? ` (${error.correo})` : "";
  switch (error.fallo) {
    case "sin_configurar":
      return `Drive: pendiente de configurar (falta ${DRIVE_ENV} en Vercel).`;
    case "clave_invalida":
      return `Drive: la clave de ${DRIVE_ENV} no es válida. Vuelve a pegar el archivo JSON de la cuenta de servicio.`;
    case "sin_acceso":
      return `Kairo no tiene acceso a esa carpeta. Compártela como lector con la cuenta de servicio${correo}.`;
    case "no_existe":
      return `Drive no encuentra esa carpeta o archivo. Revisa el enlace y que esté compartida con la cuenta de servicio${correo}.`;
    case "limite":
      return "Drive está limitando las consultas. Espera un minuto y vuelve a intentarlo.";
    default:
      return "No se pudo consultar Drive. Vuelve a intentarlo.";
  }
}

interface Cuenta {
  correo: string;
  clave: string;
}

/** La cuenta de servicio de la variable. Lanza DriveError si falta o no se entiende. */
export function cuentaDeServicio(env: Env = process.env): Cuenta {
  const crudo = env[DRIVE_ENV]?.trim();
  if (!crudo) throw new DriveError("sin_configurar");
  try {
    const json = JSON.parse(crudo) as { client_email?: unknown; private_key?: unknown };
    const correo = typeof json.client_email === "string" ? json.client_email.trim() : "";
    const clave = typeof json.private_key === "string" ? json.private_key.replace(/\\n/g, "\n") : "";
    if (!/^[^@\s]+@[^@\s]+$/.test(correo) || !clave.includes("PRIVATE KEY")) throw new Error("incompleta");
    return { correo, clave };
  } catch {
    throw new DriveError("clave_invalida");
  }
}

/** ¿Está la variable y se entiende? Para el estado del Publicador (sin llamar a Google). */
export function driveConfigurado(env: Env = process.env): { listo: boolean; correo: string | null; motivo: string | null } {
  try {
    return { listo: true, correo: cuentaDeServicio(env).correo, motivo: null };
  } catch (error) {
    return { listo: false, correo: null, motivo: error instanceof DriveError ? textoDeFalloDrive(error) : null };
  }
}

const b64url = (valor: string | Buffer) => Buffer.from(valor).toString("base64url");

/** El JWT que se canjea por el token de acceso (RS256, una hora). */
export function jwtDeCuenta(cuenta: Cuenta, ahoraMs: number): string {
  const iat = Math.floor(ahoraMs / 1000);
  const cabecera = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const cuerpo = b64url(JSON.stringify({ iss: cuenta.correo, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }));
  try {
    const firma = createSign("RSA-SHA256").update(`${cabecera}.${cuerpo}`).sign(cuenta.clave);
    return `${cabecera}.${cuerpo}.${b64url(firma)}`;
  } catch {
    throw new DriveError("clave_invalida", cuenta.correo);
  }
}

export interface DriveDeps {
  env?: Env;
  fetcher?: Fetcher;
  now?: () => number;
}

/** Token en memoria por instancia: vale una hora y se renueva cinco minutos antes. */
let tokenGuardado: { correo: string; token: string; hasta: number } | null = null;

/** Solo para pruebas. */
export function olvidarTokenDrive(): void {
  tokenGuardado = null;
}

async function tokenDe(cuenta: Cuenta, deps: DriveDeps): Promise<string> {
  const ahora = (deps.now ?? Date.now)();
  if (tokenGuardado && tokenGuardado.correo === cuenta.correo && tokenGuardado.hasta > ahora) return tokenGuardado.token;
  const fetcher = deps.fetcher ?? fetch;
  let respuesta: Response;
  try {
    respuesta = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwtDeCuenta(cuenta, ahora),
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    if (error instanceof DriveError) throw error;
    throw new DriveError("temporal", cuenta.correo);
  }
  const json = (await respuesta.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
  const token = typeof json?.access_token === "string" ? json.access_token : "";
  if (!respuesta.ok || !token) {
    // 400/401 = Google rechazó la firma o la cuenta (clave revocada, cuenta borrada).
    throw new DriveError(respuesta.status >= 500 ? "temporal" : "clave_invalida", cuenta.correo);
  }
  const segundos = Number(json?.expires_in);
  tokenGuardado = {
    correo: cuenta.correo,
    token,
    hasta: ahora + (Number.isFinite(segundos) && segundos > 600 ? segundos - 300 : 300) * 1000,
  };
  return token;
}

function falloDeEstado(estado: number): DriveFallo {
  if (estado === 404) return "no_existe";
  if (estado === 401 || estado === 403) return "sin_acceso";
  if (estado === 429) return "limite";
  return "temporal";
}

async function pedir(ruta: string, cabeceras: Record<string, string>, deps: DriveDeps, timeout = TIMEOUT_MS): Promise<{ respuesta: Response; cuenta: Cuenta }> {
  const cuenta = cuentaDeServicio(deps.env);
  const token = await tokenDe(cuenta, deps);
  let respuesta: Response;
  try {
    // Ruta de la API, o la URL completa de una miniatura (ver miniaturaDe).
    respuesta = await (deps.fetcher ?? fetch)(ruta.startsWith("https://") ? ruta : `${API}${ruta}`, {
      headers: { Authorization: `Bearer ${token}`, ...cabeceras },
      signal: AbortSignal.timeout(timeout),
      cache: "no-store",
    });
  } catch {
    throw new DriveError("temporal", cuenta.correo);
  }
  if (!respuesta.ok && respuesta.status !== 206) {
    // 403 con "rateLimitExceeded" es un límite, no falta de acceso.
    const cuerpo = await respuesta.text().catch(() => "");
    const limite = respuesta.status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(cuerpo);
    throw new DriveError(limite ? "limite" : falloDeEstado(respuesta.status), cuenta.correo);
  }
  return { respuesta, cuenta };
}

export interface OpcionesListado {
  /** Palabras que el nombre debe llevar (ver palabrasDeBusqueda). Vacío = todos. */
  palabras?: string[];
  /** Solo videos o solo imágenes. null = los dos. */
  tipo?: TipoCreativo | null;
  /**
   * Qué archivos trae primero cuando hay más que el tope: "nombre" (A→Z) o
   * "reciente" (los últimos modificados). La lista vuelve siempre por nombre.
   */
  orden?: "nombre" | "reciente";
}

/**
 * Los videos e imágenes de una carpeta (sin entrar a subcarpetas), por nombre.
 * Trae hasta PAGINA × MAX_PAGINAS; `incompleta` avisa que había más. El filtro
 * va a Drive, no a esa lista: así encuentra archivos de toda la carpeta.
 */
export async function listarCreativos(
  carpeta: string,
  deps: DriveDeps = {},
  opciones: OpcionesListado = {},
): Promise<{ creativos: CreativoDrive[]; incompleta: boolean }> {
  const filas: unknown[] = [];
  let pagina: string | null = null;
  let vueltas = 0;
  do {
    const consulta = new URLSearchParams({
      q: consultaDeCarpeta(carpeta.replace(/['\\]/g, ""), opciones.palabras ?? [], opciones.tipo ?? null),
      fields: CAMPOS,
      pageSize: String(PAGINA),
      orderBy: opciones.orden === "reciente" ? "modifiedTime desc" : "name",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pagina) consulta.set("pageToken", pagina);
    const { respuesta } = await pedir(`/files?${consulta.toString()}`, {}, deps);
    const json = (await respuesta.json().catch(() => null)) as { files?: unknown; nextPageToken?: unknown } | null;
    if (Array.isArray(json?.files)) filas.push(...json.files);
    pagina = typeof json?.nextPageToken === "string" ? json.nextPageToken : null;
    vueltas += 1;
  } while (pagina && vueltas < MAX_PAGINAS);
  return { creativos: creativosDeCarpeta(filas), incompleta: Boolean(pagina) };
}

export interface SubcarpetaDrive {
  id: string;
  nombre: string;
  modificada: string | null;
}

/** Las carpetas que hay dentro de una (primer nivel), la modificada más hace poco primero. Hasta 200. */
export async function listarSubcarpetas(carpeta: string, deps: DriveDeps = {}): Promise<{ subcarpetas: SubcarpetaDrive[]; incompleta: boolean }> {
  const consulta = new URLSearchParams({
    q: consultaDeSubcarpetas(carpeta.replace(/['\\]/g, "")),
    fields: "nextPageToken,files(id,name,modifiedTime)",
    pageSize: "200",
    orderBy: "modifiedTime desc",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const { respuesta } = await pedir(`/files?${consulta.toString()}`, {}, deps);
  const json = (await respuesta.json().catch(() => null)) as { files?: unknown; nextPageToken?: unknown } | null;
  const filas = (Array.isArray(json?.files) ? json.files : []) as Array<{ id?: unknown; name?: unknown; modifiedTime?: unknown }>;
  return {
    subcarpetas: filas
      .filter((f): f is typeof f & { id: string } => typeof f?.id === "string" && f.id.length > 0)
      .map((f) => ({ id: f.id, nombre: typeof f.name === "string" ? f.name : "", modificada: typeof f.modifiedTime === "string" ? f.modifiedTime : null })),
    incompleta: typeof json?.nextPageToken === "string",
  };
}

/** Los datos de UN archivo, releídos en el servidor antes de subirlo a Meta. */
export async function leerCreativo(archivo: string, deps: DriveDeps = {}): Promise<CreativoDrive | null> {
  const consulta = new URLSearchParams({
    fields: CAMPOS.replace(/^nextPageToken,files\((.*)\)$/, "$1"),
    supportsAllDrives: "true",
  });
  const { respuesta } = await pedir(`/files/${encodeURIComponent(archivo)}?${consulta.toString()}`, {}, deps);
  return creativosDeCarpeta([await respuesta.json().catch(() => null)])[0] ?? null;
}

/**
 * Los bytes [desde, hasta) de un archivo. Se pide por tramos para pasar el
 * video a Meta sin tenerlo nunca entero en memoria.
 */
export async function descargarTramo(archivo: string, desde: number, hasta: number, deps: DriveDeps = {}): Promise<Buffer> {
  if (!(hasta > desde) || desde < 0) throw new DriveError("temporal");
  const { respuesta, cuenta } = await pedir(
    `/files/${encodeURIComponent(archivo)}?alt=media&supportsAllDrives=true`,
    { Range: `bytes=${desde}-${hasta - 1}` },
    deps,
    TRAMO_TIMEOUT_MS,
  );
  // Si Drive ignoró el Range devuelve el archivo entero (200). Solo sirve cuando
  // lo pedido ERA el archivo entero; si no, se corta sin leerlo: un video de
  // 1 GB no entra en memoria.
  const largo = Number(respuesta.headers.get("content-length"));
  if (respuesta.status !== 206 && (desde !== 0 || !Number.isFinite(largo) || largo !== hasta)) {
    await respuesta.body?.cancel().catch(() => undefined);
    throw new DriveError("temporal", cuenta.correo);
  }
  const tramo = Buffer.from(await respuesta.arrayBuffer());
  if (tramo.length !== hasta - desde) throw new DriveError("temporal", cuenta.correo);
  return tramo;
}

/** Ancho en píxeles de la miniatura de la cuadrícula. */
export const ANCHO_MINIATURA = 480;

/**
 * La miniatura que Drive ya generó del archivo (un JPEG chico): es lo que hace
 * que la cuadrícula cargue rápido sin bajar ningún video. null si Drive
 * todavía no la tiene (archivo recién subido).
 *
 * `thumbnailLink` dura unas horas y, en archivos privados, solo responde a una
 * petición con credenciales: por eso la pide el servidor y no el navegador.
 */
export async function miniaturaDe(
  archivo: string,
  deps: DriveDeps = {},
  ancho = ANCHO_MINIATURA,
): Promise<{ bytes: Buffer; tipo: string } | null> {
  const consulta = new URLSearchParams({ fields: "thumbnailLink,mimeType", supportsAllDrives: "true" });
  const { respuesta } = await pedir(`/files/${encodeURIComponent(archivo)}?${consulta.toString()}`, {}, deps);
  const json = (await respuesta.json().catch(() => null)) as { thumbnailLink?: unknown; mimeType?: unknown } | null;
  const enlace = typeof json?.thumbnailLink === "string" ? json.thumbnailLink : "";
  const mime = typeof json?.mimeType === "string" ? json.mimeType : "";
  if (!enlace || !/^(video|image)\//.test(mime)) return null;
  let url: URL;
  try {
    url = new URL(enlace);
  } catch {
    return null;
  }
  // El token solo viaja a Google: cualquier otro destino se descarta.
  if (url.protocol !== "https:" || !/(^|\.)(googleusercontent\.com|google\.com)$/.test(url.hostname)) return null;
  // Drive la entrega a 220 px ("=s220"): se pide al ancho de la cuadrícula.
  const conAncho = /=s\d+$/.test(enlace) ? enlace.replace(/=s\d+$/, `=s${ancho}`) : enlace;
  const imagen = await pedir(conAncho, {}, deps);
  const tipo = imagen.respuesta.headers.get("content-type") ?? "image/jpeg";
  if (!tipo.startsWith("image/")) return null;
  return { bytes: Buffer.from(await imagen.respuesta.arrayBuffer()), tipo };
}

/**
 * El archivo tal como lo entrega Drive, para reproducirlo en la pantalla. Se
 * reenvía el `Range` del navegador: el reproductor pide solo el tramo que va
 * a mostrar, y el cuerpo pasa de largo sin guardarse en memoria.
 */
export async function flujoDeArchivo(archivo: string, rango: string | null, deps: DriveDeps = {}): Promise<Response> {
  const cabeceras: Record<string, string> = /^bytes=\d*-\d*$/.test(rango ?? "") ? { Range: rango as string } : { Range: "bytes=0-" };
  const { respuesta } = await pedir(`/files/${encodeURIComponent(archivo)}?alt=media&supportsAllDrives=true`, cabeceras, deps, FLUJO_TIMEOUT_MS);
  return respuesta;
}
