// La meta de CPA de cada tienda (06/12/2026): el 16 % del ticket promedio de
// los últimos 30 días completos, pasado a dólares.
//
// Antes era una sola meta fija de USD 8,50 para todas las tiendas. El dueño
// la define como el 16 % del ticket promedio: Costa Rica (₡24 866) daba
// ≈ USD 7,90 y Honduras (L 1 164) ≈ USD 7,20 a principios de diciembre.
//
// - Ticket: el mismo del Panel ("Ticket promedio"): valor de los pedidos
//   generados (anulados incluidos), entre los que tienen valor.
// - Ventana: hoy − 30 … ayer, días completos. Se recalcula cada día.
// - Dólares: con el tipo de cambio de Marketing (el que convierte el gasto).
// - Con menos de CPA_TARGET_MIN_ORDERS pedidos, o sin tipo de cambio, queda la
//   meta fija de MARKETING_TARGETS.cpaUsd y se dice por qué.
//
// La puja por defecto de COST CAP sigue fija (confirmado por el dueño).
// Puro: se prueba en tests/marketing-cpa-target.test.ts.
import type { UsdRate } from "./marketing-charlie-types";
import { MARKETING_TARGETS, targetsForStore, type MarketingTargets } from "./marketing-targets";
import { countText, moneyText } from "./marketing-copy";

export const CPA_TICKET_SHARE = 0.16;
export const CPA_TARGET_DAYS = 30;
export const CPA_TARGET_MIN_ORDERS = 100;

/** Ticket promedio de la ventana, en la moneda de la tienda. */
export interface Ticket30 {
  from: string;
  to: string;
  /** Pedidos generados de la ventana. */
  orders: number;
  /** null sin pedidos con valor. */
  ticket: number | null;
  currency: string;
}

export interface CpaTarget {
  /** La meta en USD que usan las reglas y las pantallas. */
  cpaUsd: number;
  source: "ticket" | "fija";
  /** Por qué quedó la meta fija ("" con source "ticket"). */
  reason: string;
  ticket: Ticket30 | null;
  /** El ticket en USD (null sin tipo de cambio). */
  ticketUsd: number | null;
  /** Moneda local por dólar usada (1 en una tienda en USD). */
  rate: number | null;
  share: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Moneda local por dólar del tipo de cambio de Marketing; null si no hay. */
export function localPerUsd(currency: string, fx: UsdRate | null): number | null {
  const code = currency.toUpperCase();
  if (code === "USD") return 1;
  const ok = (n: number | null | undefined): n is number =>
    typeof n === "number" && Number.isFinite(n) && n > 0;
  if (code === "CRC" && ok(fx?.rate)) return fx!.rate;
  const local = fx?.local;
  return local && local.currency.toUpperCase() === code && ok(local.rate) ? local.rate : null;
}

export function fixedCpaTarget(reason: string, ticket: Ticket30 | null = null): CpaTarget {
  return {
    cpaUsd: MARKETING_TARGETS.cpaUsd,
    source: "fija",
    reason,
    ticket,
    ticketUsd: null,
    rate: null,
    share: CPA_TICKET_SHARE,
  };
}

export function cpaTargetOf(ticket: Ticket30 | null, fx: UsdRate | null): CpaTarget {
  if (!ticket) return fixedCpaTarget("todavía no se leyó el ticket promedio");
  if (ticket.orders < CPA_TARGET_MIN_ORDERS || ticket.ticket == null || ticket.ticket <= 0)
    return fixedCpaTarget(
      `${ticket.orders} pedidos en 30 días; la meta por ticket se usa desde ${CPA_TARGET_MIN_ORDERS}`,
      ticket,
    );
  const rate = localPerUsd(ticket.currency, fx);
  if (rate == null) return fixedCpaTarget(`sin tipo de cambio ${ticket.currency}`, ticket);
  const ticketUsd = ticket.ticket / rate;
  const cpaUsd = round2(ticketUsd * CPA_TICKET_SHARE);
  if (!(cpaUsd > 0)) return fixedCpaTarget("el ticket promedio no dio una meta válida", ticket);
  return {
    cpaUsd,
    source: "ticket",
    reason: "",
    ticket,
    ticketUsd: round2(ticketUsd),
    rate,
    share: CPA_TICKET_SHARE,
  };
}

/** Las metas de Marketing con la meta de CPA de la tienda (y sus metas diarias, si tiene). */
export function targetsWithCpa(cpaUsd: number, store?: string | null): MarketingTargets {
  const base =
    Number.isFinite(cpaUsd) && cpaUsd > 0 && cpaUsd !== MARKETING_TARGETS.cpaUsd
      ? { ...MARKETING_TARGETS, cpaUsd }
      : MARKETING_TARGETS;
  return targetsForStore(store, base);
}

/**
 * De dónde sale la meta, para mostrarlo junto a ella ("Meta: …"):
 * "16 % del ticket promedio de 30 días (CRC 24 866 ≈ USD 49,24, 3 200 pedidos)."
 */
export function cpaTargetText(target: CpaTarget | null): string {
  if (!target) return `${moneyText(MARKETING_TARGETS.cpaUsd)} fija mientras se calcula la del ticket.`;
  if (target.source === "fija") return `${moneyText(target.cpaUsd)} fija: ${target.reason}.`;
  const t = target.ticket!;
  const local = (value: number | null) =>
    value == null
      ? "Sin datos"
      : new Intl.NumberFormat("es-CR", {
          style: "currency",
          currency: t.currency,
          currencyDisplay: "code",
          maximumFractionDigits: 0,
        }).format(value);
  const ticket =
    t.currency.toUpperCase() === "USD"
      ? moneyText(t.ticket, "USD")
      : `${local(t.ticket)} ≈ ${moneyText(target.ticketUsd)}`;
  return `${Math.round(target.share * 100)} % del ticket promedio de 30 días (${ticket}, ${countText(t.orders)} pedidos).`;
}
