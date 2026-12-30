// El tope de presupuesto diario de una clave del conector MCP (30/12/2026).
// Está en dólares y vale por campaña o por conjunto: es lo más que la clave
// puede poner en un presupuesto y lo más que puede tener algo que ella encienda.
//
// Una cuenta en otra moneda se convierte con la misma tasa que usa Marketing:
// Hacienda para colones y la que fijó el equipo para la moneda de la tienda. Sin
// una tasa vigente no se adivina: el cambio se rechaza.
import { factorDeMoneda, presupuestoEnTexto } from "./marketing-publicador";
import { readCharlieConfig, storeUsdRate } from "./marketing-charlie-settings";
import type { UsdRate } from "./marketing-charlie-types";
import { marketingStoreInfo } from "./marketing-stores";
import { asUsd, getMarketingUsdRate } from "./marketing-usd-rate";

async function tasaDe(tienda: string, moneda: string): Promise<UsdRate | null> {
  if (moneda === "USD") return null;
  if (moneda === "CRC") return getMarketingUsdRate();
  const info = marketingStoreInfo(tienda);
  return moneda === info.currency ? storeUsdRate(await readCharlieConfig(info.id), moneda) : null;
}

/** El presupuesto (unidad mínima de la moneda) en dólares, o null si no hay una tasa vigente. */
export async function presupuestoEnUsd(tienda: string, minimo: number, moneda: string | null): Promise<number | null> {
  if (!moneda) return null;
  return asUsd(minimo / factorDeMoneda(moneda), moneda, await tasaDe(tienda, moneda));
}

/** ¿El presupuesto diario pasa del tope? El motivo, o null si va. */
export async function excedeElTope(tienda: string, minimo: number, moneda: string | null, topeUsd: number): Promise<string | null> {
  const tope = presupuestoEnTexto(Math.round(topeUsd * 100), "USD");
  const usd = await presupuestoEnUsd(tienda, minimo, moneda).catch(() => null);
  if (usd == null)
    return `Esta clave tiene un tope de ${tope} al día y Kairo no tiene ahora una tasa de cambio vigente para ${moneda ?? "la moneda de esa cuenta"}: no se puede comprobar. Lo tiene que hacer una persona.`;
  if (usd <= topeUsd + 1e-9) return null;
  const pedido = presupuestoEnTexto(minimo, moneda);
  return `${pedido} al día${moneda === "USD" ? "" : ` (cerca de ${presupuestoEnTexto(Math.round(usd * 100), "USD")})`} pasa del tope de esta clave: ${tope} al día por campaña o conjunto. Más que eso lo cambia una persona.`;
}
