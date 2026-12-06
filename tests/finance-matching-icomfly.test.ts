// Liquidaciones de pedidos que estan solo en iComfly.
//
// POR QUE ESTE TEST EXISTE: desde el 24/10/2026 los pedidos de Honduras nacen
// en iComfly y a Boxful llegan con el codigo de iComfly ("#1793328763068274494")
// o uno de Leads ("MANUAL-..."). El cruce miraba solo Shopify: en la liquidacion
// del 05/11/2026 quedaron 124 de 208 filas "sin match" aunque los 124 pedidos
// estaban en Kairo.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadOrdersForMatching } from "../lib/finance-matching";
import { buildShopifyMatchIndex, findOrderForSettlementRow } from "../lib/order-matching";

const SHOPIFY = {
  shopify_order_id: 6952374567166,
  order_number: 20254,
  name: "#MIRH20254",
  financial_status: "pending",
  fulfillment_status: null,
  cancelled_at: null,
  total_price: "1290",
  shopify_created_at: "2026-09-22T00:24:59Z",
  shopify_updated_at: "2026-09-23T10:00:00Z",
  line_items: [],
  note: "",
  note_attributes: [],
};

const pedido = (over: Record<string, unknown>) => ({
  id: "796485",
  order_number: "#1793328763068274494",
  shopify_display_number: null,
  status: "Entregado",
  created_at: "2026-10-30T02:52:43.068Z",
  updated_at: "2026-11-02T10:00:00.000Z",
  cancelled_at: null,
  total: "1290.00",
  customer: { fullName: "Cliente Shopify" },
  shipping: {},
  shipping_name: "Carolina Moncada",
  shipping_phone: "99998888",
  items: [{ name: "Autogrip", quantity: 1, product_price: 1290 }],
  carrier_name: "Forza",
  tracking_number: "FD44707108",
  store_web_seq: "15",
  ...over,
});

let icomfly: { data: unknown[] | null; error: { message: string } | null };

vi.mock("@/lib/db", () => ({
  getDB: () => ({
    from: (table: string) => {
      const pagina = async () =>
        table === "shopify_orders" ? { data: [SHOPIFY], error: null } : icomfly;
      const cadena: Record<string, unknown> = {};
      for (const paso of ["select", "eq", "gte", "order"]) cadena[paso] = () => cadena;
      cadena.range = pagina;
      return cadena;
    },
  }),
}));

const soloGuardado = { includeFreshShopify: false, fallbackToShopify: false };

describe("pedidos contra los que se cruza una liquidación", () => {
  beforeEach(() => {
    icomfly = {
      data: [
        pedido({}),
        pedido({
          id: "789610",
          order_number: "MANUAL-1793293677421-T5PIO",
          store_web_seq: null,
          tracking_number: "FD44599281",
        }),
        pedido({ id: "700001", order_number: "56703", store_web_seq: null, tracking_number: "FD44000001" }),
      ],
      error: null,
    };
  });

  it("incluye los de Shopify y los que están solo en iComfly", async () => {
    const pedidos = await loadOrdersForMatching(null, 2, soloGuardado);
    expect(pedidos.map((p) => [p.id, p.name])).toEqual([
      [6952374567166, "#MIRH20254"],
      ["icomfly-796485", "IC-W15"],
      ["icomfly-789610", "IC-789610"],
      ["icomfly-700001", "IC-56703"],
    ]);
  });

  it("las filas de Boxful encuentran su pedido por el código de iComfly o por la guía", async () => {
    const index = buildShopifyMatchIndex(await loadOrdersForMatching(null, 2, soloGuardado));
    const cruza = (order_name: string, guide_number: string) =>
      findOrderForSettlementRow({ order_name, guide_number }, index)?.id;
    expect(cruza("#MIRH20254", "FD42332556")).toBe(6952374567166);
    expect(cruza("#1793328763068274494", "FD44707108")).toBe("icomfly-796485");
    expect(cruza("MANUAL-1793293677421-T5PIO", "FD44599281")).toBe("icomfly-789610");
    // Número corto de iComfly: no es alias; cruza porque la guía es la misma.
    expect(cruza("#56703", "FD44000001")).toBe("icomfly-700001");
    expect(cruza("#179999999999999999", "FD49999999")).toBeUndefined();
  });

  it("si iComfly no se puede leer, cruza solo con Shopify en vez de fallar", async () => {
    icomfly = { data: null, error: { message: "statement timeout" } };
    const pedidos = await loadOrdersForMatching(null, 2, soloGuardado);
    expect(pedidos.map((p) => p.name)).toEqual(["#MIRH20254"]);
  });
});
