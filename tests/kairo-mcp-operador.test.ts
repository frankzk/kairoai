// Las herramientas del conector que cambian pauta EN VIVO.
//
// POR QUE ESTE TEST EXISTE: desde aquí no se prueba contra Meta, y esto gasta
// dinero. Fija quién puede (permiso, tienda, cuenta), hasta cuánto (tope de la
// clave), qué se le manda a Meta y que nada se escribe sin quedar anotado antes.
// Meta es de mentira a nivel de fetch: todo lo demás es el código real.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Fila = Record<string, unknown>;
const m = vi.hoisted(() => ({
  clave: null as null | Record<string, unknown>,
  auditoria: [] as Record<string, unknown>[],
  sinAuditoria: false,
  lote: [] as Record<string, unknown>[],
  db: { guardarPublicacion: vi.fn(), pausasDeCuentas: vi.fn(), pausarCuenta: vi.fn(), reservarCreacion: vi.fn() },
  registro: { claim: vi.fn(), confirm: vi.fn(), release: vi.fn() },
  autorRegistro: "",
  orden: [] as string[],
  bases: [] as Record<string, unknown>[],
  turno: { libre: true, tomados: 0, sueltos: 0 },
}));
vi.mock("../lib/kairo-mcp-claves-db", async (original) => ({
  ...(await original<typeof import("../lib/kairo-mcp-claves-db")>()),
  findActiveMcpKey: async () => m.clave,
  touchMcpKey: async () => undefined,
}));
vi.mock("../lib/marketing-publicador-db", async (original) => ({
  ...(await original<typeof import("../lib/marketing-publicador-db")>()),
  leerLote: async (store: number) => (store === 2 ? m.lote : []),
  ...m.db,
}));
vi.mock("../lib/marketing-budget-change-server", async (original) => ({
  ...(await original<typeof import("../lib/marketing-budget-change-server")>()),
  dbBudgetLedger: (_store: number, autor: string) => {
    m.autorRegistro = autor;
    return m.registro;
  },
}));
vi.mock("../lib/marketing-surf-db", async (original) => ({
  ...(await original<typeof import("../lib/marketing-surf-db")>()),
  guardarBases: async (filas: Record<string, unknown>[], soloSiFalta = false) => {
    for (const f of filas) {
      const i = m.bases.findIndex((b) => b.object_id === f.object_id && b.level === f.level);
      if (i < 0) m.bases.push(f);
      else if (!soloSiFalta) m.bases[i] = f;
    }
  },
  leerBases: async ({ ids }: { ids: string[] }) => m.bases.filter((b) => ids.includes(String(b.object_id))),
  leerCuentas: async () => [{ account_id: CUENTA, zona_horaria: "America/Mexico_City" }],
  leerCambiosClave: async ({ storeId, desde, ids }: { storeId: number; desde: string; ids: string[] }) =>
    m.auditoria.filter((a) => a.store_id === storeId && String(a.created_at) >= desde && ids.includes(String(a.resource_id))),
  tomarTurno: async () => (m.turno.libre ? (m.turno.tomados++, true) : false),
  soltarTurno: async () => void m.turno.sueltos++,
}));
// Solo la auditoría toca la base aquí.
vi.mock("../lib/db", () => ({
  getDB: () => ({
    from: (tabla: string) => {
      if (tabla !== "kairo_mcp_audit_log") throw new Error(`tabla inesperada: ${tabla}`);
      const filtros: Array<(f: Fila) => boolean> = [];
      let cambios: Fila | null = null;
      const q: Record<string, unknown> = {
        insert: (fila: Fila) => ({
          select: () => ({
            single: async () => {
              if (m.sinAuditoria) return { data: null, error: { code: "42P01" } };
              const nueva = { id: m.auditoria.length + 1, created_at: new Date().toISOString(), finished_at: null, error_text: null, ...fila };
              m.auditoria.push(nueva);
              m.orden.push(`anota ${fila.resource_type} ${fila.resource_id}`);
              return { data: { id: nueva.id }, error: null };
            },
          }),
        }),
        update: (c: Fila) => ((cambios = c), q),
        select: () => q,
        limit: () => q,
        order: () => q,
        contains: (k: string, v: Fila) => (filtros.push((f) => Object.entries(v).every(([c, x]) => (f[k] as Fila)?.[c] === x)), q),
        eq: (k: string, v: unknown) => (filtros.push((f) => f[k] === v), q),
        lt: (k: string, v: number) => (filtros.push((f) => Number(f[k]) < v), q),
        gte: (k: string, v: string) => (filtros.push((f) => String(f[k]) >= v), q),
        then: (listo: (r: unknown) => void) => {
          const filas = m.auditoria.filter((f) => filtros.every((x) => x(f)));
          if (cambios) filas.forEach((f) => Object.assign(f, cambios));
          listo({ data: filas, error: null });
        },
      };
      return q;
    },
  }),
}));

import { handleMcpRequest } from "../lib/kairo-mcp-server";

const TOKEN = "EAAB-token-secreto";
const CUENTA = "977543905316404";
const LOTE = "0f0f0f0f-0000-4000-8000-000000000001";
const OPERAR = ["marketing_pub_activar_lote", "marketing_ads_cambiar_estado", "marketing_ads_actualizar_presupuesto", "marketing_ads_fijar_presupuesto_base", "marketing_ads_restaurar_presupuesto_base", "marketing_pub_duplicar_campana"];

/* ---------------------------------------------------------- Meta de mentira */

interface Objeto extends Fila {
  tipo: "campaign" | "adset" | "ad";
  id: string;
}
let objetos: Map<string, Objeto>;
let escrituras: Array<{ ruta: string; params: Record<string, string> }>;
/** Lo que contesta Meta a una escritura en vez de hacerla. "hecho" = la hace y se pierde la respuesta. */
let fallas: Array<{ ruta: RegExp; con: { status: number; error: Fila } | "red" | "hecho" }>;

const poner = (tipo: Objeto["tipo"], id: string, extra: Fila = {}) =>
  objetos.set(id, {
    tipo,
    id,
    name: `${tipo} ${id}`,
    account_id: CUENTA,
    status: "PAUSED",
    effective_status: "PAUSED",
    ...(tipo === "campaign" ? { objective: "OUTCOME_SALES" } : tipo === "adset" ? { campaign_id: "10", optimization_goal: "OFFSITE_CONVERSIONS" } : { campaign_id: "10", adset_id: "11", creative: { id: "1" } }),
    ...extra,
  } as Objeto);
const contesta = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });

async function meta(entrada: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(entrada));
  if (url.origin !== "https://graph.facebook.com") throw new Error(`salida inesperada: ${url.origin}`);
  expect(url.toString()).not.toContain(TOKEN);
  const [, , id, borde] = url.pathname.split("/");
  if (init?.method === "POST") {
    const params = Object.fromEntries(Array.from(new URLSearchParams(String(init.body)).entries()));
    const ruta = [id, borde].filter(Boolean).join("/");
    escrituras.push({ ruta, params });
    m.orden.push(`escribe ${ruta}`);
    const i = fallas.findIndex((f) => f.ruta.test(ruta));
    const falla = i >= 0 ? fallas.splice(i, 1)[0].con : null;
    if (falla && falla !== "red" && falla !== "hecho") return contesta({ error: falla.error }, falla.status);
    if (falla === "red") throw new TypeError("fetch failed");
    let respuesta: Fila = { success: true };
    if (borde === "copies") {
      const nueva = String(900 + objetos.size);
      poner("campaign", nueva, { ...objetos.get(id), id: nueva, name: `${objetos.get(id)?.name}${JSON.parse(params.rename_options).rename_suffix}`, status: "PAUSED", effective_status: "PAUSED", source_campaign_id: id, created_time: new Date().toISOString() });
      respuesta = { copied_campaign_id: nueva, ad_object_ids: [] };
    } else Object.assign(objetos.get(id) as Objeto, params);
    if (falla === "hecho") throw new TypeError("fetch failed");
    return contesta(respuesta);
  }
  if (id === `act_${CUENTA}` && !borde) return contesta({ id, name: "HN 1", account_status: 1, currency: "USD", min_daily_budget: 100 });
  const todos = Array.from(objetos.values());
  if (id.startsWith("act_")) {
    const tipo = borde === "campaigns" ? "campaign" : borde === "adsets" ? "adset" : "ad";
    const filtro = JSON.parse(url.searchParams.get("filtering") ?? "[]")[0] as { field: string; value: string[] } | undefined;
    const estados = JSON.parse(url.searchParams.get("effective_status") ?? "null") as string[] | null;
    return contesta({
      data: todos.filter(
        (o) => o.tipo === tipo && o.account_id === CUENTA && (!estados || estados.includes(String(o.effective_status))) && (!filtro || filtro.value.includes(String(filtro.field === "id" ? o.id : o.campaign_id))),
      ),
    });
  }
  if (borde === "adsets") return contesta({ data: todos.filter((o) => o.tipo === "adset" && o.campaign_id === id) });
  const o = objetos.get(id);
  const campos = (url.searchParams.get("fields") ?? "").replace(/\{[^}]*\}/g, "").split(",");
  const deOtroTipo = o && ((campos.includes("objective") && o.tipo !== "campaign") || (campos.includes("optimization_goal") && o.tipo !== "adset") || (campos.includes("creative") && o.tipo !== "ad"));
  if (!o || deOtroTipo) return contesta({ error: { code: 100, message: "Unsupported get request" } }, 400);
  return contesta(o);
}

/* ------------------------------------------------------------------ Pedidos */

const pedir = async (method: string, params: unknown = {}) =>
  (
    await handleMcpRequest(
      new Request("https://kairo.test/api/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer kmcp_${"a".repeat(43)}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
    )
  ).json();
const llamar = async (name: string, args: unknown = {}) => {
  const r = await pedir("tools/call", { name, arguments: args });
  const texto: string = r.result?.content?.[0]?.text ?? r.error?.message ?? "";
  return { error: Boolean(r.error || r.result?.isError), texto, datos: texto.startsWith("{") ? JSON.parse(texto) : null };
};
const estado = (args: Fila) => llamar("marketing_ads_cambiar_estado", { ad_account_id: CUENTA, ...args });
const presupuesto = (args: Fila) => llamar("marketing_ads_actualizar_presupuesto", { ad_account_id: CUENTA, ...args });
const duplicar = (args: Fila = {}) => llamar("marketing_pub_duplicar_campana", { ad_account_id: CUENTA, campaign_base_id: "10", nombre_campana: "Testeo enero", ...args });
const activar = (args: Fila = {}) => llamar("marketing_pub_activar_lote", { lote_id: LOTE, ...args });

const LIMITE = { status: 400, error: { code: 17, error_subcode: 2446079, message: "User request limit reached" } };
const RECHAZO = { status: 400, error: { code: 100, error_user_msg: "No se puede." } };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("META_HN_ACCESS_TOKEN", TOKEN);
  vi.stubEnv("META_HN_AD_ACCOUNT_IDS", CUENTA);
  vi.stubEnv("META_HN_GRAPH_VERSION", "v27.0");
  vi.stubGlobal("fetch", vi.fn(meta));
  for (const nivel of ["info", "warn", "error"] as const) vi.spyOn(console, nivel).mockImplementation(() => undefined);
  m.clave = { id: 3, nombre: "Grok Bot", tiendas: ["mireva-cr", "mireva-hn"], publicar: [], operar: ["mireva-hn"], tope: null };
  m.auditoria = [];
  m.sinAuditoria = false;
  m.lote = [];
  m.orden = [];
  m.bases = [];
  m.turno = { libre: true, tomados: 0, sueltos: 0 };
  m.db.pausasDeCuentas.mockResolvedValue([]);
  m.db.reservarCreacion.mockResolvedValue(0);
  m.db.guardarPublicacion.mockResolvedValue(undefined);
  m.db.pausarCuenta.mockResolvedValue(undefined);
  m.registro.claim.mockResolvedValue({ ok: true, id: "55" });
  escrituras = [];
  fallas = [];
  objetos = new Map();
  poner("campaign", "10"); // ABO, en pausa
  poner("campaign", "20", { daily_budget: "5000" }); // CBO, USD 50
  poner("adset", "11", { daily_budget: "2000" });
  poner("adset", "21", { campaign_id: "20" });
  poner("ad", "12");
});

describe("quién puede operar", () => {
  it("con el permiso ve las 6, marcadas como destructivas, y las instrucciones dicen que es en vivo y el tope", async () => {
    const { result } = await pedir("tools/list");
    const propias = result.tools.filter((t: { name: string }) => OPERAR.includes(t.name));
    expect(propias.map((t: { name: string }) => t.name)).toEqual(OPERAR);
    expect(propias.every((t: { annotations: Fila }) => t.annotations.readOnlyHint === false && t.annotations.destructiveHint === true)).toBe(true);
    // Operar no trae publicar: solo las dos que consultan.
    const delPublicador = result.tools.map((t: { name: string }) => t.name).filter((n: string) => n.startsWith("marketing_pub_") && !OPERAR.includes(n));
    expect(delPublicador).toEqual(["marketing_pub_listar_recursos", "marketing_pub_estado_lote"]);
    expect((await llamar("marketing_pub_listar_recursos")).error).toBe(false);
    expect((await llamar("marketing_pub_crear_lote", {})).error).toBe(true);
    const { instructions } = (await pedir("initialize", { protocolVersion: "2025-06-18" })).result;
    expect(instructions).toMatch(/EN VIVO en Mireva Honduras/);
    expect(instructions).toMatch(/USD 300,00/);
  });

  it("no opera en una tienda que solo lee, ni en una cuenta que no es de la tienda", async () => {
    expect((await estado({ tienda: "mireva-cr", tipo: "ad", ids: ["12"], estado: "PAUSED" })).texto).toMatch(/puede operar en: "mireva-hn"/);
    expect((await estado({ ad_account_id: "123", tipo: "ad", ids: ["12"], estado: "PAUSED" })).texto).toMatch(/no es de esta tienda/);
    expect(escrituras).toEqual([]);
    expect(m.auditoria).toEqual([]);
  });

  it("un permiso de operar en una tienda que la clave no lee no vale", async () => {
    m.clave = { ...m.clave, tiendas: ["mireva-cr"] };
    expect((await pedir("tools/list")).result.tools.some((t: { name: string }) => OPERAR.includes(t.name))).toBe(false);
  });
});

describe("encender y pausar", () => {
  it("cambia cada uno, dice cómo estaba y cómo quedó, y lo anota antes de escribir", async () => {
    poner("ad", "13", { status: "ACTIVE" });
    const { datos } = await estado({ tipo: "ad", ids: ["12", "13", "12"], estado: "ACTIVE" });
    expect(datos).toMatchObject({ cambiados: 1, con_error: 0, resultados: [{ id: "12", antes: "PAUSED", despues: "ACTIVE" }, { id: "13", sin_cambios: true }] });
    expect(escrituras).toEqual([{ ruta: "12", params: { status: "ACTIVE" } }]);
    expect(m.orden).toEqual(["anota ad 12", "escribe 12"]);
    expect(m.auditoria[0]).toMatchObject({
      key_id: 3, autor: "mcp-3:Grok Bot", store_id: 2, tool_name: "marketing_ads_cambiar_estado", meta_account_id: CUENTA,
      resource_type: "ad", resource_id: "12", before_json: { estado: "PAUSED" }, after_json: { estado: "ACTIVE" }, ok: true, finished_at: expect.any(String),
    });
    expect(JSON.stringify(m.auditoria)).not.toContain(TOKEN);
  });

  it("no toca lo de otra cuenta, lo que es de otro tipo, lo que no existe ni lo archivado", async () => {
    poner("ad", "90", { account_id: "555" });
    poner("ad", "91", { status: "ARCHIVED" });
    const { datos } = await estado({ tipo: "ad", ids: ["90", "11", "404", "91", "12"], estado: "ACTIVE" });
    expect(datos.resultados.map((r: Fila) => Boolean(r.error))).toEqual([true, true, true, true, false]);
    expect(escrituras.map((e) => e.ruta)).toEqual(["12"]);
  });

  it("nunca borra ni archiva, y valida los ids", async () => {
    for (const e of ["DELETED", "ARCHIVED", "active", undefined]) expect((await estado({ tipo: "ad", ids: ["12"], estado: e })).texto).toMatch(/ACTIVE/);
    for (const ids of [[], ["1; drop"], Array.from({ length: 51 }, (_, i) => String(i + 1)), "12"]) expect((await estado({ tipo: "ad", ids, estado: "PAUSED" })).error).toBe(true);
    expect(escrituras).toEqual([]);
  });

  it("no enciende por encima del tope: CBO, conjunto y los conjuntos que arrancarían con una ABO", async () => {
    m.clave = { ...m.clave, tope: 30 };
    expect((await estado({ tipo: "campaign", ids: ["20"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/USD 50,00 al día pasa del tope/);
    // Lo que cuelga de ella gastaría ese mismo presupuesto.
    expect((await estado({ tipo: "adset", ids: ["21"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/Gasta el presupuesto de «campaign 20» \(20\).*tope/);
    poner("ad", "22", { campaign_id: "20", adset_id: "21" });
    expect((await estado({ tipo: "ad", ids: ["22"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/tope/);
    // Con todos sus conjuntos en pausa, encender la ABO no gasta.
    expect((await estado({ tipo: "campaign", ids: ["10"], estado: "ACTIVE" })).datos.cambiados).toBe(1);
    poner("campaign", "10");
    poner("adset", "14", { status: "ACTIVE", effective_status: "CAMPAIGN_PAUSED", daily_budget: "4000" });
    expect((await estado({ tipo: "campaign", ids: ["10"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/arrancaría con ella/);
    poner("ad", "16", { adset_id: "14" });
    expect((await estado({ tipo: "ad", ids: ["16", "12"], estado: "ACTIVE" })).datos).toMatchObject({ cambiados: 1, con_error: 1 });
    expect((await estado({ tipo: "adset", ids: ["11"], estado: "ACTIVE" })).datos.cambiados).toBe(1);
    poner("adset", "15", { lifetime_budget: "900" });
    expect((await estado({ tipo: "adset", ids: ["15"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/presupuesto total/);
    poner("campaign", "40", { lifetime_budget: "900", status: "ACTIVE" });
    poner("adset", "41", { campaign_id: "40" });
    expect((await estado({ tipo: "adset", ids: ["41"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/presupuesto total/);
    // Sin saber qué presupuesto gastaría, no se enciende.
    poner("adset", "42", { campaign_id: "10" });
    expect((await estado({ tipo: "adset", ids: ["42"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/no dice con qué presupuesto/);
  });

  it("varias llamadas en una petición comparten el tiempo: la que ya no cabe no cambia nada", async () => {
    const reloj = vi.spyOn(Date, "now");
    const real = Date.now();
    reloj.mockReturnValueOnce(real - 60_000).mockReturnValue(real);
    const r = await estado({ tipo: "ad", ids: ["12"], estado: "PAUSED" });
    reloj.mockRestore();
    expect(r.texto).toMatch(/demasiadas llamadas juntas/);
    expect(escrituras).toEqual([]);
  });

  it("pausar se puede siempre, aunque pase del tope o la cola esté detenida", async () => {
    m.clave = { ...m.clave, tope: 1 };
    m.db.pausasDeCuentas.mockResolvedValue([{ cuenta: CUENTA, motivo: "autenticar", hasta: "2026-12-30T23:00:00Z" }]);
    poner("campaign", "20", { status: "ACTIVE", daily_budget: "90000" });
    expect((await estado({ tipo: "campaign", ids: ["20"], estado: "PAUSED" })).datos.cambiados).toBe(1);
    expect((await estado({ tipo: "campaign", ids: ["20"], estado: "ACTIVE" })).texto).toMatch(/Autentica tu cuenta/);
  });

  it("si no se puede anotar, no se escribe en Meta", async () => {
    m.sinAuditoria = true;
    const { datos } = await estado({ tipo: "ad", ids: ["12"], estado: "ACTIVE" });
    expect(datos.resultados[0].error).toMatch(/no lo hizo/);
    expect(escrituras).toEqual([]);
  });

  it("si Meta frena, para y dice cuáles faltan; un rechazo de uno no detiene a los demás", async () => {
    poner("ad", "13");
    poner("ad", "14");
    fallas = [{ ruta: /^12$/, con: RECHAZO }, { ruta: /^13$/, con: LIMITE }];
    const { datos } = await estado({ tipo: "ad", ids: ["12", "13", "14"], estado: "ACTIVE" });
    expect(datos.sin_intentar).toEqual(["14"]);
    expect(datos.repetir_en_segundos).toBeGreaterThan(0);
    expect(escrituras.map((e) => e.ruta)).toEqual(["12", "13"]);
    expect(m.auditoria.map((a) => a.ok)).toEqual([false, false]);
  });

  it("sin respuesta de Meta el resultado queda como desconocido, no como fallo", async () => {
    fallas = [{ ruta: /^12$/, con: "red" }];
    const { datos } = await estado({ tipo: "ad", ids: ["12"], estado: "ACTIVE" });
    expect(datos.resultados[0]).toMatchObject({ despues: null, error: expect.stringMatching(/No se sabe/) });
    expect(m.auditoria[0]).toMatchObject({ ok: null, error_text: expect.any(String) });
  });

  it("si Meta retiene la cuenta, la cola del Publicador también se detiene", async () => {
    fallas = [{ ruta: /^12$/, con: { status: 400, error: { code: 31, error_subcode: 3858385 } } }];
    await estado({ tipo: "ad", ids: ["12"], estado: "ACTIVE" });
    expect(m.db.pausarCuenta).toHaveBeenCalledWith(CUENTA, "autenticar", expect.any(Number));
  });
});

describe("presupuesto", () => {
  it("cambia el de un conjunto ABO y el de una campaña CBO; devuelve y anota antes y después", async () => {
    const { datos } = await presupuesto({ tipo: "adset", id: "11", daily_budget: 2500 });
    expect(datos).toMatchObject({ antes: { valor: 2000, texto: "USD 20,00" }, despues: { valor: 2500 } });
    expect(escrituras).toEqual([{ ruta: "11", params: { daily_budget: "2500" } }]);
    expect(m.auditoria[0]).toMatchObject({ resource_type: "adset", before_json: { daily_budget: 2000, moneda: "USD" }, after_json: { daily_budget: 2500 }, ok: true });
    // Queda en el historial de cambios de Marketing, con el nombre de la clave.
    expect(m.autorRegistro).toBe("Grok Bot (asistente)");
    expect(m.registro.claim.mock.calls[0][0]).toMatchObject({ accountId: CUENTA, campaignId: "10" });
    expect(m.registro.confirm).toHaveBeenCalledWith("55", expect.any(String));
    expect((await presupuesto({ tipo: "campaign", id: "20", daily_budget: 6000 })).datos.despues.valor).toBe(6000);
  });

  it("rechaza el nivel cruzado: conjunto de una CBO y campaña ABO", async () => {
    expect((await presupuesto({ tipo: "adset", id: "21", daily_budget: 2500 })).texto).toMatch(/está en su campaña \(CBO\).*id 20/);
    expect((await presupuesto({ tipo: "campaign", id: "10", daily_budget: 2500 })).texto).toMatch(/en sus conjuntos \(ABO\)/);
    expect(escrituras).toEqual([]);
    expect(m.registro.claim).not.toHaveBeenCalled();
  });

  it("ni menos que el mínimo de la cuenta ni más que el tope: 300 USD, o el de la clave", async () => {
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 99 })).texto).toMatch(/mínimo/);
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 30_001 })).texto).toMatch(/tope de esta clave: USD 300,00/);
    m.clave = { ...m.clave, tope: 25 };
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2_501 })).texto).toMatch(/USD 25,00/);
    for (const malo of [0, -5, 15.5, "2000", null]) expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: malo })).texto).toMatch(/entero/);
    expect(escrituras).toEqual([]);
  });

  it("no toca un presupuesto total, uno de otra cuenta, ni nada si alguien lo está cambiando", async () => {
    poner("adset", "15", { lifetime_budget: "900" });
    poner("adset", "16", { account_id: "555", daily_budget: "2000" });
    expect((await presupuesto({ tipo: "adset", id: "15", daily_budget: 2500 })).texto).toMatch(/presupuesto total/);
    expect((await presupuesto({ tipo: "adset", id: "16", daily_budget: 2500 })).texto).toMatch(/no es un conjunto de esa cuenta/);
    m.registro.claim.mockResolvedValue({ ok: false, status: 409, reason: "Alguien está cambiando este presupuesto." });
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2500 })).texto).toMatch(/Alguien está cambiando/);
    expect(escrituras).toEqual([]);
  });

  it("si Meta lo rechaza se suelta la reserva; sin respuesta se relee, y si no se sabe, la reserva queda", async () => {
    fallas = [{ ruta: /^11$/, con: RECHAZO }];
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2500 })).error).toBe(true);
    expect(m.registro.release).toHaveBeenCalledWith("55");
    // Se perdió la respuesta pero el cambio quedó.
    fallas = [{ ruta: /^11$/, con: "hecho" }];
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2600 })).datos.despues.valor).toBe(2600);
    m.registro.release.mockClear();
    fallas = [{ ruta: /^11$/, con: "red" }];
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2700 })).texto).toMatch(/no confirmó/);
    expect(m.registro.release).not.toHaveBeenCalled();
    expect(m.auditoria.map((a) => a.ok)).toEqual([false, true, null]);
  });
});

describe("duplicar una campaña", () => {
  it("ABO: copia sin conjuntos, siempre en pausa, con el nombre pedido, y da con qué llenarla", async () => {
    const { datos } = await duplicar();
    expect(escrituras[0]).toMatchObject({ ruta: "10/copies", params: { deep_copy: "false", status_option: "PAUSED" } });
    expect(escrituras[1]).toMatchObject({ ruta: datos.campaign_id, params: { name: "Testeo enero", status: "PAUSED" } });
    expect(escrituras[1].params).not.toHaveProperty("daily_budget");
    expect(datos).toMatchObject({ nombre: "Testeo enero", estado: "PAUSED", copiada_de: { campaign_id: "10" }, para_crear_lote: { conjuntos_base: [{ conjunto_base_id: "11" }] } });
    expect(m.db.reservarCreacion).toHaveBeenCalledWith(CUENTA, "conjunto");
    // El renglón de la copia queda con el id de la campaña nueva.
    expect(m.auditoria).toMatchObject([{ resource_id: datos.campaign_id, before_json: { campaign_base_id: "10" }, ok: true }, { resource_id: datos.campaign_id, ok: true }]);
  });

  it("CBO: exige el presupuesto y lo revisa; ABO: lo prohíbe", async () => {
    expect((await duplicar({ campaign_base_id: "20" })).texto).toMatch(/falta «daily_budget»/);
    expect((await duplicar({ campaign_base_id: "20", daily_budget: 30_001 })).texto).toMatch(/tope/);
    expect((await duplicar({ daily_budget: 2000 })).texto).toMatch(/ABO/);
    expect(escrituras).toEqual([]);
    const { datos } = await duplicar({ campaign_base_id: "20", daily_budget: 2000 });
    expect(datos.daily_budget.valor).toBe(2000);
    expect(escrituras[1].params).toMatchObject({ daily_budget: "2000", status: "PAUSED" });
  });

  it("no crea otra si ya hay una con ese nombre, ni copia la de otra cuenta", async () => {
    poner("campaign", "30", { name: "testeo ENERO" });
    expect((await duplicar()).texto).toMatch(/campaign_id 30/);
    poner("campaign", "31", { account_id: "555" });
    expect((await duplicar({ campaign_base_id: "31", nombre_campana: "Otra" })).texto).toMatch(/no existe en esa cuenta/);
    expect(escrituras).toEqual([]);
  });

  it("si se pierde la respuesta de la copia, encuentra la que nació", async () => {
    fallas = [{ ruta: /copies$/, con: "hecho" }];
    const { datos } = await duplicar();
    expect(escrituras.map((e) => e.ruta)).toEqual(["10/copies", datos.campaign_id]);
  });

  it("sin confirmación, el mismo pedido se frena 10 minutos; después copia solo si de verdad no existe", async () => {
    fallas = [{ ruta: /copies$/, con: "red" }];
    expect((await duplicar()).texto).toMatch(/no confirmó la copia/);
    expect((await duplicar()).texto).toMatch(/hace menos de 10 minutos/);
    expect(escrituras).toHaveLength(1);
    m.auditoria.forEach((a) => (a.created_at = "2026-12-01T00:00:00Z"));
    expect((await duplicar()).error).toBe(false);
    expect(escrituras.filter((e) => e.ruta === "10/copies")).toHaveLength(2);
    // Un rechazo claro sí se puede volver a pedir.
    fallas = [{ ruta: /copies$/, con: RECHAZO }];
    expect((await duplicar({ nombre_campana: "Dos" })).error).toBe(true);
    expect((await duplicar({ nombre_campana: "Dos" })).error).toBe(false);
  });

  it("si la copia quedó a medias, repetir el pedido sigue con ella aunque pasen días: nunca hay dos", async () => {
    fallas = [{ ruta: /^9\d\d$/, con: LIMITE }];
    const primera = await duplicar();
    expect(primera.texto).toMatch(/campaign_id 9\d\d.*Repite el mismo pedido/);
    m.auditoria.forEach((a) => (a.created_at = "2026-12-01T00:00:00Z"));
    const { datos } = await duplicar();
    expect(primera.texto).toContain(datos.campaign_id);
    expect(objetos.get(datos.campaign_id)?.name).toBe("Testeo enero");
    expect(escrituras.filter((e) => e.ruta === "10/copies")).toHaveLength(1);
  });

  it("dos pedidos a la vez de la misma base no se quedan con la copia del otro", async () => {
    fallas = [{ ruta: /copies$/, con: "red" }];
    const [a, b] = await Promise.all([duplicar({ nombre_campana: "A" }), duplicar({ nombre_campana: "B" })]);
    expect([a.error, b.error].sort()).toEqual([false, true]);
    const buena = a.error ? b : a;
    expect(objetos.get(buena.datos.campaign_id)?.name).toBe(buena.datos.nombre);
  });

  it("espera su turno en el ritmo de creaciones de la cuenta", async () => {
    m.db.reservarCreacion.mockResolvedValue(40);
    expect((await duplicar()).texto).toMatch(/40 segundos/);
    expect(escrituras).toEqual([]);
  });
});

describe("encender un lote", () => {
  const fila = (id: number, extra: Fila = {}) => ({ id, lote: LOTE, account_id: CUENTA, campaign_id: "10", ad_name: `Video ${id}`, estado: "creado", adset_id: "11", adset_nuevo: true, ad_id: String(100 + id), en_cola: true, siguiente_intento: null, ...extra });
  beforeEach(() => {
    poner("ad", "101", { adset_id: "11" });
    poner("ad", "102", { adset_id: "11" });
    m.lote = [fila(1), fila(2)];
  });

  it("enciende el conjunto nuevo una sola vez y sus anuncios, y lo guarda en el lote", async () => {
    const { datos } = await activar();
    expect(escrituras.map((e) => [e.ruta, e.params.status])).toEqual([["11", "ACTIVE"], ["101", "ACTIVE"], ["102", "ACTIVE"]]);
    expect(datos).toMatchObject({ activados: 2, conjuntos_activados: ["11"], fallidos: [] });
    expect(datos.nota_campana).toMatch(/está en pausa/);
    expect(m.auditoria.map((a) => [a.resource_type, a.ok])).toEqual([["adset", true], ["ad", true], ["ad", true]]);
    expect(m.db.guardarPublicacion).toHaveBeenCalledWith(2, 1, expect.objectContaining({ estado: "activo", activated_by: "mcp-3:Grok Bot" }), false);
  });

  it("con activar_conjuntos_nuevos=false el conjunto sigue en pausa", async () => {
    const { datos } = await activar({ activar_conjuntos_nuevos: false });
    expect(escrituras.map((e) => e.ruta)).toEqual(["101", "102"]);
    expect(datos).toMatchObject({ activados: 2, conjuntos_activados: [], conjuntos_en_pausa: ["11"] });
  });

  it("un conjunto nuevo por encima del tope no se enciende, ni sus anuncios", async () => {
    m.clave = { ...m.clave, tope: 10 };
    const { datos } = await activar();
    expect(datos.activados).toBe(0);
    expect(datos.fallidos).toHaveLength(2);
    expect(datos.fallidos[0].error).toMatch(/tope/);
    expect(escrituras).toEqual([]);
  });

  it("no repite lo que ya está encendido y avisa de lo que ya no está en Meta", async () => {
    poner("adset", "11", { status: "ACTIVE", daily_budget: "2000" });
    poner("ad", "101", { status: "ACTIVE" });
    objetos.delete("102");
    const { datos } = await activar();
    expect(datos).toMatchObject({ activados: 0, ya_estaban_encendidos: 1, fallidos: [{ ad_id: "102" }] });
    expect(escrituras).toEqual([]);
  });

  it("tampoco enciende en un conjunto que ya existía si su campaña pasa del tope", async () => {
    m.clave = { ...m.clave, tope: 30 };
    m.lote = [fila(1, { adset_nuevo: false, adset_id: "21", campaign_id: "20" })];
    expect((await activar()).datos.fallidos[0].error).toMatch(/tope/);
    expect(escrituras).toEqual([]);
  });

  it("no revive lo que alguien pausó después de encenderlo: lo dice", async () => {
    m.lote = [fila(1, { estado: "activo" }), fila(2)];
    const { datos } = await activar();
    expect(datos).toMatchObject({ ya_activos: 0, pausados_despues: ["101"], activados: 1 });
    expect(escrituras.map((e) => e.ruta)).toEqual(["11", "102"]);
  });

  it("si Meta frena, lo que falta queda pendiente para repetir; si no se puede anotar, no enciende nada", async () => {
    fallas = [{ ruta: /^102$/, con: LIMITE }];
    const { datos } = await activar();
    expect(datos).toMatchObject({ activados: 1, pendientes: 1, fallidos: [] });
    expect(datos.repetir_en_segundos).toBeGreaterThan(0);
    escrituras = [];
    m.sinAuditoria = true;
    poner("ad", "102");
    expect((await activar()).texto).toMatch(/auditoría/);
    expect(escrituras).toEqual([]);
  });

  it("un lote de otra tienda no existe, y uno sin crear todavía no tiene qué encender", async () => {
    m.lote = [];
    expect((await activar()).texto).toMatch(/no existe/);
    m.lote = [fila(1, { estado: "pendiente", ad_id: null })];
    expect((await activar()).datos).toMatchObject({ activados: 0, nota: expect.stringMatching(/Todavía no hay/) });
    expect(escrituras).toEqual([]);
  });
});

/* ------------------------------------------------- Base, motivo y topes */

const conTopes = (topes: Fila, tope = 60) => (m.clave = { ...m.clave, tope, topes: { cuenta: null, subidas: null, porcentaje: null, ...topes } });
const fijar = (args: Fila) => llamar("marketing_ads_fijar_presupuesto_base", { ad_account_id: CUENTA, ...args });
const restaurar = (args: Fila) => llamar("marketing_ads_restaurar_presupuesto_base", { ad_account_id: CUENTA, ...args });

describe("motivo y presupuesto base", () => {
  it("el motivo queda anotado; uno largo se rechaza", async () => {
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2400, motivo: "  CPA de hoy\n 6,50 " })).datos.motivo).toBe("CPA de hoy 6,50");
    expect(m.auditoria[0]).toMatchObject({ motivo: "CPA de hoy 6,50" });
    await estado({ tipo: "ad", ids: ["12"], estado: "ACTIVE", motivo: "Prueba" });
    expect(m.auditoria[1]).toMatchObject({ motivo: "Prueba" });
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2500, motivo: "x".repeat(301) })).error).toBe(true);
  });

  it("la primera subida guarda el valor de antes como base; las siguientes y una bajada no la mueven", async () => {
    await presupuesto({ tipo: "adset", id: "11", daily_budget: 1500 });
    expect(m.bases).toEqual([]);
    await presupuesto({ tipo: "adset", id: "11", daily_budget: 2400 });
    await presupuesto({ tipo: "adset", id: "11", daily_budget: 2800 });
    expect(m.bases).toMatchObject([{ level: "adset", object_id: "11", daily_budget: 1500, origen: "primera_subida" }]);
  });

  it("fijar la base no escribe en Meta, respeta el tope y queda anotado; sin monto usa el actual", async () => {
    expect((await fijar({ tipo: "campaign", id: "20" })).datos).toMatchObject({ base: { valor: 5000 }, base_antes: null });
    expect((await fijar({ tipo: "campaign", id: "20", daily_budget: 4000, motivo: "Cierre" })).datos).toMatchObject({ base: { valor: 4000 }, base_antes: { valor: 5000 } });
    expect(escrituras).toEqual([]);
    expect(m.auditoria[1]).toMatchObject({ before_json: { presupuesto_base: 5000 }, after_json: { presupuesto_base: 4000 }, motivo: "Cierre", ok: true });
    conTopes({}, 30);
    expect((await fijar({ tipo: "campaign", id: "20", daily_budget: 4000 })).texto).toMatch(/tope/);
    // En una ABO la base es del conjunto.
    expect((await fijar({ tipo: "campaign", id: "10", daily_budget: 2000 })).texto).toMatch(/ABO/);
  });

  it("restaurar devuelve varias a la vez; la que no tiene base lo dice y no detiene a las demás", async () => {
    m.bases = [
      { level: "campaign", object_id: "20", account_id: CUENTA, daily_budget: 3000, moneda: "USD" },
      { level: "adset", object_id: "11", account_id: CUENTA, daily_budget: 2000, moneda: "USD" },
      { level: "adset", object_id: "14", account_id: "555", daily_budget: 1000, moneda: "USD" },
    ];
    const { datos } = await restaurar({ ids: ["99", "20", "11", "14"] });
    expect(datos).toMatchObject({ restaurados: 1, con_error: 2, resultados: [{ id: "99" }, { id: "20", antes: { valor: 5000 }, despues: { valor: 3000 } }, { id: "11", sin_cambios: true }, { id: "14" }] });
    expect(escrituras).toEqual([{ ruta: "20", params: { daily_budget: "3000" } }]);
    expect(m.auditoria[0]).toMatchObject({ tool_name: "marketing_ads_restaurar_presupuesto_base", motivo: "Vuelve a su presupuesto base" });
  });

  it("volver a la base no es un atajo para subir por encima de los topes", async () => {
    conTopes({ porcentaje: 20 });
    m.bases = [{ level: "adset", object_id: "11", account_id: CUENTA, daily_budget: 5500, moneda: "USD" }];
    expect((await restaurar({ ids: ["11"] })).datos.resultados[0].error).toMatch(/20 %/);
    conTopes({}, 30);
    expect((await restaurar({ ids: ["11"] })).datos.resultados[0].error).toMatch(/tope/);
    expect(escrituras).toEqual([]);
    // Bajar sí, aunque la base pase del tope por objeto: gasta menos que ahora.
    poner("adset", "11", { daily_budget: "9000" });
    expect((await restaurar({ ids: ["11"] })).datos.restaurados).toBe(1);
  });
});

describe("topes por clave", () => {
  it("por subida: dice el máximo permitido", async () => {
    conTopes({ porcentaje: 20 });
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2401 })).texto).toMatch(/Tope por subida \(20 %\).*USD 24,00 como máximo/);
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2400 })).error).toBe(false);
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 1000 })).error).toBe(false);
  });

  it("subidas al día: no cuenta lo rechazado ni lo de ayer; bajar siempre se puede", async () => {
    conTopes({ subidas: 2 });
    fallas = [{ ruta: /^11$/, con: RECHAZO }];
    await presupuesto({ tipo: "adset", id: "11", daily_budget: 2100 });
    for (const n of [2200, 2300]) expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: n })).error).toBe(false);
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2400 })).texto).toMatch(/Tope de subidas \(2 al día.*ya se subió 2 veces hoy.*USD 23,00 o menos/);
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2000 })).error).toBe(false);
    m.auditoria.forEach((a) => (a.created_at = "2026-12-01T00:00:00Z"));
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 2100 })).error).toBe(false);
  });

  it("toda la cuenta: suma lo activo, CBO y ABO, y dice cuánto cabe", async () => {
    conTopes({ cuenta: 80 });
    poner("campaign", "20", { daily_budget: "5000", status: "ACTIVE", effective_status: "ACTIVE" });
    poner("campaign", "10", { status: "ACTIVE", effective_status: "ACTIVE" });
    poner("adset", "11", { daily_budget: "2000", status: "ACTIVE", effective_status: "ACTIVE" });
    poner("adset", "13", { daily_budget: "9000" }); // en pausa: no suma
    const r = await presupuesto({ tipo: "adset", id: "11", daily_budget: 3001 });
    expect(r.texto).toMatch(/Tope de la cuenta \(USD 80,00 al día.*sumarían USD 80,01.*ya suma USD 50,00.*caben hasta USD 30,00/);
    expect((await presupuesto({ tipo: "adset", id: "11", daily_budget: 3000 })).error).toBe(false);
    // Ya está en su tope: bajar se puede.
    expect((await presupuesto({ tipo: "campaign", id: "20", daily_budget: 4000 })).error).toBe(false);
    expect(m.turno).toMatchObject({ tomados: 2, sueltos: 2 });
  });

  it("encender también cuenta: de a una, y una ABO con los conjuntos que arrancan", async () => {
    conTopes({ cuenta: 70 });
    poner("campaign", "30", { daily_budget: "2000" });
    poner("campaign", "31", { daily_budget: "2000" });
    const { datos } = await estado({ tipo: "campaign", ids: ["20", "30", "31"], estado: "ACTIVE" });
    expect(datos).toMatchObject({ cambiados: 2, con_error: 1 });
    expect(datos.resultados[2].error).toMatch(/Tope de la cuenta/);
    poner("campaign", "20", { daily_budget: "5000", effective_status: "ACTIVE", status: "ACTIVE" });
    poner("campaign", "30", { daily_budget: "500" });
    poner("adset", "11", { daily_budget: "3000", status: "ACTIVE", effective_status: "CAMPAIGN_PAUSED" });
    expect((await estado({ tipo: "campaign", ids: ["10"], estado: "ACTIVE" })).datos.resultados[0].error).toMatch(/sumarían USD 80,00/);
    // Pausar no mira topes ni espera turno.
    m.turno.libre = false;
    expect((await estado({ tipo: "campaign", ids: ["20"], estado: "PAUSED" })).datos.cambiados).toBe(1);
  });

  it("un lote que no cabe en la cuenta no se enciende", async () => {
    conTopes({ cuenta: 10 });
    poner("campaign", "10", { status: "ACTIVE", effective_status: "ACTIVE" });
    poner("ad", "101", { adset_id: "11" });
    m.lote = [{ id: 1, lote: LOTE, account_id: CUENTA, campaign_id: "10", ad_name: "V", estado: "creado", adset_id: "11", adset_nuevo: true, ad_id: "101" }];
    expect((await activar()).datos.fallidos[0].error).toMatch(/Tope de la cuenta/);
    expect(escrituras).toEqual([]);
  });

  it("con otra llamada en curso no sube nada, y siempre suelta el turno", async () => {
    conTopes({ porcentaje: 20 });
    // Las esperas entre intentos, sin esperar.
    const espera = vi.spyOn(globalThis, "setTimeout").mockImplementation(((f: () => void) => (queueMicrotask(f), 0)) as never);
    m.turno.libre = false;
    const r = await presupuesto({ tipo: "adset", id: "11", daily_budget: 2100 });
    espera.mockRestore();
    expect(r.texto).toMatch(/Otra llamada/);
    expect(escrituras).toEqual([]);
    m.turno.libre = true;
    await presupuesto({ tipo: "adset", id: "11", daily_budget: 9000 });
    fallas = [{ ruta: /^11$/, con: RECHAZO }];
    await presupuesto({ tipo: "adset", id: "11", daily_budget: 2100 });
    expect(m.turno.tomados).toBe(m.turno.sueltos);
  });

  it("las instrucciones dicen los topes de la clave", async () => {
    conTopes({ cuenta: 250, subidas: 3, porcentaje: 20 });
    const { instructions } = (await pedir("initialize", { protocolVersion: "2025-06-18" })).result;
    expect(instructions).toMatch(/USD 60,00.*USD 250,00.*3 veces al día.*20 %/);
  });
});
