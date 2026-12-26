// Lado navegador de la telefonia: que proveedor usa la tienda (Configuracion ›
// Telefonia, lib/telefonia.ts) y como le pide el boton "Llamar" al telefono de
// la pagina que marque.
//
// El boton y el telefono viven en arboles de componentes distintos (el boton
// en cada ficha, el telefono una vez por pagina), asi que se hablan con
// eventos de ventana.

import type { ConfigTelefonia, ProveedorTelefonia } from "@/lib/telefonia";

export type { ConfigTelefonia, ProveedorTelefonia };

const configs = new Map<string, Promise<ConfigTelefonia>>();

/**
 * Proveedor principal y de respaldo de la tienda. Se pregunta una vez por
 * pagina y tienda. Si la consulta falla se asume Telnyx sin respaldo, que es
 * lo que usaban todas las tiendas: un error aqui nunca debe dejar a la asesora
 * sin telefono.
 */
export function configTelefoniaCliente(store: string): Promise<ConfigTelefonia> {
  let config = configs.get(store);
  if (!config) {
    config = fetch(`/api/telefonia?store=${encodeURIComponent(store)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Partial<ConfigTelefonia> | null): ConfigTelefonia => ({
        principal: d?.principal === "zadarma" ? "zadarma" : "telnyx",
        respaldo: d?.respaldo === "zadarma" || d?.respaldo === "telnyx" ? d.respaldo : null,
      }))
      .catch((): ConfigTelefonia => {
        configs.delete(store);
        return { principal: "telnyx", respaldo: null };
      });
    configs.set(store, config);
  }
  return config;
}

// ─── Cambiar al respaldo ─────────────────────────────────────────────────────
//
// El telefono de la pagina monta UN proveedor (con dos, la asesora quedaria
// registrada en dos centralitas). Si el principal no conecta, el boton
// "Llamar" pide pasar al de respaldo; queda asi hasta recargar la pagina o
// cambiar de tienda.

const USAR_EVENT = "kairo:telefono-usar";

export function usarProveedor(proveedor: ProveedorTelefonia): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ProveedorTelefonia>(USAR_EVENT, { detail: proveedor }));
}

export function onUsarProveedor(callback: (proveedor: ProveedorTelefonia) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => callback((e as CustomEvent<ProveedorTelefonia>).detail);
  window.addEventListener(USAR_EVENT, handler);
  return () => window.removeEventListener(USAR_EVENT, handler);
}

/** Desde donde se llamo: cada panel reconoce SU llamada con esto. */
export interface ContextoLlamada {
  leadId?: number;
  orderName?: string;
  incidentId?: number;
}

/** Llamada por el telefono propio de Zadarma (components/ZadarmaPhone.tsx). */
export interface LlamadaZadarma {
  /** Numero internacional en digitos (50688887777); el telefono le pone el "+". */
  destino: string;
  contexto?: ContextoLlamada;
}

export interface LlamadaTelnyx {
  /** Numero del cliente en E.164 con '+'. */
  destino: string;
  /** Numero de la tienda que ve el cliente. */
  callerNumber: string;
  /** Id de la llamada de Kairo, para el webhook. */
  clientState: string;
  contexto?: ContextoLlamada;
}

// ─── Como termino: para premarcar "Contestó" / "No contestó" ────────────────

/**
 * Segundos que tiene que sonar el telefono del CLIENTE para premarcar "No
 * contestó": unos 3 timbres (cada uno dura ~5 s). Si la asesora corta antes,
 * no se premarca nada: no seria justo darlo por no contestado al primer timbre.
 */
export const SEGUNDOS_TIMBRE_NO_CONTESTO = 15;

export type SugerenciaLlamada = "contesto" | "no_contesto";

/**
 * Que premarcar al colgar. Solo premarca: la asesora lo confirma con un clic.
 * - Contesto el cliente → "Contestó".
 * - Ocupado o rechazada → "No contestó" (el cliente corto, no la asesora).
 * - Sono al menos SEGUNDOS_TIMBRE_NO_CONTESTO sin contestar → "No contestó".
 * - Cualquier otra cosa (se corto antes, no llego a sonar) → nada.
 */
export function sugerenciaDeLlamada(r: {
  contestada: boolean;
  segundosTimbre: number;
  causa?: string | null;
}): SugerenciaLlamada | null {
  if (r.contestada) return "contesto";
  const causa = String(r.causa ?? "").toUpperCase();
  if (causa === "USER_BUSY" || causa === "CALL_REJECTED") return "no_contesto";
  return r.segundosTimbre >= SEGUNDOS_TIMBRE_NO_CONTESTO ? "no_contesto" : null;
}

export interface ResultadoLlamada {
  contexto: ContextoLlamada;
  sugerencia: SugerenciaLlamada | null;
  segundosTimbre: number;
}

const RESULTADO_EVENT = "kairo:resultado-llamada";

/** Lo emite el telefono (Telnyx o Zadarma) al colgar. */
export function avisarResultadoLlamada(resultado: ResultadoLlamada): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ResultadoLlamada>(RESULTADO_EVENT, { detail: resultado }));
}

/** Lo escucha cada panel; filtra por su lead, pedido o novedad. */
export function onResultadoLlamada(callback: (resultado: ResultadoLlamada) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => callback((e as CustomEvent<ResultadoLlamada>).detail);
  window.addEventListener(RESULTADO_EVENT, handler);
  return () => window.removeEventListener(RESULTADO_EVENT, handler);
}

// ─── Estado del telefono de la pagina ───────────────────────────────────────
//
// El boton "Llamar" lo consulta ANTES de pedirle la llamada al servidor: si el
// telefono no esta conectado o ya hay una llamada en curso, no se crea nada.
// Antes el servidor creaba la llamada y el telefono la rechazaba despues, y
// quedaba en el historial como "marcando" para siempre (01/11/2026).

export interface EstadoTelefono {
  /** Que telefono esta montado (null = ninguno todavia). */
  proveedor?: ProveedorTelefonia | null;
  /** Conectado y listo para marcar. */
  listo: boolean;
  /** Hay una llamada marcando, timbrando o en curso. */
  enCurso: boolean;
  /** Current connection error, for the call button to explain why dialing is blocked. */
  motivo?: string;
  /**
   * Zadarma sin extensión: no había libres al abrir, o la tomó alguien que iba a
   * llamar. No es un error: al pulsar «Llamar» consigue una (despertarTelefono).
   */
  reposo?: boolean;
  /** La extensión de Zadarma con la que marcaría. */
  extension?: string;
}

let estadoTelefono: EstadoTelefono = { proveedor: null, listo: false, enCurso: false };
const ESTADO_EVENT = "kairo:telefono-estado";

/** Lo publica el telefono montado cada vez que cambia. */
export function publicarEstadoTelefono(estado: EstadoTelefono): void {
  estadoTelefono = estado;
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<EstadoTelefono>(ESTADO_EVENT, { detail: estado }));
}

export function estadoTelefonoActual(): EstadoTelefono {
  return estadoTelefono;
}

export function onEstadoTelefono(callback: (estado: EstadoTelefono) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => callback((e as CustomEvent<EstadoTelefono>).detail);
  window.addEventListener(ESTADO_EVENT, handler);
  return () => window.removeEventListener(ESTADO_EVENT, handler);
}

/** Por que no se puede llamar ahora, o null si se puede. */
export function motivoParaNoLlamar(estado: EstadoTelefono): string | null {
  if (estado.enCurso) return "Ya hay una llamada en curso: cuélgala antes de llamar a otro cliente.";
  if (!estado.listo) return estado.motivo || "El teléfono todavía se está conectando: espera unos segundos y vuelve a llamar.";
  return null;
}

const DESPERTAR_EVENT = "kairo:telefono-despertar";

/** Pide al telefono de Zadarma que consiga una extension YA, para llamar. */
export function despertarTelefono(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DESPERTAR_EVENT));
}

export function onDespertarTelefono(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(DESPERTAR_EVENT, callback);
  return () => window.removeEventListener(DESPERTAR_EVENT, callback);
}

/**
 * Espera a que el telefono de la pagina sea `proveedor` y pueda marcar. Si esta
 * en reposo lo despierta (una vez): quien pulsa «Llamar» no tiene que hacer nada
 * mas. Si despues de despertarlo falla, no agota la espera. `despertar` lo
 * intenta tambien cuando muestra un error, en vez de esperar su reintento.
 */
export function esperarTelefonoListo(
  proveedor: ProveedorTelefonia,
  ms: number,
  opciones: { despertar?: boolean } = {},
): Promise<boolean> {
  const listo = (e: EstadoTelefono) => e.proveedor === proveedor && e.listo;
  if (listo(estadoTelefono)) return Promise.resolve(true);
  if (ms <= 0 || typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    let despierto = false;
    let acabado = false;
    const fin = (v: boolean) => {
      if (acabado) return;
      acabado = true;
      window.clearTimeout(t);
      quitar();
      resolve(v);
    };
    const revisar = (e: EstadoTelefono) => {
      if (listo(e)) return fin(true);
      if (e.proveedor !== proveedor) return;
      if (!despierto && (e.reposo || (opciones.despertar && e.motivo))) {
        despierto = true;
        despertarTelefono();
      } else if (despierto && e.motivo) fin(false);
    };
    const t = window.setTimeout(() => fin(listo(estadoTelefono)), ms);
    const quitar = onEstadoTelefono(revisar);
    revisar(estadoTelefono);
  });
}

const MARCAR_EVENT = "kairo:telnyx-marcar";

/** Pide al telefono de Telnyx de la pagina que marque. */
export function marcarTelnyx(llamada: LlamadaTelnyx): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<LlamadaTelnyx>(MARCAR_EVENT, { detail: llamada }));
}

export function onMarcarTelnyx(callback: (llamada: LlamadaTelnyx) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => callback((e as CustomEvent<LlamadaTelnyx>).detail);
  window.addEventListener(MARCAR_EVENT, handler);
  return () => window.removeEventListener(MARCAR_EVENT, handler);
}

const MARCAR_ZADARMA_EVENT = "kairo:zadarma-marcar";

/** Pide al telefono de Zadarma de la pagina que marque. */
export function marcarZadarma(llamada: LlamadaZadarma): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<LlamadaZadarma>(MARCAR_ZADARMA_EVENT, { detail: llamada }));
}

export function onMarcarZadarma(callback: (llamada: LlamadaZadarma) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => callback((e as CustomEvent<LlamadaZadarma>).detail);
  window.addEventListener(MARCAR_ZADARMA_EVENT, handler);
  return () => window.removeEventListener(MARCAR_ZADARMA_EVENT, handler);
}

// ─── El proveedor fallo antes de sonar ───────────────────────────────────────
//
// Conexion, credenciales, saldo: no es culpa del cliente. El boton que llamo
// ofrece el proveedor de respaldo de la tienda, si tiene.

export interface FalloProveedor {
  proveedor: ProveedorTelefonia;
  motivo: string;
  contexto: ContextoLlamada;
  /** Codigo SIP con que el proveedor rechazo la llamada, si lo hubo (503…). */
  codigo?: number;
}

const FALLO_EVENT = "kairo:telefono-fallo";

export function avisarFalloProveedor(fallo: FalloProveedor): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<FalloProveedor>(FALLO_EVENT, { detail: fallo }));
}

export function onFalloProveedor(callback: (fallo: FalloProveedor) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => callback((e as CustomEvent<FalloProveedor>).detail);
  window.addEventListener(FALLO_EVENT, handler);
  return () => window.removeEventListener(FALLO_EVENT, handler);
}

// ─── Reintento automatico por el respaldo (23/12/2026) ───────────────────────
//
// 503 Service Unavailable: el proveedor no tiene ruta hacia ESE numero en ese
// momento. No es saldo ni bloqueo (esos dan 402 / 403 y fallan todas): la
// llamada siguiente suele entrar. En El Salvador pasaba en 1 de cada 8
// llamadas por Zadarma y la asesora tenia que ver el aviso y pulsar «Llamar
// por Telnyx». Ahora esa llamada se reintenta sola por el respaldo, una vez, y
// al colgar el telefono vuelve al principal: el respaldo cobra distinto y no
// debe quedar puesto por un rechazo aislado.

/** Codigos SIP con los que la llamada se reintenta sola por el respaldo. */
export const CODIGOS_DE_REINTENTO: readonly number[] = [503];

/**
 * El proveedor por el que se reintenta sola la llamada, o null si no toca:
 * solo cuando fallo el principal con un codigo de reintento, la tienda tiene
 * otro proveedor de respaldo y esta llamada no se reintento ya.
 */
export function respaldoParaReintentar(
  fallo: Pick<FalloProveedor, "proveedor" | "codigo">,
  config: ConfigTelefonia | null,
  yaReintento: boolean,
): ProveedorTelefonia | null {
  if (yaReintento || !config?.respaldo) return null;
  if (fallo.proveedor !== config.principal || config.respaldo === fallo.proveedor) return null;
  return fallo.codigo != null && CODIGOS_DE_REINTENTO.includes(fallo.codigo) ? config.respaldo : null;
}

let vueltaPendiente: { principal: ProveedorTelefonia; limpiar: () => void } | null = null;

/** Deja sin efecto la vuelta al principal que estuviera esperando (cambio de tienda). */
export function cancelarVueltaAlPrincipal(): void {
  vueltaPendiente?.limpiar();
  vueltaPendiente = null;
}

/**
 * Si hay una vuelta al principal esperando, la hace ya y devuelve ese
 * proveedor; si no, null. Para el clic en «Llamar» que llega justo despues de
 * colgar: la llamada nueva sale por el principal, no por el respaldo.
 */
export function adelantarVueltaAlPrincipal(): ProveedorTelefonia | null {
  const principal = vueltaPendiente?.principal ?? null;
  cancelarVueltaAlPrincipal();
  if (principal) usarProveedor(principal);
  return principal;
}

/**
 * Despues de un reintento por el respaldo: cuando esa llamada termina, el
 * telefono de la pagina vuelve al principal. Si la llamada no llega a empezar
 * en `esperaMs`, vuelve igual. Vive aqui y no en el boton porque la asesora
 * puede cerrar la ficha con la llamada en curso.
 */
export function volverAlPrincipalAlColgar(
  principal: ProveedorTelefonia,
  respaldo: ProveedorTelefonia,
  opciones: { esperaMs?: number; demoraMs?: number } = {},
): void {
  if (typeof window === "undefined") return;
  cancelarVueltaAlPrincipal();
  const { esperaMs = 30_000, demoraMs = 1_500 } = opciones;
  let empezo = false;
  let demora: number | undefined;
  const limpiar = () => {
    quitar();
    window.clearTimeout(espera);
    window.clearTimeout(demora);
  };
  const volver = () => {
    limpiar();
    vueltaPendiente = null;
    usarProveedor(principal);
  };
  const quitar = onEstadoTelefono((e) => {
    // El telefono ya es otro (lo cambio alguien mas): no hay nada que devolver.
    if (e.proveedor && e.proveedor !== respaldo) {
      limpiar();
      vueltaPendiente = null;
      return;
    }
    if (e.proveedor !== respaldo) return;
    if (e.enCurso) empezo = true;
    // Un momento despues de colgar: que el telefono termine de avisar como acabo.
    else if (empezo && demora === undefined) demora = window.setTimeout(volver, demoraMs);
  });
  const espera = window.setTimeout(() => !empezo && volver(), esperaMs);
  vueltaPendiente = { principal, limpiar };
}
