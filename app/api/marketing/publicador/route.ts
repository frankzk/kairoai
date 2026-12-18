// Marketing › Publicador (15/12/2026): crea anuncios en Meta desde una carpeta
// de Drive. Es la tercera ruta de Kairo que escribe en Meta y la única que
// crea anuncios desde cero. Todo nace EN PAUSA; activar es otro clic. Nada es
// automático: no hay cron, cada paso lo pide la pantalla.
//
//   GET ?store=…                                  → estado: Drive, Meta, cuentas, tabla.
//   GET ?store=…&ver=campanas&cuenta=             → campañas activas o en pausa.
//   GET ?store=…&ver=conjuntos&cuenta=&campana=   → conjuntos de la campaña.
//   GET ?store=…&ver=anuncios&cuenta=&campana=    → anuncios de la campaña como plantillas
//                                                   (o &conjunto=, los de un solo conjunto).
//   GET ?store=…&ver=lote&lote=<uuid>             → los anuncios de un lote, con su estado en Meta.
//   GET ?store=…&ver=recientes                    → lo último publicado en la tienda.
//   GET ?store=…&ver=volumen&cuenta=              → anuncios activos o en revisión por página, contra su tope.
//
//   POST { accion: "lote", cuenta, destino, plantillaAd, archivos, textos? }
//        Vuelve a leer Drive y Meta, crea el conjunto nuevo si se pidió (en
//        pausa) y anota un renglón por anuncio. Todavía no sube nada.
//   POST { accion: "paso", id, simple? }     Avanza UN anuncio (subir, esperar, crear en pausa).
//        Con el límite de solicitudes de Meta no marca error: responde
//        `espera` (segundos) y la pantalla pausa la cola y sigue sola.
//   POST { accion: "reintentar", id }        Devuelve a "pendiente" un anuncio con error.
//   POST { accion: "cancelar", id }          Descarta un anuncio que aún no se creó en Meta.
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
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { DriveError, driveConfigurado, leerCreativo, textoDeFalloDrive } from "@/lib/drive-server";
import { marketingAuthor, marketingReply, readJsonBody } from "@/lib/marketing-access";
import { publicadorAccess, sinAccesoAlPublicador } from "@/lib/marketing-publicador-access";
import {
  archivosEnCurso,
  guardarPublicacion,
  insertarLote,
  leerLote,
  leerPublicaciones,
  publicacionesRecientes,
  PublicadorSinTabla,
  tablaLista,
  tomarPublicacion,
} from "@/lib/marketing-publicador-db";
import {
  ANUNCIOS_POR_CONJUNTO,
  cabenEnConjunto,
  cupoParaPantalla,
  LOTE_MAX,
  validarPedido,
  type CupoCuenta,
  type Publicacion,
  type PublicacionNueva,
} from "@/lib/marketing-publicador";
import {
  activarPublicacion,
  anunciosDeCampana,
  anunciosDeConjunto,
  avanzarPublicacion,
  campanasDestino,
  conjuntosDestino,
  copiarConjunto,
  crearConjuntoWhatsapp,
  cuentasDelPublicador,
  estadosEnMeta,
  leerDestino,
  leerPlantilla,
  permisoDeEscritura,
  tokensIncompletos,
  PublicadorError,
  volumenDeAnuncios,
  type EstadoEnMeta,
  type PublicadorDeps,
} from "@/lib/marketing-publicador-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// La subida de un video trabaja hasta 150 s por llamada (PRESUPUESTO_MS) y
// retoma en la siguiente; el margen es para Drive, Meta y la base.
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

/** El renglón tal como lo ve la pantalla (sin datos internos de la subida). */
function paraPantalla(p: Publicacion, enMeta?: EstadoEnMeta) {
  const total = p.drive_size ?? 0;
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
    enMeta: enMeta ?? null,
    creadoPor: p.created_by.replace(/^\d+:/, ""),
    creado: p.created_at,
    activadoPor: p.activated_by?.replace(/^\d+:/, "") ?? null,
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
      enJuego = pedido.cuenta;
      const clave = `lote:${storeId}:${autor}`;
      if (enCurso.has(clave)) return reply({ error: "Ya se está armando un lote. Espera a que termine." }, 409);
      enCurso.add(clave);
      try {
        if (!(await tablaLista())) throw new PublicadorSinTabla();
        const cuentas = await cuentasDelPublicador(deps);
        const cuenta = cuentas.find((c) => c.id === pedido.cuenta);
        if (!cuenta) return reply({ error: "Esa cuenta publicitaria no es de esta tienda." }, 400);
        if (!cuenta.activa) return reply({ error: "Esa cuenta publicitaria no está activa en Meta. El Publicador solo trabaja en cuentas activas." }, 409);

        // Plantilla y archivos, releídos en el servidor: lo que mandó la pantalla no se da por bueno.
        const plantilla = await leerPlantilla(pedido.cuenta, pedido.plantillaAd, deps);
        const archivos = [];
        for (const pedidoArchivo of pedido.archivos) {
          const archivo = await leerCreativo(pedidoArchivo.id);
          if (!archivo) return reply({ error: `«${pedidoArchivo.nombre}»: el archivo ya no está en Drive o no es un video ni una imagen.` }, 409);
          if (archivo.problemas.length) return reply({ error: `«${archivo.name}»: ${archivo.problemas[0]}` }, 409);
          archivos.push({ archivo, nombre: pedidoArchivo.nombre });
        }

        // Destino: el conjunto que existe, o uno nuevo copiado dentro de una CBO que existe.
        const origen = pedido.destino.tipo === "conjunto" ? pedido.destino.adsetId : pedido.destino.adsetOrigen;
        const leido = await leerDestino(pedido.cuenta, origen, deps);
        let adsetId = leido.conjunto.id;
        let adsetNombre = leido.conjunto.nombre;
        let campana = leido.campana;
        let aviso: string | null = null;
        const campanaDestino = pedido.destino.tipo === "conjunto" ? leido.campana.id : pedido.destino.campaignId;
        // Antes de tocar Meta: ¿alguno de estos archivos ya está a medio publicar ahí?
        const repetidos = await archivosEnCurso(storeId, campanaDestino, archivos.map(({ archivo }) => archivo.id));
        if (repetidos.length)
          return reply(
            {
              error: `Ya hay una publicación sin terminar de ${repetidos.slice(0, 3).map((n) => `«${n}»`).join(", ")}${repetidos.length > 3 ? ` y ${repetidos.length - 3} más` : ""} en esa campaña. Continúala o descártala en «Publicados recientemente» antes de volver a crearla.`,
            },
            409,
          );
        if (pedido.destino.tipo === "conjunto") {
          const cabe = cabenEnConjunto(leido.anuncios, archivos.length);
          if (!cabe.ok)
            return reply(
              { error: `Ese conjunto ya tiene ${leido.anuncios} anuncios y Meta admite ${ANUNCIOS_POR_CONJUNTO}: caben ${cabe.libres} más.` },
              409,
            );
        } else {
          const campanaPedida = pedido.destino.campaignId;
          if (leido.conjunto.campaignId !== campanaPedida)
            return reply({ error: "El conjunto que se copia tiene que ser de la misma campaña de destino." }, 400);
          const destino = (await campanasDestino(pedido.cuenta, deps)).find((c) => c.id === campanaPedida);
          if (!destino) return reply({ error: "La campaña de destino no está activa ni en pausa." }, 409);
          if (!destino.cbo)
            return reply({ error: "Esa campaña no tiene el presupuesto en la campaña (CBO): un conjunto nuevo ahí necesitaría su propio presupuesto." }, 409);
          campana = destino;
          if (leido.conjunto.destino === "WHATSAPP") {
            // De WhatsApp: se crea desde cero con el número elegido (sin él, el del original).
            const numero = pedido.destino.whatsapp ?? leido.conjunto.whatsapp;
            const creado = await crearConjuntoWhatsapp(
              { cuenta: pedido.cuenta, origen, campana: destino.id, nombre: pedido.destino.nombre, numero },
              deps,
            );
            adsetId = creado.id;
            adsetNombre = pedido.destino.nombre;
            if (creado.sinAtribucionDelOrigen)
              aviso =
                `Meta no aceptó la atribución del conjunto copiado${creado.atribucionOrigen ? ` (${creado.atribucionOrigen})` : ""} en este conjunto de WhatsApp: ` +
                `quedó con la que Meta pone por omisión${creado.atribucion ? ` (${creado.atribucion})` : ""}. Revísala en Ads Manager antes de activarlo.`;
          } else {
            const copia = await copiarConjunto({ cuenta: pedido.cuenta, origen, campana: destino.id, nombre: pedido.destino.nombre }, deps);
            adsetId = copia.id;
            if (copia.renombrado) adsetNombre = pedido.destino.nombre;
            else aviso = `El conjunto nuevo se creó, pero Meta no dejó ponerle el nombre: quedó como «${adsetNombre}», igual que el original. Renómbralo en Ads Manager.`;
          }
        }

        const lote = randomUUID();
        const filas: PublicacionNueva[] = archivos.map(({ archivo, nombre }) => ({
          store_id: storeId,
          lote,
          account_id: pedido.cuenta,
          campaign_id: campana.id,
          campaign_name: campana.nombre.slice(0, 300),
          adset_id: adsetId,
          adset_name: adsetNombre.slice(0, 300),
          adset_nuevo: pedido.destino.tipo === "conjunto_nuevo",
          adset_origen: pedido.destino.tipo === "conjunto_nuevo" ? origen : null,
          drive_file_id: archivo.id,
          drive_file_name: archivo.name.slice(0, 300),
          drive_md5: archivo.md5,
          drive_size: archivo.size,
          tipo: archivo.tipo,
          plantilla_ad_id: plantilla.adId,
          ad_name: nombre,
          textos: pedido.textos,
          created_by: autor,
        }));
        try {
          const creadas = await insertarLote(filas);
          return reply({ lote, publicaciones: creadas.map((p) => paraPantalla(p)), aviso });
        } catch (error) {
          if (pedido.destino.tipo === "conjunto_nuevo")
            return reply(
              { error: `El conjunto «${adsetNombre}» se creó en pausa en Meta, pero no se pudo guardar el lote en Kairo. Puedes usarlo como conjunto existente o borrarlo en Ads Manager.` },
              502,
            );
          throw error;
        }
      } finally {
        enCurso.delete(clave);
      }
    }

    /* ---------------------------------------------- un anuncio por vez */
    if (body.accion === "paso" || body.accion === "reintentar" || body.accion === "cancelar") {
      const id = idRenglon(body.id);
      if (!id) return reply({ error: "Falta el anuncio." }, 400);
      const tomada = await tomarPublicacion(storeId, id);
      if (!tomada) {
        const [actual] = await leerPublicaciones(storeId, [id]);
        if (!actual) return reply({ error: "Ese anuncio no existe en esta tienda." }, 404);
        if (body.accion !== "paso")
          return reply({ error: "Ese anuncio se está trabajando en este momento. Espera unos segundos y vuelve a intentarlo." }, 409);
        return reply({ publicacion: paraPantalla(actual), ocupado: true, seguir: true });
      }
      enJuego = tomada.account_id;

      if (body.accion === "cancelar") {
        if (tomada.ad_id) {
          await guardarPublicacion(storeId, id, {});
          return reply({ error: "Ese anuncio ya se creó en Meta: páusalo o bórralo en Ads Manager." }, 409);
        }
        return reply({ publicacion: paraPantalla(await guardarPublicacion(storeId, id, { estado: "cancelado", error: null })) });
      }

      if (body.accion === "reintentar") {
        if (tomada.estado !== "error") {
          return reply({ publicacion: paraPantalla(await guardarPublicacion(storeId, id, {})) });
        }
        // Una subida que no llegó al final se empieza de nuevo: su sesión en Meta pudo vencer.
        const subidaEntera = tomada.avance.consultas != null;
        const guardada = await guardarPublicacion(storeId, id, {
          estado: "pendiente",
          error: null,
          ...(tomada.tipo === "video" && !tomada.creative_id && !subidaEntera ? { video_id: null, avance: {} } : {}),
        });
        return reply({ publicacion: paraPantalla(guardada), seguir: true });
      }

      if (!["pendiente", "subiendo", "procesando"].includes(tomada.estado)) {
        return reply({ publicacion: paraPantalla(await guardarPublicacion(storeId, id, {})), seguir: false });
      }
      const resultado = await avanzarPublicacion(
        tomada,
        { simple: body.simple === true },
        async (cambios) => {
          await guardarPublicacion(storeId, id, cambios, false);
        },
        deps,
      );
      const guardada = await guardarPublicacion(storeId, id, resultado.cambios);
      // `espera`: Meta limitó las solicitudes; la pantalla pausa la cola esos segundos y sigue sola.
      return reply({ publicacion: paraPantalla(guardada), seguir: resultado.seguir, ...(resultado.esperaSeg ? { espera: resultado.esperaSeg } : {}) });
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
