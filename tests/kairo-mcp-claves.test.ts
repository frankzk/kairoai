import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  esClaveMcp,
  hashClaveMcp,
  MCP_KEYS_MAX_ACTIVE,
  nombreDeClave,
  nuevaClaveMcp,
  tiendasDeClave,
  topeDeClave,
  topeQueVale,
} from "../lib/kairo-mcp-claves";

// ---- Base de mentira: una tabla kairo_mcp_keys en memoria ----
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  error: null as { code?: string; message?: string } | null,
  calls: 0,
  events: [] as unknown[][],
  identity: null as null | { id: number; nombre: string; permisos: string[]; tiendas: string[]; staffId: null },
}));

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let op: "select" | "insert" | "update" = "select";
  let payload: Row = {};
  let head = false;
  const run = () => {
    db.calls++;
    if (db.error) return { data: null, error: db.error, count: null };
    if (table !== "kairo_mcp_keys") return { data: [], error: null, count: 0 };
    if (op === "insert") {
      const row = {
        id: db.rows.length + 1,
        created_at: "2026-12-04T18:00:00.000Z",
        last_used_at: null,
        revoked_at: null,
        revoked_by: null,
        ...payload,
      };
      db.rows.push(row);
      return { data: [row], error: null, count: 1 };
    }
    const match = db.rows.filter((r) => filters.every((f) => f(r)));
    if (op === "update") match.forEach((r) => Object.assign(r, payload));
    return { data: head ? null : match, error: null, count: match.length };
  };
  const one = () => {
    const out = run();
    return { data: out.data?.[0] ?? null, error: out.error };
  };
  const builder: Record<string, unknown> = {
    select: (_cols?: string, opts?: { head?: boolean }) => {
      head = Boolean(opts?.head);
      return builder;
    },
    insert: (row: Row) => {
      op = "insert";
      payload = row;
      return builder;
    },
    update: (row: Row) => {
      op = "update";
      payload = row;
      return builder;
    },
    eq: (col: string, value: unknown) => {
      filters.push((r) => r[col] === value);
      return builder;
    },
    is: (col: string, value: unknown) => {
      filters.push((r) => (r[col] ?? null) === value);
      return builder;
    },
    order: () => builder,
    limit: () => builder,
    single: async () => one(),
    maybeSingle: async () => one(),
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
  };
  return builder;
}
vi.mock("@/lib/db", () => ({ getDB: () => ({ from: (table: string) => query(table) }) }));
vi.mock("../lib/db", () => ({ getDB: () => ({ from: (table: string) => query(table) }) }));
vi.mock("@/lib/identidad", () => ({ identidadActual: () => db.identity }));
vi.mock("@/lib/usuarios", () => ({
  registrarEvento: async (...args: unknown[]) => {
    db.events.push(args);
  },
}));

import {
  createMcpKey,
  findActiveMcpKey,
  limpiarCacheClavesMcp,
  listMcpKeys,
  MCP_KEY_CACHE_MS,
  revokeMcpKey,
  touchMcpKey,
} from "../lib/kairo-mcp-claves-db";
import { handleMcpRequest, limpiarCacheMcp, mcpAcceso } from "../lib/kairo-mcp-server";
import { GET, POST } from "../app/api/mcp-keys/route";
import { DELETE, PATCH } from "../app/api/mcp-keys/[id]/route";

const admin = { id: 1, nombre: "Frank", permisos: ["usuarios", "marketing"], tiendas: ["mireva-cr", "mireva-hn"], staffId: null };

beforeEach(() => {
  db.rows = [];
  db.error = null;
  db.calls = 0;
  db.events = [];
  db.identity = admin;
  limpiarCacheClavesMcp();
  limpiarCacheMcp();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("claves del conector: forma", () => {
  it("genera claves largas, distintas y reconocibles", () => {
    const a = nuevaClaveMcp();
    const b = nuevaClaveMcp();
    expect(a.clave).toMatch(/^kmcp_[A-Za-z0-9_-]{43}$/);
    expect(a.clave).not.toBe(b.clave);
    expect(a.hash).toBe(hashClaveMcp(a.clave));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.prefijo).toBe(a.clave.slice(0, 10));
    expect(esClaveMcp(a.clave)).toBe(true);
    expect(esClaveMcp(` ${a.clave} `)).toBe(true);
    for (const mala of ["", null, "kmcp_corta", "k".repeat(48), `${a.clave}x`, a.clave.replace("kmcp_", "xmcp_")])
      expect(esClaveMcp(mala)).toBe(false);
  });

  it("pide un nombre y lo limpia", () => {
    expect(nombreDeClave("  Grok   Bot ")).toEqual({ nombre: "Grok Bot" });
    expect(nombreDeClave("")).toHaveProperty("error");
    expect(nombreDeClave(7)).toHaveProperty("error");
    expect(nombreDeClave("x".repeat(61))).toHaveProperty("error");
  });

  it("solo da tiendas con Marketing que quien la crea también ve", () => {
    const propias = ["mireva-cr", "mireva-hn", "kenku-it"];
    expect(tiendasDeClave(["mireva-hn", "MIREVA-CR", "mireva-cr"], propias)).toEqual({ tiendas: ["mireva-cr", "mireva-hn"] });
    expect(tiendasDeClave([], propias)).toHaveProperty("error");
    expect(tiendasDeClave("mireva-cr", propias)).toHaveProperty("error");
    expect(tiendasDeClave(["mireva-sv"], propias)).toHaveProperty("error"); // no es suya
    expect(tiendasDeClave(["kenku-it"], propias)).toHaveProperty("error"); // sin Marketing
    expect(tiendasDeClave(["mireva-cr", "mireva-sv"], propias)).toHaveProperty("error");
  });
});

describe("tope de presupuesto de una clave", () => {
  it("vacío es el del servidor; entiende la coma; fuera de 1 a 10 000 no vale", () => {
    for (const vacio of [undefined, null, "", "  "]) expect(topeDeClave(vacio)).toEqual({ tope: null });
    expect(topeDeClave("49,50")).toEqual({ tope: 49.5 });
    expect(topeDeClave(120)).toEqual({ tope: 120 });
    for (const malo of [0, 0.5, -3, 10_001, "abc", "1e3", NaN, Infinity, {}, true]) expect(topeDeClave(malo)).toHaveProperty("error");
    expect([topeQueVale(null), topeQueVale(50)]).toEqual([300, 50]);
  });
});

describe("claves del conector: base", () => {
  it("guarda la huella, nunca la clave, y la devuelve una sola vez", async () => {
    const creada = await createMcpKey({ nombre: "Grok Bot", tiendas: ["mireva-cr"], by: "Frank" });
    if ("error" in creada) throw new Error(creada.error);
    expect(esClaveMcp(creada.clave)).toBe(true);
    expect(creada.key).toMatchObject({ id: 1, nombre: "Grok Bot", tiendas: ["mireva-cr"], created_by: "Frank", revoked_at: null });
    expect(creada.key.key_prefix).toBe(creada.clave.slice(0, 10));
    expect(creada.key).not.toHaveProperty("key_hash");
    expect(JSON.stringify(db.rows)).not.toContain(creada.clave);
    expect(db.rows[0].key_hash).toBe(hashClaveMcp(creada.clave));
    const lista = await listMcpKeys();
    expect(lista.available).toBe(true);
    expect(JSON.stringify(lista)).not.toMatch(/key_hash|kmcp_[A-Za-z0-9_-]{43}/);
  });

  it("encuentra la clave encendida y deja de encontrarla al apagarla", async () => {
    const creada = await createMcpKey({ nombre: "Grok Bot", tiendas: ["mireva-cr"], by: "Frank" });
    if ("error" in creada) throw new Error(creada.error);
    expect(await findActiveMcpKey(creada.clave)).toEqual({ id: 1, nombre: "Grok Bot", tiendas: ["mireva-cr"], publicar: [], operar: [], tope: null, topes: { cuenta: null, subidas: null, porcentaje: null } });
    expect(await findActiveMcpKey(nuevaClaveMcp().clave)).toBeNull();
    const apagada = await revokeMcpKey(1, "Miriam", new Date("2026-12-05T10:00:00Z"));
    expect(apagada).toMatchObject({ revoked_at: "2026-12-05T10:00:00.000Z", revoked_by: "Miriam" });
    expect(await findActiveMcpKey(creada.clave)).toBeNull();
    // Apagar dos veces no hace nada.
    expect(await revokeMcpKey(1, "Miriam")).toBeNull();
    expect(await revokeMcpKey(99, "Miriam")).toBeNull();
    const lista = await listMcpKeys();
    expect(lista.keys[0].revoked_at).not.toBeNull();
  });

  it("consulta la base como mucho una vez cada 30 segundos por clave", async () => {
    const creada = await createMcpKey({ nombre: "Grok Bot", tiendas: ["mireva-cr"], by: "Frank" });
    if ("error" in creada) throw new Error(creada.error);
    db.calls = 0;
    await findActiveMcpKey(creada.clave, 1_000);
    await findActiveMcpKey(creada.clave, 1_000 + MCP_KEY_CACHE_MS - 1);
    expect(db.calls).toBe(1);
    // Apagada por otra instancia: esta la sigue viendo hasta que vence su copia.
    db.rows[0].revoked_at = "2026-12-05T10:00:00.000Z";
    expect(await findActiveMcpKey(creada.clave, 1_000 + MCP_KEY_CACHE_MS - 1)).not.toBeNull();
    expect(await findActiveMcpKey(creada.clave, 1_000 + MCP_KEY_CACHE_MS)).toBeNull();
  });

  it("anota el último uso como mucho cada 5 minutos", async () => {
    await createMcpKey({ nombre: "Grok Bot", tiendas: ["mireva-cr"], by: "Frank" });
    db.calls = 0;
    const t = Date.parse("2026-12-05T10:00:00Z");
    await touchMcpKey(1, t);
    await touchMcpKey(1, t + 60_000);
    expect(db.calls).toBe(1);
    expect(db.rows[0].last_used_at).toBe("2026-12-05T10:00:00.000Z");
    await touchMcpKey(1, t + 5 * 60_000);
    expect(db.calls).toBe(2);
  });

  it("no deja pasar de 20 claves encendidas", async () => {
    for (let i = 0; i < MCP_KEYS_MAX_ACTIVE; i++) await createMcpKey({ nombre: `Bot ${i}`, tiendas: ["mireva-cr"], by: "Frank" });
    expect(await createMcpKey({ nombre: "Una más", tiendas: ["mireva-cr"], by: "Frank" })).toHaveProperty("error");
    await revokeMcpKey(1, "Frank");
    expect(await createMcpKey({ nombre: "Ahora sí", tiendas: ["mireva-cr"], by: "Frank" })).toHaveProperty("clave");
  });

  it("sin la migración: lista vacía marcada como pendiente y ninguna clave sirve", async () => {
    db.error = { code: "42P01" };
    expect(await listMcpKeys()).toEqual({ available: false, keys: [] });
    expect(await findActiveMcpKey(nuevaClaveMcp().clave)).toBeNull();
    await expect(createMcpKey({ nombre: "Bot", tiendas: ["mireva-cr"], by: "Frank" })).rejects.toThrow(/Pendiente/);
  });
});

describe("el conector con claves de Kairo", () => {
  const list = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "kairo_tiendas", arguments: {} } };
  const post = (clave: string, enUrl = false) =>
    handleMcpRequest(
      new Request("https://kairo.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...(enUrl ? {} : { authorization: `Bearer ${clave}` }) },
        body: JSON.stringify(list),
      }),
      enUrl ? clave : undefined,
    );
  const tiendas = async (res: Response) =>
    JSON.parse((await res.json()).result.content[0].text).tiendas.map((t: { tienda: string }) => t.tienda);

  it("entra con una clave encendida y ve solo las tiendas de esa clave", async () => {
    const a = await createMcpKey({ nombre: "Grok Bot", tiendas: ["mireva-hn"], by: "Frank" });
    const b = await createMcpKey({ nombre: "Otro", tiendas: ["mireva-cr", "mireva-sv"], by: "Frank" });
    if ("error" in a || "error" in b) throw new Error("no se creó");
    const resA = await post(a.clave);
    expect(resA.status).toBe(200);
    expect(await tiendas(resA)).toEqual(["mireva-hn"]);
    expect(await tiendas(await post(b.clave, true))).toEqual(["mireva-cr", "mireva-sv"]);
    // Queda anotado quién llamó (por número de clave) y cuándo; nunca la clave.
    const lines = (console.info as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
    expect(lines).toMatch(/\[mcp\] clave#1 tools\/call:kairo_tiendas/);
    expect(lines).not.toContain(a.clave);
    expect(db.rows[0].last_used_at).toEqual(expect.any(String));
  });

  it("una clave apagada, desconocida o sin tiendas no entra", async () => {
    const a = await createMcpKey({ nombre: "Grok Bot", tiendas: ["mireva-cr"], by: "Frank" });
    if ("error" in a) throw new Error(a.error);
    expect((await post(a.clave)).status).toBe(200);
    await revokeMcpKey(1, "Frank");
    const res = await post(a.clave);
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/inválida o apagada/);
    expect((await post(nuevaClaveMcp().clave)).status).toBe(401);
    // Una clave cuyas tiendas ya no tienen Marketing no lee nada.
    const sin = await createMcpKey({ nombre: "Sin tiendas", tiendas: ["kenku-it"], by: "Frank" });
    if ("error" in sin) throw new Error(sin.error);
    expect((await post(sin.clave)).status).toBe(401);
  });

  it("no consulta la base por un texto que no tiene forma de clave", async () => {
    db.calls = 0;
    expect(await mcpAcceso("cualquier cosa", {})).toEqual({ ok: false, status: 401 });
    expect(await mcpAcceso(null, {})).toEqual({ ok: false, status: 401 });
    expect(db.calls).toBe(0);
  });

  it("si la base no responde contesta 503, no «clave inválida»", async () => {
    db.error = { code: "08006", message: "connection failure" };
    const res = await post(nuevaClaveMcp().clave);
    expect(res.status).toBe(503);
  });

  it("la clave de la variable sigue funcionando junto a las de Kairo", async () => {
    const env = { KAIRO_MCP_TOKEN: "v".repeat(40), KAIRO_MCP_STORES: "mireva-sv" };
    const acceso = await mcpAcceso("v".repeat(40), env);
    expect(acceso).toMatchObject({ ok: true, quien: "variable", keyId: null });
    expect(acceso.ok && acceso.stores.map((s) => s.code)).toEqual(["mireva-sv"]);
  });
});

describe("/api/mcp-keys", () => {
  const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest("https://kairo.test/api/mcp-keys", {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const borrar = (id: string, headers: Record<string, string> = {}) =>
    DELETE(new NextRequest(`https://kairo.test/api/mcp-keys/${id}`, { method: "DELETE", headers }), { params: { id } });

  it("solo la maneja quien administra usuarios", async () => {
    db.identity = { ...admin, permisos: ["marketing", "config"] };
    expect((await GET()).status).toBe(403);
    expect((await POST(req("POST", { nombre: "Bot", tiendas: ["mireva-cr"] }))).status).toBe(403);
    expect((await borrar("1")).status).toBe(403);
    db.identity = null;
    expect((await GET()).status).toBe(401);
    expect((await POST(req("POST", {}))).status).toBe(401);
    expect((await borrar("1")).status).toBe(401);
    expect(db.rows).toHaveLength(0);
  });

  it("crea una clave, la muestra una vez y después solo la lista", async () => {
    const res = await POST(req("POST", { nombre: " Grok Bot ", tiendas: ["mireva-hn", "mireva-cr"] }));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const creada = await res.json();
    expect(esClaveMcp(creada.clave)).toBe(true);
    expect(creada.key).toMatchObject({ nombre: "Grok Bot", tiendas: ["mireva-cr", "mireva-hn"], created_by: "Frank" });
    expect(db.events).toEqual([[null, "Frank", "clave_mcp_creada", { clave_id: 1, nombre: "Grok Bot", tiendas: ["mireva-cr", "mireva-hn"] }]]);

    const lista = await (await GET()).json();
    expect(lista.available).toBe(true);
    expect(lista.keys).toHaveLength(1);
    expect(lista.tiendas).toEqual([
      { code: "mireva-cr", label: "Mireva Costa Rica" },
      { code: "mireva-hn", label: "Mireva Honduras" },
    ]);
    expect(JSON.stringify(lista)).not.toContain(creada.clave);
    expect(JSON.stringify(lista)).not.toContain("key_hash");
  });

  it("valida el nombre, las tiendas y el origen", async () => {
    expect((await POST(req("POST", { nombre: "", tiendas: ["mireva-cr"] }))).status).toBe(400);
    expect((await POST(req("POST", { nombre: "Bot", tiendas: [] }))).status).toBe(400);
    // El Salvador no es una de sus tiendas: no puede dar ese acceso.
    const ajena = await POST(req("POST", { nombre: "Bot", tiendas: ["mireva-sv"] }));
    expect(ajena.status).toBe(400);
    expect((await ajena.json()).error).toMatch(/tú también ves/);
    expect((await POST(req("POST", { nombre: "Bot", tiendas: ["mireva-cr"] }, { origin: "https://otro.example" }))).status).toBe(403);
    expect(db.rows).toHaveLength(0);
  });

  it("el permiso de publicar solo lo da quien lo tiene, y solo en tiendas que la clave lee", async () => {
    const pedir = (publicar: unknown, tiendas = ["mireva-cr"]) => POST(req("POST", { nombre: "Grok Bot", tiendas, publicar }));
    // Quien administra usuarios pero no publica no puede darlo.
    expect((await pedir(["mireva-cr"])).status).toBe(403);
    expect((await (await GET()).json()).publicar).toEqual([]);
    db.identity = { ...admin, permisos: [...admin.permisos, "marketing_publicar"] };
    expect((await (await GET()).json()).publicar).toEqual(["mireva-cr", "mireva-hn"]);
    expect((await pedir(["mireva-hn"])).status).toBe(403); // la clave no lee Honduras
    expect((await pedir("mireva-cr")).status).toBe(403);
    db.identity = { ...admin, permisos: [...admin.permisos, "marketing_publicar", "solo_lectura"] };
    expect((await pedir(["mireva-cr"])).status).toBe(403);
    expect(db.rows).toHaveLength(0);

    db.identity = { ...admin, permisos: [...admin.permisos, "marketing_publicar"] };
    const res = await pedir(["mireva-cr"], ["mireva-cr", "mireva-hn"]);
    expect(res.status).toBe(201);
    expect((await res.json()).key).toMatchObject({ tiendas: ["mireva-cr", "mireva-hn"], tiendas_publicar: ["mireva-cr"] });
    expect(db.events.at(-1)?.[3]).toMatchObject({ publicar: ["mireva-cr"] });
  });

  it("operar en vivo es otro permiso: no viene con el de publicar, solo lo da quien publica y queda anotado con su tope", async () => {
    const pedir = (extra: Record<string, unknown>) => POST(req("POST", { nombre: "Grok Bot", tiendas: ["mireva-cr"], ...extra }));
    expect((await pedir({ operar: ["mireva-cr"] })).status).toBe(403);
    db.identity = { ...admin, permisos: [...admin.permisos, "marketing_publicar"] };
    expect((await pedir({ operar: ["mireva-hn"] })).status).toBe(403); // la clave no lee Honduras
    expect((await pedir({ operar: ["mireva-cr"], tope_diario_usd: 50_000 })).status).toBe(400);
    expect(db.rows).toHaveLength(0);

    const soloPublica = await (await pedir({ publicar: ["mireva-cr"] })).json();
    expect((await findActiveMcpKey(soloPublica.clave))?.operar).toEqual([]);
    const res = await pedir({ operar: ["mireva-cr"], tope_diario_usd: "80" });
    expect(res.status).toBe(201);
    const opera = await res.json();
    expect(opera.key).toMatchObject({ tiendas_publicar: [], tiendas_operar: ["mireva-cr"], presupuesto_max_diario_usd: 80 });
    expect(await findActiveMcpKey(opera.clave)).toMatchObject({ publicar: [], operar: ["mireva-cr"], tope: 80 });
    expect(db.events.at(-1)?.[3]).toMatchObject({ operar: ["mireva-cr"], tope_diario_usd: 80 });
    expect((await (await GET()).json()).tope).toEqual({ defecto: 300, maximo: 10_000 });
  });

  it("los topes se cambian en una clave encendida, sin tocar sus permisos, y solo por quien publica en sus tiendas", async () => {
    const cambiar = (body: unknown, id = "1") =>
      PATCH(new NextRequest(`https://kairo.test/api/mcp-keys/${id}`, { method: "PATCH", body: JSON.stringify(body) }), { params: { id } });
    db.identity = { ...admin, permisos: [...admin.permisos, "marketing_publicar"] };
    const creada = await (await POST(req("POST", { nombre: "Grok", tiendas: ["mireva-cr"], operar: ["mireva-cr"], tope_diario_usd: 20, max_subidas_por_objeto_por_dia: "3" }))).json();
    expect(creada.key).toMatchObject({ presupuesto_max_diario_usd: 20, max_subidas_dia: 3, max_porcentaje_subida: null });
    const res = await cambiar({ tope_diario_usd: 60, tope_gasto_diario_total_por_cuenta_usd: "250", max_porcentaje_por_subida: 20, tiendas: ["mireva-hn"] });
    expect(res.status).toBe(200);
    // Lo que no vino queda igual.
    expect((await res.json()).key).toMatchObject({ tiendas: ["mireva-cr"], presupuesto_max_diario_usd: 60, tope_cuenta_diario_usd: 250, max_subidas_dia: 3, max_porcentaje_subida: 20 });
    expect(await findActiveMcpKey(creada.clave)).toMatchObject({ tope: 60, topes: { cuenta: 250, subidas: 3, porcentaje: 20 } });
    expect(db.events.at(-1)).toMatchObject([null, "Frank", "clave_mcp_topes", { clave_id: 1, antes: { diario: 20 }, despues: { diario: 60, cuenta: 250 } }]);
    expect((await (await cambiar({ max_subidas_por_objeto_por_dia: "" })).json()).key.max_subidas_dia).toBeNull();
    for (const malo of [{ max_subidas_por_objeto_por_dia: 2.5 }, { max_porcentaje_por_subida: 0 }, { tope_gasto_diario_total_por_cuenta_usd: "mil" }, { tope_diario_usd: 50_000 }]) expect((await cambiar(malo)).status).toBe(400);
    db.identity = admin;
    expect((await cambiar({ tope_diario_usd: 300 })).status).toBe(403);
    db.identity = { ...admin, permisos: [...admin.permisos, "marketing_publicar"] };
    await POST(req("POST", { nombre: "Lectora", tiendas: ["mireva-cr"] }));
    expect((await cambiar({ tope_diario_usd: 60 }, "2")).status).toBe(400);
    await borrar("1");
    expect((await cambiar({ tope_diario_usd: 60 })).status).toBe(404);
  });

  it("apaga una clave y lo deja anotado", async () => {
    await POST(req("POST", { nombre: "Grok Bot", tiendas: ["mireva-cr"] }));
    expect((await borrar("abc")).status).toBe(400);
    expect((await borrar("1", { origin: "https://otro.example" })).status).toBe(403);
    const res = await borrar("1");
    expect(res.status).toBe(200);
    expect((await res.json()).key).toMatchObject({ id: 1, revoked_by: "Frank" });
    expect(db.events.at(-1)).toEqual([null, "Frank", "clave_mcp_apagada", { clave_id: 1, nombre: "Grok Bot" }]);
    expect((await borrar("1")).status).toBe(404);
  });

  it("sin la migración lo dice en vez de fallar", async () => {
    db.error = { code: "PGRST205" };
    const lista = await (await GET()).json();
    expect(lista).toMatchObject({ available: false, keys: [] });
    const res = await POST(req("POST", { nombre: "Bot", tiendas: ["mireva-cr"] }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/Pendiente/);
  });
});
