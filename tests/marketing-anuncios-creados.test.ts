import { describe, expect, it } from "vitest";
import { anunciosDelDia, contarPorDia, diaEnZona, estadoAnuncio, type AnuncioCreado } from "@/lib/marketing-anuncios-creados";
import { leerAnunciosCreados } from "@/lib/marketing-anuncios-creados-server";

const ad = (id: string, date: string, accountId = "1", createdAt = `${date}T15:00:00.000Z`): AnuncioCreado => ({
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

describe("leerAnunciosCreados (Meta simulado)", () => {
  const env = {
    META_CR_GRAPH_VERSION: "v21.0",
    META_CR_ACCESS_TOKEN: "token-de-prueba",
    META_CR_AD_ACCOUNT_IDS: "111,222",
  };

  it("filtra por fecha de creación en la hora de la tienda y suma el gasto", async () => {
    const urls: string[] = [];
    const fetcher = (async (input: RequestInfo | URL) => {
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
      if (url.pathname.endsWith("/insights")) return json({ data: [{ ad_id: "9", spend: "12.50" }] });
      return json({ id: `act_${cuenta}`, name: "Madre", currency: "USD" });
    }) as typeof fetch;

    const r = await leerAnunciosCreados("mireva-cr", "2026-12-09", "2026-12-10", { fetcher, env });
    expect(r.configured).toBe(true);
    expect(r.anuncios.map((a) => [a.id, a.date, a.spend, a.campaign, a.accountName])).toEqual([["9", "2026-12-10", 12.5, "C1", "Madre"]]);
    expect(r.dias.map((d) => d.total)).toEqual([0, 1]);
    expect(r.noLeidas).toEqual([{ accountId: "222", motivo: "No se pudo leer esta cuenta en Meta." }]);
    // El token va en la cabecera, nunca en la URL.
    expect(urls.some((u) => u.includes("token-de-prueba"))).toBe(false);
    expect(urls.find((u) => u.includes("/ads"))).toContain("updated_since=");
  });

  it("sin configuración de Meta dice qué falta y no llama a nadie", async () => {
    let llamadas = 0;
    const fetcher = (async () => {
      llamadas++;
      return new Response("{}");
    }) as typeof fetch;
    const r = await leerAnunciosCreados("mireva-hn", "2026-12-09", "2026-12-10", { fetcher, env: {} });
    expect(r.configured).toBe(false);
    expect(r.mensaje).toMatch(/META_HN/);
    expect(r.dias).toHaveLength(2);
    expect(llamadas).toBe(0);
  });
});
