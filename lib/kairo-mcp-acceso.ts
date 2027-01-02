// Acceso del conector MCP a los datos de Kairo (04/12/2026).
//
// El conector no tiene persona detrás: para leer las mismas rutas que la
// pantalla de Marketing usa una SESIÓN DE SERVICIO, firmada con el secreto de
// sesiones, que dura 5 minutos y nunca sale del servidor. El middleware
// (LA PUERTA) la reconoce por su id y le deja pasar SOLO un GET a las rutas de
// `MCP_READ_ROUTES`: cualquier otra ruta o método responde 403. Así, aunque esa
// sesión se filtrara, sirve para lo mismo que ya permite la clave del conector:
// leer agregados de Marketing.
//
// Sin dependencias de Node: lo importa el middleware (edge).
import type { SesionClaims } from "./auth";
import { MARKETING_STORE_CODES, isMarketingStore, marketingStoreInfo } from "./marketing-stores";

/** Id de la sesión de servicio. Las personas tienen id > 0; el admin legado, 0. */
export const MCP_USER_ID = -1;
export const MCP_SESSION_S = 300;

/** Lo único que la sesión de servicio puede pedir, y solo con GET. */
export const MCP_READ_ROUTES: readonly string[] = [
  "/api/marketing/summary",
  "/api/marketing/sources",
  "/api/marketing/control",
  "/api/marketing/settings",
  "/api/marketing/changes",
  "/api/marketing/charlie-settings",
  "/api/marketing/target",
  "/api/marketing/charlie",
  // Surf scaling (02/01/2027): ventas, métricas guardadas e historial. Solo agregados.
  "/api/marketing/ventas",
  "/api/marketing/metricas",
  "/api/marketing/historial",
];

export function mcpPuedeLeer(pathname: string, method: string): boolean {
  return method.toUpperCase() === "GET" && MCP_READ_ROUTES.includes(pathname);
}

/** Las tiendas con Marketing entre esos códigos, en el orden del selector. Una lista vacía no da ninguna. */
export function mcpStoresDe(codes: readonly string[]) {
  const pedidas = codes.map((c) => c.trim().toLowerCase());
  return MARKETING_STORE_CODES.filter((c) => pedidas.includes(c))
    .filter(isMarketingStore)
    .map((code) => {
      const info = marketingStoreInfo(code);
      return { code: info.code, label: info.label, country: info.country, currency: info.currency, timezone: info.timezone };
    });
}

/**
 * Tiendas de la clave de la variable KAIRO_MCP_TOKEN: las de `KAIRO_MCP_STORES`
 * (códigos separados por coma) que tengan Marketing; sin la variable, todas las
 * de Marketing. Las claves creadas en Kairo traen sus tiendas (mcpStoresDe).
 */
export function mcpStores(raw: string | null | undefined) {
  const pedidas = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return mcpStoresDe(pedidas.length ? pedidas : MARKETING_STORE_CODES);
}

/** La sesión de servicio: solo Marketing, solo las tiendas del conector, 5 minutos. */
export function mcpClaims(stores: readonly string[], nowS = Math.floor(Date.now() / 1000)): SesionClaims {
  return {
    u: MCP_USER_ID,
    n: "Conector MCP",
    p: ["marketing"],
    s: [...stores],
    st: null,
    sv: 0,
    mc: false,
    exp: nowS + MCP_SESSION_S,
  };
}

const origenDe = (value: string | undefined): string | null => {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
};

/**
 * Dónde está Kairo para leerse a sí mismo. Sale SOLO de la configuración del
 * despliegue, nunca de la petición: la sesión de servicio no puede acabar en
 * otro servidor por un encabezado Host manipulado.
 *
 * En producción, la dirección pública configurada (NEXT_PUBLIC_APP_URL, la
 * misma a la que llegan los webhooks) o el dominio de producción de Vercel. En
 * una vista previa, la del propio despliegue. En local, este mismo proceso.
 */
export function mcpBaseUrl(env: Record<string, string | undefined>): string {
  if (env.VERCEL_ENV === "production") {
    const publica = origenDe(env.NEXT_PUBLIC_APP_URL) ?? origenDe(env.VERCEL_PROJECT_PRODUCTION_URL);
    if (publica) return publica;
  }
  return origenDe(env.VERCEL_URL) ?? `http://127.0.0.1:${env.PORT || "3000"}`;
}
