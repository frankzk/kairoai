// "Cambiar presupuesto": la ruta entera (permiso, validación, lectura de Meta,
// presupuesto viejo, topes, reserva en el registro de cambios y la ÚNICA
// escritura permitida) contra un Graph y una base simulados. El Graph
// simulado rechaza cualquier petición que no sea una lectura por los bordes
// de la cuenta, /me/permissions o un POST de `daily_budget` a una campaña o
// conjunto, y comprueba que el token nunca viaje en la URL ni en el cuerpo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { cumple, exigenciaDe } from "../lib/permisos";
import { BUDGET_TEXT, isBudgetClaim } from "../lib/marketing-budget-change";

const TOKEN = "private-meta-token";
const HN_TOKEN = "private-hn-token";
const PROVIDER_TEXT = "(#200) Requires ads_management permission for act_111";

type DbRow = Record<string, unknown> & { id: number };
const mocks = vi.hoisted(() => ({
  identity: null as null | {
    id: number;
    nombre: string;
    permisos: string[];
    tiendas: string[];
  },
  db: {
    rows: [] as Array<Record<string, unknown> & { id: number }>,
    seq: 0,
    /** Devuelve true para simular que esa operación falla. */
    fail: null as null | ((table: string, op: string) => boolean),
  },
}));

vi.mock("@/lib/identidad", () => ({ identidadActual: () => mocks.identity }));
vi.mock("@/lib/stores", () => ({
  getRequiredStoreFromSearchParams: (params: URLSearchParams) =>
    params.get("store") === "mireva-cr"
      ? { id: 71, code: "mireva-cr" }
      : params.get("store") === "mireva-hn"
        ? { id: 90, code: "mireva-hn" }
        : null,
}));
vi.mock("@/lib/tiktok-diario", () => ({ anunciantesTiktok: async () => [] }));
vi.mock("@/lib/db", () => ({
  getDB: () => ({
    from: (table: string) => {
      const state = {
        op: "select",
        value: undefined as Record<string, unknown> | undefined,
        filters: [] as Array<(row: DbRow) => boolean>,
        single: false,
      };
      const run = () => {
        if (mocks.db.fail?.(table, state.op))
          return { data: null, error: { message: "db down" } };
        if (table !== "marketing_campaign_changes")
          return { data: [], error: null };
        const match = (row: DbRow) => state.filters.every((f) => f(row));
        if (state.op === "insert") {
          const row = { id: ++mocks.db.seq, ...state.value } as DbRow;
          mocks.db.rows.push(row);
          return { data: state.single ? row : [row], error: null };
        }
        const found = mocks.db.rows.filter(match).sort((a, b) => a.id - b.id);
        if (state.op === "update")
          found.forEach((row) => Object.assign(row, state.value));
        if (state.op === "delete")
          mocks.db.rows = mocks.db.rows.filter((row) => !match(row));
        return {
          data: state.single ? (found[0] ?? null) : found,
          error: state.single && !found[0] ? { message: "no rows" } : null,
        };
      };
      const query = {
        select: () => query,
        insert: (value: Record<string, unknown>) => {
          state.op = "insert";
          state.value = value;
          return query;
        },
        update: (value: Record<string, unknown>) => {
          state.op = "update";
          state.value = value;
          return query;
        },
        delete: () => {
          state.op = "delete";
          return query;
        },
        eq: (key: string, value: unknown) => {
          state.filters.push((row) => String(row[key]) === String(value));
          return query;
        },
        like: (key: string, pattern: string) => {
          const needle = pattern.replace(/^%|%$/g, "");
          state.filters.push((row) => String(row[key]).includes(needle));
          return query;
        },
        gte: (key: string, value: string) => {
          state.filters.push((row) => String(row[key]) >= value);
          return query;
        },
        order: () => query,
        limit: () => query,
        range: () => query,
        single: () => {
          state.single = true;
          return query;
        },
        then: (
          resolve: (value: unknown) => unknown,
          reject: (reason: unknown) => unknown,
        ) => Promise.resolve(run()).then(resolve, reject),
      };
      return query;
    },
  }),
}));

import * as route from "../app/api/marketing/budget-change/route";
import { clearBudgetCaches } from "../lib/marketing-budget-change-server";

/* ------------------------------------------------------ Graph simulado */

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const metaError = (code: number, status = 400, extra: Json = {}) =>
  json(
    {
      error: {
        message: `${PROVIDER_TEXT} (token ${TOKEN})`,
        type: "OAuthException",
        code,
        fbtrace_id: "AbCdEf",
        ...extra,
      },
    },
    status,
  );

interface Entity extends Json {
  id: string;
  name: string;
  effective_status: string;
  campaign_id?: string;
  daily_budget?: string;
  lifetime_budget?: string;
}
function world() {
  return {
    accounts: {
      "111": { name: "Mireva CR 1", account_status: 1, min_daily_budget: 100 },
      "222": { name: "Mireva CR 2", account_status: 1, min_daily_budget: 100 },
      "901": { name: "Mireva HN 1", account_status: 1, min_daily_budget: 100 },
    } as Record<string, Json>,
    campaigns: {
      "111": [
        // CBO: el presupuesto es de la campaña.
        { id: "10", name: "WSP Saw Palmetto 2411 | CR", effective_status: "ACTIVE", daily_budget: "600" },
        // ABO: sin presupuesto propio; está en los conjuntos.
        { id: "11", name: "ABO Gomitas | CR", effective_status: "ACTIVE" },
        // Presupuesto total.
        { id: "12", name: "Lanzamiento Black Friday | CR", effective_status: "ACTIVE", lifetime_budget: "50000" },
      ],
      "222": [],
      "901": [
        { id: "90", name: "WSP Shilajit cápsulas 2311 | HN", effective_status: "ACTIVE", daily_budget: "1000" },
      ],
    } as Record<string, Entity[]>,
    adsets: {
      "111": [
        { id: "50", name: "Abierto 25-65", campaign_id: "10", effective_status: "ACTIVE" },
        { id: "51", name: "Intereses salud", campaign_id: "11", effective_status: "ACTIVE", daily_budget: "1000" },
      ],
      "222": [],
      "901": [],
    } as Record<string, Entity[]>,
    permissions: [
      { permission: "ads_read", status: "granted" },
      { permission: "ads_management", status: "granted" },
    ] as Json[],
    /** Meta acepta el cambio pero todavía devuelve el valor viejo al leer. */
    lag: false,
    /** Rechaza el campo min_daily_budget en la lectura de la cuenta. */
    noMinField: false,
    /** Meta rechaza la lectura directa por id (se usa el borde de la cuenta). */
    noDirect: false,
    onPost: null as null | ((post: Post) => Response | undefined),
    posts: [] as Post[],
  };
}
interface Post {
  id: string;
  params: Record<string, string>;
  token: string;
}
let graph = world();
let onGet: null | ((path: string, params: URLSearchParams) => Response | undefined) =
  null;

const graphFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  expect(url.origin).toBe("https://graph.facebook.com");
  const auth = (init?.headers as Record<string, string>).Authorization;
  const token = auth.replace(/^Bearer /, "");
  expect([TOKEN, HN_TOKEN]).toContain(token);
  // El token solo va en la cabecera; nunca la consulta multi-id.
  expect(String(input)).not.toContain(TOKEN);
  expect(String(input)).not.toContain(HN_TOKEN);
  expect(url.searchParams.has("ids")).toBe(false);
  expect(url.searchParams.has("access_token")).toBe(false);
  expect(init?.redirect).toBe("error");
  const method = init?.method ?? "GET";
  if (method === "POST") {
    // Lo ÚNICO que se puede escribir: daily_budget de una campaña o conjunto.
    const match = /^\/v24\.0\/(\d+)$/.exec(url.pathname);
    expect(match, url.pathname).not.toBeNull();
    const body = String(init?.body);
    expect(body).not.toContain(TOKEN);
    const params = Object.fromEntries(new URLSearchParams(body));
    expect(Object.keys(params)).toEqual(["daily_budget"]);
    const post = { id: match![1], params, token };
    graph.posts.push(post);
    const custom = graph.onPost?.(post);
    if (custom) return custom;
    const all = [
      ...Object.values(graph.campaigns).flat(),
      ...Object.values(graph.adsets).flat(),
    ];
    const entity = all.find((e) => e.id === post.id);
    if (!entity) return metaError(100);
    if (!graph.lag) entity.daily_budget = params.daily_budget;
    return json({ success: true });
  }
  expect(method).toBe("GET");
  expect(init?.body).toBeUndefined();
  const refused = onGet?.(url.pathname, url.searchParams);
  if (refused) return refused;
  if (url.pathname === "/v24.0/me/permissions")
    return json({ data: graph.permissions });
  // Lectura directa de una campaña o conjunto por su id (con account_id).
  const byId = /^\/v24\.0\/(\d+)$/.exec(url.pathname);
  if (byId) {
    if (graph.noDirect) return metaError(100);
    for (const [account, list] of [
      ...Object.entries(graph.campaigns),
      ...Object.entries(graph.adsets),
    ]) {
      const entity = list.find((e) => e.id === byId[1]);
      if (entity) return json({ ...entity, account_id: account });
    }
    return metaError(100);
  }
  const match = /^\/v24\.0\/act_(\d+)(?:\/(campaigns|adsets))?$/.exec(
    url.pathname,
  );
  expect(match, url.pathname).not.toBeNull();
  const account = match![1],
    edge = match![2];
  if (!edge) {
    const info = graph.accounts[account];
    const fields = url.searchParams.get("fields") ?? "";
    if (graph.noMinField && fields.includes("min_daily_budget"))
      return metaError(100);
    if (!info) return metaError(200, 403);
    const { min_daily_budget, ...rest } = info;
    return json({
      id: `act_${account}`,
      currency: "USD",
      ...rest,
      ...(fields.includes("min_daily_budget") ? { min_daily_budget } : {}),
    });
  }
  const [filter] = JSON.parse(url.searchParams.get("filtering") ?? "[]") as Array<{
    field: string;
    operator: string;
    value: string[];
  }>;
  expect(filter.operator).toBe("IN");
  expect(["campaign.id", "adset.id", "id"]).toContain(filter.field);
  expect(url.searchParams.get("effective_status")).toContain("PAUSED");
  const rows = (graph[edge as "campaigns" | "adsets"][account] ?? []).filter(
    (row) => filter.value.includes(row.id),
  );
  return json({ data: rows.map((row) => ({ ...row })) });
};
const fetcher = vi.fn(graphFetch);

/* ------------------------------------------------------------ Helpers */

const URL_BASE = "https://kairo.test/api/marketing/budget-change";
const get = (query: string, store = "mireva-cr") =>
  route.GET(new NextRequest(`${URL_BASE}?store=${store}&${query}`));
const post = (body: unknown, store = "mireva-cr") =>
  route.POST(
    new NextRequest(`${URL_BASE}?store=${store}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
/** Subir "WSP Saw Palmetto" de USD 6 a 12 (CBO, desde la fila de la campaña). */
const CBO = {
  store: "mireva-cr",
  account: "111",
  level: "campaign",
  id: "10",
  targetLevel: "campaign",
  targetId: "10",
  current: 600,
  budget: 1200,
};
const changes = () => mocks.db.rows;
const leaks = (text: string) => {
  expect(text).not.toContain(TOKEN);
  expect(text).not.toContain(HN_TOKEN);
  expect(text).not.toContain("Requires ads_management");
  expect(text).not.toContain("OAuthException");
  expect(text).not.toContain("AbCdEf");
};
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubEnv("META_CR_AD_ACCOUNT_IDS", "111,222");
  vi.stubEnv("META_CR_GRAPH_VERSION", "v24.0");
  vi.stubEnv("META_CR_ACCESS_TOKEN", TOKEN);
  vi.stubEnv("META_HN_AD_ACCOUNT_IDS", "901");
  vi.stubEnv("META_HN_GRAPH_VERSION", "v24.0");
  vi.stubEnv("META_HN_ACCESS_TOKEN", HN_TOKEN);
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockClear();
  onGet = null;
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  graph = world();
  mocks.identity = {
    id: 7,
    nombre: "Ana",
    permisos: ["marketing"],
    tiendas: ["mireva-cr", "mireva-hn"],
  };
  mocks.db.rows = [];
  mocks.db.seq = 0;
  mocks.db.fail = null;
  clearBudgetCaches();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  warn.mockRestore();
});

/* -------------------------------------------------------------- Pruebas */

describe("permisos y validación", () => {
  it("expone solo GET y POST, con el permiso de Marketing", () => {
    expect(
      Object.keys(route)
        .filter((key) => /^[A-Z]+$/.test(key))
        .sort(),
    ).toEqual(["GET", "POST"]);
    const needs = exigenciaDe("/api/marketing/budget-change");
    expect(cumple(needs, ["marketing"])).toBe(true);
    expect(cumple(needs, ["finanzas"])).toBe(false);
    expect(cumple(needs, [])).toBe(false);
  });

  it("sin Marketing, sin la tienda o en otra tienda: 403 sin tocar Meta ni la base", async () => {
    mocks.identity = { id: 7, nombre: "Ana", permisos: ["pedidos"], tiendas: ["mireva-cr"] };
    expect((await get("account=111&level=campaign&id=10")).status).toBe(403);
    expect((await post(CBO)).status).toBe(403);
    mocks.identity = { id: 7, nombre: "Ana", permisos: ["marketing"], tiendas: ["mireva-hn"] };
    expect((await get("account=111&level=campaign&id=10")).status).toBe(403);
    expect((await post(CBO)).status).toBe(403);
    expect((await get("account=111&level=campaign&id=10", "kenku-mx")).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    expect(changes()).toHaveLength(0);
  });

  it("escribir exige poder editar Marketing: solo lectura ve la vista previa pero no cambia", async () => {
    mocks.identity = {
      id: 8,
      nombre: "Luis",
      permisos: ["marketing", "solo_lectura"],
      tiendas: ["mireva-cr"],
    };
    expect((await get("account=111&level=campaign&id=10")).status).toBe(200);
    const res = await post(CBO);
    expect(res.status).toBe(403);
    expect(graph.posts).toHaveLength(0);
    expect(changes()).toHaveLength(0);
  });

  it("GET: solo ids numéricos, un nivel válido y una cuenta de esta tienda", async () => {
    for (const query of [
      "account=abc&level=campaign&id=10",
      "account=111&level=campaign&id=10;DROP",
      "account=111&level=ad&id=10",
      "account=111&id=10",
      "account=111&level=campaign",
    ])
      expect((await get(query)).status, query).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
    // Cuenta de Honduras pedida desde Costa Rica (y al revés).
    const cross = await get("account=901&level=campaign&id=90");
    expect(cross.status).toBe(400);
    expect((await cross.json()).error).toContain("Cuenta no autorizada");
    expect((await get("account=111&level=campaign&id=10", "mireva-hn")).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("POST: valida ids, tienda, montos en centavos, casilla y nota antes de leer Meta", async () => {
    const bad: unknown[] = [
      { ...CBO, account: "act_x" },
      { ...CBO, id: "10 OR 1" },
      { ...CBO, targetId: "" },
      { ...CBO, level: "ad" },
      { ...CBO, targetLevel: "account" },
      { ...CBO, current: 6.5 },
      { ...CBO, current: "seis" },
      { ...CBO, budget: 0 },
      { ...CBO, budget: -100 },
      { ...CBO, budget: 12.5 },
      { ...CBO, confirmLarge: "sí" },
      { ...CBO, note: 42 },
      { ...CBO, note: "x".repeat(400) },
      "no es json",
      "[1,2]",
    ];
    for (const body of bad) expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    expect((await post({ ...CBO, store: "mireva-hn" })).status).toBe(400);
    expect((await post(JSON.stringify({ ...CBO, note: "x".repeat(3000) }))).status).toBe(413);
    expect(fetcher).not.toHaveBeenCalled();
    expect(changes()).toHaveLength(0);
    // Montos como texto de dígitos también valen.
    expect((await post({ ...CBO, current: "600", budget: "1200" })).status).toBe(200);
  });
});

describe("GET: vista previa leída en vivo", () => {
  it("CBO: el presupuesto de la campaña, la moneda, el mínimo y los topes, sin el token", async () => {
    const res = await get("account=111&level=campaign&id=10");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const text = await res.text();
    leaks(text);
    expect(JSON.parse(text)).toMatchObject({
      account: { id: "111", name: "Mireva CR 1", currency: "USD", minDailyMinor: 100 },
      requested: { level: "campaign", id: "10" },
      target: { level: "campaign", id: "10", name: "WSP Saw Palmetto 2411 | CR" },
      via: "own",
      budget: { kind: "daily", currentMinor: 600 },
      limits: { maxMinor: 1800, multiplierMaxMinor: 1800, dailyMaxMinor: 50000, minMinor: 100 },
      rules: { maxMultiplier: 3, maxDaily: 500, largeIncrease: 1, largeDecrease: -0.5 },
      permission: "granted",
      blocked: null,
    });
  });

  it("un conjunto de una campaña CBO: se cambia la campaña", async () => {
    const body = await (await get("account=111&level=adset&id=50")).json();
    expect(body).toMatchObject({
      entity: { level: "adset", id: "50", campaignName: "WSP Saw Palmetto 2411 | CR" },
      target: { level: "campaign", id: "10" },
      via: "campaign",
      budget: { currentMinor: 600 },
      blocked: null,
    });
  });

  it("ABO: el conjunto se cambia; la campaña dice que está en los conjuntos", async () => {
    expect(await (await get("account=111&level=adset&id=51")).json()).toMatchObject({
      target: { level: "adset", id: "51", campaignId: "11", campaignName: "ABO Gomitas | CR" },
      via: "own",
      budget: { currentMinor: 1000 },
      blocked: null,
    });
    expect(await (await get("account=111&level=campaign&id=11")).json()).toMatchObject({
      target: null,
      blocked: BUDGET_TEXT.inAdsets,
    });
  });

  it("presupuesto total: «cámbialo en Meta», sin nada que cambiar", async () => {
    expect(await (await get("account=111&level=campaign&id=12")).json()).toMatchObject({
      target: null,
      budget: { kind: "lifetime", currentMinor: null },
      blocked: "Esta campaña usa presupuesto total; cámbialo en Meta.",
    });
  });

  it("Honduras usa su propia configuración de Meta (su token, sus cuentas)", async () => {
    const body = await (await get("account=901&level=campaign&id=90", "mireva-hn")).json();
    expect(body).toMatchObject({
      account: { id: "901", currency: "USD" },
      target: { name: "WSP Shilajit cápsulas 2311 | HN" },
      budget: { currentMinor: 1000 },
    });
    for (const [, init] of fetcher.mock.calls)
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        `Bearer ${HN_TOKEN}`,
      );
  });

  it("token sin ads_management: lo dice con el texto exacto, antes de intentar", async () => {
    graph.permissions = [{ permission: "ads_read", status: "granted" }];
    const body = await (await get("account=111&level=campaign&id=10")).json();
    expect(body.permission).toBe("missing");
    expect(body.blocked).toBe(
      "El token de Meta de esta tienda no tiene permiso para editar campañas (ads_management).",
    );
    expect(body.budget.currentMinor).toBe(600);
  });

  it("si Meta no deja leer los permisos o el mínimo, sigue sin ellos", async () => {
    onGet = (path) => (path === "/v24.0/me/permissions" ? metaError(100) : undefined);
    graph.noMinField = true;
    const body = await (await get("account=111&level=campaign&id=10")).json();
    expect(body).toMatchObject({
      permission: "unknown",
      account: { minDailyMinor: null },
      blocked: null,
      limits: { minMinor: null },
    });
  });

  it("lee la campaña por su id aunque Meta rechace la búsqueda por la cuenta (caso Honduras)", async () => {
    onGet = (path) => (path.endsWith("/campaigns") ? metaError(100, 400) : undefined);
    const res = await get("account=901&level=campaign&id=90", "mireva-hn");
    expect(res.status).toBe(200);
    expect((await res.json()).budget.currentMinor).toBe(1000);
  });

  it("por id, una campaña de otra cuenta no se acepta", async () => {
    expect((await (await get("account=111&level=campaign&id=90")).json()).blocked).toBe(
      BUDGET_TEXT.notFound,
    );
  });

  it("si Meta no deja leer la campaña: error genérico, sin el texto del proveedor", async () => {
    graph.noDirect = true;
    onGet = (path) => (path.endsWith("/campaigns") ? metaError(200, 403) : undefined);
    const res = await get("account=111&level=campaign&id=10");
    expect(res.status).toBe(502);
    const text = await res.text();
    leaks(text);
    expect(JSON.parse(text).error).toBe(
      "No se pudo leer la campaña en Meta. Vuelve a intentarlo.",
    );
  });

  it("no encontrada en esa cuenta", async () => {
    expect((await (await get("account=111&level=campaign&id=77")).json()).blocked).toBe(
      BUDGET_TEXT.notFound,
    );
  });
});

describe("POST: cambiar el presupuesto", () => {
  it("CBO: escribe solo daily_budget en la campaña y lo anota en el historial (quién, cuándo, de cuánto a cuánto)", async () => {
    const res = await post({ ...CBO, note: "escala por CPA bajo" });
    expect(res.status).toBe(200);
    const text = await res.text();
    leaks(text);
    const body = JSON.parse(text);
    expect(graph.posts).toEqual([
      { id: "10", params: { daily_budget: "1200" }, token: TOKEN },
    ]);
    expect(graph.campaigns["111"][0].daily_budget).toBe("1200");
    expect(body).toMatchObject({
      changed: true,
      target: { level: "campaign", id: "10" },
      via: "own",
      account: { id: "111", currency: "USD" },
      previous: 600,
      budget: 1200,
      confirmed: true,
      change: {
        platform: "meta",
        accountId: "111",
        campaignId: "10",
        kind: "presupuesto",
        source: "manual",
        by: "Ana",
        campaignName: "WSP Saw Palmetto 2411 | CR",
      },
    });
    expect(body.warning).toBeUndefined();
    expect(changes()).toHaveLength(1);
    expect(changes()[0]).toMatchObject({
      store_id: 71,
      platform: "meta",
      account_id: "111",
      campaign_id: "10",
      kind: "presupuesto",
      created_by: "7:Ana",
      detail:
        "Presupuesto diario de la campaña: USD 6,00 → USD 12,00 (+100 %) desde Kairo · presupuesto camp 10 · Nota: escala por CPA bajo",
    });
    expect(Number.isFinite(Date.parse(String(changes()[0].changed_at)))).toBe(true);
  });

  it("ABO: escribe en el conjunto; desde la fila de un conjunto CBO, en la campaña", async () => {
    expect(
      (
        await post({
          ...CBO,
          level: "adset",
          id: "51",
          targetLevel: "adset",
          targetId: "51",
          current: 1000,
          budget: 1500,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post({ ...CBO, level: "adset", id: "50", budget: 900 })
      ).status,
    ).toBe(200);
    expect(graph.posts.map((p) => [p.id, p.params.daily_budget])).toEqual([
      ["51", "1500"],
      ["10", "900"],
    ]);
    expect(changes().map((row) => [row.campaign_id, row.detail])).toEqual([
      [
        "11",
        "Presupuesto diario del conjunto «Intereses salud»: USD 10,00 → USD 15,00 (+50 %) desde Kairo · presupuesto conj 51",
      ],
      [
        "10",
        "Presupuesto diario de la campaña: USD 6,00 → USD 9,00 (+50 %) desde Kairo · presupuesto camp 10",
      ],
    ]);
  });

  it("Honduras: el cambio del dueño (Shilajit de 10 a 15) con el token de Honduras", async () => {
    const res = await post(
      {
        store: "mireva-hn",
        account: "901",
        level: "campaign",
        id: "90",
        targetLevel: "campaign",
        targetId: "90",
        current: 1000,
        budget: 1500,
      },
      "mireva-hn",
    );
    expect(res.status).toBe(200);
    expect(graph.posts).toEqual([
      { id: "90", params: { daily_budget: "1500" }, token: HN_TOKEN },
    ]);
    expect(changes()[0]).toMatchObject({ store_id: 90, account_id: "901" });
  });

  it("presupuesto viejo: si en Meta ya no es el que vio la persona, no escribe", async () => {
    graph.campaigns["111"][0].daily_budget = "800";
    const res = await post(CBO);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.kind).toBe("stale");
    expect(body.error).toContain("vuelve a abrirla");
    expect(body.error).toContain("USD 8,00");
    expect(graph.posts).toHaveLength(0);
    expect(changes()).toHaveLength(0);
  });

  it("si cambió dónde está el presupuesto (CBO → ABO), tampoco", async () => {
    const res = await post({ ...CBO, level: "adset", id: "51", current: 1000, budget: 1200 });
    expect(res.status).toBe(409);
    expect((await res.json()).kind).toBe("stale");
    expect(graph.posts).toHaveLength(0);
  });

  it("topes en el servidor: ×3, USD 500, casilla en cambios grandes; presupuesto total bloqueado", async () => {
    let res = await post({ ...CBO, budget: 1900, confirmLarge: true });
    expect(res.status).toBe(422);
    expect((await res.json()).kind).toBe("guardrail");
    res = await post({ ...CBO, budget: 1500 });
    expect(res.status).toBe(422);
    expect((await res.json()).kind).toBe("confirm");
    res = await post({ ...CBO, budget: 50 });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("mínimo");
    res = await post({ ...CBO, id: "12", targetId: "12", current: 50000, budget: 60000 });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe(BUDGET_TEXT.lifetimeCampaign);
    expect(graph.posts).toHaveLength(0);
    expect(changes()).toHaveLength(0);
    // Con la casilla, el cambio grande sí pasa.
    expect((await post({ ...CBO, budget: 1500, confirmLarge: true })).status).toBe(200);
    expect(graph.posts).toHaveLength(1);
  });

  it("token sin ads_management (Meta lo rechaza): el texto exacto, sin rastro en el historial", async () => {
    graph.onPost = () => metaError(200, 403);
    const res = await post(CBO);
    expect(res.status).toBe(502);
    const text = await res.text();
    leaks(text);
    expect(JSON.parse(text)).toEqual({
      error:
        "El token de Meta de esta tienda no tiene permiso para editar campañas (ads_management).",
      kind: "permission",
    });
    expect(changes()).toHaveLength(0);
    // El detalle técnico va al registro del servidor, sin el token.
    const logged = warn.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
    expect(logged).toContain("[budget-change]");
    expect(logged).not.toContain(TOKEN);
  });

  it("token sin ads_management (lo dice /me/permissions): no intenta escribir", async () => {
    graph.permissions = [{ permission: "ads_read", status: "granted" }];
    const res = await post(CBO);
    expect(res.status).toBe(502);
    expect((await res.json()).kind).toBe("permission");
    expect(graph.posts).toHaveLength(0);
    expect(changes()).toHaveLength(0);
  });

  it("otros errores de Meta: motivo corto en español, nunca el texto de Meta", async () => {
    for (const [response, status, kind] of [
      [metaError(100, 400, { error_subcode: 1885272 }), 422, "rejected"],
      [metaError(190, 401), 502, "token"],
      [metaError(17, 400), 429, "limit"],
    ] as const) {
      graph.onPost = () => response.clone();
      const res = await post(CBO);
      expect(res.status).toBe(status);
      const text = await res.text();
      leaks(text);
      expect(JSON.parse(text).kind).toBe(kind);
    }
    expect(changes()).toHaveLength(0);
  });

  it("fallo dudoso (5xx): relee; si no cambió, la reserva queda y frena el reintento", async () => {
    graph.onPost = () => metaError(2, 500, { is_transient: true });
    const res = await post(CBO);
    expect(res.status).toBe(502);
    expect((await res.json()).kind).toBe("temporary");
    expect(changes()).toHaveLength(1);
    expect(isBudgetClaim(String(changes()[0].detail))).toBe(true);
    graph.onPost = null;
    const again = await post(CBO);
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe(BUDGET_TEXT.inProgress);
    expect(graph.posts).toHaveLength(1);
  });

  it("fallo dudoso pero Meta sí lo cambió: queda anotado como hecho", async () => {
    graph.onPost = (p) => {
      graph.campaigns["111"][0].daily_budget = p.params.daily_budget;
      return new Response("upstream timeout", { status: 504 });
    };
    const res = await post(CBO);
    expect(res.status).toBe(200);
    expect((await res.json()).confirmed).toBe(true);
    expect(changes()).toHaveLength(1);
    expect(isBudgetClaim(String(changes()[0].detail))).toBe(false);
  });

  it("sin poder anotar la reserva no se escribe nada en Meta", async () => {
    mocks.db.fail = (_, op) => op === "insert";
    const res = await post(CBO);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("no se cambió nada en Meta");
    expect(graph.posts).toHaveLength(0);
  });

  it("cambiado pero sin poder anotar la línea definitiva: lo dice", async () => {
    mocks.db.fail = (_, op) => op === "update";
    const res = await post(CBO);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.change).toBeNull();
    expect(body.warning).toContain("no se pudo anotar en el historial");
  });

  it("dos clics a la vez cambian una sola vez", async () => {
    const [a, b] = await Promise.all([post(CBO), post(CBO)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(graph.posts).toHaveLength(1);
  });

  it("doble envío con Meta atrasado (aún lista el valor viejo): no repite el cambio", async () => {
    graph.lag = true;
    expect((await post(CBO)).status).toBe(200);
    const again = await post(CBO);
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe(BUDGET_TEXT.duplicate);
    expect(graph.posts).toHaveLength(1);
    // Otro monto sí se puede (es otro cambio).
    expect((await post({ ...CBO, budget: 900 })).status).toBe(200);
    expect(graph.posts).toHaveLength(2);
  });

  it("no hay ninguna otra escritura: ni presupuestos totales, ni pujas, ni estados", async () => {
    await post(CBO);
    await post({ ...CBO, level: "adset", id: "51", targetLevel: "adset", targetId: "51", current: 1000, budget: 1100 });
    for (const p of graph.posts) expect(Object.keys(p.params)).toEqual(["daily_budget"]);
    // El Graph simulado ya rechaza cualquier otra ruta o método.
    expect(fetcher.mock.calls.length).toBeGreaterThan(4);
  });
});
