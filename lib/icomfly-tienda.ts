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
// Tienda con id público DESCONOCIDO (01/12/2026, al sumar Mireva El Salvador):
// se acepta un id público que no sea de otra tienda conocida, y se avisa una
// vez en el log para fijarlo (ICOMFLY_<PAÍS>_PUBLIC_STORE_ID o la constante).
// Es seguro porque cada pedido se lee con la clave PROPIA de esa tienda (en
// El Salvador no hay clave compartida: lib/icomfly.ts) y con su número en
// X-Active-Store-Ids / store_id; lo que se quiere atajar es la clave que "ve"
// otra tienda, y esas (Costa Rica, Honduras) tienen id público conocido. Sin
// esto, cada pedido creado desde Leads en una tienda nueva fallaba la
// verificación ("no pertenece a esta tienda") hasta que alguien cargara el id.
//
// Puro: se prueba en tests/icomfly-tienda.test.ts.

/** Id público ("st_…") de cada tienda; se puede cambiar por variable de entorno. */
export const ICOMFLY_ID_PUBLICO_POR_NUMERO: Record<number, string> = {
  71: "st_f5e6a98ce3df0f3852a1dbb2",
  90: "st_5f2e6a38d9ecfb5b6e140c5b",
  // Mireva El Salvador: lo devuelve info_tienda en su conector de iComfly
  // (01/12/2026); los de CR y HN coinciden con sus conectores.
  3988: "st_1fa915ec8c4db402f6d983d7",
};

const ENV_POR_NUMERO: Record<number, string> = {
  71: "ICOMFLY_CR_PUBLIC_STORE_ID",
  90: "ICOMFLY_HN_PUBLIC_STORE_ID",
  3988: "ICOMFLY_SV_PUBLIC_STORE_ID",
};

type Env = Record<string, string | undefined>;

export function esIdPublicoTienda(value: unknown): value is string {
  return typeof value === "string" && /^st_[a-z0-9]{8,64}$/i.test(value.trim());
}

/** Id público de la tienda con ese número (env > conocido); null si no se sabe. */
export function idPublicoDeTienda(numero: number | null | undefined, env: Env = process.env): string | null {
  if (numero == null) return null;
  const desdeEnv = ENV_POR_NUMERO[numero] ? env[ENV_POR_NUMERO[numero]]?.trim() : "";
  if (desdeEnv && esIdPublicoTienda(desdeEnv)) return desdeEnv;
  return ICOMFLY_ID_PUBLICO_POR_NUMERO[numero] ?? null;
}

/**
 * Número de la tienda dueña de ese id público, si es uno conocido (constante o
 * variable de entorno); null si no se sabe de quién es.
 */
export function tiendaDelIdPublico(idPublico: string, env: Env = process.env): number | null {
  const texto = idPublico.trim();
  const numeros = new Set([...Object.keys(ICOMFLY_ID_PUBLICO_POR_NUMERO), ...Object.keys(ENV_POR_NUMERO)].map(Number));
  for (const numero of Array.from(numeros)) {
    if (idPublicoDeTienda(numero, env) === texto) return numero;
  }
  return null;
}

// Un aviso por tienda y proceso, no uno por pedido.
const avisados = new Set<number>();

function avisarIdPublicoDesconocido(numero: number, recibido: string): void {
  if (avisados.has(numero)) return;
  avisados.add(numero);
  const variable = ENV_POR_NUMERO[numero] ?? "ICOMFLY_<PAIS>_PUBLIC_STORE_ID";
  console.warn(
    `[icomfly-tienda] La tienda ${numero} de iComfly devolvió el id público ${recibido} y Kairo no lo conoce: ` +
      `se acepta (no es de otra tienda conocida). Fíjalo en ${variable} o en ICOMFLY_ID_PUBLICO_POR_NUMERO.`,
  );
}

/** Solo para pruebas: vuelve a avisar. */
export function reiniciarAvisosIdPublico(): void {
  avisados.clear();
}

/**
 * ¿El `store_id` que devolvió iComfly es el de esta tienda (número `esperado`)?
 * Número: igual al esperado. Id público: igual al conocido de esa tienda; si el
 * de esa tienda no se conoce, cualquiera que no sea de OTRA tienda conocida
 * (con un aviso en el log, ver arriba).
 * Cualquier otra cosa (vacío, otro número, otro id público): no.
 */
export function esDeLaTiendaIcomfly(
  storeId: unknown,
  esperado: number | null | undefined,
  env: Env = process.env,
): boolean {
  if (esperado == null) return false;
  if (typeof storeId === "number") return storeId === esperado;
  const texto = typeof storeId === "string" ? storeId.trim() : "";
  if (/^\d+$/.test(texto)) return Number(texto) === esperado;
  if (esIdPublicoTienda(texto)) {
    const propio = idPublicoDeTienda(esperado, env);
    if (propio) return texto === propio;
    const duena = tiendaDelIdPublico(texto, env);
    if (duena != null && duena !== esperado) return false;
    avisarIdPublicoDesconocido(esperado, texto);
    return true;
  }
  return false;
}

/**
 * ¿El `store_id` es, con seguridad, de OTRA tienda? Solo cuando es el número de
 * otra tienda o un id público conocido de otra. Lo que no se reconoce (vacío,
 * otro formato, un id público sin dueño conocido) no se da por ajeno: para
 * descartar datos (pedidos, chats) sin tirar los propios por un formato nuevo.
 */
export function esDeOtraTiendaIcomfly(storeId: unknown, esperado: number, env: Env = process.env): boolean {
  if (typeof storeId === "number") return Number.isFinite(storeId) && storeId !== esperado;
  const texto = typeof storeId === "string" ? storeId.trim() : "";
  if (/^\d+$/.test(texto)) return Number(texto) !== esperado;
  if (!esIdPublicoTienda(texto)) return false;
  const propio = idPublicoDeTienda(esperado, env);
  if (propio) return texto !== propio;
  const duena = tiendaDelIdPublico(texto, env);
  return duena != null && duena !== esperado;
}

/**
 * Más estricto que esDeOtraTiendaIcomfly: solo cuando el `store_id` es, con
 * nombre y apellido, otra tienda de Kairo (su número o su id público conocido).
 * Para datos cuyo `store_id` no está verificado (las conversaciones de los
 * chats): un número cualquiera no basta para tirar una conversación propia.
 */
export function esDeOtraTiendaConocidaIcomfly(storeId: unknown, esperado: number, env: Env = process.env): boolean {
  const conocidas = new Set([...Object.keys(ICOMFLY_ID_PUBLICO_POR_NUMERO), ...Object.keys(ENV_POR_NUMERO)].map(Number));
  const texto = typeof storeId === "number" ? String(storeId) : typeof storeId === "string" ? storeId.trim() : "";
  if (/^\d+$/.test(texto)) {
    const numero = Number(texto);
    return numero !== esperado && conocidas.has(numero);
  }
  if (!esIdPublicoTienda(texto)) return false;
  const duena = tiendaDelIdPublico(texto, env);
  return duena != null && duena !== esperado;
}
