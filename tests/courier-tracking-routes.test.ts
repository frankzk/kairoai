import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resumen = vi.hoisted(() => ({
  leerPreparadoForza: vi.fn(),
  leerPreparadoMoovin: vi.fn(),
  listForzaTrackingResumen: vi.fn(),
  listMoovinTrackingResumen: vi.fn(),
}));
const finance = vi.hoisted(() => ({
  getMoovinTrackingByPackage: vi.fn(),
  getRecentlyCheckedForzaGuides: vi.fn(),
  getRecentlyCheckedMoovinPackages: vi.fn(),
  // Si alguna ruta volviera a pedir la tabla completa, el test lo delata.
  listForzaTracking: vi.fn(),
  listMoovinTracking: vi.fn(),
  upsertMoovinTracking: vi.fn(),
}));
const moovin = vi.hoisted(() => ({ fetchMoovinTracking: vi.fn() }));

vi.mock("@/lib/courier-tracking-resumen", () => resumen);
vi.mock("@/lib/finance", () => finance);
vi.mock("@/lib/moovin", () => moovin);
vi.mock("@/lib/forza", () => ({ normalizeForzaGuide: (g: string) => g }));
vi.mock("@/lib/forza-sync", () => ({ syncForzaGuides: vi.fn() }));
vi.mock("@/lib/stores", () => ({
  FINANCE_STORES: [],
  getStoreConfig: vi.fn(),
  getRequiredStoreFromBody: () => ({ id: 2, code: "mireva-hn" }),
  getRequiredStoreFromSearchParams: () => ({ id: 2, code: "mireva-hn" }),
}));
vi.mock("@/app/api/finance/_shared/orders-dataset", () => ({ refreshFinanceDatasetCache: vi.fn() }));

import { GET as moovinSync } from "@/app/api/finance/moovin-sync/route";
import { GET as forzaSync } from "@/app/api/finance/forza-sync/route";
import { GET as moovinTracking } from "@/app/api/finance/moovin-tracking/route";

const get = (ruta: string) => new NextRequest(`http://x${ruta}`);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("lista de guias de Moovin y Forza", () => {
  it("Moovin devuelve la lista liviana, no la tabla con historial", async () => {
    resumen.listMoovinTrackingResumen.mockResolvedValue([
      { id_package: "A1", latest_status: "En ruta", latest_group: "in_progress", latest_at: null, has_incident: false },
    ]);
    const json = await (await moovinSync(get("/api/finance/moovin-sync?store=mireva-cr"))).json();
    expect(json.total).toBe(1);
    expect(json.rows[0]).not.toHaveProperty("events");
    expect(finance.listMoovinTracking).not.toHaveBeenCalled();
    expect(resumen.leerPreparadoMoovin).not.toHaveBeenCalled();
  });

  it("Moovin con preparado=1 devuelve solo las fechas", async () => {
    resumen.leerPreparadoMoovin.mockResolvedValue({ A1: "2026-12-03T08:00:00Z" });
    const json = await (await moovinSync(get("/api/finance/moovin-sync?preparado=1"))).json();
    expect(json).toEqual({ preparado: { A1: "2026-12-03T08:00:00Z" } });
    expect(resumen.listMoovinTrackingResumen).not.toHaveBeenCalled();
  });

  it("Forza hace lo mismo para su tienda", async () => {
    resumen.listForzaTrackingResumen.mockResolvedValue([]);
    resumen.leerPreparadoForza.mockResolvedValue({ FD1: "2026-12-01T10:00:00Z" });

    expect(await (await forzaSync(get("/api/finance/forza-sync?store=mireva-hn"))).json()).toEqual({ rows: [], total: 0 });
    expect(resumen.listForzaTrackingResumen).toHaveBeenCalledWith(2);
    expect(finance.listForzaTracking).not.toHaveBeenCalled();

    const json = await (await forzaSync(get("/api/finance/forza-sync?store=mireva-hn&preparado=1"))).json();
    expect(json).toEqual({ preparado: { FD1: "2026-12-01T10:00:00Z" } });
    expect(resumen.leerPreparadoForza).toHaveBeenCalledWith(2);
  });

  it("si la lectura falla responde 500 con el motivo", async () => {
    resumen.listMoovinTrackingResumen.mockRejectedValue(new Error("moovin_tracking: timeout"));
    const res = await moovinSync(get("/api/finance/moovin-sync"));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/timeout/);
  });
});

describe("seguimiento guardado de una guia de Moovin", () => {
  it("guardado=1 devuelve el historial de la base sin llamar a Moovin", async () => {
    finance.getMoovinTrackingByPackage.mockResolvedValue({
      id_package: "A1",
      last_name: "Persona A",
      tracking_number: "T1",
      latest_status: "Entregado",
      latest_code: "DELIVERED",
      latest_group: "delivered",
      latest_at: "2026-12-10T15:00:00Z",
      has_incident: false,
      incident_reason: "",
      delivery_address: "Dirección de prueba",
      events: [{ code: "DELIVERED", group: "delivered", title: "Entregado", description: "", date: "2026-12-10T15:00:00Z", note: "" }],
      checked_at: "2026-12-11T00:00:00Z",
    });
    const json = await (await moovinTracking(get("/api/finance/moovin-tracking?idPackage=A1&guardado=1"))).json();
    expect(json).toMatchObject({ ok: true, guardado: true, latest_status: "Entregado", checked_at: "2026-12-11T00:00:00Z" });
    expect(json.events).toHaveLength(1);
    expect(moovin.fetchMoovinTracking).not.toHaveBeenCalled();
    expect(finance.upsertMoovinTracking).not.toHaveBeenCalled();
  });

  it("una guia que Kairo nunca consulto responde sin datos", async () => {
    finance.getMoovinTrackingByPackage.mockResolvedValue(null);
    const json = await (await moovinTracking(get("/api/finance/moovin-tracking?idPackage=A9&guardado=1"))).json();
    expect(json.ok).toBe(false);
    expect(moovin.fetchMoovinTracking).not.toHaveBeenCalled();
  });

  it("sin guardado=1 sigue consultando a Moovin en vivo", async () => {
    moovin.fetchMoovinTracking.mockResolvedValue({ ok: false, error: "bloqueado" });
    const json = await (await moovinTracking(get("/api/finance/moovin-tracking?idPackage=A1&lastName=A"))).json();
    expect(json).toEqual({ ok: false, error: "bloqueado" });
    expect(moovin.fetchMoovinTracking).toHaveBeenCalledWith("A1", "A", { includeRaw: false, fullName: "" });
    expect(finance.getMoovinTrackingByPackage).not.toHaveBeenCalled();
  });
});
