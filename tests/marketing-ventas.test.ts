// Ventas reales por campaña, producto y hora, y los pedidos que se guardan.
// Las partes tienen que sumar el total: una campaña con ventas de más haría subir
// un presupuesto que no lo merece.
import { describe, expect, it } from "vitest";
import type { OrderProfitabilityRow } from "../lib/finance-orders";
import type { IcomflyAdOrigin } from "../lib/icomfly-ad-origin";
import { construirVentas, estimarVentas, gastoPorHora, medidasDe, ventaDeCampana } from "../lib/marketing-ventas";
import { estadoDePedido, filaDePedido, ofertaDe, rentabilidad } from "../lib/marketing-pedidos-guardar";

const ZONA = "America/Mexico_City";
const now = new Date("2027-01-03T05:00:00Z"); // 23:00 del 2 en la cuenta
const pedido = (id: string, utc: string, valor: number, items: Array<[string, number, number]>, estado = "pending") =>
  ({
    order_key: id, created_at: utc, tracking_status: estado, order_value: valor, customer_name: "Cliente Privado", phone: "50499998888",
    items: items.map(([sku, quantity, price]) => ({ sku, title: sku.toUpperCase(), quantity, price })),
    settlement_count: 0, settlement_delivery_cost: 0, settlement_cod_commission: 0, settlement_pick_pack_cost: 0, settlement_packaging_cost: 0,
  }) as unknown as OrderProfitabilityRow;
const deMeta = (campaignId: string, adId = "") => ({ platform: "meta", campaignId, adsetId: "", adId, source: "facebook", conflicts: [] }) as unknown as IcomflyAdOrigin;

const orders = [
  pedido("utm", "2027-01-02T16:10:00Z", 900, [["a", 1, 900]]), // 10:10
  pedido("reparto", "2027-01-02T16:50:00Z", 1500, [["a", 3, 500]]),
  pedido("tarde", "2027-01-02T20:00:00Z", 700, [["a", 1, 700]]), // 14:00
  pedido("anulado", "2027-01-02T16:20:00Z", 5000, [["a", 1, 5000]], "annulled"),
  pedido("ayer", "2027-01-02T05:59:00Z", 9999, [["a", 1, 9999]]), // 23:59 del 1
];
const construir = (grano: "dia" | "hora") =>
  construirVentas({ orders, origins: new Map([["utm", deMeta("9", "99")]]), desde: "2027-01-02", hasta: "2027-01-02", grano, zona: ZONA, now });
const gasto = [
  { platform: "meta" as const, accountId: "1", campaignId: "9", date: "2027-01-02", spendUsd: 15 },
  { platform: "meta" as const, accountId: "1", campaignId: "8", date: "2027-01-02", spendUsd: 5 },
];
const miembros = new Map([["meta:1:9", ["sku:a"]], ["meta:1:8", ["sku:a"]]]);

describe("ventas reales", () => {
  it("el día se corta en la zona de la cuenta y lo anulado no vende", () => {
    expect(construir("dia").totales).toMatchObject([{ cubeta: "2027-01-02", creados: 4, reales: 3, valor: 3100, unidades: 5, multi: 1 }]);
    const horas = construir("hora").totales;
    expect(horas).toHaveLength(24);
    expect(horas[10]).toMatchObject({ creados: 3, reales: 2, valor: 2400 });
    expect(horas[14]).toMatchObject({ reales: 1, valor: 700 });
  });

  it("lo que trae UTM va entero a su campaña; el resto, según el gasto. Las partes suman el total", () => {
    const e = estimarVentas(construir("dia"), gasto as never, miembros);
    const a = ventaDeCampana(e, "meta:1:9", ["2027-01-02"]);
    const b = ventaDeCampana(e, "meta:1:8", ["2027-01-02"]);
    expect(a.por_utm).toBe(1);
    expect((a.por_utm as number) + (a.por_reparto as number)).toBeCloseTo(a.reales as number);
    expect((a.valor as number) + (b.valor as number)).toBeCloseTo(3100);
    expect((a.reales as number) + (b.reales as number)).toBeCloseTo(3);
    expect((a.unidades as number) + (b.unidades as number)).toBeCloseTo(5);
    expect(ventaDeCampana(e, "meta:1:777", ["2027-01-02"]).valor).toBeNull();
  });

  it("las horas de una campaña suman su día", () => {
    const dia = ventaDeCampana(estimarVentas(construir("dia"), gasto as never, miembros), "meta:1:9", ["2027-01-02"]);
    const porHora = estimarVentas(construir("hora"), gastoPorHora(gasto as never, "2027-01-02"), miembros);
    const horas = ventaDeCampana(porHora, "meta:1:9", Array.from({ length: 24 }, (_, h) => `2027-01-02T${String(h).padStart(2, "0")}`));
    expect(horas.reales).toBeCloseTo(dia.reales as number, 3);
    expect(horas.valor).toBeCloseTo(dia.valor as number, 1);
  });

  it("un pack cuenta todas sus unidades; sin precio guardado el valor no se inventa", () => {
    expect(medidasDe({ order_value: 0, items: [{ sku: "a", title: "3x Producto A", quantity: 1, price: 10 }] } as never)).toEqual({ valor: null, unidades: 3, multi: true });
  });
});

describe("pedidos guardados", () => {
  const base = { storeId: 2, zona: "America/Tegucigalpa", moneda: "HNL", tasa: { moneda: "HNL", por_usd: 25, fecha: "2027-01-02", fuente: "ref" } as never, origen: null, fuente: null, canal: null, icomfly: null };

  it("el estado: manda el courier; antes de despachar, iComfly", () => {
    expect([estadoDePedido("annulled", "x"), estadoDePedido("delivered", null), estadoDePedido("returned", null), estadoDePedido("in_transit", null), estadoDePedido("pending", null)]).toEqual(["anulado", "entregado", "devuelto", "confirmado", "creado"]);
  });

  it("la oferta sale del título de iComfly, o de las unidades", () => {
    expect(ofertaDe("2 Unidades + 1 Gratis (Total 3 und.)", 3)).toBe("2+1");
    expect(ofertaDe("3 Unidades + 2 Gratis", 5)).toBe("3+2");
    expect(ofertaDe("Paga 2 + 1 GRATIS", 3)).toBe("2+1");
    expect(ofertaDe("2 Frasco", 2)).toBe("2 und");
    expect(ofertaDe(null, 1)).toBe("1 und");
  });

  it("nunca guarda datos del cliente, y el tipo de cambio de otro día no lo reescribe", () => {
    const uno = filaDePedido(orders[0], base);
    expect(JSON.stringify(uno)).not.toMatch(/Cliente Privado|99998888/);
    expect(uno).toMatchObject({ total_local: 900, total_usd: 36, atribucion: "reparto", unidades: 1, oferta: "1 und" });
    expect(filaDePedido(orders[0], { ...base, tasa: { moneda: "HNL", por_usd: 26, fecha: "2027-01-03", fuente: "ref" } as never }).huella).toBe(uno.huella);
    const conUtm = filaDePedido(orders[0], { ...base, origen: deMeta("9") as never });
    expect(conUtm).toMatchObject({ atribucion: "utm", campaign_id: "9" });
    expect(conUtm.huella).not.toBe(uno.huella);
  });

  it("rentabilidad: entrega sobre pedidos reales, y costos solo de lo liquidado", () => {
    const liquidado = { ...orders[0], tracking_status: "delivered", settlement_count: 1, settlement_delivery_cost: 100, settlement_cod_commission: 20, settlement_pick_pack_cost: 5, settlement_packaging_cost: 5 } as OrderProfitabilityRow;
    const [r] = rentabilidad([liquidado, orders[1], orders[3]], { storeId: 2, fecha: "2027-01-02", moneda: "HNL", costos: new Map([["a", 40]]), campanaDe: () => null });
    expect(r).toMatchObject({ tipo: "producto", clave: "sku:a", costo_unitario: 40, envio_promedio: 100, comision_cod_promedio: 20, fulfillment_promedio: 10, pedidos_reales: 2, pedidos_entregados: 1, pedidos_abiertos: 1, tasa_entrega: 0.5 });
  });
});
