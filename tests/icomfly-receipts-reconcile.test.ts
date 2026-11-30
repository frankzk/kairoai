import { describe, expect, it } from "vitest";
import { confirmaRecibo } from "@/lib/icomfly-receipts-reconcile";

const CR = "st_f5e6a98ce3df0f3852a1dbb2";

describe("recibos de Leads pendientes: se confirman con el pedido ya sincronizado", () => {
  it("pedido MANUAL de la tienda (número o id público): confirma", () => {
    expect(confirmaRecibo({ store_id: CR, order_number: "MANUAL-1-ABC" }, 71, null)).toBe(true);
    expect(confirmaRecibo({ store_id: 71, order_number: "MANUAL-1-ABC" }, 71, null)).toBe(true);
  });
  it("sin pedido, de otra tienda o que no es MANUAL: no", () => {
    expect(confirmaRecibo(undefined, 71, null)).toBe(false);
    expect(confirmaRecibo({ store_id: "st_5f2e6a38d9ecfb5b6e140c5b", order_number: "MANUAL-1" }, 71, null)).toBe(false);
    expect(confirmaRecibo({ store_id: CR, order_number: "#1795" }, 71, null)).toBe(false);
  });
  it("si se esperaba un total, tiene que coincidir", () => {
    const expected = { total: 19900, items: [] } as never;
    expect(confirmaRecibo({ store_id: CR, order_number: "MANUAL-1", total: 15000, items: [{}] }, 71, expected)).toBe(false);
  });
});
