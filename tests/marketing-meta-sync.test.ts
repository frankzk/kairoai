// La lectura de Meta cada 15 minutos, con Meta y la base de mentira.
// Fija qué se pide en cada corrida, que una falla no borra lo guardado ni detiene
// a la otra cuenta, y que el token no sale en ningún texto.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Json = Record<string, unknown>;
const db = vi.hoisted(() => ({ guardado: {} as Record<string, Record<string, unknown>[]>, cuentas: [] as Record<string, unknown>[], archivados: [] as string[] }));
vi.mock("../lib/marketing-surf-db", async (original) => ({
  ...(await original<typeof import("../lib/marketing-surf-db")>()),
  guardar: async (tabla: string, filas: Record<string, unknown>[]) => ((db.guardado[tabla] ??= []).push(...filas), filas.length),
  guardarCuenta: async (f: Record<string, unknown>) => (db.guardado.cuentas ??= []).push(f),
  guardarBases: async (f: Record<string, unknown>[]) => (db.guardado.bases ??= []).push(...f),
  leerCuentas: async () => db.cuentas,
  leerObjetos: async () => [],
  leerBases: async () => [],
  leerCambiosClave: async () => [],
  archivarAusentes: async (_c: string, nivel: string) => void db.archivados.push(nivel),
}));
import { cuentasDeMeta, sincronizarMeta } from "../lib/marketing-meta-sync";

const TOKEN = "EAAB-secreto";
const env = { META_HN_ACCESS_TOKEN: TOKEN, META_HN_AD_ACCOUNT_IDS: "111,222", META_HN_GRAPH_VERSION: "v27.0" };
const AHORA = Date.parse("2027-01-02T18:09:00Z"); // 12:09 en la cuenta
let pedidos: URL[] = [];
let caer: (u: URL) => boolean = () => false;
const meta = (async (entrada: URL) => {
  const u = new URL(String(entrada));
  pedidos.push(u);
  expect(u.toString()).not.toContain(TOKEN);
  const json = (c: unknown, status = 200) => new Response(JSON.stringify(c), { status });
  if (caer(u)) return json({ error: { code: 100, message: `token ${TOKEN}` } }, 400);
  const [, , cuenta, borde] = u.pathname.split("/");
  const id = cuenta.replace("act_", "");
  if (!borde) return json({ name: "HN", currency: "USD", timezone_name: "America/Mexico_City" });
  if (borde === "campaigns") return json({ data: [{ id: `${id}9`, name: "A", daily_budget: "2000", configured_status: "ACTIVE", effective_status: "ACTIVE", created_time: "2026-12-01T00:00:00+0000" }] });
  if (borde === "adsets") return json({ data: [{ id: `${id}8`, campaign_id: `${id}9`, name: "B", effective_status: "ACTIVE", learning_stage_info: { status: "LEARNING" } }] });
  if (borde === "ads") return json({ data: [] });
  if (borde === "activities") return json({ data: [] });
  const nivel = u.searchParams.get("level");
  const rango = JSON.parse(u.searchParams.get("time_range") as string) as { since: string; until: string };
  const fila: Json = { campaign_id: `${id}9`, adset_id: `${id}8`, ad_id: `${id}7`, spend: "5", impressions: "10", date_start: rango.until, date_stop: rango.until };
  return json({ data: [u.searchParams.get("breakdowns") ? { ...fila, hourly_stats_aggregated_by_advertiser_time_zone: "11:00:00 - 11:59:59" } : fila].map((f) => ({ ...f, nivel })) });
}) as unknown as typeof fetch;
const correr = () => sincronizarMeta({ env, fetcher: meta, now: () => AHORA });
const insights = () => pedidos.filter((u) => u.pathname.endsWith("/insights"));
const previa = (id: string, completa: string) => ({ account_id: id, store_id: 2, zona_horaria: "America/Mexico_City", moneda: "USD", horas_at: completa, completa_at: completa, cambios_at: completa, diario_desde: "2026-12-26", cierre_fecha: "2027-01-01", cuadre: {} });

beforeEach(() => {
  db.guardado = {};
  db.cuentas = [];
  db.archivados = [];
  pedidos = [];
  caer = () => false;
  for (const n of ["warn", "error"] as const) vi.spyOn(console, n).mockImplementation(() => undefined);
});

describe("lectura de Meta", () => {
  it("lee solo las cuentas configuradas, cada una en su tienda", () => {
    expect(cuentasDeMeta(env).map((c) => [c.store_id, c.account_id])).toEqual([[2, "111"], [2, "222"]]);
    expect(cuentasDeMeta({})).toEqual([]);
  });

  it("la primera vez lee 7 días atrás, las ventanas, el historial, la foto y el cierre", async () => {
    const r = await correr();
    expect(r.cuentas).toHaveLength(2);
    expect(r.cuentas.every((c) => c.completa && !c.error)).toBe(true);
    const horas = insights().filter((u) => u.searchParams.get("breakdowns"));
    expect(horas.map((u) => u.searchParams.get("level")).sort()).toEqual(["ad", "ad", "adset", "adset", "campaign", "campaign"]);
    expect(JSON.parse(horas[0].searchParams.get("time_range") as string)).toEqual({ since: "2026-12-26", until: "2027-01-02" });
    // Por hora no se pide lo que Meta no da por hora.
    expect(horas[0].searchParams.get("fields")).not.toMatch(/reach|frequency|video_/);
    expect(db.guardado.meta_insights_hourly[0]).toMatchObject({ store_id: 2, hour: 11, spend: 5 });
    expect(new Set(db.guardado.meta_insights_daily.map((f) => f.dias))).toEqual(new Set([1, 3, 7, 30]));
    expect(db.guardado.cuentas[0]).toMatchObject({ zona_horaria: "America/Mexico_City", diario_desde: "2026-12-26", cierre_fecha: "2027-01-01", error: null });
    // La base del cierre es de quien tiene el presupuesto: la campaña CBO, no su conjunto.
    expect(db.guardado.bases.map((b) => b.object_id).sort()).toEqual(["1119", "2229"]);
    expect(db.guardado.meta_objetos.find((o) => o.object_id === "1118")).toMatchObject({ tipo_presupuesto: "CBO", learning_stage: "LEARNING", daily_budget: null });
  });

  it("en la misma hora solo vuelve a leer hoy y el estado", async () => {
    db.cuentas = [previa("111", "2027-01-02T18:01:00Z"), previa("222", "2027-01-02T18:01:00Z")];
    await correr();
    for (const u of insights()) expect(JSON.parse(u.searchParams.get("time_range") as string)).toEqual({ since: "2027-01-02", until: "2027-01-02" });
    expect(insights()).toHaveLength(12);
    expect(pedidos.some((u) => u.pathname.endsWith("/activities"))).toBe(false);
    expect(db.archivados).not.toContain("ad");
  });

  it("a la hora siguiente vuelve a leer los 3 días anteriores", async () => {
    db.cuentas = [previa("111", "2027-01-02T17:59:00Z"), previa("222", "2027-01-02T17:59:00Z")];
    await correr();
    expect(JSON.parse(insights()[0].searchParams.get("time_range") as string)).toEqual({ since: "2026-12-30", until: "2027-01-02" });
  });

  it("una cuenta que falla no detiene a la otra, no dice que se actualizó y no muestra el texto del proveedor", async () => {
    caer = (u) => u.pathname.includes("act_111/insights");
    const r = await correr();
    expect(r.cuentas.find((c) => c.cuenta === "111")?.error).toMatch(/HTTP 400, código 100/);
    expect(r.cuentas.find((c) => c.cuenta === "222")?.error).toBeUndefined();
    const mala = db.guardado.cuentas.find((c) => c.account_id === "111") as Json;
    expect(mala).not.toHaveProperty("horas_at");
    expect(mala).not.toHaveProperty("diario_desde");
    expect(JSON.stringify([r, db.guardado])).not.toContain(TOKEN);
  });
});
