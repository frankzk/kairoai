// Las herramientas del conector MCP que escriben: quién las ve, en qué tiendas
// sirven y que ninguna activa anuncios.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  clave: null as null | { id: number; nombre: string; tiendas: string[]; publicar: string[]; operar: string[]; tope: number | null },
  cola: { crearLote: vi.fn(), estadoDeLotes: vi.fn(), reintentarFallidos: vi.fn() },
  db: { leerLote: vi.fn(), publicacionesEnMarcha: vi.fn(), publicadosPorMd5: vi.fn(), cancelarLoRestante: vi.fn() },
  meta: { cuentasDelPublicador: vi.fn(), campanasDestino: vi.fn(), conjuntosDestino: vi.fn(), anunciosDeCampana: vi.fn(), activarPublicacion: vi.fn() },
  drive: { listarCreativos: vi.fn(), listarSubcarpetas: vi.fn(), driveConfigurado: vi.fn() },
}));
vi.mock("../lib/kairo-mcp-claves-db", async (original) => ({
  ...(await original<typeof import("../lib/kairo-mcp-claves-db")>()),
  findActiveMcpKey: async () => m.clave,
  touchMcpKey: async () => undefined,
}));
vi.mock("../lib/marketing-publicador-cola", async (original) => ({ ...(await original<typeof import("../lib/marketing-publicador-cola")>()), ...m.cola }));
vi.mock("../lib/marketing-publicador-db", async (original) => ({ ...(await original<typeof import("../lib/marketing-publicador-db")>()), ...m.db }));
vi.mock("../lib/marketing-publicador-server", async (original) => ({ ...(await original<typeof import("../lib/marketing-publicador-server")>()), ...m.meta }));
vi.mock("../lib/drive-server", async (original) => ({ ...(await original<typeof import("../lib/drive-server")>()), ...m.drive }));

import { handleMcpRequest, mcpAcceso } from "../lib/kairo-mcp-server";
import { PublicadorError } from "../lib/marketing-publicador-server";

const LECTURA = 9;
const CLAVE = `kmcp_${"a".repeat(43)}`;
const PUBLICAR = ["marketing_pub_listar_recursos", "marketing_pub_crear_lote", "marketing_pub_estado_lote", "marketing_pub_reintentar_fallidos", "marketing_pub_cancelar_lote"];
const OPERAR = ["marketing_pub_activar_lote", "marketing_ads_cambiar_estado", "marketing_ads_actualizar_presupuesto", "marketing_pub_duplicar_campana"];
const LOTE = "0f0f0f0f-0000-4000-8000-000000000001";
const pedir = async (method: string, params: unknown = {}) => {
  const res = await handleMcpRequest(
    new Request("https://kairo.test/api/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${CLAVE}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
  );
  return res.json();
};
const llamar = async (name: string, args: unknown = {}) => {
  const r = await pedir("tools/call", { name, arguments: args });
  const texto = r.result?.content?.[0]?.text ?? r.error?.message ?? "";
  return { error: Boolean(r.error || r.result?.isError), texto, datos: texto.startsWith("{") ? JSON.parse(texto) : null };
};
const soloLee = { id: 2, nombre: "Lector", tiendas: ["mireva-cr", "mireva-hn"], publicar: [], operar: [], tope: null };
const publica = { id: 3, nombre: "Grok Bot", tiendas: ["mireva-cr", "mireva-hn"], publicar: ["mireva-hn"], operar: [], tope: null };
const ARCHIVOS = ["1AbCdEfGhIjKlMnOpQrStUvWxYz012345", "1AbCdEfGhIjKlMnOpQrStUvWxYz012346"];
const LOTE_ABO = {
  ad_account_id: "act_977543905316404",
  campaign_id: "112",
  modo: "nuevo_conjunto",
  conjunto_base_id: "223",
  nombre_conjunto: "Creativos 3012",
  daily_budget: 1500,
  anuncio_plantilla_id: "333",
  drive_file_ids: ARCHIVOS,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.clave = { ...publica };
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  m.cola.crearLote.mockResolvedValue({ lote: LOTE, publicaciones: [{}, {}], conjuntos: ["Creativos 3012"], moneda: "USD" });
  m.meta.cuentasDelPublicador.mockResolvedValue([{ id: "977543905316404", nombre: "HN 1", activa: true, moneda: "USD", presupuestoMinimo: 100 }]);
});

describe("lectura contra escritura", () => {
  it("una clave de solo lectura no ve ni puede llamar las de publicar ni las de operar", async () => {
    m.clave = { ...soloLee };
    const { result } = await pedir("tools/list");
    expect(result.tools).toHaveLength(LECTURA);
    expect(result.tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint)).toBe(true);
    for (const nombre of [...PUBLICAR, ...OPERAR]) expect((await llamar(nombre, LOTE_ABO)).error).toBe(true);
    expect(m.cola.crearLote).not.toHaveBeenCalled();
    expect(m.meta.cuentasDelPublicador).not.toHaveBeenCalled();
    expect((await pedir("initialize", { protocolVersion: "2025-06-18" })).result.instructions).toMatch(/solo lectura/);
  });

  it("una clave con el permiso de publicar ve las 9 de lectura y las 5 de publicar; ninguna de operar", async () => {
    const { result } = await pedir("tools/list");
    expect(result.tools.map((t: { name: string }) => t.name).slice(LECTURA)).toEqual(PUBLICAR);
    const marca = (n: string) => result.tools.find((t: { name: string }) => t.name === n).annotations;
    expect(marca("marketing_pub_crear_lote")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(marca("marketing_pub_reintentar_fallidos")).toMatchObject({ readOnlyHint: false, idempotentHint: true });
    expect(marca("marketing_pub_estado_lote").readOnlyHint).toBe(true);
    const { instructions } = (await pedir("initialize", { protocolVersion: "2025-06-18" })).result;
    expect(instructions).toMatch(/EN PAUSA en Mireva Honduras/);
    expect(instructions).toMatch(/No puede activar/);
    expect(instructions).not.toMatch(/de solo lectura|EN VIVO/);
    for (const nombre of OPERAR) expect((await llamar(nombre, { lote_id: LOTE })).error).toBe(true);
    expect(m.meta.activarPublicacion).not.toHaveBeenCalled();
  });

  it("el permiso es por tienda: no publica en una que solo lee", async () => {
    const r = await llamar("marketing_pub_crear_lote", { ...LOTE_ABO, tienda: "mireva-cr" });
    expect(r.error).toBe(true);
    expect(r.texto).toMatch(/mireva-hn/);
    expect(m.cola.crearLote).not.toHaveBeenCalled();
  });

  it("un permiso de publicar en una tienda que la clave no lee no vale", async () => {
    m.clave = { ...publica, tiendas: ["mireva-cr"], publicar: ["mireva-hn"] };
    const acceso = await mcpAcceso(CLAVE, {});
    expect(acceso.ok && acceso.publicar).toEqual([]);
  });

  it("la clave de la variable de entorno nunca publica ni opera", async () => {
    const acceso = await mcpAcceso("v".repeat(40), { KAIRO_MCP_TOKEN: "v".repeat(40) });
    expect(acceso.ok && [acceso.publicar, acceso.operar]).toEqual([[], []]);
  });
});

describe("crear un lote", () => {
  it("pasa el pedido a la cola con la tienda y el autor de la clave, y responde que nace en pausa", async () => {
    const r = await llamar("marketing_pub_crear_lote", LOTE_ABO);
    expect(r.error).toBe(false);
    expect(m.cola.crearLote.mock.calls[0]).toMatchObject([
      {
        storeId: 2,
        autor: "mcp-3:Grok Bot",
        repetir: false,
        campana: "112",
        pedido: {
          cuenta: "977543905316404",
          destino: { tipo: "conjunto_nuevo", campaignId: "112", adsetOrigen: "223", nombre: "Creativos 3012", presupuesto: 1500 },
          plantillaAd: "333",
          archivos: ARCHIVOS.map((id) => ({ id })),
        },
      },
      { store: "mireva-hn" },
    ]);
    expect(r.datos).toMatchObject({ lote_id: LOTE, encolados: 2, estado_al_crearse: "PAUSED", daily_budget_por_conjunto: "USD 15,00" });
  });

  it("el presupuesto de cada conjunto nuevo no pasa del tope de la clave (300 USD si no tiene uno)", async () => {
    await llamar("marketing_pub_crear_lote", LOTE_ABO);
    const deTodas = m.cola.crearLote.mock.calls[0][0].revisarPresupuesto;
    expect(await deTodas(30_000, "USD")).toBeNull();
    expect(await deTodas(30_001, "USD")).toMatch(/pasa del tope de esta clave: USD 300,00/);
    m.clave = { ...publica, tope: 20 };
    await llamar("marketing_pub_crear_lote", LOTE_ABO);
    expect(await m.cola.crearLote.mock.calls[1][0].revisarPresupuesto(2_001, "USD")).toMatch(/USD 20,00/);
    // Sin la moneda no se puede comparar: no pasa.
    expect(await deTodas(100, null)).toMatch(/no se puede comprobar/);
  });

  it("dice qué falta o sobra, sin llegar a la cola", async () => {
    const casos: Array<[Record<string, unknown>, RegExp]> = [
      [{ modo: "otro" }, /modo/],
      [{ conjunto_base_id: undefined }, /conjunto_base_id/],
      [{ drive_file_ids: [] }, /./],
      [{ drive_file_ids: Array.from({ length: 201 }, (_, i) => `${ARCHIVOS[0]}${i}`) }, /200/],
      [{ daily_budget: 15.5 }, /./],
      [{ modo: "conjunto_existente", conjunto_id: "223" }, /daily_budget/],
    ];
    for (const [cambio, texto] of casos) {
      const r = await llamar("marketing_pub_crear_lote", { ...LOTE_ABO, ...cambio });
      expect(r.error).toBe(true);
      expect(r.texto).toMatch(texto);
    }
    expect(m.cola.crearLote).not.toHaveBeenCalled();
  });

  it("el motivo de Kairo llega al asistente; un fallo interno, no", async () => {
    m.cola.crearLote.mockRejectedValueOnce(new PublicadorError("datos", "Esa campaña es ABO: falta el presupuesto diario.", 400));
    expect((await llamar("marketing_pub_crear_lote", LOTE_ABO)).texto).toMatch(/falta el presupuesto diario/);
    m.cola.crearLote.mockRejectedValueOnce(new Error("connection to db.internal refused"));
    const r = await llamar("marketing_pub_crear_lote", LOTE_ABO);
    expect(r.error).toBe(true);
    expect(r.texto).not.toMatch(/db\.internal/);
    expect(r.texto).toMatch(/marketing_pub_estado_lote/);
  });
});

describe("seguir un lote", () => {
  const fila = (extra: Record<string, unknown>) => ({ lote: LOTE, account_id: "9", campaign_id: "112", campaign_name: "ABO", drive_file_id: "f", drive_file_name: "a.mp4", ad_name: "A", estado: "pendiente", adset_id: null, ad_id: null, error: null, siguiente_intento: null, ...extra });

  it("cuenta por estado y da los ids, el error, el próximo intento y la alerta de la cuenta", async () => {
    const proximo = new Date(Date.now() + 60_000).toISOString();
    const filas = [
      fila({ estado: "creado", adset_id: "80", ad_id: "70" }),
      fila({ estado: "error", error: "Meta rechazó la solicitud." }),
      fila({ error: "Meta no respondió.", siguiente_intento: proximo }),
    ];
    m.db.leerLote.mockResolvedValue(filas);
    m.cola.estadoDeLotes.mockResolvedValue([{ lote: LOTE, cuenta: "9", campana: { id: "112", nombre: "ABO" }, publicaciones: filas, conjuntos: [], avisos: ["Revisa «X»."], pausa: { cuenta: "9", motivo: "autenticar", hasta: proximo }, minutosMinimos: 5 }]);
    const { datos } = await llamar("marketing_pub_estado_lote", { lote_id: LOTE });
    expect(m.db.leerLote).toHaveBeenCalledWith(2, LOTE);
    expect(datos).toMatchObject({ terminado: false, avisos: ["Revisa «X»."], total: 3, totales: { creado_en_pausa: 1, fallido: 1, pendiente: 1 } });
    expect(datos.alerta).toMatch(/Autentica tu cuenta/);
    expect(datos.anuncios).toMatchObject([{ estado: "creado_en_pausa", adset_id: "80", ad_id: "70" }, { estado: "fallido", error: "Meta rechazó la solicitud." }, { ultimo_error: "Meta no respondió.", proximo_intento: proximo }]);
    expect((await llamar("marketing_pub_estado_lote", { lote_id: LOTE, detalle: "problemas" })).datos.anuncios).toHaveLength(2);
  });

  it("un lote de otra tienda no existe para la clave", async () => {
    m.db.leerLote.mockResolvedValue([]);
    expect((await llamar("marketing_pub_estado_lote", { lote_id: LOTE })).texto).toMatch(/no existe/);
    m.cola.reintentarFallidos.mockResolvedValue(null);
    expect((await llamar("marketing_pub_reintentar_fallidos", { lote_id: LOTE })).texto).toMatch(/no existe/);
    expect((await llamar("marketing_pub_reintentar_fallidos", { lote_id: "1 or 1=1" })).texto).toMatch(/no es válido/);
  });

  it("reintenta solo los fallidos", async () => {
    m.cola.reintentarFallidos.mockResolvedValue({ reencolados: 2, ocupados: 0, repuestos: 1 });
    expect((await llamar("marketing_pub_reintentar_fallidos", { lote_id: LOTE })).datos).toMatchObject({ reencolados: 2, omitidos_por_repetidos: 1 });
    expect(m.cola.reintentarFallidos).toHaveBeenCalledWith(2, LOTE);
  });
});

describe("cancelar un lote", () => {
  const fila = (extra: Record<string, unknown>) => ({ lote: LOTE, account_id: "9", estado: "descartado", ad_id: null, ...extra });
  beforeEach(() => {
    m.cola.estadoDeLotes.mockResolvedValue([{ lote: LOTE, avisos: ["Quedó un conjunto vacío."] }]);
  });

  it("descarta los pendientes y con error; lo creado en Meta sigue, y repetir no rompe nada", async () => {
    m.db.leerLote.mockResolvedValue([fila({}), fila({}), fila({ estado: "creado", ad_id: "70" }), fila({ estado: "subiendo" })]);
    m.db.cancelarLoRestante.mockResolvedValueOnce(2).mockResolvedValue(0);
    const { datos } = await llamar("marketing_pub_cancelar_lote", { lote_id: LOTE });
    expect(m.db.cancelarLoRestante).toHaveBeenCalledWith(2, LOTE, expect.any(Number), ["pendiente", "error"]);
    expect(datos).toMatchObject({ descartados: 2, siguen_en_curso: 1, ya_creados_en_meta: 1, avisos: ["Quedó un conjunto vacío."] });
    const otra = await llamar("marketing_pub_cancelar_lote", { lote_id: LOTE });
    expect(otra.error).toBe(false);
    expect(otra.datos.descartados).toBe(0);
  });

  it("con solo_pendientes=false alcanza también lo que se está subiendo", async () => {
    m.db.leerLote.mockResolvedValue([fila({})]);
    m.db.cancelarLoRestante.mockResolvedValue(1);
    await llamar("marketing_pub_cancelar_lote", { lote_id: LOTE, solo_pendientes: false });
    expect(m.db.cancelarLoRestante.mock.calls[0][3]).toEqual(["pendiente", "error", "subiendo", "procesando"]);
    expect((await llamar("marketing_pub_cancelar_lote", { lote_id: LOTE, solo_pendientes: "no" })).texto).toMatch(/true o false/);
  });

  it("un lote de otra tienda no existe", async () => {
    m.db.leerLote.mockResolvedValue([]);
    expect((await llamar("marketing_pub_cancelar_lote", { lote_id: LOTE })).texto).toMatch(/no existe/);
    expect(m.db.cancelarLoRestante).not.toHaveBeenCalled();
  });
});

describe("listar recursos", () => {
  it("cuentas; con campaña, sus conjuntos y plantillas, y si pide presupuesto; con carpeta, los archivos", async () => {
    m.meta.campanasDestino.mockResolvedValue([{ id: "112", nombre: "ABO", estado: "ACTIVE", cbo: false }]);
    m.meta.conjuntosDestino.mockResolvedValue([{ id: "223", nombre: "Base", estado: "ACTIVE", destino: "WEBSITE", whatsapp: null, presupuesto: 2000, presupuestoTotal: false }]);
    m.meta.anunciosDeCampana.mockResolvedValue([{ id: "333", nombre: "P", estado: "ACTIVE", conjuntoId: "223", plantilla: { destino: "web", cuerpos: ["Texto"], titulos: ["Título"], descripciones: [], boton: { type: "SHOP_NOW" }, enlace: "https://tienda.test/p" }, identidad: { acceso: "si" } }, { id: "334", nombre: "No sirve", plantilla: null }]);
    m.drive.listarCreativos.mockResolvedValue({ creativos: [{ id: ARCHIVOS[0], name: "a.mp4", tipo: "video", md5: "m1", modifiedTime: "2026-12-29T00:00:00Z", proporcion: "9:16", problemas: [] }, { id: ARCHIVOS[1], name: "b.mp4", tipo: "video", md5: "m2", modifiedTime: "2026-12-30T00:00:00Z", proporcion: "9:16", problemas: [] }], incompleta: false });
    m.db.publicadosPorMd5.mockResolvedValue(new Map([["m1", { veces: 1, ultimo: { fecha: "2026-12-20T00:00:00Z" } }]]));
    m.drive.listarSubcarpetas.mockResolvedValue({ subcarpetas: [{ id: ARCHIVOS[1], nombre: "3012", modificada: "2026-12-30T00:00:00Z" }], incompleta: false });
    const { datos } = await llamar("marketing_pub_listar_recursos", { ad_account_id: "977543905316404", campaign_id: "112", carpeta_drive: `https://drive.google.com/drive/folders/${ARCHIVOS[0]}` });
    expect(datos.campana).toMatchObject({ presupuesto_en: "conjuntos (ABO)", conjunto_nuevo: "daily_budget obligatorio." });
    expect(datos.conjuntos[0]).toMatchObject({ conjunto_id: "223", daily_budget: { valor: 2000, texto: "USD 20,00" } });
    expect(datos.anuncios_plantilla).toHaveLength(1);
    // Lo que heredaría un anuncio nuevo, para revisarlo antes de publicar.
    expect(datos.anuncios_plantilla[0]).toMatchObject({ textos_principales: ["Texto"], titulos: ["Título"], descripciones: [], cta: "SHOP_NOW", enlace: "https://tienda.test/p" });
    expect(datos.subcarpetas).toEqual([{ drive_folder_id: ARCHIVOS[1], nombre: "3012", modificado: "2026-12-30T00:00:00Z" }]);
    // Los más recientes primero, con lo ya publicado marcado.
    expect(datos.archivos.map((a: { nombre: string; ya_publicado: string | null }) => [a.nombre, Boolean(a.ya_publicado)])).toEqual([["b.mp4", false], ["a.mp4", true]]);
    expect((await llamar("marketing_pub_listar_recursos", { ad_account_id: "123" })).texto).toMatch(/no es de esta tienda/);
  });
});

it("con el permiso de publicar no se puede activar anuncios: ni una herramienta ni una importación", async () => {
  for (const archivo of ["lib/kairo-mcp-publicador.ts", "lib/kairo-mcp-server.ts", "lib/kairo-mcp.ts"])
    expect(readFileSync(archivo, "utf8")).not.toMatch(/activarPublicacion|status:\s*"ACTIVE"/);
  const { result } = await pedir("tools/list");
  expect(result.tools.map((t: { name: string }) => t.name).filter((n: string) => /activ/i.test(n))).toEqual([]);
});
