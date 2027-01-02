// Las reglas de surf scaling, las métricas que se guardan de Meta y el historial.
// Son cuentas que deciden cuánto se gasta: cada umbral se fija aquí.
import { describe, expect, it } from "vitest";
import {
  baseSiguiente,
  curvaDeGasto,
  decidirSurf,
  gastoEsperado,
  REGLAS_DE_FABRICA as R,
  reglasDe,
  validarReglas,
  type EntradaSurf,
} from "../lib/marketing-surf";
import {
  aprendizajeDe,
  cuadrar,
  inicioDelDia,
  isoConZona,
  metricasDelDia,
  metricasDeFila,
  momentoEn,
  revisionDe,
  salidaMeta,
  sumarMetricas,
  tasasDeVideo,
} from "../lib/marketing-meta-metricas";
import { basesDelCierre, cambiosDeActividad, filasDeInsights, fotoDeLaHora, usoDeCabeceras } from "../lib/marketing-meta-sync";
import { deClave, deMeta, dePantalla, subidasPorObjeto, unirHistorial } from "../lib/marketing-historial";
import type { CambioClave, ObjetoMeta } from "../lib/marketing-surf-db";

const buena: EntradaSurf = {
  activa: true, cpa_3d: 7, pedidos_3d: 12, en_aprendizaje: false, dias_desde_lanzamiento: 10, hora: 12,
  gasto_hoy: 13, pedidos_hoy: 2, presupuesto: 20, base: 20, subidas_hoy: 0, cpa_ayer: 9, pedidos_ayer: 6, base_cambiada_hoy: false,
};
const decide = (c: Partial<EntradaSurf> = {}) => decidirSurf({ ...buena, ...c }, R);

describe("reglas de surf scaling", () => {
  it("sube 20 % con CPA de hoy ≤ 7, 2 pedidos y 60 % gastado", () => {
    expect(decide()).toMatchObject({ apta: true, accion: "subir", presupuesto_sugerido_usd: 24, cpa_hoy_usd: 6.5, porcentaje_gastado: 65 });
    expect(decide({ gasto_hoy: 11.9 }).accion).toBe("mantener"); // 59,5 %
    expect(decide({ pedidos_hoy: 1, gasto_hoy: 6 }).accion).toBe("mantener");
    expect(decide({ gasto_hoy: 14.02 }).accion).toBe("mantener"); // CPA 7,01
  });

  it("solo entre las 9 y las 18, tres veces al día y hasta el doble de la base", () => {
    expect(decide({ hora: 8 }).accion).toBe("mantener");
    expect(decide({ hora: 17 }).accion).toBe("subir");
    expect(decide({ hora: 18 }).accion).toBe("mantener");
    expect(decide({ subidas_hoy: 3 }).accion).toBe("mantener");
    expect(decide({ subidas_hoy: null }).accion).toBe("sin_datos");
    expect(decide({ presupuesto: 36, gasto_hoy: 27, pedidos_hoy: 4 }).presupuesto_sugerido_usd).toBe(40);
    expect(decide({ presupuesto: 40, gasto_hoy: 27, pedidos_hoy: 4 }).accion).toBe("mantener");
  });

  it("no es apta con CPA de 3 días sobre 8,50, menos de 5 pedidos, en aprendizaje o recién creada", () => {
    for (const c of [{ cpa_3d: 8.51 }, { pedidos_3d: 4 }, { en_aprendizaje: true }, { dias_desde_lanzamiento: 2 }, { activa: false }])
      expect(decide(c)).toMatchObject({ apta: false, accion: "no_apta", presupuesto_sugerido_usd: null });
    expect(decide({ cpa_3d: 8.5, pedidos_3d: 5, dias_desde_lanzamiento: 3 }).accion).toBe("subir");
  });

  it("vuelve a la base con CPA sobre 11, o 17 dólares sin pedidos, aunque ya no sea apta", () => {
    expect(decide({ presupuesto: 24, gasto_hoy: 23, pedidos_hoy: 2 })).toMatchObject({ accion: "volver_a_base", presupuesto_sugerido_usd: 20 });
    expect(decide({ presupuesto: 24, gasto_hoy: 17, pedidos_hoy: 0, cpa_3d: 12 })).toMatchObject({ apta: false, accion: "volver_a_base" });
    expect(decide({ presupuesto: 24, gasto_hoy: 16.9, pedidos_hoy: 0 }).accion).not.toBe("volver_a_base");
    // Ya está en su base: no hay a dónde volver.
    expect(decide({ gasto_hoy: 23, pedidos_hoy: 2 }).accion).toBe("mantener");
    // Empezó otro día con el presupuesto subido.
    expect(decide({ presupuesto: 24, hora: 0, gasto_hoy: 0, pedidos_hoy: 0 }).accion).toBe("volver_a_base");
  });

  it("un dato que falta se dice: no se sube ni se descarta", () => {
    for (const c of [{ cpa_3d: null }, { pedidos_3d: null }, { dias_desde_lanzamiento: null }, { gasto_hoy: null }, { presupuesto: null }])
      expect(decide(c).accion).toBe("sin_datos");
  });

  it("si ayer cerró bien, la base de hoy sube 20 %, una sola vez", () => {
    expect(baseSiguiente({ base: 20, cpa_ayer: 8.5, pedidos_ayer: 5, base_cambiada_hoy: false }, R)).toBe(24);
    expect(baseSiguiente({ base: 20, cpa_ayer: 8.51, pedidos_ayer: 5, base_cambiada_hoy: false }, R)).toBeNull();
    expect(baseSiguiente({ base: 20, cpa_ayer: 8, pedidos_ayer: 4, base_cambiada_hoy: false }, R)).toBeNull();
    expect(baseSiguiente({ base: 24, cpa_ayer: 8, pedidos_ayer: 9, base_cambiada_hoy: true }, R)).toBeNull();
  });

  it("los umbrales de cada tienda se validan y no se contradicen", () => {
    expect(reglasDe({ subir_pct: 30, otra: 1, hora_desde: 99 })).toEqual({ ...R, subir_pct: 30 });
    expect(validarReglas(R, { subir_pct: 25 })).toEqual({ reglas: { ...R, subir_pct: 25 } });
    expect(validarReglas(R, { subir_pct: "25" })).toHaveProperty("error");
    expect(validarReglas(R, { nada: 1 })).toHaveProperty("error");
    expect(validarReglas(R, { subir_si_cpa_hoy_hasta_usd: 9 })).toHaveProperty("error");
    expect(validarReglas(R, { hora_desde: 18 })).toHaveProperty("error");
  });

  it("el ritmo esperado sigue la curva de los días anteriores", () => {
    const parejo = curvaDeGasto([Array(24).fill(1), Array(24).fill(1)]);
    expect(gastoEsperado(parejo, 24, 11, 59)).toBeCloseTo(12);
    expect(gastoEsperado(parejo, 24, 11, 29)).toBeCloseTo(11.5);
    expect(gastoEsperado(parejo, 24, 0, 59)).toBeCloseTo(1);
    expect(curvaDeGasto([Array(24).fill(0)])).toBeNull();
    expect(gastoEsperado(null, 24, 3)).toBeNull();
  });
});

const insight = (c: Record<string, unknown> = {}) => ({
  campaign_id: "9", date_start: "2027-01-02", date_stop: "2027-01-02", spend: "5.00", impressions: "1000", clicks: "40", inline_link_clicks: "20",
  outbound_clicks: [{ action_type: "outbound_click", value: "15" }],
  actions: [
    { action_type: "omni_landing_page_view", value: "12" }, { action_type: "landing_page_view", value: "12" },
    { action_type: "omni_initiated_checkout", value: "4" }, { action_type: "omni_purchase", value: "2" },
    { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "3" }, { action_type: "video_view", value: "300" },
  ],
  action_values: [{ action_type: "omni_purchase", value: "60" }],
  ...c,
});

describe("métricas de Meta", () => {
  it("no cuenta dos veces la misma acción, y lo que Meta omite es 0", () => {
    expect(metricasDeFila(insight())).toMatchObject({ spend: 5, landing_page_view: 12, initiate_checkout: 4, purchase: 2, purchase_value: 60, messaging_started: 3, add_to_cart: 0, video_3s_views: 300 });
    expect(() => metricasDeFila({ impressions: "3" })).toThrow(/gasto/);
  });

  it("las tasas salen de las sumas; el alcance nunca se suma", () => {
    const dia = metricasDelDia(insight({ reach: "800", frequency: "1.25", video_play_actions: [{ value: "500" }], video_thruplay_watched_actions: [{ value: "60" }] }));
    expect(salidaMeta(sumarMetricas([dia]), (n) => n)).toMatchObject({ alcance: 800, frecuencia: 1.25, cpm: 5, ctr: 4, cpc: 0.13, ctr_enlace: 2, cpc_enlace: 0.25 });
    expect(tasasDeVideo(dia)).toEqual({ hook_rate: 30, hold_rate: 20 });
    expect(salidaMeta(sumarMetricas([dia, dia]), (n) => n)).toMatchObject({ impresiones: 2000, alcance: null, frecuencia: null, cpm: 5 });
    // Sin fila no hay dato: null, nunca 0. Sin tasa de cambio, las cifras en dólares tampoco.
    expect(Object.values(salidaMeta(sumarMetricas([]), (n) => n)).every((v) => v === null)).toBe(true);
    expect(salidaMeta(dia, () => null)).toMatchObject({ cpm: null, impresiones: 1000 });
    expect(tasasDeVideo(metricasDelDia(insight({ actions: [] })))).toEqual({ hook_rate: null, hold_rate: null });
  });

  it("pasa cada fila a su hora y su objeto; algo raro no se guarda", () => {
    const q = { store_id: 2, account_id: "1", nivel: "campaign" as const, porHora: true, synced_at: "x" };
    const hora = "hourly_stats_aggregated_by_advertiser_time_zone";
    expect(filasDeInsights([insight({ [hora]: "09:00:00 - 09:59:59" })], q)).toMatchObject([{ object_id: "9", date: "2027-01-02", hour: 9, spend: 5 }]);
    expect(() => filasDeInsights([insight()], q)).toThrow(/hora/);
    expect(() => filasDeInsights([insight({ [hora]: "09:00:00 - 09:59:59" }), insight({ [hora]: "09:00:00 - 09:59:59" })], q)).toThrow(/dos veces/);
    // Una ventana de 7 días se guarda con su último día.
    expect(filasDeInsights([insight({ date_start: "2026-12-27" })], { ...q, porHora: false, dias: 7 })).toMatchObject([{ date: "2027-01-02", dias: 7 }]);
  });

  it("compara la suma por hora con el día", () => {
    expect(cuadrar([{ date: "d", spend: 4 }, { date: "d", spend: 5.95 }], [{ date: "d", spend: 10 }])).toEqual({ d: { horas: 9.95, diario: 10, dif_pct: -0.5 } });
  });

  it("las horas son de la zona de la cuenta", () => {
    expect(momentoEn("America/Mexico_City", new Date("2027-01-02T05:59:00Z"))).toEqual({ fecha: "2027-01-01", hora: 23, minuto: 59 });
    expect(isoConZona("2027-01-02T16:15:00Z", "America/Mexico_City")).toBe("2027-01-02T10:15:00-06:00");
    expect(inicioDelDia("2027-01-02", "America/Mexico_City").toISOString()).toBe("2027-01-02T06:00:00.000Z");
    expect(inicioDelDia("2026-07-01", "America/New_York").toISOString()).toBe("2026-07-01T04:00:00.000Z");
    expect(isoConZona(null, "UTC")).toBeNull();
  });

  it("aprendizaje y revisión", () => {
    expect(aprendizajeDe(["SUCCESS", "LEARNING", null])).toEqual({ en_aprendizaje: true, aprendizaje_meta: "En aprendizaje" });
    expect(aprendizajeDe(["FAIL"]).en_aprendizaje).toBe(false);
    expect(aprendizajeDe([null])).toEqual({ en_aprendizaje: null, aprendizaje_meta: null });
    expect(revisionDe("DISAPPROVED", "x")).toBe("rechazado");
    expect(revisionDe("PENDING_REVIEW", null)).toBe("en_revision");
  });

  it("lee el uso del cupo de las cabeceras de Meta", () => {
    const h = new Headers({ "x-fb-ads-insights-throttle": '{"app_id_util_pct":12,"acc_id_util_pct":80}', "x-business-use-case-usage": '{"1":[{"call_count":91,"total_cputime":3,"total_time":4}]}' });
    expect(usoDeCabeceras(h)).toBe(91);
    expect(usoDeCabeceras(new Headers({ "x-fb-ads-insights-throttle": "no" }))).toBe(0);
  });
});

const objeto = (c: Partial<ObjetoMeta> = {}): ObjetoMeta => ({
  level: "campaign", object_id: "9", store_id: 2, account_id: "1", campaign_id: "9", adset_id: null, nombre: "A", configured_status: "ACTIVE", effective_status: "ACTIVE",
  daily_budget: 2000, lifetime_budget: null, tipo_presupuesto: "CBO", bid_strategy: null, learning_stage: null, estado_revision: null, motivo_rechazo: null, creado_en: null, synced_at: "t", ...c,
});

describe("foto y cierre", () => {
  it("la foto guarda lo activo y lo que cambió", () => {
    const pausada = objeto({ object_id: "8", effective_status: "PAUSED" });
    const igual = objeto({ object_id: "7", effective_status: "PAUSED" });
    const r = fotoDeLaHora([objeto(), pausada, igual], [objeto({ object_id: "8" }), igual], { fecha: "2027-01-02", hora: 5 });
    expect(r.map((x) => x.object_id)).toEqual(["9", "8"]);
  });

  it("el cierre fija la base de lo que no la tiene, sin tocar lo manual ni lo movido", () => {
    const base = { level: "campaign" as const, store_id: 2, account_id: "1", moneda: "USD", por: "", motivo: null, updated_at: "" };
    const lista = [objeto(), objeto({ object_id: "8" }), objeto({ object_id: "7" }), objeto({ object_id: "6" }), objeto({ object_id: "5", tipo_presupuesto: "ABO", daily_budget: null }), objeto({ object_id: "4", level: "adset", tipo_presupuesto: "ABO" })];
    const r = basesDelCierre(lista, [{ ...base, object_id: "8", daily_budget: 1500, origen: "manual" }, { ...base, object_id: "7", daily_budget: 1500, origen: "cierre" }], new Set(["6"]), "USD");
    expect(r.map((b) => [b.level, b.object_id, b.daily_budget, b.origen])).toEqual([["campaign", "9", 2000, "cierre"], ["campaign", "7", 2000, "cierre"], ["adset", "4", 2000, "cierre"]]);
  });
});

describe("historial de cambios", () => {
  const quien = { store_id: 2, account_id: "1" };
  const evento = (c: Record<string, unknown>) => ({ event_time: "2027-01-02T16:00:00+0000", object_id: "9", object_name: "A", object_type: "CAMPAIGN", actor_id: "5", actor_name: "Persona A", ...c });
  const presupuesto = evento({
    event_type: "update_campaign_budget",
    extra_data: JSON.stringify({ old_value: { type: "payment_amount", currency: "USD", old_value: 2000 }, new_value: { type: "payment_amount", currency: "USD", new_value: 2400 }, type: "composite_data" }),
  });
  const clave = (c: Partial<CambioClave> = {}): CambioClave => ({
    id: 1, created_at: "2027-01-02T15:59:30Z", autor: "mcp-3:Grok", tool_name: "marketing_ads_actualizar_presupuesto", meta_account_id: "1", resource_type: "campaign", resource_id: "9",
    before_json: { daily_budget: 2000, moneda: "USD", nombre: "A" }, after_json: { daily_budget: 2400, moneda: "USD", nombre: "A" }, ok: true, motivo: "CPA 6,50", ...c,
  });

  it("lee de Meta el monto de antes y de después, y quién", () => {
    const r = deMeta(cambiosDeActividad([presupuesto, evento({ event_type: "update_ad_creative" })], quien));
    expect(r).toMatchObject([{ tipo: "presupuesto", antes: 20, despues: 24, moneda: "USD", quien: "Persona A", desde: "meta" }]);
  });

  it("une el paso por «Pending Process» que hace Meta en cada edición", () => {
    const estado = (min: string, antes: string, despues: string) => evento({ event_type: "update_ad_set_run_status", object_type: "ADGROUP", event_time: `2027-01-02T16:${min}:00+0000`, extra_data: JSON.stringify({ old_value: antes, new_value: despues }) });
    const meta = (l: unknown[]) => deMeta(cambiosDeActividad(l, quien));
    expect(meta([estado("00", "Active", "Pending Process"), estado("01", "Pending Process", "Active")])).toEqual([]);
    expect(meta([estado("00", "Inactive", "Pending Process"), estado("01", "Pending Process", "Active")])).toMatchObject([{ antes: "PAUSED", despues: "ACTIVE" }]);
  });

  it("lo mismo hecho por una clave y visto en Meta sale una vez, con su motivo", () => {
    const r = unirHistorial([clave()].flatMap(deClave), deMeta(cambiosDeActividad([presupuesto], quien)));
    expect(r).toMatchObject([{ antes: 20, despues: 24, quien: "Clave «Grok»", desde: "conector", motivo: "CPA 6,50", resultado: true }]);
    // Kairo no supo el final, pero Meta lo registró.
    expect(unirHistorial([clave({ ok: null })].flatMap(deClave), deMeta(cambiosDeActividad([presupuesto], quien)))[0].resultado).toBe(true);
    // Un rechazo no se confunde con el cambio que sí hizo una persona.
    expect(unirHistorial([clave({ ok: false })].flatMap(deClave), deMeta(cambiosDeActividad([presupuesto], quien)))).toHaveLength(2);
  });

  it("la base fijada sale aparte, y el renglón del botón de Kairo no repite al conector", () => {
    expect(deClave(clave({ tool_name: "marketing_ads_fijar_presupuesto_base", before_json: { presupuesto_base: null, moneda: "USD" }, after_json: { presupuesto_base: 2000, moneda: "USD" } }))).toMatchObject([{ tipo: "presupuesto_base", antes: null, despues: 20 }]);
    const fila = { account_id: "1", campaign_id: "9", campaign_name: "A", kind: "presupuesto", detail: "Presupuesto diario de la campaña · presupuesto camp 9 · USD 20.00 → USD 24.00", changed_at: "2027-01-02T16:00:00Z" };
    expect(dePantalla({ ...fila, created_by: "7:Persona A" })).toMatchObject({ antes: 20, despues: 24, quien: "Persona A", desde: "kairo" });
    expect(dePantalla({ ...fila, created_by: "Grok (asistente)" })).toBeNull();
  });

  it("cuenta las subidas del día: también volver a una base más alta; no lo rechazado, lo que baja ni una copia nueva", () => {
    const l = [
      clave(),
      clave({ ok: null }),
      clave({ tool_name: "marketing_ads_restaurar_presupuesto_base" }),
      clave({ ok: false }),
      clave({ after_json: { daily_budget: 1000 } }),
      clave({ tool_name: "marketing_pub_duplicar_campana", before_json: { copiada_de: "1", daily_budget: 100 } }),
      clave({ before_json: { estado: "PAUSED" }, after_json: { estado: "ACTIVE" } }),
    ];
    expect(subidasPorObjeto(l)).toEqual({ "9": 3 });
  });
});
