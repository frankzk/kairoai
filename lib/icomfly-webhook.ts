// Avisos de iComfly a Kairo (webhooks salientes de iComfly), 11/12/2026.
//
// POR QUE EXISTE: Kairo iba a buscar los chats a iComfly cada 5 minutos, asi
// que un lead nuevo tardaba entre segundos y casi 6 minutos en aparecer en
// Leads (medido: "Mi mamá Linda", 3 min 16 s). iComfly puede avisar apenas
// llega un mensaje (`message_received`); con el aviso, Kairo hace una pasada
// rapida de los chats mas recientes y el lead entra en segundos. El cron de 5
// minutos sigue de respaldo.
//
// Cada tienda tiene su suscripcion en iComfly y su clave:
//   URL    https://<kairo>/api/icomfly/webhook?store=mireva-cr
//   Clave  ICOMFLY_WEBHOOK_SECRET_CR / _HN / _SV  (Vercel, Sensitive)
// iComfly firma cada aviso en X-Icomfly-Signature (HMAC-SHA256 del cuerpo).
//
// Este modulo es puro (se prueba en tests/icomfly-webhook.test.ts); la ruta
// esta en app/api/icomfly/webhook/route.ts.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const SUFIJO: Record<string, string> = { "mireva-cr": "CR", "mireva-hn": "HN", "mireva-sv": "SV" };

/** Nombre de la variable con la clave de la tienda (nunca su valor). */
export function variableDelSecreto(storeCode: string): string | null {
  const sufijo = SUFIJO[storeCode];
  return sufijo ? `ICOMFLY_WEBHOOK_SECRET_${sufijo}` : null;
}

export function secretoDeTienda(storeCode: string, env: Record<string, string | undefined> = process.env): string | null {
  const nombre = variableDelSecreto(storeCode);
  const valor = nombre ? env[nombre]?.trim() : "";
  return valor || null;
}

const iguales = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/**
 * Firma de iComfly: HMAC-SHA256 del cuerpo tal como llego. Se acepta en hex o
 * en base64, con o sin el prefijo "sha256=" (el formato exacto no esta
 * documentado y cualquiera de los cuatro prueba lo mismo: que quien firma
 * conoce la clave).
 */
export function firmaValida(body: string, header: string | null | undefined, secret: string): boolean {
  const recibida = (header ?? "").trim().replace(/^sha256=/i, "");
  if (!recibida || !secret) return false;
  const esperada = createHmac("sha256", secret).update(body, "utf8").digest();
  const candidatas: Buffer[] = [];
  if (/^[0-9a-f]{64}$/i.test(recibida)) candidatas.push(Buffer.from(recibida, "hex"));
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(recibida))
    candidatas.push(Buffer.from(recibida.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  return candidatas.some((candidata) => iguales(candidata, esperada));
}

const texto = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

/** Nombre del evento ("message_received", …) venga donde venga. */
export function eventoDe(payload: unknown): string {
  const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  return (texto(p.event) || texto(p.evento) || texto(p.type) || texto(p.topic) || "desconocido").slice(0, 80);
}

/**
 * Id del aviso para no procesarlo dos veces si iComfly lo reintenta. Si no
 * trae uno propio, la huella del cuerpo: el mismo reintento da la misma.
 */
export function idDelAviso(payload: unknown, body: string, cabecera?: string | null): string {
  const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const propio = texto(cabecera) || texto(p.id) || texto(p.event_id) || texto(p.webhook_id) || texto(p.delivery_id);
  return propio ? propio.slice(0, 120) : `sha256:${createHash("sha256").update(body, "utf8").digest("hex")}`;
}

/** Como mucho una pasada rapida por tienda cada tantos milisegundos. */
export const VENTANA_PASADA_MS = 8_000;
/** Margen por relojes distintos entre instancias. */
const MARGEN_RELOJ_MS = 1_000;

export type DecisionPasada =
  | { accion: "sincronizar" }
  /** Otra pasada empezo despues de que llego este aviso: ya lo cubre. */
  | { accion: "cubierto" }
  | { accion: "esperar"; ms: number };

/**
 * Que hace un aviso que no consiguio el turno. `ultimoInicio` es cuando
 * empezo la ultima pasada de la tienda y `llegada` cuando llego este aviso.
 * Una pasada que empezo despues de la llegada ya leyo el mensaje (iComfly lo
 * tiene antes de avisar). Si empezo antes, se espera a que cierre la ventana y
 * se vuelve a pedir turno: asi ningun mensaje queda para el cron.
 */
export function decidirPasada(
  llegada: number,
  ultimoInicio: number | null,
  ahora: number,
  ventanaMs = VENTANA_PASADA_MS,
): DecisionPasada {
  if (ultimoInicio == null || ahora - ultimoInicio >= ventanaMs) return { accion: "sincronizar" };
  if (ultimoInicio >= llegada + MARGEN_RELOJ_MS) return { accion: "cubierto" };
  return { accion: "esperar", ms: Math.max(50, ultimoInicio + ventanaMs - ahora + 50) };
}

export interface TurnoPasada {
  tomado: boolean;
  /** Cuando empezo la ultima pasada de la tienda (ms), si se sabe. */
  ultimoInicio: number | null;
}

export interface DepsPasada {
  /** Pide el turno de la tienda: solo lo da si la ultima pasada ya cerro su ventana. */
  tomarTurno: () => Promise<TurnoPasada>;
  /** La pasada rapida; devuelve cuantos leads NUEVOS creo. */
  sincronizar: () => Promise<{ nuevos: number }>;
  /** Reparto entre asesoras (solo se llama si hubo leads nuevos). */
  repartir: () => Promise<unknown>;
  dormir: (ms: number) => Promise<void>;
  ahora: () => number;
}

export type ResultadoPasada =
  | { hecho: "sincronizado"; nuevos: number; repartido: boolean }
  | { hecho: "cubierto" }
  | { hecho: "sin_turno" };

/**
 * Lo que hace Kairo con un aviso valido: conseguir el turno de la tienda (o
 * confirmar que otra pasada ya lo cubre), leer los chats mas recientes y, si
 * entro un lead nuevo, repartirlo ya en vez de esperar al cron de reparto.
 */
export async function ejecutarPasada(llegada: number, deps: DepsPasada, intentos = 4): Promise<ResultadoPasada> {
  for (let i = 0; i < intentos; i++) {
    const turno = await deps.tomarTurno();
    if (turno.tomado) {
      const { nuevos } = await deps.sincronizar();
      let repartido = false;
      if (nuevos > 0) {
        // El reparto nunca tumba la pasada: el lead ya esta en Kairo y el cron
        // de reparto lo recoge a lo sumo en 5 minutos.
        repartido = await deps
          .repartir()
          .then(() => true)
          .catch(() => false);
      }
      return { hecho: "sincronizado", nuevos, repartido };
    }
    const decision = decidirPasada(llegada, turno.ultimoInicio, deps.ahora());
    if (decision.accion === "cubierto") return { hecho: "cubierto" };
    if (decision.accion === "esperar") await deps.dormir(decision.ms);
  }
  return { hecho: "sin_turno" };
}
