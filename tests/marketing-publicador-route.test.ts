// La ruta del Publicador: quién entra y qué reglas hace cumplir antes de
// tocar Meta. Lo que se le manda a Meta está en marketing-publicador-server.test.ts.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cumple, exigenciaDe } from "../lib/permisos";

const mocks = vi.hoisted(() => ({
  identity: null as null | { id: number; nombre: string; permisos: string[]; tiendas: string[] },
  db: {
    tablaLista: vi.fn(),
    guardarLote: vi.fn(),
    pendientesEnConjunto: vi.fn(),
    lotesDeArchivos: vi.fn(),
    mismosArchivos: vi.fn(),
    leerConjunto: vi.fn(),
    conjuntosDeLotes: vi.fn(),
    pausasDeCuentas: vi.fn(),
    publicacionesEnMarcha: vi.fn(),
    porTrabajar: vi.fn(),
    cancelarLoRestante: vi.fn(),
    leerLote: vi.fn(),
    leerPublicaciones: vi.fn(),
    publicacionesRecientes: vi.fn(),
    tomarPublicacion: vi.fn(),
    guardarPublicacion: vi.fn(),
    publicadosPorMd5: vi.fn(),
  },
  meta: {
    cuentasDelPublicador: vi.fn(),
    permisoDeEscritura: vi.fn(),
    campanasDestino: vi.fn(),
    conjuntosDestino: vi.fn(),
    anunciosDeCampana: vi.fn(),
    anunciosDeConjunto: vi.fn(),
    leerPlantilla: vi.fn(),
    leerDestino: vi.fn(),
    copiarConjunto: vi.fn(),
    crearConjuntoWhatsapp: vi.fn(),
    avanzarPublicacion: vi.fn(),
    activarPublicacion: vi.fn(),
    estadosEnMeta: vi.fn(),
    volumenDeAnuncios: vi.fn(),
  },
  drive: { leerCreativo: vi.fn(), driveConfigurado: vi.fn(), listarCreativos: vi.fn() },
}));

vi.mock("@/lib/identidad", () => ({ identidadActual: () => mocks.identity }));
vi.mock("@/lib/stores", () => ({
  getRequiredStoreFromSearchParams: (params: URLSearchParams) =>
    params.get("store") === "mireva-cr" ? { id: 1, code: "mireva-cr" } : params.get("store") === "mireva-hn" ? { id: 2, code: "mireva-hn" } : null,
}));
vi.mock("@/lib/tiktok-diario", () => ({ anunciantesTiktok: async () => [] }));
vi.mock("@/lib/marketing-publicador-db", async (original) => ({
  ...(await original<typeof import("../lib/marketing-publicador-db")>()),
  ...mocks.db,
}));
vi.mock("@/lib/marketing-publicador-server", async (original) => ({
  ...(await original<typeof import("../lib/marketing-publicador-server")>()),
  ...mocks.meta,
}));
vi.mock("@/lib/drive-server", async (original) => ({ ...(await original<typeof import("../lib/drive-server")>()), ...mocks.drive }));

import { GET, POST } from "@/app/api/marketing/publicador/route";
import { GET as carpeta } from "@/app/api/marketing/publicador/carpeta/route";

const PUBLICADOR = { id: 5, nombre: "Persona A", permisos: ["marketing", "marketing_publicar"], tiendas: ["mireva-cr"] };
const ARCHIVO = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const get = (consulta = "") => new NextRequest(`http://x/api/marketing/publicador?store=mireva-cr${consulta}`);
const post = (cuerpo: unknown, store = "mireva-cr") =>
  new NextRequest(`http://x/api/marketing/publicador?store=${store}`, { method: "POST", body: JSON.stringify(cuerpo), headers: { "content-type": "application/json" } });
const lote = (extra: Record<string, unknown> = {}) => ({
  accion: "lote",
  cuenta: "977543905316404",
  destino: { tipo: "conjunto", adsetId: "222" },
  plantillaAd: "333",
  archivos: [{ id: ARCHIVO, nombre: "BATANA_1512_A 1" }],
  ...extra,
});
const fila = (extra: Record<string, unknown> = {}) => ({
  id: 7,
  lote: "0f0f0f0f-0000-4000-8000-000000000001",
  account_id: "977543905316404",
  campaign_id: "111",
  campaign_name: "CBO X",
  adset_id: "222",
  adset_name: "Conj",
  adset_nuevo: false,
  drive_file_id: ARCHIVO,
  drive_file_name: "a.mp4",
  drive_size: 100,
  tipo: "video",
  ad_name: "BATANA_1512_A 1",
  ad_id: null,
  estado: "pendiente",
  avance: {},
  error: null,
  creative_id: null,
  created_by: "5:Persona A",
  created_at: "2026-12-15T10:00:00Z",
  activated_by: null,
  activated_at: null,
  conjunto_id: null,
  en_cola: true,
  simple: false,
  intentos: 0,
  siguiente_intento: null,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity = { ...PUBLICADOR };
  mocks.db.tablaLista.mockResolvedValue(true);
  mocks.db.pendientesEnConjunto.mockResolvedValue(0);
  mocks.db.lotesDeArchivos.mockResolvedValue([]);
  mocks.db.mismosArchivos.mockResolvedValue([]);
  mocks.db.conjuntosDeLotes.mockResolvedValue([]);
  mocks.db.pausasDeCuentas.mockResolvedValue([]);
  mocks.db.porTrabajar.mockResolvedValue([]);
  mocks.db.guardarLote.mockImplementation(async (_c: unknown, filas: Array<Record<string, unknown>>) => ({ publicaciones: filas.map((f, i) => fila({ ...f, id: 10 + i })) }));
  mocks.db.guardarPublicacion.mockImplementation(async (_s: number, id: number, cambios: Record<string, unknown>) => fila({ id, ...cambios }));
  mocks.meta.cuentasDelPublicador.mockResolvedValue([{ id: "977543905316404", nombre: "CR4", activa: true, moneda: "USD", presupuestoMinimo: 100 }]);
  mocks.meta.leerPlantilla.mockResolvedValue({ adId: "333" });
  mocks.meta.leerDestino.mockResolvedValue({
    conjunto: { id: "222", nombre: "Conj", campaignId: "111", destino: "WEBSITE", whatsapp: null },
    campana: { id: "111", nombre: "CBO X", cbo: true, estado: "ACTIVE" },
    anuncios: 10,
  });
  mocks.meta.campanasDestino.mockResolvedValue([{ id: "111", nombre: "CBO X", cbo: true, estado: "ACTIVE" }, { id: "112", nombre: "ABO Y", cbo: false, estado: "ACTIVE" }]);
  mocks.meta.estadosEnMeta.mockResolvedValue(new Map());
  mocks.drive.leerCreativo.mockResolvedValue({ id: ARCHIVO, name: "a.mp4", md5: "m", size: 100, tipo: "video", problemas: [] });
});

describe("quién entra al Publicador", () => {
  it("la ruta entera pide su permiso propio en el middleware", () => {
    const regla = exigenciaDe("/api/marketing/publicador/carpeta");
    expect(regla).toEqual({ tipo: "permiso", alguno: ["marketing_publicar"] });
    expect(cumple(regla, ["marketing"])).toBe(false);
    expect(cumple(regla, ["marketing_publicar"])).toBe(true);
  });

  it("sin el permiso de publicar, sin Marketing, sin la tienda o en solo lectura: 403 y nada se consulta", async () => {
    for (const identidad of [
      null,
      { ...PUBLICADOR, permisos: ["marketing"] },
      { ...PUBLICADOR, permisos: ["marketing_publicar"] },
      { ...PUBLICADOR, tiendas: ["mireva-hn"] },
      { ...PUBLICADOR, permisos: [...PUBLICADOR.permisos, "solo_lectura"] },
    ]) {
      mocks.identity = identidad;
      expect((await GET(get())).status).toBe(403);
      expect((await POST(post(lote()))).status).toBe(403);
      expect((await carpeta(new NextRequest(`http://x/api/marketing/publicador/carpeta?store=mireva-cr&enlace=${ARCHIVO}`))).status).toBe(403);
    }
    expect(mocks.meta.cuentasDelPublicador).not.toHaveBeenCalled();
    expect(mocks.drive.listarCreativos).not.toHaveBeenCalled();
    expect(mocks.db.guardarLote).not.toHaveBeenCalled();
  });

  it("el estado dice qué token de Meta no puede crear anuncios, por su nombre y sin su valor", async () => {
    mocks.drive.driveConfigurado.mockReturnValue({ listo: true, motivo: null });
    mocks.meta.permisoDeEscritura.mockResolvedValue({ permiso: "no", sinPermiso: ["META_CR_2_ACCESS_TOKEN"] });
    const res = await GET(get());
    expect(res.status).toBe(200);
    const cuerpo = await res.json();
    expect(cuerpo.meta).toMatchObject({ listo: true, permiso: "no", sinPermiso: ["META_CR_2_ACCESS_TOKEN"], incompleto: [] });
  });

  it("no acepta un cuerpo que nombra otra tienda", async () => {
    const res = await POST(post({ ...lote(), store: "mireva-hn" }));
    expect(res.status).toBe(400);
    expect(mocks.db.guardarLote).not.toHaveBeenCalled();
  });
});

describe("leer la carpeta", () => {
  it("el filtro, el tipo y el orden llegan a Drive; sin ellos, la carpeta entera por nombre", async () => {
    mocks.drive.listarCreativos.mockResolvedValue({ creativos: [], incompleta: true });
    mocks.db.publicadosPorMd5.mockResolvedValue(new Map());
    const pedir = (extra: string) => carpeta(new NextRequest(`http://x/api/marketing/publicador/carpeta?store=mireva-cr&enlace=${ARCHIVO}${extra}`));

    const res = await pedir("&buscar=%20Sugar%20%200209&tipo=video&orden=reciente");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ incompleta: true, creativos: [] });
    expect(mocks.drive.listarCreativos).toHaveBeenLastCalledWith(ARCHIVO, undefined, { palabras: ["sugar", "0209"], tipo: "video", orden: "reciente" });

    await pedir("&tipo=todos&orden=otro");
    expect(mocks.drive.listarCreativos).toHaveBeenLastCalledWith(ARCHIVO, undefined, { palabras: [], tipo: null, orden: "nombre" });
  });
});

describe("elegir la plantilla", () => {
  it("lee los anuncios de toda la campaña; sin campaña, los de un conjunto; sin ninguno, nada", async () => {
    mocks.meta.anunciosDeCampana.mockResolvedValue([{ id: "1", conjuntoId: "223" }]);
    mocks.meta.anunciosDeConjunto.mockResolvedValue([{ id: "2", conjuntoId: "222" }]);

    const deCampana = await GET(get("&ver=anuncios&cuenta=977543905316404&campana=111&conjunto=222"));
    expect(await deCampana.json()).toEqual({ anuncios: [{ id: "1", conjuntoId: "223" }] });
    expect(mocks.meta.anunciosDeCampana).toHaveBeenCalledWith("977543905316404", "111", expect.objectContaining({ store: "mireva-cr" }));
    expect(mocks.meta.anunciosDeConjunto).not.toHaveBeenCalled();

    const deConjunto = await GET(get("&ver=anuncios&cuenta=977543905316404&conjunto=222"));
    expect(await deConjunto.json()).toEqual({ anuncios: [{ id: "2", conjuntoId: "222" }] });

    expect((await GET(get("&ver=anuncios&cuenta=977543905316404&campana=no-es-id"))).status).toBe(400);
    expect(mocks.meta.anunciosDeCampana).toHaveBeenCalledTimes(1);
  });
});

describe("armar un lote", () => {
  it("en un conjunto existente anota un renglón por archivo, con quién lo pidió, y no crea nada en Meta", async () => {
    const res = await POST(post(lote()));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.publicaciones).toHaveLength(1);
    expect(mocks.db.guardarLote.mock.calls[0][1][0]).toMatchObject({
      store_id: 1,
      account_id: "977543905316404",
      campaign_id: "111",
      adset_id: "222",
      adset_nuevo: false,
      adset_origen: null,
      drive_file_id: ARCHIVO,
      drive_md5: "m",
      tipo: "video",
      plantilla_ad_id: "333",
      ad_name: "BATANA_1512_A 1",
      created_by: "5:Persona A",
    });
    expect(mocks.meta.copiarConjunto).not.toHaveBeenCalled();
    expect(mocks.meta.avanzarPublicacion).not.toHaveBeenCalled();
  });

  it("un conjunto nuevo queda en la cola con lo que hace falta para copiarlo; nada se escribe todavía en Meta", async () => {
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "Creativos 1512" } })));
    expect(res.status).toBe(200);
    const [conjuntos, filas] = mocks.db.guardarLote.mock.calls[0];
    expect(conjuntos).toMatchObject([{ campaign_id: "111", adset_origen: "222", adset_origen_nombre: "Conj", nombre: "Creativos 1512", daily_budget: null, whatsapp: null }]);
    expect(filas[0]).toMatchObject({ adset_id: null, adset_name: "Creativos 1512", adset_nuevo: true, adset_origen: "222", conjunto: 0 });
    expect(mocks.meta.copiarConjunto).not.toHaveBeenCalled();
    expect((await res.json()).publicaciones[0]).toMatchObject({ enCola: true, conjunto: { id: null, nuevo: true } });
  });

  describe("conjunto nuevo de WhatsApp", () => {
    beforeEach(() => {
      mocks.meta.leerDestino.mockResolvedValue({
        conjunto: { id: "222", nombre: "WSP Conj", campaignId: "111", destino: "WHATSAPP", whatsapp: "51918201844" },
        campana: { id: "111", nombre: "CBO X", cbo: true, estado: "ACTIVE" },
        anuncios: 10,
      });
    });

    it("lleva el número elegido; sin elegirlo, el del conjunto copiado", async () => {
      const destino = { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "WSP Satya" };
      await POST(post(lote({ destino: { ...destino, whatsapp: "+504 3377-3645" } })));
      expect(mocks.db.guardarLote.mock.calls[0][0][0]).toMatchObject({ destino: "WHATSAPP", whatsapp: "50433773645" });
      await POST(post(lote({ destino })));
      expect(mocks.db.guardarLote.mock.calls[1][0][0]).toMatchObject({ whatsapp: "51918201844" });
    });

    it("un número que no lo es se rechaza antes de tocar Meta", async () => {
      const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "WSP", whatsapp: "abc" } })));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("El número de WhatsApp no es válido.");
      expect(mocks.meta.crearConjuntoWhatsapp).not.toHaveBeenCalled();
    });
  });

  it("no arma dos veces el mismo archivo en la misma campaña mientras el primero sigue sin terminar", async () => {
    mocks.db.guardarLote.mockResolvedValue({ enCurso: ["a.mp4"] });
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "x" } })));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/sin terminar de «a\.mp4»/);
  });

  describe("el conjunto que se copia es de otra campaña de la cuenta", () => {
    const VENTAS = "OUTCOME_SALES";
    const de = (campana: Record<string, unknown>) =>
      mocks.meta.leerDestino.mockResolvedValue({
        conjunto: { id: "222", nombre: "Conj", campaignId: "999", destino: "WEBSITE", whatsapp: null, presupuestoTotal: false },
        campana: { id: "999", nombre: "Otra", cbo: true, objetivo: VENTAS, ...campana },
        anuncios: 1,
      });
    const armar = () => POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "x" } })));
    beforeEach(() => mocks.meta.campanasDestino.mockResolvedValue([{ id: "111", nombre: "Nueva", cbo: true, objetivo: VENTAS, estado: "PAUSED" }]));

    it("vale con el mismo objetivo y el presupuesto en el mismo lugar", async () => {
      de({});
      expect((await armar()).status).toBe(200);
      expect(mocks.db.guardarLote.mock.calls[0][0][0]).toMatchObject({ campaign_id: "111", adset_origen: "222" });
    });

    it("no vale con otro objetivo, ni de una ABO a una CBO", async () => {
      de({ objetivo: "OUTCOME_LEADS" });
      const objetivo = await armar();
      expect(objetivo.status).toBe(400);
      expect((await objetivo.json()).error).toMatch(/otro objetivo/);
      de({ cbo: false });
      const lugar = await armar();
      expect(lugar.status).toBe(400);
      expect((await lugar.json()).error).toMatch(/CBO/);
      expect(mocks.db.guardarLote).not.toHaveBeenCalled();
    });
  });

  it("ABO: sin presupuesto diario responde 400; con él, el conjunto lo lleva", async () => {
    mocks.meta.leerDestino.mockResolvedValue({
      conjunto: { id: "222", nombre: "Conj", campaignId: "112", destino: "WEBSITE", whatsapp: null, presupuestoTotal: false },
      campana: { id: "112", nombre: "ABO Y", cbo: false },
      anuncios: 1,
    });
    const destino = { tipo: "conjunto_nuevo", campaignId: "112", adsetOrigen: "222", nombre: "x" };
    const sin = await POST(post(lote({ destino })));
    expect(sin.status).toBe(400);
    expect((await sin.json()).error).toMatch(/falta el presupuesto diario/);
    expect(mocks.db.guardarLote).not.toHaveBeenCalled();
    expect((await POST(post(lote({ destino: { ...destino, presupuesto: 1500 } })))).status).toBe(200);
    expect(mocks.db.guardarLote.mock.calls[0][0][0]).toMatchObject({ daily_budget: 1500 });
  });

  it("CBO: un presupuesto en el conjunto nuevo responde 400", async () => {
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "x", presupuesto: 1500 } })));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/CBO/);
  });

  it("no trabaja en una cuenta deshabilitada", async () => {
    mocks.meta.cuentasDelPublicador.mockResolvedValue([{ id: "977543905316404", nombre: "CR4", activa: false, moneda: "USD", presupuestoMinimo: 100 }]);
    const res = await POST(post(lote()));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/no está activa/);
    expect(mocks.db.guardarLote).not.toHaveBeenCalled();
  });

  it("no pasa de los 50 anuncios de un conjunto", async () => {
    mocks.meta.leerDestino.mockResolvedValue({ conjunto: { id: "222", nombre: "Conj", campaignId: "111", destino: "WEBSITE", whatsapp: null }, campana: { id: "111", nombre: "CBO X", cbo: true }, anuncios: 50 });
    const res = await POST(post(lote()));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/caben 0 más/);
    expect(mocks.db.guardarLote).not.toHaveBeenCalled();
  });

  it("un archivo con problema o que ya no está en Drive frena el lote entero", async () => {
    mocks.drive.leerCreativo.mockResolvedValue({ id: ARCHIVO, name: "a.mkv", tipo: "video", problemas: ["Formato no admitido: usa MP4 o MOV."] });
    expect((await (await POST(post(lote()))).json()).error).toBe("«a.mkv»: Formato no admitido: usa MP4 o MOV.");
    mocks.drive.leerCreativo.mockResolvedValue(null);
    expect((await POST(post(lote()))).status).toBe(409);
    expect(mocks.db.guardarLote).not.toHaveBeenCalled();
  });

  it("sin la tabla avisa que falta la migración y no crea el conjunto", async () => {
    mocks.db.tablaLista.mockResolvedValue(false);
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "x" } })));
    expect(res.status).toBe(503);
    expect(mocks.meta.copiarConjunto).not.toHaveBeenCalled();
  });
});

describe("avanzar, reintentar y activar", () => {
  it("un anuncio que otro servidor está trabajando no se trabaja dos veces", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(null);
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ estado: "subiendo" })]);
    const json = await (await POST(post({ accion: "paso", id: 7 }))).json();
    expect(json).toMatchObject({ ocupado: true, seguir: true });
    expect(mocks.meta.avanzarPublicacion).not.toHaveBeenCalled();
  });

  it("descartar o reintentar un anuncio que se está trabajando avisa en vez de callar", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(null);
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ estado: "subiendo" })]);
    for (const accion of ["cancelar", "reintentar"]) {
      const res = await POST(post({ accion, id: 7 }));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/se está trabajando/);
    }
    expect(mocks.db.guardarPublicacion).not.toHaveBeenCalled();
  });

  it("una pestaña de antes que pide «paso» no trabaja el anuncio: lo deja en la cola y le dice que siga mirando", async () => {
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ estado: "subiendo", en_cola: false })]);
    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "subiendo", en_cola: false }));
    const json = await (await POST(post({ accion: "paso", id: 7, simple: true }))).json();
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, { en_cola: true, simple: true, error: null });
    expect(mocks.meta.avanzarPublicacion).not.toHaveBeenCalled();
    expect(json).toMatchObject({ ocupado: true });
  });

  it("esa pestaña también puede pedir «con un solo texto» para uno que ya espera en la cola", async () => {
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ estado: "pendiente" })]);
    await POST(post({ accion: "paso", id: 7, simple: true }));
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, { simple: true }, false);
  });

  it("repetir el pedido con el mismo id de lote devuelve el que ya está, sin mirar Meta", async () => {
    const id = "0f0f0f0f-0000-4000-8000-000000000001";
    mocks.db.leerLote.mockResolvedValue([fila({ estado: "creado", ad_id: "7" })]);
    const json = await (await POST(post(lote({ lote: id })))).json();
    expect(json).toMatchObject({ lote: id, publicaciones: [{ estado: "creado" }] });
    expect(mocks.db.guardarLote).not.toHaveBeenCalled();
    expect((await POST(post(lote({ lote: "x" })))).status).toBe(400);
  });

  it("el progreso sale de la base, con la pausa de la cuenta y sin consultar a Meta", async () => {
    mocks.db.publicacionesEnMarcha.mockResolvedValue([fila({ estado: "subiendo", created_by: "mcp-3:Grok Bot" })]);
    mocks.db.pausasDeCuentas.mockResolvedValue([{ cuenta: "977543905316404", motivo: "autenticar", hasta: new Date(Date.now() + 90_000).toISOString() }]);
    const json = await (await GET(get("&ver=progreso&lotes=0f0f0f0f-0000-4000-8000-000000000001,nada"))).json();
    expect(mocks.db.publicacionesEnMarcha).toHaveBeenCalledWith(1, ["0f0f0f0f-0000-4000-8000-000000000001"]);
    expect(json.publicaciones[0]).toMatchObject({ creadoPor: "Grok Bot", enCola: true });
    expect(json.lotes[0].pausa.motivo).toBe("autenticar");
    expect(json.lotes[0].pausa.espera).toBeGreaterThan(80);
    expect(mocks.meta.estadosEnMeta).not.toHaveBeenCalled();
  });

  it("descarta lo que falta de un lote", async () => {
    mocks.db.cancelarLoRestante.mockResolvedValue(3);
    mocks.db.leerLote.mockResolvedValue([fila({ estado: "cancelado" })]);
    expect((await POST(post({ accion: "cancelar_lote", lote: "x" }))).status).toBe(400);
    const json = await (await POST(post({ accion: "cancelar_lote", lote: "0f0f0f0f-0000-4000-8000-000000000001" }))).json();
    expect(json).toMatchObject({ cancelados: 3, publicaciones: [{ estado: "cancelado" }] });
  });

  it("un anuncio ya creado no se vuelve a publicar", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "creado", ad_id: "7770001" }));
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ estado: "creado", ad_id: "7770001" })]);
    await POST(post({ accion: "paso", id: 7 }));
    expect(mocks.db.guardarPublicacion).not.toHaveBeenCalled();
    expect(mocks.meta.avanzarPublicacion).not.toHaveBeenCalled();
  });

  it("reintentar una subida que no terminó la empieza de nuevo; una terminada, no", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "error", video_id: "5550001", avance: { sesion: "8", desde: 10, hasta: 25 } }));
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ estado: "error" })]);
    const enCola = { en_cola: true, simple: false, intentos: 0, siguiente_intento: null };
    await POST(post({ accion: "reintentar", id: 7 }));
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, { estado: "pendiente", error: null, ...enCola, video_id: null, avance: {} });

    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "error", video_id: "5550001", avance: { sesion: "8", desde: 25, hasta: 25, consultas: 3 } }));
    await POST(post({ accion: "reintentar", id: 7 }));
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, { estado: "pendiente", error: null, ...enCola });
  });

  it("no descarta un anuncio que ya existe en Meta", async () => {
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ estado: "error" })]);
    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "error", ad_id: "7770001" }));
    expect((await POST(post({ accion: "cancelar", id: 7 }))).status).toBe(409);
  });

  it("solo activa anuncios creados en pausa, y anota quién los activó", async () => {
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ id: 7, estado: "creado", ad_id: "7770001" }), fila({ id: 8, estado: "subiendo" })]);
    mocks.meta.activarPublicacion.mockResolvedValue({ ok: true });
    const json = await (await POST(post({ accion: "activar", ids: [7, 8] }))).json();
    expect(mocks.meta.activarPublicacion).toHaveBeenCalledTimes(1);
    expect(mocks.db.guardarPublicacion).toHaveBeenCalledWith(1, 7, expect.objectContaining({ estado: "activo", activated_by: "5:Persona A" }), false);
    expect(json.publicaciones.map((p: { id: number; activacion: string | null }) => [p.id, p.activacion])).toEqual([[7, null], [8, "Solo se activan anuncios ya creados en pausa."]]);
  });

  it("antes de activar, da los anuncios activos de cada página de la cuenta; con el límite, dice cuánto esperar", async () => {
    mocks.meta.volumenDeAnuncios.mockResolvedValue([{ id: "876784432194385", nombre: "Mireva Honduras", activos: 212, limite: 250 }]);
    const json = await (await GET(get("&ver=volumen&cuenta=977543905316404"))).json();
    expect(json.paginas).toEqual([{ id: "876784432194385", nombre: "Mireva Honduras", activos: 212, limite: 250 }]);
    expect(mocks.meta.volumenDeAnuncios).toHaveBeenCalledWith("977543905316404", expect.objectContaining({ store: "mireva-cr" }));

    const { PublicadorError } = await vi.importActual<typeof import("../lib/marketing-publicador-server")>("../lib/marketing-publicador-server");
    mocks.meta.volumenDeAnuncios.mockRejectedValue(new PublicadorError("limite", "Meta está limitando… Vuelve a intentarlo en 3 minutos.", 429, 180));
    const res = await GET(get("&ver=volumen&cuenta=977543905316404"));
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ fallo: "limite", espera: 180 });
  });

  it("el conjunto nuevo se enciende una sola vez aunque se activen varios de sus anuncios", async () => {
    mocks.db.leerPublicaciones.mockResolvedValue([
      fila({ id: 7, estado: "creado", ad_id: "7770001", adset_nuevo: true }),
      fila({ id: 8, estado: "creado", ad_id: "7770002", adset_nuevo: true }),
    ]);
    mocks.meta.activarPublicacion.mockResolvedValue({ ok: true });
    await POST(post({ accion: "activar", ids: [7, 8] }));
    const [primera, segunda] = mocks.meta.activarPublicacion.mock.calls;
    expect(primera[2]).toBeInstanceOf(Set);
    expect(segunda[2]).toBe(primera[2]);
  });

  it("un anuncio creado en pausa que ya se encendió en Meta se muestra activo", async () => {
    mocks.db.publicacionesRecientes.mockResolvedValue([fila({ id: 7, estado: "creado", ad_id: "7770001" }), fila({ id: 8, estado: "creado", ad_id: "7770002" })]);
    mocks.meta.estadosEnMeta.mockResolvedValue(
      new Map([
        ["7770001", { clave: "revision", etiqueta: "En revisión de Meta", motivo: null, encendido: true }],
        ["7770002", { clave: "pausa", etiqueta: "En pausa", motivo: null, encendido: false }],
      ]),
    );
    const json = await (await GET(get("&ver=recientes"))).json();
    expect(json.publicaciones.map((p: { id: number; estado: string }) => [p.id, p.estado])).toEqual([
      [7, "activo"],
      [8, "creado"],
    ]);
  });

  it("si Meta frena a mitad de la activación, corta ahí: ninguno queda con error y dice cuáles faltan y cuánto esperar", async () => {
    mocks.db.leerPublicaciones.mockResolvedValue([
      fila({ id: 7, estado: "creado", ad_id: "7770001" }),
      fila({ id: 8, estado: "creado", ad_id: "7770002" }),
      fila({ id: 9, estado: "activo", ad_id: "7770003" }),
      fila({ id: 10, estado: "creado", ad_id: "7770004" }),
    ]);
    mocks.meta.activarPublicacion.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, texto: "Meta está limitando…", esperaSeg: 30 });
    const json = await (await POST(post({ accion: "activar", ids: [7, 8, 9, 10] }))).json();
    expect(mocks.meta.activarPublicacion).toHaveBeenCalledTimes(2);
    expect(json.espera).toBe(30);
    expect(json.pendientes).toEqual([8, 10]);
    expect(json.publicaciones.map((p: { id: number; activacion: string | null }) => [p.id, p.activacion])).toEqual([[7, null]]);
    // La cuenta queda frenada en el cupo aunque Meta no mandara cabeceras.
    expect(json.cupo).toEqual([{ cuenta: "977543905316404", uso: null, espera: 30, reinicio: null, acceso: null }]);
  });

  it("cada respuesta lleva el cupo de Meta que se leyó en ella; sin cupo leído, no lo lleva", async () => {
    const cupo = { cuenta: "977543905316404", uso: 82, espera: null, reinicio: 240, acceso: "limitado" };
    mocks.meta.campanasDestino.mockImplementation(async (_cuenta: string, deps: { uso?: Map<string, unknown> }) => {
      deps.uso?.set(cupo.cuenta, cupo);
      return [{ id: "111", nombre: "CBO X", cbo: true, estado: "ACTIVE" }];
    });
    expect((await (await GET(get("&ver=campanas&cuenta=977543905316404"))).json()).cupo).toEqual([cupo]);

    mocks.meta.volumenDeAnuncios.mockResolvedValue([]);
    expect(await (await GET(get("&ver=volumen&cuenta=977543905316404"))).json()).toEqual({ paginas: [] });
  });

  it("si Meta frena una lectura, el cupo marca esa cuenta con la espera", async () => {
    const { PublicadorError } = await vi.importActual<typeof import("../lib/marketing-publicador-server")>("../lib/marketing-publicador-server");
    mocks.meta.conjuntosDestino.mockRejectedValue(new PublicadorError("limite", "Meta está limitando…", 429, 300));
    const json = await (await GET(get("&ver=conjuntos&cuenta=977543905316404&campana=111"))).json();
    expect(json).toMatchObject({ fallo: "limite", espera: 300, cupo: [{ cuenta: "977543905316404", espera: 300 }] });
  });

  it("si Meta no deja activar, el anuncio sigue en pausa y se dice por qué", async () => {
    mocks.db.leerPublicaciones.mockResolvedValue([fila({ id: 7, estado: "creado", ad_id: "7770001" })]);
    mocks.meta.activarPublicacion.mockResolvedValue({ ok: false, texto: "Meta rechazó la solicitud." });
    const json = await (await POST(post({ accion: "activar", ids: [7] }))).json();
    expect(json.publicaciones[0]).toMatchObject({ estado: "creado", activacion: "Meta rechazó la solicitud." });
    expect(mocks.db.guardarPublicacion).not.toHaveBeenCalled();
  });
});
