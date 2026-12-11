import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  ultimo: { data: [{ fecha: "2026-12-10" }] as unknown, error: null as unknown },
  rpc: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  getDB: () => ({
    from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: async () => db.ultimo }) }) }) }),
    rpc: db.rpc,
  }),
}));

import { leerAnunciosNuevosTiktok } from "@/lib/tiktok-anuncios-nuevos";

beforeEach(() => {
  vi.clearAllMocks();
  db.ultimo = { data: [{ fecha: "2026-12-10" }], error: null };
});

describe("anuncios nuevos de TikTok", () => {
  it("devuelve cada anuncio con su primer día de entrega", async () => {
    db.rpc.mockResolvedValue({
      data: [
        { ad_id: "1851", ad_name: "UGC 1", campaign_name: "BSO", advertiser_id: "70", advertiser_name: "TikTok CR", primer_dia: "2026-12-09", spend: "14.5", currency: "USD" },
        { ad_id: "", primer_dia: "2026-12-09" },
      ],
      error: null,
    });
    const r = await leerAnunciosNuevosTiktok(1, "2026-11-28", "2026-12-11");
    expect(db.rpc).toHaveBeenCalledWith("tiktok_anuncios_nuevos", { p_store_id: 1, p_from: "2026-11-28", p_to: "2026-12-11" });
    expect(r.estado).toBe("ok");
    expect(r.hasta).toBe("2026-12-10");
    expect(r.anuncios).toEqual([
      expect.objectContaining({ platform: "tiktok", id: "1851", name: "UGC 1", campaign: "BSO", accountName: "TikTok CR", date: "2026-12-09", spend: 14.5, status: "" }),
    ]);
  });

  it("sin la función en la base avisa que falta la migración", async () => {
    db.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await leerAnunciosNuevosTiktok(1, "2026-11-28", "2026-12-11")).toEqual({ estado: "pendiente", hasta: "2026-12-10", anuncios: [] });
  });

  it("una tienda sin datos de TikTok no llama a la función", async () => {
    db.ultimo = { data: [], error: null };
    expect(await leerAnunciosNuevosTiktok(2, "2026-11-28", "2026-12-11")).toEqual({ estado: "sin_datos", hasta: null, anuncios: [] });
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
