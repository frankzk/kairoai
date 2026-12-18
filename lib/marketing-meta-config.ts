// Configuración de Meta Ads de cada tienda de Marketing (26/11/2026).
// Solo servidor: el token se lee aquí y nunca sale (ni al navegador, ni a un
// log, ni a una URL: Kairo lo manda en `Authorization: Bearer`).
//
// Cada tienda tiene sus variables con el código del país:
//   META_CR_ACCESS_TOKEN, META_CR_AD_ACCOUNT_IDS (o META_CR_AD_ACCOUNT_ID),
//   META_CR_GRAPH_VERSION, META_CR_APP_ID          → Mireva Costa Rica
//   META_HN_ACCESS_TOKEN, META_HN_AD_ACCOUNT_IDS (o META_HN_AD_ACCOUNT_ID),
//   META_HN_GRAPH_VERSION, META_HN_APP_ID          → Mireva Honduras
//   META_SV_ACCESS_TOKEN, META_SV_AD_ACCOUNT_IDS (o META_SV_AD_ACCOUNT_ID),
//   META_SV_GRAPH_VERSION, META_SV_APP_ID          → Mireva El Salvador
// Una tienda nunca lee las variables de otra: sin las suyas queda "pendiente
// de configurar".
//
// Segundo portafolio (18/12/2026): un token de un usuario del sistema solo ve
// las cuentas de su portafolio comercial. Una tienda con cuentas en dos
// portafolios (Mireva Costa Rica) agrega un segundo juego:
//   META_CR_2_ACCESS_TOKEN, META_CR_2_AD_ACCOUNT_IDS
// Cada cuenta usa el token de su juego (`grupos`). El juego 2 solo cuenta con
// las dos variables; con una sola queda en `gruposIncompletos` y no se usa.
// Por ahora solo el Publicador lo usa: los reportes siguen con el juego 1.
//
// Pruebas: tests/marketing-publicador-server.test.ts («dos portafolios»).
import { getFinanceStore, type FinanceStoreCode } from "./store-config";
import { isMarketingStore } from "./marketing-stores";

type Env = Record<string, string | undefined>;

export interface MetaStoreConfig {
  store: FinanceStoreCode;
  /** Prefijo de sus variables: "META_CR", "META_HN", "META_SV". */
  prefix: string;
  /** Versión, token y lista de cuentas presentes (no dice si son válidos). */
  configured: boolean;
  /** Nombres (nunca valores) de las variables que faltan. */
  missing: string[];
  version: string;
  /** Solo servidor. Nunca se devuelve ni se registra. */
  token: string;
  /** Lista tal como viene de la variable; se valida con metaConfigAccountIds. */
  accountList: string;
  appId: string;
  /**
   * Los juegos de token y cuentas: el 1.º es el de siempre (token y lista de
   * arriba); el 2.º, si está completo, el del segundo portafolio. Solo servidor.
   */
  grupos: MetaTokenGroup[];
  /** Nombres (nunca valores) de las variables que le faltan a un juego a medias. */
  gruposIncompletos: string[];
}

export interface MetaTokenGroup {
  /** Solo servidor. Nunca se devuelve ni se registra. */
  token: string;
  accountList: string;
  /** Nombre (nunca valor) de la variable con el token: META_CR_ACCESS_TOKEN. */
  variable: string;
}

const read = (env: Env, key: string) => env[key]?.trim() ?? "";

/** La configuración de Meta de la tienda (por defecto Costa Rica, como antes). */
export function metaConfigFor(
  store: string | null | undefined = "mireva-cr",
  env: Env = process.env,
): MetaStoreConfig {
  const code: FinanceStoreCode = isMarketingStore(store) ? store : "mireva-cr";
  const prefix = `META_${getFinanceStore(code).countryCode}`;
  const version = read(env, `${prefix}_GRAPH_VERSION`);
  const token = read(env, `${prefix}_ACCESS_TOKEN`);
  // Igual que siempre: la lista (IDS) gana sobre la cuenta suelta (ID).
  const accountList = env[`${prefix}_AD_ACCOUNT_IDS`] || env[`${prefix}_AD_ACCOUNT_ID`] || "";
  const missing = [
    !version && `${prefix}_GRAPH_VERSION`,
    !token && `${prefix}_ACCESS_TOKEN`,
    !accountList.trim() && `${prefix}_AD_ACCOUNT_IDS`,
  ].filter((key): key is string => Boolean(key));
  const token2 = read(env, `${prefix}_2_ACCESS_TOKEN`);
  const accountList2 = read(env, `${prefix}_2_AD_ACCOUNT_IDS`);
  const grupos: MetaTokenGroup[] = [{ token, accountList, variable: `${prefix}_ACCESS_TOKEN` }];
  if (token2 && accountList2) grupos.push({ token: token2, accountList: accountList2, variable: `${prefix}_2_ACCESS_TOKEN` });
  const gruposIncompletos =
    token2 && !accountList2 ? [`${prefix}_2_AD_ACCOUNT_IDS`] : !token2 && accountList2 ? [`${prefix}_2_ACCESS_TOKEN`] : [];
  return {
    store: code,
    prefix,
    configured: missing.length === 0,
    missing,
    version,
    token,
    accountList,
    appId: read(env, `${prefix}_APP_ID`),
    grupos,
    gruposIncompletos,
  };
}

/** Versión del Graph con formato válido ("v21.0"). */
export const metaVersionValid = (config: Pick<MetaStoreConfig, "version">) =>
  /^v\d+\.\d+$/.test(config.version);

/**
 * Cuentas configuradas, sin `act_` y sin repetir. Lanza si la lista no es
 * válida (vacía, más de 10, o un id que no es numérico).
 */
export function metaConfigAccountIds(config: Pick<MetaStoreConfig, "accountList">): string[] {
  const ids = Array.from(
    new Set(config.accountList.split(",").map((id) => id.trim().replace(/^act_/, ""))),
  );
  if (!ids.length || ids.length > 10 || ids.some((id) => !/^\d+$/.test(id)))
    throw new Error("Invalid Meta account list");
  return ids;
}

/**
 * Cada juego con sus cuentas ya validadas. Una cuenta que está en los dos
 * juegos se queda en el primero. Lanza si la lista de algún juego no es válida.
 */
export function metaTokenGroups(config: Pick<MetaStoreConfig, "grupos">): { token: string; variable: string; ids: string[] }[] {
  const vistas = new Set<string>();
  return config.grupos.map((grupo) => {
    const ids = metaConfigAccountIds(grupo).filter((id) => !vistas.has(id));
    ids.forEach((id) => vistas.add(id));
    return { token: grupo.token, variable: grupo.variable, ids };
  });
}

/** Cabecera de Meta de la tienda. El token va aquí, nunca en la URL. */
export const metaAuthHeaders = (config: Pick<MetaStoreConfig, "token">) => ({
  Authorization: `Bearer ${config.token}`,
});

/** Texto para el usuario cuando falta la configuración (solo nombres de variables). */
export function metaPendingMessage(config: MetaStoreConfig): string {
  const country = getFinanceStore(config.store).shortLabel;
  return config.missing.length
    ? `Meta Ads de ${country}: pendiente de configurar (faltan ${config.missing.join(", ")}).`
    : `Meta Ads de ${country}: pendiente de configurar acceso de lectura.`;
}
