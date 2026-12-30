// Herramientas del conector MCP que ESCRIBEN: el Publicador de Marketing
// (30/12/2026). Dejan lotes de anuncios en la cola del servidor
// (lib/marketing-publicador-cola.ts), que los crea en Meta EN PAUSA.
//
// Solo las ve una clave con el permiso de publicar, y solo sirven en las
// tiendas de ese permiso (kairo_mcp_keys.tiendas_publicar). Las demás claves
// siguen siendo de solo lectura.
//
// Aquí NO existe activar, y no debe agregarse: con este permiso todo queda en
// pausa. Encender, pausar y cambiar presupuestos es OTRO permiso, con sus propias
// herramientas (lib/kairo-mcp-operador.ts). Este archivo tampoco importa la
// función que activa; lo comprueba tests/kairo-mcp-publicador.test.ts.
import { carpetaDeEnlace, palabrasDeBusqueda } from "./drive";
import { DriveError, driveConfigurado, listarCreativos, listarSubcarpetas, textoDeFalloDrive } from "./drive-server";
import { McpToolError, type McpTool } from "./kairo-mcp";
import type { McpContext, McpStore } from "./kairo-mcp-marketing";
import { excedeElTope } from "./kairo-mcp-tope";
import { ANUNCIOS_POR_CONJUNTO, LOTE_MAX_SERVIDOR, minutosAlRitmoTexto, presupuestoEnTexto, validarPedido, type EstadoPublicacion, type Publicacion } from "./marketing-publicador";
import { crearLote, enMarcha, estadoDeLotes, reintentarFallidos, type EstadoDeLote } from "./marketing-publicador-cola";
import { cancelarLoRestante, leerLote, publicacionesEnMarcha, PublicadorSinTabla, publicadosPorMd5 } from "./marketing-publicador-db";
import {
  anunciosDeCampana,
  campanasDestino,
  conjuntosDestino,
  cuentasDelPublicador,
  PublicadorError,
  type PublicadorDeps,
} from "./marketing-publicador-server";
import { marketingStoreInfo } from "./marketing-stores";

export interface McpPublicadorContext extends McpContext {
  /** Tiendas donde la clave puede crear anuncios en pausa. */
  publicar: McpStore[];
  /** Quién queda anotado en cada anuncio: «mcp-3:Grok Bot». */
  autor: string;
  /** Lo más, en USD al día, que la clave puede ponerle a un conjunto nuevo. */
  tope: number;
  /** Tiendas donde además opera en vivo. Aquí solo cambia lo que se le dice que siga. */
  operar?: McpStore[];
}

type Args = Record<string, unknown>;
export const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : "");
export const idMeta = (v: unknown, campo: string): string => {
  const id = texto(v).replace(/^act_/, "");
  if (!/^\d{1,40}$/.test(id)) throw new McpToolError(`«${campo}» debe ser un id de Meta (solo números, como texto).`);
  return id;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** La tienda del pedido. Consultar también se puede en las tiendas donde la clave solo opera; crear, no. */
function tiendaDe(args: Args, ctx: McpPublicadorContext, consulta = false): McpStore {
  const pedida = texto(args.tienda).toLowerCase();
  const suyas = consulta ? [...ctx.publicar, ...(ctx.operar ?? []).filter((o) => !ctx.publicar.some((p) => p.code === o.code))] : ctx.publicar;
  if (!pedida && suyas.length === 1) return suyas[0];
  const tienda = suyas.find((s) => s.code === pedida);
  if (!tienda) throw new McpToolError(`Esta clave puede ${consulta ? "consultar esto" : "publicar"} en: ${suyas.map((s) => `"${s.code}" (${s.label})`).join(", ")}. Indica «tienda» con uno de esos códigos.`);
  return tienda;
}

/** Los fallos con un texto pensado para la persona llegan al asistente; cualquier otro va genérico. */
export async function conTextos<T>(tarea: () => Promise<T>, siNo: string): Promise<T> {
  try {
    return await tarea();
  } catch (error) {
    if (error instanceof McpToolError) throw error;
    if (error instanceof PublicadorError) throw new McpToolError(`${error.texto}${error.esperaSeg ? ` Vuelve a intentarlo en ${error.esperaSeg} segundos.` : ""}`);
    if (error instanceof DriveError) throw new McpToolError(textoDeFalloDrive(error));
    if (error instanceof PublicadorSinTabla) throw new McpToolError(error.message);
    console.error("[mcp] publicador:", error instanceof Error ? error.name : "error");
    throw new McpToolError(siNo);
  }
}

/**
 * La carpeta de Drive: la que manda el asistente o, sin ella, la de la tienda
 * (PUBLICADOR_CARPETA_CR / _HN / _SV, opcional).
 */
function carpetaDe(args: Args, tienda: McpStore): string | null {
  const pedida = texto(args.carpeta_drive);
  const deLaTienda = process.env[`PUBLICADOR_CARPETA_${tienda.code.split("-").pop()?.toUpperCase()}`];
  const carpeta = carpetaDeEnlace(pedida || deLaTienda);
  if (pedida && !carpeta) throw new McpToolError("«carpeta_drive» debe ser el enlace o el id de una carpeta de Google Drive (no de un archivo).");
  return carpeta;
}

/* ------------------------------------------------------ 1. Listar recursos */

async function listarRecursos(args: Args, ctx: McpPublicadorContext) {
  const tienda = tiendaDe(args, ctx, true);
  const deps: PublicadorDeps = { store: tienda.code };
  const cuentas = await cuentasDelPublicador(deps);
  const cuentaId = texto(args.ad_account_id) ? idMeta(args.ad_account_id, "ad_account_id") : null;
  const campanaId = texto(args.campaign_id) ? idMeta(args.campaign_id, "campaign_id") : null;
  if (campanaId && !cuentaId) throw new McpToolError("Para ver una campaña indica también «ad_account_id».");
  const cuenta = cuentaId ? cuentas.find((c) => c.id === cuentaId) : null;
  if (cuentaId && !cuenta) throw new McpToolError("Esa cuenta publicitaria no es de esta tienda.");
  const dinero = (minimo: number | null) => (minimo == null ? null : { valor: minimo, texto: presupuestoEnTexto(minimo, cuenta?.moneda) });

  const salida: Record<string, unknown> = {
    tienda: tienda.code,
    cuentas: cuentas.map((c) => ({
      ad_account_id: c.id,
      nombre: c.nombre,
      activa: c.activa,
      moneda: c.moneda,
      daily_budget_minimo: c.presupuestoMinimo == null ? null : { valor: c.presupuestoMinimo, texto: presupuestoEnTexto(c.presupuestoMinimo, c.moneda) },
    })),
  };
  if (cuentaId && !campanaId)
    salida.campanas = (await campanasDestino(cuentaId, deps)).map((c) => ({ campaign_id: c.id, nombre: c.nombre, estado: c.estado, presupuesto_en: c.cbo ? "campaña (CBO)" : "conjuntos (ABO)" }));
  if (cuentaId && campanaId) {
    const campana = (await campanasDestino(cuentaId, deps)).find((c) => c.id === campanaId);
    if (!campana) throw new McpToolError("Esa campaña no está activa ni en pausa en esa cuenta.");
    const [conjuntos, anuncios] = await Promise.all([conjuntosDestino(cuentaId, campanaId, deps), anunciosDeCampana(cuentaId, campanaId, deps)]);
    salida.campana = {
      campaign_id: campana.id,
      nombre: campana.nombre,
      estado: campana.estado,
      presupuesto_en: campana.cbo ? "campaña (CBO)" : "conjuntos (ABO)",
      conjunto_nuevo: campana.cbo ? "Sin daily_budget: usa el de la campaña." : "daily_budget obligatorio.",
    };
    salida.conjuntos = conjuntos.map((c) => ({
      conjunto_id: c.id,
      nombre: c.nombre,
      estado: c.estado,
      destino: c.destino || null,
      whatsapp: c.whatsapp,
      daily_budget: dinero(c.presupuesto),
      ...(c.presupuestoTotal ? { nota: "Usa un presupuesto total: no sirve de base para un conjunto nuevo en ABO." } : {}),
    }));
    salida.anuncios_plantilla = anuncios
      .filter((a) => a.plantilla)
      .map((a) => ({
        anuncio_plantilla_id: a.id,
        nombre: a.nombre,
        estado: a.estado,
        conjunto_id: a.conjuntoId,
        destino: a.plantilla?.destino,
        // Lo que hereda un anuncio nuevo si el lote no manda otros textos.
        textos_principales: a.plantilla?.cuerpos ?? [],
        titulos: a.plantilla?.titulos ?? [],
        descripciones: a.plantilla?.descripciones ?? [],
        cta: a.plantilla?.boton?.type ?? null,
        enlace: a.plantilla?.enlace ?? null,
        // Sin acceso a la página, Meta rechaza cada anuncio al crearlo.
        acceso_a_la_pagina: a.identidad?.acceso ?? "desconocido",
      }));
    if (!conjuntos.length)
      salida.nota = "Esta campaña todavía no tiene conjuntos. Para marketing_pub_crear_lote usa modo \"nuevo_conjunto\" con conjunto_base_id y anuncio_plantilla_id de otra campaña de la misma cuenta, con el mismo objetivo y el presupuesto en el mismo lugar (la campaña que duplicaste sirve).";
  }

  const carpeta = carpetaDe(args, tienda);
  if (carpeta) {
    const limite = Math.max(1, Math.min(300, Number(args.limite) || 100));
    const tipo = args.tipo === "video" || args.tipo === "imagen" ? args.tipo : null;
    const [{ creativos, incompleta }, dentro] = await Promise.all([
      listarCreativos(carpeta, undefined, {
        palabras: palabrasDeBusqueda(texto(args.buscar)),
        orden: args.orden === "nombre" ? "nombre" : "reciente",
        tipo,
      }),
      // Si las subcarpetas no se pueden leer, los archivos llegan igual.
      listarSubcarpetas(carpeta).catch(() => null),
    ]);
    salida.subcarpetas = dentro?.subcarpetas.map((c) => ({ drive_folder_id: c.id, nombre: c.nombre, modificado: c.modificada })) ?? null;
    if (!dentro) salida.subcarpetas_nota = "No se pudieron leer las subcarpetas. Vuelve a intentarlo.";
    else if (dentro.incompleta) salida.subcarpetas_nota = "Hay más subcarpetas: estas son las 200 modificadas más hace poco.";
    if (args.orden !== "nombre") creativos.sort((a, b) => (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""));
    const publicados = await publicadosPorMd5(marketingStoreInfo(tienda.code).id, creativos.map((c) => c.md5 ?? "")).catch(() => new Map());
    const lista = args.solo_nuevos === true ? creativos.filter((c) => !(c.md5 && publicados.has(c.md5))) : creativos;
    salida.archivos = lista.slice(0, limite).map((c) => ({
      drive_file_id: c.id,
      nombre: c.name,
      tipo: c.tipo,
      modificado: c.modifiedTime,
      proporcion: c.proporcion,
      ya_publicado: (c.md5 && publicados.get(c.md5)?.ultimo.fecha) || null,
      ...(c.problemas.length ? { problemas: c.problemas } : {}),
    }));
    salida.archivos_total = incompleta ? `más de ${lista.length}` : lista.length;
  } else {
    const drive = driveConfigurado();
    salida.subcarpetas = null;
    salida.archivos = null;
    salida.archivos_nota = drive.listo
      ? `Manda «carpeta_drive» (enlace de la carpeta) para ver sus archivos. Debe estar compartida como lector con ${drive.correo}.`
      : (drive.motivo ?? "Google Drive no está configurado en Kairo.");
  }
  return salida;
}

/* --------------------------------------------------------- 2. Crear un lote */

const lista = (v: unknown, campo: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new McpToolError(`«${campo}» debe ser una lista de textos.`);
  return v as string[];
};

async function crear(args: Args, ctx: McpPublicadorContext) {
  const tienda = tiendaDe(args, ctx);
  if (args.modo !== "nuevo_conjunto" && args.modo !== "conjunto_existente") throw new McpToolError("«modo» debe ser \"nuevo_conjunto\" o \"conjunto_existente\".");
  const nuevo = args.modo === "nuevo_conjunto";
  const campana = idMeta(args.campaign_id, "campaign_id");
  const conPresupuesto = args.daily_budget !== undefined && args.daily_budget !== null;
  if (!nuevo && conPresupuesto) throw new McpToolError("Con \"conjunto_existente\" no va «daily_budget»: Kairo no cambia el presupuesto de un conjunto que ya existe.");
  const t = args.textos && typeof args.textos === "object" && !Array.isArray(args.textos) ? (args.textos as Args) : {};
  const validado = validarPedido(
    {
      cuenta: idMeta(args.ad_account_id, "ad_account_id"),
      plantillaAd: idMeta(args.anuncio_plantilla_id, "anuncio_plantilla_id"),
      destino: nuevo
        ? {
            tipo: "conjunto_nuevo",
            campaignId: campana,
            adsetOrigen: idMeta(args.conjunto_base_id, "conjunto_base_id"),
            nombre: args.nombre_conjunto,
            ...(conPresupuesto ? { presupuesto: args.daily_budget } : {}),
            ...(texto(args.whatsapp) ? { whatsapp: texto(args.whatsapp) } : {}),
          }
        : { tipo: "conjunto", adsetId: idMeta(args.conjunto_id, "conjunto_id") },
      archivos: (lista(args.drive_file_ids, "drive_file_ids") ?? []).map((id) => ({ id: id.trim() })),
      textos: {
        ...(t.textos_principales !== undefined ? { cuerpos: lista(t.textos_principales, "textos.textos_principales") } : {}),
        ...(t.titulos !== undefined ? { titulos: lista(t.titulos, "textos.titulos") } : {}),
        ...(t.descripciones !== undefined ? { descripciones: lista(t.descripciones, "textos.descripciones") } : {}),
        ...(texto(t.enlace) ? { enlace: texto(t.enlace) } : {}),
      },
    },
    { maximo: LOTE_MAX_SERVIDOR, sinNombres: true },
  );
  if ("error" in validado) throw new McpToolError(validado.error);

  const { lote, publicaciones, conjuntos, moneda } = await crearLote(
    {
      storeId: marketingStoreInfo(tienda.code).id,
      autor: ctx.autor,
      pedido: validado.pedido,
      repetir: args.permitir_repetidos === true,
      campana,
      revisarPresupuesto: (presupuesto, moneda) => excedeElTope(tienda.code, presupuesto, moneda, ctx.tope),
    },
    { store: tienda.code },
  );
  const destino = validado.pedido.destino;
  const presupuesto = destino.tipo === "conjunto_nuevo" ? (destino.presupuesto ?? null) : null;
  return {
    lote_id: lote,
    encolados: publicaciones.length,
    estado_al_crearse: "PAUSED",
    conjuntos_nuevos: conjuntos,
    ...(presupuesto != null
      ? {
          daily_budget_por_conjunto: presupuestoEnTexto(presupuesto, moneda),
          daily_budget_total_si_se_activan_todos: presupuestoEnTexto(presupuesto * conjuntos.length, moneda),
        }
      : {}),
    ritmo: minutosAlRitmoTexto(publicaciones.length * 2 + conjuntos.length),
    siguiente:
      "Kairo empieza en menos de un minuto. Consulta marketing_pub_estado_lote con este lote_id. " +
      (ctx.operar?.some((s) => s.code === tienda.code) ? "Cuando estén creados, enciéndelos con marketing_pub_activar_lote." : "Los anuncios los activa una persona en Kairo o en Ads Manager."),
  };
}

/* ------------------------------------------------------ 3. Estado de un lote */

const ESTADO: Record<EstadoPublicacion, string> = {
  pendiente: "pendiente",
  subiendo: "subiendo",
  procesando: "procesando_video",
  creado: "creado_en_pausa",
  activo: "activado",
  error: "fallido",
  cancelado: "descartado",
};

const anuncioDe = (p: Publicacion) => ({
  archivo: p.drive_file_name,
  drive_file_id: p.drive_file_id,
  anuncio: p.ad_name,
  estado: ESTADO[p.estado],
  ...(p.adset_id ? { adset_id: p.adset_id } : {}),
  ...(p.ad_id ? { ad_id: p.ad_id } : {}),
  ...(p.error ? { [p.estado === "error" ? "error" : "ultimo_error"]: p.error } : {}),
  ...(enMarcha(p) && p.siguiente_intento && Date.parse(p.siguiente_intento) > Date.now() ? { proximo_intento: p.siguiente_intento } : {}),
});

function alertaDe(l: EstadoDeLote): string | null {
  if (!l.pausa) return null;
  return l.pausa.motivo === "autenticar"
    ? `Meta retuvo la cuenta ${l.cuenta} y pide autenticarla. Una persona debe entrar al Administrador de anuncios con la cuenta de Facebook que la administra y completar el aviso «Autentica tu cuenta». Kairo vuelve a probar solo a las ${l.pausa.hasta}; ningún anuncio perdió intentos.`
    : `La cuenta ${l.cuenta} llegó al límite de solicitudes de Meta. Kairo sigue solo a las ${l.pausa.hasta}.`;
}

function resumenDe(l: EstadoDeLote, detalle: string) {
  const totales: Record<string, number> = {};
  for (const p of l.publicaciones) totales[ESTADO[p.estado]] = (totales[ESTADO[p.estado]] ?? 0) + 1;
  const pendientes = l.publicaciones.filter(enMarcha).length;
  const visibles = detalle === "todo" ? l.publicaciones : detalle === "problemas" ? l.publicaciones.filter((p) => p.error) : [];
  return {
    lote_id: l.lote,
    ad_account_id: l.cuenta,
    campana: l.campana,
    terminado: pendientes === 0,
    total: l.publicaciones.length,
    totales,
    alerta: alertaDe(l),
    ...(l.avisos.length ? { avisos: l.avisos } : {}),
    ...(pendientes ? { minutos_minimos_que_faltan: l.minutosMinimos } : {}),
    conjuntos_nuevos: l.conjuntos.map((c) => ({
      nombre: c.nombre,
      estado: c.estado === "listo" ? "creado_en_pausa" : c.estado === "error" ? "fallido" : "pendiente",
      adset_id: c.adset_id,
      ...(c.error ? { error: c.error } : {}),
    })),
    ...(detalle === "resumen" ? {} : { anuncios: visibles.map(anuncioDe) }),
  };
}

export const loteId = (args: Args): string => {
  const id = texto(args.lote_id).toLowerCase();
  if (!UUID.test(id)) throw new McpToolError("«lote_id» no es válido: usa el que devolvió marketing_pub_crear_lote.");
  return id;
};
export const NO_EXISTE = "Ese lote no existe en esta tienda.";

async function estado(args: Args, ctx: McpPublicadorContext) {
  const storeId = marketingStoreInfo(tiendaDe(args, ctx, true).code).id;
  if (!texto(args.lote_id)) {
    const lotes = await estadoDeLotes(storeId, await publicacionesEnMarcha(storeId));
    return { lotes_en_curso: lotes.map((l) => resumenDe(l, "resumen")) };
  }
  const filas = await leerLote(storeId, loteId(args));
  if (!filas.length) throw new McpToolError(NO_EXISTE);
  const [l] = await estadoDeLotes(storeId, filas);
  return resumenDe(l, args.detalle === "resumen" || args.detalle === "problemas" ? args.detalle : "todo");
}

/* ------------------------------------------------- 4. Reintentar lo que falló */

async function reintentar(args: Args, ctx: McpPublicadorContext) {
  const storeId = marketingStoreInfo(tiendaDe(args, ctx).code).id;
  const lote = loteId(args);
  const r = await reintentarFallidos(storeId, lote);
  if (!r) throw new McpToolError(NO_EXISTE);
  return {
    lote_id: lote,
    reencolados: r.reencolados,
    ...(r.ocupados ? { sin_tocar: r.ocupados } : {}),
    ...(r.repuestos ? { omitidos_por_repetidos: r.repuestos, motivo_omitidos: "Ese archivo ya se volvió a pedir después en la misma campaña, en otro lote." } : {}),
    nota: r.reencolados ? "Los ya creados no se tocaron. Kairo retoma en menos de un minuto." : "No había anuncios fallidos para reintentar.",
  };
}

/* ------------------------------------------------- 5. Cancelar lo que falta */

async function cancelar(args: Args, ctx: McpPublicadorContext) {
  if (args.solo_pendientes !== undefined && typeof args.solo_pendientes !== "boolean") throw new McpToolError("«solo_pendientes» debe ser true o false.");
  const storeId = marketingStoreInfo(tiendaDe(args, ctx).code).id;
  const lote = loteId(args);
  if (!(await leerLote(storeId, lote)).length) throw new McpToolError(NO_EXISTE);
  const estados: EstadoPublicacion[] = args.solo_pendientes === false ? ["pendiente", "error", "subiendo", "procesando"] : ["pendiente", "error"];
  const descartados = await cancelarLoRestante(storeId, lote, Date.now(), estados);
  // Se relee: lo que la cola estaba trabajando en ese momento sigue.
  const filas = await leerLote(storeId, lote);
  const [l] = await estadoDeLotes(storeId, filas);
  const siguen = filas.filter((p) => enMarcha(p) || (p.estado === "error" && !p.ad_id)).length;
  const enMeta = filas.filter((p) => p.ad_id).length;
  return {
    lote_id: lote,
    descartados,
    ...(siguen ? { siguen_en_curso: siguen } : {}),
    ya_creados_en_meta: enMeta,
    ...(l?.avisos.length ? { avisos: l.avisos } : {}),
    nota: [
      descartados ? "La cola ya no va a trabajar los descartados." : "No había nada más que descartar.",
      siguen
        ? args.solo_pendientes === false
          ? "Los que siguen se estaban trabajando en este momento: repite la llamada en un minuto."
          : "Los que siguen ya se estaban subiendo: con solo_pendientes=false también se descartan."
        : "",
      enMeta ? "Lo que ya se creó en Meta no se tocó." : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/* ------------------------------------------------------------------ Registro */

const TIENDA = { type: "string", description: "Código de la tienda (mireva-cr, mireva-hn, mireva-sv). Opcional si la clave publica en una sola." };
const LEER = "No se pudieron leer los datos del Publicador. Vuelve a intentarlo en unos segundos.";

export const PUBLICADOR_TOOLS: McpTool<McpPublicadorContext>[] = [
  {
    name: "marketing_pub_listar_recursos",
    title: "Publicador: cuentas, campañas, conjuntos, plantillas y archivos",
    description:
      "Lo que hace falta para armar un lote. Sin filtros: las cuentas publicitarias. Con ad_account_id: sus campañas y si el presupuesto está en la campaña (CBO) o en los conjuntos (ABO). " +
      "Con ad_account_id y campaign_id: sus conjuntos y los anuncios que sirven de plantilla. Cada plantilla trae los textos, el botón y el enlace que hereda un anuncio nuevo. Con carpeta_drive: los videos e imágenes de esa carpeta, cuáles ya se publicaron y sus subcarpetas (para entrar a una, manda su drive_folder_id como carpeta_drive). No cambia nada.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tienda: TIENDA,
        ad_account_id: { type: "string", description: "Cuenta publicitaria (solo números)." },
        campaign_id: { type: "string", description: "Campaña de esa cuenta." },
        carpeta_drive: { type: "string", description: "Enlace o id de la carpeta de Google Drive. Sin él se usa la carpeta configurada de la tienda, si hay una." },
        buscar: { type: "string", description: "Palabras que debe llevar el nombre del archivo." },
        tipo: { type: "string", enum: ["video", "imagen"] },
        orden: { type: "string", enum: ["reciente", "nombre"], description: "Por defecto, los más recientes primero." },
        solo_nuevos: { type: "boolean", description: "true = quita los que ya se publicaron desde Kairo en esta tienda." },
        limite: { type: "integer", minimum: 1, maximum: 300, description: "Cuántos archivos devolver (100 por defecto)." },
      },
    },
    run: (args, ctx) => conTextos(() => listarRecursos(args, ctx), LEER),
  },
  {
    name: "marketing_pub_crear_lote",
    title: "Publicador: crear un lote de anuncios en pausa",
    escribe: { idempotente: false },
    description:
      `Deja en la cola hasta ${LOTE_MAX_SERVIDOR} anuncios, uno por archivo de Drive, dentro de una campaña que ya existe. Kairo los crea en Meta SIEMPRE en pausa (PAUSED); encenderlos es otro paso. ` +
      "modo \"nuevo_conjunto\": copia conjunto_base_id (de esa campaña o de otra de la misma cuenta con el mismo objetivo y el presupuesto en el mismo lugar) con el nombre nombre_conjunto. En una campaña ABO daily_budget es obligatorio; en una CBO está prohibido. " +
      `Cada conjunto lleva hasta ${ANUNCIOS_POR_CONJUNTO} anuncios: con más archivos se crean varios («Nombre 1/3»…), y en ABO CADA UNO tiene ese daily_budget, que no puede pasar del tope de la clave. ` +
      "modo \"conjunto_existente\": agrega los anuncios a conjunto_id. Los textos que no mandes se copian del anuncio plantilla. " +
      "Rechaza archivos que ya se están publicando en esa campaña. Si no llega la respuesta, consulta marketing_pub_estado_lote sin lote_id antes de repetir.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ad_account_id", "campaign_id", "modo", "anuncio_plantilla_id", "drive_file_ids"],
      properties: {
        tienda: TIENDA,
        ad_account_id: { type: "string" },
        campaign_id: { type: "string", description: "Campaña activa o en pausa de esa cuenta." },
        modo: { type: "string", enum: ["nuevo_conjunto", "conjunto_existente"] },
        conjunto_base_id: { type: "string", description: "Solo nuevo_conjunto: el conjunto del que se copian segmentación, píxel o WhatsApp y puja." },
        conjunto_id: { type: "string", description: "Solo conjunto_existente: el conjunto que recibe los anuncios." },
        nombre_conjunto: { type: "string", maxLength: 200, description: "Solo nuevo_conjunto." },
        daily_budget: {
          type: "integer",
          minimum: 1,
          description: "Presupuesto diario de CADA conjunto nuevo, en la unidad mínima de la moneda de la cuenta (en USD, centavos: 1500 = USD 15,00). Obligatorio en ABO + nuevo_conjunto; prohibido en CBO. No puede pasar del tope de la clave.",
        },
        whatsapp: { type: "string", description: "Solo nuevo_conjunto de WhatsApp: número que recibe los chats, con prefijo de país. Sin él, el del conjunto base." },
        anuncio_plantilla_id: { type: "string", description: "Anuncio de la misma cuenta del que se copian página, Instagram, botón, enlace y textos." },
        textos: {
          type: "object",
          additionalProperties: false,
          description: "Opcional: lo que reemplaza a los textos de la plantilla.",
          properties: {
            textos_principales: { type: "array", maxItems: 5, items: { type: "string" } },
            titulos: { type: "array", maxItems: 5, items: { type: "string" } },
            descripciones: { type: "array", maxItems: 5, items: { type: "string" } },
            enlace: { type: "string", description: "Solo anuncios a un sitio web (https)." },
          },
        },
        drive_file_ids: { type: "array", minItems: 1, maxItems: LOTE_MAX_SERVIDOR, items: { type: "string" }, description: "Ids de archivos de marketing_pub_listar_recursos. El anuncio lleva el nombre del archivo." },
        permitir_repetidos: { type: "boolean", description: "true = acepta archivos que ya se publicaron en esa campaña. Por defecto se rechazan." },
      },
    },
    run: (args, ctx) => conTextos(() => crear(args, ctx), "No se pudo confirmar si el lote quedó guardado. Consulta marketing_pub_estado_lote sin lote_id antes de repetir el pedido."),
  },
  {
    name: "marketing_pub_estado_lote",
    title: "Publicador: cómo va un lote",
    description:
      "Avance de un lote: cuántos anuncios están pendientes, subiendo, creados en pausa (con adset_id y ad_id) o fallidos, con el error y el próximo intento. «alerta» dice si Meta frenó la cuenta. " +
      "Sin lote_id: los lotes en curso de la tienda. Se puede consultar seguido: no gasta cupo de Meta.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tienda: TIENDA,
        lote_id: { type: "string" },
        detalle: { type: "string", enum: ["todo", "problemas", "resumen"], description: "todo (por defecto) = cada anuncio; problemas = solo los que tienen error; resumen = solo los totales." },
      },
    },
    run: (args, ctx) => conTextos(() => estado(args, ctx), LEER),
  },
  {
    name: "marketing_pub_reintentar_fallidos",
    title: "Publicador: reintentar los fallidos de un lote",
    escribe: { idempotente: true },
    description: "Devuelve a la cola solo los anuncios fallidos de un lote. No toca los que ya se crearon ni los que siguen en curso, y no duplica: retoma cada uno donde quedó. Se crean en pausa.",
    inputSchema: { type: "object", additionalProperties: false, required: ["lote_id"], properties: { tienda: TIENDA, lote_id: { type: "string" } } },
    run: (args, ctx) => conTextos(() => reintentar(args, ctx), "No se pudo reintentar el lote. Consulta marketing_pub_estado_lote y vuelve a probar."),
  },
  {
    name: "marketing_pub_cancelar_lote",
    title: "Publicador: descartar lo que falta de un lote",
    escribe: { idempotente: true },
    description:
      "Saca de la cola los anuncios de un lote que esperan turno o que fallaron: quedan «descartado» y Kairo no los crea. No borra ni cambia nada de lo que ya se creó en Meta. Repetirla no hace nada más.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["lote_id"],
      properties: {
        tienda: TIENDA,
        lote_id: { type: "string" },
        solo_pendientes: { type: "boolean", description: "true (por defecto) = solo los pendientes y los fallidos. false = también los que se están subiendo o procesando y todavía no son un anuncio." },
      },
    },
    run: (args, ctx) => conTextos(() => cancelar(args, ctx), "No se pudo confirmar. Consulta marketing_pub_estado_lote y vuelve a probar."),
  },
];

/** Se suma a las instrucciones del conector solo para una clave que puede publicar. */
export const instruccionesDePublicar = (tiendas: McpStore[], opera = false): string =>
  ` Esta clave además puede crear anuncios EN PAUSA en ${tiendas.map((s) => s.label).join(", ")} con las herramientas marketing_pub_*: ` +
  "lista los recursos, crea el lote y consulta su avance." +
  (opera ? "" : " No puede activar anuncios, cambiar presupuestos existentes ni borrar nada: eso lo hace una persona en Kairo o en Ads Manager.");
