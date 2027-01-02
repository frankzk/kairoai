// Herramientas del conector MCP que operan pauta EN VIVO (30/12/2026): encender
// los anuncios de un lote, encender o pausar campañas, conjuntos y anuncios,
// cambiar un presupuesto diario y duplicar una campaña.
//
// Es un permiso aparte del de publicar (kairo_mcp_keys.tiendas_operar): sin él no
// se listan ni se pueden llamar. La clave de la variable KAIRO_MCP_TOKEN no lo
// tiene nunca. Lo que valen todas:
//   · La tienda tiene que estar en ese permiso, y la cuenta publicitaria ser de la
//     tienda. Cada campaña, conjunto o anuncio se lee por su id antes de tocarlo.
//   · Tope de presupuesto por clave (lib/kairo-mcp-tope.ts): no lo puede poner, ni
//     encender algo que lo tenga más alto.
//   · Topes opcionales por clave al subir o encender: la suma de la cuenta, las
//     subidas del día y el % por subida (lib/kairo-mcp-limites.ts).
//   · Cada escritura se anota antes de hacerla (lib/kairo-mcp-auditoria.ts); si no
//     se puede anotar, no se hace.
//   · Nada se borra ni se archiva. Si Meta frena, se para y se dice qué faltó.
import { Auditor, type TipoMeta } from "./kairo-mcp-auditoria";
import { McpToolError, type McpTool } from "./kairo-mcp";
import { Limites } from "./kairo-mcp-limites";
import type { TopesEnVivo } from "./kairo-mcp-claves";
import type { McpStore } from "./kairo-mcp-marketing";
import { conTextos, idMeta, loteId, NO_EXISTE, texto, type McpPublicadorContext } from "./kairo-mcp-publicador";
import { excedeElTope } from "./kairo-mcp-tope";
import { budgetClaimDetail, budgetDoneDetail, budgetMarker, budgetTransition } from "./marketing-budget-change";
import { dbBudgetLedger } from "./marketing-budget-change-server";
import {
  buscarCopia,
  configurarCampana,
  conjuntosQueGastarian,
  copiarCampana,
  leerRecurso,
  ponerEstado,
  ponerPresupuesto,
  type RecursoMeta,
} from "./marketing-operador-server";
import { ESPERA_AUTENTICAR_SEG, esFreno, factorDeMoneda, limpiarNombre, NOMBRE_MAX, presupuestoEnTexto, type Publicacion } from "./marketing-publicador";
import { enMarcha } from "./marketing-publicador-cola";
import { guardarPublicacion, leerLote, pausarCuenta, pausasDeCuentas, reservarCreacion } from "./marketing-publicador-db";
import {
  activarPublicacion,
  anunciosDeCampana,
  CADA_30_SEGUNDOS,
  campanasDestino,
  conjuntosDestino,
  cuentasDelPublicador,
  estadosEnMeta,
  PublicadorError,
  type CuentaPublicador,
  type PublicadorDeps,
} from "./marketing-publicador-server";
import { marketingStoreInfo } from "./marketing-stores";
import { guardarBases, leerBases, SurfSinTabla } from "./marketing-surf-db";

export interface McpOperadorContext extends McpPublicadorContext {
  /** Tiendas donde la clave opera en vivo. */
  operar: McpStore[];
  /** Topes opcionales al subir un presupuesto o encender algo. */
  topes: TopesEnVivo;
  /** La clave (para la auditoría). Sin ella no se opera. */
  keyId: number | null;
  /** Cuándo llegó la petición: varias llamadas juntas comparten el mismo tiempo. */
  inicio: number;
}

type Args = Record<string, unknown>;

/** Lo que trabaja una petición antes de responder con lo que falta: el conector corta a los 120 s. */
const TIEMPO_MS = 45_000;
const IDS_MAX = 50;
const CADA_30 = "Meta deja cambiar el mismo conjunto una vez cada 30 segundos: repite la llamada en medio minuto.";
const textoDe = (error: PublicadorError) => (error.texto === CADA_30_SEGUNDOS ? CADA_30 : error.texto);

interface Escena {
  tienda: McpStore;
  storeId: number;
  cuenta: CuentaPublicador;
  /** Quién queda anotado. */
  autor: string;
  deps: PublicadorDeps;
  auditor: Auditor;
  limites: Limites;
  /** Conjuntos y campañas ya leídos en esta llamada. */
  leidos: Map<string, Promise<RecursoMeta | null>>;
}

function tiendaDe(args: Args, ctx: McpOperadorContext): McpStore {
  const pedida = texto(args.tienda).toLowerCase();
  if (!pedida && ctx.operar.length === 1) return ctx.operar[0];
  const tienda = ctx.operar.find((s) => s.code === pedida);
  if (!tienda) throw new McpToolError(`Esta clave puede operar en: ${ctx.operar.map((s) => `"${s.code}" (${s.label})`).join(", ")}. Indica «tienda» con uno de esos códigos.`);
  return tienda;
}

/** Tienda con permiso, cuenta de esa tienda y quién queda anotado. Nada se escribe sin pasar por aquí. */
async function escenaDe(tienda: McpStore, cuentaId: string, herramienta: string, ctx: McpOperadorContext): Promise<Escena> {
  if (ctx.keyId == null || !ctx.operar.some((s) => s.code === tienda.code)) throw new McpToolError("Esta clave no puede operar en vivo.");
  if (Date.now() - ctx.inicio > TIEMPO_MS) throw new McpToolError("Mandaste demasiadas llamadas juntas y se acabó el tiempo antes de esta. No se cambió nada: repítela sola.");
  const deps: PublicadorDeps = { store: tienda.code, reservar: reservarCreacion };
  const cuenta = (await cuentasDelPublicador(deps)).find((c) => c.id === cuentaId);
  if (!cuenta) throw new McpToolError("Esa cuenta publicitaria no es de esta tienda.");
  if (!cuenta.moneda) throw new McpToolError("Meta no contestó por esa cuenta publicitaria. No se cambió nada: vuelve a intentarlo en un minuto.");
  const storeId = marketingStoreInfo(tienda.code).id;
  return { tienda, storeId, cuenta, autor: ctx.autor, deps, auditor: new Auditor({ keyId: ctx.keyId, autor: ctx.autor, storeId, herramienta, cuenta: cuentaId }), limites: new Limites({ tienda: tienda.code, storeId, cuenta: cuentaId, moneda: cuenta.moneda, deps }, ctx.topes), leidos: new Map() };
}

/** Con la cuenta retenida o en su límite no se crea, no se enciende y no se sube nada. */
async function exigirSinPausa(e: Escena): Promise<void> {
  if (!e.cuenta.activa) throw new McpToolError("Esa cuenta publicitaria no está activa en Meta.");
  const [pausa] = await pausasDeCuentas([e.cuenta.id]);
  if (!pausa) return;
  throw new McpToolError(
    pausa.motivo === "autenticar"
      ? `Meta retuvo la cuenta ${e.cuenta.id} y pide autenticarla: una persona debe completar el aviso «Autentica tu cuenta» en el Administrador de anuncios. Kairo no cambia nada ahí hasta las ${pausa.hasta}.`
      : `La cuenta ${e.cuenta.id} llegó al límite de solicitudes de Meta. Vuelve a intentarlo después de las ${pausa.hasta}.`,
  );
}

/** Si Meta retiene la cuenta por algo que hizo el conector, la cola del Publicador también se detiene. */
async function anotarRetencion(error: unknown, cuenta: string): Promise<void> {
  if (error instanceof PublicadorError && error.fallo === "autenticar") await pausarCuenta(cuenta, "autenticar", ESPERA_AUTENTICAR_SEG).catch(() => undefined);
}

const enTexto = (e: Escena, diario: number | null) => (diario == null ? null : { valor: diario, texto: presupuestoEnTexto(diario, e.cuenta.moneda) });

const leerUnaVez = (e: Escena, tipo: TipoMeta, id: string): Promise<RecursoMeta | null> => {
  const clave = `${tipo}:${id}`;
  const lectura = e.leidos.get(clave) ?? leerRecurso(e.cuenta.id, tipo, id, e.deps);
  e.leidos.set(clave, lectura);
  return lectura;
};

/**
 * ¿Se puede encender? Lo que se enciende gasta el presupuesto de donde esté: el
 * suyo, el de su conjunto (ABO) o el de su campaña (CBO). Ese es el que tiene que
 * caber en el tope de la clave. null = sí. Si no se sabe cuál es, no se enciende.
 */
async function porQueNoEncender(r: RecursoMeta, e: Escena, tope: number): Promise<string | null> {
  const total = "usa un presupuesto total, que el tope diario de la clave no puede medir. Lo enciende una persona.";
  const sinDato = `Meta no dice con qué presupuesto gastaría «${r.nombre}», así que no se puede comparar con el tope de la clave. Lo enciende una persona.`;
  const revisar = async (duenio: RecursoMeta): Promise<string | null> => {
    if (duenio.total) return `«${duenio.nombre}» ${total}`;
    const excede = duenio.diario == null ? sinDato : await excedeElTope(e.tienda.code, duenio.diario, e.cuenta.moneda, tope);
    return excede && duenio.id !== r.id && duenio.diario != null ? `Gasta el presupuesto de «${duenio.nombre}» (${duenio.id}): ${excede}` : excede;
  };
  if (r.tipo !== "campaign") {
    const conjunto = r.tipo === "adset" ? r : r.adsetId ? await leerUnaVez(e, "adset", r.adsetId) : null;
    if (!conjunto) return sinDato;
    if (conjunto.total || conjunto.diario != null) return revisar(conjunto);
    const campana = conjunto.campaignId ? await leerUnaVez(e, "campaign", conjunto.campaignId) : null;
    return campana ? revisar(campana) : sinDato;
  }
  if (r.total || r.diario != null) return revisar(r);
  // ABO: al encender la campaña arrancan todos sus conjuntos que no están en pausa.
  const arrancan = await conjuntosQueGastarian(e.cuenta.id, r.id, e.deps);
  if (!arrancan) return `«${r.nombre}» tiene demasiados conjuntos para comprobar sus presupuestos. La enciende una persona.`;
  for (const c of arrancan) {
    const motivo = await revisar(c);
    if (motivo) return `El conjunto «${c.nombre}» (${c.id}) arrancaría con ella. ${motivo}`;
  }
  return null;
}

/* --------------------------------------------------- 1. Encender un lote */

async function activarLote(args: Args, ctx: McpOperadorContext) {
  if (args.activar_conjuntos_nuevos !== undefined && typeof args.activar_conjuntos_nuevos !== "boolean") throw new McpToolError("«activar_conjuntos_nuevos» debe ser true o false.");
  const conConjuntos = args.activar_conjuntos_nuevos !== false;
  const tienda = tiendaDe(args, ctx);
  const lote = loteId(args);
  const filas = await leerLote(marketingStoreInfo(tienda.code).id, lote);
  if (!filas.length) throw new McpToolError(NO_EXISTE);
  const e = await escenaDe(tienda, filas[0].account_id, "marketing_pub_activar_lote", ctx);
  return e.limites.turno(() => encenderLote({ e, ctx, lote, filas, conConjuntos }));
}

async function encenderLote({ e, ctx, lote, filas, conConjuntos }: { e: Escena; ctx: McpOperadorContext; lote: string; filas: Publicacion[]; conConjuntos: boolean }) {
  const listos = filas.filter((p) => p.estado === "creado" && p.ad_id && p.account_id === e.cuenta.id);
  const enCola = filas.filter(enMarcha).length;
  const inicio = ctx.inicio;
  const enMeta = new Map<string, boolean>();
  const mirar = async (ids: string[]) => {
    for (let i = 0; i < ids.length; i += 50) (await estadosEnMeta(e.cuenta.id, ids.slice(i, i + 50), e.deps)).forEach((s, id) => enMeta.set(id, s.encendido));
  };
  // Los que ya se encendieron antes: si alguien los pausó después, fue a propósito.
  // Se dicen, no se vuelven a encender (repetir esta llamada no puede revivirlos).
  const activos = filas.filter((p) => p.estado === "activo" && p.ad_id && p.account_id === e.cuenta.id).map((p) => p.ad_id as string);
  await mirar(activos);
  const pausadosDespues = activos.filter((id) => enMeta.get(id) === false);
  const base = {
    lote_id: lote,
    ad_account_id: e.cuenta.id,
    ya_activos: activos.length - pausadosDespues.length,
    ...(pausadosDespues.length
      ? { pausados_despues: pausadosDespues, nota_pausados: "Se encendieron antes y después alguien los pausó: no se tocan. Para encenderlos otra vez, usa marketing_ads_cambiar_estado con esos ids." }
      : {}),
    ...(enCola ? { todavia_en_cola: enCola } : {}),
  };
  if (!listos.length) return { ...base, activados: 0, fallidos: [], nota: enCola ? "Todavía no hay anuncios creados para encender: espera a que la cola termine." : "No hay anuncios en pausa para encender en este lote." };
  await exigirSinPausa(e);

  // Cómo está cada anuncio ahora en Meta: pudo encenderlo o borrarlo una persona.
  await mirar(listos.map((p) => p.ad_id as string));

  // Los conjuntos del lote, nuevos o no: si lo que gastarían no cabe en el tope, ni ellos ni sus anuncios se encienden.
  const encendidos = new Set<string>();
  const cerrados = new Map<string, string>();
  const enPausa: string[] = [];
  const nuevos = new Set(listos.filter((p) => p.adset_nuevo).map((p) => p.adset_id));
  for (const id of Array.from(new Set(listos.map((p) => p.adset_id)))) {
    if (!id) continue;
    const conjunto = await leerUnaVez(e, "adset", id);
    const motivo = !conjunto || conjunto.estado === "ARCHIVED" || conjunto.estado === "DELETED" ? "Su conjunto ya no está en Meta." : await porQueNoEncender(conjunto, e, ctx.tope);
    if (motivo || !conjunto) {
      cerrados.set(id, motivo ?? "");
      continue;
    }
    if (conjunto.estado === "ACTIVE") encendidos.add(id);
    else if (!conConjuntos || !nuevos.has(id)) {
      encendidos.add(id); // «ya resuelto»: activarPublicacion no lo toca.
      enPausa.push(id);
    } else {
      const deLaCuenta = await e.limites.porQueNoEncender(conjunto);
      if (deLaCuenta) cerrados.set(id, deLaCuenta);
    }
  }

  const conjuntosActivados: string[] = [];
  const fallidos: Array<{ anuncio: string; ad_id: string | null; error: string }> = [];
  let activados = 0;
  let yaEncendidos = 0;
  let pendientes = 0;
  let esperaSeg: number | null = null;
  const fallar = (p: Publicacion, error: string) => fallidos.push({ anuncio: p.ad_name, ad_id: p.ad_id, error });
  const guardar = (p: Publicacion) =>
    guardarPublicacion(e.storeId, p.id, { estado: "activo", activated_by: ctx.autor, activated_at: new Date().toISOString(), error: null }, false).catch(() =>
      // En Meta ya está encendido: la próxima llamada lo ve y completa el registro.
      console.error("[mcp] anuncio encendido sin anotar en el lote"),
    );
  for (let i = 0; i < listos.length; i++) {
    const p = listos[i];
    const cerrado = p.adset_id ? cerrados.get(p.adset_id) : "No se sabe de qué conjunto es.";
    if (cerrado !== undefined) {
      fallar(p, cerrado);
      continue;
    }
    const encendido = enMeta.get(p.ad_id as string);
    if (encendido === undefined) {
      fallar(p, "Ese anuncio ya no está en Meta.");
      continue;
    }
    if (encendido && (!p.adset_nuevo || !p.adset_id || encendidos.has(p.adset_id))) {
      await guardar(p);
      yaEncendidos++;
      continue;
    }
    if (Date.now() - inicio > TIEMPO_MS) {
      pendientes = listos.length - i;
      break;
    }
    const r = await activarPublicacion(p, e.deps, encendidos, async (recurso, escritura) => {
      const cambio = await e.auditor.escribir(
        { tipo: recurso.tipo, id: recurso.id, antes: { estado: "PAUSED", lote }, despues: { estado: "ACTIVE", lote } },
        () => escritura().catch(async (error) => {
          await anotarRetencion(error, e.cuenta.id);
          throw error;
        }),
      );
      if (recurso.tipo === "adset") conjuntosActivados.push(recurso.id);
      return cambio;
    });
    if (r.ok) {
      await guardar(p);
      activados++;
      continue;
    }
    if (e.auditor.caido) throw new McpToolError(`${r.texto}${activados ? ` Antes de eso se encendieron ${activados}.` : ""}`);
    // Meta frenó: ni este ni los que siguen quedan con error.
    if (r.esperaSeg) {
      pendientes = listos.length - i;
      esperaSeg = r.esperaSeg;
      break;
    }
    fallar(p, r.texto);
  }

  const campana = await campanasDestino(e.cuenta.id, e.deps).then((l) => l.find((c) => c.id === filas[0].campaign_id) ?? null).catch(() => null);
  return {
    ...base,
    activados,
    ...(yaEncendidos ? { ya_estaban_encendidos: yaEncendidos } : {}),
    conjuntos_activados: conjuntosActivados,
    fallidos,
    ...(pendientes ? { pendientes, repetir_en_segundos: esperaSeg ?? 0, siguiente: "Repite la misma llamada para seguir: los ya encendidos no se tocan." } : {}),
    ...(enPausa.length ? { conjuntos_en_pausa: enPausa, nota_conjuntos: "Sus anuncios no salen hasta que enciendas esos conjuntos." } : {}),
    ...(campana?.estado === "PAUSED" ? { nota_campana: `La campaña «${campana.nombre}» (${campana.id}) está en pausa: nada sale hasta encenderla con marketing_ads_cambiar_estado.` } : {}),
  };
}

/* ------------------------------------------------- 2. Encender o pausar */

const TIPOS: Record<TipoMeta, string> = { campaign: "una campaña", adset: "un conjunto", ad: "un anuncio" };
const tipoDe = <T extends TipoMeta>(v: unknown, validos: readonly T[]): T => {
  if (!validos.includes(v as T)) throw new McpToolError(`«tipo» debe ser ${validos.map((t) => `"${t}"`).join(" o ")}.`);
  return v as T;
};

const idsDe = (v: unknown): string[] => {
  if (!Array.isArray(v) || !v.length || v.length > IDS_MAX) throw new McpToolError(`«ids» debe tener de 1 a ${IDS_MAX} ids.`);
  return Array.from(new Set(v.map((id) => idMeta(id, "ids"))));
};
const MOTIVO_MAX = 300;
/** Por qué se hace: opcional, y queda en el historial. */
const motivoDe = (args: Args): string | null => {
  const crudo = args.motivo;
  if (crudo === undefined || crudo === null) return null;
  if (typeof crudo !== "string" || crudo.length > MOTIVO_MAX) throw new McpToolError(`«motivo» es un texto de hasta ${MOTIVO_MAX} caracteres.`);
  return crudo.replace(/\s+/g, " ").trim() || null;
};

async function cambiarEstado(args: Args, ctx: McpOperadorContext) {
  const tienda = tiendaDe(args, ctx);
  const tipo = tipoDe(args.tipo, ["campaign", "adset", "ad"] as const);
  if (args.estado !== "ACTIVE" && args.estado !== "PAUSED") throw new McpToolError("«estado» debe ser \"ACTIVE\" o \"PAUSED\". Kairo no borra ni archiva.");
  const estado = args.estado;
  const ids = idsDe(args.ids);
  const motivo = motivoDe(args);
  const e = await escenaDe(tienda, idMeta(args.ad_account_id, "ad_account_id"), "marketing_ads_cambiar_estado", ctx);
  const hacer = () => aplicarEstado({ e, ctx, tipo, estado, ids, nota: motivo });
  return estado === "ACTIVE" ? e.limites.turno(hacer) : hacer();
}

async function aplicarEstado({ e, ctx, tipo, estado, ids, nota }: { e: Escena; ctx: McpOperadorContext; tipo: TipoMeta; estado: "ACTIVE" | "PAUSED"; ids: string[]; nota: string | null }) {
  // Pausar se puede siempre: es lo que hace falta si algo va mal.
  if (estado === "ACTIVE") await exigirSinPausa(e);

  // Todo se lee y se comprueba antes de cambiar el primero.
  const leidos = new Map<string, RecursoMeta | null>();
  for (let i = 0; i < ids.length; i += 8)
    await Promise.all(ids.slice(i, i + 8).map(async (id) => leidos.set(id, await leerRecurso(e.cuenta.id, tipo, id, e.deps))));

  const inicio = ctx.inicio;
  const resultados: Array<Record<string, unknown>> = [];
  const sinIntentar: string[] = [];
  let esperaSeg: number | null = null;
  let parar = false;
  for (const id of ids) {
    const r = leidos.get(id) ?? null;
    if (!r) {
      resultados.push({ id, antes: null, despues: null, error: `No es ${TIPOS[tipo]} de esa cuenta.` });
      continue;
    }
    const linea = { id, nombre: r.nombre, antes: r.estado };
    if (r.estado !== "ACTIVE" && r.estado !== "PAUSED") {
      resultados.push({ ...linea, despues: r.estado, error: "Está archivado o borrado: Kairo no lo cambia." });
      continue;
    }
    if (r.estado === estado) {
      resultados.push({ ...linea, despues: r.estado, sin_cambios: true });
      continue;
    }
    if (parar || Date.now() - inicio > TIEMPO_MS) {
      sinIntentar.push(id);
      continue;
    }
    let motivo: string | null = null;
    try {
      motivo = estado === "ACTIVE" ? ((await porQueNoEncender(r, e, ctx.tope)) ?? (await e.limites.porQueNoEncender(r))) : null;
    } catch (error) {
      if (!(error instanceof PublicadorError)) throw error;
      if (esFreno(error.fallo)) {
        parar = true;
        esperaSeg = error.esperaSeg;
        sinIntentar.push(id);
        continue;
      }
      motivo = "Meta no contestó al leer su presupuesto, así que no se encendió. Repite la llamada con este id.";
    }
    if (motivo) {
      resultados.push({ ...linea, despues: r.estado, error: motivo });
      continue;
    }
    try {
      await e.auditor.escribir({ tipo, id, antes: { estado: r.estado, nombre: r.nombre }, despues: { estado, nombre: r.nombre }, motivo: nota }, () => ponerEstado(e.cuenta.id, id, estado, e.deps));
      resultados.push({ ...linea, despues: estado });
    } catch (error) {
      if (!(error instanceof PublicadorError)) throw error;
      if (e.auditor.caido) {
        resultados.push({ ...linea, despues: r.estado, error: error.texto });
        parar = true;
        continue;
      }
      await anotarRetencion(error, e.cuenta.id);
      // Los 30 segundos son de ESE conjunto: los demás siguen.
      const deUno = error.texto === CADA_30_SEGUNDOS;
      if (esFreno(error.fallo) && !deUno) {
        parar = true;
        esperaSeg = error.esperaSeg;
      }
      const incierto = error.fallo === "temporal";
      resultados.push({ ...linea, despues: incierto ? null : r.estado, error: incierto ? `${error.texto} No se sabe si el cambio quedó: repite la llamada, no se duplica.` : textoDe(error) });
    }
  }
  return {
    ad_account_id: e.cuenta.id,
    tipo,
    estado_pedido: estado,
    cambiados: resultados.filter((r) => !r.error && !r.sin_cambios).length,
    con_error: resultados.filter((r) => r.error).length,
    resultados,
    ...(sinIntentar.length ? { sin_intentar: sinIntentar, ...(esperaSeg ? { repetir_en_segundos: esperaSeg } : {}), siguiente: "Repite la llamada con esos ids." } : {}),
  };
}

/* ------------------------------------------------------ 3. Presupuesto */

const presupuestoDe = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) throw new McpToolError("«daily_budget» debe ser un entero mayor que cero, en la unidad mínima de la moneda de la cuenta (en USD, centavos: 1500 = USD 15,00).");
  return v;
};

/** Ni por debajo del mínimo de la cuenta ni por encima del tope de la clave. */
async function revisarPresupuesto(diario: number, e: Escena, tope: number): Promise<void> {
  const piso = Math.max(e.cuenta.presupuestoMinimo ?? 0, factorDeMoneda(e.cuenta.moneda));
  if (diario < piso) throw new McpToolError(`El presupuesto diario mínimo de esta cuenta es ${presupuestoEnTexto(piso, e.cuenta.moneda)}; pediste ${presupuestoEnTexto(diario, e.cuenta.moneda)}. No se cambió nada.`);
  const excede = await excedeElTope(e.tienda.code, diario, e.cuenta.moneda, tope);
  if (excede) throw new McpToolError(`${excede} No se cambió nada.`);
}

interface ConPresupuesto {
  r: RecursoMeta;
  campana: RecursoMeta;
  diario: number;
}
/** El objeto que tiene ese presupuesto diario. Con el nivel cruzado dice cuál es el correcto. */
async function leerPresupuesto(e: Escena, tipo: "campaign" | "adset", id: string): Promise<ConPresupuesto> {
  const r = await leerRecurso(e.cuenta.id, tipo, id, e.deps);
  if (!r) throw new McpToolError(`Ese id no es ${TIPOS[tipo]} de esa cuenta. No se cambió nada.`);
  if (r.estado !== "ACTIVE" && r.estado !== "PAUSED") throw new McpToolError("Está archivado o borrado: Kairo no lo cambia.");
  if (r.total) throw new McpToolError(`«${r.nombre}» usa un presupuesto total, no diario: Kairo no lo cambia.`);
  const campana = tipo === "campaign" ? r : r.campaignId ? await leerRecurso(e.cuenta.id, "campaign", r.campaignId, e.deps) : null;
  if (!campana) throw new McpToolError("No se pudo leer la campaña de ese conjunto. No se cambió nada.");
  const cbo = campana.diario != null || campana.total;
  if (tipo === "adset" && cbo) throw new McpToolError(`El presupuesto de «${r.nombre}» está en su campaña (CBO). Cambia la campaña: tipo "campaign", id ${campana.id}.`);
  if (tipo === "campaign" && !cbo) throw new McpToolError(`«${r.nombre}» tiene el presupuesto en sus conjuntos (ABO). Cambia el del conjunto: tipo "adset".`);
  if (r.diario == null) throw new McpToolError(`Meta no dice el presupuesto diario de «${r.nombre}». No se cambió nada.`);
  return { r, campana, diario: r.diario };
}

interface PedidoPresupuesto {
  tipo: "campaign" | "adset";
  id: string;
  diario: number;
  motivo: string | null;
}

async function actualizarPresupuesto(args: Args, ctx: McpOperadorContext) {
  const tienda = tiendaDe(args, ctx);
  const tipo = tipoDe(args.tipo, ["campaign", "adset"] as const);
  const id = idMeta(args.id, "id");
  const diario = presupuestoDe(args.daily_budget);
  const motivo = motivoDe(args);
  const e = await escenaDe(tienda, idMeta(args.ad_account_id, "ad_account_id"), "marketing_ads_actualizar_presupuesto", ctx);
  await exigirSinPausa(e);
  await revisarPresupuesto(diario, e, ctx.tope);
  return ponerDiario(e, { tipo, id, diario, motivo });
}

/** Subir pasa por los topes de la clave, con la cuenta reservada y el valor releído. Bajar, no. */
async function ponerDiario(e: Escena, p: PedidoPresupuesto) {
  const antes = await leerPresupuesto(e, p.tipo, p.id);
  if (p.diario <= antes.diario || !e.limites.hay) return escribirPresupuesto(e, p, antes);
  return e.limites.turno(async () => {
    const ahora = await leerPresupuesto(e, p.tipo, p.id);
    if (p.diario > ahora.diario) {
      const tope = await e.limites.porQueNoSubir(ahora.r, ahora.diario, p.diario);
      if (tope) throw new McpToolError(`${tope} No se cambió nada.`);
    }
    return escribirPresupuesto(e, p, ahora);
  });
}

/** El presupuesto de antes de la primera subida es la base, si no tenía una. El aviso, si no se pudo guardar. */
async function guardarPrimeraBase(e: Escena, p: PedidoPresupuesto, antes: number, autor: string): Promise<string | null> {
  try {
    await guardarBases([{ level: p.tipo, object_id: p.id, store_id: e.storeId, account_id: e.cuenta.id, daily_budget: antes, moneda: e.cuenta.moneda as string, origen: "primera_subida", por: autor, motivo: null }], true);
    return null;
  } catch (error) {
    return error instanceof SurfSinTabla ? null : "No se pudo guardar el presupuesto de antes como base: fíjalo con marketing_ads_fijar_presupuesto_base.";
  }
}

async function escribirPresupuesto(e: Escena, p: PedidoPresupuesto, { r, campana, diario: antes }: ConPresupuesto) {
  const { tipo, id, diario } = p;
  const cabeza = { ad_account_id: e.cuenta.id, tipo, id, nombre: r.nombre, antes: enTexto(e, antes) };
  if (antes === diario) return { ...cabeza, despues: enTexto(e, antes), sin_cambios: true };

  // El mismo registro que el botón de Kairo: el cambio sale en Marketing, y si una
  // persona está cambiando ese presupuesto ahora mismo, uno de los dos espera.
  const moneda = e.cuenta.moneda as string;
  const objetivo = { level: tipo, id, name: r.nombre };
  const cambio = { target: objetivo, currentMinor: antes, nextMinor: diario, currency: moneda };
  const registro = dbBudgetLedger(e.storeId, `${e.autor.replace(/^mcp-\d+:/, "")} (asistente)`);
  const reserva = await registro.claim({
    accountId: e.cuenta.id,
    campaignId: campana.id,
    campaignName: campana.nombre || r.nombre,
    detail: budgetClaimDetail(cambio),
    marker: budgetMarker(objetivo),
    transition: budgetTransition(antes, diario, moneda),
  });
  if (!reserva.ok) throw new McpToolError(reserva.reason);
  const avisoBase = diario > antes ? await guardarPrimeraBase(e, p, antes, e.autor) : null;

  const releer = () => leerRecurso(e.cuenta.id, tipo, id, e.deps).then((x) => x?.diario ?? null).catch(() => null);
  let leido: number | null = null;
  try {
    await e.auditor.escribir(
      { tipo, id, antes: { daily_budget: antes, moneda, nombre: r.nombre }, despues: { daily_budget: diario, moneda, nombre: r.nombre }, motivo: p.motivo },
      async () => {
        try {
          await ponerPresupuesto(e.cuenta.id, id, diario, e.deps);
          leido = await releer();
        } catch (error) {
          // Sin respuesta clara: ¿quedó igual?
          if (!(error instanceof PublicadorError) || error.fallo !== "temporal") throw error;
          leido = await releer();
          if (leido !== diario) throw error;
        }
      },
    );
  } catch (error) {
    const incierto = !(error instanceof PublicadorError) || error.fallo === "temporal";
    // Si no se sabe, la reserva queda como rastro y frena otro intento seguido.
    if (!incierto) await registro.release(reserva.id);
    await anotarRetencion(error, e.cuenta.id);
    if (incierto) throw new McpToolError(`Meta no confirmó el cambio. Pedido: de ${presupuestoEnTexto(antes, moneda)} a ${presupuestoEnTexto(diario, moneda)}. Consulta el presupuesto con marketing_pub_listar_recursos o en el Administrador de anuncios antes de repetir.`);
    throw error;
  }
  await registro.confirm(reserva.id, budgetDoneDetail(cambio));
  return {
    ...cabeza,
    despues: enTexto(e, leido ?? diario),
    ...(leido === diario ? {} : { aviso: leido == null ? "Meta aceptó el cambio, pero no se pudo volver a leer." : "Meta aceptó el cambio y todavía devuelve otro valor: puede tardar unos segundos." }),
    ...(p.motivo ? { motivo: p.motivo } : {}),
    ...(avisoBase ? { aviso_base: avisoBase } : {}),
  };
}

/* ------------------------------------------------ 3b. Presupuesto base */

/** Guarda la base en Kairo. No cambia nada en Meta. */
async function fijarBase(args: Args, ctx: McpOperadorContext) {
  const tienda = tiendaDe(args, ctx);
  const tipo = tipoDe(args.tipo, ["campaign", "adset"] as const);
  const id = idMeta(args.id, "id");
  const pedido = args.daily_budget === undefined || args.daily_budget === null ? null : presupuestoDe(args.daily_budget);
  const motivo = motivoDe(args);
  const e = await escenaDe(tienda, idMeta(args.ad_account_id, "ad_account_id"), "marketing_ads_fijar_presupuesto_base", ctx);
  const { r, diario: actual } = await leerPresupuesto(e, tipo, id);
  const diario = pedido ?? actual;
  await revisarPresupuesto(diario, e, ctx.tope);
  const moneda = e.cuenta.moneda as string;
  try {
    const anterior = (await leerBases({ ids: [id] })).find((b) => b.level === tipo) ?? null;
    const antes = anterior ? Number(anterior.daily_budget) : null;
    await e.auditor.escribir({ tipo, id, antes: { presupuesto_base: antes, moneda, nombre: r.nombre }, despues: { presupuesto_base: diario, moneda, nombre: r.nombre }, motivo }, () =>
      guardarBases([{ level: tipo, object_id: id, store_id: e.storeId, account_id: e.cuenta.id, daily_budget: diario, moneda, origen: "manual", por: e.autor, motivo }]),
    );
    return { ad_account_id: e.cuenta.id, tipo, id, nombre: r.nombre, base_antes: enTexto(e, antes), base: enTexto(e, diario), presupuesto_actual: enTexto(e, actual), nota: "El presupuesto en Meta no cambió: esto es a lo que vuelve marketing_ads_restaurar_presupuesto_base." };
  } catch (error) {
    if (error instanceof SurfSinTabla) throw new McpToolError(error.message);
    throw error;
  }
}

/** Devuelve cada objeto a su base. Bajar se puede siempre; si la base es más alta que lo actual, valen los topes. */
async function restaurarBase(args: Args, ctx: McpOperadorContext) {
  const tienda = tiendaDe(args, ctx);
  const ids = idsDe(args.ids);
  const motivo = motivoDe(args) ?? "Vuelve a su presupuesto base";
  const e = await escenaDe(tienda, idMeta(args.ad_account_id, "ad_account_id"), "marketing_ads_restaurar_presupuesto_base", ctx);
  await exigirSinPausa(e);
  const bases = await leerBases({ ids }).catch((error) => {
    throw error instanceof SurfSinTabla ? new McpToolError(error.message) : error;
  });
  const resultados: Array<Record<string, unknown>> = [];
  const sinIntentar: string[] = [];
  let esperaSeg: number | null = null;
  let parar = false;
  for (const id of ids) {
    const base = bases.find((b) => b.object_id === id && b.account_id === e.cuenta.id);
    if (!base) {
      resultados.push({ id, error: "No tiene un presupuesto base guardado en esa cuenta. Fíjalo con marketing_ads_fijar_presupuesto_base." });
      continue;
    }
    if (parar || Date.now() - ctx.inicio > TIEMPO_MS) {
      sinIntentar.push(id);
      continue;
    }
    try {
      const diario = Number(base.daily_budget);
      if (base.moneda !== e.cuenta.moneda) throw new McpToolError("Su base está en otra moneda. Fíjala otra vez.");
      const { diario: actual } = await leerPresupuesto(e, base.level, id);
      if (diario > actual) await revisarPresupuesto(diario, e, ctx.tope);
      const { ad_account_id: _cuenta, ...linea } = await ponerDiario(e, { tipo: base.level, id, diario, motivo });
      void _cuenta;
      resultados.push(linea);
    } catch (error) {
      if (error instanceof PublicadorError) {
        if (e.auditor.caido) parar = true;
        else if (esFreno(error.fallo) && error.texto !== CADA_30_SEGUNDOS) {
          parar = true;
          esperaSeg = error.esperaSeg;
        }
        resultados.push({ id, tipo: base.level, error: textoDe(error) });
      } else if (error instanceof McpToolError) resultados.push({ id, tipo: base.level, error: error.message });
      else throw error;
    }
  }
  return {
    ad_account_id: e.cuenta.id,
    restaurados: resultados.filter((r) => !r.error && !r.sin_cambios).length,
    con_error: resultados.filter((r) => r.error).length,
    resultados,
    ...(sinIntentar.length ? { sin_intentar: sinIntentar, ...(esperaSeg ? { repetir_en_segundos: esperaSeg } : {}), siguiente: "Repite la llamada con esos ids." } : {}),
  };
}

/* ------------------------------------------------ 4. Duplicar una campaña */

/** Un pedido sin final conocido puede seguir en curso este rato. */
const EN_CURSO_MS = 10 * 60_000;
/** Con qué nombre nace la copia de cada pedido: su renglón de auditoría la hace única. */
const marcaDe = (renglon: number) => ` - copia Kairo ${renglon}`;

/**
 * ¿El mismo pedido ya creó su copia y no llegó a ponerle el nombre? Entonces se
 * sigue con esa: repetir nunca deja dos. null = no hay ninguna, se puede copiar.
 */
async function copiaAnterior(e: Escena, renglon: number, base: string, nombre: string): Promise<string | null> {
  for (const previa of await e.auditor.copiasPrevias(renglon, base, nombre)) {
    const id = previa.ok ? previa.campana : await buscarCopia({ cuenta: e.cuenta.id, base, marca: marcaDe(previa.id) }, e.deps);
    const campana = id ? await leerRecurso(e.cuenta.id, "campaign", id, e.deps) : null;
    // Con otro nombre ya se terminó (y alguien la renombró después): no es una copia a medias.
    if (campana?.nombre.endsWith(marcaDe(previa.id)) && (campana.estado === "PAUSED" || campana.estado === "ACTIVE")) {
      if (campana.estado === "ACTIVE") throw new McpToolError(`Esa copia ya existe y alguien la encendió: «${campana.nombre}» (campaign_id ${campana.id}). Kairo no la cambia.`);
      return campana.id;
    }
    if (previa.ok === null && previa.edadMs < EN_CURSO_MS)
      throw new McpToolError(`Ya se pidió duplicar una campaña con el nombre «${nombre}» hace menos de 10 minutos y puede seguir en curso. Espera y repite el mismo pedido: si la copia existe, Kairo sigue con esa.`);
  }
  return null;
}

async function duplicarCampana(args: Args, ctx: McpOperadorContext) {
  const tienda = tiendaDe(args, ctx);
  const base = idMeta(args.campaign_base_id, "campaign_base_id");
  const crudo = texto(args.nombre_campana);
  const nombre = limpiarNombre(args.nombre_campana);
  if (!nombre || crudo.length > NOMBRE_MAX) throw new McpToolError(`«nombre_campana» debe tener de 1 a ${NOMBRE_MAX} caracteres.`);
  const conPresupuesto = args.daily_budget !== undefined && args.daily_budget !== null;
  const diario = conPresupuesto ? presupuestoDe(args.daily_budget) : null;
  const e = await escenaDe(tienda, idMeta(args.ad_account_id, "ad_account_id"), "marketing_pub_duplicar_campana", ctx);
  await exigirSinPausa(e);

  const original = await leerRecurso(e.cuenta.id, "campaign", base, e.deps);
  if (!original || (original.estado !== "ACTIVE" && original.estado !== "PAUSED")) throw new McpToolError("La campaña base no existe en esa cuenta, o está archivada.");
  if (original.total) throw new McpToolError("La campaña base usa un presupuesto total, no diario: Kairo no la duplica. Elige otra.");
  const cbo = original.diario != null;
  if (cbo && diario == null) throw new McpToolError("La campaña base tiene el presupuesto en la campaña (CBO): falta «daily_budget».");
  if (!cbo && diario != null) throw new McpToolError("La campaña base tiene el presupuesto en los conjuntos (ABO): quita «daily_budget» y ponlo en cada conjunto con marketing_pub_crear_lote.");
  if (diario != null) await revisarPresupuesto(diario, e, ctx.tope);

  const campanas = await campanasDestino(e.cuenta.id, e.deps);
  const igual = campanas.find((c) => c.nombre.trim().toLowerCase() === nombre.toLowerCase());
  if (igual) throw new McpToolError(`Ya hay una campaña «${igual.nombre}» en esa cuenta (campaign_id ${igual.id}). Usa esa, o pide otro nombre.`);

  const auditor = e.auditor;
  const renglon = await auditor.abrir({ tipo: "campaign", id: base, antes: { campaign_base_id: base, nombre: original.nombre }, despues: { nombre } });
  let nueva: string;
  try {
    const anterior = await copiaAnterior(e, renglon, base, nombre).catch(async (error) => {
      await auditor.descartar(renglon, "No se copió: hay un pedido igual anterior sin resolver, o no se pudo comprobar.");
      throw error;
    });
    if (anterior) {
      await auditor.descartar(renglon, `No se copió: se sigue con la campaña ${anterior}, de un pedido igual anterior.`);
      nueva = anterior;
    } else
      nueva = await auditor.completar(
        renglon,
        async () => {
          try {
            return await copiarCampana(e.cuenta.id, base, marcaDe(renglon), e.deps);
          } catch (error) {
            if (!(error instanceof PublicadorError) || error.fallo !== "temporal") throw error;
            // Se perdió la respuesta: ¿Meta la creó?
            const hallada = await buscarCopia({ cuenta: e.cuenta.id, base, marca: marcaDe(renglon) }, e.deps).catch(() => null);
            if (!hallada) throw error;
            return hallada;
          }
        },
        (id) => ({ id, despues: { nombre, campaign_id: id, estado: "PAUSED" } }),
      );
  } catch (error) {
    await anotarRetencion(error, e.cuenta.id);
    if (error instanceof PublicadorError && error.fallo === "temporal")
      throw new McpToolError("Meta no confirmó la copia. Repite el mismo pedido en 10 minutos, con el mismo nombre: si la copia existe, Kairo sigue con esa y no crea otra.");
    throw error;
  }

  // Desde aquí la campaña existe: lo que falle se dice con su id.
  const configurar = () =>
    e.auditor.escribir(
      { tipo: "campaign", id: nueva, antes: { copiada_de: base, daily_budget: original.diario }, despues: { nombre, daily_budget: diario, moneda: e.cuenta.moneda, estado: "PAUSED" } },
      () => configurarCampana({ cuenta: e.cuenta.id, id: nueva, nombre, presupuesto: diario }, e.deps),
    );
  try {
    // Poner lo mismo dos veces no cambia nada: un corte se intenta otra vez.
    await configurar().catch((error) => {
      if (error instanceof PublicadorError && error.fallo === "temporal") return configurar();
      throw error;
    });
  } catch (error) {
    await anotarRetencion(error, e.cuenta.id);
    const motivo = error instanceof PublicadorError ? textoDe(error) : "Algo falló.";
    throw new McpToolError(
      `La campaña se copió (campaign_id ${nueva}, en pausa y sin conjuntos), pero no se le pudo poner el nombre${cbo ? ` ni el presupuesto: tiene el de la original, ${presupuestoEnTexto(original.diario as number, e.cuenta.moneda)}` : ""}. ${motivo} Repite el mismo pedido, con el mismo nombre: Kairo sigue con esta campaña y no crea otra.`,
    );
  }

  const [quedo, conjuntos, anuncios] = await Promise.all([
    leerRecurso(e.cuenta.id, "campaign", nueva, e.deps).catch(() => null),
    conjuntosDestino(e.cuenta.id, base, e.deps).catch(() => []),
    anunciosDeCampana(e.cuenta.id, base, e.deps).catch(() => []),
  ]);
  // De la original, lo que sirve para llenar la nueva: primero lo que está encendido.
  const primeroActivos = <T extends { estado: string }>(l: T[]) => [...l].sort((a, b) => Number(b.estado === "ACTIVE") - Number(a.estado === "ACTIVE"));
  const bases = primeroActivos(conjuntos.filter((c) => !c.presupuestoTotal)).slice(0, 10);
  const plantillas = primeroActivos(anuncios.filter((a) => a.plantilla && a.identidad?.acceso !== "no")).slice(0, 10);
  const rara = quedo && quedo.estado !== "PAUSED";
  return {
    ad_account_id: e.cuenta.id,
    campaign_id: nueva,
    nombre,
    estado: quedo?.estado ?? "PAUSED",
    presupuesto_en: cbo ? "campaña (CBO)" : "conjuntos (ABO)",
    daily_budget: enTexto(e, cbo ? (quedo?.diario ?? diario) : null),
    copiada_de: { campaign_id: base, nombre: original.nombre },
    ...(rara ? { alerta: "Meta dice que no está en pausa: ponla en pausa con marketing_ads_cambiar_estado." } : {}),
    para_crear_lote: {
      modo: "nuevo_conjunto",
      daily_budget: cbo ? "No va: usa el de la campaña." : "Obligatorio, en cada conjunto.",
      conjuntos_base: bases.map((c) => ({ conjunto_base_id: c.id, nombre: c.nombre, estado: c.estado })),
      anuncios_plantilla: plantillas.map((a) => ({ anuncio_plantilla_id: a.id, nombre: a.nombre, estado: a.estado })),
    },
    nota: ctx.publicar.some((s) => s.code === e.tienda.code)
      ? "Está en pausa y sin conjuntos ni anuncios. Llénala con marketing_pub_crear_lote usando su campaign_id y un conjunto_base_id y un anuncio_plantilla_id de la original."
      : "Está en pausa y sin conjuntos ni anuncios. Esta clave no puede crear anuncios: la llena una persona, o una clave con el permiso de publicar.",
  };
}

/* ------------------------------------------------------------------ Registro */

const TIENDA = { type: "string", description: "Código de la tienda (mireva-cr, mireva-hn, mireva-sv). Opcional si la clave opera en una sola." };
const CUENTA = { type: "string", description: "Cuenta publicitaria de la tienda (solo números)." };
const MOTIVO = { type: "string", maxLength: MOTIVO_MAX, description: "Por qué se hace. Queda en marketing_historial_cambios." };
const EN_VIVO = "EN VIVO: cambia pauta real. ";
const SIN_SABER = "No se pudo confirmar el resultado. Consulta el estado actual con marketing_pub_listar_recursos o marketing_pub_estado_lote antes de repetir.";

export const OPERADOR_TOOLS: McpTool<McpOperadorContext>[] = [
  {
    name: "marketing_pub_activar_lote",
    title: "Operar: encender los anuncios de un lote",
    escribe: { idempotente: true, enVivo: true },
    description:
      `${EN_VIVO}Enciende los anuncios de un lote del Publicador que ya están creados en pausa y, salvo que digas lo contrario, sus conjuntos nuevos. Empiezan a gastar si la campaña está activa. ` +
      "No enciende nada que gaste un presupuesto (del conjunto o de la campaña) por encima del tope de la clave. Un lote grande puede necesitar varias llamadas: si responde «pendientes», repite la misma.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["lote_id"],
      properties: {
        tienda: TIENDA,
        lote_id: { type: "string" },
        activar_conjuntos_nuevos: { type: "boolean", description: "true (por defecto) = enciende también los conjuntos que creó el lote. false = solo los anuncios: no salen hasta encender su conjunto." },
      },
    },
    run: (args, ctx) => conTextos(() => activarLote(args, ctx), SIN_SABER),
  },
  {
    name: "marketing_ads_cambiar_estado",
    title: "Operar: encender o pausar campañas, conjuntos o anuncios",
    escribe: { idempotente: true, enVivo: true },
    description:
      `${EN_VIVO}Enciende (ACTIVE) o pausa (PAUSED) hasta ${IDS_MAX} campañas, conjuntos o anuncios de una cuenta. Comprueba que cada uno sea de esa cuenta y responde por cada id cómo estaba y cómo quedó. ` +
      "No borra ni archiva. No enciende nada que gaste un presupuesto diario por encima del tope de la clave, sea suyo, de su conjunto o de su campaña (en una campaña ABO cuentan los conjuntos que arrancarían con ella).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ad_account_id", "tipo", "ids", "estado"],
      properties: {
        tienda: TIENDA,
        ad_account_id: CUENTA,
        tipo: { type: "string", enum: ["campaign", "adset", "ad"], description: "Qué son los ids: todos del mismo tipo." },
        ids: { type: "array", minItems: 1, maxItems: IDS_MAX, items: { type: "string" }, description: "Ids de Meta (solo números, como texto)." },
        estado: { type: "string", enum: ["ACTIVE", "PAUSED"] },
        motivo: MOTIVO,
      },
    },
    run: (args, ctx) => conTextos(() => cambiarEstado(args, ctx), SIN_SABER),
  },
  {
    name: "marketing_ads_actualizar_presupuesto",
    title: "Operar: cambiar un presupuesto diario",
    escribe: { idempotente: true, enVivo: true },
    description:
      `${EN_VIVO}Pone el presupuesto diario de UNA campaña (solo si es CBO) o de UN conjunto (solo si su campaña es ABO). Es el valor final, no un aumento. ` +
      "Rechaza menos del mínimo de la cuenta o más de los topes de la clave (por objeto, suma de la cuenta, subidas al día y % por subida), y dice cuál y cuánto se permite. Responde el valor de antes y el de después.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ad_account_id", "tipo", "id", "daily_budget"],
      properties: {
        tienda: TIENDA,
        ad_account_id: CUENTA,
        tipo: { type: "string", enum: ["campaign", "adset"] },
        id: { type: "string" },
        daily_budget: { type: "integer", minimum: 1, description: "En la unidad mínima de la moneda de la cuenta (en USD, centavos: 1500 = USD 15,00)." },
        motivo: MOTIVO,
      },
    },
    run: (args, ctx) => conTextos(() => actualizarPresupuesto(args, ctx), SIN_SABER),
  },
  {
    name: "marketing_ads_fijar_presupuesto_base",
    title: "Operar: fijar el presupuesto base",
    escribe: { idempotente: true, enVivo: true },
    description:
      "Guarda en Kairo el presupuesto base de UNA campaña CBO o de UN conjunto ABO: el valor al que vuelve marketing_ads_restaurar_presupuesto_base. No cambia el presupuesto en Meta. " +
      "Sin daily_budget guarda el actual. Si no se fija, Kairo toma el de antes de la primera subida. No puede pasar del tope de la clave.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ad_account_id", "tipo", "id"],
      properties: {
        tienda: TIENDA,
        ad_account_id: CUENTA,
        tipo: { type: "string", enum: ["campaign", "adset"] },
        id: { type: "string" },
        daily_budget: { type: "integer", minimum: 1, description: "En la unidad mínima de la moneda de la cuenta (en USD, centavos). Sin él, el presupuesto actual." },
        motivo: MOTIVO,
      },
    },
    run: (args, ctx) => conTextos(() => fijarBase(args, ctx), "No se pudo confirmar si la base quedó guardada. Repite la llamada: no se duplica."),
  },
  {
    name: "marketing_ads_restaurar_presupuesto_base",
    title: "Operar: volver al presupuesto base",
    escribe: { idempotente: true, enVivo: true },
    description:
      `${EN_VIVO}Devuelve hasta ${IDS_MAX} campañas o conjuntos a su presupuesto base guardado (campañas y conjuntos se pueden mezclar). Responde por cada id cuánto tenía y cuánto quedó. ` +
      "Si la base es más alta que el presupuesto actual cuenta como una subida, con todos los topes de la clave.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ad_account_id", "ids"],
      properties: {
        tienda: TIENDA,
        ad_account_id: CUENTA,
        ids: { type: "array", minItems: 1, maxItems: IDS_MAX, items: { type: "string" }, description: "Ids de campañas o conjuntos con base guardada." },
        motivo: MOTIVO,
      },
    },
    run: (args, ctx) => conTextos(() => restaurarBase(args, ctx), SIN_SABER),
  },
  {
    name: "marketing_pub_duplicar_campana",
    title: "Operar: duplicar una campaña, en pausa y vacía",
    escribe: { idempotente: false, enVivo: true },
    description:
      "Crea en Meta una copia de una campaña: mismo objetivo, categorías y puja, SIEMPRE en pausa y sin conjuntos ni anuncios. Devuelve el campaign_id nuevo y los conjuntos y anuncios de la original que sirven para llenarla con marketing_pub_crear_lote. " +
      "Si ya hay una campaña con ese nombre, no crea otra: dice cuál es. Repetir el mismo pedido es seguro: sigue con la copia que haya quedado a medias.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ad_account_id", "campaign_base_id", "nombre_campana"],
      properties: {
        tienda: TIENDA,
        ad_account_id: CUENTA,
        campaign_base_id: { type: "string", description: "Campaña activa o en pausa de esa cuenta." },
        nombre_campana: { type: "string", maxLength: NOMBRE_MAX },
        daily_budget: { type: "integer", minimum: 1, description: "Presupuesto diario de la campaña nueva, en la unidad mínima de la moneda (en USD, centavos). Obligatorio si la base es CBO; prohibido si es ABO. No puede pasar del tope de la clave." },
      },
    },
    run: (args, ctx) => conTextos(() => duplicarCampana(args, ctx), SIN_SABER),
  },
];

const topesEnTexto = (t: TopesEnVivo): string =>
  [
    t.cuenta !== null ? `los presupuestos activos de una cuenta no pueden sumar más de ${presupuestoEnTexto(Math.round(t.cuenta * 100), "USD")} al día` : "",
    t.subidas !== null ? `cada campaña o conjunto se sube como mucho ${t.subidas} ${t.subidas === 1 ? "vez" : "veces"} al día` : "",
    t.porcentaje !== null ? `cada subida es de ${t.porcentaje} % como mucho` : "",
  ]
    .filter(Boolean)
    .join("; ");

/** Se suma a las instrucciones del conector solo para una clave que puede operar en vivo. */
export const instruccionesDeOperar = (tiendas: McpStore[], tope: number, topes: TopesEnVivo): string =>
  ` Esta clave opera pauta EN VIVO en ${tiendas.map((s) => s.label).join(", ")}: enciende lotes (marketing_pub_activar_lote), enciende y pausa (marketing_ads_cambiar_estado), ` +
  "cambia presupuestos diarios (marketing_ads_actualizar_presupuesto), los devuelve a su base (marketing_ads_restaurar_presupuesto_base) y duplica campañas en pausa (marketing_pub_duplicar_campana). Estos cambios gastan dinero real: " +
  "confirma con la persona antes de encender o subir un presupuesto, salvo que ya te lo haya pedido. " +
  `Tope: ${presupuestoEnTexto(Math.round(tope * 100), "USD")} al día por campaña o conjunto${topesEnTexto(topes) ? `; además, ${topesEnTexto(topes)}` : ""}. Cada cambio queda anotado con el nombre de la clave. No puede borrar ni archivar nada.`;
