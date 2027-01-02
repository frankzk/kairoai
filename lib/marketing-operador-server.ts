// Lo que Kairo cambia EN VIVO en Meta Ads para una clave del conector MCP con
// permiso de operar (30/12/2026): encender y pausar, el presupuesto diario y
// duplicar una campaña. Las reglas (permiso, tope, auditoría) están en
// lib/kairo-mcp-operador.ts; aquí solo se lee y se escribe.
//
// Cada objeto se lee POR SU ID antes de tocarlo, con `account_id` y con un campo
// que solo existe en su tipo: si es de otra cuenta, o si el id es de otra cosa,
// no se escribe. Usa el token del portafolio de la cuenta, como el Publicador.
// Nunca borra ni archiva. Pruebas: tests/kairo-mcp-operador.test.ts.
import {
  cuentaDe,
  escribir,
  graphOf,
  leer,
  paginas,
  pedirTurno,
  PublicadorError,
  raiz,
  type Graph,
  type PublicadorDeps,
} from "./marketing-publicador-server";
import type { TipoMeta } from "./kairo-mcp-auditoria";

type Json = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const positivo = (v: unknown): number | null => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const ID = /^\d{1,40}$/;

export interface RecursoMeta {
  tipo: TipoMeta;
  id: string;
  nombre: string;
  /** Lo que alguien configuró: ACTIVE, PAUSED, ARCHIVED o DELETED. */
  estado: string;
  /** Lo que resulta con lo de arriba (CAMPAIGN_PAUSED, PENDING_REVIEW…). */
  efectivo: string;
  /** En un conjunto o un anuncio. */
  campaignId: string | null;
  /** En un anuncio. */
  adsetId: string | null;
  /** Presupuesto diario propio (unidad mínima); null si no tiene. */
  diario: number | null;
  /** Tiene un presupuesto TOTAL propio. */
  total: boolean;
}

/** El último campo de cada uno solo existe en ese tipo: con el id de otra cosa, Meta rechaza la lectura. */
const CAMPOS: Record<TipoMeta, string> = {
  campaign: "id,name,account_id,status,effective_status,daily_budget,lifetime_budget,objective",
  adset: "id,name,account_id,campaign_id,status,effective_status,daily_budget,lifetime_budget,optimization_goal",
  ad: "id,name,account_id,campaign_id,adset_id,status,effective_status,creative{id}",
};
const PROPIO: Record<TipoMeta, string> = { campaign: "objective", adset: "optimization_goal", ad: "creative" };

const recursoDe = (f: Json, tipo: TipoMeta): RecursoMeta => ({
  tipo,
  id: str(f.id),
  nombre: str(f.name),
  estado: str(f.status),
  efectivo: str(f.effective_status),
  campaignId: tipo === "campaign" ? null : str(f.campaign_id) || null,
  adsetId: tipo === "ad" ? str(f.adset_id) || null : null,
  diario: tipo === "ad" ? null : positivo(f.daily_budget),
  total: tipo !== "ad" && positivo(f.lifetime_budget) != null,
});

/**
 * Una campaña, un conjunto o un anuncio de ESA cuenta. null = no existe, es de
 * otra cuenta o el id es de otra cosa. Lanza si Meta frena o no contesta: sin
 * saber de quién es, no se toca.
 */
export async function leerRecurso(cuenta: string, tipo: TipoMeta, id: string, deps: PublicadorDeps): Promise<RecursoMeta | null> {
  const graph = graphOf(deps, cuenta);
  const url = new URL(`${raiz(graph)}/${id}`);
  url.searchParams.set("fields", CAMPOS[tipo]);
  let f: Json;
  try {
    f = await leer(graph, "leer por id", url);
  } catch (error) {
    if (error instanceof PublicadorError && (error.fallo === "rechazado" || error.fallo === "permiso")) return null;
    throw error;
  }
  if (str(f.id) !== id || str(f.account_id).replace(/^act_/, "") !== cuenta || f[PROPIO[tipo]] === undefined) return null;
  return recursoDe(f, tipo);
}

const PAGINA = 200;
/** Las páginas que lee `paginas` como mucho, llenas: puede haber más sin leer. */
const CONJUNTOS_MAX = PAGINA * 5;

/** Los conjuntos de una campaña que empiezan a gastar en cuanto ella se enciende (los que no están en pausa por sí mismos). null = son demasiados para leerlos todos. */
export async function conjuntosQueGastarian(cuenta: string, campana: string, deps: PublicadorDeps): Promise<RecursoMeta[] | null> {
  const graph = graphOf(deps, cuenta);
  const url = new URL(`${raiz(graph)}/${campana}/adsets`);
  url.searchParams.set("fields", CAMPOS.adset);
  // Con la campaña en pausa sus conjuntos encendidos están en CAMPAIGN_PAUSED.
  url.searchParams.set("effective_status", JSON.stringify(["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "IN_PROCESS", "WITH_ISSUES"]));
  url.searchParams.set("limit", String(PAGINA));
  const filas = await paginas(graph, "conjuntos de la campaña", url);
  if (filas.length >= CONJUNTOS_MAX) return null;
  return filas.map((f) => recursoDe(f, "adset")).filter((c) => c.estado === "ACTIVE");
}

/** Lo que puede estar gastando ahora: en revisión o con un problema también cuenta. */
const GASTANDO = JSON.stringify(["ACTIVE", "IN_PROCESS", "WITH_ISSUES"]);
/**
 * Los presupuestos diarios activos de una cuenta: el de cada campaña CBO y el de
 * cada conjunto ABO. null = son demasiados para leerlos todos. Un presupuesto
 * total no tiene valor diario y no suma.
 */
export async function presupuestosActivos(cuenta: string, deps: PublicadorDeps): Promise<Map<string, number> | null> {
  const graph = graphOf(deps, cuenta);
  const leidos = await Promise.all(
    (["campaign", "adset"] as const).map(async (tipo) => {
      const url = new URL(`${cuentaDe(graph, cuenta)}/${tipo}s`);
      url.searchParams.set("fields", CAMPOS[tipo]);
      url.searchParams.set("effective_status", GASTANDO);
      url.searchParams.set("limit", String(PAGINA));
      return paginas(graph, "presupuestos activos", url).then((l) => l.map((f) => recursoDe(f, tipo)));
    }),
  );
  if (leidos.some((l) => l.length >= CONJUNTOS_MAX)) return null;
  return new Map(leidos.flat().flatMap((r) => (r.diario != null ? [[r.id, r.diario] as [string, number]] : [])));
}

/** Meta contesta `success: true` a un cambio. Con otra cosa no se sabe si quedó. */
async function cambiar(graph: Graph, paso: string, id: string, params: Record<string, string>): Promise<void> {
  const r = await escribir(graph, paso, `${raiz(graph)}/${id}`, params);
  if (r.success !== true) throw new PublicadorError("temporal", "Meta contestó algo que no se entiende: no se sabe si el cambio quedó. Vuelve a consultarlo antes de repetir.");
}

/** Enciende o pausa. Nunca otro estado. */
export function ponerEstado(cuenta: string, id: string, estado: "ACTIVE" | "PAUSED", deps: PublicadorDeps): Promise<void> {
  return cambiar(graphOf(deps, cuenta), estado === "ACTIVE" ? "activar (conector)" : "activar o pausar (conector)", id, { status: estado });
}

export function ponerPresupuesto(cuenta: string, id: string, diario: number, deps: PublicadorDeps): Promise<void> {
  return cambiar(graphOf(deps, cuenta), "presupuesto (conector)", id, { daily_budget: String(diario) });
}

/**
 * Copia una campaña SIN sus conjuntos ni anuncios (`deep_copy: false`), en pausa.
 * Hereda objetivo, categorías especiales, puja y presupuesto de la original. Sale
 * con el nombre de ella y la marca del pedido; configurarCampana pone lo pedido enseguida.
 * https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group/copies/
 */
export async function copiarCampana(cuenta: string, base: string, marca: string, deps: PublicadorDeps): Promise<string> {
  const graph = graphOf(deps, cuenta);
  await pedirTurno(graph, cuenta, "conjunto");
  const copia = await escribir(graph, "copiar campaña", `${raiz(graph)}/${base}/copies`, {
    deep_copy: "false",
    status_option: "PAUSED",
    rename_options: JSON.stringify({ rename_strategy: "ONLY_TOP_LEVEL_RENAME", rename_suffix: marca }),
  });
  const id = str(copia.copied_campaign_id);
  if (!ID.test(id)) throw new PublicadorError("temporal", "Meta no dijo el id de la campaña nueva.");
  return id;
}

/** El nombre y, en una CBO, el presupuesto diario. Vuelve a pedir la pausa: nada queda encendido por heredar. */
export function configurarCampana(entrada: { cuenta: string; id: string; nombre: string; presupuesto: number | null }, deps: PublicadorDeps): Promise<void> {
  return cambiar(graphOf(deps, entrada.cuenta), "configurar campaña", entrada.id, {
    name: entrada.nombre,
    status: "PAUSED",
    ...(entrada.presupuesto != null ? { daily_budget: String(entrada.presupuesto) } : {}),
  });
}

/**
 * Se perdió la respuesta de una copia: ¿la creó? Cada pedido pone su propia marca
 * en el nombre, así que nunca se toma la copia de otro pedido.
 */
export async function buscarCopia(entrada: { cuenta: string; base: string; marca: string }, deps: PublicadorDeps): Promise<string | null> {
  const graph = graphOf(deps, entrada.cuenta);
  const url = new URL(`${cuentaDe(graph, entrada.cuenta)}/campaigns`);
  url.searchParams.set("fields", "id,name,status,source_campaign_id");
  url.searchParams.set("effective_status", JSON.stringify(["PAUSED", "IN_PROCESS"]));
  url.searchParams.set("limit", "200");
  const hallada = (await paginas(graph, "campaña de un intento anterior", url)).find(
    (f) => ID.test(str(f.id)) && str(f.source_campaign_id) === entrada.base && str(f.status) === "PAUSED" && str(f.name).endsWith(entrada.marca),
  );
  return hallada ? str(hallada.id) : null;
}
