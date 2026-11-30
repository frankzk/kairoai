import { describe, expect, it } from "vitest";
import { esDeLaTiendaIcomfly, esIdPublicoTienda, idPublicoDeTienda } from "@/lib/icomfly-tienda";
import { deLaTienda } from "@/lib/icomfly-payloads";
import { matchesReplacement } from "@/lib/order-upsell";

const CR = "st_f5e6a98ce3df0f3852a1dbb2";
const HN = "st_5f2e6a38d9ecfb5b6e140c5b";

describe("tienda de iComfly: número o id público (cambio del 30/11/2026)", () => {
  it("acepta el número de la tienda, como antes", () => {
    expect(esDeLaTiendaIcomfly(71, 71)).toBe(true);
    expect(esDeLaTiendaIcomfly("71", 71)).toBe(true);
    expect(esDeLaTiendaIcomfly(90, 71)).toBe(false);
  });
  it("acepta el id público de la tienda y rechaza el de otra", () => {
    expect(esDeLaTiendaIcomfly(CR, 71, {})).toBe(true);
    expect(esDeLaTiendaIcomfly(HN, 90, {})).toBe(true);
    expect(esDeLaTiendaIcomfly(HN, 71, {})).toBe(false);
    expect(esDeLaTiendaIcomfly("st_000000000000000000000000", 71, {})).toBe(false);
  });
  it("vacío, basura o tienda sin configurar: no", () => {
    expect(esDeLaTiendaIcomfly(undefined, 71)).toBe(false);
    expect(esDeLaTiendaIcomfly("", 71)).toBe(false);
    expect(esDeLaTiendaIcomfly("abc", 71)).toBe(false);
    expect(esDeLaTiendaIcomfly(CR, null)).toBe(false);
  });
  it("el id público se puede fijar por variable de entorno", () => {
    const env = { ICOMFLY_CR_PUBLIC_STORE_ID: "st_aaaaaaaaaaaaaaaaaaaaaaaa" };
    expect(idPublicoDeTienda(71, env)).toBe("st_aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(esDeLaTiendaIcomfly("st_aaaaaaaaaaaaaaaaaaaaaaaa", 71, env)).toBe(true);
    expect(esDeLaTiendaIcomfly(CR, 71, env)).toBe(false);
    expect(esIdPublicoTienda(CR)).toBe(true);
  });
});

describe("sincronización: los pedidos con id público siguen siendo de la tienda", () => {
  it("propios se quedan; un id público de otra tienda conocida se descarta", () => {
    const orders = [{ id: "1" }, { id: "2" }, { id: "3" }] as never[];
    const raw = [{ store_id: CR }, { store_id: HN, store_name: "Mireva Honduras" }, { store_id: 71 }];
    const pagina = deLaTienda(71, orders, raw);
    expect(pagina.orders).toHaveLength(2);
    expect(pagina.ajenos).toBe(1);
  });
});

describe("upsell: el pedido nuevo con id público coincide con lo enviado", () => {
  it("store_id público de la misma tienda vale como el número que se mandó", () => {
    const p = { store_id: 71, orderNumber: "MANUAL-1", shipping_name: "Ana" } as Record<string, unknown>;
    const receipt = { payload: p, expected: { total: 100 } } as never;
    const base = { order_number: "MANUAL-1", shipping_name: "Ana", total: 100, items: [] } as Record<string, unknown>;
    expect(matchesReplacement({ ...base, store_id: CR } as never, receipt, false)).toBe(
      matchesReplacement({ ...base, store_id: 71 } as never, receipt, false),
    );
    expect(matchesReplacement({ ...base, store_id: HN } as never, receipt, false)).toBe(false);
  });
});
