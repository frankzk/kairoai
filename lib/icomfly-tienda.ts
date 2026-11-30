// La tienda de un pedido o producto de iComfly (30/11/2026).
//
// Hasta el 30/11 iComfly devolvía `store_id` numérico (71 = Mireva Costa Rica,
// 90 = Mireva Honduras). Ese día empezó a devolver un id público opaco
// ("st_f5e6a98ce3df0f3852a1dbb2") en los pedidos. Kairo comparaba
// Number(store_id) con 71/90 para no aceptar pedidos de otra tienda; con el id
// nuevo la comparación daba NaN y fallaban la verificación de los pedidos
// creados desde Leads, las notas del pedido en Gestión y el upsell.
//
// Aquí se aceptan las dos formas: el número de la tienda o su id público
// conocido. Un id público de OTRA tienda sigue rechazándose.
//
// Puro: se prueba en tests/icomfly-tienda.test.ts.

/** Id público ("st_…") de cada tienda; se puede cambiar por variable de entorno. */
export const ICOMFLY_ID_PUBLICO_POR_NUMERO: Record<number, string> = {
  71: "st_f5e6a98ce3df0f3852a1dbb2",
  90: "st_5f2e6a38d9ecfb5b6e140c5b",
};

const ENV_POR_NUMERO: Record<number, string> = {
  71: "ICOMFLY_CR_PUBLIC_STORE_ID",
  90: "ICOMFLY_HN_PUBLIC_STORE_ID",
};

export function esIdPublicoTienda(value: unknown): value is string {
  return typeof value === "string" && /^st_[a-z0-9]{8,64}$/i.test(value.trim());
}

/** Id público de la tienda con ese número (env > conocido); null si no se sabe. */
export function idPublicoDeTienda(numero: number | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (numero == null) return null;
  const desdeEnv = ENV_POR_NUMERO[numero] ? env[ENV_POR_NUMERO[numero]]?.trim() : "";
  if (desdeEnv && esIdPublicoTienda(desdeEnv)) return desdeEnv;
  return ICOMFLY_ID_PUBLICO_POR_NUMERO[numero] ?? null;
}

/**
 * ¿El `store_id` que devolvió iComfly es el de esta tienda (número `esperado`)?
 * Número: igual al esperado. Id público: igual al conocido de esa tienda.
 * Cualquier otra cosa (vacío, otro número, otro id público): no.
 */
export function esDeLaTiendaIcomfly(
  storeId: unknown,
  esperado: number | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (esperado == null) return false;
  if (typeof storeId === "number") return storeId === esperado;
  const texto = typeof storeId === "string" ? storeId.trim() : "";
  if (/^\d+$/.test(texto)) return Number(texto) === esperado;
  if (esIdPublicoTienda(texto)) return texto === idPublicoDeTienda(esperado, env);
  return false;
}
