import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccionPauta } from "@/lib/marketing-pauta";

const servidor = vi.hoisted(() => ({ leerPautaDeTienda: vi.fn() }));
vi.mock("@/lib/marketing-pauta-server", async (original) => ({
  ...(await original<typeof import("@/lib/marketing-pauta-server")>()),
  leerPautaDeTienda: servidor.leerPautaDeTienda,
}));
vi.mock("@/lib/marketing-access", async (original) => ({
  ...(await original<typeof import("@/lib/marketing-access")>()),
  marketingStoreFromParams: (params: URLSearchParams) =>
    params.get("store") === "mireva-hn" ? { id: 2, code: "mireva-hn" } : null,
}));

import { GET } from "@/app/api/marketing/pauta-equipo/route";

const accion = (actorId: string, actorName: string, date: string, tipo: AccionPauta["tipo"], hora: string): AccionPauta => ({
  at: `${date}T${hora}:00.000Z`,
  date,
  accountId: "1",
  accountName: "Franks 3-3",
  actorId,
  actorName,
  tipo,
  objectId: `${date}-${hora}`,
  objectName: "CBO_1112_ED 1",
  objeto: "anuncio",
  padreId: null,
});

const pedir = (qs: string) => GET(new NextRequest(`http://x/api/marketing/pauta-equipo?${qs}`));

beforeEach(() => {
  vi.clearAllMocks();
  servidor.leerPautaDeTienda.mockResolvedValue({
    configured: true,
    timeZone: "America/Tegucigalpa",
    cuentas: [{ id: "1", name: "Franks 3-3", currency: "USD" }],
    acciones: [
      accion("100", "Ana", "2026-12-11", "anuncio_creado", "16:41"),
      accion("100", "Ana", "2026-12-11", "presupuesto", "18:00"),
      accion("0", "Meta", "2026-12-11", "pausado", "17:00"),
    ],
    noLeidas: [],
  });
});

describe("GET /api/marketing/pauta-equipo", () => {
  it("resume por persona y deja fuera lo que hizo Meta", async () => {
    const res = await pedir("store=mireva-hn&from=2026-12-10&to=2026-12-11");
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ configured: true, from: "2026-12-10", to: "2026-12-11", recortado: false, cuentas: 1 });
    expect(json.dias).toEqual(["2026-12-10", "2026-12-11"]);
    expect(json.personas).toHaveLength(1);
    expect(json.personas[0]).toMatchObject({ nombre: "Ana", total: 2, diasActivos: 1 });
    expect(json.personas[0].porTipo).toMatchObject({ anuncio_creado: 1, presupuesto: 1, pausado: 0 });
    expect(json.acciones).toBeUndefined();
  });

  it("el detalle de una persona en un día viene aparte", async () => {
    const json = await (await pedir("store=mireva-hn&from=2026-12-10&to=2026-12-11&actor=100&dia=2026-12-11")).json();
    expect(json.acciones.map((a: AccionPauta) => a.tipo)).toEqual(["presupuesto", "anuncio_creado"]);
    expect((await pedir("store=mireva-hn&from=2026-12-10&to=2026-12-11&actor=abc&dia=2026-12-11")).status).toBe(400);
  });

  it("un período largo se recorta a los últimos 31 días", async () => {
    const json = await (await pedir("store=mireva-hn&from=2026-10-01&to=2026-12-11")).json();
    expect(json).toMatchObject({ from: "2026-11-11", to: "2026-12-11", recortado: true });
    expect(servidor.leerPautaDeTienda).toHaveBeenCalledWith("mireva-hn", "2026-11-11", "2026-12-11");
  });

  it("sin tienda autorizada o si Meta falla, no inventa datos", async () => {
    expect((await pedir("store=mireva-cr&from=2026-12-10&to=2026-12-11")).status).toBe(400);
    servidor.leerPautaDeTienda.mockRejectedValueOnce(new Error("Meta 500"));
    const res = await pedir("store=mireva-hn&from=2026-12-10&to=2026-12-11");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "No se pudo leer el historial de cambios de Meta." });
  });
});
