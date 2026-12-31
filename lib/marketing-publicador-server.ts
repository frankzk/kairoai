// Publicador de Marketing (15/12/2026): lectura y ESCRITURA en Meta. Solo
// servidor: el token se lee aquí y nunca sale.
//
// Es la tercera escritura de Kairo en Meta (las otras: "Pasar a COST CAP" y
// "Cambiar presupuesto"). Lo que puede escribir ESTE módulo:
//   POST /act_X/advideos              → sube UN video por partes (start, transfer, finish).
//   POST /act_X/adimages              → sube UNA imagen.
//   POST /act_X/adcreatives           → UN creativo con ese video o imagen.
//   POST /act_X/ads                   → UN anuncio EN PAUSA en un conjunto que existe.
//   POST /act_X/adsets                → UN conjunto de WhatsApp EN PAUSA (crearConjuntoWhatsapp).
//   POST /<conjunto>/copies           → UN conjunto EN PAUSA, copia de otro, en una campaña que existe.
//   POST /<conjunto> name=…           → el nombre (y, en una ABO, el presupuesto diario que se pidió)
//                                       de ese conjunto recién copiado, que sigue en pausa.
//   POST /<anuncio|conjunto> status=ACTIVE → activar lo que este módulo creó, con otro clic.
// Nunca toca el presupuesto ni la puja de algo que ya existía, nunca borra y
// nunca crea campañas (eso es otra entrega). Quién lo llama: la cola del
// servidor (lib/marketing-publicador-cola.ts), con lo que pidió una persona o
// un asistente con permiso. Antes de cada creación pregunta `deps.reservar`:
// el ritmo por cuenta publicitaria (CREACIONES_MAX cada 5 minutos).
//
// Lecturas, siempre por los bordes de la cuenta (NUNCA `?ids=`: Meta rechazó
// esa consulta en estas cuentas, ver lib/marketing-publicidad-server.ts).
// Con el límite de solicitudes, el tiempo de espera sale de las cabeceras de
// uso de Meta (esperaDeMeta) y un anuncio a medias espera en vez de fallar.
// Esas cabeceras llegan en CADA respuesta: se anotan en `deps.uso` (cupoDeCabeceras)
// y la ruta las devuelve a la pantalla como el cupo de cada cuenta.
//
// Nunca se reenvía el mensaje técnico de Meta; de un rechazo se muestra solo
// el título y la explicación que Meta escribe para la persona (falloDeMeta).
// Lo que decide es puro y está en lib/marketing-publicador.ts.
// Pruebas: tests/marketing-publicador-server.test.ts.
import { descargarTramo, DriveError, leerCreativo, miniaturaDe, textoDeFalloDrive, type DriveDeps } from "./drive-server";
import {
  metaAuthHeaders,
  metaConfigFor,
  metaPendingMessage,
  metaTokenGroups,
  metaVersionValid,
} from "./marketing-meta-config";
import {
  anuncioNuevo,
  CONSULTAS_MAX,
  creativoNuevo,
  cupoDeCabeceras,
  ESPERA_AUTENTICAR_SEG,
  ESPERA_SIN_DATO_SEG,
  esFreno,
  esperaDeMeta,
  estadoEnMeta,
  falloDeMeta,
  formasDeMejoras,
  limpiarNombre,
  motivoDeRechazo,
  numeroWhatsapp,
  plantillaDeAnuncio,
  textoDeAtribucion,
  textoDeLimite,
  USO_FRENAR,
  volumenDePaginas,
  type AvanceSubida,
  type CupoCuenta,
  type FalloPublicador,
  type MedioNuevo,
  type PlantillaCreativo,
  type Publicacion,
  type TipoCreacion,
  type VolumenPagina,
} from "./marketing-publicador";
import type { FinanceStoreCode } from "./store-config";

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const ID = /^\d{1,40}$/;
const positivo = (value: unknown): number | null => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);

const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 30_000;
const CHUNK_TIMEOUT_MS = 90_000;
/** Cuánto trabaja una llamada antes de devolver el control (la función corta a los 300 s). */
export const PRESUPUESTO_MS = 90_000;
/** Un tramo más grande que esto no se baja a memoria: se pide a Meta otro corte. */
const TRAMO_MAX_BYTES = 64 * 1024 * 1024;
const PAGINAS_MAX = 5;

export interface PublicadorDeps {
  store?: FinanceStoreCode | string;
  env?: Env;
  fetcher?: typeof fetch;
  now?: () => number;
  drive?: DriveDeps;
  /** Si viene, aquí se anota el cupo de Meta de cada cuenta tras cada respuesta (lo último gana). */
  uso?: Map<string, CupoCuenta>;
  /**
   * El ritmo de creaciones por cuenta: 0 = adelante; si no, cuántos segundos
   * esperar. Se llama justo antes de cada conjunto, creativo o anuncio.
   */
  reservar?: (cuenta: string, tipo: TipoCreacion) => Promise<number>;
  /** Plantillas ya leídas en esta corrida: un lote usa la misma para todos sus anuncios. */
  plantillas?: Map<string, PlantillaCreativo>;
  /** Los anuncios de ese conjunto que ya son de otro renglón: nunca se toman por propios. */
  anunciosDeOtros?: (conjunto: string) => Promise<string[]>;
}

export interface Graph {
  version: string;
  token: string;
  headers: Record<string, string>;
  fetcher: typeof fetch;
  /** Las cuentas de este token (su portafolio comercial). */
  ids: string[];
  /** Nombre (nunca valor) de la variable con el token: META_HN_ACCESS_TOKEN, META_CR_2_ACCESS_TOKEN. */
  variable: string;
  uso?: Map<string, CupoCuenta>;
  reservar?: PublicadorDeps["reservar"];
}

export class PublicadorError extends Error {
  constructor(
    readonly fallo: FalloPublicador | "config" | "datos",
    readonly texto: string,
    readonly status = 502,
    /** Con el límite de solicitudes: cuántos segundos pidió Meta esperar (null si no lo dijo). */
    readonly esperaSeg: number | null = null,
    /** El mensaje técnico de Meta (en inglés), para reconocer un rechazo; no es para la pantalla. */
    readonly mensajeMeta: string | null = null,
  ) {
    super(texto);
    this.name = "PublicadorError";
  }
}

/**
 * Un Graph por cada token de la tienda. Mireva Costa Rica tiene cuentas en dos
 * portafolios comerciales (18/12/2026): el token de un usuario del sistema
 * solo ve las de su portafolio, así que cada cuenta va con el suyo.
 */
function graphsOf(deps: PublicadorDeps): Graph[] {
  const config = metaConfigFor(deps.store, deps.env ?? process.env);
  if (!config.configured || !metaVersionValid(config)) throw new PublicadorError("config", metaPendingMessage(config), 409);
  let grupos: ReturnType<typeof metaTokenGroups>;
  try {
    grupos = metaTokenGroups(config);
  } catch {
    const listas = config.grupos.slice(1).map((g) => g.variable.replace(/_ACCESS_TOKEN$/, "_AD_ACCOUNT_IDS"));
    throw new PublicadorError(
      "config",
      listas.length
        ? `${metaPendingMessage(config)} Revisa también ${listas.join(", ")}: ids numéricos separados por comas, hasta 10.`
        : metaPendingMessage(config),
      409,
    );
  }
  const fetcher = deps.fetcher ?? fetch;
  return grupos
    .filter((g) => g.ids.length)
    .map((g) => ({ version: config.version, token: g.token, headers: metaAuthHeaders(g), fetcher, ids: g.ids, variable: g.variable, uso: deps.uso, reservar: deps.reservar }));
}

/** El Graph con el token del portafolio de la cuenta (sin cuenta: el primero). */
export function graphOf(deps: PublicadorDeps, cuenta?: string | null): Graph {
  const graphs = graphsOf(deps);
  if (!cuenta) return graphs[0];
  const graph = graphs.find((g) => g.ids.includes(cuenta));
  if (!graph) throw new PublicadorError("datos", "Esa cuenta publicitaria no es de esta tienda.", 400);
  return graph;
}

/** Variables de un segundo token a medias (nombres, nunca valores). */
export function tokensIncompletos(deps: Pick<PublicadorDeps, "store" | "env">): string[] {
  return metaConfigFor(deps.store, deps.env ?? process.env).gruposIncompletos;
}

export const raiz = (graph: Graph) => `https://graph.facebook.com/${graph.version}`;
export const cuentaDe = (graph: Graph, cuenta: string) => {
  if (!graph.ids.includes(cuenta)) throw new PublicadorError("datos", "Esa cuenta publicitaria no es de esta tienda.", 400);
  return `${raiz(graph)}/act_${cuenta}`;
};
const filtroIn = (field: string, value: string[]) => JSON.stringify([{ field, operator: "IN", value }]);

/** Detalle técnico al registro del servidor, sin el token. */
function avisar(graph: Pick<Graph, "token">, paso: string, detalle: Json) {
  const text = JSON.stringify(detalle).slice(0, 700);
  console.warn(`[publicador] ${paso}: ${graph.token ? text.split(graph.token).join("***") : text}`);
}

function errorDeCuerpo(graph: Graph, paso: string, http: number, cuerpo: Json, cabeceras?: Headers): PublicadorError {
  const error = obj(cuerpo.error);
  const code = Number.isInteger(Number(error.code)) ? Number(error.code) : null;
  const subcode = Number.isInteger(Number(error.error_subcode)) ? Number(error.error_subcode) : null;
  const f = falloDeMeta({
    // Un 200 sin lo esperado no se entiende: no se sabe si creó algo.
    http: http >= 200 && http < 300 ? 0 : http,
    code,
    subcode,
    transient: error.is_transient === true,
    userTitle: error.error_user_title,
    userMsg: error.error_user_msg,
  });
  // Con el límite, Meta dice en las cabeceras cuánto falta para recuperar el cupo.
  const uso =
    f.fallo === "limite" && cabeceras
      ? esperaDeMeta({ negocio: cabeceras.get("x-business-use-case-usage"), cuenta: cabeceras.get("x-ad-account-usage") })
      : null;
  // Encender: Meta deja cambiar un mismo conjunto una vez cada 30 segundos
  // (16/12/2026: código 613, subcódigo 4841018); no son «unos minutos».
  const cada30 = code === 613 && paso.startsWith("activar") && /30 seconds/i.test(String(error.message ?? ""));
  // Sin dato de Meta se espera un rato fijo: la pantalla vuelve a intentar sola al terminar.
  const esperaSeg = f.fallo === "autenticar" ? ESPERA_AUTENTICAR_SEG : f.fallo !== "limite" ? null : cada30 ? 30 : (uso?.segundos ?? ESPERA_SIN_DATO_SEG);
  avisar(graph, paso, {
    http,
    code,
    subcode: error.error_subcode ?? null,
    type: error.type ?? null,
    trace: error.fbtrace_id ?? null,
    message: typeof error.message === "string" ? error.message : null,
    ...(uso ? { espera: uso.segundos, acceso: uso.acceso } : {}),
    // El uso tal como lo manda Meta, para ver qué cupo se acabó.
    ...(f.fallo === "limite" && cabeceras ? { uso: cabeceras.get("x-business-use-case-usage")?.slice(0, 400) ?? null, usoCuenta: cabeceras.get("x-ad-account-usage")?.slice(0, 200) ?? null } : {}),
  });
  // El creativo usa la página y la cuenta de Instagram del anuncio plantilla:
  // sin permiso ahí, lo que falta es el acceso del token de Kairo a una de las
  // dos, no a la cuenta publicitaria (16/12/2026: código 200, subcódigo 1815199).
  const texto =
    f.fallo === "permiso" && paso === "creativo"
      ? SIN_PERMISO_EN_CREATIVO
      : cada30
        ? CADA_30_SEGUNDOS
        : f.fallo === "limite"
          ? textoDeLimite(uso?.segundos ?? null)
          : f.texto;
  return new PublicadorError(
    f.fallo,
    texto,
    esFreno(f.fallo) ? 429 : f.fallo === "rechazado" ? 422 : 502,
    esperaSeg,
    typeof error.message === "string" ? error.message : null,
  );
}

export const CADA_30_SEGUNDOS = "Meta deja cambiar el mismo conjunto una vez cada 30 segundos. Espera medio minuto y pulsa «Activar» otra vez.";

export const SIN_PERMISO_EN_CREATIVO =
  "Meta no deja que Kairo cree el anuncio con la página o la cuenta de Instagram del anuncio plantilla. " +
  "En la Configuración del negocio de Meta, da acceso a esa página y a esa cuenta de Instagram al usuario del sistema de Kairo, " +
  "y conecta la cuenta de Instagram a la cuenta publicitaria. Después pulsa «Reintentar»: el video ya subido no se vuelve a subir.";

/** El uso que Meta cuenta en esta respuesta, anotado por cuenta. */
function anotarUso(graph: Graph, url: string, cabeceras: Headers) {
  if (!graph.uso) return;
  const cuentaDeLaUrl = /\/act_(\d+)/.exec(url)?.[1] ?? null;
  const cupos = cupoDeCabeceras({ negocio: cabeceras.get("x-business-use-case-usage"), cuenta: cabeceras.get("x-ad-account-usage") }, graph.ids, cuentaDeLaUrl);
  for (const cupo of cupos) graph.uso.set(cupo.cuenta, { ...cupo, acceso: cupo.acceso ?? graph.uso.get(cupo.cuenta)?.acceso ?? null });
}

/** ¿Meta dice que la cuenta está a punto de frenarse? Entonces Kairo va al mínimo. */
const cercaDelLimite = (graph: Graph, cuenta: string) => (graph.uso?.get(cuenta)?.uso ?? 0) >= USO_FRENAR;

async function pedir(graph: Graph, paso: string, url: string, init: RequestInit & { timeout: number }): Promise<Json> {
  let respuesta: Response;
  try {
    const { timeout, ...resto } = init;
    respuesta = await graph.fetcher(url, {
      ...resto,
      headers: { ...graph.headers, ...(resto.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(timeout),
      cache: "no-store",
      redirect: "error",
    });
  } catch (error) {
    avisar(graph, paso, { error: error instanceof Error ? error.name : "error" });
    const f = falloDeMeta({ http: 0 });
    throw new PublicadorError(f.fallo, f.texto);
  }
  anotarUso(graph, url, respuesta.headers);
  const cuerpo = obj(await respuesta.json().catch(() => null));
  if (!respuesta.ok || cuerpo.error) throw errorDeCuerpo(graph, paso, respuesta.status, cuerpo, respuesta.headers);
  return cuerpo;
}

export const leer = (graph: Graph, paso: string, url: URL) => pedir(graph, paso, url.toString(), { method: "GET", timeout: READ_TIMEOUT_MS });

export const escribir = (graph: Graph, paso: string, url: string, params: Record<string, string>, timeout = WRITE_TIMEOUT_MS) =>
  pedir(graph, paso, url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    timeout,
  });

/** Pide lugar en el ritmo de la cuenta antes de crear algo en Meta. Sin lugar no se crea nada. */
export async function pedirTurno(graph: Graph, cuenta: string, tipo: TipoCreacion): Promise<void> {
  const espera = graph.reservar ? await graph.reservar(cuenta, tipo) : 0;
  if (espera > 0) throw new PublicadorError("ritmo", falloDeRitmo, 429, espera);
}
const falloDeRitmo = "Kairo espera un momento para no crear demasiados anuncios seguidos en esta cuenta.";

/** Todas las páginas de un borde de la cuenta (con tope). */
export async function paginas(graph: Graph, paso: string, primera: URL): Promise<Json[]> {
  const filas: Json[] = [];
  let url: URL | null = primera;
  for (let i = 0; url && i < PAGINAS_MAX; i++) {
    const cuerpo: Json = await leer(graph, paso, url);
    for (const fila of arr(cuerpo.data)) filas.push(obj(fila));
    const siguiente = str(obj(obj(cuerpo.paging).cursors).after);
    if (!siguiente || !obj(cuerpo.paging).next) break;
    url = new URL(primera.toString());
    url.searchParams.set("after", siguiente);
  }
  return filas;
}

/* ---------------------------------------------------------------- Lecturas */

export interface CuentaPublicador {
  id: string;
  nombre: string;
  activa: boolean;
  moneda: string | null;
  /** Presupuesto diario mínimo de un conjunto, en la unidad mínima de la moneda. null si Meta no lo dijo. */
  presupuestoMinimo: number | null;
}

/** Las cuentas de la tienda y si están activas (una caída no tumba a las demás). */
export async function cuentasDelPublicador(deps: PublicadorDeps): Promise<CuentaPublicador[]> {
  return Promise.all(
    graphsOf(deps).flatMap((graph) => graph.ids.map((id) => ({ graph, id }))).map(async ({ graph, id }) => {
      try {
        const url = new URL(`${raiz(graph)}/act_${id}`);
        url.searchParams.set("fields", "id,name,account_status,currency,min_daily_budget");
        const cuerpo = await leer(graph, "cuenta", url);
        return { id, nombre: str(cuerpo.name) || id, activa: Number(cuerpo.account_status) === 1, moneda: str(cuerpo.currency) || null, presupuestoMinimo: positivo(cuerpo.min_daily_budget) };
      } catch {
        return { id, nombre: id, activa: false, moneda: null, presupuestoMinimo: null };
      }
    }),
  );
}

export interface PermisoDeEscritura {
  /** "si" si todos los tokens pueden; "no" si alguno no; "desconocido" si Meta no lo dice. */
  permiso: "si" | "no" | "desconocido";
  /** Variables (nunca valores) de los tokens sin `ads_management`. */
  sinPermiso: string[];
}

/** ¿Cada token puede crear anuncios? "desconocido" si Meta no lo dice (no bloquea). */
export async function permisoDeEscritura(deps: PublicadorDeps): Promise<PermisoDeEscritura> {
  const porToken = await Promise.all(
    graphsOf(deps).map(async (graph): Promise<"si" | "no" | "desconocido"> => {
      try {
        const cuerpo = await leer(graph, "permisos", new URL(`${raiz(graph)}/me/permissions`));
        const filas = arr(cuerpo.data).map(obj);
        if (!filas.length) return "desconocido";
        return filas.some((f) => str(f.permission) === "ads_management" && str(f.status) === "granted") ? "si" : "no";
      } catch {
        return "desconocido";
      }
    }),
  );
  const graphs = graphsOf(deps);
  const sinPermiso = graphs.filter((_, i) => porToken[i] === "no").map((g) => g.variable);
  return {
    permiso: sinPermiso.length ? "no" : porToken.every((p) => p === "si") ? "si" : "desconocido",
    sinPermiso,
  };
}

export interface CampanaDestino {
  id: string;
  nombre: string;
  estado: string;
  objetivo: string;
  /** El presupuesto está en la campaña (CBO). */
  cbo: boolean;
  puja: string;
}

/** Campañas activas o en pausa de la cuenta, las CBO primero. */
export async function campanasDestino(cuenta: string, deps: PublicadorDeps): Promise<CampanaDestino[]> {
  const graph = graphOf(deps, cuenta);
  const url = new URL(`${cuentaDe(graph, cuenta)}/campaigns`);
  url.searchParams.set("fields", "id,name,effective_status,objective,daily_budget,lifetime_budget,bid_strategy");
  url.searchParams.set("effective_status", JSON.stringify(["ACTIVE", "PAUSED"]));
  url.searchParams.set("limit", "200");
  const filas = await paginas(graph, "campañas", url);
  return filas
    .filter((f) => ID.test(str(f.id)))
    .map((f) => ({
      id: str(f.id),
      nombre: str(f.name),
      estado: str(f.effective_status),
      objetivo: str(f.objective),
      cbo: Number(f.daily_budget) > 0 || Number(f.lifetime_budget) > 0,
      puja: str(f.bid_strategy),
    }))
    .sort((a, b) => Number(b.estado === "ACTIVE") - Number(a.estado === "ACTIVE") || Number(b.cbo) - Number(a.cbo) || a.nombre.localeCompare(b.nombre, "es"));
}

export interface ConjuntoDestino {
  id: string;
  nombre: string;
  campaignId: string;
  estado: string;
  meta: string;
  destino: string;
  /** El número de WhatsApp al que llegan los chats (solo dígitos), si el conjunto lo dice. */
  whatsapp: string | null;
  /** Presupuesto diario del conjunto (unidad mínima de la moneda). null en una CBO. */
  presupuesto: number | null;
  /** Usa un presupuesto TOTAL: Meta no deja pasar su copia a uno diario. */
  presupuestoTotal: boolean;
}

const CAMPOS_CONJUNTO = "id,name,campaign_id,effective_status,optimization_goal,destination_type,promoted_object,daily_budget,lifetime_budget";

function conjuntoDe(f: Json): ConjuntoDestino {
  return {
    id: str(f.id),
    nombre: str(f.name),
    campaignId: str(f.campaign_id),
    estado: str(f.effective_status),
    meta: str(f.optimization_goal),
    destino: str(f.destination_type),
    whatsapp: numeroWhatsapp(obj(f.promoted_object).whatsapp_phone_number),
    presupuesto: positivo(f.daily_budget),
    presupuestoTotal: positivo(f.lifetime_budget) != null,
  };
}

async function conjuntosPor(graph: Graph, cuenta: string, campo: "campaign.id" | "id", ids: string[]): Promise<ConjuntoDestino[]> {
  const url = new URL(`${cuentaDe(graph, cuenta)}/adsets`);
  url.searchParams.set("fields", CAMPOS_CONJUNTO);
  url.searchParams.set("filtering", filtroIn(campo, ids));
  url.searchParams.set("limit", "200");
  return (await paginas(graph, "conjuntos", url)).filter((f) => ID.test(str(f.id))).map(conjuntoDe);
}

/** Los conjuntos de una campaña (sin los borrados ni archivados). */
export async function conjuntosDestino(cuenta: string, campana: string, deps: PublicadorDeps): Promise<ConjuntoDestino[]> {
  const graph = graphOf(deps, cuenta);
  return (await conjuntosPor(graph, cuenta, "campaign.id", [campana])).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

const CAMPOS_ANUNCIO =
  "id,name,effective_status,adset_id,created_time,conversion_domain,creative{id,name,object_type,thumbnail_url,url_tags,object_story_spec,asset_feed_spec,degrees_of_freedom_spec}";

async function anunciosPor(graph: Graph, cuenta: string, campo: "campaign.id" | "adset.id" | "id", ids: string[]): Promise<Json[]> {
  const url = new URL(`${cuentaDe(graph, cuenta)}/ads`);
  url.searchParams.set("fields", CAMPOS_ANUNCIO);
  url.searchParams.set("filtering", filtroIn(campo, ids));
  url.searchParams.set("limit", "100");
  return paginas(graph, "anuncios", url);
}

/**
 * Con qué página y qué cuenta de Instagram sale el anuncio (las de la
 * plantilla), y si el token de Kairo puede anunciar con esa página. Sin ese
 * acceso Meta crea el conjunto pero rechaza cada anuncio al crear el creativo
 * (16/12/2026: código 200, subcódigo 1815199).
 */
export interface IdentidadPlantilla {
  pagina: { id: string; nombre: string | null };
  instagram: { id: string; usuario: string | null } | null;
  /** "desconocido" si Meta no lo dice: no bloquea nada. */
  acceso: "si" | "no" | "desconocido";
  /** Solo con acceso "no": con qué usuario entra Kairo y qué le falta, para arreglarlo en Meta. */
  diagnostico?: DiagnosticoToken;
}

/**
 * Lo que hace falta para arreglar un «sin acceso» sin adivinar: quién es el
 * dueño del token, qué páginas ve y qué permisos de páginas no tiene su token.
 * 16/12/2026: el usuario del sistema tenía la página asignada y Kairo seguía
 * sin poder leerla (Meta pedía `pages_read_engagement`).
 */
export interface DiagnosticoToken {
  /** null si Meta no lo dice. */
  usuario: { id: string; nombre: string | null } | null;
  /** Nombres de las páginas que ve (orden de Meta); null si Meta no las dio. */
  paginas: string[] | null;
  /** La página de la plantilla está entre las suyas, pero sin la tarea de anunciar. */
  sinTareaDeAnuncios: boolean;
  /** Permisos de páginas que su token no tiene ([] = los tiene todos); null si Meta no lo dice. */
  faltan: string[] | null;
  /** Dónde está el token en Kairo: el nombre de la variable, nunca su valor. */
  variable: string;
}

/** Los permisos de páginas que un token necesita para ver la página y crear anuncios con ella. */
export const PERMISOS_DE_PAGINA = ["pages_show_list", "pages_read_engagement", "pages_manage_ads"] as const;

export interface AnuncioPlantilla {
  id: string;
  nombre: string;
  estado: string;
  /** El conjunto donde está: la plantilla puede venir de otro conjunto de la campaña. */
  conjuntoId: string;
  /** null = no sirve de plantilla; `motivo` dice por qué. */
  plantilla: PlantillaCreativo | null;
  motivo: string | null;
  identidad: IdentidadPlantilla | null;
}

interface PaginaDelToken {
  nombre: string | null;
  /** Puede crear anuncios con ella (tarea ADVERTISE o MANAGE, o Meta no dice las tareas). */
  anuncios: boolean;
  instagram: { id: string; usuario: string | null } | null;
}

/**
 * Las páginas asignadas a quien es dueño del token (el usuario del sistema
 * de Kairo), con su Instagram. null si Meta no las da (p. ej. un token sin
 * `pages_show_list`): entonces el acceso queda "desconocido".
 */
async function paginasDelToken(graph: Graph): Promise<Map<string, PaginaDelToken> | null> {
  try {
    const url = new URL(`${raiz(graph)}/me/accounts`);
    url.searchParams.set("fields", "id,name,tasks,instagram_business_account{id,username}");
    url.searchParams.set("limit", "100");
    const mapa = new Map<string, PaginaDelToken>();
    for (const f of await paginas(graph, "páginas del token", url)) {
      if (!ID.test(str(f.id))) continue;
      const tareas = arr(f.tasks).map(str);
      const ig = obj(f.instagram_business_account);
      mapa.set(str(f.id), {
        nombre: str(f.name) || null,
        anuncios: !tareas.length || tareas.includes("ADVERTISE") || tareas.includes("MANAGE"),
        instagram: ID.test(str(ig.id)) ? { id: str(ig.id), usuario: str(ig.username) || null } : null,
      });
    }
    return mapa;
  } catch {
    return null;
  }
}

/** Dueño del token y sus permisos de páginas; cada lectura que falla queda en null. */
async function diagnosticoDelToken(graph: Graph, delToken: Map<string, PaginaDelToken> | null) {
  const yo = new URL(`${raiz(graph)}/me`);
  yo.searchParams.set("fields", "id,name");
  const [dueno, permisos] = await Promise.all([
    leer(graph, "dueño del token", yo).catch(() => null),
    leer(graph, "permisos del token", new URL(`${raiz(graph)}/me/permissions`)).catch(() => null),
  ]);
  const concedidos = permisos ? arr(permisos.data).map(obj).filter((f) => str(f.status) === "granted").map((f) => str(f.permission)) : null;
  return {
    usuario: dueno && ID.test(str(dueno.id)) ? { id: str(dueno.id), nombre: str(dueno.name) || null } : null,
    paginas: delToken ? Array.from(delToken.values(), (p) => p.nombre ?? "sin nombre") : null,
    faltan: concedidos && concedidos.length ? PERMISOS_DE_PAGINA.filter((x) => !concedidos.includes(x)) : null,
    variable: graph.variable,
  };
}

/**
 * Lo ya leído de cada página o Instagram, por token, durante unas horas. Un
 * Instagram de otro negocio no se deja leer nunca (código 100, subcódigo 33):
 * sin recordarlo, cada vez que se elegía la campaña se gastaba una consulta
 * en un error seguro.
 */
const NOMBRES_MS = 6 * 3600_000;
const nombresLeidos = new Map<string, { valor: string | null; hasta: number }>();

/** Para las pruebas: olvida lo leído. */
export const olvidarNombresLeidos = () => nombresLeidos.clear();

/** Un campo de un objeto de Meta, o null si no se puede leer (no corta nada). */
async function campoDe(graph: Graph, id: string, campo: "name" | "username"): Promise<string | null> {
  const clave = `${graph.variable}:${id}:${campo}`;
  const leido = nombresLeidos.get(clave);
  if (leido && leido.hasta > Date.now()) return leido.valor;
  let valor: string | null;
  try {
    const url = new URL(`${raiz(graph)}/${id}`);
    url.searchParams.set("fields", campo);
    valor = str((await leer(graph, "nombre de la identidad", url))[campo]) || null;
  } catch (fallo) {
    // Con el límite de Meta no se sabe si se deja leer: se intenta la próxima vez.
    if (fallo instanceof PublicadorError && fallo.fallo === "limite") return null;
    valor = null;
  }
  nombresLeidos.set(clave, { valor, hasta: Date.now() + NOMBRES_MS });
  return valor;
}

/** Página e Instagram de cada plantilla, con una sola lectura por página o cuenta distinta. */
async function identidades(graph: Graph, plantillas: PlantillaCreativo[], delToken: Map<string, PaginaDelToken> | null) {
  const nombres = new Map<string, Promise<string | null>>();
  const nombre = (id: string, campo: "name" | "username", conocido: string | null | undefined) => {
    if (conocido) return Promise.resolve(conocido);
    if (!nombres.has(id)) nombres.set(id, campoDe(graph, id, campo));
    return nombres.get(id) as Promise<string | null>;
  };
  return Promise.all(
    plantillas.map(async (p): Promise<IdentidadPlantilla> => {
      const pagina = delToken?.get(p.pageId);
      const igConocido = pagina?.instagram?.id === p.instagramUserId ? pagina.instagram.usuario : null;
      const [nombrePagina, usuario] = await Promise.all([
        nombre(p.pageId, "name", pagina?.nombre),
        p.instagramUserId ? nombre(p.instagramUserId, "username", igConocido) : Promise.resolve(null),
      ]);
      return {
        pagina: { id: p.pageId, nombre: nombrePagina },
        instagram: p.instagramUserId ? { id: p.instagramUserId, usuario } : null,
        acceso: !delToken ? "desconocido" : pagina?.anuncios ? "si" : "no",
      };
    }),
  );
}

/** Los anuncios de un conjunto, cada uno leído como posible plantilla (con su página e Instagram). */
export const anunciosDeConjunto = (cuenta: string, conjunto: string, deps: PublicadorDeps) =>
  anunciosComoPlantilla(cuenta, "adset.id", conjunto, deps);

/**
 * Los anuncios de toda una campaña como posibles plantillas: el conjunto de
 * destino puede estar vacío (uno recién creado) y los textos se copian
 * igual de un anuncio de otro conjunto. Meta solo necesita la plantilla por
 * su id: `leerPlantilla` no mira de qué conjunto es.
 */
export const anunciosDeCampana = (cuenta: string, campana: string, deps: PublicadorDeps) =>
  anunciosComoPlantilla(cuenta, "campaign.id", campana, deps);

async function anunciosComoPlantilla(
  cuenta: string,
  campo: "adset.id" | "campaign.id",
  id: string,
  deps: PublicadorDeps,
): Promise<AnuncioPlantilla[]> {
  const graph = graphOf(deps, cuenta);
  const [filas, delToken] = await Promise.all([anunciosPor(graph, cuenta, campo, [id]), paginasDelToken(graph)]);
  const anuncios = filas
    .filter((f) => ID.test(str(f.id)))
    .map((f) => {
      const leida = plantillaDeAnuncio(f);
      return {
        id: str(f.id),
        nombre: str(f.name),
        estado: str(f.effective_status),
        conjuntoId: str(f.adset_id),
        plantilla: "plantilla" in leida ? leida.plantilla : null,
        motivo: "error" in leida ? leida.error : null,
        identidad: null as IdentidadPlantilla | null,
      };
    })
    .sort((a, b) => Number(b.estado === "ACTIVE") - Number(a.estado === "ACTIVE") || a.nombre.localeCompare(b.nombre, "es", { numeric: true }));
  const conPlantilla = anuncios.filter((a) => a.plantilla);
  const leidas = await identidades(graph, conPlantilla.map((a) => a.plantilla as PlantillaCreativo), delToken);
  // Sin acceso: dos lecturas más (una sola vez) para decir qué arreglar en Meta.
  const sinAcceso = leidas.filter((i) => i.acceso === "no");
  if (sinAcceso.length) {
    const comun = await diagnosticoDelToken(graph, delToken);
    for (const i of sinAcceso) i.diagnostico = { ...comun, sinTareaDeAnuncios: Boolean(delToken?.has(i.pagina.id)) };
  }
  conPlantilla.forEach((a, i) => (a.identidad = leidas[i]));
  return anuncios;
}

/** La plantilla de UN anuncio, releída en el servidor. */
export async function leerPlantilla(cuenta: string, anuncio: string, deps: PublicadorDeps): Promise<PlantillaCreativo> {
  const graph = graphOf(deps, cuenta);
  const fila = (await anunciosPor(graph, cuenta, "id", [anuncio])).find((f) => str(f.id) === anuncio);
  if (!fila) throw new PublicadorError("datos", "El anuncio plantilla ya no existe en esa cuenta.", 409);
  const leida = plantillaDeAnuncio(fila);
  if ("error" in leida) throw new PublicadorError("datos", leida.error, 409);
  return leida.plantilla;
}

export interface DestinoLeido {
  conjunto: ConjuntoDestino;
  campana: CampanaDestino;
  /** Anuncios que ya tiene el conjunto (Meta admite 50). */
  anuncios: number;
}

/** El conjunto de destino con su campaña y cuántos anuncios tiene. */
export async function leerDestino(cuenta: string, conjunto: string, deps: PublicadorDeps): Promise<DestinoLeido> {
  const graph = graphOf(deps, cuenta);
  const encontrado = (await conjuntosPor(graph, cuenta, "id", [conjunto])).find((c) => c.id === conjunto);
  if (!encontrado) throw new PublicadorError("datos", "El conjunto de anuncios ya no existe en esa cuenta.", 409);
  const campana = (await campanasDestino(cuenta, deps)).find((c) => c.id === encontrado.campaignId);
  if (!campana) throw new PublicadorError("datos", "La campaña de ese conjunto no está activa ni en pausa.", 409);
  const url = new URL(`${cuentaDe(graph, cuenta)}/ads`);
  url.searchParams.set("fields", "id");
  url.searchParams.set("filtering", filtroIn("adset.id", [conjunto]));
  url.searchParams.set("limit", "100");
  return { conjunto: encontrado, campana, anuncios: (await paginas(graph, "anuncios del conjunto", url)).length };
}

export interface EstadoEnMeta {
  clave: string;
  etiqueta: string;
  motivo: string | null;
  /** Encendido en Meta (`status` ACTIVE), lo haya encendido Kairo o alguien en el Administrador de anuncios. */
  encendido: boolean;
}

/**
 * El estado en Meta (revisión incluida) de los anuncios que creó el Publicador.
 * Solo `filtering` por id: con la lista de `effective_status` como parámetro
 * aparte, Meta contestaba «Invalid parameter» (código 100, subcódigo 1815001)
 * desde el primer anuncio (16/12/2026). Sin esa lista llegan todos menos los
 * borrados y archivados, que se quedan sin dato de Meta. Si Meta rechaza
 * `ad_review_feedback`, se lee una vez más sin el motivo del rechazo.
 */
export async function estadosEnMeta(cuenta: string, anuncios: string[], deps: PublicadorDeps): Promise<Map<string, EstadoEnMeta>> {
  const salida = new Map<string, EstadoEnMeta>();
  const ids = Array.from(new Set(anuncios.filter((id) => ID.test(id))));
  if (!ids.length) return salida;
  const graph = graphOf(deps, cuenta);
  const leerCon = (campos: string) => {
    const url = new URL(`${cuentaDe(graph, cuenta)}/ads`);
    url.searchParams.set("fields", campos);
    url.searchParams.set("filtering", filtroIn("id", ids));
    url.searchParams.set("limit", "100");
    return paginas(graph, "estado de anuncios", url);
  };
  let filas: Json[];
  try {
    filas = await leerCon("id,status,effective_status,ad_review_feedback");
  } catch (fallo) {
    if (!(fallo instanceof PublicadorError) || fallo.fallo !== "rechazado") throw fallo;
    filas = await leerCon("id,status,effective_status");
  }
  for (const f of filas) {
    const estado = estadoEnMeta(f.effective_status);
    salida.set(str(f.id), {
      ...estado,
      motivo: estado.clave === "rechazado" ? motivoDeRechazo(f.ad_review_feedback) : null,
      encendido: str(f.status) === "ACTIVE",
    });
  }
  return salida;
}

/**
 * Cuántos anuncios activos o en revisión tiene cada página que usa la cuenta,
 * contra el tope que Meta le pone según lo que gasta la página. Los anuncios
 * en pausa no cuentan. Si Meta no acepta los campos pedidos, se lee con los
 * que Meta da por omisión.
 */
export async function volumenDeAnuncios(cuenta: string, deps: PublicadorDeps): Promise<VolumenPagina[]> {
  const graph = graphOf(deps, cuenta);
  const leerCon = (campos: string | null) => {
    const url = new URL(`${cuentaDe(graph, cuenta)}/ads_volume`);
    url.searchParams.set("show_breakdown_by_actor", "true");
    if (campos) url.searchParams.set("fields", campos);
    url.searchParams.set("limit", "50");
    return paginas(graph, "anuncios por página", url);
  };
  try {
    return volumenDePaginas(await leerCon("actor_id,actor_name,ads_running_or_in_review_count,limit_on_ads_running_or_in_review"));
  } catch (fallo) {
    if (!(fallo instanceof PublicadorError) || fallo.fallo !== "rechazado") throw fallo;
    return volumenDePaginas(await leerCon(null));
  }
}

/* --------------------------------------------------------------- Escrituras */

/**
 * Copia un conjunto dentro de una campaña que ya existe: hereda la
 * segmentación, las exclusiones, el píxel o el WhatsApp y la puja del original.
 * Queda EN PAUSA y sin anuncios, todavía con el nombre del original y, en una
 * ABO, con su presupuesto: `/copies` no recibe ninguno de los dos
 * (configurarConjunto los pone enseguida). Quien llama guarda el id antes.
 */
export async function copiarConjunto(entrada: { cuenta: string; origen: string; campana: string }, deps: PublicadorDeps): Promise<{ id: string }> {
  const graph = graphOf(deps, entrada.cuenta);
  await pedirTurno(graph, entrada.cuenta, "conjunto");
  const copia = await escribir(graph, "copiar conjunto", `${raiz(graph)}/${entrada.origen}/copies`, {
    campaign_id: entrada.campana,
    deep_copy: "false",
    status_option: "PAUSED",
    rename_options: JSON.stringify({ rename_strategy: "NO_RENAME" }),
  });
  const id = str(copia.copied_adset_id);
  if (!ID.test(id)) throw errorDeCuerpo(graph, "copiar conjunto", 200, copia);
  return { id };
}

/**
 * El nombre y, en una ABO, el presupuesto diario del conjunto recién copiado.
 * Sin presupuesto (CBO) solo cambia el nombre: si Meta no lo acepta se sigue
 * con el del original (`renombrado: false`). Con presupuesto, un fallo corta:
 * nadie debe encender un conjunto con el presupuesto de otro.
 */
export async function configurarConjunto(
  entrada: { cuenta: string; id: string; nombre: string; presupuesto: number | null },
  deps: PublicadorDeps,
): Promise<{ renombrado: boolean }> {
  const graph = graphOf(deps, entrada.cuenta);
  const url = `${raiz(graph)}/${entrada.id}`;
  if (entrada.presupuesto != null) {
    await escribir(graph, "presupuesto del conjunto", url, { name: entrada.nombre, daily_budget: String(entrada.presupuesto), status: "PAUSED" });
    return { renombrado: true };
  }
  try {
    await escribir(graph, "nombrar conjunto", url, { name: entrada.nombre });
    return { renombrado: true };
  } catch (fallo) {
    if (fallo instanceof PublicadorError && esFreno(fallo.fallo)) throw fallo;
    return { renombrado: false };
  }
}

/**
 * ¿Un intento anterior, del que no se supo el resultado, sí creó el conjunto?
 * Se busca en la campaña uno en pausa, nacido en los minutos de ese intento y
 * que no sea de otro lote (`excluir`), tal como sale de crearlo: una copia sin
 * configurar conserva el nombre del original; uno de WhatsApp nace con el
 * nombre, el número y el presupuesto pedidos. Ante la duda, ninguno: crear otro
 * vacío y en pausa es menos grave que tocar un conjunto ajeno.
 */
export async function buscarConjuntoCreado(
  entrada: {
    cuenta: string;
    campana: string;
    desde: string;
    excluir: string[];
    busca: { copiaDe: string; nombre: string } | { deWhatsapp: true; nombre: string; numero: string | null; presupuesto: number | null };
  },
  deps: PublicadorDeps,
): Promise<string | null> {
  const graph = graphOf(deps, entrada.cuenta);
  const url = new URL(`${cuentaDe(graph, entrada.cuenta)}/adsets`);
  url.searchParams.set("fields", "id,name,status,created_time,source_adset_id,daily_budget,destination_type,promoted_object");
  url.searchParams.set("filtering", filtroIn("campaign.id", [entrada.campana]));
  url.searchParams.set("limit", "200");
  // El reloj de Meta y el de Kairo pueden diferir unos segundos.
  const intento = Date.parse(entrada.desde);
  const [desde, hasta] = [intento - 30_000, intento + 10 * 60_000];
  const { busca } = entrada;
  const esElPedido = (f: Json) => {
    if (str(f.name) !== busca.nombre) return false;
    if ("copiaDe" in busca) return str(f.source_adset_id) === busca.copiaDe;
    return (
      str(f.destination_type) === "WHATSAPP" &&
      (!busca.numero || numeroWhatsapp(obj(f.promoted_object).whatsapp_phone_number) === busca.numero) &&
      (busca.presupuesto == null || Number(f.daily_budget) === busca.presupuesto)
    );
  };
  const hallado = (await paginas(graph, "conjunto de un intento anterior", url)).find(
    (f) =>
      ID.test(str(f.id)) &&
      !entrada.excluir.includes(str(f.id)) &&
      str(f.status) === "PAUSED" &&
      Date.parse(str(f.created_time)) >= desde &&
      Date.parse(str(f.created_time)) <= hasta &&
      esElPedido(f),
  );
  return hallado ? str(hallado.id) : null;
}

/** Lo que se copia del conjunto original al crear uno de WhatsApp desde cero. */
const CAMPOS_COPIA_WHATSAPP =
  "optimization_goal,billing_event,destination_type,targeting,promoted_object,attribution_spec,bid_amount,bid_strategy,bid_constraints,daily_min_spend_target,daily_spend_cap,is_dynamic_creative";

/** ¿Meta rechazó la ventana de atribución (y nada más)? */
const rechazoDeAtribucion = (fallo: unknown) =>
  fallo instanceof PublicadorError && fallo.fallo === "rechazado" && /atribuci[oó]n|attribution/i.test(`${fallo.texto} ${fallo.mensajeMeta ?? ""}`);

export interface ConjuntoWhatsappCreado {
  id: string;
  /** La atribución del conjunto original, en palabras (null si no tenía). */
  atribucionOrigen: string | null;
  /** La que quedó en el conjunto nuevo según Meta (null si no se pudo leer). */
  atribucion: string | null;
  /** Meta no aceptó la del original y el conjunto quedó con la que Meta pone por omisión. */
  sinAtribucionDelOrigen: boolean;
}

/**
 * Un conjunto de mensajes a WhatsApp, creado desde cero con la configuración
 * del original (segmentación, exclusiones, meta, puja) dentro de una campaña
 * que ya existe, EN PAUSA y sin anuncios, y con el número elegido. En una ABO
 * lleva `presupuesto` (diario); en una CBO, ninguno.
 *
 * No se usa `/copies`: Meta no deja cambiar el número de un conjunto que ya
 * existe, y el 17/12/2026 rechazó la copia de un conjunto de WhatsApp de
 * Mireva Honduras por la ventana de atribución («usa uno de estos intervalos
 * admitidos: 1 días») aunque el original y otro creado a mano en el
 * Administrador de anuncios tienen 7 días por clic. Se pide primero la misma
 * atribución del original; si Meta la rechaza, se crea sin ella (Meta pone la
 * suya) y se dice cuál quedó. Un rechazo no crea nada, así que el segundo
 * intento no duplica.
 */
export async function crearConjuntoWhatsapp(
  entrada: { cuenta: string; origen: string; campana: string; nombre: string; numero: string | null; presupuesto?: number | null },
  deps: PublicadorDeps,
): Promise<ConjuntoWhatsappCreado> {
  const graph = graphOf(deps, entrada.cuenta);
  const url = new URL(`${raiz(graph)}/${entrada.origen}`);
  url.searchParams.set("fields", CAMPOS_COPIA_WHATSAPP);
  const o = await leer(graph, "leer conjunto original", url);
  const promovido: Json = { ...obj(o.promoted_object) };
  if (entrada.numero && numeroWhatsapp(promovido.whatsapp_phone_number) !== entrada.numero) {
    // El id del número de la página es el del número del original: con otro número sobra.
    delete promovido.page_whatsapp_number_id;
    promovido.whatsapp_phone_number = entrada.numero;
  }
  const params: Record<string, string> = {
    name: entrada.nombre,
    campaign_id: entrada.campana,
    status: "PAUSED",
    optimization_goal: str(o.optimization_goal),
    billing_event: str(o.billing_event),
    destination_type: str(o.destination_type),
    targeting: JSON.stringify(obj(o.targeting)),
    promoted_object: JSON.stringify(promovido),
  };
  for (const campo of ["bid_amount", "daily_min_spend_target", "daily_spend_cap"] as const)
    if (Number(o[campo]) > 0) params[campo] = str(o[campo]);
  if (Object.keys(obj(o.bid_constraints)).length) params.bid_constraints = JSON.stringify(o.bid_constraints);
  if (entrada.presupuesto != null) {
    params.daily_budget = String(entrada.presupuesto);
    // En una CBO la estrategia de puja es de la campaña; en una ABO, de cada conjunto.
    if (str(o.bid_strategy)) params.bid_strategy = str(o.bid_strategy);
  }
  if (o.is_dynamic_creative === true) params.is_dynamic_creative = "true";

  const destino = `${cuentaDe(graph, entrada.cuenta)}/adsets`;
  const atribucion = arr(o.attribution_spec);
  let id: string;
  let sinAtribucionDelOrigen = false;
  if (atribucion.length) {
    try {
      id = await crear(graph, entrada.cuenta, "crear conjunto", destino, { ...params, attribution_spec: JSON.stringify(atribucion) });
    } catch (fallo) {
      if (!rechazoDeAtribucion(fallo)) throw fallo;
      id = await crear(graph, entrada.cuenta, "crear conjunto sin atribución", destino, params);
      sinAtribucionDelOrigen = true;
    }
  } else id = await crear(graph, entrada.cuenta, "crear conjunto", destino, params);

  // El conjunto YA existe: si no se puede leer la atribución que quedó, se sigue sin el dato.
  let quedo: string | null = null;
  try {
    const lectura = new URL(`${raiz(graph)}/${id}`);
    lectura.searchParams.set("fields", "attribution_spec");
    quedo = textoDeAtribucion((await leer(graph, "atribución del conjunto nuevo", lectura)).attribution_spec);
  } catch {
    quedo = null;
  }
  return { id, atribucionOrigen: textoDeAtribucion(atribucion), atribucion: quedo, sinAtribucionDelOrigen };
}

async function crear(graph: Graph, cuenta: string, paso: string, url: string, params: Record<string, string>): Promise<string> {
  await pedirTurno(graph, cuenta, paso === "creativo" || paso === "anuncio" ? paso : "conjunto");
  const cuerpo = await escribir(graph, paso, url, params);
  const id = str(cuerpo.id);
  if (!ID.test(id)) throw errorDeCuerpo(graph, paso, 200, cuerpo);
  return id;
}

/**
 * Crea el creativo. Si Meta rechaza la solicitud y la plantilla trae mejoras de
 * Advantage+, se prueba de nuevo con menos (ver `formasDeMejoras`) sin tocar
 * los textos. Un rechazo no crea nada en Meta, así que probar otra forma no
 * duplica; un fallo de red o de permisos no se reintenta aquí.
 */
async function crearCreativo(
  graph: Graph,
  pub: Pick<Publicacion, "account_id" | "ad_name" | "textos">,
  plantilla: PlantillaCreativo,
  medio: MedioNuevo,
  simple?: boolean,
): Promise<string> {
  const url = `${cuentaDe(graph, pub.account_id)}/adcreatives`;
  const formas = simple ? [plantilla] : formasDeMejoras(plantilla);
  for (let i = 0; i < formas.length; i++) {
    const forma = formas[i];
    try {
      return await crear(graph, pub.account_id, "creativo", url, creativoNuevo(forma, medio, { nombre: pub.ad_name, textos: pub.textos, simple }));
    } catch (fallo) {
      const siguiente = formas[i + 1];
      if (!siguiente || !(fallo instanceof PublicadorError) || fallo.fallo !== "rechazado") throw fallo;
      avisar(graph, "creativo", { reintento: siguiente.mejoras ? "solo las mejoras apagadas" : "sin mejoras de Advantage+" });
    }
  }
  throw new PublicadorError("datos", "No se pudo crear el creativo.");
}

const numero = (valor: unknown): number | null => {
  const n = Number(valor);
  return valor != null && valor !== "" && Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** Abre la sesión de subida por partes de un video. */
async function iniciarSubida(graph: Graph, cuenta: string, bytes: number): Promise<{ videoId: string; avance: AvanceSubida }> {
  const cuerpo = await escribir(graph, "video start", `${cuentaDe(graph, cuenta)}/advideos`, { upload_phase: "start", file_size: String(bytes) });
  const videoId = str(cuerpo.video_id);
  const sesion = str(cuerpo.upload_session_id);
  const desde = numero(cuerpo.start_offset);
  const hasta = numero(cuerpo.end_offset);
  if (!ID.test(videoId) || !ID.test(sesion) || desde == null || hasta == null) throw errorDeCuerpo(graph, "video start", 200, cuerpo);
  return { videoId, avance: { sesion, desde, hasta } };
}

/** Manda a Meta el tramo [desde, hasta) y devuelve el siguiente que pide. */
async function mandarTramo(graph: Graph, cuenta: string, avance: Required<Pick<AvanceSubida, "sesion" | "desde" | "hasta">>, tramo: Buffer): Promise<{ desde: number; hasta: number }> {
  const formulario = new FormData();
  formulario.set("upload_phase", "transfer");
  formulario.set("upload_session_id", avance.sesion);
  formulario.set("start_offset", String(avance.desde));
  formulario.set("video_file_chunk", new Blob([new Uint8Array(tramo)], { type: "application/octet-stream" }), "chunk");
  const cuerpo = await pedir(graph, "video transfer", `${cuentaDe(graph, cuenta)}/advideos`, { method: "POST", body: formulario, timeout: CHUNK_TIMEOUT_MS });
  const desde = numero(cuerpo.start_offset);
  const hasta = numero(cuerpo.end_offset);
  if (desde == null || hasta == null || desde < avance.hasta) throw errorDeCuerpo(graph, "video transfer", 200, cuerpo);
  return { desde, hasta };
}

/**
 * Sube una imagen a la biblioteca de la cuenta y devuelve su hash. Va en
 * `bytes` (Base64), que es la forma que documenta la referencia de adimages.
 */
async function subirImagen(graph: Graph, cuenta: string, bytes: Buffer): Promise<string> {
  const formulario = new FormData();
  formulario.set("bytes", bytes.toString("base64"));
  const cuerpo = await pedir(graph, "imagen", `${cuentaDe(graph, cuenta)}/adimages`, { method: "POST", body: formulario, timeout: CHUNK_TIMEOUT_MS });
  const hash = str(obj(Object.values(obj(cuerpo.images))[0]).hash);
  if (!/^[a-f0-9]{16,64}$/.test(hash)) throw errorDeCuerpo(graph, "imagen", 200, cuerpo);
  return hash;
}

/** "listo", "procesando" o "error" según Meta. */
async function estadoDeVideo(graph: Graph, video: string): Promise<"listo" | "procesando" | "error"> {
  const url = new URL(`${raiz(graph)}/${video}`);
  url.searchParams.set("fields", "status");
  const estado = str(obj(obj(await leer(graph, "video estado", url)).status).video_status);
  return estado === "ready" ? "listo" : estado === "error" || estado === "expired" ? "error" : "procesando";
}

const MINIATURA_MAX_BYTES = 8 * 1024 * 1024;

/** La miniatura que Meta eligió para el video, como bytes. null si no se pudo leer. */
async function miniaturaDeMeta(graph: Graph, video: string): Promise<Buffer | null> {
  try {
    const url = new URL(`${raiz(graph)}/${video}/thumbnails`);
    url.searchParams.set("fields", "uri,is_preferred");
    const filas = arr((await leer(graph, "video miniaturas", url)).data).map(obj);
    const uri = str((filas.find((f) => f.is_preferred === true) ?? filas[0])?.uri);
    let destino: URL;
    try {
      destino = new URL(uri);
    } catch {
      return null;
    }
    // Se baja SIN el token: es un archivo público del CDN de Meta, y el token solo viaja al Graph.
    if (destino.protocol !== "https:" || !/(^|\.)(fbcdn\.net|facebook\.com)$/.test(destino.hostname)) return null;
    const respuesta = await graph.fetcher(destino.toString(), { signal: AbortSignal.timeout(READ_TIMEOUT_MS), cache: "no-store" });
    if (!respuesta.ok || !(respuesta.headers.get("content-type") ?? "").startsWith("image/")) return null;
    const bytes = Buffer.from(await respuesta.arrayBuffer());
    return bytes.length > 0 && bytes.length <= MINIATURA_MAX_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * La portada del video nuevo, subida a la cuenta como imagen. El creativo de
 * video la necesita, y la referencia pide no pasarle una dirección del CDN de
 * Meta: por eso se sube y se usa su hash. Se toma la que eligió Meta y, si no
 * se puede leer, la que generó Drive. null = todavía no hay ninguna.
 */
async function portadaDeVideo(graph: Graph, pub: Publicacion, video: string, deps: PublicadorDeps): Promise<string | null> {
  const bytes =
    (await miniaturaDeMeta(graph, video)) ??
    (await miniaturaDe(pub.drive_file_id, deps.drive, 1280).then(
      (m) => m?.bytes ?? null,
      () => null,
    ));
  return bytes ? subirImagen(graph, pub.account_id, bytes) : null;
}

/* ------------------------------------------------------- Un paso del anuncio */

/** Lo que cambia en el renglón tras un paso. `seguir` = hay que volver a llamar. */
export interface ResultadoPaso {
  cambios: Partial<Pick<Publicacion, "estado" | "avance" | "video_id" | "image_hash" | "creative_id" | "ad_id" | "error">>;
  seguir: boolean;
  /** Hay que esperar tantos segundos y seguir, sin marcar error. `freno` dice por qué. */
  esperaSeg?: number;
  freno?: "limite" | "autenticar" | "ritmo";
  /** El error es pasajero (red, Meta o Drive caídos): vale la pena reintentarlo solo. */
  pasajero?: boolean;
}

/** Guarda el avance a mitad de un paso (la subida de un video dura varias llamadas). */
export type GuardarAvance = (cambios: ResultadoPaso["cambios"]) => Promise<void>;

const error = (texto: string): ResultadoPaso => ({ cambios: { estado: "error", error: texto.slice(0, 500) }, seguir: false });

/**
 * Avanza UN anuncio todo lo que alcance en el presupuesto de tiempo:
 *   pendiente → subir el video (por partes, retomable) o la imagen
 *   procesando → esperar a que Meta procese el video
 *   → crear el creativo y el anuncio EN PAUSA → "creado"
 * Cada id que devuelve Meta se guarda antes de seguir: si la función se corta,
 * la siguiente llamada retoma sin crear nada dos veces.
 */
export async function avanzarPublicacion(
  pub: Publicacion,
  opciones: { simple?: boolean; presupuestoMs?: number },
  guardar: GuardarAvance,
  deps: PublicadorDeps,
): Promise<ResultadoPaso> {
  const ahora = deps.now ?? Date.now;
  const limite = ahora() + (opciones.presupuestoMs ?? PRESUPUESTO_MS);
  const conjunto = pub.adset_id;
  if (!conjunto) return error("El conjunto de anuncios nuevo todavía no se creó en Meta.");
  try {
    const graph = graphOf(deps, pub.account_id);
    let videoId = pub.video_id;
    let imageHash = pub.image_hash;
    let creativeId = pub.creative_id;
    let avance: AvanceSubida = { ...pub.avance };
    let plantilla: PlantillaCreativo | null = null;
    // Cada id ya quedó guardado: cortar aquí y volver a llamar no repite nada.
    const sinTiempo = () => ahora() > limite;
    const pausa = (): ResultadoPaso => ({ cambios: {}, seguir: true });

    if (!creativeId) {
      // 1. El archivo: subirlo a Meta.
      if (pub.tipo === "imagen" && !imageHash) {
        const archivo = await leerCreativo(pub.drive_file_id, deps.drive);
        if (!archivo || archivo.tipo !== "imagen" || archivo.problemas.length || !archivo.size)
          return error(archivo?.problemas[0] ?? "El archivo ya no está en Drive o dejó de ser una imagen.");
        if (pub.drive_md5 && archivo.md5 && archivo.md5 !== pub.drive_md5)
          return error("El archivo cambió en Drive después de armar el lote. Vuelve a elegirlo.");
        const bytes = await descargarTramo(pub.drive_file_id, 0, archivo.size, deps.drive);
        imageHash = await subirImagen(graph, pub.account_id, bytes);
        await guardar({ estado: "subiendo", image_hash: imageHash });
      }
      // `consultas` existe desde que se mandó el "finish": el video ya está entero en Meta.
      if (pub.tipo === "video" && !(videoId && avance.consultas != null)) {
        if (!videoId || !avance.sesion) {
          const archivo = await leerCreativo(pub.drive_file_id, deps.drive);
          if (!archivo || archivo.tipo !== "video" || archivo.problemas.length || !archivo.size)
            return error(archivo?.problemas[0] ?? "El archivo ya no está en Drive o dejó de ser un video.");
          if (pub.drive_md5 && archivo.md5 && archivo.md5 !== pub.drive_md5)
            return error("El archivo cambió en Drive después de armar el lote. Vuelve a elegirlo.");
          const inicio = await iniciarSubida(graph, pub.account_id, archivo.size);
          videoId = inicio.videoId;
          avance = inicio.avance;
          await guardar({ estado: "subiendo", video_id: videoId, avance });
        }
        while ((avance.desde ?? 0) < (avance.hasta ?? 0)) {
          if (ahora() > limite) return { cambios: { estado: "subiendo", video_id: videoId, avance }, seguir: true };
          const desde = avance.desde as number;
          const hasta = avance.hasta as number;
          if (hasta - desde > TRAMO_MAX_BYTES) return error("Meta pidió un tramo demasiado grande para subirlo desde Kairo.");
          const tramo = await descargarTramo(pub.drive_file_id, desde, hasta, deps.drive);
          const siguiente = await mandarTramo(graph, pub.account_id, { sesion: avance.sesion as string, desde, hasta }, tramo);
          avance = { ...avance, ...siguiente };
          await guardar({ estado: "subiendo", video_id: videoId, avance });
          // Cerca del tope de Meta: un tramo por llamada; la pantalla deja aire antes de la siguiente.
          if (cercaDelLimite(graph, pub.account_id) && (avance.desde ?? 0) < (avance.hasta ?? 0))
            return { cambios: { estado: "subiendo", video_id: videoId, avance }, seguir: true };
        }
        await escribir(graph, "video finish", `${cuentaDe(graph, pub.account_id)}/advideos`, {
          upload_phase: "finish",
          upload_session_id: avance.sesion as string,
          title: pub.ad_name,
        });
        avance = { ...avance, consultas: 0 };
        await guardar({ estado: "procesando", video_id: videoId, avance });
        // Recién subido: Meta tarda en procesarlo. Se consulta en la llamada siguiente.
        return { cambios: { estado: "procesando", video_id: videoId, avance }, seguir: true };
      }
      if (sinTiempo()) return pausa();

      // 2. El video: esperar a que Meta lo procese.
      let medio: MedioNuevo;
      if (pub.tipo === "video") {
        const espera = (): ResultadoPaso => ({
          cambios: { estado: "procesando", video_id: videoId, avance: { ...avance, consultas: (avance.consultas ?? 0) + 1 } },
          seguir: true,
        });
        const estado = await estadoDeVideo(graph, videoId as string);
        // Ese video ya no sirve: se suelta para que «Reintentar» lo suba de nuevo.
        if (estado === "error")
          return {
            cambios: { estado: "error", error: "Meta no pudo procesar el video. Revisa el archivo (formato, códec, duración).", video_id: null, avance: {} },
            seguir: false,
          };
        if (estado === "procesando") {
          if ((avance.consultas ?? 0) >= CONSULTAS_MAX) return error("Meta lleva demasiado tiempo procesando el video. Pulsa «Reintentar» para volver a consultarlo.");
          return espera();
        }
        // La portada se guarda en `image_hash` del renglón: si el paso se corta, no se sube dos veces.
        if (!imageHash) {
          imageHash = await portadaDeVideo(graph, pub, videoId as string, deps);
          // Listo pero aún sin portada: Meta (o Drive) la genera unos segundos después.
          if (!imageHash) return espera();
          await guardar({ image_hash: imageHash });
          if (sinTiempo()) return pausa();
        }
        medio = { tipo: "video", videoId: videoId as string, miniaturaHash: imageHash };
      } else medio = { tipo: "imagen", imageHash: imageHash as string };

      // 3. El creativo, con lo que se copia del anuncio plantilla.
      plantilla = await plantillaDe(pub, deps);
      creativeId = await crearCreativo(graph, pub, plantilla, medio, opciones.simple);
      await guardar({ creative_id: creativeId });
      if (sinTiempo()) return pausa();
    }

    // 4. El anuncio, EN PAUSA. Si un intento anterior no supo si Meta lo creó,
    //    primero se mira si ya está en el conjunto.
    //    Se reconoce por su creativo o, si Meta le cambió el id al creativo, por
    //    su nombre (único en el lote) y por haber nacido después que el renglón,
    //    siempre que no sea ya el anuncio de otro renglón.
    //    Si el creativo se creó recién en esta misma llamada, no puede haber ninguno.
    const nombreAnuncio = limpiarNombre(pub.ad_name);
    const nacido = Date.parse(pub.created_at);
    const enElConjunto = pub.creative_id ? await anunciosPor(graph, pub.account_id, "adset.id", [conjunto]) : [];
    let yaEsta = enElConjunto.find((f) => str(obj(f.creative).id) === creativeId);
    if (!yaEsta) {
      const parecidos = enElConjunto.filter((f) => str(f.name) === nombreAnuncio && Number.isFinite(nacido) && Date.parse(str(f.created_time)) >= nacido);
      const ajenos = parecidos.length ? ((await deps.anunciosDeOtros?.(conjunto)) ?? []) : [];
      yaEsta = parecidos.find((f) => !ajenos.includes(str(f.id)));
    }
    const adId = yaEsta
      ? str(yaEsta.id)
      : await crear(
          graph,
          pub.account_id,
          "anuncio",
          `${cuentaDe(graph, pub.account_id)}/ads`,
          anuncioNuevo(plantilla ?? (await plantillaDe(pub, deps)), {
            nombre: pub.ad_name,
            adsetId: conjunto,
            creativeId,
          }),
        );
    return { cambios: { estado: "creado", ad_id: adId, creative_id: creativeId, error: null }, seguir: false };
  } catch (fallo) {
    // Un freno (límite de Meta, cuenta retenida o el ritmo de Kairo): lo ya subido
    // quedó guardado y nada se creó a medias. El anuncio no queda en error.
    if (fallo instanceof PublicadorError && esFreno(fallo.fallo))
      return { cambios: {}, seguir: true, esperaSeg: fallo.esperaSeg ?? ESPERA_SIN_DATO_SEG, freno: fallo.fallo as ResultadoPaso["freno"] };
    if (fallo instanceof PublicadorError) return { ...error(fallo.texto), ...(fallo.fallo === "temporal" ? { pasajero: true } : {}) };
    if (fallo instanceof DriveError)
      return { ...error(textoDeFalloDrive(fallo)), ...(fallo.fallo === "temporal" || fallo.fallo === "limite" ? { pasajero: true } : {}) };
    console.warn("[publicador] paso:", fallo instanceof Error ? fallo.message : fallo);
    return { ...error("Algo falló al publicar este anuncio. Vuelve a intentarlo."), pasajero: true };
  }
}

/** La plantilla del anuncio; en un lote se lee de Meta una sola vez. */
async function plantillaDe(pub: Pick<Publicacion, "account_id" | "plantilla_ad_id">, deps: PublicadorDeps): Promise<PlantillaCreativo> {
  const guardada = deps.plantillas?.get(pub.plantilla_ad_id);
  if (guardada) return guardada;
  const plantilla = await leerPlantilla(pub.account_id, pub.plantilla_ad_id, deps);
  deps.plantillas?.set(pub.plantilla_ad_id, plantilla);
  return plantilla;
}

/** ¿El conjunto ya está encendido en Meta? Si no se puede leer, se enciende igual. */
async function conjuntoEncendido(graph: Graph, cuenta: string, conjunto: string): Promise<boolean> {
  const url = new URL(`${cuentaDe(graph, cuenta)}/adsets`);
  url.searchParams.set("fields", "id,status");
  url.searchParams.set("filtering", filtroIn("id", [conjunto]));
  try {
    const fila = arr((await leer(graph, "estado del conjunto", url)).data).map(obj).find((f) => str(f.id) === conjunto);
    return str(fila?.status) === "ACTIVE";
  } catch {
    return false;
  }
}

/** Lo que envuelve cada escritura al activar: el conector MCP la anota en su auditoría antes de hacerla. */
export type EnvolverEscritura = (recurso: { tipo: "adset" | "ad"; id: string }, escritura: () => Promise<unknown>) => Promise<unknown>;

/**
 * Activa un anuncio que creó el Publicador (y su conjunto, si también es nuevo).
 * Meta deja cambiar un mismo conjunto una vez cada 30 segundos: el conjunto
 * nuevo se enciende una sola vez (`encendidos` se comparte entre los anuncios
 * de una misma activación) y no se toca si ya está encendido. Antes se
 * encendía una vez por anuncio y, en un lote de 4, el 3.º y el 4.º quedaban en
 * pausa con «Meta está limitando las solicitudes» (16/12/2026).
 */
export async function activarPublicacion(
  pub: Publicacion,
  deps: PublicadorDeps,
  encendidos: Set<string> = new Set(),
  envolver: EnvolverEscritura = (_recurso, escritura) => escritura(),
): Promise<{ ok: true } | { ok: false; texto: string; esperaSeg?: number }> {
  try {
    const graph = graphOf(deps, pub.account_id);
    cuentaDe(graph, pub.account_id);
    if (!pub.ad_id) return { ok: false, texto: "Este anuncio todavía no se creó en Meta." };
    if (pub.adset_nuevo && pub.adset_id && !encendidos.has(pub.adset_id)) {
      const conjunto = pub.adset_id;
      if (!(await conjuntoEncendido(graph, pub.account_id, conjunto)))
        await envolver({ tipo: "adset", id: conjunto }, () => escribir(graph, "activar conjunto", `${raiz(graph)}/${conjunto}`, { status: "ACTIVE" }));
      encendidos.add(pub.adset_id);
    }
    const anuncio = pub.ad_id;
    await envolver({ tipo: "ad", id: anuncio }, () => escribir(graph, "activar anuncio", `${raiz(graph)}/${anuncio}`, { status: "ACTIVE" }));
    return { ok: true };
  } catch (fallo) {
    // Con el límite de Meta no es un error del anuncio: la ruta corta ahí y la pantalla reintenta sola.
    if (fallo instanceof PublicadorError && esFreno(fallo.fallo))
      return { ok: false, texto: fallo.texto, esperaSeg: fallo.esperaSeg ?? ESPERA_SIN_DATO_SEG };
    return { ok: false, texto: fallo instanceof PublicadorError ? fallo.texto : "No se pudo activar. Vuelve a intentarlo." };
  }
}
