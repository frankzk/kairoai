// Publicador de Marketing: lo que decide antes de hablar con Meta.
//
// POR QUE ESTE TEST EXISTE: es la única parte de Kairo que crea anuncios desde
// cero, en cuentas donde varias ya fueron deshabilitadas. Lo que se manda a
// Meta sale de estas funciones: aquí se fija que cada anuncio nace en pausa,
// que un lote tiene tope, y que el creativo nuevo copia del anuncio plantilla
// exactamente lo que debe (y nunca su video).
import { describe, expect, it } from "vitest";
import {
  ANUNCIOS_POR_CONJUNTO,
  conjuntosDelLote,
  minutosAlRitmo,
  nombresUnicos,
  presupuestoDeTexto,
  presupuestoEnTexto,
  problemaDePresupuesto,
  anuncioNuevo,
  avisoDeVolumen,
  cabenEnConjunto,
  creativoNuevo,
  cupoDeCabeceras,
  cupoParaPantalla,
  duracionEnTexto,
  esperaDeMeta,
  estadoEnMeta,
  etiquetaWhatsapp,
  falloDeMeta,
  formasDeMejoras,
  formatoWhatsapp,
  LOTE_MAX,
  marcarPublicados,
  motivoDeRechazo,
  nombreDeAnuncio,
  numeroWhatsapp,
  opcionesDeWhatsapp,
  plantillaDeAnuncio,
  TEXTOS_MAX,
  textoDeAtribucion,
  textoDeLimite,
  validarPedido,
  validarTextos,
  volumenDePaginas,
  whatsappPorOmision,
  type PlantillaCreativo,
} from "../lib/marketing-publicador";

const ARCHIVO = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const pedido = (extra: Record<string, unknown> = {}) => ({
  cuenta: "act_977543905316404",
  destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "  Creativos  1512 " },
  plantillaAd: "333",
  archivos: [{ id: ARCHIVO, nombre: "FATBURN_1512_A 1" }],
  ...extra,
});

describe("lo que puede pedir la pantalla", () => {
  it("acepta un conjunto nuevo dentro de una campaña y limpia los nombres", () => {
    const r = validarPedido(pedido());
    expect(r).toEqual({
      pedido: {
        cuenta: "977543905316404",
        destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "Creativos 1512" },
        plantillaAd: "333",
        archivos: [{ id: ARCHIVO, nombre: "FATBURN_1512_A 1" }],
        textos: {},
      },
    });
  });

  it("acepta anuncios en un conjunto existente", () => {
    expect(validarPedido(pedido({ destino: { tipo: "conjunto", adsetId: "222" } }))).toMatchObject({
      pedido: { destino: { tipo: "conjunto", adsetId: "222" } },
    });
  });

  it("no acepta crear una campaña: eso todavía no existe", () => {
    expect(validarPedido(pedido({ destino: { tipo: "campana_nueva", nombre: "x" } }))).toEqual({ error: "Destino no reconocido." });
  });

  it(`un lote tiene tope de ${LOTE_MAX} anuncios`, () => {
    const archivos = Array.from({ length: LOTE_MAX + 1 }, (_, i) => ({ id: `${ARCHIVO.slice(0, -2)}${String(i).padStart(2, "0")}`, nombre: `a ${i}` }));
    expect(validarPedido(pedido({ archivos }))).toEqual({ error: expect.stringContaining(`hasta ${LOTE_MAX} anuncios`) });
    expect(validarPedido(pedido({ archivos: archivos.slice(0, LOTE_MAX) }))).toHaveProperty("pedido");
  });

  it("rechaza el mismo archivo dos veces y dos anuncios con el mismo nombre", () => {
    expect(validarPedido(pedido({ archivos: [{ id: ARCHIVO, nombre: "a" }, { id: ARCHIVO, nombre: "b" }] }))).toEqual({
      error: "El mismo archivo está dos veces en el lote.",
    });
    expect(
      validarPedido(pedido({ archivos: [{ id: ARCHIVO, nombre: "Video 1" }, { id: `${ARCHIVO.slice(0, -1)}9`, nombre: "video 1" }] })),
    ).toEqual({ error: expect.stringContaining("se llaman") });
  });

  it("rechaza ids que no son de Meta o de Drive, y un lote vacío", () => {
    expect(validarPedido(pedido({ cuenta: "1; drop" }))).toHaveProperty("error");
    expect(validarPedido(pedido({ plantillaAd: "" }))).toHaveProperty("error");
    expect(validarPedido(pedido({ archivos: [] }))).toEqual({ error: "Elige al menos un archivo." });
    expect(validarPedido(pedido({ archivos: [{ id: "../etc", nombre: "a" }] }))).toHaveProperty("error");
    expect(validarPedido(pedido({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: " " } }))).toEqual({
      error: "Escribe el nombre del conjunto nuevo.",
    });
  });

  it("los textos editados se limpian; sin texto principal o con enlace que no es https, no pasa", () => {
    expect(validarTextos({ cuerpos: [" Uno ", "", "Dos"], titulos: [] })).toEqual({ textos: { cuerpos: ["Uno", "Dos"], titulos: [] } });
    expect(validarTextos({ cuerpos: ["  "] })).toEqual({ error: "Hace falta al menos un texto principal." });
    expect(validarTextos({ cuerpos: ["a", "a"] })).toEqual({ error: expect.stringContaining("repetidas") });
    expect(validarTextos({ enlace: "http://sitio.com" })).toHaveProperty("error");
    expect(validarTextos({ enlace: "https://mirevacostarica.com/producto/x" })).toEqual({ textos: { enlace: "https://mirevacostarica.com/producto/x" } });
    expect(validarTextos(undefined)).toEqual({ textos: {} });
  });

  it("no pasan más de 5 opciones de cada tipo, el máximo de Meta", () => {
    expect(TEXTOS_MAX).toBe(5);
    const opciones = (n: number) => Array.from({ length: n }, (_, i) => `Opción ${i + 1}`);
    expect(validarTextos({ cuerpos: opciones(5), titulos: opciones(5), descripciones: opciones(5) })).toHaveProperty("textos");
    expect(validarTextos({ cuerpos: opciones(6) })).toEqual({ error: "Textos principales: como máximo 5 opciones." });
    expect(validarTextos({ titulos: opciones(10) })).toEqual({ error: "Títulos: como máximo 5 opciones." });
  });

  it("el nombre del anuncio sale del archivo, sin extensión ni saltos de línea", () => {
    expect(nombreDeAnuncio("WSP BATANA OIL_0712_CB 19.mp4")).toBe("WSP BATANA OIL_0712_CB 19");
    expect(nombreDeAnuncio("uno\n dos.mov")).toBe("uno dos");
  });

  it(`un conjunto no pasa de los ${ANUNCIOS_POR_CONJUNTO} anuncios de Meta`, () => {
    expect(cabenEnConjunto(40, 10)).toEqual({ ok: true, libres: 10 });
    expect(cabenEnConjunto(40, 11)).toEqual({ ok: false, libres: 10 });
    expect(cabenEnConjunto(60, 1)).toEqual({ ok: false, libres: 0 });
  });
});

// Con la forma real de un anuncio de WhatsApp de la tienda (15/12/2026): el
// video va en object_story_spec y las opciones de texto en asset_feed_spec.
const ANUNCIO_WSP = {
  id: "52744576146730",
  name: "WSP BATANA OIL_0712_CB 19",
  creative: {
    id: "1868957404367971",
    url_tags: "",
    thumbnail_url: "https://scontent.xx.fbcdn.net/t.jpg",
    object_story_spec: {
      page_id: "876784432194385",
      instagram_user_id: "17841479975101051",
      video_data: {
        video_id: "2335808980539388",
        image_hash: "cca847deb0b6525c9bead2f1bb76980d",
        image_url: "https://www.facebook.com/ads/image/?d=AQJ",
        call_to_action: { type: "WHATSAPP_MESSAGE", value: { link: "https://api.whatsapp.com/send" } },
      },
    },
    asset_feed_spec: {
      bodies: [{ text: "Texto A" }, { text: "Texto B" }],
      titles: [{ text: "Chatea con nosotros" }, { text: "Título B" }],
      descriptions: [{ text: "Descripción" }],
      optimization_type: "DEGREES_OF_FREEDOM",
    },
    degrees_of_freedom_spec: {
      creative_features_spec: {
        standard_enhancements: { enroll_status: "OPT_IN" },
        image_background_gen: { enroll_status: "OPT_IN" },
        text_optimizations: { enroll_status: "OPT_IN" },
        video_auto_crop: { enroll_status: "OPT_OUT" },
        "raro; nombre": { enroll_status: "OPT_IN" },
      },
    },
  },
};
const ANUNCIO_WEB = {
  id: "9001",
  name: "CBO PELADOR 1",
  conversion_domain: "mirevacostarica.com",
  creative: {
    id: "9002",
    url_tags: "utm_source={{placement}}&utm_campaign={{campaign.name}}",
    object_story_spec: {
      page_id: "876784432194385",
      video_data: {
        video_id: "777",
        image_hash: "abc",
        message: "Un solo texto",
        title: "Título",
        link_description: "Desc",
        call_to_action: { type: "SEE_DETAILS", value: { link: "https://mirevacostarica.com/producto/pelador" } },
      },
    },
  },
};
const plantilla = (ad: unknown): PlantillaCreativo => {
  const r = plantillaDeAnuncio(ad);
  if ("error" in r) throw new Error(r.error);
  return r.plantilla;
};

describe("el número de WhatsApp de un conjunto", () => {
  it("acepta el número con o sin formato y rechaza lo que no es un número", () => {
    expect(numeroWhatsapp("+504 3377-3645")).toBe("50433773645");
    expect(numeroWhatsapp("51918201844")).toBe("51918201844");
    expect(numeroWhatsapp(15557549381)).toBe("15557549381");
    expect(numeroWhatsapp("1234567")).toBeNull();
    expect(numeroWhatsapp("0504337736")).toBeNull();
    expect(numeroWhatsapp("abc")).toBeNull();
    expect(numeroWhatsapp(null)).toBeNull();
  });

  it("lo escribe como se lee en cada país, sin que se parta en dos renglones", () => {
    // Espacio y guion que no parten la línea, vistos como los comunes.
    const visto = (texto: string) => texto.replace(/\u00a0/g, " ").replace(/\u2011/g, "-");
    expect(visto(formatoWhatsapp("51918201844"))).toBe("+51 918 201 844");
    expect(visto(formatoWhatsapp("50433773645"))).toBe("+504 3377-3645");
    expect(visto(formatoWhatsapp("15557549381"))).toBe("+1 555-754-9381");
    expect(formatoWhatsapp("50433773645")).not.toMatch(/[ -]/);
    expect(formatoWhatsapp("573001234567")).toBe("+573001234567");
    expect(visto(etiquetaWhatsapp({ numero: "50433773645", nombre: "Mireva Satya" }))).toBe("Mireva Satya · +504 3377-3645");
  });

  it("ofrece los de la tienda y después los que ya usa la campaña, sin repetir", () => {
    const lista = opcionesDeWhatsapp("mireva-hn", ["51918201844", null, "51912777754", "51912777754"]);
    expect(lista.map((n) => [n.numero, n.nombre])).toEqual([
      ["51918201844", "Mireva"],
      ["50433773645", "Mireva Satya"],
      ["51912777754", ""],
    ]);
    expect(opcionesDeWhatsapp("mireva-cr", ["50686381361"])).toEqual([{ numero: "50686381361", nombre: "" }]);
  });

  it("de entrada propone el principal de iComfly; si la tienda no tiene lista, el del conjunto copiado", () => {
    expect(whatsappPorOmision("mireva-hn", "50433773645")).toBe("51918201844");
    expect(whatsappPorOmision("mireva-cr", "50686381361")).toBe("50686381361");
    expect(whatsappPorOmision("mireva-cr", null)).toBeNull();
  });

  it("dice la atribución en palabras", () => {
    expect(textoDeAtribucion([{ event_type: "CLICK_THROUGH", window_days: 7 }])).toBe("7 días por clic");
    expect(
      textoDeAtribucion([
        { event_type: "CLICK_THROUGH", window_days: 7 },
        { event_type: "VIEW_THROUGH", window_days: 1 },
      ]),
    ).toBe("7 días por clic y 1 día por visualización");
    expect(textoDeAtribucion([])).toBeNull();
    expect(textoDeAtribucion(undefined)).toBeNull();
  });

  it("el pedido de un conjunto nuevo lleva el número limpio, si viene", () => {
    const base = { cuenta: "977543905316404", plantillaAd: "333", archivos: [{ id: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345", nombre: "A" }] };
    const r = validarPedido({ ...base, destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "N", whatsapp: "+504 3377-3645" } });
    expect("pedido" in r && r.pedido.destino).toEqual({ tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "N", whatsapp: "50433773645" });
    const sin = validarPedido({ ...base, destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "N" } });
    expect("pedido" in sin && sin.pedido.destino).not.toHaveProperty("whatsapp");
    expect(validarPedido({ ...base, destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "N", whatsapp: "12" } })).toEqual({
      error: "El número de WhatsApp no es válido.",
    });
  });
});

describe("el anuncio plantilla", () => {
  it("lee página, Instagram, botón, destino y todas las opciones de texto", () => {
    expect(plantilla(ANUNCIO_WSP)).toMatchObject({
      adId: "52744576146730",
      tipo: "video",
      pageId: "876784432194385",
      instagramUserId: "17841479975101051",
      boton: { type: "WHATSAPP_MESSAGE", value: { link: "https://api.whatsapp.com/send" } },
      destino: "whatsapp",
      cuerpos: ["Texto A", "Texto B"],
      titulos: ["Chatea con nosotros", "Título B"],
      descripciones: ["Descripción"],
      variosTextos: true,
      urlTags: null,
      dominioConversion: null,
    });
  });

  it("de una plantilla con más de 5 opciones por tipo copia solo las 5 primeras, sin repetidas", () => {
    // Como «Magnesium Complex _1712_ED (1)» (17/12/2026): la API devolvía 10 textos, 10 títulos y 5 descripciones.
    const n = (prefijo: string, cuantos: number) => Array.from({ length: cuantos }, (_, i) => ({ text: `${prefijo} ${i + 1}` }));
    const ad = {
      ...ANUNCIO_WSP,
      creative: {
        ...ANUNCIO_WSP.creative,
        asset_feed_spec: {
          bodies: [{ text: "Texto 1" }, ...n("Texto", 10)],
          titles: n("Título", 10),
          descriptions: n("Descripción", 5),
          optimization_type: "DEGREES_OF_FREEDOM",
        },
      },
    };
    const leida = plantilla(ad);
    expect(leida.cuerpos).toEqual(["Texto 1", "Texto 2", "Texto 3", "Texto 4", "Texto 5"]);
    expect(leida.titulos).toEqual(["Título 1", "Título 2", "Título 3", "Título 4", "Título 5"]);
    expect(leida.descripciones).toHaveLength(5);
    expect(leida.textosDeMas).toEqual({ cuerpos: 5, titulos: 5, descripciones: 0 });
    const feed = JSON.parse(creativoNuevo(leida, { tipo: "video", videoId: "1", miniaturaHash: "aaaabbbbccccdddd" }, { nombre: "x" }).asset_feed_spec);
    expect([feed.bodies.length, feed.titles.length, feed.descriptions.length]).toEqual([5, 5, 5]);
    // Con 5 o menos, nada sobra.
    expect(plantilla(ANUNCIO_WSP).textosDeMas).toBeNull();
    expect(plantilla(ANUNCIO_WEB).textosDeMas).toBeNull();
  });

  it("no arrastra la mejora obsoleta, las que piden catálogo ni nombres de mejora raros", () => {
    expect(plantilla(ANUNCIO_WSP).mejoras).toEqual({
      text_optimizations: { enroll_status: "OPT_IN" },
      video_auto_crop: { enroll_status: "OPT_OUT" },
    });
  });

  it("si Meta rechaza las mejoras, prueba con las que la plantilla apaga y después sin ninguna", () => {
    const base = plantilla(ANUNCIO_WSP);
    expect(formasDeMejoras(base).map((f) => f.mejoras)).toEqual([
      { text_optimizations: { enroll_status: "OPT_IN" }, video_auto_crop: { enroll_status: "OPT_OUT" } },
      { video_auto_crop: { enroll_status: "OPT_OUT" } },
      null,
    ]);
    // Todo lo demás de la plantilla (textos, página, botón) sigue igual en cada forma.
    for (const forma of formasDeMejoras(base)) expect({ ...forma, mejoras: null }).toEqual({ ...base, mejoras: null });
    // Sin ninguna apagada, o con todas apagadas, no hay forma intermedia; sin mejoras, una sola forma.
    const activadas = { ...base, mejoras: { text_optimizations: { enroll_status: "OPT_IN" } } };
    expect(formasDeMejoras(activadas).map((f) => f.mejoras)).toEqual([activadas.mejoras, null]);
    const apagadas = { ...base, mejoras: { video_auto_crop: { enroll_status: "OPT_OUT" } } };
    expect(formasDeMejoras(apagadas).map((f) => f.mejoras)).toEqual([apagadas.mejoras, null]);
    expect(formasDeMejoras({ ...base, mejoras: null })).toEqual([{ ...base, mejoras: null }]);
  });

  it("un anuncio a sitio web trae su enlace, sus UTM y el dominio de conversión", () => {
    expect(plantilla(ANUNCIO_WEB)).toMatchObject({
      destino: "web",
      enlace: "https://mirevacostarica.com/producto/pelador",
      cuerpos: ["Un solo texto"],
      titulos: ["Título"],
      descripciones: ["Desc"],
      variosTextos: false,
      urlTags: "utm_source={{placement}}&utm_campaign={{campaign.name}}",
      dominioConversion: "mirevacostarica.com",
      mejoras: null,
    });
  });

  it("dice por qué no sirven un carrusel, una publicación existente o un anuncio de varios videos", () => {
    const con = (creative: Record<string, unknown>) => plantillaDeAnuncio({ id: "1", creative: { id: "2", ...creative } });
    expect(con({ object_story_id: "1_2" })).toEqual({ error: expect.stringContaining("publicación ya existente") });
    expect(con({ object_story_spec: { page_id: "5", link_data: { child_attachments: [{}, {}] } } })).toEqual({ error: expect.stringContaining("carrusel") });
    expect(
      con({ object_story_spec: { page_id: "5", video_data: { video_id: "1", call_to_action: { type: "LEARN_MORE", value: { link: "https://a.com" } } } }, asset_feed_spec: { videos: [{}, {}] } }),
    ).toEqual({ error: expect.stringContaining("varios videos") });
    expect(con({ object_story_spec: { page_id: "5", video_data: { video_id: "1" } } })).toEqual({ error: expect.stringContaining("botón ni enlace") });
    expect(plantillaDeAnuncio({ id: "1" })).toEqual({ error: "El anuncio no tiene creativo." });
  });
});

describe("el creativo nuevo", () => {
  const VIDEO = { tipo: "video", videoId: "5550001", miniaturaHash: "aaaabbbbccccdddd" } as const;

  it("lleva el video NUEVO con lo demás de la plantilla, y las opciones de texto aparte", () => {
    const p = creativoNuevo(plantilla(ANUNCIO_WSP), VIDEO, { nombre: "BATANA_1512_A 1" });
    expect(p.name).toBe("BATANA_1512_A 1");
    expect(JSON.parse(p.object_story_spec)).toEqual({
      page_id: "876784432194385",
      instagram_user_id: "17841479975101051",
      video_data: {
        video_id: "5550001",
        image_hash: "aaaabbbbccccdddd",
        call_to_action: { type: "WHATSAPP_MESSAGE", value: { link: "https://api.whatsapp.com/send" } },
      },
    });
    expect(JSON.parse(p.asset_feed_spec)).toEqual({
      bodies: [{ text: "Texto A" }, { text: "Texto B" }],
      titles: [{ text: "Chatea con nosotros" }, { text: "Título B" }],
      descriptions: [{ text: "Descripción" }],
      optimization_type: "DEGREES_OF_FREEDOM",
    });
    expect(JSON.parse(p.degrees_of_freedom_spec).creative_features_spec).not.toHaveProperty("standard_enhancements");
    // Nunca el video ni la portada del anuncio plantilla.
    expect(JSON.stringify(p)).not.toContain("2335808980539388");
    expect(JSON.stringify(p)).not.toContain("cca847deb0b6525c9bead2f1bb76980d");
    expect(p).not.toHaveProperty("url_tags");
  });

  it("la forma simple manda un solo texto dentro del video y nada más", () => {
    const p = creativoNuevo(plantilla(ANUNCIO_WSP), VIDEO, { nombre: "x", simple: true });
    expect(JSON.parse(p.object_story_spec).video_data).toMatchObject({ message: "Texto A", title: "Chatea con nosotros", link_description: "Descripción" });
    expect(p).not.toHaveProperty("asset_feed_spec");
    expect(p).not.toHaveProperty("degrees_of_freedom_spec");
  });

  it("una plantilla de un solo texto queda de un solo texto, con sus UTM", () => {
    const p = creativoNuevo(plantilla(ANUNCIO_WEB), VIDEO, { nombre: "x" });
    expect(JSON.parse(p.object_story_spec).video_data).toEqual({
      video_id: "5550001",
      image_hash: "aaaabbbbccccdddd",
      call_to_action: { type: "SEE_DETAILS", value: { link: "https://mirevacostarica.com/producto/pelador" } },
      message: "Un solo texto",
      title: "Título",
      link_description: "Desc",
    });
    expect(p).not.toHaveProperty("asset_feed_spec");
    expect(p.url_tags).toBe("utm_source={{placement}}&utm_campaign={{campaign.name}}");
  });

  it("los textos y el enlace editados reemplazan a los de la plantilla", () => {
    const p = creativoNuevo(plantilla(ANUNCIO_WEB), VIDEO, {
      nombre: "x",
      textos: { cuerpos: ["Nuevo 1", "Nuevo 2"], enlace: "https://mirevacostarica.com/producto/otro" },
    });
    expect(JSON.parse(p.asset_feed_spec).bodies).toEqual([{ text: "Nuevo 1" }, { text: "Nuevo 2" }]);
    expect(JSON.parse(p.object_story_spec).video_data.call_to_action.value.link).toBe("https://mirevacostarica.com/producto/otro");
    expect(JSON.parse(p.object_story_spec).video_data).not.toHaveProperty("message");
  });

  it("el enlace de WhatsApp no se puede cambiar por otro", () => {
    const viejo = creativoNuevo(plantilla(ANUNCIO_WSP), VIDEO, {
      nombre: "x",
      // Un lote armado antes del tope de 5 todavía puede traer más opciones guardadas.
      textos: { cuerpos: Array.from({ length: 8 }, (_, i) => `Texto ${i + 1}`) },
    });
    expect(JSON.parse(viejo.asset_feed_spec).bodies).toHaveLength(5);
    const p = creativoNuevo(plantilla(ANUNCIO_WSP), VIDEO, { nombre: "x", textos: { enlace: "https://otro-sitio.com" } });
    expect(JSON.stringify(p)).not.toContain("otro-sitio.com");
  });

  it("una imagen con plantilla de video conserva botón y destino", () => {
    const p = creativoNuevo(plantilla(ANUNCIO_WSP), { tipo: "imagen", imageHash: "1111222233334444" }, { nombre: "img", simple: true });
    expect(JSON.parse(p.object_story_spec).link_data).toEqual({
      image_hash: "1111222233334444",
      link: "https://api.whatsapp.com/send",
      call_to_action: { type: "WHATSAPP_MESSAGE", value: { link: "https://api.whatsapp.com/send" } },
      message: "Texto A",
      name: "Chatea con nosotros",
      description: "Descripción",
    });
  });
});

describe("el anuncio nuevo", () => {
  it("siempre nace en pausa", () => {
    expect(anuncioNuevo({ dominioConversion: null }, { nombre: "A 1", adsetId: "222", creativeId: "999" })).toEqual({
      name: "A 1",
      adset_id: "222",
      creative: '{"creative_id":"999"}',
      status: "PAUSED",
    });
  });

  it("copia el dominio de conversión cuando la plantilla lo tiene", () => {
    expect(anuncioNuevo({ dominioConversion: "mirevacostarica.com" }, { nombre: "A", adsetId: "2", creativeId: "9" }).conversion_domain).toBe("mirevacostarica.com");
  });
});

describe("errores y estados de Meta", () => {
  it("de un rechazo muestra lo que Meta escribe para la persona, nunca el mensaje técnico", () => {
    const f = falloDeMeta({ http: 400, code: 100, userTitle: "Video demasiado corto", userMsg: "El video debe durar al menos 1 segundo." });
    expect(f).toEqual({ fallo: "rechazado", texto: "Meta rechazó la solicitud. Video demasiado corto: El video debe durar al menos 1 segundo." });
    expect(falloDeMeta({ http: 400, code: 100 }).texto).toBe("Meta rechazó la solicitud.");
  });

  it("distingue token, permiso, límite y un fallo del que no se sabe el resultado", () => {
    expect(falloDeMeta({ http: 400, code: 190 }).fallo).toBe("token");
    expect(falloDeMeta({ http: 403, code: 200 }).fallo).toBe("permiso");
    expect(falloDeMeta({ http: 400, code: 80004 }).fallo).toBe("limite");
    expect(falloDeMeta({ http: 400, code: 17 }).fallo).toBe("limite");
    // La retención «Autentica tu cuenta»: por código, por subcódigo, y aunque venga marcada como pasajera.
    expect(falloDeMeta({ http: 400, code: 31, subcode: 3858385 }).fallo).toBe("autenticar");
    expect(falloDeMeta({ http: 500, code: 1, subcode: 3858385, transient: true }).fallo).toBe("autenticar");
    expect(falloDeMeta({ http: 400, code: 31 }).texto).toMatch(/Autentica tu cuenta/);
    expect(falloDeMeta({ http: 0 })).toEqual({ fallo: "temporal", texto: expect.stringContaining("No se sabe si lo creó") });
    expect(falloDeMeta({ http: 500 }).fallo).toBe("temporal");
  });

  it("traduce el estado del anuncio en Meta y el motivo de un rechazo", () => {
    expect(estadoEnMeta("PENDING_REVIEW")).toEqual({ clave: "revision", etiqueta: "En revisión de Meta" });
    expect(estadoEnMeta("ADSET_PAUSED").clave).toBe("pausa");
    expect(estadoEnMeta("DISAPPROVED").clave).toBe("rechazado");
    expect(estadoEnMeta(undefined).clave).toBe("desconocido");
    expect(motivoDeRechazo({ global: { HEALTH: "Afirmaciones de salud\nno permitidas" } })).toBe("Afirmaciones de salud no permitidas");
    expect(motivoDeRechazo({})).toBeNull();
  });
});

describe("lo publicado desde la pantalla, en la cuadrícula", () => {
  const archivo = (id: string, publicado: { veces: number; ultimo: { fecha: string; anuncio: string; conjunto: string } } | null = null) => ({ id, nombre: `${id}.mp4`, publicado });
  const anuncio = (id: string, estado: string, creado = "2026-12-16T19:54:43.182Z") => ({
    archivo: { id },
    anuncio: `Anuncio ${id}`,
    conjunto: { nombre: "Creativos 1612 fk" },
    estado,
    creado,
  });

  it("marca enseguida lo que está en curso, creado o activo; no lo que falló o se canceló", () => {
    const carpeta = ["a", "b", "c", "d", "e", "f"].map((id) => archivo(id));
    const r = marcarPublicados(carpeta, [
      anuncio("a", "pendiente"),
      anuncio("b", "procesando"),
      anuncio("c", "creado"),
      anuncio("d", "activo"),
      anuncio("e", "error"),
      anuncio("f", "cancelado"),
    ]);
    expect(r.filter((c) => c.publicado).map((c) => c.id)).toEqual(["a", "b", "c", "d"]);
    expect(r[2].publicado).toEqual({ veces: 1, ultimo: { fecha: "2026-12-16T19:54:43.182Z", anuncio: "Anuncio c", conjunto: "Creativos 1612 fk" } });
    // El resto del archivo no cambia.
    expect(r[2]).toMatchObject({ id: "c", nombre: "c.mp4" });
  });

  it("no cuenta dos veces lo que la carpeta ya trae, y suma una publicación nueva a las de antes", () => {
    const yaLeido = archivo("a", { veces: 1, ultimo: { fecha: "2026-12-16T19:54:43.182429+00:00", anuncio: "Anuncio a", conjunto: "Creativos 1612 fk" } });
    const deAntes = archivo("b", { veces: 2, ultimo: { fecha: "2026-12-10T10:00:00+00:00", anuncio: "Viejo", conjunto: "Otro" } });
    const [a, b] = marcarPublicados([yaLeido, deAntes], [anuncio("a", "creado"), anuncio("b", "creado")]);
    expect(a).toBe(yaLeido);
    expect(b.publicado).toEqual({ veces: 3, ultimo: { fecha: "2026-12-16T19:54:43.182Z", anuncio: "Anuncio b", conjunto: "Creativos 1612 fk" } });
  });

  it("con dos anuncios del mismo archivo vale el último; sin nada que marcar, la lista queda igual", () => {
    const [a] = marcarPublicados([archivo("a")], [anuncio("a", "creado", "2026-12-16T15:00:00Z"), anuncio("a", "pendiente", "2026-12-16T19:00:00Z"), anuncio("a", "creado", "2026-12-16T18:00:00Z")]);
    expect(a.publicado?.ultimo.fecha).toBe("2026-12-16T19:00:00Z");
    const carpeta = [archivo("x")];
    expect(marcarPublicados(carpeta, [anuncio("a", "creado"), anuncio("x", "error"), anuncio("x", "creado", "no es fecha")])[0]).toBe(carpeta[0]);
    expect(marcarPublicados(carpeta, [anuncio("x", "error")])).toBe(carpeta);
  });
});

describe("límite de solicitudes de Meta", () => {
  it("toma la espera más larga de las cabeceras de uso y el nivel de acceso de la app", () => {
    const negocio = JSON.stringify({
      "1482039352526278": [
        { type: "ads_management", call_count: 100, estimated_time_to_regain_access: 4, ads_api_access_tier: "development_access" },
        { type: "ads_insights", call_count: 3, estimated_time_to_regain_access: 0 },
      ],
    });
    expect(esperaDeMeta({ negocio })).toEqual({ segundos: 240, acceso: "development_access" });
    expect(esperaDeMeta({ negocio, cuenta: JSON.stringify({ reset_time_duration: 300, ads_api_access_tier: "standard_access" }) })).toEqual({ segundos: 300, acceso: "development_access" });
    expect(esperaDeMeta({ cuenta: JSON.stringify({ acc_id_util_pct: 12, reset_time_duration: 0 }) })).toEqual({ segundos: null, acceso: null });
    expect(esperaDeMeta({ negocio: "no es json", cuenta: null })).toEqual({ segundos: null, acceso: null });
  });

  it("dice la espera en palabras", () => {
    expect(duracionEnTexto(30)).toBe("medio minuto");
    expect(duracionEnTexto(61)).toBe("2 minutos");
    expect(duracionEnTexto(60)).toBe("1 minuto");
    expect(duracionEnTexto(3600)).toBe("1 hora");
    expect(duracionEnTexto(3700)).toBe("1 hora y 2 minutos");
    expect(textoDeLimite(180)).toBe("Meta está limitando las solicitudes de esta cuenta. Vuelve a intentarlo en 3 minutos.");
    expect(textoDeLimite(null)).toBe(falloDeMeta({ http: 400, code: 17 }).texto);
  });
});

describe("anuncios activos por página", () => {
  const pagina = { id: "876784432194385", nombre: "Mireva Honduras", activos: 212, limite: 250 };

  it("lee una fila por página y descarta las que no se entienden", () => {
    expect(
      volumenDePaginas([
        { actor_id: "876784432194385", actor_name: "Mireva Honduras", ads_running_or_in_review_count: 212, limit_on_ads_running_or_in_review: 250 },
        { actor_id: "876784432194385", actor_name: "Repetida", ads_running_or_in_review_count: 1 },
        { actor_name: "Sin id", ads_running_or_in_review_count: 3 },
        { actor_id: 555, ads_running_or_in_review_count: 7, limit_on_ads_running_or_in_review: 0 },
      ]),
    ).toEqual([pagina, { id: "555", nombre: "Página 555", activos: 7, limite: null }]);
  });

  it("dice cuántos quedarían y avisa al acercarse o pasar el tope", () => {
    expect(avisoDeVolumen([pagina], 4)).toEqual({
      nivel: "ok",
      lineas: ["«Mireva Honduras» tiene 212 de 250 anuncios activos o en revisión; con estos 4 quedarían 216."],
      consejo: null,
    });
    expect(avisoDeVolumen([{ ...pagina, activos: 223 }], 2)?.nivel).toBe("cerca");
    const pasa = avisoDeVolumen([{ ...pagina, activos: 248 }], 4);
    expect(pasa?.nivel).toBe("pasa");
    expect(pasa?.consejo).toMatch(/no se activarían todos/);
    expect(avisoDeVolumen([{ ...pagina, limite: null }], 1)?.lineas).toEqual(["«Mireva Honduras» tiene 212 anuncios activos o en revisión; con este quedarían 213."]);
    expect(avisoDeVolumen([], 3)).toBeNull();
  });

  it("con varias páginas en la cuenta, el conteo vale si los anuncios son de esa página", () => {
    const r = avisoDeVolumen([pagina, { id: "2", nombre: "Otra", activos: 10, limite: 250 }], 3);
    expect(r?.lineas[1]).toBe("«Otra» tiene 10 de 250 anuncios activos o en revisión; con estos 3, si son de esta página, quedarían 13.");
  });
});

describe("el cupo de Meta de cada cuenta", () => {
  const CUENTAS = ["977543905316404", "1251858422554180"];
  const negocio = (filas: Record<string, unknown[]>) => JSON.stringify(filas);

  it("toma lo más alto de lo que informa Meta para la gestión de anuncios, solo de las cuentas de la tienda", () => {
    const cupo = cupoDeCabeceras(
      {
        negocio: negocio({
          "977543905316404": [
            { type: "ads_management", call_count: 12, total_cputime: 64.6, total_time: 30, estimated_time_to_regain_access: 0, ads_api_access_tier: "development_access" },
            { type: "ads_insights", call_count: 99 },
          ],
          act_1251858422554180: [{ type: "ads_management", call_count: 3, ads_api_access_tier: "standard_access" }],
          "555": [{ type: "ads_management", call_count: 100, estimated_time_to_regain_access: 9 }],
        }),
      },
      CUENTAS,
      null,
    );
    expect(cupo).toEqual([
      { cuenta: "977543905316404", uso: 65, espera: null, reinicio: null, acceso: "limitado" },
      { cuenta: "1251858422554180", uso: 3, espera: null, reinicio: null, acceso: "completo" },
    ]);
  });

  it("frenada: la espera sale de Meta, en segundos, y nunca pasa del 100 %", () => {
    expect(
      cupoDeCabeceras({ negocio: negocio({ "977543905316404": [{ type: "ads_management", call_count: 104, estimated_time_to_regain_access: 4 }] }) }, CUENTAS, null),
    ).toEqual([{ cuenta: "977543905316404", uso: 100, espera: 240, reinicio: null, acceso: null }]);
  });

  it("el uso de la cuenta de la URL: lo que falta para volver a cero es espera solo si ya llegó al tope", () => {
    const cuenta = (pct: number) => JSON.stringify({ acc_id_util_pct: pct, reset_time_duration: 95, ads_api_access_tier: "development_access" });
    expect(cupoDeCabeceras({ cuenta: cuenta(40) }, CUENTAS, "977543905316404")).toEqual([
      { cuenta: "977543905316404", uso: 40, espera: null, reinicio: 95, acceso: "limitado" },
    ]);
    expect(cupoDeCabeceras({ cuenta: cuenta(100) }, CUENTAS, "977543905316404")[0]).toMatchObject({ uso: 100, espera: 95 });
    // Sin cuenta en la URL, o de otra tienda, no se le atribuye a nadie.
    expect(cupoDeCabeceras({ cuenta: cuenta(40) }, CUENTAS, null)).toEqual([]);
    expect(cupoDeCabeceras({ cuenta: cuenta(40) }, CUENTAS, "555")).toEqual([]);
  });

  it("cabeceras ausentes o rotas no inventan nada", () => {
    expect(cupoDeCabeceras({ negocio: null, cuenta: undefined }, CUENTAS, "977543905316404")).toEqual([]);
    expect(cupoDeCabeceras({ negocio: "{no es json", cuenta: "[]" }, CUENTAS, "977543905316404")).toEqual([]);
  });

  it("si Meta frenó la cuenta en juego, el cupo lo dice aunque no hubiera cabeceras", () => {
    const leido = { cuenta: "977543905316404", uso: 88, espera: null, reinicio: 60, acceso: "limitado" as const };
    expect(cupoParaPantalla([leido], null)).toEqual([leido]);
    expect(cupoParaPantalla([leido], { cuenta: "977543905316404", espera: 300 })).toEqual([{ ...leido, espera: 300 }]);
    expect(cupoParaPantalla([], { cuenta: "1251858422554180", espera: 29.2 })).toEqual([
      { cuenta: "1251858422554180", uso: null, espera: 30, reinicio: null, acceso: null },
    ]);
  });
});

describe("presupuesto de un conjunto nuevo", () => {
  const cuenta = { minimo: 100, moneda: "USD" };
  it("ABO lo exige y respeta el mínimo de la cuenta; CBO lo prohíbe", () => {
    expect(problemaDePresupuesto({ cbo: false, presupuesto: undefined, ...cuenta })).toMatch(/falta el presupuesto diario/);
    expect(problemaDePresupuesto({ cbo: false, presupuesto: 99, ...cuenta })).toMatch(/mínimo/);
    expect(problemaDePresupuesto({ cbo: false, presupuesto: 100, ...cuenta })).toBeNull();
    expect(problemaDePresupuesto({ cbo: true, presupuesto: 100, ...cuenta })).toMatch(/CBO/);
    expect(problemaDePresupuesto({ cbo: true, presupuesto: undefined, ...cuenta })).toBeNull();
  });
  it("va en la unidad mínima: centavos en USD, colones enteros en CRC", () => {
    expect(presupuestoDeTexto("15", "USD")).toBe(1500);
    expect(presupuestoDeTexto("15,5", "USD")).toBe(1550);
    expect(presupuestoDeTexto("7500", "CRC")).toBe(7500);
    expect(presupuestoDeTexto("7500,50", "CRC")).toBeNull();
    for (const malo of ["", "abc", "-5", "1.500,00", "0"]) expect(presupuestoDeTexto(malo, "USD")).toBeNull();
    expect(presupuestoEnTexto(150050, "USD")).toBe("USD 1.500,50");
    expect(presupuestoEnTexto(7500, "CRC")).toBe("CRC 7.500");
  });
  it("solo acepta enteros positivos en el pedido", () => {
    for (const presupuesto of [0, -1, 1.5, "abc", Infinity])
      expect(validarPedido(pedido({ destino: { tipo: "conjunto_nuevo", campaignId: "111", adsetOrigen: "222", nombre: "x", presupuesto } }))).toHaveProperty("error");
  });
});

describe("lotes grandes", () => {
  it("un conjunto por cada 50 archivos, con nombres que caben en Meta", () => {
    expect(conjuntosDelLote("Creativos", 50)).toEqual(["Creativos"]);
    expect(conjuntosDelLote("Creativos", 51)).toEqual(["Creativos 1/2", "Creativos 2/2"]);
    expect(conjuntosDelLote("x".repeat(200), 120).every((n) => n.length <= 200)).toBe(true);
  });
  it("no repite nombres de anuncio dentro del lote", () => {
    expect(nombresUnicos(["Video", "video", "Video", "Otro"])).toEqual(["Video", "video (2)", "Video (3)", "Otro"]);
  });
  it("la pantalla sigue en 20 por lote; el servidor admite 200", () => {
    const archivos = Array.from({ length: 200 }, (_, i) => ({ id: `${ARCHIVO.slice(0, -4)}${1000 + i}` }));
    expect(validarPedido(pedido({ archivos }))).toHaveProperty("error");
    expect(validarPedido(pedido({ archivos }), { maximo: 200, sinNombres: true })).toHaveProperty("pedido");
    expect(validarPedido(pedido({ archivos: [...archivos, { id: ARCHIVO }] }), { maximo: 200, sinNombres: true })).toHaveProperty("error");
  });
  it("200 anuncios al ritmo de Kairo piden al menos 80 minutos", () => {
    expect(minutosAlRitmo(0)).toBe(0);
    expect(minutosAlRitmo(25)).toBe(0);
    expect(minutosAlRitmo(404)).toBe(80);
  });
});
