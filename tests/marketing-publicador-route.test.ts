// La ruta del Publicador: quién entra y qué reglas hace cumplir antes de
// tocar Meta. Lo que se le manda a Meta está en marketing-publicador-server.test.ts.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cumple, exigenciaDe } from "../lib/permisos";

const mocks = vi.hoisted(() => ({
  identity: null as null | { id: number; nombre: string; permisos: string[]; tiendas: string[] },
  db: {
    tablaLista: vi.fn(),
    archivosEnCurso: vi.fn(),
    insertarLote: vi.fn(),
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
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity = { ...PUBLICADOR };
  mocks.db.tablaLista.mockResolvedValue(true);
  mocks.db.archivosEnCurso.mockResolvedValue([]);
  mocks.db.insertarLote.mockImplementation(async (filas: Array<Record<string, unknown>>) => filas.map((f, i) => fila({ ...f, id: 10 + i })));
  mocks.db.guardarPublicacion.mockImplementation(async (_s: number, id: number, cambios: Record<string, unknown>) => fila({ id, ...cambios }));
  mocks.meta.cuentasDelPublicador.mockResolvedValue([{ id: "977543905316404", nombre: "CR4", activa: true, moneda: "USD" }]);
  mocks.meta.leerPlantilla.mockResolvedValue({ adId: "333" });
  mocks.meta.leerDestino.mockResolvedValue({
    conjunto: { id: "222", nombre: "Conj", campaignId: "111" },
    campana: { id: "111", nombre: "CBO X", cbo: true, estado: "ACTIVE" },
    anuncios: 10,
  });
  mocks.meta.campanasDestino.mockResolvedValue([{ id: "111", nombre: "CBO X", cbo: true, estado: "ACTIVE" }, { id: "112", nombre: "ABO Y", cbo: false, estado: "ACTIVE" }]);
  mocks.meta.copiarConjunto.mockResolvedValue({ id: "2220002", renombrado: true });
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
    expect(mocks.db.insertarLote).not.toHaveBeenCalled();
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
    expect(mocks.db.insertarLote).not.toHaveBeenCalled();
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
    expect(mocks.db.insertarLote.mock.calls[0][0][0]).toMatchObject({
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

  it("un conjunto nuevo se copia dentro de la CBO y los anuncios van a esa copia", async () => {
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "Creativos 1512" } })));
    expect(res.status).toBe(200);
    expect(mocks.meta.copiarConjunto).toHaveBeenCalledWith({ cuenta: "977543905316404", origen: "222", campana: "111", nombre: "Creativos 1512" }, expect.objectContaining({ store: "mireva-cr" }));
    expect(mocks.db.insertarLote.mock.calls[0][0][0]).toMatchObject({ adset_id: "2220002", adset_name: "Creativos 1512", adset_nuevo: true, adset_origen: "222" });
  });

  it("si Meta no dejó renombrar la copia, el lote sigue en ella y se avisa con qué nombre quedó", async () => {
    mocks.meta.copiarConjunto.mockResolvedValue({ id: "2220002", renombrado: false });
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "Creativos 1512" } })));
    expect(res.status).toBe(200);
    expect((await res.json()).aviso).toMatch(/quedó como «Conj»/);
    expect(mocks.db.insertarLote.mock.calls[0][0][0]).toMatchObject({ adset_id: "2220002", adset_name: "Conj", adset_nuevo: true });
  });

  describe("conjunto nuevo de WhatsApp", () => {
    beforeEach(() => {
      mocks.meta.leerDestino.mockResolvedValue({
        conjunto: { id: "222", nombre: "WSP Conj", campaignId: "111", destino: "WHATSAPP", whatsapp: "51918201844" },
        campana: { id: "111", nombre: "CBO X", cbo: true, estado: "ACTIVE" },
        anuncios: 10,
      });
      mocks.meta.crearConjuntoWhatsapp.mockResolvedValue({ id: "2220003", atribucionOrigen: "7 días por clic", atribucion: "7 días por clic", sinAtribucionDelOrigen: false });
    });

    it("se crea desde cero con el número elegido, no con /copies", async () => {
      const res = await POST(
        post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "WSP Satya", whatsapp: "+504 3377-3645" } })),
      );
      expect(res.status).toBe(200);
      expect((await res.json()).aviso).toBeNull();
      expect(mocks.meta.copiarConjunto).not.toHaveBeenCalled();
      expect(mocks.meta.crearConjuntoWhatsapp).toHaveBeenCalledWith(
        { cuenta: "977543905316404", origen: "222", campana: "111", nombre: "WSP Satya", numero: "50433773645" },
        expect.objectContaining({ store: "mireva-cr" }),
      );
      expect(mocks.db.insertarLote.mock.calls[0][0][0]).toMatchObject({ adset_id: "2220003", adset_name: "WSP Satya", adset_nuevo: true, adset_origen: "222" });
    });

    it("sin número elegido usa el del conjunto copiado", async () => {
      await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "WSP" } })));
      expect(mocks.meta.crearConjuntoWhatsapp.mock.calls[0][0]).toMatchObject({ numero: "51918201844" });
    });

    it("si Meta no aceptó la atribución del original, avisa cuál quedó", async () => {
      mocks.meta.crearConjuntoWhatsapp.mockResolvedValue({ id: "2220004", atribucionOrigen: "7 días por clic", atribucion: "1 día por clic", sinAtribucionDelOrigen: true });
      const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "WSP" } })));
      expect((await res.json()).aviso).toBe(
        "Meta no aceptó la atribución del conjunto copiado (7 días por clic) en este conjunto de WhatsApp: quedó con la que Meta pone por omisión (1 día por clic). Revísala en Ads Manager antes de activarlo.",
      );
    });

    it("un número que no lo es se rechaza antes de tocar Meta", async () => {
      const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "WSP", whatsapp: "abc" } })));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("El número de WhatsApp no es válido.");
      expect(mocks.meta.crearConjuntoWhatsapp).not.toHaveBeenCalled();
    });
  });

  it("no arma dos veces el mismo archivo en la misma campaña mientras el primero sigue sin terminar", async () => {
    mocks.db.archivosEnCurso.mockResolvedValue(["a.mp4"]);
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "x" } })));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/sin terminar de «a\.mp4»/);
    expect(mocks.db.archivosEnCurso).toHaveBeenCalledWith(1, "111", [ARCHIVO]);
    expect(mocks.meta.copiarConjunto).not.toHaveBeenCalled();
    expect(mocks.db.insertarLote).not.toHaveBeenCalled();
  });

  it("el conjunto que se copia tiene que ser de la campaña de destino", async () => {
    mocks.meta.leerDestino.mockResolvedValue({ conjunto: { id: "222", nombre: "Conj", campaignId: "999" }, campana: { id: "999", nombre: "Otra", cbo: true }, anuncios: 1 });
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "x" } })));
    expect(res.status).toBe(400);
    expect(mocks.meta.copiarConjunto).not.toHaveBeenCalled();
  });

  it("no crea un conjunto nuevo en una campaña que no es CBO", async () => {
    mocks.meta.leerDestino.mockResolvedValue({ conjunto: { id: "222", nombre: "Conj", campaignId: "112" }, campana: { id: "112", nombre: "ABO Y", cbo: false }, anuncios: 1 });
    const res = await POST(post(lote({ destino: { tipo: "conjunto_nuevo", campaignId: "112", adsetOrigen: "222", nombre: "x" } })));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/CBO/);
    expect(mocks.meta.copiarConjunto).not.toHaveBeenCalled();
    expect(mocks.db.insertarLote).not.toHaveBeenCalled();
  });

  it("no trabaja en una cuenta deshabilitada", async () => {
    mocks.meta.cuentasDelPublicador.mockResolvedValue([{ id: "977543905316404", nombre: "CR4", activa: false, moneda: "USD" }]);
    const res = await POST(post(lote()));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/no está activa/);
    expect(mocks.db.insertarLote).not.toHaveBeenCalled();
  });

  it("no pasa de los 50 anuncios de un conjunto", async () => {
    mocks.meta.leerDestino.mockResolvedValue({ conjunto: { id: "222", nombre: "Conj", campaignId: "111" }, campana: { id: "111", nombre: "CBO X", cbo: true }, anuncios: 50 });
    const res = await POST(post(lote()));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/caben 0 más/);
    expect(mocks.db.insertarLote).not.toHaveBeenCalled();
  });

  it("un archivo con problema o que ya no está en Drive frena el lote entero", async () => {
    mocks.drive.leerCreativo.mockResolvedValue({ id: ARCHIVO, name: "a.mkv", tipo: "video", problemas: ["Formato no admitido: usa MP4 o MOV."] });
    expect((await (await POST(post(lote()))).json()).error).toBe("«a.mkv»: Formato no admitido: usa MP4 o MOV.");
    mocks.drive.leerCreativo.mockResolvedValue(null);
    expect((await POST(post(lote()))).status).toBe(409);
    expect(mocks.db.insertarLote).not.toHaveBeenCalled();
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

  it("avanza el anuncio tomado y guarda el resultado", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(fila());
    mocks.meta.avanzarPublicacion.mockResolvedValue({ cambios: { estado: "creado", ad_id: "7770001" }, seguir: false });
    const json = await (await POST(post({ accion: "paso", id: 7, simple: true }))).json();
    expect(mocks.meta.avanzarPublicacion.mock.calls[0][1]).toEqual({ simple: true });
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, { estado: "creado", ad_id: "7770001" });
    expect(json).toMatchObject({ seguir: false, publicacion: { estado: "creado", adId: "7770001" } });
  });

  it("si Meta limita las solicitudes, el paso no deja error y dice cuántos segundos esperar", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "subiendo" }));
    mocks.meta.avanzarPublicacion.mockResolvedValue({ cambios: {}, seguir: true, esperaSeg: 180 });
    const json = await (await POST(post({ accion: "paso", id: 7 }))).json();
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, {});
    expect(json).toMatchObject({ seguir: true, espera: 180, publicacion: { id: 7, error: null } });
  });

  it("un anuncio ya creado no se vuelve a publicar", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "creado", ad_id: "7770001" }));
    await POST(post({ accion: "paso", id: 7 }));
    expect(mocks.meta.avanzarPublicacion).not.toHaveBeenCalled();
  });

  it("reintentar una subida que no terminó la empieza de nuevo; una terminada, no", async () => {
    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "error", video_id: "5550001", avance: { sesion: "8", desde: 10, hasta: 25 } }));
    await POST(post({ accion: "reintentar", id: 7 }));
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, { estado: "pendiente", error: null, video_id: null, avance: {} });

    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "error", video_id: "5550001", avance: { sesion: "8", desde: 25, hasta: 25, consultas: 3 } }));
    await POST(post({ accion: "reintentar", id: 7 }));
    expect(mocks.db.guardarPublicacion).toHaveBeenLastCalledWith(1, 7, { estado: "pendiente", error: null });
  });

  it("no descarta un anuncio que ya existe en Meta", async () => {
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

    mocks.db.tomarPublicacion.mockResolvedValue(fila({ estado: "subiendo" }));
    mocks.meta.avanzarPublicacion.mockImplementation(async (_p: unknown, _o: unknown, _g: unknown, deps: { uso?: Map<string, unknown> }) => {
      deps.uso?.set(cupo.cuenta, { ...cupo, uso: 100, espera: 180 });
      return { cambios: {}, seguir: true, esperaSeg: 180 };
    });
    expect((await (await POST(post({ accion: "paso", id: 7 }))).json()).cupo).toEqual([{ ...cupo, uso: 100, espera: 180 }]);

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
