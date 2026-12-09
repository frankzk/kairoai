// Boxful (Honduras y Costa Rica): lectura de liquidaciones con la cuenta de
// cada tienda (06/12/2026; Costa Rica desde el 09/12/2026). Boxful no publica una API para esto: se usa la misma que su
// página (app.goboxful.com), visto en sus scripts públicos:
//
//   POST https://api-web.goboxful.com/auth/client  { email, password }
//   GET  https://api-web.goboxful.com/settlement/client?begin=…&end=…&search=
//        Authorization: Bearer <accessToken>
//
// Solo lectura. Correo y contraseña salen de BOXFUL_<PAÍS>_EMAIL y
// BOXFUL_<PAÍS>_PASSWORD (Vercel, Sensitive) y nunca se escriben en logs ni
// respuestas; tampoco el token. Si Boxful cambia su página, esto puede dejar
// de funcionar: la subida manual del Excel sigue igual.
import type { FinanceStoreCode } from "./store-config";

export const BOXFUL_API_URL = "https://api-web.goboxful.com";
/** Lo manda la página de Boxful en cada llamada. */
const FRONTEND_SOURCE = "Boxful-FE-Platform-2024";
const TIMEOUT_MS = 25_000;

/** Tiendas con cuenta de Boxful y el prefijo de sus variables. */
export const BOXFUL_ENV_PREFIX: Partial<Record<FinanceStoreCode, string>> = {
  "mireva-cr": "BOXFUL_CR",
  "mireva-hn": "BOXFUL_HN",
};

type Env = Record<string, string | undefined>;

export interface BoxfulConfig {
  email: string;
  password: string;
}

export function boxfulConfig(code: string | null | undefined, env: Env = process.env): BoxfulConfig | null {
  const prefix = code ? BOXFUL_ENV_PREFIX[code as FinanceStoreCode] : undefined;
  if (!prefix) return null;
  const email = env[`${prefix}_EMAIL`]?.trim();
  const password = env[`${prefix}_PASSWORD`];
  return email && password ? { email, password } : null;
}

/** Nombres de las variables que faltan (nunca valores). */
export function faltanEnvBoxful(code: string | null | undefined, env: Env = process.env): string[] {
  const prefix = code ? BOXFUL_ENV_PREFIX[code as FinanceStoreCode] : undefined;
  if (!prefix) return [];
  return [`${prefix}_EMAIL`, `${prefix}_PASSWORD`].filter((k) => !env[k]?.trim());
}

export class BoxfulApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "BoxfulApiError";
  }
}

type Fetcher = typeof fetch;

async function call(
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; token?: string },
  fetcher: Fetcher,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetcher(`${BOXFUL_API_URL}${path}`, {
      method: init.method,
      headers: {
        "x-frontend-source": FRONTEND_SOURCE,
        "Content-Type": "application/json",
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller.signal,
      cache: "no-store",
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      // El mensaje de Boxful sin el cuerpo completo (podría traer datos de la cuenta).
      const msg = (body as { message?: unknown } | null)?.message;
      const texto = Array.isArray(msg) ? msg.join("; ") : typeof msg === "string" ? msg : "";
      throw new BoxfulApiError(`Boxful respondió ${res.status}${texto ? `: ${texto.slice(0, 160)}` : ""}`, res.status);
    }
    return body;
  } catch (e) {
    if (e instanceof BoxfulApiError) throw e;
    throw new BoxfulApiError(
      controller.signal.aborted ? `Boxful no respondió en ${TIMEOUT_MS / 1000} s` : "No se pudo conectar con Boxful",
      null,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** El token de la respuesta del login, venga suelto o dentro de `data`. */
export function tokenDeLogin(body: unknown): string | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const data = (b.data ?? {}) as Record<string, unknown>;
  for (const v of [b.accessToken, data.accessToken, b.token, data.token, b.access_token]) {
    if (typeof v === "string" && v.length > 10) return v;
  }
  return null;
}

export async function boxfulLogin(
  cfg: BoxfulConfig,
  fetcher: Fetcher = fetch,
): Promise<{ token: string; body: unknown }> {
  const body = await call("/auth/client", { method: "POST", body: { email: cfg.email, password: cfg.password } }, fetcher);
  const token = tokenDeLogin(body);
  if (!token)
    throw new BoxfulApiError(
      "Boxful aceptó el inicio de sesión pero no devolvió un token (¿pide un código de verificación?)",
      null,
    );
  return { token, body };
}

/** Liquidaciones de la cuenta creadas entre `begin` y `end`. */
export async function boxfulSettlements(
  token: string,
  begin: Date,
  end: Date,
  fetcher: Fetcher = fetch,
): Promise<unknown[]> {
  const q = new URLSearchParams({ begin: begin.toISOString(), end: end.toISOString(), search: "" });
  const body = (await call(`/settlement/client?${q}`, { method: "GET", token }, fetcher)) as {
    settlements?: unknown;
    data?: { settlements?: unknown };
  } | null;
  const list = body?.settlements ?? body?.data?.settlements;
  if (!Array.isArray(list)) throw new BoxfulApiError("Boxful no devolvió la lista de liquidaciones", null);
  return list;
}

const SECRETO = /token|password|secret|contrase/i;
const SEGURO = /status|estado|type|tipo|courier|currency|moneda|bank|banco|pago|payment|date|fecha|At$|_at$|created|updated|confirm/i;
const FECHA = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;

/**
 * La forma de una respuesta para descubrir sus campos sin exponer datos:
 * claves y tipos; de las listas, cuántos y la forma del primero. Muestra el
 * valor solo de fechas, montos del nivel de la liquidación y campos de estado
 * o tipo; nunca nombres, teléfonos, direcciones ni tokens.
 */
export function formaDe(value: unknown, depth = 0, key = "", maxDepth = 4): unknown {
  if (value === null || value === undefined) return null;
  if (SECRETO.test(key)) return "(oculto)";
  if (Array.isArray(value))
    return depth >= maxDepth
      ? `lista(${value.length})`
      : { lista: value.length, primero: value.length ? formaDe(value[0], depth + 1, key, maxDepth) : null };
  if (typeof value === "object") {
    if (depth >= maxDepth) return "objeto";
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = formaDe(v, depth + 1, k, maxDepth);
    return out;
  }
  if (typeof value === "number") return depth <= 2 ? value : "número";
  if (typeof value === "boolean") return value;
  const s = String(value);
  if (FECHA.test(s)) return s;
  if (SEGURO.test(key) && s.length <= 40) return s;
  return `texto(${s.length})`;
}
