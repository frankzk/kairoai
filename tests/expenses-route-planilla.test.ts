import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const finance = vi.hoisted(() => ({
  createExpense: vi.fn(),
  deleteExpense: vi.fn(),
  getExpenseType: vi.fn(),
  listExpenses: vi.fn(),
  updateExpense: vi.fn(),
}));
const planilla = vi.hoisted(() => ({ gastosQueVienenDeAbonos: vi.fn() }));

vi.mock("@/lib/finance", () => finance);
vi.mock("@/lib/planilla-db", () => planilla);
vi.mock("@/lib/stores", () => ({
  getRequiredStoreFromBody: () => ({ id: 1, code: "mireva-cr" }),
  getRequiredStoreFromSearchParams: () => ({ id: 1, code: "mireva-cr" }),
}));

import { DELETE, GET, PATCH, POST } from "@/app/api/finance/expenses/route";

const req = (method: string, body?: unknown, qs = "store=mireva-cr") =>
  new NextRequest(`http://x/api/finance/expenses?${qs}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  planilla.gastosQueVienenDeAbonos.mockResolvedValue(new Set([7]));
});

describe("Gastos → Planilla solo de lectura", () => {
  it("no deja cargar planilla a mano", async () => {
    const res = await POST(req("POST", { store: "mireva-cr", type: "payroll", amount: 1000 }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/pestaña Planilla/);
    expect(finance.createExpense).not.toHaveBeenCalled();
  });

  it("sigue aceptando gastos de ads y varios", async () => {
    finance.createExpense.mockResolvedValue({ id: 1 });
    const res = await POST(req("POST", { store: "mireva-cr", type: "misc", amount: 1000 }));
    expect(res.status).toBe(201);
  });

  it("marca los gastos que vienen de un abono", async () => {
    finance.listExpenses.mockResolvedValue([
      { id: 7, type: "payroll" },
      { id: 8, type: "payroll" },
      { id: 9, type: "misc" },
    ]);
    const json = await (await GET(req("GET"))).json();
    expect(json.expenses.map((e: { id: number; from_payroll?: boolean }) => [e.id, Boolean(e.from_payroll)])).toEqual([
      [7, true],
      [8, false],
      [9, false],
    ]);
    expect(planilla.gastosQueVienenDeAbonos).toHaveBeenCalledWith([7, 8]);
  });

  it("no deja editar ni borrar el gasto de un abono", async () => {
    const patch = await PATCH(req("PATCH", { store: "mireva-cr", id: 7, amount: 1 }));
    expect(patch.status).toBe(409);
    expect((await patch.json()).error).toMatch(/anula el abono/);
    const del = await DELETE(req("DELETE", undefined, "store=mireva-cr&id=7"));
    expect(del.status).toBe(409);
    expect(finance.updateExpense).not.toHaveBeenCalled();
    expect(finance.deleteExpense).not.toHaveBeenCalled();
  });

  it("los pagos de planilla cargados a mano antes de la pestaña quedan fijos (20/12/2026)", async () => {
    finance.getExpenseType.mockResolvedValue("payroll");
    const patch = await PATCH(req("PATCH", { store: "mireva-cr", id: 8, amount: 2 }));
    expect(patch.status).toBe(409);
    expect((await patch.json()).error).toMatch(/solo de lectura/);
    const del = await DELETE(req("DELETE", undefined, "store=mireva-cr&id=8"));
    expect(del.status).toBe(409);
    expect(finance.updateExpense).not.toHaveBeenCalled();
    expect(finance.deleteExpense).not.toHaveBeenCalled();
  });

  it("ningún otro gasto pasa a ser de planilla, y ads y varios se siguen editando y borrando", async () => {
    finance.getExpenseType.mockResolvedValue("misc");
    expect((await PATCH(req("PATCH", { store: "mireva-cr", id: 9, type: "payroll", amount: 2 }))).status).toBe(409);
    expect((await PATCH(req("PATCH", { store: "mireva-cr", id: 9, amount: 2 }))).status).toBe(200);
    expect((await DELETE(req("DELETE", undefined, "store=mireva-cr&id=9"))).status).toBe(200);
    expect(finance.updateExpense).toHaveBeenCalledTimes(1);
    expect(finance.deleteExpense).toHaveBeenCalledTimes(1);
  });
});
