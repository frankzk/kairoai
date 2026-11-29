// Resumen › «¿Llegamos a la meta?»: bajo el CPA real (gasto ÷ pedidos reales)
// van el CPA con todos los pedidos (anulados incluidos) y el CPA por
// entregado. Los tres usan el mismo gasto y la misma cohorte (pedidos creados
// en el período, con su estado de hoy); los Testeos nunca entran.
import { describe, expect, it } from "vitest";
import {
  completarShopifyConIcomfly,
  pedidosDeIcomfly,
  type PedidoIcomflyCrudo,
} from "../lib/icomfly-pedidos";
import {
  buildFinanceControlCenter,
  buildVisibleOrderRows,
  type ShopifyOrderSummary,
} from "../lib/finance-orders";
import { buildMarketingSummary } from "../lib/marketing";
import { cpaByBasis, cpaOrderBases, realCpa } from "../lib/marketing-real-cpa";
import { FINANCE_STORES, type FinanceStorePublic } from "../lib/store-config";

const CR = FINANCE_STORES.find((s) => s.code === "mireva-cr")!;
const HN = FINANCE_STORES.find((s) => s.code === "mireva-hn")!;

let seq = 0;
function crudo(
  status: string,
  createdAt: string,
  over: Partial<PedidoIcomflyCrudo> = {},
): PedidoIcomflyCrudo {
  seq++;
  return {
    id: String(800000 + seq),
    order_number: String(60000 + seq),
    shopify_display_number: null,
    status,
    created_at: createdAt,
    updated_at: createdAt,
    cancelled_at: null,
    total: "19900.00",
    customer: { fullName: "Cliente", phone: "+50600000000" },
    shipping: { address: "Centro", city: "San José" },
    shipping_name: "Cliente",
    shipping_phone: "00000000",
    items: [
      {
        name: "Magnesio",
        product_name: "Magnesio",
        quantity: 1,
        product_price: 19900,
        variant_label: null,
      },
    ],
    product_name: "1x Magnesio",
    quantity: "1",
    product_price: "19900",
    tracking_number: "",
    carrier_name: "",
    ...over,
  };
}

const NOW = new Date("2026-11-10T18:00:00Z");
// 2 de noviembre (hora de Costa Rica y de Honduras, UTC−6) y el resto de la semana.
const NOV2 = "2026-11-02T15:00:00Z";
const NOV4 = "2026-11-04T15:00:00Z";
const OCT20 = "2026-10-20T15:00:00Z";

const crudos = () => [
  crudo("Pendiente", NOV2),
  crudo("Confirmada", NOV2),
  crudo("Entregado", NOV2),
  crudo("Cancelado", NOV2),
  crudo("Testeos", NOV2),
  crudo("Pendiente", NOV4),
  crudo("Entregado", NOV4),
  crudo("Devolucion", NOV4),
  crudo("Cancelado", NOV4),
  crudo("Testeos", NOV4),
  // Fuera del período: no cuenta en ninguna base.
  crudo("Entregado", OCT20),
];

// Un pedido de Shopify que en iComfly está en Testeos (sin guía) tampoco es venta.
const shopifyTesteo: ShopifyOrderSummary = {
  id: "6123",
  order_number: 26800,
  name: "#MCRC26800",
  customer_name: "Prueba",
  phone: null,
  products: "1x Magnesio",
  total: "19900 CRC",
  total_price: 19900,
  currency: "CRC",
  financial_status: "pending",
  fulfillment_status: null,
  cancelled_at: null,
  created_at: NOV2,
  line_items: [{ sku: "MAG", title: "Magnesio", quantity: 1, price: 19900 }],
};

/** iComfly → filas de Pedidos → filas de rentabilidad → resumen de Marketing (el camino real). */
function summaryFor(store: FinanceStorePublic, from: string, to: string) {
  const shopify = completarShopifyConIcomfly(
    [shopifyTesteo],
    [
      {
        shopify_display_number: "#MCRC26800",
        status: "Testeos",
        tracking_number: "",
        carrier_name: "",
      },
    ],
  );
  const orders = [
    ...shopify,
    ...pedidosDeIcomfly(crudos(), shopify, { currency: store.currency }),
  ];
  const rows = buildVisibleOrderRows([], orders, store, new Map(), new Map());
  const control = buildFinanceControlCenter(rows, [], [], [], [], new Map());
  return buildMarketingSummary({
    orders: control.orders,
    expenses: [],
    from,
    to,
    now: NOW,
    store: { id: store.id, code: store.code, currency: store.currency },
  });
}

describe("bases de los tres CPA por período", () => {
  for (const store of [CR, HN])
    it(`${store.shortLabel}: creados, reales, entregados y en camino, sin Testeos`, () => {
      const week = summaryFor(store, "2026-11-01", "2026-11-07");
      // 10 pedidos de iComfly en la semana: 2 Testeos fuera → 8 creados.
      // El de Shopify en Testeos tampoco entra.
      expect(cpaOrderBases(week.totals)).toEqual({
        created: 8,
        real: 6,
        delivered: 2,
        open: 3,
      });
      const day = summaryFor(store, "2026-11-02", "2026-11-02");
      expect(cpaOrderBases(day.totals)).toEqual({
        created: 4,
        real: 3,
        delivered: 1,
        open: 2,
      });
      const quiet = summaryFor(store, "2026-11-05", "2026-11-07");
      expect(cpaOrderBases(quiet.totals)).toEqual({
        created: 0,
        real: 0,
        delivered: 0,
        open: 0,
      });
    });

  it("CPA con todos ≤ CPA real ≤ CPA por entregado, con el mismo gasto", () => {
    const bases = cpaOrderBases(
      summaryFor(CR, "2026-11-01", "2026-11-07").totals,
    );
    const cpa = cpaByBasis(48, bases);
    expect(cpa).toEqual({ real: 8, all: 6, delivered: 24 });
    // El titular no cambia: el mismo número que realCpa().
    const headline = realCpa(48, bases.created, bases.created - bases.real);
    expect(cpa.real).toBe(headline.cpaReal);
    expect(cpa.all).toBe(headline.cpaCreated);
  });
});

describe("cpaOrderBases", () => {
  it("de los totales del resumen: anulados fuera de reales, en camino = reales sin estado final", () => {
    expect(
      cpaOrderBases({
        generated: 1650,
        annulled: 0,
        delivered: 1038,
        failed: 0,
      }),
    ).toEqual({ created: 1650, real: 1650, delivered: 1038, open: 612 });
    expect(
      cpaOrderBases({ generated: 100, annulled: 12, delivered: 50, failed: 8 }),
    ).toEqual({ created: 100, real: 88, delivered: 50, open: 30 });
  });

  it("del ritmo de hoy (anulados = creados − reales)", () => {
    const pace = { created: 40, real: 37 };
    expect(
      cpaOrderBases({
        generated: pace.created,
        annulled: pace.created - pace.real,
        delivered: 0,
        failed: 0,
      }),
    ).toEqual({ created: 40, real: 37, delivered: 0, open: 37 });
  });

  it("nunca da negativos ni más entregados que reales", () => {
    expect(
      cpaOrderBases({ generated: 5, annulled: 9, delivered: 3, failed: 1 }),
    ).toEqual({ created: 5, real: 0, delivered: 0, open: 0 });
    expect(
      cpaOrderBases({ generated: 5, annulled: 1, delivered: 9, failed: 9 }),
    ).toEqual({ created: 5, real: 4, delivered: 4, open: 0 });
    expect(
      cpaOrderBases({
        generated: Number.NaN,
        annulled: -1,
        delivered: Number.POSITIVE_INFINITY,
        failed: 0,
      }),
    ).toEqual({ created: 0, real: 0, delivered: 0, open: 0 });
  });
});

describe("cpaByBasis", () => {
  const bases = { created: 1650, real: 1650, delivered: 1038, open: 612 };

  it("gasto ÷ cada base", () => {
    const cpa = cpaByBasis(28441.2, bases);
    expect(cpa.all).toBeCloseTo(17.24, 2);
    expect(cpa.real).toBeCloseTo(17.24, 2);
    expect(cpa.delivered).toBeCloseTo(27.4, 2);
  });

  it("sin gasto (o gasto no numérico) no hay CPA", () => {
    expect(cpaByBasis(null, bases)).toEqual({
      real: null,
      all: null,
      delivered: null,
    });
    expect(cpaByBasis(Number.NaN, bases).all).toBeNull();
  });

  it("sin entregados el CPA por entregado queda vacío (la vista muestra —)", () => {
    expect(
      cpaByBasis(120, { created: 15, real: 12, delivered: 0, open: 12 }),
    ).toEqual({ real: 10, all: 8, delivered: null });
    expect(
      cpaByBasis(120, { created: 0, real: 0, delivered: 0, open: 0 }),
    ).toEqual({ real: null, all: null, delivered: null });
  });

  it("gasto cero con pedidos es CPA cero, como el CPA real", () => {
    expect(cpaByBasis(0, bases)).toEqual({ real: 0, all: 0, delivered: 0 });
    expect(realCpa(0, 1650, 0).cpaReal).toBe(0);
  });
});
