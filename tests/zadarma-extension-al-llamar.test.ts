// La extensión de Zadarma la tiene quien llama, no quien tiene Kairo abierto
// (26/12/2026).
//
// POR QUE ESTE TEST EXISTE: con 5 extensiones y 5 personas con Kairo abierto, la
// sexta no podía llamar aunque hubiera como mucho 2 llamadas a la vez. Ahora el
// clic en «Llamar» consigue una extensión y marca, sin un segundo clic.
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  esperarTelefonoListo,
  onDespertarTelefono,
  publicarEstadoTelefono,
} from "../lib/telefonia-cliente";

const rpc = vi.fn();
const filtros: unknown[][] = [];
vi.mock("@/lib/db", () => ({
  getDB: () => ({
    rpc,
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or", "lte", "like", "order", "limit"])
        q[m] = (...args: unknown[]) => {
          filtros.push([m, ...args]);
          return q;
        };
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ count: 6, data: [{ staff_id: 7 }], error: null }).then(ok);
      return q;
    },
  }),
}));
vi.mock("@/lib/identidad", async (original) => ({
  ...(await original<typeof import("../lib/identidad")>()),
  identidadActual: () => ({ id: 9 }),
  tiendasPermitidas: () => null,
  vendedoraEfectiva: () => 7,
}));
vi.mock("@/lib/zadarma", () => ({ isZadarmaConfigured: () => true, ZadarmaError: class extends Error {} }));
vi.mock("@/lib/zadarma-webrtc-db", () => ({ llaveWebrtc: async () => "llave" }));
vi.mock("@/lib/lead-holds-server", () => ({ leadHoldConflict: async () => null }));
vi.mock("@/lib/llamada-destino", () => ({ destinoDeLlamada: async () => ({ ok: true, phone: "+50499990000", leadId: 5 }) }));

describe("esperarTelefonoListo", () => {
  let despertares: number;
  let quitar: () => void;
  const zadarma = (e: { listo?: boolean; reposo?: boolean; motivo?: string }) =>
    publicarEstadoTelefono({ proveedor: "zadarma", listo: false, enCurso: false, ...e });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
        clearTimeout: (id?: number) => clearTimeout(id),
      }),
    );
    despertares = 0;
    quitar = onDespertarTelefono(() => {
      despertares += 1;
      zadarma({}); // lo que hace el teléfono al despertar
    });
  });
  afterEach(() => {
    quitar();
    publicarEstadoTelefono({ proveedor: null, listo: false, enCurso: false });
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("en reposo lo despierta una vez y espera a que conecte", async () => {
    zadarma({ reposo: true });
    const r = esperarTelefonoListo("zadarma", 15_000);
    expect(despertares).toBe(1);
    zadarma({ listo: true });
    expect(await r).toBe(true);
    expect(despertares).toBe(1);
  });

  it("si al despertar falla, responde enseguida en vez de agotar la espera", async () => {
    zadarma({ reposo: true });
    const r = esperarTelefonoListo("zadarma", 15_000);
    zadarma({ reposo: true, motivo: "todas en llamada" });
    expect(await r).toBe(false);
    expect(despertares).toBe(1);
  });

  it("conectándose solo espera; con un error solo insiste si se le pide", async () => {
    zadarma({});
    const r = esperarTelefonoListo("zadarma", 1_000);
    zadarma({ motivo: "sin conexión" });
    expect(despertares).toBe(0);
    vi.advanceTimersByTime(1_000);
    expect(await r).toBe(false);
    const otra = esperarTelefonoListo("zadarma", 1_000, { despertar: true });
    expect(despertares).toBe(1);
    zadarma({ listo: true });
    expect(await otra).toBe(true);
  });
});

describe("servidor", () => {
  beforeEach(() => rpc.mockReset());
  const abrir = async (extra: string) => {
    const { GET } = await import("../app/api/zadarma/webphone/route");
    return GET(new NextRequest(`https://k/api/zadarma/webphone?store=mireva-hn&vendedora_id=7${extra}`));
  };
  const marcar = async (body: object) => {
    const { POST } = await import("../app/api/zadarma/llamada/route");
    return POST(new NextRequest("https://k/api/zadarma/llamada", { method: "POST", body: JSON.stringify({ store: "mireva-hn", lead_id: 5, ...body }) }));
  };

  it("solo al llamar pide tomar una ocupada", async () => {
    rpc.mockResolvedValue({ data: "499499-100", error: null });
    await abrir("&dinamica=1");
    await abrir("&dinamica=1&llamar=1");
    expect(rpc.mock.calls.map((c) => [c[0], c[1].p_llamar, c[1].p_dinamica])).toEqual([
      ["zadarma_prestar_extension", false, true],
      ["zadarma_prestar_extension", true, true],
    ]);
  });

  it("todas en llamada: 409 que lo dice", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const res = await abrir("&dinamica=1&llamar=1");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "sin_extension", error: expect.stringContaining("en una llamada") });
  });

  it("sin la migración presta como antes", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "no existe" } });
    rpc.mockResolvedValueOnce({ data: "499499-101", error: null });
    expect(await (await abrir("")).json()).toEqual({ sip: "499499-101", key: "llave" });
    expect(rpc.mock.calls[1][0]).toBe("zadarma_prestar");
  });

  it("antes de marcar confirma la extensión; si es de otra persona, 409", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    const res = await marcar({ sip: "499499-100" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("extension_perdida");
    expect(rpc).toHaveBeenCalledWith("zadarma_usar", { p_user: 9, p_sip: "499499-100" });
  });

  it("mientras consigue una no la confirma, y un fallo de la base no impide llamar", async () => {
    expect((await marcar({ conectando: true })).status).toBe(200);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: null, error: { code: "57014", message: "timeout" } });
    expect((await marcar({ sip: "499499-100" })).status).toBe(200);
  });

  it("la señal de vida dice si está en llamada, y al colgar se avisa", async () => {
    rpc.mockResolvedValue({ data: "499499-100", error: null });
    const { POST } = await import("../app/api/zadarma/webphone/route");
    const mandar = (b: object) =>
      POST(new NextRequest("https://k/api/zadarma/webphone?store=mireva-hn", { method: "POST", body: JSON.stringify({ sip: "499499-100", ...b }) }));
    expect(await (await mandar({ accion: "latido", en_llamada: true, dinamica: true })).json()).toEqual({ ok: true, sip: "499499-100" });
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_en_llamada: true, p_llamar: false });
    await mandar({ accion: "fin" });
    expect(rpc).toHaveBeenLastCalledWith("zadarma_fin_llamada", { p_user: 9, p_sip: "499499-100" });
  });
});

describe("a nombre de quién queda la llamada", () => {
  it("cuenta un préstamo tomado en el mismo segundo en que se marcó", async () => {
    const { asesoraConExtension } = await import("../lib/zadarma-prestamos");
    filtros.length = 0;
    // Tomada a las 15:00:02.700, marcada a las 15:00:02.900: Zadarma dice 15:00:02.
    expect(await asesoraConExtension("101", "2026-12-26T15:00:02Z")).toBe(7);
    const desde = filtros.find((f) => f[0] === "lte" && f[1] === "desde")?.[2] as string;
    expect(Date.parse(desde)).toBeGreaterThan(Date.parse("2026-12-26T15:00:02.700Z"));
    expect(filtros).toContainEqual(["order", "desde", { ascending: false }]);
  });
});

describe("migración", () => {
  const sql = readFileSync("supabase/migrations/20261226190000_zadarma_extension_al_llamar.sql", "utf8");
  it("nunca toma la de alguien en llamada, y solo la usa el servidor", () => {
    expect(sql).toContain("p.llamada_hasta is null or p.llamada_hasta <= v_ahora");
    expect(sql.match(/from public, anon, authenticated/g)).toHaveLength(5);
    expect(sql).not.toMatch(/drop |delete from|truncate/i);
  });
});
