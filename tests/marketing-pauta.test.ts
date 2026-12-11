import { describe, expect, it } from "vitest";
import {
  accionesDe,
  clasificarEvento,
  diasEntre,
  extraDeEvento,
  objetoDeEvento,
  padreDeEvento,
  rangoDeHistorial,
  resumirPorPersona,
  type AccionPauta,
} from "@/lib/marketing-pauta";
import { esPersona, leerPautaDeTienda } from "@/lib/marketing-pauta-server";

const estado = (antes: string, despues: string) => ({ old_value: antes, new_value: despues });

describe("clasificarEvento", () => {
  it("reconoce lo que se crea", () => {
    expect(clasificarEvento("create_ad")).toBe("anuncio_creado");
    expect(clasificarEvento("create_ad_set")).toBe("conjunto_creado");
    expect(clasificarEvento("create_campaign_legacy")).toBe("conjunto_creado");
    expect(clasificarEvento("create_campaign_group")).toBe("campana_creada");
  });

  it("presupuesto, puja y otras ediciones", () => {
    expect(clasificarEvento("update_campaign_budget")).toBe("presupuesto");
    expect(clasificarEvento("update_ad_set_budget")).toBe("presupuesto");
    expect(clasificarEvento("update_campaign_group_spend_cap")).toBe("presupuesto");
    expect(clasificarEvento("update_ad_set_bidding")).toBe("puja");
    expect(clasificarEvento("update_ad_bid_info")).toBe("puja");
    expect(clasificarEvento("update_ad_creative")).toBe("edicion");
    expect(clasificarEvento("update_ad_set_target_spec")).toBe("edicion");
    expect(clasificarEvento("update_campaign_name")).toBe("edicion");
  });

  it("pausar, activar y eliminar cuentan; los pasos de revisión no", () => {
    expect(clasificarEvento("update_ad_run_status", estado("Active", "Inactive"))).toBe("pausado");
    expect(clasificarEvento("update_campaign_run_status", estado("Active", "Paused"))).toBe("pausado");
    expect(clasificarEvento("update_ad_run_status", estado("Inactive", "Active"))).toBe("activado");
    expect(clasificarEvento("update_ad_run_status", estado("Inactive", "Pending Review"))).toBe("activado");
    expect(clasificarEvento("update_ad_run_status", estado("Active", "Deleted"))).toBe("eliminado");
    expect(clasificarEvento("update_ad_set_run_status", estado("Active", "Archived"))).toBe("eliminado");
    // Lo que le pasa solo a un anuncio recién creado o editado.
    expect(clasificarEvento("update_ad_run_status", estado("Pending Process", "Pending Review"))).toBeNull();
    expect(clasificarEvento("update_ad_run_status", estado("Pending Review", "Active"))).toBeNull();
    expect(clasificarEvento("update_ad_run_status", estado("Not Approved", "Pending Process"))).toBeNull();
    expect(clasificarEvento("update_ad_run_status_to_be_set_after_review", estado("Active", "Inactive"))).toBeNull();
  });

  it("si solo vienen los códigos, usa los códigos", () => {
    expect(clasificarEvento("update_ad_run_status", { run_status: { old_value: 1, new_value: 2 } })).toBe("pausado");
    expect(clasificarEvento("update_ad_run_status", { run_status: { old_value: 2, new_value: 1 } })).toBe("activado");
    expect(clasificarEvento("update_ad_run_status", { run_status: { old_value: 1, new_value: 3 } })).toBe("eliminado");
    expect(clasificarEvento("update_ad_run_status", { run_status: { old_value: 17, new_value: 9 } })).toBeNull();
  });

  it("lo que no es del equipo no cuenta", () => {
    expect(clasificarEvento("ad_account_billing_charge")).toBeNull();
    expect(clasificarEvento("first_delivery_event")).toBeNull();
    expect(clasificarEvento("ad_review_approved")).toBeNull();
    expect(clasificarEvento("")).toBeNull();
  });
});

describe("detalles del evento", () => {
  it("lee extra_data como texto o como objeto", () => {
    expect(extraDeEvento('{"new_value":"Active"}')).toEqual({ new_value: "Active" });
    expect(extraDeEvento({ a: 1 })).toEqual({ a: 1 });
    expect(extraDeEvento("no es json")).toEqual({});
  });

  it("nombra el objeto con los tipos viejos de Graph", () => {
    expect(objetoDeEvento("CAMPAIGN_GROUP", "update_campaign_budget")).toBe("campaña");
    expect(objetoDeEvento("CAMPAIGN", "update_ad_set_budget")).toBe("conjunto");
    expect(objetoDeEvento("ADGROUP", "create_ad")).toBe("anuncio");
    expect(objetoDeEvento("", "update_ad_set_bidding")).toBe("conjunto");
    expect(objetoDeEvento("", "create_ad")).toBe("anuncio");
  });

  it("saca la campaña o conjunto padre", () => {
    expect(padreDeEvento({ campaign_id: { mutation_input: "120251938621840005", new: "120251938621840005" } })).toBe(
      "120251938621840005",
    );
    expect(padreDeEvento({ campaign_id: "120251873694650005" })).toBe("120251873694650005");
    expect(padreDeEvento({})).toBeNull();
  });
});

const accion = (actorId: string, date: string, tipo: AccionPauta["tipo"], hora = "15:00"): AccionPauta => ({
  at: `${date}T${hora}:00.000Z`,
  date,
  accountId: "1",
  accountName: "Cuenta 1",
  actorId,
  actorName: actorId === "10" ? "Ana" : "Beto",
  tipo,
  objectId: `${actorId}-${date}-${tipo}-${hora}`,
  objectName: "Objeto",
  objeto: "anuncio",
  padreId: null,
});

describe("resumen por persona", () => {
  const dias = ["2026-12-09", "2026-12-10", "2026-12-11"];
  const acciones = [
    accion("10", "2026-12-09", "anuncio_creado", "14:00"),
    accion("10", "2026-12-09", "anuncio_creado", "14:05"),
    accion("10", "2026-12-09", "presupuesto", "20:30"),
    accion("10", "2026-12-11", "pausado"),
    accion("20", "2026-12-10", "eliminado"),
    accion("20", "2026-12-01", "anuncio_creado"), // fuera del rango
  ];

  it("cuenta por tipo, por día y los días con actividad; ordena por quien más hizo", () => {
    const [ana, beto] = resumirPorPersona(acciones, dias);
    expect(ana).toMatchObject({ nombre: "Ana", total: 4, diasActivos: 2 });
    expect(ana.porTipo).toMatchObject({ anuncio_creado: 2, presupuesto: 1, pausado: 1, eliminado: 0 });
    expect(ana.dias.map((d) => d.total)).toEqual([3, 0, 1]);
    expect(ana.dias[0]).toMatchObject({ primera: "2026-12-09T14:00:00.000Z", ultima: "2026-12-09T20:30:00.000Z" });
    expect(ana.dias[1]).toMatchObject({ primera: null, ultima: null });
    expect(beto).toMatchObject({ nombre: "Beto", total: 1, diasActivos: 1 });
  });

  it("quien no hizo nada en el rango no aparece", () => {
    expect(resumirPorPersona([accion("30", "2026-11-01", "edicion")], dias)).toEqual([]);
  });

  it("detalle de una persona en un día, lo más reciente primero", () => {
    expect(accionesDe(acciones, "10", "2026-12-09").map((a) => a.tipo)).toEqual(["presupuesto", "anuncio_creado", "anuncio_creado"]);
  });

  it("recorta a los últimos 31 días", () => {
    expect(rangoDeHistorial("2026-12-01", "2026-12-11")).toEqual({ from: "2026-12-01", to: "2026-12-11", recortado: false });
    expect(rangoDeHistorial("2026-09-01", "2026-12-11")).toEqual({ from: "2026-11-11", to: "2026-12-11", recortado: true });
    expect(diasEntre("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("Meta y el sistema no son personas", () => {
    expect(esPersona({ actorId: "0", actorName: "Meta" })).toBe(false);
    expect(esPersona({ actorId: "", actorName: "" })).toBe(false);
    expect(esPersona({ actorId: "100", actorName: "Ana" })).toBe(true);
  });
});

describe("leerPautaDeTienda (Meta simulado)", () => {
  const env = { META_HN_GRAPH_VERSION: "v21.0", META_HN_ACCESS_TOKEN: "token-de-prueba", META_HN_AD_ACCOUNT_IDS: "111,222" };

  it("pagina el historial, clasifica y corta por el día de la tienda", async () => {
    const urls: string[] = [];
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(url.pathname + url.search);
      const cuenta = url.pathname.match(/act_(\d+)/)?.[1];
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (cuenta === "222") return new Response("{}", { status: 500 });
      if (!url.pathname.endsWith("/activities")) return json({ id: `act_${cuenta}`, name: "Franks 3-3", currency: "USD" });
      if (!url.searchParams.get("after"))
        return json({
          data: [
            { event_time: "2026-12-11T10:41:00-0600", event_type: "create_ad", object_id: "9", object_name: "CBO_1112_ED 1", object_type: "ADGROUP", actor_id: "100", actor_name: "Ana", extra_data: '{"campaign_id":{"new":"555555"}}' },
            { event_time: "2026-12-11T10:44:00-0600", event_type: "update_ad_run_status", object_id: "9", actor_id: "100", actor_name: "Ana", extra_data: '{"old_value":"Pending Process","new_value":"Pending Review"}' },
            { event_time: "2026-12-11T10:50:00-0600", event_type: "update_ad_run_status", object_id: "9", actor_id: "0", actor_name: "Meta", extra_data: '{"old_value":"Pending Review","new_value":"Active"}' },
          ],
          paging: { next: "x", cursors: { after: "c1" } },
        });
      return json({
        data: [
          { event_time: "2026-12-10T15:00:00-0600", event_type: "update_campaign_budget", object_id: "555555", object_name: "CBO", object_type: "CAMPAIGN_GROUP", actor_id: "100", actor_name: "Ana", extra_data: {} },
          // 23:30 del 08 en Honduras: fuera del rango aunque en UTC sea el 09.
          { event_time: "2026-12-08T23:30:00-0600", event_type: "create_ad", object_id: "8", actor_id: "100", actor_name: "Ana", extra_data: {} },
        ],
      });
    }) as typeof fetch;

    const r = await leerPautaDeTienda("mireva-hn", "2026-12-09", "2026-12-11", { fetcher, env });
    expect(r.configured).toBe(true);
    expect(r.cuentas).toEqual([{ id: "111", name: "Franks 3-3", currency: "USD" }]);
    expect(r.acciones.map((a) => [a.tipo, a.date, a.objectId, a.actorName, a.objeto, a.padreId])).toEqual([
      ["anuncio_creado", "2026-12-11", "9", "Ana", "anuncio", "555555"],
      ["presupuesto", "2026-12-10", "555555", "Ana", "campaña", null],
    ]);
    expect(r.noLeidas).toEqual([{ accountId: "222", motivo: "No se pudo leer el historial de esta cuenta en Meta." }]);
    expect(urls.some((u) => u.includes("token-de-prueba"))).toBe(false);
    expect(urls.filter((u) => u.includes("/act_111/activities"))).toHaveLength(2);
  });

  it("sin configuración de Meta no llama a nadie", async () => {
    let llamadas = 0;
    const fetcher = (async () => {
      llamadas++;
      return new Response("{}");
    }) as typeof fetch;
    const r = await leerPautaDeTienda("mireva-sv", "2026-12-09", "2026-12-11", { fetcher, env: {} });
    expect(r.configured).toBe(false);
    expect(r.mensaje).toMatch(/META_SV/);
    expect(llamadas).toBe(0);
  });
});
