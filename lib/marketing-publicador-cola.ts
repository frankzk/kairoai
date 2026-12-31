// La cola del Publicador (30/12/2026): arma los lotes y los avanza en el
// servidor. La usan por igual la pantalla (app/api/marketing/publicador), el
// conector MCP (lib/kairo-mcp-publicador.ts) y el cron de cada minuto
// (app/api/cron/marketing-publicador). Antes lo hacía la pestaña del navegador
// y había que dejarla abierta.
//
//   crearLote       → comprueba todo contra Meta y Drive y guarda el lote. No crea nada en Meta.
//   trabajarCola    → una corrida del cron: cada cuenta con trabajo, hasta agotar el tiempo.
//   reintentar…     → devuelve a la cola lo que falló, sin tocar lo ya creado.
//   estadoDeLotes   → cómo va cada lote, leído de la base (no gasta cupo de Meta).
//
// Para no parecer una ráfaga ante Meta (error 31 / 3858385):
//   · Una sola corrida trabaja cada cuenta publicitaria, y de a UN anuncio
//     (turno en marketing_publicador_cuentas).
//   · Como mucho CREACIONES_MAX conjuntos, creativos y anuncios en cualquier
//     ventana de cinco minutos. Lo cuenta la base, no la memoria del proceso.
//   · Si Meta frena o retiene la cuenta, se pausa entera hasta esa hora. Los
//     anuncios esperan sin error y sin gastar intentos.
//
// Nada se crea dos veces: el renglón se toma de forma atómica, cada id de Meta
// se guarda antes del paso siguiente, y si no se supo si algo se creó, primero
// se busca. Aquí NO se activa nada: todo nace y queda EN PAUSA.
// Pruebas: tests/marketing-publicador-cola.test.ts.
import { randomUUID } from "node:crypto";
import type { CreativoDrive } from "./drive";
import { leerCreativo } from "./drive-server";
import {
  ANUNCIOS_POR_CONJUNTO,
  cabenEnConjunto,
  conjuntosDelLote,
  CONSULTAS_MAX,
  esFreno,
  esperaDeReintento,
  INTENTOS_MAX,
  minutosAlRitmo,
  nombreDeAnuncio,
  nombresUnicos,
  problemaDePresupuesto,
  USO_FRENAR,
  VENTANA_CREACIONES_SEG,
  type ConjuntoNuevo,
  type ConjuntoPorCrear,
  type CupoCuenta,
  type EstadoPublicacion,
  type PedidoLote,
  type PlantillaCreativo,
  type Publicacion,
  type PublicacionNueva,
} from "./marketing-publicador";
import {
  anunciosDeRenglones,
  conjuntosCreadosEn,
  aplicarAConjunto,
  conjuntosDeLotes,
  cuentasConTrabajo,
  guardarConjunto,
  guardarLote,
  guardarPublicacion,
  leerConjunto,
  leerLote,
  lotesDeArchivos,
  mismosArchivos,
  pausarCuenta,
  pausasDeCuentas,
  pendientesEnConjunto,
  porTrabajar,
  proximoTurno,
  PublicadorSinTabla,
  reservarCreacion,
  soltarCuenta,
  tablaLista,
  tomarCuenta,
  tomarPublicacion,
  type PausaDeCuenta,
} from "./marketing-publicador-db";
import {
  avanzarPublicacion,
  buscarConjuntoCreado,
  campanasDestino,
  configurarConjunto,
  copiarConjunto,
  crearConjuntoWhatsapp,
  cuentasDelPublicador,
  leerDestino,
  leerPlantilla,
  PRESUPUESTO_MS,
  PublicadorError,
  type PublicadorDeps,
} from "./marketing-publicador-server";
import { getFinanceStoreById } from "./store-config";

const EN_MARCHA: readonly EstadoPublicacion[] = ["pendiente", "subiendo", "procesando"];
export const enMarcha = (p: Pick<Publicacion, "estado">): boolean => EN_MARCHA.includes(p.estado);

/** Ejecuta `tarea` sobre cada elemento, de a `cuantos` a la vez, y devuelve los resultados en orden. */
async function deAVarios<T, R>(lista: readonly T[], cuantos: number, tarea: (x: T) => Promise<R>): Promise<R[]> {
  const salida = new Array<R>(lista.length);
  let siguiente = 0;
  await Promise.all(
    Array.from({ length: Math.min(cuantos, lista.length) }, async () => {
      while (siguiente < lista.length) {
        const i = siguiente++;
        salida[i] = await tarea(lista[i]);
      }
    }),
  );
  return salida;
}

/* --------------------------------------------------------------- Armar un lote */

export interface LoteCreado {
  lote: string;
  publicaciones: Publicacion[];
  /** Los conjuntos nuevos que va a crear el servidor (vacío si van a uno que ya existe). */
  conjuntos: string[];
  moneda: string | null;
}

const no = (texto: string, status = 409): never => {
  throw new PublicadorError("datos", texto, status);
};
const algunos = (nombres: string[]) =>
  `${nombres.slice(0, 3).map((n) => `«${n}»`).join(", ")}${nombres.length > 3 ? ` y ${nombres.length - 3} más` : ""}`;

/**
 * Comprueba el pedido contra Meta y Drive y lo deja en la cola. En Meta solo
 * LEE: los conjuntos nuevos y los anuncios los crea la cola, en pausa. Lanza
 * PublicadorError con el motivo si algo no va.
 */
export async function crearLote(
  entrada: {
    storeId: number;
    autor: string;
    pedido: PedidoLote;
    /** Aceptar archivos que ya se publicaron en esa campaña. */
    repetir: boolean;
    /** La campaña que dijo quien pide: si el conjunto es de otra, no se sigue. */
    campana?: string;
    /** El id del lote, si lo pone quien pide: repetir el pedido con el mismo id devuelve el lote ya guardado. */
    lote?: string;
    /** Otro límite para el presupuesto de cada conjunto nuevo (el tope de una clave del conector). Devuelve el motivo, o null si va. */
    revisarPresupuesto?: (presupuesto: number, moneda: string | null) => Promise<string | null>;
  },
  deps: PublicadorDeps,
): Promise<LoteCreado> {
  const { storeId, autor, pedido } = entrada;
  if (!(await tablaLista())) throw new PublicadorSinTabla();
  const guardadas = entrada.lote ? await leerLote(storeId, entrada.lote) : [];
  if (entrada.lote && guardadas.length) return { lote: entrada.lote, publicaciones: guardadas, conjuntos: [], moneda: null };
  const cuenta = (await cuentasDelPublicador(deps)).find((c) => c.id === pedido.cuenta);
  if (!cuenta) return no("Esa cuenta publicitaria no es de esta tienda.", 400);
  if (!cuenta.activa) return no("Esa cuenta publicitaria no está activa en Meta. El Publicador solo trabaja en cuentas activas.");

  // Destino: el conjunto que existe, o uno nuevo copiado dentro de una campaña que existe.
  const nuevo = pedido.destino.tipo === "conjunto_nuevo" ? pedido.destino : null;
  const origen = pedido.destino.tipo === "conjunto" ? pedido.destino.adsetId : pedido.destino.adsetOrigen;
  const leido = await leerDestino(pedido.cuenta, origen, deps);
  let campana = leido.campana;
  if (entrada.campana && !nuevo && leido.conjunto.campaignId !== entrada.campana) no("Ese conjunto no es de la campaña indicada.", 400);
  if (nuevo) {
    const destino = campana.id === nuevo.campaignId ? campana : (await campanasDestino(pedido.cuenta, deps)).find((c) => c.id === nuevo.campaignId);
    if (!destino) return no("La campaña de destino no está activa ni en pausa.");
    campana = destino;
    const problema = problemaDePresupuesto({ cbo: destino.cbo, presupuesto: nuevo.presupuesto, minimo: cuenta.presupuestoMinimo, moneda: cuenta.moneda });
    if (problema) no(problema, 400);
    const excede = nuevo.presupuesto !== undefined ? await entrada.revisarPresupuesto?.(nuevo.presupuesto, cuenta.moneda) : null;
    if (excede) no(excede, 400);
    // El conjunto base puede ser de otra campaña de la MISMA cuenta (leerDestino
    // ya lo buscó ahí): así se llena una campaña recién duplicada, que nace sin
    // conjuntos. Meta no deja copiar entre campañas de distinto objetivo, y un
    // conjunto sin presupuesto propio (CBO) no sirve en una ABO, ni al revés.
    if (leido.campana.id !== destino.id) {
      if (leido.campana.objetivo !== destino.objetivo) no("El conjunto que se copia es de una campaña con otro objetivo, y Meta no deja copiarlo ahí. Elige uno de una campaña con el mismo objetivo.", 400);
      if (leido.campana.cbo !== destino.cbo)
        no(
          destino.cbo
            ? "La campaña de destino tiene el presupuesto en la campaña (CBO) y el conjunto que se copia tiene el suyo (ABO). Elige un conjunto de una campaña CBO."
            : "La campaña de destino tiene el presupuesto en los conjuntos (ABO) y el conjunto que se copia no tiene uno propio (CBO). Elige un conjunto de una campaña ABO.",
          400,
        );
    }
    if (!destino.cbo && leido.conjunto.presupuestoTotal)
      no("El conjunto que se copia usa un presupuesto total, y Meta no deja pasarlo a uno diario. Elige otro conjunto con presupuesto diario.");
  } else {
    // Cuentan también los que ya están en la cola para ese conjunto y Meta todavía no ve.
    const ocupados = leido.anuncios + (await pendientesEnConjunto(storeId, leido.conjunto.id));
    const cabe = cabenEnConjunto(ocupados, pedido.archivos.length);
    if (!cabe.ok) no(`Ese conjunto ya tiene ${ocupados} anuncios (contando los que están en la cola) y Meta admite ${ANUNCIOS_POR_CONJUNTO}: caben ${cabe.libres} más.`);
  }

  // Plantilla y archivos, releídos en el servidor: lo que mandó quien pide no se da por bueno.
  const plantilla = await leerPlantilla(pedido.cuenta, pedido.plantillaAd, deps);
  const archivos = await deAVarios(pedido.archivos, 8, async ({ id, nombre }): Promise<{ archivo: CreativoDrive; nombre: string }> => {
    const archivo = await leerCreativo(id, deps.drive);
    if (!archivo) return no(`«${nombre || id}»: el archivo ya no está en Drive o no es un video ni una imagen.`);
    if (archivo.problemas.length) return no(`«${archivo.name}»: ${archivo.problemas[0]}`);
    return { archivo, nombre: nombre || nombreDeAnuncio(archivo.name) || id };
  });
  const nombres = nombresUnicos(archivos.map((a) => a.nombre));

  const lote = entrada.lote ?? randomUUID();
  const conjuntos: ConjuntoNuevo[] = (nuevo ? conjuntosDelLote(nuevo.nombre, archivos.length) : []).map((nombre) => ({
    lote,
    account_id: pedido.cuenta,
    campaign_id: campana.id,
    adset_origen: origen,
    adset_origen_nombre: leido.conjunto.nombre.slice(0, 400),
    nombre,
    daily_budget: nuevo?.presupuesto ?? null,
    destino: leido.conjunto.destino.slice(0, 60),
    // De WhatsApp: el número elegido o, sin él, el del original.
    whatsapp: leido.conjunto.destino === "WHATSAPP" ? (nuevo?.whatsapp ?? leido.conjunto.whatsapp) : null,
  }));
  const filas: PublicacionNueva[] = archivos.map(({ archivo }, i) => {
    const conjunto = nuevo ? Math.floor(i / ANUNCIOS_POR_CONJUNTO) : null;
    return {
      store_id: storeId,
      lote,
      account_id: pedido.cuenta,
      campaign_id: campana.id,
      campaign_name: campana.nombre.slice(0, 300),
      adset_id: nuevo ? null : leido.conjunto.id,
      adset_name: (conjunto == null ? leido.conjunto.nombre : conjuntos[conjunto].nombre).slice(0, 300),
      adset_nuevo: nuevo != null,
      adset_origen: nuevo ? origen : null,
      drive_file_id: archivo.id,
      drive_file_name: archivo.name.slice(0, 300),
      drive_md5: archivo.md5,
      drive_size: archivo.size,
      tipo: archivo.tipo,
      plantilla_ad_id: plantilla.adId,
      ad_name: nombres[i],
      textos: pedido.textos,
      created_by: autor,
      conjunto,
    };
  });

  const guardado = await guardarLote(conjuntos, filas, entrada.repetir);
  if ("publicaciones" in guardado) return { lote, publicaciones: guardado.publicaciones, conjuntos: conjuntos.map((c) => c.nombre), moneda: cuenta.moneda };
  const enCurso = "enCurso" in guardado;
  const cuales = enCurso ? guardado.enCurso : guardado.creados;
  const lotes = await lotesDeArchivos(storeId, campana.id, archivos.map((a) => a.archivo.id), enCurso ? [...EN_MARCHA] : ["creado", "activo"]).catch(() => []);
  const donde = lotes.length ? ` (lote ${lotes.slice(0, 3).join(", ")})` : "";
  return no(
    enCurso
      ? `Ya hay una publicación sin terminar de ${algunos(cuales)} en esa campaña${donde}. Espera a que termine o descártala antes de volver a crearla.`
      : `Ya se publicaron en esa campaña: ${algunos(cuales)}${donde}. Quítalos del lote, o confirma que quieres repetirlos.`,
  );
}

/* ------------------------------------------------------------------ Reintentar */

/** Lo que cambia al devolver un anuncio con error a la cola. */
function devolverALaCola(p: Publicacion, simple: boolean) {
  // Una subida que no llegó al final se empieza de nuevo: su sesión en Meta pudo vencer.
  const subidaEntera = p.avance.consultas != null;
  return {
    estado: "pendiente" as const,
    error: null,
    en_cola: true,
    simple,
    intentos: 0,
    siguiente_intento: null,
    ...(p.tipo === "video" && !p.creative_id && !subidaEntera ? { video_id: null, avance: {} } : {}),
    // Se rindió esperando el video: se vuelve a preguntar desde cero.
    ...(subidaEntera && (p.avance.consultas ?? 0) >= CONSULTAS_MAX ? { avance: { ...p.avance, consultas: 0 } } : {}),
  };
}

/** Si el conjunto nuevo del anuncio falló, también vuelve a la cola: retoma donde quedó. */
async function reabrirConjunto(storeId: number, conjuntoId: number | null): Promise<void> {
  if (conjuntoId == null) return;
  const c = await leerConjunto(storeId, conjuntoId);
  if (c?.estado === "error") await guardarConjunto(c.id, { estado: c.adset_id ? "copiado" : "pendiente", error: null });
}

/**
 * Los fallidos cuyo archivo volvió a pedirse DESPUÉS en esa campaña (en otro
 * lote, en curso o ya creado): reintentarlos lo publicaría dos veces.
 */
async function yaRepuestos(storeId: number, fallidas: Publicacion[]): Promise<Map<number, string>> {
  const salida = new Map<number, string>();
  if (!fallidas.length) return salida;
  const otros = await mismosArchivos(storeId, fallidas[0].campaign_id, Array.from(new Set(fallidas.map((p) => p.drive_file_id))));
  for (const p of fallidas) {
    const otro = otros.find((o) => o.drive_file_id === p.drive_file_id && o.id > p.id && o.lote !== p.lote);
    if (otro) salida.set(p.id, otro.lote);
  }
  return salida;
}

export type Reintento = { publicacion: Publicacion } | { ocupado: true } | { repuesto: true };

/**
 * Devuelve UN anuncio a la cola: uno con error, o uno que quedó a medias de
 * antes de que existiera la cola. Uno ya creado o activo no se toca.
 */
export async function reintentar(storeId: number, id: number, simple: boolean): Promise<Reintento> {
  const tomada = await tomarPublicacion(storeId, id);
  if (!tomada) return { ocupado: true };
  if (tomada.estado === "error") {
    if ((await yaRepuestos(storeId, [tomada])).size) {
      await guardarPublicacion(storeId, id, {});
      return { repuesto: true };
    }
    await reabrirConjunto(storeId, tomada.conjunto_id);
    return { publicacion: await guardarPublicacion(storeId, id, devolverALaCola(tomada, simple)) };
  }
  if (enMarcha(tomada) && !tomada.en_cola) return { publicacion: await guardarPublicacion(storeId, id, { en_cola: true, simple, error: null }) };
  return { publicacion: await guardarPublicacion(storeId, id, {}) };
}

/** Devuelve a la cola SOLO los anuncios con error del lote. null = ese lote no existe en la tienda. */
export async function reintentarFallidos(storeId: number, lote: string): Promise<{ reencolados: number; ocupados: number; repuestos: number } | null> {
  const filas = await leerLote(storeId, lote);
  if (!filas.length) return null;
  const conError = filas.filter((p) => p.estado === "error" && !p.ad_id);
  const repuestos = await yaRepuestos(storeId, conError);
  const fallidas = conError.filter((p) => !repuestos.has(p.id));
  for (const conjunto of Array.from(new Set(fallidas.map((p) => p.conjunto_id)))) await reabrirConjunto(storeId, conjunto);
  const hechos = await deAVarios(fallidas, 6, async (p) => {
    const tomada = await tomarPublicacion(storeId, p.id);
    if (!tomada) return false;
    // Pudo cambiar desde que se leyó el lote: solo vuelve lo que sigue con error y sin anuncio en Meta.
    const vuelve = tomada.estado === "error" && !tomada.ad_id;
    await guardarPublicacion(storeId, p.id, vuelve ? devolverALaCola(tomada, tomada.simple) : {});
    return vuelve;
  });
  const reencolados = hechos.filter(Boolean).length;
  return { reencolados, ocupados: fallidas.length - reencolados, repuestos: repuestos.size };
}

/* -------------------------------------------------------------- Cómo va un lote */

export interface EstadoDeLote {
  lote: string;
  cuenta: string;
  campana: { id: string; nombre: string };
  publicaciones: Publicacion[];
  conjuntos: ConjuntoPorCrear[];
  /** Lo que una persona tiene que revisar en Ads Manager. */
  avisos: string[];
  /** La cuenta está en pausa: por el límite de solicitudes o porque Meta pide autenticarla. */
  pausa: PausaDeCuenta | null;
  /** Lo mínimo que falta al ritmo de creaciones de Kairo (sin contar las subidas). */
  minutosMinimos: number;
}

/** Cuántas creaciones le faltan a esos anuncios y conjuntos. */
const creacionesQueFaltan = (filas: Publicacion[], conjuntos: ConjuntoPorCrear[]) =>
  filas.filter(enMarcha).reduce((n, p) => n + (p.creative_id ? 1 : 2), 0) + conjuntos.filter((c) => c.estado === "pendiente" && filas.some((p) => p.conjunto_id === c.id && enMarcha(p))).length;

/** El conjunto se creó en Meta pero sus anuncios se descartaron: queda ahí, vacío, y quizá con el presupuesto del original. */
const avisoDeSuelto = (c: ConjuntoPorCrear, filas: Publicacion[]): string | null =>
  c.adset_id && !filas.some((p) => p.conjunto_id === c.id && p.estado !== "cancelado")
    ? `El conjunto «${c.estado === "listo" ? c.nombre : c.adset_origen_nombre || c.nombre}» (${c.adset_id}) ya se había creado en Meta: quedó en pausa y sin anuncios` +
      `${c.estado !== "listo" && c.daily_budget != null ? ", todavía con el presupuesto del conjunto original" : ""}. Bórralo en Ads Manager si no lo vas a usar.`
    : null;

export async function estadoDeLotes(storeId: number, filas: Publicacion[]): Promise<EstadoDeLote[]> {
  const porLote = new Map<string, Publicacion[]>();
  for (const p of filas) porLote.set(p.lote, [...(porLote.get(p.lote) ?? []), p]);
  const [conjuntos, pausas] = await Promise.all([
    conjuntosDeLotes(storeId, Array.from(porLote.keys())),
    pausasDeCuentas(filas.filter(enMarcha).map((p) => p.account_id)),
  ]);
  return Array.from(porLote.entries()).map(([lote, suyas]) => {
    const propios = conjuntos.filter((c) => c.lote === lote);
    return {
      lote,
      cuenta: suyas[0].account_id,
      campana: { id: suyas[0].campaign_id, nombre: suyas[0].campaign_name },
      publicaciones: suyas,
      conjuntos: propios,
      avisos: propios.flatMap((c) => [c.aviso, avisoDeSuelto(c, suyas)].filter((a): a is string => Boolean(a))),
      pausa: suyas.some(enMarcha) ? (pausas.find((x) => x.cuenta === suyas[0].account_id) ?? null) : null,
      minutosMinimos: minutosAlRitmo(creacionesQueFaltan(suyas, propios)),
    };
  });
}

/* ------------------------------------------------------------- Trabajar la cola */

/**
 * Cuánto trabaja una corrida. Un paso empezado al final puede durar unos 165 s
 * más (un tramo de Drive y su subida a Meta): con esto la función termina
 * antes de los 300 s.
 */
export const CORRIDA_MS = 110_000;
/** El turno de la cuenta: cubre el paso más largo; si la función muere, vence solo. */
const TURNO_SEG = 330;
/** Cuentas a la vez en una corrida. Dentro de cada una, siempre de a un anuncio. */
const CUENTAS_A_LA_VEZ = 4;
/** Si a lo próximo le falta poco, se espera en la misma corrida. */
const ESPERA_CORTA_MS = 30_000;
/** Pausa preventiva al llegar a USO_FRENAR % del cupo que Meta cuenta en sus cabeceras. */
const PAUSA_PREVENTIVA_SEG = 60;

export interface Corrida {
  cuentas: number;
  pasos: number;
  creados: number;
  errores: number;
  conjuntos: number;
  pausas: Array<{ cuenta: string; motivo: string; hasta: string }>;
  /** Fallos de Kairo (la base, por ejemplo), no de un anuncio. */
  fallas: string[];
}
const corridaVacia = (): Corrida => ({ cuentas: 0, pasos: 0, creados: 0, errores: 0, conjuntos: 0, pausas: [], fallas: [] });

interface Reloj {
  ahora: () => number;
  dormir: (ms: number) => Promise<void>;
}
const RELOJ: Reloj = { ahora: Date.now, dormir: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/** Mientras Meta procesa el video se pregunta con calma: cada consulta gasta cupo. */
const esperaDeProceso = (consultas: number): number => Math.min(10 + consultas * 5, 60);

const dentroDe = (reloj: Reloj, segundos: number) => new Date(reloj.ahora() + segundos * 1000).toISOString();

/** Un freno que afecta a toda la cuenta corta la corrida ahí. */
class CuentaEnPausa extends Error {}

async function pausar(cuenta: string, motivo: "limite" | "autenticar", segundos: number, corrida: Corrida): Promise<never> {
  const hasta = await pausarCuenta(cuenta, motivo, segundos);
  corrida.pausas.push({ cuenta, motivo, hasta });
  console.warn(`[publicador] cuenta ${cuenta} en pausa (${motivo}) hasta ${hasta}`);
  throw new CuentaEnPausa();
}

/**
 * Deja listo en Meta el conjunto nuevo del anuncio: lo crea EN PAUSA, le pone
 * el nombre y, en una ABO, su presupuesto; después se lo anota a todos sus
 * anuncios. true = listo. false = los anuncios quedaron esperando o con error.
 */
async function prepararConjunto(storeId: number, id: number, deps: PublicadorDeps, corrida: Corrida, reloj: Reloj, intentos: number): Promise<boolean> {
  const c = await leerConjunto(storeId, id);
  if (!c) throw new Error(`falta el conjunto ${id}`);
  if (c.estado === "error") {
    await aplicarAConjunto(storeId, id, { estado: "error", error: c.error });
    return false;
  }
  let nombre = c.nombre;
  try {
    if (c.estado === "pendiente") {
      // Un intento anterior no supo si Meta lo creó: primero se busca.
      if (c.intentado_en && !c.adset_id) {
        c.adset_id = await buscarConjuntoCreado(
          {
            cuenta: c.account_id,
            campana: c.campaign_id,
            desde: c.intentado_en,
            excluir: await conjuntosCreadosEn(c.campaign_id),
            busca:
              c.destino === "WHATSAPP"
                ? { deWhatsapp: true, nombre: c.nombre, numero: c.whatsapp, presupuesto: c.daily_budget }
                : { copiaDe: c.adset_origen, nombre: c.adset_origen_nombre },
          },
          deps,
        );
        if (!c.adset_id) c.intentado_en = null;
      }
      const deWhatsapp = c.destino === "WHATSAPP";
      if (!c.adset_id) {
        await guardarConjunto(id, { intentado_en: new Date(reloj.ahora()).toISOString() });
        try {
          if (deWhatsapp) {
            // De WhatsApp: se crea desde cero, ya con su nombre, su número y su presupuesto.
            const creado = await crearConjuntoWhatsapp(
              { cuenta: c.account_id, origen: c.adset_origen, campana: c.campaign_id, nombre: c.nombre, numero: c.whatsapp, presupuesto: c.daily_budget },
              deps,
            );
            c.adset_id = creado.id;
            if (creado.sinAtribucionDelOrigen)
              c.aviso =
                `«${c.nombre}»: Meta no aceptó la atribución del conjunto copiado${creado.atribucionOrigen ? ` (${creado.atribucionOrigen})` : ""}: ` +
                `quedó con la que Meta pone por omisión${creado.atribucion ? ` (${creado.atribucion})` : ""}. Revísala en Ads Manager antes de activarlo.`;
          } else c.adset_id = (await copiarConjunto({ cuenta: c.account_id, origen: c.adset_origen, campana: c.campaign_id }, deps)).id;
        } catch (fallo) {
          // Solo un corte de red deja la duda de si se creó; cualquier otra respuesta es que no.
          if (fallo instanceof PublicadorError && fallo.fallo !== "temporal") await guardarConjunto(id, { intentado_en: null });
          throw fallo;
        }
        corrida.conjuntos += 1;
      }
      c.estado = deWhatsapp ? "listo" : "copiado";
      await guardarConjunto(id, { adset_id: c.adset_id, estado: c.estado, error: null, aviso: c.aviso });
    }
    if (c.estado === "copiado") {
      const { renombrado } = await configurarConjunto({ cuenta: c.account_id, id: c.adset_id as string, nombre: c.nombre, presupuesto: c.daily_budget }, deps);
      if (!renombrado) {
        nombre = c.adset_origen_nombre || c.nombre;
        c.aviso = `El conjunto «${c.nombre}» se creó, pero Meta no dejó ponerle el nombre: quedó como «${nombre}», igual que el original. Renómbralo en Ads Manager.`;
      }
      await guardarConjunto(id, { estado: "listo", error: null, aviso: c.aviso });
    }
  } catch (fallo) {
    if (!(fallo instanceof PublicadorError)) throw fallo;
    if (esFreno(fallo.fallo)) {
      const segundos = fallo.esperaSeg ?? VENTANA_CREACIONES_SEG;
      if (fallo.fallo !== "ritmo") return pausar(c.account_id, fallo.fallo === "autenticar" ? "autenticar" : "limite", segundos, corrida);
      await aplicarAConjunto(storeId, id, { siguiente_intento: dentroDe(reloj, segundos) });
      return false;
    }
    if (fallo.fallo === "temporal" && intentos + 1 < INTENTOS_MAX) {
      await aplicarAConjunto(storeId, id, { intentos: intentos + 1, error: fallo.texto, siguiente_intento: dentroDe(reloj, esperaDeReintento(intentos + 1)) });
      return false;
    }
    const texto = (
      c.adset_id
        ? `El conjunto «${c.nombre}» se creó en pausa en Meta, pero no quedó con ${c.daily_budget != null ? "el presupuesto pedido (tiene el del conjunto original): no lo actives" : "su nombre"}. ${fallo.texto}`
        : `No se pudo crear el conjunto «${c.nombre}». ${fallo.texto}`
    ).slice(0, 500);
    await guardarConjunto(id, { estado: "error", error: texto });
    await aplicarAConjunto(storeId, id, { estado: "error", error: texto, siguiente_intento: null });
    corrida.errores += 1;
    return false;
  }
  await aplicarAConjunto(storeId, id, { adset_id: c.adset_id, adset_name: nombre.slice(0, 300), intentos: 0, error: null, siguiente_intento: null });
  return true;
}

/** Un paso de UN anuncio ya tomado. Siempre lo suelta. */
async function trabajarAnuncio(tomada: Publicacion, limite: number, deps: PublicadorDeps, corrida: Corrida, reloj: Reloj): Promise<void> {
  const { id, store_id: storeId, account_id: cuenta } = tomada;
  let pub = tomada;
  let suelta = false;
  const soltar = async (cambios: Parameters<typeof guardarPublicacion>[2]) => {
    suelta = true;
    await guardarPublicacion(storeId, id, cambios);
  };
  try {
    if (!pub.adset_id) {
      if (pub.conjunto_id == null) return await soltar({ estado: "error", error: "Este anuncio no tiene un conjunto de destino. Descártalo y vuelve a crearlo." });
      if (!(await prepararConjunto(storeId, pub.conjunto_id, deps, corrida, reloj, pub.intentos))) return;
      // El id del conjunto ya está en el renglón: se relee con él, sin soltarlo.
      pub = await guardarPublicacion(storeId, id, {}, false);
    }
    const r = await avanzarPublicacion(
      pub,
      { simple: pub.simple, presupuestoMs: Math.max(1, Math.min(PRESUPUESTO_MS, limite - reloj.ahora())) },
      async (cambios) => {
        pub = await guardarPublicacion(storeId, id, cambios, false);
      },
      deps,
    );
    corrida.pasos += 1;
    if (r.freno) {
      const segundos = r.esperaSeg ?? VENTANA_CREACIONES_SEG;
      if (r.freno === "ritmo") return await soltar({ ...r.cambios, siguiente_intento: dentroDe(reloj, segundos) });
      await soltar(r.cambios);
      return await pausar(cuenta, r.freno, segundos, corrida);
    }
    if (r.pasajero && pub.intentos + 1 < INTENTOS_MAX) {
      const intentos = pub.intentos + 1;
      const aMedias = pub.tipo === "video" && !pub.creative_id && pub.avance.consultas == null;
      return await soltar({
        intentos,
        // Sigue en la cola, con el último error a la vista.
        error: r.cambios.error,
        siguiente_intento: dentroDe(reloj, esperaDeReintento(intentos)),
        // Al tercer fallo seguido de una subida a medias, se empieza de nuevo: su sesión en Meta pudo vencer.
        ...(aMedias && intentos >= 3 ? { video_id: null, avance: {} } : {}),
      });
    }
    const estado = r.cambios.estado ?? pub.estado;
    if (estado === "creado") corrida.creados += 1;
    if (estado === "error") corrida.errores += 1;
    await soltar({
      error: null,
      ...r.cambios,
      ...(estado === "error" ? {} : { intentos: 0 }),
      siguiente_intento: r.seguir && estado === "procesando" ? dentroDe(reloj, esperaDeProceso(r.cambios.avance?.consultas ?? 0)) : null,
    });
  } finally {
    if (!suelta) await guardarPublicacion(storeId, id, {});
  }
}

/** Primero lo que está más cerca de terminar; dentro de eso, en el orden del lote. */
const CERCANIA: Partial<Record<EstadoPublicacion, number>> = { procesando: 0, subiendo: 1, pendiente: 2 };

/** Trabaja una cuenta publicitaria, de a un anuncio, hasta `limite` o hasta que no quede nada por hacer. */
export async function trabajarCuenta(
  { storeId, cuenta }: { storeId: number; cuenta: string },
  limite: number,
  corrida: Corrida = corridaVacia(),
  reloj: Reloj = RELOJ,
  base: PublicadorDeps = {},
): Promise<Corrida> {
  const store = getFinanceStoreById(storeId);
  if (!store) {
    corrida.fallas.push(`tienda ${storeId} desconocida`);
    return corrida;
  }
  const quien = randomUUID();
  if (!(await tomarCuenta(cuenta, quien, TURNO_SEG))) return corrida;
  corrida.cuentas += 1;
  const uso = new Map<string, CupoCuenta>();
  const deps: PublicadorDeps = { ...base, store: store.code, uso, plantillas: new Map<string, PlantillaCreativo>(), reservar: reservarCreacion, anunciosDeOtros: anunciosDeRenglones };
  /** Los que otro proceso tomó justo antes: no se insiste con ellos en esta corrida. */
  const saltar = new Set<number>();
  try {
    while (reloj.ahora() < limite) {
      const libres = (await porTrabajar(storeId, cuenta, reloj.ahora())).filter((p) => !saltar.has(p.id));
      if (!libres.length) {
        const proximo = await proximoTurno(storeId, cuenta);
        const falta = proximo == null ? Infinity : proximo - reloj.ahora();
        // Lo que ya tocaba y no está libre lo tiene otro proceso: no se espera aquí.
        if (falta <= 0 || falta > ESPERA_CORTA_MS || reloj.ahora() + falta >= limite) break;
        await reloj.dormir(falta + 250);
        continue;
      }
      // Renueva el turno. Si se perdió, o alguien pausó la cuenta, se corta aquí.
      if (!(await tomarCuenta(cuenta, quien, TURNO_SEG))) break;
      const { id } = [...libres].sort((a, b) => (CERCANIA[a.estado] ?? 9) - (CERCANIA[b.estado] ?? 9) || a.id - b.id)[0];
      const tomada = await tomarPublicacion(storeId, id, reloj.ahora());
      if (!tomada) {
        saltar.add(id);
        continue;
      }
      if (!enMarcha(tomada) || !tomada.en_cola) {
        await guardarPublicacion(storeId, id, {});
        saltar.add(id);
        continue;
      }
      await trabajarAnuncio(tomada, limite, deps, corrida, reloj);
      if ((uso.get(cuenta)?.uso ?? 0) >= USO_FRENAR) await pausar(cuenta, "limite", PAUSA_PREVENTIVA_SEG, corrida);
    }
  } catch (fallo) {
    if (!(fallo instanceof CuentaEnPausa)) throw fallo;
  } finally {
    await soltarCuenta(cuenta, quien);
  }
  return corrida;
}

/** Una corrida del cron. Una cuenta con problemas no detiene a las demás. */
export async function trabajarCola(reloj: Reloj = RELOJ): Promise<Corrida> {
  const corrida = corridaVacia();
  const limite = reloj.ahora() + CORRIDA_MS;
  await deAVarios(await cuentasConTrabajo(), CUENTAS_A_LA_VEZ, async (una) => {
    try {
      await trabajarCuenta(una, limite, corrida, reloj);
    } catch (fallo) {
      const texto = fallo instanceof Error ? fallo.message : String(fallo);
      console.error(`[publicador] cuenta ${una.cuenta}:`, texto);
      corrida.fallas.push(`cuenta ${una.cuenta}: ${texto}`.slice(0, 200));
    }
  });
  return corrida;
}
