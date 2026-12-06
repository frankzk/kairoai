// De dónde nació el lead de un pedido creado desde Leads en Kairo (06/12/2026).
//
// Un lead no aparece en Kairo de la nada: llegó por un anuncio de WhatsApp, por
// la página web (dejó un carrito o tocó el botón de WhatsApp de la página) o
// escribió por su cuenta. Marketing los tenía todos en "Desde Leads en Kairo",
// dentro de WhatsApp. Con esto se separan y los de la página web pasan a su
// canal, porque la pauta que los trajo fue hacia la página.
//
// Tres señales, en este orden:
//   1. ANUNCIO: el contacto del chat trae un anuncio de Meta (iComfly lo guarda
//      en el contacto; por pedido no lo enlaza cuando lo crea el conector) y ese
//      anuncio llegó antes del pedido, hasta 30 días antes. → "anuncio".
//   2. PÁGINA WEB: sin anuncio, y el lead traía un carrito o formulario de la
//      página, o su primer mensaje es el del botón de WhatsApp de la página
//      ("Quiero más información acerca de…", "Tengo una consulta…"). → "web".
//   3. Lo demás → "sin_anuncio": no se registró anuncio ni señal de la página.
//      Incluye los chats con saludo típico de anuncio en los que WhatsApp no
//      pasó el dato: no se dan por orgánicos ni por anuncio.
//
// El contacto guarda solo su ÚLTIMO anuncio. Si el cliente tocó otro anuncio
// después de comprar, el de antes ya no está: en pedidos viejos, "desde anuncio"
// puede quedar corto. Los pedidos nuevos se revisan a los minutos de crearse.
//
// Puro: se prueba en tests/lead-order-origin.test.ts. La base y el cron están
// en lib/lead-order-origin-db.ts.

export type LeadOrderOrigin = "anuncio" | "web" | "sin_anuncio";

export type FirstMessageKind = "boton_web" | "saludo_anuncio" | "libre" | "ninguno";

const norm = (text: unknown) =>
  String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/**
 * Clase del primer mensaje del cliente. El botón de WhatsApp de la página web
 * de iComfly manda "Quiero más información acerca de <producto>" o "Tengo una
 * consulta…"; los anuncios traen su saludo ("Me interesa…", "Quiero conocer…",
 * "¿Puedo obtener más información…?", "¡Hola! Quiero más información").
 */
export function firstMessageKind(text: unknown, inboundCount: unknown): FirstMessageKind {
  const t = norm(text);
  if (!t) return Number(inboundCount) > 0 ? "libre" : "ninguno";
  if (t.startsWith("quiero mas informacion acerca de") || t.startsWith("tengo una consulta")) return "boton_web";
  if (
    t.includes("me interesa") ||
    t.includes("quiero conocer") ||
    t.includes("puedo obtener mas informacion") ||
    /^¡?hola!? ?quiero mas informacion\.?$/.test(t)
  )
    return "saludo_anuncio";
  return "libre";
}

export interface ContactReferral {
  sourceUrl: string | null;
  headline: string | null;
  /** ISO; null si iComfly no dijo cuándo llegó. */
  receivedAt: string | null;
}

const text = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * El anuncio del contacto según `producto_del_anuncio_de_contacto`, o null si
 * no trae. De la respuesta solo se usan el enlace, el título y la fecha: el
 * producto que iComfly "enlaza" al anuncio no es fiable y no se lee.
 */
export function parseContactReferral(respuesta: unknown): ContactReferral | null {
  const referral = (respuesta as { referral?: unknown } | null)?.referral;
  if (!referral || typeof referral !== "object" || Array.isArray(referral)) return null;
  const r = referral as Record<string, unknown>;
  const sourceUrl = text(r.referral_source_url);
  const headline = text(r.referral_headline);
  const received = Date.parse(text(r.referral_received_at, 40));
  if (!sourceUrl && !headline && !Number.isFinite(received)) return null;
  return {
    sourceUrl: /^https:\/\//i.test(sourceUrl) ? sourceUrl : null,
    headline: headline || null,
    receivedAt: Number.isFinite(received) ? new Date(received).toISOString() : null,
  };
}

/** Días hacia atrás en los que un anuncio todavía explica el pedido. */
export const REFERRAL_WINDOW_DAYS = 30;
/** Margen por relojes distintos: el anuncio puede figurar unos minutos después del pedido. */
const AFTER_ORDER_MS = 60 * 60_000;

/**
 * ¿Ese anuncio es el que trajo ESTE pedido? Tiene que haber llegado antes del
 * pedido y no más de 30 días antes. Sin alguna de las dos fechas no se puede
 * descartar: cuenta.
 */
export function referralExplainsOrder(receivedAt: string | null | undefined, orderCreatedAt: string | null | undefined): boolean {
  const received = Date.parse(String(receivedAt ?? ""));
  const created = Date.parse(String(orderCreatedAt ?? ""));
  if (!Number.isFinite(received) || !Number.isFinite(created)) return true;
  return received <= created + AFTER_ORDER_MS && received >= created - REFERRAL_WINDOW_DAYS * 86_400_000;
}

/** Lo guardado de un pedido ya revisado. */
export interface LeadOrderOriginCheck {
  hasReferral: boolean;
  referralReceivedAt: string | null;
  orderCreatedAt: string | null;
  leadCart: boolean;
  firstMessageKind: FirstMessageKind;
}

export function leadOrderOrigin(check: LeadOrderOriginCheck): LeadOrderOrigin {
  if (check.hasReferral && referralExplainsOrder(check.referralReceivedAt, check.orderCreatedAt)) return "anuncio";
  if (check.leadCart || check.firstMessageKind === "boton_web") return "web";
  return "sin_anuncio";
}

const KINDS: readonly FirstMessageKind[] = ["boton_web", "saludo_anuncio", "libre", "ninguno"];

/** Fila de la base → origen; null si el pedido no se pudo revisar todavía. */
export function leadOrderOriginOf(row: unknown): LeadOrderOrigin | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (typeof r.has_referral !== "boolean") return null;
  return leadOrderOrigin({
    hasReferral: r.has_referral,
    referralReceivedAt: typeof r.referral_received_at === "string" ? r.referral_received_at : null,
    orderCreatedAt: typeof r.order_created_at === "string" ? r.order_created_at : null,
    leadCart: r.lead_cart === true,
    firstMessageKind: KINDS.includes(r.first_message_kind as FirstMessageKind) ? (r.first_message_kind as FirstMessageKind) : "ninguno",
  });
}

/** Columnas que lee Marketing. */
export const LEAD_ORDER_ORIGIN_COLUMNS =
  "icomfly_order_id,order_created_at,has_referral,referral_received_at,lead_cart,first_message_kind";
