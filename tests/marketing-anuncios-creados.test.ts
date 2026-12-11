import { describe, expect, it } from "vitest";
import {
  anunciosDelDia,
  contarPorDia,
  diaEnZona,
  estadoAnuncio,
  estadoParaLista,
  unirConHistorial,
  type AnuncioCreado,
} from "@/lib/marketing-anuncios-creados";
import type { AccionPauta } from "@/lib/marketing-pauta";
import type { PautaDeTienda } from "@/lib/marketing-pauta-server";
import type { TiktokNuevos } from "@/lib/tiktok-anuncios-nuevos";
import { leerAnunciosCreados } from "@/lib/marketing-anuncios-creados-server";

const ad = (id: string, date: string, accountId = "1", createdAt = `${date}T15:00:00.000Z`): AnuncioCreado => ({
  platform: "meta",
  id,
  name: `Anuncio ${id}`,
  accountId,
  accountName: `Cuenta ${accountId}`,
  campaign: "Campaña",
  status: "ACTIVE",
  createdAt,
  date,
  spend: null,
  currency: "USD",
});

describe("contar anuncios creados", () => {
  it("usa el día de la tienda, no el de UTC", () => {
    // 02:30 UTC del 11 es 20:30 del 10 en Costa Rica y Honduras.
    expect(diaEnZona("2026-12-11T02:30:00.000Z", "America/Costa_Rica")).toBe("2026-12-10");
    expect(diaEnZona("2026-12-11T06:30:00.000Z", "America/Tegucigalpa")).toBe("2026-12-11");
    expect(diaEnZona("no", "America/Costa_Rica")).toBeNull();
  });

  it("cuenta por día y por cuenta, con los días sin anuncios en cero", () => {
    const dias = contarPorDia(
      [ad("a", "2026-12-09"), ad("b", "2026-12-09", "2"), ad("c", "2026-12-09", "2"), ad("d", "2026-12-11")],
      ["2026-12-09", "2026-12-10", "2026-12-11"],
    );
    expect(dias[0]).toMatchObject({ meta: 3, tiktok: 0 });
    expect(dias.map((d) => [d.date, d.total])).toEqual([
      ["2026-12-09", 3],
      ["2026-12-10", 0],
      ["2026-12-11", 1],
    ]);
    expect(dias[0].porCuenta).toEqual([
      { accountId: "2", name: "Cuenta 2", count: 2 },
      { accountId: "1", name: "Cuenta 1", count: 1 },
    ]);
  });

  it("lista los anuncios de un día, los más nuevos primero", () => {
    const lista = anunciosDelDia(
      [ad("a", "2026-12-09", "1", "2026-12-09T10:00:00Z"), ad("b", "2026-12-09", "1", "2026-12-09T20:00:00Z"), ad("c", "2026-12-10")],
      "2026-12-09",
    );
    expect(lista.map((a) => a.id)).toEqual(["b", "a"]);
  });

  it("traduce el estado de Meta", () => {
    expect(estadoAnuncio("ACTIVE")).toBe("Activo");
    expect(estadoAnuncio("CAMPAIGN_PAUSED")).toBe("Campaña pausada");
    expect(estadoAnuncio("")).toBe("—");
  });
});

describe("Meta con historial y TikTok", () => {
  it("separa Meta y TikTok en el conteo del día", () => {
    const tiktok: AnuncioCreado = { ...ad("t1", "2026-12-09", "tt"), platform: "tiktok", status: "" };
    const [dia] = contarPorDia([ad("a", "2026-12-09"), tiktok], ["2026-12-09"]);
    expect(dia).toMatchObject({ total: 2, meta: 1, tiktok: 1 });
    expect(estadoParaLista(tiktok)).toBe("Primera entrega");
    expect(estadoParaLista(ad("a", "2026-12-09"))).toBe("Activo");
  });

  it("el que solo está en el historial ya no existe: entra como eliminado", () => {
    const listado = ad("a", "2026-12-09");
    const unidos = unirConHistorial(
      [listado],
      [
        { id: "a", name: "otro nombre", accountId: "1", accountName: "Cuenta 1", campaign: "", createdAt: "2026-12-09T15:00:00.000Z", date: "2026-12-09", currency: "USD", creadoPor: "Ana" },
        { id: "b", name: "Borrado", accountId: "1", accountName: "Cuenta 1", campaign: "C1", createdAt: "2026-12-10T15:00:00.000Z", date: "2026-12-10", currency: "USD", creadoPor: "Ana" },
      ],
    );
    expect(unidos.map((x) => [x.id, x.status, x.name, x.creadoPor])).toEqual([
      ["b", "DELETED", "Borrado", "Ana"],
      ["a", "ACTIVE", "Anuncio a", "Ana"],
    ]);
    expect(estadoAnuncio("DELETED")).toBe("Eliminado");
  });
});

describe("leerAnunciosCreados (Meta simulado)", () => {
  const env = {
    META_CR_GRAPH_VERSION: "v21.0",
    META_CR_ACCESS_TOKEN: "token-de-prueba",
    META_CR_AD_ACCOUNT_IDS: "111,222",
  };
  const creado = (objectId: string, date: string, at: string): AccionPauta => ({
    at,
    date,
    accountId: "111",
    accountName: "Madre",
    actorId: "100",
    actorName: "Ana",
    tipo: "anuncio_creado",
    objectId,
    objectName: `Anuncio ${objectId}`,
    objeto: "anuncio",
    padreId: "777",
  });
  const pautaOk = async (): Promise<PautaDeTienda> => ({
    configured: true,
    timeZone: "America/Costa_Rica",
    cuentas: [{ id: "111", name: "Madre", currency: "USD" }],
    acciones: [
      creado("9", "2026-12-10", "2026-12-10T15:00:00.000Z"),
      // Se creó el 9 y después se eliminó: Meta ya no lo lista.
      creado("5", "2026-12-09", "2026-12-09T16:00:00.000Z"),
    ],
    noLeidas: [],
  });
  const sinTiktok = async (): Promise<TiktokNuevos> => ({ estado: "sin_datos", hasta: null, anuncios: [] });

  const fetcherDe = (urls: string[]) =>
    (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(url.pathname + url.search);
      const cuenta = url.pathname.match(/act_(\d+)/)?.[1];
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (cuenta === "222") return new Response("{}", { status: 500 });
      if (url.pathname.endsWith("/ads"))
        return json({
          data: [
            { id: "9", name: "Nuevo", created_time: "2026-12-10T09:00:00-0600", effective_status: "ACTIVE", campaign: { name: "C1" } },
            // 23:30 del 08 en Costa Rica: fuera del rango aunque en UTC sea el 09.
            { id: "8", name: "Viejo", created_time: "2026-12-08T23:30:00-0600", effective_status: "PAUSED" },
          ],
        });
      if (url.pathname.endsWith("/campaigns")) return json({ data: [{ id: "888", name: "Campaña borrada no, esta sigue" }] });
      if (url.pathname.endsWith("/adsets")) return json({ data: [{ id: "777", campaign_id: "888" }] });
      if (url.pathname.endsWith("/insights")) return json({ data: [{ ad_id: "9", spend: "12.50" }] });
      return json({ id: `act_${cuenta}`, name: "Madre", currency: "USD" });
    }) as typeof fetch;

  it("cuenta también los anuncios eliminados, con el historial", async () => {
    const urls: string[] = [];
    const r = await leerAnunciosCreados("mireva-cr", "2026-12-09", "2026-12-10", {
      fetcher: fetcherDe(urls),
      env,
      pauta: pautaOk,
      tiktok: sinTiktok,
    });
    expect(r.historial).toBe("ok");
    expect(r.anuncios.map((a) => [a.id, a.date, a.status, a.spend, a.campaign, a.creadoPor])).toEqual([
      ["9", "2026-12-10", "ACTIVE", 12.5, "C1", "Ana"],
      // El eliminado: nombre y campaña salen del historial; su gasto no se sabe (no es cero).
      ["5", "2026-12-09", "DELETED", null, "Campaña borrada no, esta sigue", "Ana"],
    ]);
    expect(r.dias.map((d) => [d.date, d.meta, d.tiktok])).toEqual([
      ["2026-12-09", 1, 0],
      ["2026-12-10", 1, 0],
    ]);
    expect(r.noLeidas).toEqual([{ accountId: "222", motivo: "No se pudo leer esta cuenta en Meta." }]);
    expect(r.tiktok).toEqual({ estado: "sin_datos", hasta: null });
    // El token va en la cabecera, nunca en la URL.
    expect(urls.some((u) => u.includes("token-de-prueba"))).toBe(false);
  });

  it("si el historial falla, cuenta los que siguen existiendo y lo dice", async () => {
    const r = await leerAnunciosCreados("mireva-cr", "2026-12-09", "2026-12-10", {
      fetcher: fetcherDe([]),
      env,
      pauta: async () => {
        throw new Error("Meta 500");
      },
      tiktok: sinTiktok,
    });
    expect(r.historial).toBe("sin_historial");
    expect(r.anuncios.map((a) => a.id)).toEqual(["9"]);
  });

  it("suma los anuncios nuevos de TikTok y avisa si falta la migración", async () => {
    const tt: AnuncioCreado = {
      platform: "tiktok",
      id: "t1",
      name: "TT 1",
      accountId: "70",
      accountName: "TikTok CR",
      campaign: "C TT",
      status: "",
      createdAt: "2026-12-09T12:00:00.000Z",
      date: "2026-12-09",
      spend: 3,
      currency: "USD",
    };
    const con = await leerAnunciosCreados("mireva-cr", "2026-12-09", "2026-12-10", {
      fetcher: fetcherDe([]),
      env,
      pauta: pautaOk,
      tiktok: async () => ({ estado: "ok", hasta: "2026-12-10", anuncios: [tt] }),
    });
    expect(con.tiktok).toEqual({ estado: "ok", hasta: "2026-12-10" });
    expect(con.dias[0]).toMatchObject({ date: "2026-12-09", meta: 1, tiktok: 1, total: 2 });

    const pendiente = await leerAnunciosCreados("mireva-cr", "2026-12-09", "2026-12-10", {
      fetcher: fetcherDe([]),
      env,
      pauta: pautaOk,
      tiktok: async () => ({ estado: "pendiente", hasta: "2026-12-10", anuncios: [] }),
    });
    expect(pendiente.tiktok.estado).toBe("pendiente");
    expect(pendiente.dias[0]).toMatchObject({ meta: 1, tiktok: 0 });
  });

  it("sin Meta configurado igual muestra TikTok", async () => {
    let llamadas = 0;
    const fetcher = (async () => {
      llamadas++;
      return new Response("{}");
    }) as typeof fetch;
    const r = await leerAnunciosCreados("mireva-hn", "2026-12-09", "2026-12-10", { fetcher, env: {}, tiktok: sinTiktok });
    expect(r.configured).toBe(false);
    expect(r.mensaje).toMatch(/META_HN/);
    expect(r.dias).toHaveLength(2);
    expect(llamadas).toBe(0);
  });
});
