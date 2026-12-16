// Adaptador de las conversaciones de WhatsApp de Icomfly.
// Consume el namespace interno /api/chat/*:
//   GET  /api/chat/conversations?limit&page   -> lista paginada
//   GET  /api/chat/conversations/:id/messages -> transcript
//   GET  /api/chat/labels                     -> catalogo de etiquetas
//   POST /api/chat/conversations/:id/send     -> ENVIAR mensaje (unica escritura)
// Se autentica con el MISMO JWT que /auth/login (reutiliza getChatToken, igual
// flujo que lib/icomfly.ts). Multi-tienda via header X-Active-Store-Ids.
//
// Normalizacion tolerante: los CRM cambian de forma sin avisar, asi que todo
// pasa por pickString/pickNumber/pickBool defensivos.

import type { ConversationMessage, IcomflyConversation } from "./leads-types";
import { VENTANA_CERRADA } from "./chat-ventana";
import { cuentaDeAsesora, type CuentaIcomfly } from "./icomfly-cuentas";

export { VENTANA_CERRADA };

const BASE = process.env.ICOMFLY_BASE || "https://api.icomfly.com/api";

let cachedToken: { token: string; expiresAt: number } | null = null;

async function loginForToken(): Promise<string> {
  const email = process.env.ICOMFLY_EMAIL;
  const password = process.env.ICOMFLY_PASSWORD;
  if (!email || !password) {
    throw new Error("iComfly no configurado: define ICOMFLY_EMAIL + ICOMFLY_PASSWORD (o ICOMFLY_TOKEN).");
  }
  const token = await loginConCredenciales(email, password);
  cachedToken = { token, expiresAt: Date.now() + 50 * 60 * 1000 };
  return token;
}

/** Inicia sesión en iComfly y devuelve el JWT. El error nunca lleva la contraseña. */
async function loginConCredenciales(email: string, password: string): Promise<string> {
  const res = await fetch(`${BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`iComfly login error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const data = (body.data as Record<string, unknown>) ?? {};
  const token =
    (body.token as string) ||
    (body.accessToken as string) ||
    (body.access_token as string) ||
    (body.jwt as string) ||
    (data.token as string) ||
    (data.accessToken as string);
  if (!token) throw new Error("iComfly login: no se encontro token en la respuesta.");
  return token;
}

// Tokens de las asesoras que envían con su propio usuario (lib/icomfly-cuentas.ts).
const tokensDeAsesoras = new Map<string, { token: string; expiresAt: number }>();

async function tokenDeCuenta(cuenta: CuentaIcomfly | null, forceFresh: boolean): Promise<string> {
  if (!cuenta) return getChatToken(forceFresh);
  const guardado = tokensDeAsesoras.get(cuenta.clave);
  if (!forceFresh && guardado && guardado.expiresAt > Date.now()) return guardado.token;
  tokensDeAsesoras.delete(cuenta.clave);
  const token = await loginConCredenciales(cuenta.email, cuenta.password);
  tokensDeAsesoras.set(cuenta.clave, { token, expiresAt: Date.now() + 50 * 60 * 1000 });
  return token;
}

/** Con qué usuario de iComfly salió un envío. */
export type Firma = "asesora" | "general";

/**
 * Un POST de envío con el usuario de la cuenta (null = la general), con un
 * reintento tras un 401. `armar` crea el cuerpo en cada intento (un FormData
 * no se reusa). Si el inicio de sesión falla, no se envió nada: lanza
 * `SinSesion` para que quien llama pueda usar la cuenta general.
 */
class SinSesion extends Error {}

async function postCon(
  path: string,
  externalStoreId: number,
  cuenta: CuentaIcomfly | null,
  armar: () => { body: BodyInit; headers: Record<string, string> },
): Promise<Response> {
  const intento = async (forceFresh: boolean) => {
    let token: string;
    try {
      token = await tokenDeCuenta(cuenta, forceFresh);
    } catch (err) {
      if (cuenta) throw new SinSesion(err instanceof Error ? err.message : "sin sesión");
      throw err;
    }
    const { body, headers } = armar();
    return fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${token}`, "X-Active-Store-Ids": String(externalStoreId) },
      body,
      cache: "no-store",
    });
  };
  let res = await intento(false);
  if (res.status === 401) {
    if (cuenta) tokensDeAsesoras.delete(cuenta.clave);
    else cachedToken = null;
    res = await intento(true);
  }
  return res;
}

/**
 * Envía con el usuario de iComfly de la asesora si lo tiene configurado, así
 * en iComfly aparece su nombre. Si no lo tiene, si su inicio de sesión falla
 * o iComfly rechaza su usuario (401/403: no se envió nada), sale con la
 * cuenta general, como siempre. Cualquier otro rechazo es del mensaje y se
 * devuelve tal cual: reenviarlo con otra cuenta no lo arregla y podría
 * duplicarlo.
 */
async function enviarFirmado(
  path: string,
  externalStoreId: number,
  asesora: number | null | undefined,
  armar: () => { body: BodyInit; headers: Record<string, string> },
): Promise<{ res: Response; firma: Firma }> {
  const cuenta = cuentaDeAsesora(asesora ?? null);
  if (cuenta) {
    try {
      const res = await postCon(path, externalStoreId, cuenta, armar);
      if (res.status !== 401 && res.status !== 403) return { res, firma: "asesora" };
      console.warn(`[icomfly] el usuario de la asesora ${asesora} fue rechazado (${res.status}); se envía con la cuenta general.`);
    } catch (err) {
      if (!(err instanceof SinSesion)) throw err;
      console.warn(`[icomfly] la asesora ${asesora} no pudo iniciar sesión en iComfly; se envía con la cuenta general.`);
    }
  }
  return { res: await postCon(path, externalStoreId, null, armar), firma: "general" };
}

// Preferimos el login por credenciales (se auto-refresca y quedo verificado que
// su JWT funciona en /api/chat/*). ICOMFLY_TOKEN es solo un override explicito
// para cuando no hay credenciales. `forceFresh` ignora el cache y re-loguea:
// se usa ante un 401 para no quedar atrapados con un token vencido.
async function getChatToken(forceFresh = false): Promise<string> {
  const hasCreds = Boolean(process.env.ICOMFLY_EMAIL && process.env.ICOMFLY_PASSWORD);
  if (hasCreds) {
    if (!forceFresh && cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.token;
    return loginForToken();
  }
  if (process.env.ICOMFLY_TOKEN) return process.env.ICOMFLY_TOKEN;
  throw new Error("iComfly no configurado: define ICOMFLY_EMAIL + ICOMFLY_PASSWORD (o ICOMFLY_TOKEN).");
}

// Cabeceras de autenticacion para consumir recursos de Icomfly fuera de
// chatFetch (p.ej. el proxy de media del drawer). No fija Content-Type porque
// se usa para GETs de binarios. `forceFresh` re-loguea (mismo patron 401).
export async function getChatAuthHeaders(
  externalStoreId: number,
  forceFresh = false
): Promise<Record<string, string>> {
  const token = await getChatToken(forceFresh);
  return {
    Authorization: `Bearer ${token}`,
    "X-Active-Store-Ids": String(externalStoreId),
  };
}

// Hosts de Icomfly: a estos (y solo a estos) el proxy de media adjunta el JWT.
// Incluye el host de ICOMFLY_BASE por si difiere de *.icomfly.com.
export function isIcomflyHost(host: string): boolean {
  const h = host.toLowerCase();
  let baseHost = "";
  try {
    baseHost = new URL(BASE).hostname.toLowerCase();
  } catch {
    baseHost = "";
  }
  if (baseHost && h === baseHost) return true;
  return h === "icomfly.com" || h.endsWith(".icomfly.com");
}

async function chatFetch(path: string, externalStoreId: number): Promise<unknown> {
  const token = await getChatToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    "X-Active-Store-Ids": String(externalStoreId),
    "Content-Type": "application/json",
  };
  const res = await fetch(`${BASE}${path}`, { headers, cache: "no-store" });
  if (res.status === 401) {
    // Token vencido/invalido: forzar un login nuevo y reintentar una vez.
    cachedToken = null;
    const retryToken = await getChatToken(true);
    const retry = await fetch(`${BASE}${path}`, {
      headers: { ...headers, Authorization: `Bearer ${retryToken}` },
      cache: "no-store",
    });
    if (!retry.ok) {
      const detail = (await retry.text()).slice(0, 200);
      const hint = process.env.ICOMFLY_EMAIL
        ? ""
        : " (no hay ICOMFLY_EMAIL/ICOMFLY_PASSWORD en este entorno; revisa las env vars de Vercel para Preview y Production).";
      throw new Error(`iComfly chat ${retry.status}: ${detail}${hint}`);
    }
    return retry.json();
  }
  if (!res.ok) throw new Error(`iComfly chat ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// ─── Envio (unica operacion de ESCRITURA del adaptador) ──────────────────────
/**
 * El motivo de un envío rechazado, en palabras de la asesora (07/12/2026).
 * iComfly responde, por ejemplo, 409 con
 * {"success":false,"code":"window_closed","windowState":"expired","message":"Ventana de 24h cerrada…"}
 * y antes se mostraba ese JSON tal cual.
 */
export function motivoDeRechazo(status: number, cuerpo: unknown): string {
  let body: Record<string, unknown> | null = null;
  if (cuerpo && typeof cuerpo === "object") body = cuerpo as Record<string, unknown>;
  else if (typeof cuerpo === "string") {
    try {
      const parsed = JSON.parse(cuerpo);
      if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
    } catch {
      // No era JSON: se usa el texto.
    }
  }
  const code = typeof body?.code === "string" ? body.code : "";
  const state = typeof body?.windowState === "string" ? body.windowState : "";
  const texto = [body?.error, body?.message].find((v): v is string => typeof v === "string" && v.trim() !== "") ?? "";
  if (code === "window_closed" || state === "expired" || /ventana de 24|24\s*h(oras)?\b.*cerrad|window.*(closed|expired)/i.test(texto))
    return VENTANA_CERRADA;
  if (texto) return texto.slice(0, 200);
  if (typeof cuerpo === "string" && cuerpo.trim() && !body) return `iComfly respondió ${status}: ${cuerpo.trim().slice(0, 160)}`;
  return `iComfly respondió ${status}.`;
}

// Contrato verificado en el panel de Icomfly (DevTools, 2026-07):
//   POST /api/chat/conversations/{id}/send   body {"message": "..."}
// Sale por el MISMO numero de WhatsApp que usa el bot, asi que el cliente ve
// una sola conversacion continua.
export async function sendChatMessage(
  conversationId: string,
  externalStoreId: number,
  message: string,
  opciones: { asesora?: number | null } = {}
): Promise<{ firma: Firma }> {
  const text = message.trim();
  if (!text) throw new Error("El mensaje esta vacio.");
  const path = `/chat/conversations/${encodeURIComponent(conversationId)}/send`;

  const { res, firma } = await enviarFirmado(path, externalStoreId, opciones.asesora, () => ({
    body: JSON.stringify({ message: text }),
    headers: { "Content-Type": "application/json" },
  }));
  if (!res.ok) {
    throw new Error(motivoDeRechazo(res.status, await res.text()));
  }
  return { firma };
}

/**
 * Envía un archivo (nota de voz, imagen o video) por la conversación, como el panel de iComfly
 * (04/12/2026, visto en el JavaScript público de su web): el mismo POST …/send
 * pero multipart, con `message` (puede ir vacío), `media` (el archivo) y
 * `mediaType`. Sale por el mismo número de WhatsApp que el texto. iComfly
 * responde 200 con `success: false` y `error` cuando WhatsApp lo rechaza (por
 * ejemplo, fuera de la ventana de 24 horas): eso también es un error aquí.
 */
export async function sendChatMedia(
  conversationId: string,
  externalStoreId: number,
  media: { data: Blob; filename: string; mediaType: "audio" | "image" | "video"; message?: string },
  opciones: { asesora?: number | null } = {}
): Promise<{ firma: Firma }> {
  if (!media.data.size) throw new Error("El archivo esta vacio.");
  const path = `/chat/conversations/${encodeURIComponent(conversationId)}/send`;

  // Un FormData nuevo por intento: el cuerpo no se puede reusar. Sin
  // Content-Type: fetch pone el multipart con su boundary.
  const { res, firma } = await enviarFirmado(path, externalStoreId, opciones.asesora, () => {
    const form = new FormData();
    form.append("message", media.message ?? "");
    form.append("media", media.data, media.filename);
    form.append("mediaType", media.mediaType);
    return { body: form, headers: {} };
  });
  if (!res.ok) {
    throw new Error(motivoDeRechazo(res.status, await res.text()));
  }
  const body = (await res.json().catch(() => null)) as { success?: unknown; error?: unknown; message?: unknown } | null;
  if (body && body.success === false) {
    const motivo = typeof body.error === "string" ? body.error : typeof body.message === "string" ? body.message : "";
    const que = media.mediaType === "image" ? "la imagen" : media.mediaType === "video" ? "el video" : "el audio";
    const claro = motivoDeRechazo(res.status, body);
    if (claro === VENTANA_CERRADA) throw new Error(VENTANA_CERRADA);
    throw new Error(motivo ? `iComfly no envió ${que}: ${motivo.slice(0, 200)}` : `iComfly no envió ${que}.`);
  }  return { firma };
}

// ─── Helpers de normalizacion ────────────────────────────────────────────────
function pickString(o: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = o[k];
    if (v != null && v !== "") return String(v);
  }
  return "";
}
function pickNumber(o: Record<string, unknown>, keys: string[]): number {
  for (const k of keys) {
    const v = o[k];
    if (v != null && v !== "" && !Number.isNaN(Number(v))) return Number(v);
  }
  return 0;
}
function pickBool(o: Record<string, unknown>, keys: string[]): boolean {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "boolean") return v;
    if (v === "true" || v === 1 || v === "1") return true;
    if (v === "false" || v === 0 || v === "0") return false;
  }
  return false;
}
function pickStringOrNull(o: Record<string, unknown>, keys: string[]): string | null {
  const s = pickString(o, keys);
  return s === "" ? null : s;
}

function extractArray(body: unknown, keys: string[]): Array<Record<string, unknown>> {
  if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of keys) {
    if (Array.isArray(b[k])) return b[k] as Array<Record<string, unknown>>;
  }
  const nested = (b.data ?? {}) as Record<string, unknown>;
  for (const k of keys) {
    if (Array.isArray(nested[k])) return nested[k] as Array<Record<string, unknown>>;
  }
  return [];
}

function normalizeLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((l) => {
      if (typeof l === "string") return l;
      if (l && typeof l === "object") {
        const o = l as Record<string, unknown>;
        return pickString(o, ["name", "nombre", "label", "title", "text"]);
      }
      return "";
    })
    .filter(Boolean);
}

export function normalizeConversation(raw: Record<string, unknown>): IcomflyConversation {
  const metadata = (raw.metadata ?? {}) as Record<string, unknown>;
  const saleState = (metadata.sale_state ?? {}) as Record<string, unknown>;
  return {
    id: pickString(raw, ["id", "_id", "conversation_id", "uuid"]),
    contactId: pickStringOrNull(raw, ["contact_id", "contactId", "customer_id"]),
    phone: pickStringOrNull(raw, ["phone_number", "phone", "telefono", "wa_id", "platform_user_id"]),
    displayName: pickString(raw, ["display_name", "whatsapp_display_name", "name", "contact_name", "username"]),
    platform: pickString(raw, ["platform", "channel"]) || "whatsapp",
    status: pickString(raw, ["status", "state", "estado"]),
    assignedTo: pickStringOrNull(raw, ["assigned_to", "assignedTo", "agent_id"]),
    lastMessageText: pickString(raw, ["last_message_text", "last_message", "lastMessage"]),
    lastMessageAt: pickStringOrNull(raw, ["last_message_at", "lastMessageAt", "updated_at"]),
    lastMessageSender: pickString(raw, ["last_message_sender", "lastMessageSender", "last_sender"]),
    unreadCount: pickNumber(raw, ["unread_count", "unreadCount", "unread"]),
    priority: pickString(raw, ["priority", "prioridad"]),
    chatbotDisabled: pickBool(raw, ["chatbot_disabled", "chatbotDisabled", "bot_disabled"]),
    abandonedCartId: pickStringOrNull(metadata, ["abandoned_cart_id"]) ?? pickStringOrNull(raw, ["abandoned_cart_id"]),
    abandonedCartCount: pickNumber(raw, ["abandoned_cart_count", "abandonedCartCount"]),
    recoveredCartCount: pickNumber(raw, ["recovered_cart_count", "recoveredCartCount"]),
    saleStage: pickStringOrNull(saleState, ["stage"]),
    saleOrderId: pickStringOrNull(saleState, ["order_id", "orderId"]),
    paymentMethod: pickStringOrNull(saleState, ["payment_method", "paymentMethod"]),
    warrantyClaimId: pickStringOrNull(metadata, ["warranty_claim_id"]),
    labels: normalizeLabels(raw.labels ?? raw.tags),
    closedAt: pickStringOrNull(raw, ["closed_at", "closedAt"]),
    closedReason: pickStringOrNull(raw, ["closed_reason", "closedReason"]),
    lastReopenAt: pickStringOrNull(raw, ["last_reopen_at", "lastReopenAt"]),
    createdAt: pickStringOrNull(raw, ["created_at", "createdAt"]),
    updatedAt: pickStringOrNull(raw, ["updated_at", "updatedAt"]),
    waPhoneNumberId: pickStringOrNull(raw, ["whatsapp_account_id", "wa_phone_number_id", "phone_number_id"]),
    storeCountry: pickString(raw, ["store_country", "country"]),
    raw,
  };
}

export interface ConversationsPage {
  conversations: IcomflyConversation[];
  page: number;
  hasMore: boolean;
  total: number | null;
}

/** Lista una pagina de conversaciones. */
export async function listConversations(opts: {
  externalStoreId: number;
  page?: number;
  limit?: number;
}): Promise<ConversationsPage> {
  const page = Math.max(opts.page ?? 1, 1);
  const limit = opts.limit ?? 50;
  const body = (await chatFetch(
    `/chat/conversations?limit=${limit}&page=${page}`,
    opts.externalStoreId
  )) as Record<string, unknown>;
  const raw = extractArray(body, ["conversations", "data", "items", "results"]);
  const conversations = raw.map(normalizeConversation).filter((c) => c.id);
  const pagination = (body?.pagination ?? {}) as Record<string, unknown>;
  const total =
    pickNumber(pagination, ["total", "count"]) ||
    pickNumber(body ?? {}, ["total", "count"]) ||
    null;
  const totalPages = pickNumber(pagination, ["total_pages", "totalPages", "pages"]);
  const hasMore = totalPages ? page < totalPages : raw.length >= limit;
  return { conversations, page, hasMore, total: total || null };
}

// ─── Transcript (drawer / enriquecimiento) ───────────────────────────────────
function msgDirection(raw: Record<string, unknown>): "inbound" | "outbound" {
  const sender = pickString(raw, ["sender_type", "direction", "from"]).toLowerCase();
  if (["contact", "customer", "client", "cliente", "inbound", "in"].includes(sender)) return "inbound";
  return "outbound";
}
function msgTimeMs(raw: Record<string, unknown>): number {
  const v = pickString(raw, ["created_at", "timestamp", "sent_at", "date"]);
  const t = Date.parse(v);
  if (!Number.isNaN(t)) return t;
  const n = Number(v);
  if (!Number.isNaN(n)) return n < 1e12 ? n * 1000 : n;
  return 0;
}
function msgMediaKind(raw: Record<string, unknown>): ConversationMessage["mediaKind"] {
  const t = pickString(raw, ["media_type", "message_type", "type"]).toLowerCase();
  if (t.includes("image") || t.includes("imagen")) return "image";
  if (t.includes("audio") || t.includes("voice")) return "audio";
  if (t.includes("video")) return "video";
  if (t.includes("document") || t.includes("doc") || t.includes("file")) return "document";
  if (t.includes("sticker")) return "sticker";
  return undefined;
}

export function normalizeMessage(raw: Record<string, unknown>): ConversationMessage {
  const mediaUrl = pickStringOrNull(raw, ["media_url", "mediaUrl", "attachment_url"]);
  return {
    id: pickString(raw, ["id", "_id", "external_message_id", "message_id"]),
    direction: msgDirection(raw),
    timestamp: msgTimeMs(raw),
    text: pickString(raw, ["content", "text", "body", "message"]) || undefined,
    mediaKind: mediaUrl ? msgMediaKind(raw) : undefined,
    mediaUrl: mediaUrl ?? undefined,
    caption: pickString(raw, ["caption"]) || undefined,
    sender: pickString(raw, ["sender_type", "from"]).toLowerCase() || undefined,
    template: pickStringOrNull(
      (raw.metadata ?? {}) as Record<string, unknown>,
      ["templateName", "template_name"]
    ) ?? undefined,
  };
}

export async function fetchConversationTranscript(
  conversationId: string,
  externalStoreId: number
): Promise<ConversationMessage[]> {
  const body = await chatFetch(
    `/chat/conversations/${encodeURIComponent(conversationId)}/messages`,
    externalStoreId
  );
  const raw = extractArray(body, ["messages", "data", "items", "posts"]);
  return raw.map(normalizeMessage).filter((m) => m.id).sort((a, b) => a.timestamp - b.timestamp);
}

export interface IcomflyLabel {
  id: string;
  name: string;
  color: string;
  usageCount: number;
}

export async function listChatLabels(externalStoreId: number): Promise<IcomflyLabel[]> {
  const body = await chatFetch(`/chat/labels`, externalStoreId);
  const raw = extractArray(body, ["labels", "data", "items"]);
  return raw.map((l) => ({
    id: pickString(l, ["id", "_id"]),
    name: pickString(l, ["name", "nombre", "label"]),
    color: pickString(l, ["color"]),
    usageCount: pickNumber(l, ["usage_count", "usageCount"]),
  }));
}
