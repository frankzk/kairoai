// Marketing › Publicador (15/12/2026): crea anuncios en Meta desde una carpeta
// de Drive. Es la tercera ruta de Kairo que escribe en Meta y la única que
// crea anuncios desde cero. Todo nace EN PAUSA; activar es otro clic.
//
// Desde el 30/12/2026 esta ruta solo arma los lotes y muestra cómo van: los
// avanza el servidor (lib/marketing-publicador-cola.ts, cron
// marketing-publicador), con la pestaña abierta o cerrada.
//
//   GET ?store=…                                  → estado: Drive, Meta, cuentas, tabla.
//   GET ?store=…&ver=campanas&cuenta=             → campañas activas o en pausa.
//   GET ?store=…&ver=conjuntos&cuenta=&campana=   → conjuntos de la campaña.
//   GET ?store=…&ver=anuncios&cuenta=&campana=    → anuncios de la campaña como plantillas
//                                                   (o &conjunto=, los de un solo conjunto).
//   GET ?store=…&ver=lote&lote=<uuid>             → los anuncios de un lote, con su estado en Meta.
//   GET ?store=…&ver=progreso&lotes=<uuid,…>      → esos lotes y todos los que siguen en la cola,
//                                                   leídos solo de la base: no gasta cupo de Meta.
//   GET ?store=…&ver=recientes                    → lo último publicado en la tienda.
//   GET ?store=…&ver=volumen&cuenta=              → anuncios activos o en revisión por página, contra su tope.
//
//   POST { accion: "lote", cuenta, destino, plantillaAd, archivos, textos? }
//        Vuelve a leer Drive y Meta y deja en la cola un renglón por anuncio y
//        uno por conjunto nuevo. Todavía no crea nada en Meta.
//   POST { accion: "impulsar", cuenta }      Trabaja la cola de esa cuenta ya, sin esperar al
//        próximo minuto del cron. Respeta el mismo turno y el mismo ritmo.
//   POST { accion: "reintentar", id, simple? }  Devuelve a la cola un anuncio con error o detenido.
//   POST { accion: "paso", id, simple? }     Lo que llamaban las pestañas de antes: ahora solo lo
//        deja en la cola y dice cómo va.
//   POST { accion: "cancelar", id }          Descarta un anuncio que aún no se creó en Meta.
//   POST { accion: "cancelar_lote", lote }   Descarta lo que falta de un lote.
//   POST { accion: "activar", ids: [] }      Activa anuncios ya creados (y su conjunto nuevo).
//        Si Meta frena a mitad, corta ahí: responde `espera` y `pendientes`
//        (los que faltan) y la pantalla los activa sola al terminar la pausa.
//
// Toda respuesta lleva `cupo`: el uso que Meta contó en las cabeceras de cada
// cuenta durante la solicitud (cupoDeCabeceras). Con él la pantalla dice si se
// puede seguir, si conviene ir despacio o cuánto falta para que Meta suelte.
//
// Toda la ruta pide el permiso "marketing_publicar" (lib/permisos.ts) además de
// Marketing, la tienda y no ser solo lectura. La respuesta nunca lleva el
// token ni el mensaje técnico de Meta.
import { NextRequest } from "next/server";
import { DriveError, driveConfigurado, textoDeFalloDrive } from "@/lib/drive-server";
import { marketingAuthor, marketingReply, readJsonBody } from "@/lib/marketing-access";
import { publicadorAccess, sinAccesoAlPublicador } from "@/lib/marketing-publicador-access";
import { CORRIDA_MS, crearLote, enMarcha, estadoDeLotes, reintentar, trabajarCuenta, type EstadoDeLote } from "@/lib/marketing-publicador-cola";
import {
  cancelarLoRestante,
  guardarPublicacion,
  leerLote,
  leerPublicaciones,
  porTrabajar,
  publicacionesEnMarcha,
  publicacionesRecientes,
  PublicadorSinTabla,
  tablaLista,
  tomarPublicacion,
} from "@/lib/marketing-publicador-db";
import {
  ANUNCIOS_POR_CONJUNTO,
  cupoParaPantalla,
  LOTE_MAX,
  validarPedido,
  type CupoCuenta,
  type Publicacion,
} from "@/lib/marketing-publicador";
import {
  activarPublicacion,
  anunciosDeCampana,
  anunciosDeConjunto,
  campanasDestino,
  conjuntosDestino,
  cuentasDelPublicador,
  estadosEnMeta,
  permisoDeEscritura,
  tokensIncompletos,
  PublicadorError,
  volumenDeAnuncios,
  type EstadoEnMeta,
  type PublicadorDeps,
} from "@/lib/marketing-publicador-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// «impulsar» trabaja la cola hasta CORRIDA_MS, más lo que dure el paso ya
// empezado; el margen es para Drive, Meta y la base.
export const maxDuration = 300;

const idMeta = (valor: unknown): string | null => {
  const texto = typeof valor === "string" ? valor.trim().replace(/^act_/, "") : "";
  return /^\d{1,40}$/.test(texto) ? texto : null;
};
const idRenglon = (valor: unknown): number | null => {
  const n = typeof valor === "number" ? valor : typeof valor === "string" && /^\d{1,15}$/.test(valor) ? Number(valor) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Responder = (cuerpo: Record<string, unknown>, status?: number) => Response;

/**
 * Responde con el cupo de Meta de lo que tocó la solicitud. Si la respuesta
 * trae `espera` (Meta frenó), la cuenta en juego queda frenada en el cupo
 * aunque Meta no haya mandado cabeceras.
 */
function conCupo(uso: Map<string, CupoCuenta>, enJuego: () => string | null): Responder {
  return (cuerpo, status = 200) => {
    const espera = typeof cuerpo.espera === "number" ? cuerpo.espera : 0;
    const cuenta = enJuego();
    const cupo = cupoParaPantalla(uso.values(), cuenta && espera ? { cuenta, espera } : null);
    return marketingReply(cupo.length ? { ...cuerpo, cupo } : cuerpo, status);
  };
}

function fallo(error: unknown, responder: Responder) {
  if (error instanceof PublicadorError)
    return responder({ error: error.texto, fallo: error.fallo, ...(error.esperaSeg ? { espera: error.esperaSeg } : {}) }, error.status);
  if (error instanceof DriveError) return responder({ error: textoDeFalloDrive(error), fallo: error.fallo }, 409);
  if (error instanceof PublicadorSinTabla) return responder({ error: error.message, fallo: "tabla" }, 503);
  console.warn("[publicador]", error instanceof Error ? error.message : error);
  return responder({ error: "No se pudo completar. Vuelve a intentarlo." }, 502);
}

/** «5:Ana» y «mcp-3:Grok Bot» → «Ana» y «Grok Bot». */
const autorDe = (valor: string) => valor.replace(/^(?:mcp-)?\d+:/, "");

/** Lo que vale para todo el lote: si la cuenta está en pausa, avisos de sus conjuntos y cuánto falta como mínimo. */
function loteParaPantalla(l: EstadoDeLote) {
  return {
    lote: l.lote,
    cuenta: l.cuenta,
    pausa: l.pausa ? { motivo: l.pausa.motivo, espera: Math.max(1, Math.ceil((Date.parse(l.pausa.hasta) - Date.now()) / 1000)) } : null,
    avisos: l.avisos,
    minutosMinimos: l.minutosMinimos,
  };
}

/** El renglón tal como lo ve la pantalla (sin datos internos de la subida). */
function paraPantalla(p: Publicacion, enMeta?: EstadoEnMeta) {
  const total = p.drive_size ?? 0;
  const falta = enMarcha(p) && p.siguiente_intento ? Math.ceil((Date.parse(p.siguiente_intento) - Date.now()) / 1000) : 0;
  return {
    id: p.id,
    lote: p.lote,
    cuenta: p.account_id,
    campana: { id: p.campaign_id, nombre: p.campaign_name },
    conjunto: { id: p.adset_id, nombre: p.adset_name, nuevo: p.adset_nuevo, origen: p.adset_origen },
    archivo: { id: p.drive_file_id, nombre: p.drive_file_name, tipo: p.tipo },
    anuncio: p.ad_name,
    adId: p.ad_id,
    // Creado en pausa por Kairo pero ya encendido en Meta (desde el Administrador
    // de anuncios): se muestra activo y no ofrece «Activar».
    estado: p.estado === "creado" && enMeta?.encendido ? "activo" : p.estado,
    // Avance de la subida del video, de 0 a 1.
    avance: p.estado === "subiendo" && total > 0 ? Math.min(1, (p.avance.desde ?? 0) / total) : null,
    error: p.error,
    // El creativo ya se creó: el fallo fue después y no hace falta la forma simple.
    conCreativo: Boolean(p.creative_id),
    // Lo avanza el servidor. Sin esto, un renglón a medias es de antes de la cola: pide «Continuar».
    enCola: p.en_cola,
    // Segundos hasta el próximo intento, si está esperando (el ritmo por cuenta, un reintento, el video en proceso).
    espera: falta > 0 ? falta : null,
    enMeta: enMeta ?? null,
    creadoPor: autorDe(p.created_by),
    creado: p.created_at,
    activadoPor: p.activated_by ? autorDe(p.activated_by) : null,
    activado: p.activated_at,
  };
}

/** Los renglones con el estado que tienen ahora en Meta (best-effort). */
async function conEstadoEnMeta(filas: Publicacion[], deps: PublicadorDeps) {
  const porCuenta = new Map<string, string[]>();
  for (const f of filas) if (f.ad_id) porCuenta.set(f.account_id, [...(porCuenta.get(f.account_id) ?? []), f.ad_id]);
  const estados = new Map<string, EstadoEnMeta>();
  await Promise.all(
    Array.from(porCuenta.entries()).map(async ([cuenta, ids]) => {
      try {
        (await estadosEnMeta(cuenta, ids, deps)).forEach((valor, clave) => estados.set(clave, valor));
      } catch {
        // Sin el estado de Meta la lista se muestra igual.
      }
    }),
  );
  return filas.map((f) => paraPantalla(f, f.ad_id ? estados.get(f.ad_id) : undefined));
}

export async function GET(req: NextRequest) {
  const allowed = publicadorAccess(req);
  if (!allowed) return sinAccesoAlPublicador();
  const store = allowed.store.code;
  const params = req.nextUrl.searchParams;
  const ver = params.get("ver") ?? "estado";
  const cuenta = idMeta(params.get("cuenta"));
  const uso = new Map<string, CupoCuenta>();
  const deps: PublicadorDeps = { store, uso };
  const reply = conCupo(uso, () => cuenta);
  try {
    if (ver === "estado") {
      const drive = driveConfigurado();
      let meta: {
        listo: boolean;
        motivo: string | null;
        permiso: string;
        /** Variables (nunca valores) de los tokens sin permiso para crear anuncios. */
        sinPermiso: string[];
        /** Variables que le faltan a un segundo token a medias. */
        incompleto: string[];
        cuentas: Awaited<ReturnType<typeof cuentasDelPublicador>>;
      };
      const incompleto = tokensIncompletos(deps);
      try {
        const [cuentas, escritura] = await Promise.all([cuentasDelPublicador(deps), permisoDeEscritura(deps)]);
        meta = { listo: true, motivo: null, permiso: escritura.permiso, sinPermiso: escritura.sinPermiso, incompleto, cuentas };
      } catch (error) {
        meta = {
          listo: false,
          motivo: error instanceof PublicadorError ? error.texto : "No se pudo consultar Meta.",
          permiso: "desconocido",
          sinPermiso: [],
          incompleto,
          cuentas: [],
        };
      }
      return reply({
        drive,
        meta,
        tabla: await tablaLista().catch(() => false),
        limites: { lote: LOTE_MAX, porConjunto: ANUNCIOS_POR_CONJUNTO },
      });
    }
    if (ver === "recientes") return reply({ publicaciones: await conEstadoEnMeta(await publicacionesRecientes(allowed.store.id, 60), deps) });
    if (ver === "lote") {
      const lote = params.get("lote") ?? "";
      if (!UUID.test(lote)) return reply({ error: "Lote no válido." }, 400);
      return reply({ publicaciones: await conEstadoEnMeta(await leerLote(allowed.store.id, lote), deps) });
    }
    if (ver === "progreso") {
      const lotes = (params.get("lotes") ?? "").split(",").filter((l) => UUID.test(l)).slice(0, 8);
      const filas = await publicacionesEnMarcha(allowed.store.id, lotes);
      return reply({ publicaciones: filas.map((p) => paraPantalla(p)), lotes: (await estadoDeLotes(allowed.store.id, filas)).map(loteParaPantalla) });
    }
    if (!cuenta) return reply({ error: "Falta la cuenta publicitaria." }, 400);
    if (ver === "campanas") return reply({ campanas: await campanasDestino(cuenta, deps) });
    // Antes de activar: anuncios activos o en revisión de cada página contra su tope en Meta.
    if (ver === "volumen") return reply({ paginas: await volumenDeAnuncios(cuenta, deps) });
    if (ver === "conjuntos") {
      const campana = idMeta(params.get("campana"));
      if (!campana) return reply({ error: "Falta la campaña." }, 400);
      return reply({ conjuntos: await conjuntosDestino(cuenta, campana, deps) });
    }
    if (ver === "anuncios") {
      // Toda la campaña (la plantilla puede ser de otro conjunto) o un solo conjunto.
      const campana = idMeta(params.get("campana"));
      if (campana) return reply({ anuncios: await anunciosDeCampana(cuenta, campana, deps) });
      const conjunto = idMeta(params.get("conjunto"));
      if (!conjunto) return reply({ error: "Falta la campaña o el conjunto." }, 400);
      return reply({ anuncios: await anunciosDeConjunto(cuenta, conjunto, deps) });
    }
    return reply({ error: "Consulta no reconocida." }, 400);
  } catch (error) {
    return fallo(error, reply);
  }
}

const SE_ESTA_TRABAJANDO = "Ese anuncio se está trabajando en este momento. Espera unos segundos y vuelve a intentarlo.";

/** Solicitudes en curso en este servidor (el doble clic de siempre). */
const enCurso = new Set<string>();

export async function POST(req: NextRequest) {
  const allowed = publicadorAccess(req);
  if (!allowed) return sinAccesoAlPublicador();
  const read = await readJsonBody(req, 200_000);
  if ("error" in read) return read.error;
  const body = read.body;
  if (body.store !== undefined && body.store !== allowed.store.code) return marketingReply({ error: "Tienda no autorizada." }, 400);
  const store = allowed.store.code;
  const storeId = allowed.store.id;
  const autor = marketingAuthor(allowed.actor);
  const uso = new Map<string, CupoCuenta>();
  const deps: PublicadorDeps = { store, uso };
  /** La cuenta publicitaria que esta solicitud está tocando, para el cupo. */
  let enJuego: string | null = null;
  const reply = conCupo(uso, () => enJuego);

  try {
    /* ------------------------------------------------------------ lote */
    if (body.accion === "lote") {
      const validado = validarPedido(body);
      if ("error" in validado) return reply({ error: validado.error }, 400);
      const { pedido } = validado;
      // El id lo pone la pantalla: si se pierde la respuesta, repetir el pedido no crea otro lote.
      if (body.lote !== undefined && (typeof body.lote !== "string" || !UUID.test(body.lote))) return reply({ error: "Lote no válido." }, 400);
      const idDelLote = body.lote as string | undefined;
      enJuego = pedido.cuenta;
      const clave = `lote:${storeId}:${autor}`;
      if (enCurso.has(clave)) return reply({ error: "Ya se está armando un lote. Espera a que termine." }, 409);
      enCurso.add(clave);
      try {
        // La pantalla marca «Ya publicado» en cada archivo: si igual lo eligieron, se repite.
        const { lote, publicaciones } = await crearLote({ storeId, autor, pedido, repetir: true, lote: idDelLote }, deps);
        return reply({ lote, publicaciones: publicaciones.map((p) => paraPantalla(p)), aviso: null });
      } finally {
        enCurso.delete(clave);
      }
    }

    /* -------------------------------------------- la cola de una cuenta */
    if (body.accion === "impulsar") {
      const cuenta = idMeta(body.cuenta);
      if (!cuenta) return reply({ error: "Falta la cuenta publicitaria." }, 400);
      enJuego = cuenta;
      if (!(await porTrabajar(storeId, cuenta)).length) return reply({ pasos: 0 });
      const corrida = await trabajarCuenta({ storeId, cuenta }, Date.now() + CORRIDA_MS);
      return reply({ pasos: corrida.pasos, creados: corrida.creados });
    }
    if (body.accion === "cancelar_lote") {
      const lote = typeof body.lote === "string" ? body.lote : "";
      if (!UUID.test(lote)) return reply({ error: "Lote no válido." }, 400);
      const cancelados = await cancelarLoRestante(storeId, lote);
      return reply({ cancelados, publicaciones: (await leerLote(storeId, lote)).map((p) => paraPantalla(p)) });
    }

    /* ---------------------------------------------- un anuncio por vez */
    if (body.accion === "paso" || body.accion === "reintentar" || body.accion === "cancelar") {
      const id = idRenglon(body.id);
      if (!id) return reply({ error: "Falta el anuncio." }, 400);
      const [actual] = await leerPublicaciones(storeId, [id]);
      if (!actual) return reply({ error: "Ese anuncio no existe en esta tienda." }, 404);
      enJuego = actual.account_id;

      if (body.accion === "cancelar") {
        const tomada = await tomarPublicacion(storeId, id);
        if (!tomada) return reply({ error: SE_ESTA_TRABAJANDO }, 409);
        if (tomada.ad_id) {
          await guardarPublicacion(storeId, id, {});
          return reply({ error: "Ese anuncio ya se creó en Meta: páusalo o bórralo en Ads Manager." }, 409);
        }
        return reply({ publicacion: paraPantalla(await guardarPublicacion(storeId, id, { estado: "cancelado", error: null })) });
      }

      // «paso»: una pestaña abierta antes del 30/12/2026. Ya no trabaja el
      // anuncio: si estaba suelto lo deja en la cola, y le dice que siga mirando.
      if (body.accion === "paso" && (actual.en_cola || !enMarcha(actual))) {
        // Esa pestaña pide «con un solo texto» aquí, no al reintentar.
        if (body.simple === true && !actual.simple && actual.estado === "pendiente") await guardarPublicacion(storeId, id, { simple: true }, false);
        return reply({ publicacion: paraPantalla(actual), ocupado: true, seguir: enMarcha(actual) });
      }
      const r = await reintentar(storeId, id, body.simple === true);
      if ("repuesto" in r) return reply({ error: "Ese archivo ya se volvió a pedir después en esta campaña: reintentarlo lo publicaría dos veces. Descarta este." }, 409);
      if ("ocupado" in r) return body.accion === "paso" ? reply({ publicacion: paraPantalla(actual), ocupado: true, seguir: true }) : reply({ error: SE_ESTA_TRABAJANDO }, 409);
      return reply({ publicacion: paraPantalla(r.publicacion), seguir: enMarcha(r.publicacion), ...(body.accion === "paso" ? { ocupado: true } : {}) });
    }

    /* --------------------------------------------------------- activar */
    if (body.accion === "activar") {
      const ids = Array.isArray(body.ids) ? body.ids.map(idRenglon).filter((n): n is number => n !== null) : [];
      if (!ids.length || ids.length > LOTE_MAX) return reply({ error: `Elige entre 1 y ${LOTE_MAX} anuncios para activar.` }, 400);
      const filas = await leerPublicaciones(storeId, Array.from(new Set(ids)));
      const resultados = [];
      // Cada conjunto nuevo se enciende una sola vez: Meta deja cambiarlo una vez cada 30 segundos.
      const encendidos = new Set<string>();
      for (let i = 0; i < filas.length; i++) {
        const fila = filas[i];
        if (fila.estado !== "creado") {
          resultados.push({ ...paraPantalla(fila), activacion: fila.estado === "activo" ? null : "Solo se activan anuncios ya creados en pausa." });
          continue;
        }
        enJuego = fila.account_id;
        const r = await activarPublicacion(fila, deps, encendidos);
        // Meta frenó: ni este ni los que siguen quedan con error; la pantalla los activa sola tras la pausa.
        if (!r.ok && r.esperaSeg) {
          const pendientes = filas.slice(i).filter((f) => f.estado === "creado").map((f) => f.id);
          return reply({ publicaciones: resultados, espera: r.esperaSeg, pendientes });
        }
        const guardada = r.ok
          ? await guardarPublicacion(storeId, fila.id, { estado: "activo", activated_by: autor, activated_at: new Date().toISOString(), error: null }, false)
          : fila;
        resultados.push({ ...paraPantalla(guardada), activacion: r.ok ? null : r.texto });
      }
      return reply({ publicaciones: resultados });
    }

    return reply({ error: "Acción no reconocida." }, 400);
  } catch (error) {
    return fallo(error, reply);
  }
}
