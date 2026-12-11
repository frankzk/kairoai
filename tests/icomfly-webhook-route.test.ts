import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const servidor = vi.hoisted(() => ({
  anotarErrorDeAviso: vi.fn(async () => undefined),
  limpiarAvisosViejos: vi.fn(async () => undefined),
  pasadaRapidaDeTienda: vi.fn(async () => ({ hecho: "sincronizado", nuevos: 1, repartido: true })),
  registrarAviso: vi.fn(async () => "nuevo"),
}));
vi.mock("@/lib/icomfly-webhook-server", () => servidor);
vi.mock("@/lib/icomfly", () => ({
  listConfiguredIcomflyStoreContexts: () => [
    { store: { id: 1, code: "mireva-cr" }, externalStoreId: 11 },
    { store: { id: 2, code: "mireva-hn" }, externalStoreId: 22 },
  ],
}));
// La tarea de después de responder corre en el acto, para poder comprobarla.
const tareas: Array<Promise<unknown>> = [];
vi.mock("@/lib/segundo-plano", () => ({
  enSegundoPlano: (_nombre: string, tarea: () => Promise<unknown>) => {
    tareas.push(tarea());
  },
}));

import { POST } from "@/app/api/icomfly/webhook/route";

const SECRETO = "whsec_cr";
const cuerpo = JSON.stringify({ event: "message_received", id: "evt_77" });
const firma = (texto: string, secreto = SECRETO) => createHmac("sha256", secreto).update(texto).digest("hex");
const pedir = (store: string, body: string, signature?: string) =>
  POST(
    new NextRequest(`http://x/api/icomfly/webhook?store=${store}`, {
      method: "POST",
      body,
      headers: signature ? { "x-icomfly-signature": signature } : {},
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  tareas.length = 0;
  process.env.ICOMFLY_WEBHOOK_SECRET_CR = SECRETO;
  delete process.env.ICOMFLY_WEBHOOK_SECRET_HN;
});

describe("POST /api/icomfly/webhook", () => {
  it("con firma válida anota el aviso y hace la pasada rápida de esa tienda", async () => {
    const res = await pedir("mireva-cr", cuerpo, firma(cuerpo));
    expect(res.status).toBe(200);
    await Promise.all(tareas);
    expect(servidor.registrarAviso).toHaveBeenCalledWith(1, "message_received", "evt_77");
    expect(servidor.pasadaRapidaDeTienda).toHaveBeenCalledWith({ id: 1, code: "mireva-cr" }, 11, expect.any(Number));
  });

  it("rechaza sin firma o con la firma de otra clave, sin tocar nada", async () => {
    expect((await pedir("mireva-cr", cuerpo)).status).toBe(401);
    expect((await pedir("mireva-cr", cuerpo, firma(cuerpo, "otra"))).status).toBe(401);
    expect(servidor.registrarAviso).not.toHaveBeenCalled();
    expect(servidor.pasadaRapidaDeTienda).not.toHaveBeenCalled();
  });

  it("una tienda sin clave no acepta avisos, aunque vengan firmados con la de otra", async () => {
    const res = await pedir("mireva-hn", cuerpo, firma(cuerpo));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "webhook sin configurar" });
    expect(servidor.pasadaRapidaDeTienda).not.toHaveBeenCalled();
  });

  it("tienda desconocida: 404", async () => {
    expect((await pedir("mireva-xx", cuerpo, firma(cuerpo))).status).toBe(404);
  });

  it("un reintento del mismo aviso no vuelve a sincronizar", async () => {
    servidor.registrarAviso.mockResolvedValueOnce("repetido");
    const res = await pedir("mireva-cr", cuerpo, firma(cuerpo));
    expect(await res.json()).toEqual({ ok: true, repetido: true });
    expect(servidor.pasadaRapidaDeTienda).not.toHaveBeenCalled();
  });

  it("si la pasada falla, responde igual y deja el error anotado en el aviso", async () => {
    servidor.pasadaRapidaDeTienda.mockRejectedValueOnce(new Error("iComfly 500"));
    const res = await pedir("mireva-cr", cuerpo, firma(cuerpo));
    expect(res.status).toBe(200);
    await Promise.all(tareas);
    expect(servidor.anotarErrorDeAviso).toHaveBeenCalledWith(1, "evt_77", "iComfly 500");
  });
});
