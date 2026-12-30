// La cola del servidor del Publicador, de punta a punta: la base es una
// imitación en memoria (con las mismas reglas que las funciones de la
// migración 20261230120000) y Meta es un fetch de mentira. El módulo que habla
// con Meta es el de verdad: así se ve qué se le manda y cuántas veces.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConjuntoNuevo, ConjuntoPorCrear, Publicacion, PublicacionNueva } from "../lib/marketing-publicador";

const CUENTA = "977543905316404";
const OTRA = "111222333444555";
type Pausa = { hasta: number; motivo: "limite" | "autenticar"; veces: number };
const m = vi.hoisted(() => ({
  reloj: { t: 0 },
  filas: [] as Record<string, unknown>[],
  conjuntos: [] as Record<string, unknown>[],
  creaciones: [] as Array<{ cuenta: string; t: number }>,
  turnos: new Map<string, string>(),
  pausas: new Map<string, unknown>(),
  drive: { leerCreativo: vi.fn(), descargarTramo: vi.fn(), miniaturaDe: vi.fn() },
}));
const filas = () => m.filas as unknown as Publicacion[];
const conjuntos = () => m.conjuntos as unknown as ConjuntoPorCrear[];

vi.mock("../lib/drive-server", async (original) => ({ ...(await original<typeof import("../lib/drive-server")>()), ...m.drive }));
vi.mock("../lib/marketing-publicador-db", async (original) => {
  const real = await original<typeof import("../lib/marketing-publicador-db")>();
  const MARCHA = ["pendiente", "subiendo", "procesando"];
  const f = () => m.filas as unknown as Publicacion[];
  const c = () => m.conjuntos as unknown as ConjuntoPorCrear[];
  const pausada = (cuenta: string) => ((m.pausas.get(cuenta) as Pausa | undefined)?.hasta ?? 0) > m.reloj.t;
  const tomado = (p: Publicacion) => p.tomado_hasta != null && Date.parse(p.tomado_hasta) > m.reloj.t;
  return {
    ...real,
    tablaLista: async () => true,
    pendientesEnConjunto: async (_s: number, adset: string) => f().filter((p) => p.adset_id === adset && MARCHA.includes(p.estado)).length,
    lotesDeArchivos: async (_s: number, campana: string, archivos: string[], estados: string[]) =>
      Array.from(new Set(f().filter((p) => p.campaign_id === campana && archivos.includes(p.drive_file_id) && estados.includes(p.estado)).map((p) => p.lote))),
    guardarLote: async (nuevos: ConjuntoNuevo[], nuevas: PublicacionNueva[], repetir: boolean) => {
      const mismos = (estados: string[]) => nuevas.filter((n) => f().some((p) => p.campaign_id === n.campaign_id && p.drive_file_id === n.drive_file_id && estados.includes(p.estado))).map((n) => n.drive_file_name);
      if (mismos(MARCHA).length) return { enCurso: mismos(MARCHA) };
      if (!repetir && mismos(["creado", "activo"]).length) return { creados: mismos(["creado", "activo"]) };
      const base = c().length;
      nuevos.forEach((n, i) => c().push({ ...n, id: base + i + 1, store_id: nuevas[0].store_id, adset_id: null, estado: "pendiente", intentado_en: null, error: null, aviso: null } as unknown as ConjuntoPorCrear));
      const creadas = nuevas.map(({ conjunto, ...n }) => {
        const fila = {
          ...n, id: f().length + 1, conjunto_id: conjunto == null ? null : base + conjunto + 1, estado: "pendiente", avance: {}, tomado_hasta: null, video_id: null, image_hash: null,
          creative_id: null, ad_id: null, error: null, created_at: new Date(m.reloj.t).toISOString(), en_cola: true, simple: false, intentos: 0, siguiente_intento: null,
        } as unknown as Publicacion;
        f().push(fila);
        return fila;
      });
      return { publicaciones: creadas };
    },
    leerLote: async (_s: number, lote: string) => f().filter((p) => p.lote === lote).map((p) => ({ ...p })),
    conjuntosCreadosEn: async (campana: string) => c().filter((x) => x.campaign_id === campana && x.adset_id).map((x) => x.adset_id as string),
    anunciosDeRenglones: async (adset: string) => f().filter((p) => p.adset_id === adset && p.ad_id).map((p) => p.ad_id as string),
    mismosArchivos: async (_s: number, campana: string, archivos: string[]) =>
      f().filter((p) => p.campaign_id === campana && archivos.includes(p.drive_file_id) && [...MARCHA, "creado", "activo"].includes(p.estado)).map((p) => ({ id: p.id, lote: p.lote, drive_file_id: p.drive_file_id })),
    porTrabajar: async (storeId: number, cuenta: string, ahora: number) =>
      f().filter((p) => p.store_id === storeId && p.account_id === cuenta && p.en_cola && MARCHA.includes(p.estado) && !tomado(p) && (!p.siguiente_intento || Date.parse(p.siguiente_intento) <= ahora)).map((p) => ({ id: p.id, estado: p.estado })),
    proximoTurno: async (_s: number, cuenta: string) => {
      const t = f().filter((p) => p.account_id === cuenta && p.en_cola && MARCHA.includes(p.estado) && p.siguiente_intento).map((p) => Date.parse(p.siguiente_intento as string));
      return t.length ? Math.min(...t) : null;
    },
    tomarPublicacion: async (_s: number, id: number) => {
      const p = f().find((x) => x.id === id);
      if (!p || tomado(p)) return null;
      p.tomado_hasta = new Date(m.reloj.t + 300_000).toISOString();
      return { ...p };
    },
    guardarPublicacion: async (_s: number, id: number, cambios: Partial<Publicacion>, soltar = true) => {
      const p = f().find((x) => x.id === id) as Publicacion;
      Object.assign(p, cambios, soltar ? { tomado_hasta: null } : {});
      return { ...p };
    },
    leerConjunto: async (_s: number, id: number) => ({ ...(c().find((x) => x.id === id) as ConjuntoPorCrear) }),
    conjuntosDeLotes: async (_s: number, lotes: string[]) => c().filter((x) => lotes.includes(x.lote)).map((x) => ({ ...x })),
    guardarConjunto: async (id: number, cambios: Partial<ConjuntoPorCrear>) => void Object.assign(c().find((x) => x.id === id) as object, cambios),
    aplicarAConjunto: async (_s: number, id: number, cambios: Partial<Publicacion>) => f().filter((p) => p.conjunto_id === id && MARCHA.includes(p.estado)).forEach((p) => Object.assign(p, cambios)),
    cuentasConTrabajo: async () =>
      Array.from(new Set(f().filter((p) => p.en_cola && MARCHA.includes(p.estado) && !pausada(p.account_id)).map((p) => p.account_id))).map((cuenta) => ({ storeId: 1, cuenta })),
    tomarCuenta: async (cuenta: string, quien: string) => {
      if (pausada(cuenta) || (m.turnos.has(cuenta) && m.turnos.get(cuenta) !== quien)) return false;
      m.turnos.set(cuenta, quien);
      return true;
    },
    soltarCuenta: async (cuenta: string, quien: string) => void (m.turnos.get(cuenta) === quien && m.turnos.delete(cuenta)),
    reservarCreacion: async (cuenta: string) => {
      const { CREACIONES_MAX, VENTANA_CREACIONES_SEG } = await import("../lib/marketing-publicador");
      const dentro = m.creaciones.filter((x) => x.cuenta === cuenta && x.t > m.reloj.t - VENTANA_CREACIONES_SEG * 1000);
      if (dentro.length >= CREACIONES_MAX) return Math.ceil((dentro[dentro.length - CREACIONES_MAX].t + VENTANA_CREACIONES_SEG * 1000 - m.reloj.t) / 1000);
      m.creaciones.push({ cuenta, t: m.reloj.t });
      return 0;
    },
    pausarCuenta: async (cuenta: string, motivo: Pausa["motivo"], segundos: number) => {
      const antes = m.pausas.get(cuenta) as Pausa | undefined;
      const veces = motivo === "autenticar" ? (antes?.motivo === "autenticar" ? antes.veces + 1 : 1) : 0;
      const hasta = m.reloj.t + segundos * 1000 * (veces ? 2 ** (veces - 1) : 1);
      m.pausas.set(cuenta, { hasta, motivo, veces });
      return new Date(hasta).toISOString();
    },
    pausasDeCuentas: async (cuentas: string[]) =>
      Array.from(m.pausas.entries()).filter(([k]) => cuentas.includes(k) && pausada(k)).map(([cuenta, p]) => ({ cuenta, hasta: new Date((p as Pausa).hasta).toISOString(), motivo: (p as Pausa).motivo })),
  };
});

import { CORRIDA_MS, crearLote, estadoDeLotes, reintentar, reintentarFallidos, trabajarCuenta } from "../lib/marketing-publicador-cola";

/* ------------------------------------------------------------ Meta de mentira */

const ENV = {
  META_CR_GRAPH_VERSION: "v27.0",
  META_CR_ACCESS_TOKEN: "TOKEN",
  META_CR_APP_ID: "1",
  META_CR_APP_SECRET: "s",
  META_CR_BUSINESS_ID: "2",
  META_CR_AD_ACCOUNT_IDS: `${CUENTA},${OTRA}`,
} as unknown as NodeJS.ProcessEnv;
type Respuesta = { status?: number; json: unknown };
const llamadas: Array<{ ruta: string; params: Record<string, string>; t: number }> = [];
let trampa: ((ruta: string, params: Record<string, string>) => Respuesta | "corte" | "corte-tras-crear" | null) | null = null;
let siguienteId = 0;
const enMeta = { conjuntos: [] as Array<Record<string, string>>, anuncios: [] as Array<Record<string, unknown>> };
const CAMPANAS = [
  { id: "111", name: "CBO", effective_status: "ACTIVE", daily_budget: "5000" },
  { id: "112", name: "ABO", effective_status: "ACTIVE" },
];
let origenTotal = false;

const fetcher = (async (entrada: string | URL, init?: RequestInit) => {
  const url = new URL(String(entrada));
  const params: Record<string, string> = {};
  url.searchParams.forEach((v, k) => (params[k] = v));
  if (init?.body instanceof FormData) init.body.forEach((v, k) => typeof v === "string" && (params[k] = v));
  else if (typeof init?.body === "string") new URLSearchParams(init.body).forEach((v, k) => (params[k] = v));
  const metodo = init?.method ?? "GET";
  const ruta = `${metodo} ${url.pathname.replace(/^\/v[\d.]+/, "")}`;
  llamadas.push({ ruta, params, t: m.reloj.t });
  m.reloj.t += 1000;
  const responder = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  const forzada = trampa?.(ruta, params) ?? null;
  if (forzada === "corte") throw new TypeError("fetch failed");
  if (forzada && forzada !== "corte-tras-crear") return responder(forzada.json, forzada.status ?? 400);
  const creado = (() => {
    if (/^GET \/act_\d+\/campaigns$/.test(ruta)) return { data: CAMPANAS };
    if (/^GET \/act_\d+$/.test(ruta)) return { id: params.id ?? url.pathname.split("/").pop(), name: "CR4", account_status: 1, currency: "USD", min_daily_budget: 100 };
    if (ruta === "GET /") return Object.fromEntries((params.ids ?? "").split(",").map((id) => [id, { id, name: "CR4", account_status: 1, currency: "USD", min_daily_budget: 100 }]));
    if (/^GET \/act_\d+\/adsets$/.test(ruta)) {
      const base = [
        { id: "222", name: "Base", campaign_id: "111", effective_status: "ACTIVE", status: "ACTIVE", created_time: "2026-01-01T00:00:00Z" },
        { id: "223", name: "Base ABO", campaign_id: "112", effective_status: "ACTIVE", status: "ACTIVE", ...(origenTotal ? { lifetime_budget: "90000" } : { daily_budget: "2000" }), created_time: "2026-01-01T00:00:00Z" },
        ...enMeta.conjuntos,
      ];
      const f = JSON.parse(params.filtering ?? "[]") as Array<{ field: string; value: string[] }>;
      return { data: base.filter((a) => f.every((x) => (x.field === "campaign.id" ? x.value.includes(a.campaign_id) : x.field.endsWith("id") ? x.value.includes(a.id) : true))) };
    }
    if (/^GET \/act_\d+\/ads$/.test(ruta)) {
      if (params.filtering?.includes('"id"'))
        return { data: [{ id: "333", name: "Plantilla", creative: { id: "444", object_story_spec: { page_id: "9", link_data: { link: "https://x.com/p", message: "Hola", name: "T", call_to_action: { type: "SHOP_NOW", value: { link: "https://x.com/p" } } } } } }] };
      const f = JSON.parse(params.filtering ?? "[]") as Array<{ field: string; value: string[] }>;
      return { data: enMeta.anuncios.filter((a) => f.every((x) => x.field !== "adset.id" || x.value.includes(String(a.adset_id)))) };
    }
    if (/\/copies$/.test(ruta)) {
      const id = String(8_000_000 + ++siguienteId);
      enMeta.conjuntos.push({ id, name: ruta.includes("223") ? "Base ABO" : "Base", campaign_id: params.campaign_id, status: "PAUSED", effective_status: "PAUSED", source_adset_id: ruta.split("/")[1], created_time: new Date(m.reloj.t).toISOString() });
      return { copied_adset_id: id };
    }
    if (/^POST \/8\d{6}$/.test(ruta)) {
      Object.assign(enMeta.conjuntos.find((a) => a.id === url.pathname.split("/").pop()) ?? {}, params);
      return { success: true };
    }
    if (/adimages$/.test(ruta)) return { images: { bytes: { hash: `aaaabbbbcccc${String(++siguienteId).padStart(4, "0")}` } } };
    if (/adcreatives$/.test(ruta)) return { id: String(6_000_000 + ++siguienteId) };
    if (/^POST \/act_\d+\/ads$/.test(ruta)) {
      const id = String(7_000_000 + ++siguienteId);
      enMeta.anuncios.push({ id, name: params.name, adset_id: params.adset_id, creative: { id: JSON.parse(params.creative).creative_id }, status: params.status, created_time: new Date(m.reloj.t).toISOString() });
      return { id };
    }
    return null;
  })();
  if (forzada === "corte-tras-crear") throw new TypeError("fetch failed");
  return creado ? responder(creado) : responder({ error: { code: 100, message: `sin regla: ${ruta}` } }, 400);
}) as unknown as typeof fetch;

const deps = () => ({ store: "mireva-cr", env: ENV, fetcher, now: () => m.reloj.t });
const reloj = { ahora: () => m.reloj.t, dormir: async (ms: number) => void (m.reloj.t += ms) };
const corrida = (cuenta = CUENTA) => trabajarCuenta({ storeId: 1, cuenta }, m.reloj.t + CORRIDA_MS, undefined, reloj, deps());
/** El cron: una corrida por minuto hasta que no quede nada, o hasta `minutos`. */
async function correr(minutos = 60, cuenta = CUENTA) {
  for (let i = 0; i < minutos && filas().some((p) => p.en_cola && ["pendiente", "subiendo", "procesando"].includes(p.estado)); i++) {
    const inicio = m.reloj.t;
    await corrida(cuenta);
    m.reloj.t = Math.max(m.reloj.t, inicio + 60_000);
  }
}
const creacionesDe = () => llamadas.filter((l) => /^POST .*(\/copies|\/adsets|\/adcreatives|\/ads)$/.test(l.ruta));
const archivo = (i: number) => `ARCHIVO_${String(i).padStart(4, "0")}_abcdefghijk`;
const pedido = (n: number, destino: Record<string, unknown> = { tipo: "conjunto", adsetId: "222" }, desde = 0) => ({
  cuenta: CUENTA,
  plantillaAd: "333",
  archivos: Array.from({ length: n }, (_, i) => ({ id: archivo(desde + i), nombre: "" })),
  textos: {},
  destino,
});
const NUEVO_CBO = { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "Creativos" };
const NUEVO_ABO = { tipo: "conjunto_nuevo", campaignId: "112", adsetOrigen: "223", nombre: "Creativos", presupuesto: 1500 };
const armar = (p: unknown, repetir = false) => crearLote({ storeId: 1, autor: "mcp-3:Grok Bot", pedido: p as Parameters<typeof crearLote>[0]["pedido"], repetir }, deps());

beforeEach(() => {
  vi.clearAllMocks();
  m.reloj.t = Date.parse("2026-12-30T10:00:00Z");
  m.filas.length = 0;
  m.conjuntos.length = 0;
  m.creaciones.length = 0;
  m.turnos.clear();
  m.pausas.clear();
  llamadas.length = 0;
  enMeta.conjuntos.length = 0;
  enMeta.anuncios.length = 0;
  trampa = null;
  origenTotal = false;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  m.drive.leerCreativo.mockImplementation(async (id: string) => ({ id, name: `${id}.jpg`, mimeType: "image/jpeg", tipo: "imagen", size: 4, md5: `md5-${id}`, problemas: [] }));
  m.drive.descargarTramo.mockResolvedValue(Buffer.from("foto"));
});

describe("armar un lote", () => {
  it("no escribe nada en Meta: solo lee y deja la cola", async () => {
    const { publicaciones } = await armar(pedido(3, NUEVO_CBO));
    expect(publicaciones).toHaveLength(3);
    expect(llamadas.every((l) => l.ruta.startsWith("GET "))).toBe(true);
    expect(filas()[0]).toMatchObject({ en_cola: true, adset_id: null, adset_nuevo: true, ad_name: archivo(0), created_by: "mcp-3:Grok Bot" });
  });

  it("ABO: sin presupuesto diario, 400; por debajo del mínimo de la cuenta, 400; con él, se acepta", async () => {
    await expect(armar(pedido(1, { ...NUEVO_ABO, presupuesto: undefined }))).rejects.toMatchObject({ status: 400, texto: expect.stringMatching(/falta el presupuesto diario/) });
    await expect(armar(pedido(1, { ...NUEVO_ABO, presupuesto: 99 }))).rejects.toMatchObject({ status: 400, texto: expect.stringMatching(/mínimo de esta cuenta es USD 1,00/) });
    expect(filas()).toHaveLength(0);
    await armar(pedido(1, NUEVO_ABO));
    expect(conjuntos()[0]).toMatchObject({ daily_budget: 1500, campaign_id: "112" });
  });

  it("CBO: un presupuesto en el conjunto nuevo se rechaza con 400", async () => {
    await expect(armar(pedido(1, { ...NUEVO_CBO, presupuesto: 1500 }))).rejects.toMatchObject({ status: 400, texto: expect.stringMatching(/CBO/) });
  });

  it("no copia un conjunto con presupuesto total: Meta no deja pasarlo a diario", async () => {
    origenTotal = true;
    await expect(armar(pedido(1, NUEVO_ABO))).rejects.toMatchObject({ status: 409, texto: expect.stringMatching(/presupuesto total/) });
  });

  it("200 archivos van a 4 conjuntos de 50, cada uno con su presupuesto", async () => {
    const r = await armar(pedido(200, NUEVO_ABO));
    expect(r.conjuntos).toEqual(["Creativos 1/4", "Creativos 2/4", "Creativos 3/4", "Creativos 4/4"]);
    expect(conjuntos().map((c) => c.daily_budget)).toEqual([1500, 1500, 1500, 1500]);
    expect([1, 2, 3, 4].map((id) => filas().filter((p) => p.conjunto_id === id).length)).toEqual([50, 50, 50, 50]);
  });

  it("en un conjunto existente cuentan también los que ya esperan en la cola", async () => {
    await armar(pedido(45));
    await expect(armar(pedido(6, undefined, 100))).rejects.toMatchObject({ status: 409, texto: expect.stringMatching(/45 anuncios.*caben 5 más/) });
  });

  it("el mismo pedido dos veces no duplica: dice qué lote lo tiene", async () => {
    const { lote } = await armar(pedido(2));
    await expect(armar(pedido(2))).rejects.toMatchObject({ status: 409, texto: expect.stringContaining(lote) });
    await correr();
    await expect(armar(pedido(2))).rejects.toMatchObject({ texto: expect.stringMatching(/Ya se publicaron en esa campaña/) });
    expect((await armar(pedido(2), true)).publicaciones).toHaveLength(2);
  });
});

describe("crear en Meta, siempre en pausa", () => {
  it("CBO: copia el conjunto en pausa y no le manda ningún presupuesto", async () => {
    await armar(pedido(2, NUEVO_CBO));
    await correr();
    const copia = llamadas.find((l) => l.ruta === "POST /222/copies")!;
    expect(copia.params).toMatchObject({ campaign_id: "111", status_option: "PAUSED", deep_copy: "false" });
    expect(llamadas.filter((l) => "daily_budget" in l.params)).toHaveLength(0);
    expect(enMeta.conjuntos).toHaveLength(1);
    expect(filas().every((p) => p.estado === "creado" && p.adset_id === enMeta.conjuntos[0].id)).toBe(true);
    expect(enMeta.anuncios.map((a) => a.status)).toEqual(["PAUSED", "PAUSED"]);
  });

  it("ABO: tras copiar, le pone nombre, presupuesto y pausa antes de crear ningún anuncio", async () => {
    await armar(pedido(1, NUEVO_ABO));
    await correr();
    const escritas = llamadas.filter((l) => l.ruta.startsWith("POST ")).map((l) => l.ruta);
    expect(escritas.slice(0, 2)).toEqual(["POST /223/copies", `POST /${enMeta.conjuntos[0].id}`]);
    expect(llamadas.find((l) => l.ruta === `POST /${enMeta.conjuntos[0].id}`)!.params).toEqual({ name: "Creativos", daily_budget: "1500", status: "PAUSED" });
    expect(filas()[0].estado).toBe("creado");
  });

  it("ABO: si Meta no acepta el presupuesto, no crea anuncios ahí y avisa de no activarlo", async () => {
    await armar(pedido(2, NUEVO_ABO));
    trampa = (ruta) => (/^POST \/8\d+$/.test(ruta) ? { json: { error: { code: 100, message: "bad budget" } } } : null);
    await correr();
    expect(enMeta.anuncios).toHaveLength(0);
    expect(filas().map((p) => p.estado)).toEqual(["error", "error"]);
    expect(filas()[0].error).toMatch(/se creó en pausa.*no lo actives/);
    // Reintentar retoma ESE conjunto: no copia otro.
    trampa = null;
    expect(await reintentarFallidos(1, filas()[0].lote)).toEqual({ reencolados: 2, ocupados: 0, repuestos: 0 });
    await correr();
    expect(enMeta.conjuntos).toHaveLength(1);
    expect(enMeta.conjuntos[0].daily_budget).toBe("1500");
    expect(filas().every((p) => p.estado === "creado")).toBe(true);
  });

  it("si se corta la red justo al copiar el conjunto, lo busca y no crea otro", async () => {
    await armar(pedido(1, NUEVO_CBO));
    let cortes = 1;
    trampa = (ruta) => (ruta.endsWith("/copies") && cortes-- > 0 ? "corte-tras-crear" : null);
    await correr();
    expect(llamadas.filter((l) => l.ruta.endsWith("/copies"))).toHaveLength(1);
    expect(enMeta.conjuntos).toHaveLength(1);
    expect(filas()[0]).toMatchObject({ estado: "creado", adset_id: enMeta.conjuntos[0].id });
  });

  it("si se corta la red justo al crear el anuncio, lo encuentra y no lo duplica", async () => {
    await armar(pedido(1));
    let cortes = 1;
    trampa = (ruta) => (/^POST \/act_\d+\/ads$/.test(ruta) && cortes-- > 0 ? "corte-tras-crear" : null);
    await correr();
    expect(enMeta.anuncios).toHaveLength(1);
    expect(filas()[0]).toMatchObject({ estado: "creado", ad_id: enMeta.anuncios[0].id });
  });
});

describe("nunca toma por propio lo de otro lote", () => {
  it("si la copia se perdió sin crearse, no adopta el conjunto que otro lote acaba de crear del mismo original", async () => {
    await armar(pedido(1, NUEVO_ABO));
    await correr();
    const deA = enMeta.conjuntos[0].id;
    await armar(pedido(1, { ...NUEVO_ABO, presupuesto: 9900 }, 50));
    let cortes = 1;
    trampa = (ruta) => (ruta.endsWith("/copies") && cortes-- > 0 ? "corte" : null);
    await correr();
    expect(enMeta.conjuntos).toHaveLength(2);
    expect(enMeta.conjuntos.map((a) => a.daily_budget)).toEqual(["1500", "9900"]);
    expect(filas()[0].adset_id).toBe(deA);
    expect(filas()[1].adset_id).toBe(enMeta.conjuntos[1].id);
  });

  it("tampoco un conjunto ajeno a Kairo: ni con otro nombre ni nacido mucho después", async () => {
    await armar(pedido(1, NUEVO_CBO));
    let cortes = 1;
    trampa = (ruta) => {
      if (!ruta.endsWith("/copies") || cortes-- <= 0) return null;
      const ajeno = { campaign_id: "111", status: "PAUSED", source_adset_id: "222" };
      enMeta.conjuntos.push({ ...ajeno, id: "9000001", name: "Base - Copy", created_time: new Date(m.reloj.t).toISOString() });
      enMeta.conjuntos.push({ ...ajeno, id: "9000002", name: "Base", created_time: new Date(m.reloj.t + 3_600_000).toISOString() });
      return "corte";
    };
    await correr();
    expect(filas()[0].adset_id).toMatch(/^8/);
    expect(filas()[0].estado).toBe("creado");
  });

  it("dos lotes con el mismo nombre de anuncio en un conjunto: cada renglón queda con el suyo", async () => {
    const conNombre = (i: number) => ({ ...pedido(1, undefined, i), archivos: [{ id: archivo(i), nombre: "Video 1" }] });
    await armar(conNombre(0));
    await armar(conNombre(1));
    // El segundo crea su creativo y se corta antes del anuncio: al volver, en el conjunto ya está el del primero.
    let anuncios = 0;
    trampa = (ruta) => (/^POST \/act_\d+\/ads$/.test(ruta) && ++anuncios === 2 ? "corte" : null);
    await correr();
    expect(enMeta.anuncios).toHaveLength(2);
    expect(new Set(filas().map((p) => p.ad_id)).size).toBe(2);
  });
});

describe("pedidos repetidos", () => {
  it("el mismo pedido con el mismo id devuelve el lote guardado, aunque ya haya terminado", async () => {
    const lote = "0f0f0f0f-0000-4000-8000-0000000000aa";
    const pedir = () => crearLote({ storeId: 1, autor: "1:Persona A", pedido: pedido(2) as unknown as Parameters<typeof crearLote>[0]["pedido"], repetir: true, lote }, deps());
    await pedir();
    await correr();
    const otra = await pedir();
    expect(otra).toMatchObject({ lote, publicaciones: [{ id: 1, estado: "creado" }, { id: 2, estado: "creado" }] });
    expect(filas()).toHaveLength(2);
  });

  it("no reintenta un fallido cuyo archivo ya se volvió a pedir en otro lote", async () => {
    const { lote } = await armar(pedido(2));
    trampa = (ruta) => (ruta.endsWith("/adcreatives") ? { json: { error: { code: 100, message: "no" } } } : null);
    await correr();
    trampa = null;
    await armar(pedido(1));
    await correr();
    expect(await reintentar(1, 1, false)).toEqual({ repuesto: true });
    expect(filas()[0].tomado_hasta).toBeNull();
    expect(await reintentarFallidos(1, lote)).toEqual({ reencolados: 1, ocupados: 0, repuestos: 1 });
    await correr();
    expect(enMeta.anuncios).toHaveLength(2);
  });
});

it("si se descarta el lote con el conjunto ya creado, avisa que quedó en Meta con el presupuesto del original", async () => {
  await armar(pedido(2, NUEVO_ABO));
  trampa = (ruta) => (/^POST \/8\d+$/.test(ruta) ? { status: 500, json: { error: { code: 2, is_transient: true } } } : null);
  await corrida();
  expect((await estadoDeLotes(1, filas()))[0].avisos).toEqual([]);
  filas().forEach((p) => (p.estado = "cancelado"));
  const [{ avisos }] = await estadoDeLotes(1, filas());
  expect(avisos).toEqual([expect.stringMatching(/«Base ABO» \(8\d+\).*sin anuncios, todavía con el presupuesto del conjunto original/)]);
});

describe("ritmo por cuenta", () => {
  it("nunca pasa de 25 creaciones en cinco minutos, y termina los 60 anuncios sin errores", async () => {
    await armar(pedido(60, NUEVO_CBO));
    const inicio = m.reloj.t;
    await correr(120);
    const tiempos = creacionesDe().map((l) => l.t);
    expect(tiempos).toHaveLength(2 + 60 * 2);
    for (const t of tiempos) expect(tiempos.filter((x) => x >= t && x < t + 300_000).length).toBeLessThanOrEqual(25);
    expect(filas().every((p) => p.estado === "creado" && p.intentos === 0 && !p.error)).toBe(true);
    // 122 creaciones de a 25: al menos cuatro ventanas de espera.
    expect(m.reloj.t - inicio).toBeGreaterThanOrEqual(4 * 300_000);
  });

  it("dos corridas a la vez no trabajan la misma cuenta", async () => {
    await armar(pedido(4));
    const [a, b] = await Promise.all([corrida(), corrida()]);
    expect([a.cuentas, b.cuentas].sort()).toEqual([0, 1]);
    expect(enMeta.anuncios).toHaveLength(4);
    expect(m.turnos.size).toBe(0);
  });
});

describe("frenos de Meta", () => {
  const RETENIDA = { status: 400, json: { error: { code: 31, error_subcode: 3858385, message: "Please authenticate your account", type: "OAuthException" } } };

  it("31 / 3858385: pausa la cuenta entera, sin error ni intentos gastados, y sigue sola al levantarse", async () => {
    await armar(pedido(5));
    trampa = (ruta) => (ruta.endsWith("/adcreatives") ? RETENIDA : null);
    const r = await corrida();
    expect(r.pausas).toMatchObject([{ cuenta: CUENTA, motivo: "autenticar" }]);
    // Se detiene en el primer rechazo: no insiste con los otros cuatro.
    expect(llamadas.filter((l) => l.ruta.endsWith("/adcreatives"))).toHaveLength(1);
    expect(filas().every((p) => p.intentos === 0 && p.error === null && p.estado !== "error")).toBe(true);
    const [estado] = await estadoDeLotes(1, filas());
    expect(estado.pausa).toMatchObject({ cuenta: CUENTA, motivo: "autenticar" });

    // En pausa no se le pide nada a Meta.
    const antes = llamadas.length;
    await corrida();
    expect(llamadas).toHaveLength(antes);

    // Si sigue retenida, la siguiente pausa dura el doble.
    const primera = (m.pausas.get(CUENTA) as Pausa).hasta - m.reloj.t;
    m.reloj.t = (m.pausas.get(CUENTA) as Pausa).hasta + 1000;
    await corrida();
    expect((m.pausas.get(CUENTA) as Pausa).hasta - m.reloj.t).toBeGreaterThan(primera);

    trampa = null;
    m.reloj.t = (m.pausas.get(CUENTA) as Pausa).hasta + 1000;
    await correr();
    expect(filas().every((p) => p.estado === "creado")).toBe(true);
    expect(enMeta.anuncios).toHaveLength(5);
  });

  it("el límite de solicitudes también pausa la cuenta sin gastar intentos", async () => {
    await armar(pedido(2));
    let veces = 1;
    trampa = (ruta) => (ruta.endsWith("/adimages") && veces-- > 0 ? { status: 400, json: { error: { code: 80004, message: "limit" } } } : null);
    expect((await corrida()).pausas).toMatchObject([{ motivo: "limite" }]);
    expect(filas()[0]).toMatchObject({ intentos: 0, error: null });
    m.reloj.t = (m.pausas.get(CUENTA) as Pausa).hasta + 1000;
    await correr();
    expect(filas().every((p) => p.estado === "creado")).toBe(true);
  });
});

describe("fallos y reintentos", () => {
  it("un fallo pasajero se reintenta solo cinco veces y luego queda con error; uno definitivo, enseguida", async () => {
    await armar(pedido(2));
    trampa = (ruta, p) => (ruta.endsWith("/adcreatives") && p.name?.includes(archivo(0)) ? { status: 500, json: { error: { code: 2, is_transient: true, message: "x" } } } : null);
    await correr(200);
    const intentos = llamadas.filter((l) => l.ruta.endsWith("/adcreatives") && l.params.name?.includes(archivo(0)));
    expect(intentos).toHaveLength(5);
    expect(filas().map((p) => p.estado)).toEqual(["error", "creado"]);

    // Reintentar solo toca el fallido.
    trampa = null;
    expect(await reintentarFallidos(1, filas()[0].lote)).toEqual({ reencolados: 1, ocupados: 0, repuestos: 0 });
    await correr();
    expect(filas().every((p) => p.estado === "creado")).toBe(true);
    expect(enMeta.anuncios).toHaveLength(2);
    expect(await reintentarFallidos(1, filas()[0].lote)).toEqual({ reencolados: 0, ocupados: 0, repuestos: 0 });
    expect(await reintentarFallidos(1, "0f0f0f0f-0000-4000-8000-000000000001")).toBeNull();
  });

  it("un anuncio que quedó a medias antes de la cola vuelve a ella con «Continuar»; uno creado no se toca", async () => {
    await armar(pedido(2));
    Object.assign(filas()[0], { en_cola: false, estado: "subiendo" });
    Object.assign(filas()[1], { en_cola: false, estado: "creado", ad_id: "7" });
    expect(await reintentar(1, 1, true)).toMatchObject({ publicacion: { en_cola: true, simple: true, estado: "subiendo" } });
    expect(await reintentar(1, 2, false)).toMatchObject({ publicacion: { en_cola: false, estado: "creado" } });
  });
});

it("la cola nunca activa: no importa la función que enciende anuncios ni escribe ACTIVE", () => {
  const codigo = readFileSync("lib/marketing-publicador-cola.ts", "utf8");
  expect(codigo).not.toMatch(/activarPublicacion|"ACTIVE"/);
});
