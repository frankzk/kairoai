// La meta de CPA de la tienda: 16 % del ticket promedio de los últimos 30 días
// completos, en dólares (lib/marketing-cpa-target.ts). Solo agregados: el
// ticket, la cantidad de pedidos y la tasa; ningún pedido sale de aquí.
import { NextRequest } from "next/server";
import { getOrdersDataset } from "@/app/api/finance/_shared/orders-dataset";
import { computeOpMetricsFromTrackableRows } from "@/lib/finance-orders";
import { readCharlieSettings } from "@/lib/marketing-charlie-settings";
import { marketingAccess, marketingReply } from "@/lib/marketing-access";
import { marketingDate, marketingPeriod, shiftDate } from "@/lib/marketing-dates";
import {
  CPA_TARGET_DAYS,
  cpaTargetOf,
  fixedCpaTarget,
  type CpaTarget,
  type Ticket30,
} from "@/lib/marketing-cpa-target";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DATASET_TIMEOUT_MS = 45_000;
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; target: CpaTarget }>();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function GET(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!allowed)
    return marketingReply(
      { error: "Se requiere Marketing y acceso a la tienda elegida." },
      403,
    );
  const { store } = allowed;
  const today = marketingDate();
  const key = `${store.code}|${today}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return marketingReply({ target: hit.target });

  const from = shiftDate(today, -CPA_TARGET_DAYS);
  const to = shiftDate(today, -1);
  const period = marketingPeriod(from, to)!;
  try {
    const [dataset, settings] = await Promise.all([
      withTimeout(getOrdersDataset(store, ["rows", "settlementTraceByKey"]), DATASET_TIMEOUT_MS),
      readCharlieSettings(store.id, store.code).catch(() => null),
    ]);
    const rows = dataset.rows.filter((row) => {
      const t = Date.parse(row.shopify_created_at || "");
      return t >= period.start && t < period.end;
    });
    const op = computeOpMetricsFromTrackableRows(rows, dataset.settlementTraceByKey);
    const ticket: Ticket30 = {
      from,
      to,
      orders: op.generated,
      ticket: op.ticket > 0 ? Math.round(op.ticket * 100) / 100 : null,
      currency: store.currency,
    };
    const target = cpaTargetOf(ticket, settings?.fx ?? null);
    cache.set(key, { at: Date.now(), target });
    return marketingReply({ target });
  } catch {
    // Sin pedidos no hay ticket: la meta fija, dicha como tal.
    return marketingReply({ target: fixedCpaTarget("no se pudieron leer los pedidos de 30 días") });
  }
}
