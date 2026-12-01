// /api/leads/[leadId]/orders: la ficha del lead pide sus pedidos Y su
// historial de entrega en UNA llamada, siempre de la tienda del lead.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  leads: [] as Array<{ id: number; store_id: number; phone: string }>,
  eqs: [] as string[],
  load: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDB: () => ({
    from: () => {
      const conds: Record<string, unknown> = {};
      const c = {
        select: () => c,
        eq: (col: string, val: unknown) => {
          conds[col] = val;
          state.eqs.push(`${col}=${String(val)}`);
          return c;
        },
        maybeSingle: async () => ({
          data: state.leads.find((l) => l.store_id === conds.store_id && l.id === conds.id) ?? null,
          error: null,
        }),
      };
      return c;
    },
  }),
}));
vi.mock("@/lib/customer-orders-db", () => ({
  emptyCustomerOrders: (currency: string) => ({ orders: [], summary: { orders: 0, currency }, last_address: "" }),
  loadCustomerOrdersByPhone: (...args: unknown[]) => state.load(...args),
}));

import { GET } from "../app/api/leads/[leadId]/orders/route";

const req = (store: string) => new NextRequest(`https://kairo.test/api/leads/7/orders?store=${store}`);

beforeEach(() => {
  state.leads = [{ id: 7, store_id: 2, phone: "50488887777" }];
  state.eqs = [];
  state.load.mockReset().mockResolvedValue({ orders: [], summary: {}, last_address: "", historial: { total: 0, riesgo: "nuevo" } });
});

describe("pedidos + historial de entrega del lead", () => {
  it("busca el lead en su tienda y pide el historial de entrega con el telefono del lead", async () => {
    const res = await GET(req("mireva-hn"), { params: { leadId: "7" } });
    expect(res.status).toBe(200);
    expect(state.eqs).toEqual(["store_id=2", "id=7"]);
    expect(state.load).toHaveBeenCalledWith({
      storeId: 2,
      phone: "50488887777",
      currency: "HNL",
      logisticsProvider: "forza",
      historialEntregas: true,
    });
    expect((await res.json()).historial).toEqual({ total: 0, riesgo: "nuevo" });
  });

  it("un lead de otra tienda no existe para esta: 404 y no se lee ningun pedido", async () => {
    const res = await GET(req("mireva-cr"), { params: { leadId: "7" } });
    expect(res.status).toBe(404);
    expect(state.load).not.toHaveBeenCalled();
  });

  it("sin tienda no hay respuesta", async () => {
    const res = await GET(new NextRequest("https://kairo.test/api/leads/7/orders"), { params: { leadId: "7" } });
    expect(res.status).toBe(400);
  });
});
