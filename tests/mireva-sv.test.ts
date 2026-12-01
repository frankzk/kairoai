// Mireva El Salvador (01/12/2026): la tercera tienda Mireva, como Honduras pero
// sin Shopify ni ShipHero, en dólares, despachando por Drop y entregando con
// Forza. Apagada hasta tener ICOMFLY_SV_STORE_ID y su clave propia.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FINANCE_STORES,
  FINANCE_STORES_CON_SHOPIFY,
  decimalesDeMoneda,
  getCurrencySymbol,
  getFinanceStore,
  getFinanceStoreById,
  getStoreRegions,
  normalizeFinanceStoreCode,
  tieneShopify,
} from "../lib/store-config";
import { SV_PHONE, normalizePhone, phoneConfigForStore, formatLeadPhone } from "../lib/phone-cr";
import {
  credencialIcomfly,
  faltanEnvIcomfly,
  getIcomflyExternalStoreId,
  icomflyConfigurado,
  listConfiguredIcomflyStoreContexts,
  resolveIcomflyStoreContext,
  tiendasActivas,
} from "../lib/icomfly";
import {
  esDeLaTiendaIcomfly,
  esDeOtraTiendaConocidaIcomfly,
  esDeOtraTiendaIcomfly,
  idPublicoDeTienda,
  reiniciarAvisosIdPublico,
  tiendaDelIdPublico,
} from "../lib/icomfly-tienda";
import { deLaTienda } from "../lib/icomfly-payloads";
import { credencialMcp } from "../lib/icomfly-mcp";
import { getStoreConfig, tiendasARespaldar } from "../lib/stores";
import {
  MARKETING_STORE_CODES,
  isMarketingStore,
  marketingHourLabel,
  marketingStoreInfo,
  sinShipHeroMensaje,
} from "../lib/marketing-stores";
import { metaConfigFor, metaPendingMessage } from "../lib/marketing-meta-config";
import { storeRates, storeRatesShortText } from "../lib/marketing-account-status";
import { storeUsdRate } from "../lib/marketing-charlie-settings";
import { asUsd } from "../lib/marketing-usd-rate";
import { clearDestinationCache, getMarketingSources } from "../lib/marketing-sources";
import { tiendasDe } from "../lib/navegacion";
import { PERMISOS } from "../lib/permisos";
import { productosDeIcomfly } from "../lib/catalogo-icomfly";
import { dispatchSubstageDescription, dispatchSubstageLabel } from "../lib/dispatch-substages";

const CR = "st_f5e6a98ce3df0f3852a1dbb2";
const HN = "st_5f2e6a38d9ecfb5b6e140c5b";
const SV = "st_1fa915ec8c4db402f6d983d7";

const SV_LISTA = { ICOMFLY_SV_STORE_ID: "3988", ICOMFLY_SV_TOKEN: "t-sv" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("configuración de la tienda", () => {
  it("Mireva El Salvador: id 6, USD, hora de El Salvador, Forza, despacha por Drop, sin Shopify", () => {
    const sv = getFinanceStore("mireva-sv");
    expect(sv).toMatchObject({
      id: 6,
      code: "mireva-sv",
      label: "Mireva El Salvador",
      shortLabel: "El Salvador",
      countryCode: "SV",
      currency: "USD",
      locale: "es-SV",
      timezone: "America/El_Salvador",
      logisticsProvider: "forza",
      plataformaDespacho: "Drop",
      requiereActivacion: true,
      sinShopify: true,
    });
    expect(getFinanceStoreById(6)?.code).toBe("mireva-sv");
    expect(normalizeFinanceStoreCode("MIREVA-SV")).toBe("mireva-sv");
    expect(FINANCE_STORES.map((s) => s.code)).toEqual(["mireva-cr", "mireva-hn", "mireva-sv"]);
  });

  it("dólares con centavos; colones y lempiras redondeados como siempre", () => {
    expect(getCurrencySymbol("mireva-sv")).toBe("$");
    expect(decimalesDeMoneda("USD")).toBe(2);
    expect(decimalesDeMoneda("CRC")).toBe(0);
    expect(decimalesDeMoneda("HNL")).toBe(0);
  });

  it("14 departamentos y municipio para la dirección", () => {
    const r = getStoreRegions("mireva-sv");
    expect(r.label).toBe("Departamento");
    expect(r.subLabel).toBe("Municipio");
    expect(r.options).toHaveLength(14);
    expect(r.options).toContain("San Salvador");
    expect(r.options).toContain("Usulután");
  });

  it("sin Shopify: no entra a los sincronizadores ni a los respaldos de Shopify", () => {
    expect(tieneShopify(getFinanceStore("mireva-sv"))).toBe(false);
    expect(tieneShopify(getFinanceStore("mireva-hn"))).toBe(true);
    expect(FINANCE_STORES_CON_SHOPIFY.map((s) => s.code)).toEqual(["mireva-cr", "mireva-hn"]);
    expect(tiendasARespaldar().map((t) => t.code)).not.toContain("mireva-sv");
    expect(getStoreConfig("mireva-sv").shopDomainEnv).toBe("SHOPIFY_SV_SHOP_DOMAIN");
  });
});

describe("teléfonos de El Salvador (503 + 8 dígitos, móviles 6 y 7)", () => {
  it("la tienda usa el plan de El Salvador", () => {
    expect(phoneConfigForStore("mireva-sv")).toBe(SV_PHONE);
    expect(SV_PHONE).toEqual({ countryCode: "503", nationalLength: 8, mobilePrefixes: ["6", "7"] });
  });
  it("nacional, con código y con formato: 503 + 8", () => {
    expect(normalizePhone("77953151", SV_PHONE)).toBe("50377953151");
    expect(normalizePhone("6123-4567", SV_PHONE)).toBe("50361234567");
    expect(normalizePhone("50370607020", SV_PHONE)).toBe("50370607020");
    expect(normalizePhone("+503 7060 7020", SV_PHONE)).toBe("50370607020");
    expect(normalizePhone("00503 7060 7020", SV_PHONE)).toBe("50370607020");
  });
  it("fijos (2…) y longitudes raras no son un cliente de WhatsApp", () => {
    expect(normalizePhone("22223333", SV_PHONE)).toBeNull();
    expect(normalizePhone("8123456", SV_PHONE)).toBeNull();
    expect(normalizePhone("5031234567", SV_PHONE)).toBeNull();
  });
  it("un número con código de otro país conocido se respeta", () => {
    expect(normalizePhone("+504 9999 8888", SV_PHONE)).toBe("50499998888");
    expect(normalizePhone("50677953151", SV_PHONE)).toBe("50677953151");
  });
  it("se muestra con su código", () => {
    expect(formatLeadPhone("50377953151")).toBe("+503 7795-3151");
  });
});

describe("iComfly de El Salvador: apagada hasta tener número y clave propia", () => {
  it("sin variables: sin configurar, sin numero y fuera de las tiendas activas", () => {
    expect(getIcomflyExternalStoreId("mireva-sv", {})).toBeNull();
    expect(icomflyConfigurado("mireva-sv", {})).toBe(false);
    expect(faltanEnvIcomfly("mireva-sv", {})).toEqual([
      "ICOMFLY_SV_STORE_ID",
      "ICOMFLY_SV_TOKEN (o ICOMFLY_SV_EMAIL + ICOMFLY_SV_PASSWORD)",
    ]);
    expect(tiendasActivas({}).map((s) => s.code)).toEqual(["mireva-cr", "mireva-hn"]);
  });

  it("el número solo no alcanza: la clave compartida nunca se usa para El Salvador", () => {
    const env = { ICOMFLY_SV_STORE_ID: "3988", ICOMFLY_TOKEN: "t-compartida", ICOMFLY_EMAIL: "a@x", ICOMFLY_PASSWORD: "p" };
    expect(getIcomflyExternalStoreId("mireva-sv", env)).toBeNull();
    expect(credencialIcomfly("mireva-sv", env)).toEqual({ origen: "ICOMFLY_SV_TOKEN" });
    expect(faltanEnvIcomfly("mireva-sv", env)).toEqual(["ICOMFLY_SV_TOKEN (o ICOMFLY_SV_EMAIL + ICOMFLY_SV_PASSWORD)"]);
    // Honduras sigue cayendo en la compartida, como siempre.
    expect(credencialIcomfly("mireva-hn", env)).toEqual({ origen: "ICOMFLY_TOKEN", token: "t-compartida" });
  });

  it("con número y clave propia (token o correo + contraseña) se enciende", () => {
    expect(getIcomflyExternalStoreId("mireva-sv", SV_LISTA)).toBe(3988);
    expect(credencialIcomfly("mireva-sv", SV_LISTA)).toEqual({ origen: "ICOMFLY_SV_TOKEN", token: "t-sv" });
    const porCorreo = { ICOMFLY_SV_STORE_ID: "3988", ICOMFLY_SV_EMAIL: "sv@x", ICOMFLY_SV_PASSWORD: "p" };
    expect(getIcomflyExternalStoreId("mireva-sv", porCorreo)).toBe(3988);
    expect(credencialIcomfly("mireva-sv", porCorreo)).toEqual({ origen: "ICOMFLY_SV_EMAIL", email: "sv@x", password: "p" });
    expect(tiendasActivas(SV_LISTA).map((s) => s.code)).toEqual(["mireva-cr", "mireva-hn", "mireva-sv"]);
    expect(faltanEnvIcomfly("mireva-sv", SV_LISTA)).toEqual([]);
  });

  it("un número inválido no cuenta", () => {
    expect(getIcomflyExternalStoreId("mireva-sv", { ...SV_LISTA, ICOMFLY_SV_STORE_ID: "abc" })).toBeNull();
  });

  it("los crons la saltan sin variables y la incluyen con ellas", () => {
    vi.stubEnv("ICOMFLY_SV_STORE_ID", "");
    vi.stubEnv("ICOMFLY_SV_TOKEN", "");
    expect(listConfiguredIcomflyStoreContexts().map((c) => c.store.code)).not.toContain("mireva-sv");
    expect(() => resolveIcomflyStoreContext({ store: "mireva-sv" })).toThrow(
      "iComfly no configurado para Mireva El Salvador: define ICOMFLY_SV_STORE_ID y ICOMFLY_SV_TOKEN",
    );
    vi.stubEnv("ICOMFLY_SV_STORE_ID", "3988");
    vi.stubEnv("ICOMFLY_SV_TOKEN", "t-sv");
    const sv = listConfiguredIcomflyStoreContexts().find((c) => c.store.code === "mireva-sv");
    expect(sv?.externalStoreId).toBe(3988);
    expect(resolveIcomflyStoreContext({ store: "mireva-sv" }).externalStoreId).toBe(3988);
  });

  it("el conector (crear pedidos y catálogo) usa ICOMFLY_SV_MCP_URL / _TOKEN", () => {
    expect(credencialMcp("mireva-sv", {}).faltan).toEqual(["ICOMFLY_SV_MCP_URL", "ICOMFLY_SV_MCP_TOKEN"]);
    expect(credencialMcp("mireva-sv", { ICOMFLY_SV_MCP_URL: "https://x", ICOMFLY_SV_MCP_TOKEN: "k" }).faltan).toEqual([]);
  });
});

describe("id público de iComfly de El Salvador", () => {
  it("el conocido es de El Salvador y de nadie más", () => {
    expect(idPublicoDeTienda(3988, {})).toBe(SV);
    expect(tiendaDelIdPublico(SV, {})).toBe(3988);
    expect(esDeLaTiendaIcomfly(SV, 3988, {})).toBe(true);
    expect(esDeLaTiendaIcomfly(3988, 3988, {})).toBe(true);
    expect(esDeLaTiendaIcomfly(SV, 71, {})).toBe(false);
    expect(esDeLaTiendaIcomfly(SV, 90, {})).toBe(false);
    expect(esDeLaTiendaIcomfly(CR, 3988, {})).toBe(false);
    expect(esDeLaTiendaIcomfly(HN, 3988, {})).toBe(false);
  });

  it("se puede fijar con ICOMFLY_SV_PUBLIC_STORE_ID", () => {
    const env = { ICOMFLY_SV_PUBLIC_STORE_ID: "st_bbbbbbbbbbbbbbbbbbbbbbbb" };
    expect(esDeLaTiendaIcomfly("st_bbbbbbbbbbbbbbbbbbbbbbbb", 3988, env)).toBe(true);
    expect(esDeLaTiendaIcomfly(SV, 3988, env)).toBe(false);
  });

  it("tienda con id público desconocido: acepta uno sin dueño (avisa una vez) y rechaza el de otra tienda", () => {
    reiniciarAvisosIdPublico();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const NUEVA = 5555; // una tienda cuyo id público Kairo no conoce
    expect(idPublicoDeTienda(NUEVA, {})).toBeNull();
    expect(esDeLaTiendaIcomfly("st_cccccccccccccccccccccccc", NUEVA, {})).toBe(true);
    expect(esDeLaTiendaIcomfly("st_cccccccccccccccccccccccc", NUEVA, {})).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("st_cccccccccccccccccccccccc");
    // El de Costa Rica, Honduras o El Salvador nunca pasa por el de otra.
    expect(esDeLaTiendaIcomfly(CR, NUEVA, {})).toBe(false);
    expect(esDeLaTiendaIcomfly(HN, NUEVA, {})).toBe(false);
    expect(esDeLaTiendaIcomfly(SV, NUEVA, {})).toBe(false);
    // Números: como siempre.
    expect(esDeLaTiendaIcomfly(NUEVA, NUEVA, {})).toBe(true);
    expect(esDeLaTiendaIcomfly(71, NUEVA, {})).toBe(false);
  });

  it("sincronización: sin el id propio solo se descarta lo que se sabe de otra tienda", () => {
    const orders = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }] as never[];
    const raw = [{ store_id: "st_dddddddddddddddddddddddd" }, { store_id: CR, store_name: "Mireva Costa Rica" }, { store_id: 5555 }, { store_id: 90 }];
    const pagina = deLaTienda(5555, orders, raw);
    expect(pagina.orders).toHaveLength(2);
    expect(pagina.ajenos).toBe(2);
    // El Salvador con su id conocido: lo suyo entra, lo de Costa Rica no.
    const sv = deLaTienda(3988, [{ id: "a" }, { id: "b" }] as never[], [{ store_id: SV }, { store_id: CR }]);
    expect(sv.orders).toHaveLength(1);
    expect(sv.ajenos).toBe(1);
  });

  it("otra tienda: la estricta (chats) solo con nombre y apellido; la de pedidos con cualquier número distinto", () => {
    expect(esDeOtraTiendaIcomfly(123, 3988, {})).toBe(true);
    expect(esDeOtraTiendaConocidaIcomfly(123, 3988, {})).toBe(false);
    expect(esDeOtraTiendaConocidaIcomfly(71, 3988, {})).toBe(true);
    expect(esDeOtraTiendaConocidaIcomfly("90", 3988, {})).toBe(true);
    expect(esDeOtraTiendaConocidaIcomfly(CR, 3988, {})).toBe(true);
    expect(esDeOtraTiendaConocidaIcomfly(SV, 3988, {})).toBe(false);
    expect(esDeOtraTiendaConocidaIcomfly(3988, 3988, {})).toBe(false);
    expect(esDeOtraTiendaConocidaIcomfly("st_eeeeeeeeeeeeeeeeeeeeeeee", 3988, {})).toBe(false);
    expect(esDeOtraTiendaConocidaIcomfly(undefined, 3988, {})).toBe(false);
    expect(esDeOtraTiendaConocidaIcomfly("abc", 3988, {})).toBe(false);
  });
});

describe("Marketing de El Salvador", () => {
  it("es tienda de Marketing: dólares, 503, sin TikTok ni ShipHero", () => {
    expect(MARKETING_STORE_CODES).toEqual(["mireva-cr", "mireva-hn", "mireva-sv"]);
    expect(isMarketingStore("mireva-sv")).toBe(true);
    expect(marketingStoreInfo("mireva-sv")).toMatchObject({
      code: "mireva-sv",
      id: 6,
      country: "El Salvador",
      currency: "USD",
      timezone: "America/El_Salvador",
      phonePrefix: "503",
      tiktok: false,
      shiphero: false,
    });
    expect(marketingHourLabel("mireva-sv")).toBe("Hora de El Salvador");
    expect(sinShipHeroMensaje("mireva-sv")).toBe("Sin inventario de ShipHero para El Salvador.");
  });

  it("Meta: lee solo META_SV_* y sin ellas queda pendiente de configurar", () => {
    const env = { META_CR_ACCESS_TOKEN: "cr", META_CR_AD_ACCOUNT_IDS: "1", META_CR_GRAPH_VERSION: "v21.0" };
    const config = metaConfigFor("mireva-sv", env);
    expect(config.prefix).toBe("META_SV");
    expect(config.configured).toBe(false);
    expect(config.token).toBe("");
    expect(config.missing).toEqual(["META_SV_GRAPH_VERSION", "META_SV_ACCESS_TOKEN", "META_SV_AD_ACCOUNT_IDS"]);
    expect(metaPendingMessage(config)).toContain("Meta Ads de El Salvador: pendiente de configurar");
    const lista = metaConfigFor("mireva-sv", { META_SV_ACCESS_TOKEN: "sv", META_SV_AD_ACCOUNT_IDS: "act_9", META_SV_GRAPH_VERSION: "v21.0" });
    expect(lista.configured).toBe(true);
  });

  it("USD: sin tipo de cambio que fijar; los importes ya son dólares", () => {
    const fx = storeUsdRate({ crc_per_usd: null, rate_date: null, hero_product_keys: [] }, "USD");
    expect(fx.message).toContain("no necesitan tipo de cambio");
    expect(storeRates(fx, "USD")).toEqual([]);
    expect(storeRatesShortText([])).toBe("USD · la tienda vende en USD, sin conversión");
    expect(asUsd(29.9, "USD", fx)).toBe(29.9);
  });

  it("fuentes sin variables: Meta pendiente, TikTok no conectado, sin inventario de ShipHero (sin llamar a nadie)", async () => {
    clearDestinationCache();
    const fetcher = vi.fn() as unknown as typeof fetch;
    const result = await getMarketingSources({ from: "2026-11-27", to: "2026-12-01" }, {}, fetcher, {
      store: "mireva-sv",
      tiktokDesdeMake: vi.fn(),
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.meta.status).toBe("pending");
    expect(result.meta.message).toContain("El Salvador");
    expect(result.tiktok).toMatchObject({ status: "ready", notConnected: true, message: "TikTok Ads no está conectado para El Salvador." });
    expect(result.shiphero).toMatchObject({ status: "pending", data: null, message: "Sin inventario de ShipHero para El Salvador." });
  });
});

describe("selector de tiendas", () => {
  it("quien no tiene tiendas asignadas no ve El Salvador; quien la tiene, sí", () => {
    expect(tiendasDe({ id: 9, permisos: ["leads"], tiendas: [] }).map((t) => t.code)).toEqual(["mireva-cr", "mireva-hn"]);
    expect(tiendasDe({ id: 9, permisos: ["leads"], tiendas: ["mireva-sv"] }).map((t) => t.code)).toEqual(["mireva-sv"]);
    const admin = { id: 0, permisos: [...PERMISOS], tiendas: ["mireva-cr", "mireva-hn", "mireva-sv"] };
    expect(tiendasDe(admin).filter((t) => t.marca === "Mireva").map((t) => t.label)).toEqual([
      "Mireva Costa Rica",
      "Mireva Honduras",
      "Mireva El Salvador",
    ]);
  });
});

describe("catálogo de iComfly (Crear en iComfly sin Shopify)", () => {
  it("cada producto activo es una opción, con precio en centavos y ordenado por nombre", () => {
    const productos = productosDeIcomfly({
      productos: [
        { id: "61901", name: "Biotin 10X – Crema Facial", price: "34.90", status: "active" },
        { id: "61900", name: "Ajo Fermentado", price: "29.9", status: "active" },
        { id: "61899", name: "Inactivo", price: "10", status: "inactive" },
        { id: "x", name: "Sin id", price: "1" },
        { id: "5", name: "  ", price: "1" },
      ],
    });
    expect(productos).toEqual([
      { variant_id: 61900, product_id: 61900, product_title: "Ajo Fermentado", variant_title: "", display_name: "Ajo Fermentado", sku: "", price: 29.9 },
      {
        variant_id: 61901,
        product_id: 61901,
        product_title: "Biotin 10X – Crema Facial",
        variant_title: "",
        display_name: "Biotin 10X – Crema Facial",
        sku: "",
        price: 34.9,
      },
    ]);
    expect(productosDeIcomfly({})).toEqual([]);
  });
});

describe("despacho por plataforma (Drop)", () => {
  it("la solicitud sin guía se nombra por la plataforma; sin plataforma, como siempre", () => {
    expect(dispatchSubstageLabel("esperando_guia", "Drop")).toBe("Subido a Drop, esperando guía");
    expect(dispatchSubstageDescription("esperando_guia", "Drop")).toContain("plataforma Drop");
    expect(dispatchSubstageLabel("esperando_guia")).toBe("Esperando guía");
    expect(dispatchSubstageLabel("por_solicitar", "Drop")).toBe("Pendiente de solicitar");
  });
});
