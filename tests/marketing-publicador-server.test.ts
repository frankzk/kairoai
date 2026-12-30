// Publicador de Marketing: lo que le manda a Meta, paso a paso.
//
// POR QUE ESTE TEST EXISTE: desde aquí no se puede probar contra Meta. Este
// test fija el orden y el contenido de cada llamada: que el video viaja por
// tramos sin cargarse entero, que cada id se guarda antes de seguir (para no
// crear nada dos veces si la función se corta), que el anuncio nace en pausa
// y que el token nunca sale en una URL ni en un mensaje de error.
import { beforeEach, describe, expect, it, vi } from "vitest";

const drive = vi.hoisted(() => ({
  leerCreativo: vi.fn(),
  descargarTramo: vi.fn(),
  miniaturaDe: vi.fn(),
}));
vi.mock("@/lib/drive-server", async (original) => ({ ...(await original<typeof import("../lib/drive-server")>()), ...drive }));
vi.mock("../lib/drive-server", async (original) => ({ ...(await original<typeof import("../lib/drive-server")>()), ...drive }));

import {
  activarPublicacion,
  anunciosDeCampana,
  anunciosDeConjunto,
  avanzarPublicacion,
  CADA_30_SEGUNDOS,
  campanasDestino,
  cuentasDelPublicador,
  permisoDeEscritura,
  tokensIncompletos,
  conjuntosDestino,
  buscarConjuntoCreado,
  configurarConjunto,
  copiarConjunto,
  crearConjuntoWhatsapp,
  estadosEnMeta,
  leerDestino,
  olvidarNombresLeidos,
  PRESUPUESTO_MS,
  PublicadorError,
  SIN_PERMISO_EN_CREATIVO,
  volumenDeAnuncios,
} from "../lib/marketing-publicador-server";
import { ESPERA_SIN_DATO_SEG, type CupoCuenta, type Publicacion } from "../lib/marketing-publicador";

const TOKEN = "EAAB-token-secreto";
const CUENTA = "977543905316404";
const ENV = { META_CR_ACCESS_TOKEN: TOKEN, META_CR_AD_ACCOUNT_IDS: CUENTA, META_CR_GRAPH_VERSION: "v27.0" };
const BASE = "https://graph.facebook.com/v27.0";

interface Llamada {
  metodo: string;
  url: string;
  ruta: string;
  params: Record<string, string>;
  cabeceras: Record<string, string>;
  trozo?: number;
}
type Respuesta = { status?: number; json?: unknown; bytes?: Buffer; tipo?: string; cabeceras?: Record<string, string> };

/** Graph de mentira: contesta según método y ruta, y anota cada llamada. */
function graph(reglas: Array<[RegExp, (l: Llamada) => Respuesta]>) {
  const llamadas: Llamada[] = [];
  const fetcher = vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(entrada));
    const params: Record<string, string> = {};
    url.searchParams.forEach((valor, clave) => (params[clave] = valor));
    let trozo: number | undefined;
    if (init?.body instanceof FormData) {
      for (const [clave, valor] of Array.from(init.body.entries())) {
        if (typeof valor === "string") params[clave] = valor;
        else trozo = (valor as Blob).size;
      }
    } else if (typeof init?.body === "string") new URLSearchParams(init.body).forEach((valor, clave) => (params[clave] = valor));
    const llamada: Llamada = {
      metodo: init?.method ?? "GET",
      url: url.toString(),
      ruta: `${init?.method ?? "GET"} ${url.origin === "https://graph.facebook.com" ? url.pathname.replace("/v27.0", "") : url.origin + url.pathname}`,
      params,
      cabeceras: (init?.headers ?? {}) as Record<string, string>,
      trozo,
    };
    llamadas.push(llamada);
    const regla = reglas.find(([patron]) => patron.test(llamada.ruta));
    const r = regla ? regla[1](llamada) : { status: 404, json: { error: { code: 100, message: `sin regla: ${llamada.ruta}` } } };
    return new Response(r.bytes ? new Uint8Array(r.bytes) : JSON.stringify(r.json ?? {}), {
      status: r.status ?? 200,
      headers: { "content-type": r.tipo ?? "application/json", ...(r.cabeceras ?? {}) },
    });
  });
  return { fetcher: fetcher as unknown as typeof fetch, llamadas, rutas: () => llamadas.map((l) => l.ruta) };
}

const PLANTILLA_AD = {
  id: "333",
  name: "WSP BATANA 19",
  conversion_domain: "mirevacostarica.com",
  creative: {
    id: "444",
    object_story_spec: {
      page_id: "876784432194385",
      video_data: { video_id: "999000", image_hash: "viejohash0000000", call_to_action: { type: "WHATSAPP_MESSAGE", value: { link: "https://api.whatsapp.com/send" } } },
    },
    asset_feed_spec: { bodies: [{ text: "A" }, { text: "B" }], titles: [{ text: "T" }], optimization_type: "DEGREES_OF_FREEDOM" },
  },
};

const pub = (extra: Partial<Publicacion> = {}): Publicacion => ({
  id: 7,
  store_id: 1,
  lote: "0f0f0f0f-0000-4000-8000-000000000001",
  account_id: CUENTA,
  campaign_id: "111",
  campaign_name: "CBO BATANA",
  adset_id: "222",
  adset_name: "Creativos 1512",
  adset_nuevo: false,
  adset_origen: null,
  drive_file_id: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
  drive_file_name: "BATANA_1512_A 1.mp4",
  drive_md5: "md5a",
  drive_size: 25,
  tipo: "video",
  plantilla_ad_id: "333",
  ad_name: "BATANA_1512_A 1",
  textos: {},
  estado: "pendiente",
  avance: {},
  tomado_hasta: null,
  video_id: null,
  image_hash: null,
  creative_id: null,
  ad_id: null,
  error: null,
  created_by: "1:Persona A",
  created_at: "2026-12-15T10:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
  activated_by: null,
  activated_at: null,
  conjunto_id: null,
  en_cola: true,
  simple: false,
  intentos: 0,
  siguiente_intento: null,
  ...extra,
});

const ARCHIVO = { id: "f", name: "BATANA_1512_A 1.mp4", mimeType: "video/mp4", size: 25, md5: "md5a", tipo: "video", problemas: [], proporcion: "9:16" };

/** Las reglas de un video que sube en dos tramos (10 + 15 bytes) y queda listo. */
const REGLAS_VIDEO = (extra: Array<[RegExp, (l: Llamada) => Respuesta]> = []): Array<[RegExp, (l: Llamada) => Respuesta]> => [
  ...extra,
  [
    /^POST \/act_\d+\/advideos$/,
    (l) =>
      l.params.upload_phase === "start"
        ? { json: { video_id: "5550001", upload_session_id: "8880001", start_offset: "0", end_offset: "10" } }
        : l.params.upload_phase === "transfer"
          ? { json: l.params.start_offset === "0" ? { start_offset: "10", end_offset: "25" } : { start_offset: "25", end_offset: "25" } }
          : { json: { success: true } },
  ],
  [/^GET \/5550001$/, () => ({ json: { status: { video_status: "ready" } } })],
  [/^GET \/5550001\/thumbnails$/, () => ({ json: { data: [{ uri: "https://scontent.xx.fbcdn.net/v/portada.jpg", is_preferred: true }] } })],
  [/^GET https:\/\/scontent\.xx\.fbcdn\.net/, () => ({ bytes: Buffer.from("jpeg-de-meta"), tipo: "image/jpeg" })],
  [/^POST \/act_\d+\/adimages$/, () => ({ json: { images: { bytes: { hash: "aaaabbbbccccdddd" } } } })],
  [/^GET \/act_\d+\/ads$/, (l) => ({ json: { data: l.params.filtering.includes('"id"') ? [PLANTILLA_AD] : [] } })],
  [/^POST \/act_\d+\/adcreatives$/, () => ({ json: { id: "6660001" } })],
  [/^POST \/act_\d+\/ads$/, () => ({ json: { id: "7770001" } })],
];

beforeEach(() => {
  vi.clearAllMocks();
  olvidarNombresLeidos();
  drive.leerCreativo.mockResolvedValue(ARCHIVO);
  drive.descargarTramo.mockImplementation(async (_id: string, desde: number, hasta: number) => Buffer.alloc(hasta - desde, 1));
  drive.miniaturaDe.mockResolvedValue(null);
});

/**
 * Lo que hace la pantalla: llama al paso una y otra vez hasta que no haya que
 * seguir, y cada llamada parte del renglón tal como quedó guardado.
 */
async function hastaTerminar(inicial: Publicacion, deps: Parameters<typeof avanzarPublicacion>[3], opciones: { simple?: boolean } = {}) {
  let renglon = inicial;
  const guardados: unknown[] = [];
  const pasos: Array<Awaited<ReturnType<typeof avanzarPublicacion>>> = [];
  for (let vuelta = 0; vuelta < 10; vuelta++) {
    const r = await avanzarPublicacion(
      renglon,
      opciones,
      async (c) => {
        guardados.push(c);
        renglon = { ...renglon, ...c } as Publicacion;
      },
      deps,
    );
    pasos.push(r);
    renglon = { ...renglon, ...r.cambios } as Publicacion;
    if (!r.seguir) break;
  }
  return { ultimo: pasos.at(-1)!, pasos, guardados, renglon };
}

describe("publicar un video", () => {
  it("sube por tramos, espera, crea el creativo y el anuncio EN PAUSA, en ese orden", async () => {
    const g = graph(REGLAS_VIDEO());
    const { ultimo: r, pasos, guardados } = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });

    // Recién subido, el paso devuelve el control: Meta todavía lo procesa.
    expect(pasos).toHaveLength(2);
    expect(pasos[0]).toEqual({
      cambios: { estado: "procesando", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25, consultas: 0 } },
      seguir: true,
    });
    expect(r).toEqual({ cambios: { estado: "creado", ad_id: "7770001", creative_id: "6660001", error: null }, seguir: false });
    expect(g.rutas()).toEqual([
      `POST /act_${CUENTA}/advideos`, // start
      `POST /act_${CUENTA}/advideos`, // tramo 0–10
      `POST /act_${CUENTA}/advideos`, // tramo 10–25
      `POST /act_${CUENTA}/advideos`, // finish
      "GET /5550001",
      "GET /5550001/thumbnails",
      "GET https://scontent.xx.fbcdn.net/v/portada.jpg",
      `POST /act_${CUENTA}/adimages`,
      `GET /act_${CUENTA}/ads`, // la plantilla
      `POST /act_${CUENTA}/adcreatives`, // recién creado: ningún anuncio puede usarlo todavía
      `POST /act_${CUENTA}/ads`,
    ]);

    // El video nunca se pide entero: solo los tramos que indica Meta.
    expect(drive.descargarTramo.mock.calls.map((c) => [c[1], c[2]])).toEqual([[0, 10], [10, 25]]);
    expect(g.llamadas[0].params).toMatchObject({ upload_phase: "start", file_size: "25" });
    expect(g.llamadas[1]).toMatchObject({ params: { upload_phase: "transfer", upload_session_id: "8880001", start_offset: "0" }, trozo: 10 });
    expect(g.llamadas[2]).toMatchObject({ params: { start_offset: "10" }, trozo: 15 });
    expect(g.llamadas[3].params).toMatchObject({ upload_phase: "finish", upload_session_id: "8880001" });

    const creativo = g.llamadas.find((l) => l.ruta.endsWith("/adcreatives"))!.params;
    expect(JSON.parse(creativo.object_story_spec).video_data).toEqual({
      video_id: "5550001",
      image_hash: "aaaabbbbccccdddd",
      call_to_action: { type: "WHATSAPP_MESSAGE", value: { link: "https://api.whatsapp.com/send" } },
    });
    expect(JSON.parse(creativo.asset_feed_spec).bodies).toEqual([{ text: "A" }, { text: "B" }]);

    expect(g.llamadas.at(-1)!.params).toEqual({
      name: "BATANA_1512_A 1",
      adset_id: "222",
      creative: '{"creative_id":"6660001"}',
      status: "PAUSED",
      conversion_domain: "mirevacostarica.com",
    });

    // Cada id se guarda antes del paso siguiente.
    expect(guardados).toEqual([
      { estado: "subiendo", video_id: "5550001", avance: { sesion: "8880001", desde: 0, hasta: 10 } },
      { estado: "subiendo", video_id: "5550001", avance: { sesion: "8880001", desde: 10, hasta: 25 } },
      { estado: "subiendo", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25 } },
      { estado: "procesando", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25, consultas: 0 } },
      { image_hash: "aaaabbbbccccdddd" },
      { creative_id: "6660001" },
    ]);
  });

  it("el token va solo en la cabecera, nunca en una URL, y no viaja al CDN", async () => {
    const g = graph(REGLAS_VIDEO());
    await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(g.rutas()).toContain("GET https://scontent.xx.fbcdn.net/v/portada.jpg");
    for (const l of g.llamadas) {
      expect(l.url).not.toContain(TOKEN);
      if (l.url.startsWith(BASE)) expect(l.cabeceras.Authorization).toBe(`Bearer ${TOKEN}`);
      else expect(l.cabeceras.Authorization).toBeUndefined();
    }
  });

  it("si se acaba el tiempo a mitad de la subida, devuelve el control y retoma después", async () => {
    const g = graph(REGLAS_VIDEO());
    let reloj = 1_000_000;
    const ahora = () => reloj;
    drive.descargarTramo.mockImplementation(async (_id: string, desde: number, hasta: number) => {
      reloj += PRESUPUESTO_MS + 1; // el primer tramo se come todo el presupuesto
      return Buffer.alloc(hasta - desde, 1);
    });
    const primera = await avanzarPublicacion(pub(), {}, async () => undefined, { store: "mireva-cr", env: ENV, fetcher: g.fetcher, now: ahora });
    expect(primera).toEqual({
      cambios: { estado: "subiendo", video_id: "5550001", avance: { sesion: "8880001", desde: 10, hasta: 25 } },
      seguir: true,
    });
    expect(g.rutas().filter((r) => r.endsWith("/adcreatives"))).toHaveLength(0);

    // Segunda llamada: sigue desde el byte 10 con la misma sesión, sin abrir otra.
    const g2 = graph(REGLAS_VIDEO());
    drive.descargarTramo.mockImplementation(async (_id: string, desde: number, hasta: number) => Buffer.alloc(hasta - desde, 1));
    const { ultimo: segunda } = await hastaTerminar(pub({ estado: "subiendo", video_id: "5550001", avance: { sesion: "8880001", desde: 10, hasta: 25 } }), {
      store: "mireva-cr",
      env: ENV,
      fetcher: g2.fetcher,
    });
    expect(segunda.cambios.estado).toBe("creado");
    expect(g2.llamadas.filter((l) => l.params.upload_phase === "start")).toHaveLength(0);
    expect(drive.descargarTramo.mock.calls.at(-1)!.slice(1, 3)).toEqual([10, 25]);
  });

  it("cerca del tope de Meta sube un tramo por llamada y devuelve el control, sin perder nada", async () => {
    const usoAlto = { "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 93, reset_time_duration: 120, ads_api_access_tier: "development_access" }) };
    const g = graph(
      REGLAS_VIDEO([
        [
          /^POST \/act_\d+\/advideos$/,
          (l) =>
            l.params.upload_phase === "start"
              ? { json: { video_id: "5550001", upload_session_id: "8880001", start_offset: "0", end_offset: "10" } }
              : l.params.upload_phase === "transfer"
                ? { json: l.params.start_offset === "0" ? { start_offset: "10", end_offset: "25" } : { start_offset: "25", end_offset: "25" }, cabeceras: usoAlto }
                : { json: { success: true } },
        ],
      ]),
    );
    const uso = new Map<string, CupoCuenta>();
    const { pasos, ultimo } = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher, uso });
    // Primera llamada: abre la sesión y manda un solo tramo; la segunda, el que falta.
    expect(pasos[0]).toEqual({ cambios: { estado: "subiendo", video_id: "5550001", avance: { sesion: "8880001", desde: 10, hasta: 25 } }, seguir: true });
    expect(ultimo.cambios).toMatchObject({ estado: "creado", ad_id: "7770001" });
    expect(g.llamadas.filter((l) => l.params.upload_phase === "transfer")).toHaveLength(2);
    expect(uso.get(CUENTA)).toMatchObject({ uso: 93, reinicio: 120, acceso: "limitado", espera: null });
  });

  it("mientras Meta procesa el video no crea nada y pide volver a consultar", async () => {
    const g = graph(REGLAS_VIDEO([[/^GET \/5550001$/, () => ({ json: { status: { video_status: "processing" } } })]]));
    const r = await avanzarPublicacion(
      pub({ estado: "procesando", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25, consultas: 2 } }),
      {},
      async () => undefined,
      { store: "mireva-cr", env: ENV, fetcher: g.fetcher },
    );
    expect(r).toEqual({ cambios: { estado: "procesando", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25, consultas: 3 } }, seguir: true });
    expect(g.rutas()).toEqual(["GET /5550001"]);
  });

  it("sin la portada de Meta usa la de Drive; sin ninguna, espera", async () => {
    const sinMeta: Array<[RegExp, (l: Llamada) => Respuesta]> = [[/^GET \/5550001\/thumbnails$/, () => ({ status: 400, json: { error: { code: 200 } } })]];
    const listo = pub({ estado: "procesando", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25, consultas: 0 } });

    const g = graph(REGLAS_VIDEO(sinMeta));
    expect((await avanzarPublicacion(listo, {}, async () => undefined, { store: "mireva-cr", env: ENV, fetcher: g.fetcher })).seguir).toBe(true);
    expect(g.rutas().some((r) => r.endsWith("/adimages"))).toBe(false);

    drive.miniaturaDe.mockResolvedValue({ bytes: Buffer.from("jpeg-de-drive"), tipo: "image/jpeg" });
    const g2 = graph(REGLAS_VIDEO(sinMeta));
    const r = await avanzarPublicacion(listo, {}, async () => undefined, { store: "mireva-cr", env: ENV, fetcher: g2.fetcher });
    expect(r.cambios.estado).toBe("creado");
    expect(g2.llamadas.find((l) => l.ruta.endsWith("/adimages"))!.params.bytes).toBe(Buffer.from("jpeg-de-drive").toString("base64"));
  });

  it("si el creativo ya existe y el anuncio ya está en el conjunto, no crea otro", async () => {
    const g = graph(REGLAS_VIDEO([[/^GET \/act_\d+\/ads$/, () => ({ json: { data: [{ id: "7770009", creative: { id: "6660001" } }] } })]]));
    const r = await avanzarPublicacion(pub({ estado: "pendiente", video_id: "5550001", creative_id: "6660001" }), {}, async () => undefined, {
      store: "mireva-cr",
      env: ENV,
      fetcher: g.fetcher,
    });
    expect(r.cambios).toMatchObject({ estado: "creado", ad_id: "7770009" });
    expect(g.rutas()).toEqual([`GET /act_${CUENTA}/ads`]);
  });

  it("un rechazo de Meta queda como error con el motivo para la persona, sin el mensaje técnico ni el token", async () => {
    const g = graph(
      REGLAS_VIDEO([
        [
          /^POST \/act_\d+\/adcreatives$/,
          () => ({ status: 400, json: { error: { code: 100, message: `Invalid parameter ${TOKEN}`, error_user_title: "Texto no admitido", error_user_msg: "Revisa las opciones de texto." } } }),
        ],
      ]),
    );
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { ultimo: r } = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(r).toEqual({ cambios: { estado: "error", error: "Meta rechazó la solicitud. Texto no admitido: Revisa las opciones de texto." }, seguir: false });
    expect(g.rutas().filter((x) => x === `POST /act_${CUENTA}/ads`)).toHaveLength(0);
    expect(aviso.mock.calls.flat().join(" ")).not.toContain(TOKEN);
    aviso.mockRestore();
  });

  it("con el límite de solicitudes no queda en error: espera lo que dice Meta y sigue donde quedó", async () => {
    // 16/12/2026: «User request limit reached» (código 17) dejaba anuncios en error a mitad del lote.
    let frenado = false;
    const g = graph(
      REGLAS_VIDEO([
        [
          /^POST \/act_\d+\/adcreatives$/,
          () => {
            if (frenado) return { json: { id: "6660001" } };
            frenado = true;
            return {
              status: 400,
              json: { error: { code: 17, error_subcode: 2446079, message: "User request limit reached" } },
              cabeceras: {
                "x-business-use-case-usage": JSON.stringify({ [CUENTA]: [{ type: "ads_management", call_count: 100, estimated_time_to_regain_access: 3, ads_api_access_tier: "development_access" }] }),
              },
            };
          },
        ],
      ]),
    );
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { ultimo, pasos } = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(pasos.find((p) => p.esperaSeg)).toEqual({ cambios: {}, seguir: true, esperaSeg: 180, freno: "limite" });
    expect(pasos.some((p) => p.cambios.estado === "error")).toBe(false);
    expect(ultimo.cambios).toMatchObject({ estado: "creado", ad_id: "7770001" });
    // El video no se volvió a subir.
    expect(g.rutas().filter((x) => x === `POST /act_${CUENTA}/advideos`)).toHaveLength(4);
    expect(aviso.mock.calls.flat().join(" ")).toContain("development_access");
    aviso.mockRestore();
  });

  it("si Meta limita sin decir cuánto, espera un rato fijo; el aviso de una lectura dice los minutos cuando Meta los da", async () => {
    const limite = { status: 400, json: { error: { code: 80004, message: "There have been too many calls to this ad-account." } } };
    const g = graph(REGLAS_VIDEO([[/^POST \/act_\d+\/adcreatives$/, () => limite]]));
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await avanzarPublicacion(
      pub({ estado: "procesando", video_id: "5550001", image_hash: "aaaabbbbccccdddd", avance: { consultas: 1 } }),
      {},
      async () => undefined,
      { store: "mireva-cr", env: ENV, fetcher: g.fetcher },
    );
    expect(r).toEqual({ cambios: {}, seguir: true, esperaSeg: ESPERA_SIN_DATO_SEG, freno: "limite" });

    const lectura = graph([[/^GET \/act_\d+\/campaigns$/, () => ({ ...limite, cabeceras: { "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 100, reset_time_duration: 290 }) } })]]);
    const fallo = await campanasDestino(CUENTA, { store: "mireva-cr", env: ENV, fetcher: lectura.fetcher }).catch((e) => e);
    expect(fallo).toBeInstanceOf(PublicadorError);
    expect(fallo).toMatchObject({ fallo: "limite", esperaSeg: 290, texto: "Meta está limitando las solicitudes de esta cuenta. Vuelve a intentarlo en 5 minutos." });

    // Sin cabeceras, la lectura también dice cuánto esperar (para repetirse sola), pero el texto no inventa minutos.
    const sinDato = graph([[/^GET \/act_\d+\/adsets$/, () => ({ status: 400, json: { error: { code: 17, error_subcode: 2446079, message: "User request limit reached" } } })]]);
    const otro = await conjuntosDestino(CUENTA, "111", { store: "mireva-cr", env: ENV, fetcher: sinDato.fetcher }).catch((e) => e);
    expect(otro).toMatchObject({ fallo: "limite", esperaSeg: ESPERA_SIN_DATO_SEG, texto: "Meta está limitando las solicitudes de esta cuenta. Espera unos minutos antes de seguir." });
    aviso.mockRestore();
  });

  it("sin permiso al crear el creativo, dice que falta el acceso a la página o al Instagram de la plantilla", async () => {
    const g = graph(
      REGLAS_VIDEO([
        [/^POST \/act_\d+\/adcreatives$/, () => ({ status: 400, json: { error: { code: 200, error_subcode: 1815199, type: "OAuthException", message: "Permissions error" } } })],
      ]),
    );
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { ultimo: r } = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(r).toEqual({ cambios: { estado: "error", error: SIN_PERMISO_EN_CREATIVO }, seguir: false });
    expect(SIN_PERMISO_EN_CREATIVO).toContain("Instagram");
    expect(g.rutas().filter((x) => x === `POST /act_${CUENTA}/ads`)).toHaveLength(0);
    aviso.mockRestore();
  });

  describe("mejoras de Advantage+ que Meta rechaza", () => {
    const CON_MEJORAS = {
      ...PLANTILLA_AD,
      creative: {
        ...PLANTILLA_AD.creative,
        degrees_of_freedom_spec: {
          creative_features_spec: {
            image_background_gen: { enroll_status: "OPT_IN" },
            text_optimizations: { enroll_status: "OPT_IN" },
            video_auto_crop: { enroll_status: "OPT_OUT" },
          },
        },
      },
    };
    const leerConMejoras: [RegExp, (l: Llamada) => Respuesta] = [
      /^GET \/act_\d+\/ads$/,
      (l) => ({ json: { data: l.params.filtering.includes('"id"') ? [CON_MEJORAS] : [] } }),
    ];
    const sinCatalogo = (msg = "La función de generación de fondos de imágenes solo está disponible si seleccionas un catálogo.") => ({
      status: 400,
      json: { error: { code: 100, error_subcode: 3858293, type: "OAuthException", message: "Invalid parameter", error_user_title: "No se seleccionó ningún catálogo", error_user_msg: msg } },
    });
    const mejorasDe = (l: Llamada) => (l.params.degrees_of_freedom_spec ? JSON.parse(l.params.degrees_of_freedom_spec).creative_features_spec : null);
    const creativos = (g: ReturnType<typeof graph>) => g.llamadas.filter((l) => l.ruta === `POST /act_${CUENTA}/adcreatives`);

    it("no manda la que pide catálogo; si rechaza una activada, lo crea con las que la plantilla apaga y con todos los textos", async () => {
      const g = graph(
        REGLAS_VIDEO([
          leerConMejoras,
          [/^POST \/act_\d+\/adcreatives$/, (l) => (l.params.degrees_of_freedom_spec?.includes("OPT_IN") ? sinCatalogo() : { json: { id: "6660001" } })],
        ]),
      );
      const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { ultimo: r } = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
      expect(r).toEqual({ cambios: { estado: "creado", ad_id: "7770001", creative_id: "6660001", error: null }, seguir: false });
      const [primero, segundo, ...resto] = creativos(g);
      expect(resto).toHaveLength(0);
      expect(mejorasDe(primero)).toEqual({ text_optimizations: { enroll_status: "OPT_IN" }, video_auto_crop: { enroll_status: "OPT_OUT" } });
      expect(mejorasDe(segundo)).toEqual({ video_auto_crop: { enroll_status: "OPT_OUT" } });
      for (const l of [primero, segundo]) expect(JSON.parse(l.params.asset_feed_spec).bodies).toEqual([{ text: "A" }, { text: "B" }]);
      expect(aviso.mock.calls.flat().join(" ")).toContain("solo las mejoras apagadas");
      aviso.mockRestore();
    });

    it("si las rechaza en todas las formas, prueba sin ninguna y deja el último motivo de Meta", async () => {
      let vez = 0;
      const g = graph(REGLAS_VIDEO([leerConMejoras, [/^POST \/act_\d+\/adcreatives$/, () => sinCatalogo(`Motivo ${++vez}`)]]));
      const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { ultimo: r } = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
      expect(r).toEqual({ cambios: { estado: "error", error: "Meta rechazó la solicitud. No se seleccionó ningún catálogo: Motivo 3" }, seguir: false });
      const llamadas = creativos(g);
      expect(llamadas.map(mejorasDe)).toEqual([
        { text_optimizations: { enroll_status: "OPT_IN" }, video_auto_crop: { enroll_status: "OPT_OUT" } },
        { video_auto_crop: { enroll_status: "OPT_OUT" } },
        null,
      ]);
      expect(JSON.parse(llamadas[2].params.asset_feed_spec).bodies).toHaveLength(2);
      expect(g.rutas()).not.toContain(`POST /act_${CUENTA}/ads`);
      aviso.mockRestore();
    });

    it("un fallo de permisos o la forma simple no prueban otra forma", async () => {
      const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const sinPermiso = graph(
        REGLAS_VIDEO([leerConMejoras, [/^POST \/act_\d+\/adcreatives$/, () => ({ status: 400, json: { error: { code: 200, error_subcode: 1815199, message: "Permissions error" } } })]]),
      );
      const a = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: sinPermiso.fetcher });
      expect(a.ultimo.cambios).toEqual({ estado: "error", error: SIN_PERMISO_EN_CREATIVO });
      expect(creativos(sinPermiso)).toHaveLength(1);

      const simple = graph(REGLAS_VIDEO([leerConMejoras, [/^POST \/act_\d+\/adcreatives$/, () => sinCatalogo()]]));
      const b = await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: simple.fetcher }, { simple: true });
      expect(b.ultimo.cambios).toMatchObject({ estado: "error" });
      expect(creativos(simple).map(mejorasDe)).toEqual([null]);
      aviso.mockRestore();
    });
  });

  it("si Meta le cambió el id al creativo, reconoce su anuncio por el nombre y por haber nacido después del renglón", async () => {
    const enConjunto = (creado: string) =>
      graph(REGLAS_VIDEO([[/^GET \/act_\d+\/ads$/, (l) => ({ json: { data: l.params.filtering.includes('"id"') ? [PLANTILLA_AD] : [{ id: "7770009", name: "BATANA_1512_A 1", created_time: creado, creative: { id: "otro" } }] } })]]));
    const renglon = pub({ estado: "procesando", video_id: "5550001", creative_id: "6660001" });

    const propio = enConjunto("2026-12-15T10:05:00+0000");
    const r = await avanzarPublicacion(renglon, {}, async () => undefined, { store: "mireva-cr", env: ENV, fetcher: propio.fetcher });
    expect(r.cambios).toMatchObject({ estado: "creado", ad_id: "7770009" });
    expect(propio.rutas().filter((x) => x.startsWith("POST"))).toHaveLength(0);

    // Uno con el mismo nombre pero ANTERIOR al renglón es de otra tanda: no se adopta.
    const viejo = enConjunto("2026-12-14T09:00:00+0000");
    const r2 = await avanzarPublicacion(renglon, {}, async () => undefined, { store: "mireva-cr", env: ENV, fetcher: viejo.fetcher });
    expect(r2.cambios).toMatchObject({ estado: "creado", ad_id: "7770001" });
  });

  it("si Meta no pudo procesar el video, lo suelta para que reintentar lo suba de nuevo", async () => {
    const g = graph(REGLAS_VIDEO([[/^GET \/5550001$/, () => ({ json: { status: { video_status: "error" } } })]]));
    const r = await avanzarPublicacion(
      pub({ estado: "procesando", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25, consultas: 1 } }),
      {},
      async () => undefined,
      { store: "mireva-cr", env: ENV, fetcher: g.fetcher },
    );
    expect(r).toEqual({ cambios: { estado: "error", error: expect.stringContaining("no pudo procesar"), video_id: null, avance: {} }, seguir: false });
  });

  it("no encadena pasos largos: si el tiempo se acabó tras subir la portada, devuelve el control sin perder nada", async () => {
    let reloj = 1_000_000;
    const g = graph(
      REGLAS_VIDEO([
        [
          /^POST \/act_\d+\/adimages$/,
          () => {
            reloj += PRESUPUESTO_MS + 1;
            return { json: { images: { bytes: { hash: "aaaabbbbccccdddd" } } } };
          },
        ],
      ]),
    );
    const guardados: unknown[] = [];
    const r = await avanzarPublicacion(
      pub({ estado: "procesando", video_id: "5550001", avance: { sesion: "8880001", desde: 25, hasta: 25, consultas: 0 } }),
      {},
      async (c) => void guardados.push(c),
      { store: "mireva-cr", env: ENV, fetcher: g.fetcher, now: () => reloj },
    );
    expect(r).toEqual({ cambios: {}, seguir: true });
    expect(guardados).toEqual([{ image_hash: "aaaabbbbccccdddd" }]);
    expect(g.rutas().some((x) => x.endsWith("/adcreatives"))).toBe(false);
  });

  it("copia de la plantilla el mensaje de bienvenida del chat", async () => {
    const conSaludo = {
      ...PLANTILLA_AD,
      creative: {
        ...PLANTILLA_AD.creative,
        object_story_spec: {
          page_id: "876784432194385",
          video_data: { ...PLANTILLA_AD.creative.object_story_spec.video_data, page_welcome_message: '{"type":"VISUAL_EDITOR","version":2}' },
        },
      },
    };
    const g = graph(REGLAS_VIDEO([[/^GET \/act_\d+\/ads$/, (l) => ({ json: { data: l.params.filtering.includes('"id"') ? [conSaludo] : [] } })]]));
    await hastaTerminar(pub(), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    const creativo = g.llamadas.find((l) => l.ruta.endsWith("/adcreatives"))!.params;
    expect(JSON.parse(creativo.object_story_spec).video_data.page_welcome_message).toBe('{"type":"VISUAL_EDITOR","version":2}');
  });

  it("si el archivo cambió en Drive después de armar el lote, no sube nada", async () => {
    drive.leerCreativo.mockResolvedValue({ ...ARCHIVO, md5: "otro" });
    const g = graph(REGLAS_VIDEO());
    const r = await avanzarPublicacion(pub(), {}, async () => undefined, { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(r.cambios).toEqual({ estado: "error", error: expect.stringContaining("cambió en Drive") });
    expect(g.llamadas).toHaveLength(0);
  });
});

describe("publicar una imagen", () => {
  it("la sube en bytes y crea el anuncio en pausa con la forma simple si se pide", async () => {
    drive.leerCreativo.mockResolvedValue({ ...ARCHIVO, name: "foto.jpg", mimeType: "image/jpeg", tipo: "imagen", size: 4 });
    drive.descargarTramo.mockResolvedValue(Buffer.from("foto"));
    const g = graph(REGLAS_VIDEO());
    const r = await avanzarPublicacion(pub({ tipo: "imagen", drive_file_name: "foto.jpg", drive_size: 4 }), { simple: true }, async () => undefined, {
      store: "mireva-cr",
      env: ENV,
      fetcher: g.fetcher,
    });
    expect(r.cambios.estado).toBe("creado");
    expect(g.rutas()).toEqual([`POST /act_${CUENTA}/adimages`, `GET /act_${CUENTA}/ads`, `POST /act_${CUENTA}/adcreatives`, `POST /act_${CUENTA}/ads`]);
    expect(g.llamadas[0].params.bytes).toBe(Buffer.from("foto").toString("base64"));
    const creativo = g.llamadas[2].params;
    expect(JSON.parse(creativo.object_story_spec).link_data).toMatchObject({ image_hash: "aaaabbbbccccdddd", link: "https://api.whatsapp.com/send", message: "A", name: "T" });
    expect(creativo).not.toHaveProperty("asset_feed_spec");
  });
});

describe("conjunto nuevo, destino y activación", () => {
  const depsDe = (g: ReturnType<typeof graph>) => ({ store: "mireva-cr", env: ENV, fetcher: g.fetcher });

  it("copia el conjunto EN PAUSA, sin sus anuncios, dentro de la campaña", async () => {
    const g = graph([[/^POST \/222\/copies$/, () => ({ json: { copied_adset_id: "2220002" } })]]);
    expect(await copiarConjunto({ cuenta: CUENTA, origen: "222", campana: "111" }, depsDe(g))).toEqual({ id: "2220002" });
    expect(g.llamadas).toHaveLength(1);
    expect(g.llamadas[0].params).toEqual({ campaign_id: "111", deep_copy: "false", status_option: "PAUSED", rename_options: '{"rename_strategy":"NO_RENAME"}' });
  });

  it("CBO: a la copia solo le pone el nombre; si Meta no lo acepta, sigue con el del original", async () => {
    const bien = graph([[/^POST \/2220002$/, () => ({ json: { success: true } })]]);
    const entrada = { cuenta: CUENTA, id: "2220002", nombre: "Creativos 1512", presupuesto: null };
    expect(await configurarConjunto(entrada, depsDe(bien))).toEqual({ renombrado: true });
    expect(bien.llamadas[0].params).toEqual({ name: "Creativos 1512" });
    const mal = graph([[/^POST \/2220002$/, () => ({ status: 500, json: { error: { code: 2, is_transient: true } } })]]);
    expect(await configurarConjunto(entrada, depsDe(mal))).toEqual({ renombrado: false });
  });

  it("ABO: manda nombre, presupuesto diario y pausa juntos; si Meta no lo acepta, corta", async () => {
    const entrada = { cuenta: CUENTA, id: "2220002", nombre: "Creativos 1512", presupuesto: 1500 };
    const bien = graph([[/^POST \/2220002$/, () => ({ json: { success: true } })]]);
    await configurarConjunto(entrada, depsDe(bien));
    expect(bien.llamadas[0].params).toEqual({ name: "Creativos 1512", daily_budget: "1500", status: "PAUSED" });
    const mal = graph([[/^POST \/2220002$/, () => ({ status: 400, json: { error: { code: 100, message: "budget" } } })]]);
    await expect(configurarConjunto(entrada, depsDe(mal))).rejects.toMatchObject({ fallo: "rechazado" });
  });

  it("cada conjunto, creativo y anuncio pide turno antes de escribir; sin turno, no se manda nada", async () => {
    const g = graph([[/copies$/, () => ({ json: { copied_adset_id: "2220002" } })]]);
    const reservar = vi.fn(async () => 42);
    await expect(copiarConjunto({ cuenta: CUENTA, origen: "222", campana: "111" }, { ...depsDe(g), reservar })).rejects.toMatchObject({ fallo: "ritmo", esperaSeg: 42 });
    expect(reservar).toHaveBeenCalledWith(CUENTA, "conjunto");
    expect(g.llamadas).toHaveLength(0);
  });

  it("de WhatsApp, tras un corte: solo reconoce el que tiene su nombre, su número y su presupuesto", async () => {
    const uno = { status: "PAUSED", name: "WSP", destination_type: "WHATSAPP", created_time: "2026-12-30T10:00:20+0000" };
    const g = graph([[/^GET \/act_\d+\/adsets$/, () => ({ json: { data: [
      { ...uno, id: "1", daily_budget: "900", promoted_object: { whatsapp_phone_number: "50433773645" } },
      { ...uno, id: "2", daily_budget: "1500", promoted_object: { whatsapp_phone_number: "51918201844" } },
      { ...uno, id: "3", daily_budget: "1500", promoted_object: { whatsapp_phone_number: "+504 3377-3645" } },
    ] } })]]);
    const buscar = (excluir: string[]) =>
      buscarConjuntoCreado({ cuenta: CUENTA, campana: "111", desde: "2026-12-30T10:00:00Z", excluir, busca: { deWhatsapp: true, nombre: "WSP", numero: "50433773645", presupuesto: 1500 } }, depsDe(g));
    expect(await buscar([])).toBe("3");
    expect(await buscar(["3"])).toBeNull();
  });

  describe("conjunto nuevo de WhatsApp", () => {
    const ORIGEN = {
      id: "222",
      optimization_goal: "CONVERSATIONS",
      billing_event: "IMPRESSIONS",
      destination_type: "WHATSAPP",
      targeting: { geo_locations: { countries: ["HN"] }, age_min: 25, excluded_custom_audiences: [{ id: "555" }] },
      promoted_object: { page_id: "897002020160278", custom_event_type: "PURCHASE", page_whatsapp_number_id: "1477645002095974", whatsapp_phone_number: "51918201844" },
      attribution_spec: [{ event_type: "CLICK_THROUGH", window_days: 7 }],
      daily_min_spend_target: "0",
    };
    const RECHAZO_ATRIBUCION = {
      status: 400,
      json: {
        error: {
          code: 100,
          error_subcode: 2490408,
          message: "Invalid parameter",
          error_user_title: "El intervalo de atribución no es válido",
          error_user_msg: "Usa uno de estos intervalos admitidos: 1 días.",
        },
      },
    };
    const deps = (fetcher: typeof fetch) => ({ store: "mireva-cr", env: ENV, fetcher });

    it("lo crea desde cero EN PAUSA con la configuración del original y el número elegido", async () => {
      const g = graph([
        [/^GET \/222$/, () => ({ json: ORIGEN })],
        [/^POST \/act_\d+\/adsets$/, () => ({ json: { id: "2220003" } })],
        [/^GET \/2220003$/, () => ({ json: { id: "2220003", attribution_spec: [{ event_type: "CLICK_THROUGH", window_days: 7 }] } })],
      ]);
      const creado = await crearConjuntoWhatsapp({ cuenta: CUENTA, origen: "222", campana: "111", nombre: "WSP Satya 1712", numero: "50433773645" }, deps(g.fetcher));
      expect(creado).toEqual({ id: "2220003", atribucionOrigen: "7 días por clic", atribucion: "7 días por clic", sinAtribucionDelOrigen: false });
      expect(g.rutas()).toEqual(["GET /222", `POST /act_${CUENTA}/adsets`, "GET /2220003"]);
      const p = g.llamadas[1].params;
      expect(p).toMatchObject({
        name: "WSP Satya 1712",
        campaign_id: "111",
        status: "PAUSED",
        optimization_goal: "CONVERSATIONS",
        billing_event: "IMPRESSIONS",
        destination_type: "WHATSAPP",
        attribution_spec: '[{"event_type":"CLICK_THROUGH","window_days":7}]',
      });
      expect(JSON.parse(p.targeting)).toEqual(ORIGEN.targeting);
      // Otro número: el id del número de la página del original sobra.
      expect(JSON.parse(p.promoted_object)).toEqual({ page_id: "897002020160278", custom_event_type: "PURCHASE", whatsapp_phone_number: "50433773645" });
      // Lo que vale 0 no se manda; nada de presupuesto (la campaña es CBO).
      expect(p).not.toHaveProperty("daily_min_spend_target");
      expect(p).not.toHaveProperty("daily_budget");
      expect(g.llamadas.every((l) => !l.url.includes(TOKEN))).toBe(true);
    });

    it("en una ABO lleva su presupuesto y la estrategia de puja del original; en una CBO, ninguno de los dos", async () => {
      const g = graph([
        [/^GET \/222$/, () => ({ json: { ...ORIGEN, bid_strategy: "COST_CAP", bid_amount: 700 } })],
        [/^POST \/act_\d+\/adsets$/, () => ({ json: { id: "2220003" } })],
        [/^GET \/2220003$/, () => ({ json: { id: "2220003" } })],
      ]);
      const entrada = { cuenta: CUENTA, origen: "222", campana: "111", nombre: "x", numero: null };
      await crearConjuntoWhatsapp({ ...entrada, presupuesto: 1500 }, deps(g.fetcher));
      expect(g.llamadas[1].params).toMatchObject({ daily_budget: "1500", bid_strategy: "COST_CAP", bid_amount: "700", status: "PAUSED" });
      await crearConjuntoWhatsapp(entrada, deps(g.fetcher));
      expect(g.llamadas[4].params).not.toHaveProperty("bid_strategy");
    });

    it("con el mismo número del original, deja el promoted_object como estaba", async () => {
      const g = graph([
        [/^GET \/222$/, () => ({ json: ORIGEN })],
        [/^POST \/act_\d+\/adsets$/, () => ({ json: { id: "2220003" } })],
        [/^GET \/2220003$/, () => ({ json: { id: "2220003" } })],
      ]);
      const creado = await crearConjuntoWhatsapp({ cuenta: CUENTA, origen: "222", campana: "111", nombre: "x", numero: "51918201844" }, deps(g.fetcher));
      expect(JSON.parse(g.llamadas[1].params.promoted_object)).toEqual(ORIGEN.promoted_object);
      expect(creado.atribucion).toBeNull();
    });

    it("si Meta rechaza la atribución del original, lo crea sin ella y dice cuál quedó", async () => {
      const g = graph([
        [/^GET \/222$/, () => ({ json: ORIGEN })],
        [/^POST \/act_\d+\/adsets$/, (l) => (l.params.attribution_spec ? RECHAZO_ATRIBUCION : { json: { id: "2220004" } })],
        [/^GET \/2220004$/, () => ({ json: { id: "2220004", attribution_spec: [{ event_type: "CLICK_THROUGH", window_days: 1 }] } })],
      ]);
      const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const creado = await crearConjuntoWhatsapp({ cuenta: CUENTA, origen: "222", campana: "111", nombre: "x", numero: "50433773645" }, deps(g.fetcher));
      aviso.mockRestore();
      expect(creado).toEqual({ id: "2220004", atribucionOrigen: "7 días por clic", atribucion: "1 día por clic", sinAtribucionDelOrigen: true });
      const posts = g.llamadas.filter((l) => l.metodo === "POST");
      expect(posts).toHaveLength(2);
      expect(posts[1].params).not.toHaveProperty("attribution_spec");
      expect(posts[1].params.status).toBe("PAUSED");
    });

    it("otro rechazo no se reintenta: se dice tal cual", async () => {
      const g = graph([
        [/^GET \/222$/, () => ({ json: ORIGEN })],
        [
          /^POST \/act_\d+\/adsets$/,
          () => ({ status: 400, json: { error: { code: 100, message: "Invalid parameter", error_user_title: "Número no válido", error_user_msg: "Ese número no está conectado a la página." } } }),
        ],
      ]);
      const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const fallo = await crearConjuntoWhatsapp({ cuenta: CUENTA, origen: "222", campana: "111", nombre: "x", numero: "50499999999" }, deps(g.fetcher)).catch((e) => e);
      aviso.mockRestore();
      expect(fallo).toBeInstanceOf(PublicadorError);
      expect(fallo).toMatchObject({ fallo: "rechazado", texto: "Meta rechazó la solicitud. Número no válido: Ese número no está conectado a la página." });
      expect(g.llamadas.filter((l) => l.metodo === "POST")).toHaveLength(1);
    });

    it("lee el número de WhatsApp de cada conjunto de la campaña", async () => {
      const g = graph([
        [
          /^GET \/act_\d+\/adsets$/,
          () => ({
            json: {
              data: [
                { id: "222", name: "WSP", campaign_id: "111", effective_status: "ACTIVE", destination_type: "WHATSAPP", promoted_object: ORIGEN.promoted_object },
                { id: "223", name: "Web", campaign_id: "111", effective_status: "ACTIVE", destination_type: "WEBSITE", promoted_object: { pixel_id: "1", custom_event_type: "PURCHASE" } },
              ],
            },
          }),
        ],
      ]);
      const conjuntos = await conjuntosDestino(CUENTA, "111", deps(g.fetcher));
      expect(conjuntos.map((c) => [c.id, c.whatsapp])).toEqual([["223", null], ["222", "51918201844"]]);
      expect(g.llamadas[0].params.fields).toContain("promoted_object");
    });
  });

  it("no da por bueno un conjunto distinto del que se pidió", async () => {
    const g = graph([
      [/^GET \/act_\d+\/adsets$/, () => ({ json: { data: [{ id: "999", name: "Otro", campaign_id: "111", effective_status: "ACTIVE" }] } })],
    ]);
    await expect(leerDestino(CUENTA, "222", { store: "mireva-cr", env: ENV, fetcher: g.fetcher })).rejects.toMatchObject({ texto: expect.stringContaining("ya no existe") });
  });

  it("reconoce una campaña CBO por su presupuesto y cuenta los anuncios del conjunto", async () => {
    const g = graph([
      [/^GET \/act_\d+\/campaigns$/, () => ({ json: { data: [{ id: "111", name: "CBO X", effective_status: "ACTIVE", daily_budget: "5000" }, { id: "112", name: "ABO Y", effective_status: "PAUSED" }] } })],
      [/^GET \/act_\d+\/adsets$/, () => ({ json: { data: [{ id: "222", name: "Conj", campaign_id: "111", effective_status: "ACTIVE" }] } })],
      [/^GET \/act_\d+\/ads$/, () => ({ json: { data: Array.from({ length: 48 }, (_, i) => ({ id: String(1000 + i) })) } })],
    ]);
    const deps = { store: "mireva-cr", env: ENV, fetcher: g.fetcher };
    expect((await campanasDestino(CUENTA, deps)).map((c) => [c.id, c.cbo])).toEqual([["111", true], ["112", false]]);
    expect(await leerDestino(CUENTA, "222", deps)).toMatchObject({ conjunto: { id: "222" }, campana: { id: "111", cbo: true }, anuncios: 48 });
  });

  it("anota el cupo de Meta de la cuenta tras cada respuesta, también las que salen bien", async () => {
    const g = graph([
      [
        /^GET \/act_\d+\/campaigns$/,
        () => ({
          json: { data: [{ id: "111", name: "CBO X", effective_status: "ACTIVE", daily_budget: "5000" }] },
          cabeceras: {
            "x-business-use-case-usage": JSON.stringify({
              [CUENTA]: [{ type: "ads_management", call_count: 41, total_cputime: 12, total_time: 18, estimated_time_to_regain_access: 0, ads_api_access_tier: "development_access" }],
              "999999999": [{ type: "ads_management", call_count: 99 }],
            }),
            "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 36.5, reset_time_duration: 75 }),
          },
        }),
      ],
    ]);
    const uso = new Map<string, CupoCuenta>();
    await campanasDestino(CUENTA, { store: "mireva-cr", env: ENV, fetcher: g.fetcher, uso });
    // Solo las cuentas de la tienda; lo más alto de lo que informa Meta.
    expect(Array.from(uso.values())).toEqual([{ cuenta: CUENTA, uso: 41, espera: null, reinicio: 75, acceso: "limitado" }]);
  });

  it("si Meta frena al activar, devuelve cuánto esperar para que la pantalla lo pida de nuevo sola", async () => {
    const g = graph([[/^POST \/\d+$/, () => ({ status: 400, json: { error: { code: 17, error_subcode: 2446079, message: "User request limit reached" } } })]]);
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await activarPublicacion(pub({ estado: "creado", ad_id: "7770001" }), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(r).toMatchObject({ ok: false, esperaSeg: ESPERA_SIN_DATO_SEG });
    aviso.mockRestore();
  });

  it("no trabaja en una cuenta que no es de la tienda", async () => {
    const g = graph([]);
    await expect(campanasDestino("123456", { store: "mireva-cr", env: ENV, fetcher: g.fetcher })).rejects.toBeInstanceOf(PublicadorError);
    expect(g.llamadas).toHaveLength(0);
  });

  it("activar enciende el conjunto nuevo y después el anuncio; en un conjunto existente, solo el anuncio", async () => {
    const reglas: Array<[RegExp, (l: Llamada) => Respuesta]> = [
      [/^GET \/act_\d+\/adsets$/, () => ({ json: { data: [{ id: "222", status: "PAUSED" }] } })],
      [/^POST \/\d+$/, () => ({ json: { success: true } })],
    ];
    const nuevo = graph(reglas);
    expect(await activarPublicacion(pub({ estado: "creado", ad_id: "7770001", adset_nuevo: true }), { store: "mireva-cr", env: ENV, fetcher: nuevo.fetcher })).toEqual({ ok: true });
    expect(nuevo.llamadas.map((l) => [l.ruta, l.params])).toEqual([
      [`GET /act_${CUENTA}/adsets`, expect.objectContaining({ fields: "id,status", filtering: JSON.stringify([{ field: "id", operator: "IN", value: ["222"] }]) })],
      ["POST /222", { status: "ACTIVE" }],
      ["POST /7770001", { status: "ACTIVE" }],
    ]);

    const existente = graph(reglas);
    await activarPublicacion(pub({ estado: "creado", ad_id: "7770001" }), { store: "mireva-cr", env: ENV, fetcher: existente.fetcher });
    expect(existente.rutas()).toEqual(["POST /7770001"]);

    const sinAnuncio = graph(reglas);
    expect(await activarPublicacion(pub({ estado: "creado" }), { store: "mireva-cr", env: ENV, fetcher: sinAnuncio.fetcher })).toMatchObject({ ok: false });
    expect(sinAnuncio.llamadas).toHaveLength(0);
  });

  it("el conjunto nuevo se enciende una sola vez por activación y no se toca si ya está encendido", async () => {
    // 16/12/2026: Meta deja cambiar un conjunto una vez cada 30 s; encenderlo una vez
    // por anuncio dejaba en pausa el 3.º y el 4.º anuncio de un lote de 4.
    let encendido = false;
    const g = graph([
      [/^GET \/act_\d+\/adsets$/, () => ({ json: { data: [{ id: "222", status: encendido ? "ACTIVE" : "PAUSED" }] } })],
      [
        /^POST \/222$/,
        () => {
          encendido = true;
          return { json: { success: true } };
        },
      ],
      [/^POST \/\d+$/, () => ({ json: { success: true } })],
    ]);
    const deps = { store: "mireva-cr", env: ENV, fetcher: g.fetcher };
    const encendidos = new Set<string>();
    for (const ad of ["7770001", "7770002", "7770003"]) {
      expect(await activarPublicacion(pub({ estado: "creado", ad_id: ad, adset_nuevo: true }), deps, encendidos)).toEqual({ ok: true });
    }
    expect(g.rutas()).toEqual([`GET /act_${CUENTA}/adsets`, "POST /222", "POST /7770001", "POST /7770002", "POST /7770003"]);

    // Otra activación más tarde: lee el conjunto, ya encendido, y solo enciende el anuncio.
    const despues = graph([
      [/^GET \/act_\d+\/adsets$/, () => ({ json: { data: [{ id: "222", status: "ACTIVE" }] } })],
      [/^POST \/\d+$/, () => ({ json: { success: true } })],
    ]);
    await activarPublicacion(pub({ estado: "creado", ad_id: "7770004", adset_nuevo: true }), { ...deps, fetcher: despues.fetcher });
    expect(despues.rutas()).toEqual([`GET /act_${CUENTA}/adsets`, "POST /7770004"]);
  });

  it("si Meta frena el cambio del conjunto (1 cada 30 s), lo dice así y el anuncio sigue en pausa", async () => {
    const g = graph([
      [/^GET \/act_\d+\/adsets$/, () => ({ json: { data: [{ id: "222", status: "PAUSED" }] } })],
      [
        /^POST \/222$/,
        () => ({
          status: 400,
          json: { error: { code: 613, error_subcode: 4841018, message: "(#613) Calls to this API have exceeded the concurrent request rate limit of 1 calls per 30 seconds." } },
        }),
      ],
      [/^POST \/\d+$/, () => ({ json: { success: true } })],
    ]);
    const r = await activarPublicacion(pub({ estado: "creado", ad_id: "7770001", adset_nuevo: true }), { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    // Con la espera: la pantalla vuelve a pedir la activación sola, medio minuto después.
    expect(r).toEqual({ ok: false, texto: CADA_30_SEGUNDOS, esperaSeg: 30 });
    expect(g.rutas()).not.toContain("POST /7770001");
  });

  it("lee el estado de revisión, si está encendido y el motivo de un rechazo", async () => {
    const g = graph([
      [
        /^GET \/act_\d+\/ads$/,
        () => ({
          json: {
            data: [
              { id: "1", status: "ACTIVE", effective_status: "PENDING_REVIEW" },
              { id: "2", status: "PAUSED", effective_status: "DISAPPROVED", ad_review_feedback: { global: { HEALTH: "Afirmaciones de salud" } } },
            ],
          },
        }),
      ],
    ]);
    const estados = await estadosEnMeta(CUENTA, ["1", "2"], { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(estados.get("1")).toEqual({ clave: "revision", etiqueta: "En revisión de Meta", motivo: null, encendido: true });
    expect(estados.get("2")).toEqual({ clave: "rechazado", etiqueta: "Rechazado por Meta", motivo: "Afirmaciones de salud", encendido: false });
    // 16/12/2026: con la lista de effective_status aparte, Meta contestaba «Invalid parameter».
    const lectura = g.llamadas[0];
    expect(lectura.params.effective_status).toBeUndefined();
    expect(JSON.parse(lectura.params.filtering)).toEqual([{ field: "id", operator: "IN", value: ["1", "2"] }]);
  });

  it("si Meta no acepta el motivo del rechazo, lee el estado sin él", async () => {
    const g = graph([
      [
        /^GET \/act_\d+\/ads$/,
        (l) =>
          l.params.fields.includes("ad_review_feedback")
            ? { status: 400, json: { error: { code: 100, error_subcode: 1815001, message: "Invalid parameter" } } }
            : { json: { data: [{ id: "1", status: "ACTIVE", effective_status: "ACTIVE" }] } },
      ],
    ]);
    const estados = await estadosEnMeta(CUENTA, ["1"], { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(estados.get("1")).toEqual({ clave: "activo", etiqueta: "Activo", motivo: null, encendido: true });
    expect(g.llamadas).toHaveLength(2);
  });
});

describe("anuncios activos por página", () => {
  it("lee cuántos tiene cada página que usa la cuenta y su tope", async () => {
    const g = graph([
      [
        /^GET \/act_\d+\/ads_volume$/,
        () => ({ json: { data: [{ actor_id: "876784432194385", actor_name: "Mireva Honduras", ads_running_or_in_review_count: 212, limit_on_ads_running_or_in_review: 250 }] } }),
      ],
    ]);
    expect(await volumenDeAnuncios(CUENTA, { store: "mireva-cr", env: ENV, fetcher: g.fetcher })).toEqual([{ id: "876784432194385", nombre: "Mireva Honduras", activos: 212, limite: 250 }]);
    expect(g.llamadas[0].params).toMatchObject({ show_breakdown_by_actor: "true" });
  });

  it("si Meta no acepta los campos pedidos, lee con los que da por omisión", async () => {
    const g = graph([
      [
        /^GET \/act_\d+\/ads_volume$/,
        (l) =>
          l.params.fields
            ? { status: 400, json: { error: { code: 100, message: "Tried accessing nonexisting field" } } }
            : { json: { data: [{ actor_id: "876784432194385", ads_running_or_in_review_count: 40 }] } },
      ],
    ]);
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await volumenDeAnuncios(CUENTA, { store: "mireva-cr", env: ENV, fetcher: g.fetcher })).toEqual([{ id: "876784432194385", nombre: "Página 876784432194385", activos: 40, limite: null }]);
    expect(g.llamadas).toHaveLength(2);
    aviso.mockRestore();
  });
});

describe("plantillas de toda la campaña", () => {
  it("lee los anuncios por campaña y dice de qué conjunto es cada uno", async () => {
    const g = graph([
      [
        /^GET \/act_\d+\/ads$/,
        () => ({
          json: {
            data: [
              { ...PLANTILLA_AD, adset_id: "223", effective_status: "PAUSED" },
              { ...PLANTILLA_AD, id: "334", name: "WSP BATANA 20", adset_id: "224", effective_status: "ACTIVE" },
              { id: "335", name: "Carrusel", adset_id: "224", creative: { id: "445", object_story_spec: {} } },
            ],
          },
        }),
      ],
      [/^GET \/me\/accounts$/, () => ({ json: { data: [{ id: "876784432194385", name: "Mireva Honduras", tasks: ["ADVERTISE"] }] } })],
    ]);
    const anuncios = await anunciosDeCampana(CUENTA, "111", { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    const lectura = g.llamadas.find((l) => l.ruta === `GET /act_${CUENTA}/ads`);
    expect(JSON.parse(lectura?.params.filtering ?? "[]")).toEqual([{ field: "campaign.id", operator: "IN", value: ["111"] }]);
    // Los activos primero y después de la A a la Z; el que no sirve, con su motivo.
    expect(anuncios.map((a) => [a.id, a.conjuntoId, a.plantilla ? "sirve" : a.motivo])).toEqual([
      ["334", "224", "sirve"],
      ["335", "224", expect.stringContaining("no sirve de plantilla")],
      ["333", "223", "sirve"],
    ]);
    expect(anuncios[1].identidad).toBeNull();
    expect(anuncios[0].identidad).toMatchObject({ pagina: { nombre: "Mireva Honduras" }, acceso: "si" });
  });
});

describe("la página y el Instagram de la plantilla", () => {
  const CON_IG = { ...PLANTILLA_AD, creative: { ...PLANTILLA_AD.creative, object_story_spec: { ...PLANTILLA_AD.creative.object_story_spec, instagram_user_id: "17841400000000001" } } };
  const anunciosDe = (...filas: unknown[]): [RegExp, (l: Llamada) => Respuesta] => [/^GET \/act_\d+\/ads$/, () => ({ json: { data: filas } })];

  it("con la página asignada al token y permiso de anuncios: nombre, Instagram y acceso", async () => {
    const g = graph([
      anunciosDe(CON_IG, { ...CON_IG, id: "334", name: "WSP BATANA 20" }),
      [
        /^GET \/me\/accounts$/,
        () => ({ json: { data: [{ id: "876784432194385", name: "Mireva Honduras", tasks: ["ADVERTISE", "ANALYZE"], instagram_business_account: { id: "17841400000000001", username: "mireva_honduras" } }] } }),
      ],
    ]);
    const anuncios = await anunciosDeConjunto(CUENTA, "222", { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(anuncios.map((a) => a.identidad)).toEqual([
      { pagina: { id: "876784432194385", nombre: "Mireva Honduras" }, instagram: { id: "17841400000000001", usuario: "mireva_honduras" }, acceso: "si" },
      { pagina: { id: "876784432194385", nombre: "Mireva Honduras" }, instagram: { id: "17841400000000001", usuario: "mireva_honduras" }, acceso: "si" },
    ]);
    // Todo salió de la lista de páginas del token: ninguna lectura más.
    expect(g.rutas().sort()).toEqual(["GET /act_977543905316404/ads", "GET /me/accounts"]);
  });

  it("un Instagram que Meta no deja leer se recuerda: al volver a la campaña no se gasta otra consulta en el mismo error", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const g = graph([
      anunciosDe(CON_IG),
      [/^GET \/me\/accounts$/, () => ({ json: { data: [{ id: "876784432194385", name: "Mireva Honduras", tasks: ["ADVERTISE"] }] } })],
      [/^GET \/17841400000000001$/, () => ({ status: 400, json: { error: { code: 100, error_subcode: 33, message: "Unsupported get request." } } })],
    ]);
    const deps = { store: "mireva-cr" as const, env: ENV, fetcher: g.fetcher };
    const primera = await anunciosDeCampana(CUENTA, "111", deps);
    const segunda = await anunciosDeCampana(CUENTA, "111", deps);
    expect(primera[0].identidad?.instagram).toEqual({ id: "17841400000000001", usuario: null });
    expect(segunda[0].identidad?.instagram).toEqual({ id: "17841400000000001", usuario: null });
    expect(g.rutas().filter((r) => r === "GET /17841400000000001")).toHaveLength(1);
    aviso.mockRestore();
  });

  it("sin la página entre las del token (o sin permiso de anuncios en ella): acceso no, con quién entra Kairo y qué le falta", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const yo: [RegExp, (l: Llamada) => Respuesta] = [/^GET \/me$/, () => ({ json: { id: "61591285847585", name: "kapso" } })];
    const permisos: [RegExp, (l: Llamada) => Respuesta] = [
      /^GET \/me\/permissions$/,
      () => ({
        json: {
          data: [
            { permission: "ads_management", status: "granted" },
            { permission: "business_management", status: "granted" },
            { permission: "pages_show_list", status: "granted" },
            { permission: "pages_manage_ads", status: "declined" },
          ],
        },
      }),
    ];
    const g = graph([
      anunciosDe(PLANTILLA_AD, { ...PLANTILLA_AD, id: "334", name: "WSP BATANA 20" }),
      [/^GET \/me\/accounts$/, () => ({ json: { data: [{ id: "651454458052149", name: "Otra", tasks: ["ADVERTISE"] }] } })],
      [/^GET \/876784432194385$/, () => ({ json: { name: "Mireva Honduras" } })],
      yo,
      permisos,
    ]);
    const anuncios = await anunciosDeConjunto(CUENTA, "222", { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(anuncios[0].identidad).toEqual({
      pagina: { id: "876784432194385", nombre: "Mireva Honduras" },
      instagram: null,
      acceso: "no",
      diagnostico: {
        usuario: { id: "61591285847585", nombre: "kapso" },
        paginas: ["Otra"],
        sinTareaDeAnuncios: false,
        // Declinado cuenta como faltante; el orden es el de PERMISOS_DE_PAGINA.
        faltan: ["pages_read_engagement", "pages_manage_ads"],
        variable: "META_CR_ACCESS_TOKEN",
      },
    });
    // Dos anuncios con la misma página: el nombre, el dueño y los permisos se leen una vez.
    for (const ruta of ["GET /876784432194385", "GET /me", "GET /me/permissions"]) expect(g.rutas().filter((r) => r === ruta)).toHaveLength(1);

    const soloVer = graph([
      anunciosDe(PLANTILLA_AD),
      [/^GET \/me\/accounts$/, () => ({ json: { data: [{ id: "876784432194385", name: "Mireva Honduras", tasks: ["ANALYZE", "MODERATE"] }] } })],
      yo,
      permisos,
    ]);
    const visto = (await anunciosDeConjunto(CUENTA, "222", { store: "mireva-cr", env: ENV, fetcher: soloVer.fetcher }))[0].identidad;
    expect(visto?.acceso).toBe("no");
    expect(visto?.diagnostico?.sinTareaDeAnuncios).toBe(true);
    aviso.mockRestore();
  });

  it("si Meta no dice el dueño ni los permisos del token, el aviso sigue sin ellos y sin el token en el registro", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const g = graph([
      anunciosDe(PLANTILLA_AD),
      [/^GET \/me\/accounts$/, () => ({ json: { data: [] } })],
      [/^GET \/me$/, () => ({ status: 400, json: { error: { code: 100, message: `token ${TOKEN} sin acceso` } } })],
      [/^GET \/me\/permissions$/, () => ({ status: 400, json: { error: { code: 100, message: "Unsupported" } } })],
    ]);
    const identidad = (await anunciosDeConjunto(CUENTA, "222", { store: "mireva-cr", env: ENV, fetcher: g.fetcher }))[0].identidad;
    expect(identidad?.diagnostico).toEqual({ usuario: null, paginas: [], sinTareaDeAnuncios: false, faltan: null, variable: "META_CR_ACCESS_TOKEN" });
    expect(JSON.stringify(identidad)).not.toContain(TOKEN);
    expect(JSON.stringify(aviso.mock.calls)).not.toContain(TOKEN);
    aviso.mockRestore();
  });

  it("si Meta no da las páginas del token, el acceso queda desconocido y la plantilla se lee igual", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const g = graph([
      anunciosDe(PLANTILLA_AD, { id: "335", name: "Carrusel", creative: { id: "445", object_story_spec: {} } }),
      [/^GET \/me\/accounts$/, () => ({ status: 403, json: { error: { code: 200, message: "Permissions error" } } })],
      [/^GET \/876784432194385$/, () => ({ status: 403, json: { error: { code: 10, message: "No permission" } } })],
    ]);
    const anuncios = await anunciosDeConjunto(CUENTA, "222", { store: "mireva-cr", env: ENV, fetcher: g.fetcher });
    expect(anuncios.find((a) => a.id === "333")?.identidad).toEqual({ pagina: { id: "876784432194385", nombre: null }, instagram: null, acceso: "desconocido" });
    expect(anuncios.find((a) => a.id === "335")).toMatchObject({ plantilla: null, identidad: null });
    expect(JSON.stringify(aviso.mock.calls)).not.toContain(TOKEN);
    aviso.mockRestore();
  });
});

// Mireva Costa Rica tiene cuentas en dos portafolios comerciales (18/12/2026):
// el token de un usuario del sistema solo ve las de su portafolio, así que
// cada cuenta tiene que ir con el suyo y nunca con el del otro.
describe("dos portafolios: un token por portafolio", () => {
  const TOKEN_2 = "EAAB-token-del-segundo-portafolio";
  const CUENTA_2 = "3056999617988381";
  const ENV_2 = { ...ENV, META_CR_2_ACCESS_TOKEN: TOKEN_2, META_CR_2_AD_ACCOUNT_IDS: `act_${CUENTA_2}` };
  const tokenDe = (l: Llamada) => l.cabeceras.Authorization;

  it("cada cuenta va con el token de su portafolio", async () => {
    const g = graph([[/^GET \/act_\d+\/campaigns$/, () => ({ json: { data: [] } })]]);
    const deps = { store: "mireva-cr", env: ENV_2, fetcher: g.fetcher };
    await campanasDestino(CUENTA, deps);
    await campanasDestino(CUENTA_2, deps);
    expect(g.llamadas.map((l) => [l.ruta, tokenDe(l)])).toEqual([
      [`GET /act_${CUENTA}/campaigns`, `Bearer ${TOKEN}`],
      [`GET /act_${CUENTA_2}/campaigns`, `Bearer ${TOKEN_2}`],
    ]);
  });

  it("lista las cuentas de los dos portafolios, cada una leída con su token", async () => {
    const g = graph([[/^GET \/act_\d+$/, (l) => ({ json: { name: l.ruta.endsWith(CUENTA_2) ? "Naturchain CR1" : "CR4", account_status: 1, currency: "USD" } })]]);
    const cuentas = await cuentasDelPublicador({ store: "mireva-cr", env: ENV_2, fetcher: g.fetcher });
    expect(cuentas.map((c) => [c.id, c.nombre, c.activa])).toEqual([
      [CUENTA, "CR4", true],
      [CUENTA_2, "Naturchain CR1", true],
    ]);
    expect(g.llamadas.map(tokenDe)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN_2}`]);
  });

  it("activar y publicar usan el token de la cuenta del anuncio", async () => {
    const g = graph([[/^POST \/\d+$/, () => ({ json: { success: true } })]]);
    await activarPublicacion(pub({ estado: "creado", account_id: CUENTA_2, ad_id: "7770001" }), { store: "mireva-cr", env: ENV_2, fetcher: g.fetcher });
    expect(g.llamadas.map((l) => [l.ruta, tokenDe(l)])).toEqual([["POST /7770001", `Bearer ${TOKEN_2}`]]);
  });

  it("dice qué token no tiene permiso para crear anuncios, por su nombre", async () => {
    const g = graph([
      [
        /^GET \/me\/permissions$/,
        (l) => ({ json: { data: [{ permission: "ads_management", status: tokenDe(l) === `Bearer ${TOKEN_2}` ? "declined" : "granted" }] } }),
      ],
    ]);
    const r = await permisoDeEscritura({ store: "mireva-cr", env: ENV_2, fetcher: g.fetcher });
    expect(r).toEqual({ permiso: "no", sinPermiso: ["META_CR_2_ACCESS_TOKEN"] });
    expect(JSON.stringify(r)).not.toContain(TOKEN_2);
  });

  it("con un solo token sigue como siempre", async () => {
    const g = graph([[/^GET \/me\/permissions$/, () => ({ json: { data: [{ permission: "ads_management", status: "granted" }] } })]]);
    expect(await permisoDeEscritura({ store: "mireva-cr", env: ENV, fetcher: g.fetcher })).toEqual({ permiso: "si", sinPermiso: [] });
    await expect(campanasDestino(CUENTA_2, { store: "mireva-cr", env: ENV, fetcher: g.fetcher })).rejects.toMatchObject({ texto: expect.stringContaining("no es de esta tienda") });
  });

  it("un segundo token a medias no se usa y se dice qué falta", async () => {
    const env = { ...ENV, META_CR_2_ACCESS_TOKEN: TOKEN_2 };
    expect(tokensIncompletos({ store: "mireva-cr", env })).toEqual(["META_CR_2_AD_ACCOUNT_IDS"]);
    expect(tokensIncompletos({ store: "mireva-cr", env: { ...ENV, META_CR_2_AD_ACCOUNT_IDS: CUENTA_2 } })).toEqual(["META_CR_2_ACCESS_TOKEN"]);
    expect(tokensIncompletos({ store: "mireva-cr", env: ENV })).toEqual([]);
    const g = graph([]);
    await expect(campanasDestino(CUENTA_2, { store: "mireva-cr", env, fetcher: g.fetcher })).rejects.toBeInstanceOf(PublicadorError);
    expect(g.llamadas).toHaveLength(0);
  });

  it("una cuenta repetida en los dos juegos se queda con el primero", async () => {
    const g = graph([[/^GET \/act_\d+\/campaigns$/, () => ({ json: { data: [] } })]]);
    const env = { ...ENV_2, META_CR_2_AD_ACCOUNT_IDS: `${CUENTA},${CUENTA_2}` };
    await campanasDestino(CUENTA, { store: "mireva-cr", env, fetcher: g.fetcher });
    expect(tokenDe(g.llamadas[0])).toBe(`Bearer ${TOKEN}`);
  });

  it("Honduras no lee el segundo token de Costa Rica", async () => {
    const env = { ...ENV_2, META_HN_ACCESS_TOKEN: "EAAB-hn", META_HN_AD_ACCOUNT_IDS: "111222333", META_HN_GRAPH_VERSION: "v27.0" };
    const g = graph([[/^GET \/act_\d+\/campaigns$/, () => ({ json: { data: [] } })]]);
    await expect(campanasDestino(CUENTA_2, { store: "mireva-hn", env, fetcher: g.fetcher })).rejects.toBeInstanceOf(PublicadorError);
    expect(tokensIncompletos({ store: "mireva-hn", env })).toEqual([]);
    expect(g.llamadas).toHaveLength(0);
  });
});
