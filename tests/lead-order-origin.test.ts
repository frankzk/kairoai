import { describe, expect, it, vi } from "vitest";
import {
  firstMessageKind,
  leadOrderOrigin,
  leadOrderOriginOf,
  parseContactReferral,
  referralExplainsOrder,
} from "../lib/lead-order-origin";
import { avanzarOrigenDeLeads, LEAD_ORIGIN_TABLE } from "../lib/lead-order-origin-db";
import { matchChannelsToOrders, rowChannel, rowSaleOrigin } from "../lib/marketing-channel-orders";
import { SALE_ORIGIN_LABEL, SALE_ORIGINS, saleOriginChannel } from "../lib/marketing-channel-cpa";
import { orderTrafficSource } from "../lib/marketing-traffic-source";
import type { MarketingOriginRow } from "../lib/marketing-attribution";
import type { OrderProfitabilityRow } from "../lib/finance-orders";

// La respuesta real de `producto_del_anuncio_de_contacto` (06/12/2026).
const conAnuncio = {
  ok: true,
  referral: {
    referral_source_url: "https://fb.me/2cmPM06qRV",
    referral_headline: "🔥 ¡El utensilio que necesitas en tu cocina!",
    referral_product_id: 1507,
    referral_campaign_id: null,
    referral_received_at: "2026-12-04T18:34:10.922Z",
    product_name: "Bálsamo de Sebo Todo en Uno",
    price: "19900.00",
    custom_greeting: null,
    campaign_name: null,
  },
};

describe("origen del lead de un pedido creado desde Leads", () => {
  it("lee el anuncio del contacto, o que no trae", () => {
    expect(parseContactReferral(conAnuncio)).toEqual({
      sourceUrl: "https://fb.me/2cmPM06qRV",
      headline: "🔥 ¡El utensilio que necesitas en tu cocina!",
      receivedAt: "2026-12-04T18:34:10.922Z",
    });
    expect(parseContactReferral({ ok: true, referral: null })).toBeNull();
    expect(parseContactReferral({})).toBeNull();
    expect(parseContactReferral(null)).toBeNull();
    expect(parseContactReferral({ referral: {} })).toBeNull();
    // Un enlace que no es https no se guarda, pero el anuncio cuenta.
    expect(parseContactReferral({ referral: { referral_source_url: "javascript:x", referral_headline: "Chatea" } })).toEqual({
      sourceUrl: null,
      headline: "Chatea",
      receivedAt: null,
    });
  });

  it("clasifica el primer mensaje: botón de la página, saludo de anuncio o texto libre", () => {
    for (const web of [
      "Quiero más información acerca de AlphaTouch Lure Her – Fragancia",
      "quiero mas informacion acerca de Turkesterone",
      "Tengo una consulta | Mireva Costa Rica https://mirevacostarica.com/products/x",
      "Tengo una consulta acerca de sus productos",
    ])
      expect(firstMessageKind(web, 3)).toBe("boton_web");
    for (const anuncio of [
      "¡Hola! 👋 Me interesa el Set de Pelador Premium. Quiero conocer sus promociones",
      "¡Hola! 👋 Quiero conocer más sobre AlphaTouch Lure Her y sus promociones",
      "¡Hola! ¿Puedo obtener más información sobre Antena TV?",
      "¡Hola! Quiero más información",
      "¡Hola! Quiero más información.",
    ])
      expect(firstMessageKind(anuncio, 2)).toBe("saludo_anuncio");
    expect(firstMessageKind("que presio tiene??", 1)).toBe("libre");
    expect(firstMessageKind("", 4)).toBe("libre");
    expect(firstMessageKind(null, 0)).toBe("ninguno");
    expect(firstMessageKind(undefined, null)).toBe("ninguno");
  });

  it("un anuncio explica el pedido si llegó antes y hasta 30 días antes", () => {
    const pedido = "2026-12-05T15:00:00Z";
    expect(referralExplainsOrder("2026-12-04T18:34:10Z", pedido)).toBe(true);
    expect(referralExplainsOrder("2026-11-06T15:00:00Z", pedido)).toBe(true);
    expect(referralExplainsOrder("2026-11-04T15:00:00Z", pedido)).toBe(false); // más de 30 días
    expect(referralExplainsOrder("2026-12-05T15:40:00Z", pedido)).toBe(true); // margen de reloj
    expect(referralExplainsOrder("2026-12-06T09:00:00Z", pedido)).toBe(false); // tocó el anuncio después de comprar
    // Sin alguna fecha no se puede descartar.
    expect(referralExplainsOrder(null, pedido)).toBe(true);
    expect(referralExplainsOrder("2026-12-04T18:34:10Z", null)).toBe(true);
  });

  it("anuncio gana; sin anuncio, carrito o botón de la página = página web; lo demás, sin anuncio registrado", () => {
    const base = { hasReferral: false, referralReceivedAt: null, orderCreatedAt: "2026-12-05T15:00:00Z", leadCart: false, firstMessageKind: "libre" as const };
    expect(leadOrderOrigin({ ...base, hasReferral: true, referralReceivedAt: "2026-12-04T18:00:00Z" })).toBe("anuncio");
    // Vino de un anuncio y además dejó un carrito: es del anuncio.
    expect(leadOrderOrigin({ ...base, hasReferral: true, referralReceivedAt: "2026-12-04T18:00:00Z", leadCart: true })).toBe("anuncio");
    expect(leadOrderOrigin({ ...base, leadCart: true, firstMessageKind: "ninguno" })).toBe("web");
    expect(leadOrderOrigin({ ...base, firstMessageKind: "boton_web" })).toBe("web");
    expect(leadOrderOrigin(base)).toBe("sin_anuncio");
    // Saludo de anuncio sin anuncio registrado: no se da por anuncio ni por página.
    expect(leadOrderOrigin({ ...base, firstMessageKind: "saludo_anuncio" })).toBe("sin_anuncio");
    // El anuncio del contacto es posterior al pedido: no lo explica.
    expect(leadOrderOrigin({ ...base, hasReferral: true, referralReceivedAt: "2026-12-06T10:00:00Z" })).toBe("sin_anuncio");
    expect(leadOrderOrigin({ ...base, hasReferral: true, referralReceivedAt: "2026-12-06T10:00:00Z", leadCart: true })).toBe("web");
  });

  it("una fila sin revisar (o con error) no tiene origen", () => {
    expect(leadOrderOriginOf({ has_referral: null })).toBeNull();
    expect(leadOrderOriginOf(null)).toBeNull();
    expect(leadOrderOriginOf({ has_referral: true, referral_received_at: "2026-12-04T18:00:00Z", order_created_at: "2026-12-05T15:00:00Z" })).toBe("anuncio");
    expect(leadOrderOriginOf({ has_referral: false, lead_cart: true, first_message_kind: "ninguno" })).toBe("web");
    expect(leadOrderOriginOf({ has_referral: false, lead_cart: false, first_message_kind: "cualquiera" })).toBe("sin_anuncio");
  });
});

describe("Marketing: canal y fuente de los pedidos de Leads", () => {
  const row = (extra: Partial<MarketingOriginRow>): MarketingOriginRow => ({
    icomfly_order_id: "77",
    order_number: "MANUAL-1796482604746-DYOPA",
    shopify_display_number: null,
    store_web_seq: null,
    tracking_number: null,
    ad_origin: null,
    originSource: "icomfly",
    creator: "Conector IA",
    ...extra,
  });

  it("separa el origen y mueve a Página web los que llegaron por la página", () => {
    expect(rowSaleOrigin(row({ leadOrigin: "anuncio" }))).toBe("leads_anuncio");
    expect(rowSaleOrigin(row({ leadOrigin: "sin_anuncio" }))).toBe("leads_sin_anuncio");
    expect(rowSaleOrigin(row({ leadOrigin: "web" }))).toBe("leads_web");
    // Sin revisar todavía: como antes, en WhatsApp.
    expect(rowSaleOrigin(row({}))).toBe("conector_ia");
    expect(rowSaleOrigin(row({ leadOrigin: null }))).toBe("conector_ia");
    expect(rowChannel(row({ leadOrigin: "anuncio" }))).toBe("whatsapp");
    expect(rowChannel(row({ leadOrigin: "sin_anuncio" }))).toBe("whatsapp");
    expect(rowChannel(row({ leadOrigin: "web" }))).toBe("landing");
    expect(rowChannel(row({}))).toBe("whatsapp");
    // El MANUAL sin creador que Kairo creó desde Leads sigue la misma regla.
    expect(rowSaleOrigin(row({ creator: null, kairoLead: true, leadOrigin: "web" }))).toBe("leads_web");
    expect(rowSaleOrigin(row({ creator: null, kairoLead: false, leadOrigin: "web" }))).toBe("manual");
    // El origen del lead no toca a quien no es de Leads.
    expect(rowSaleOrigin(row({ creator: "Leonor", leadOrigin: "web" }))).toBe("asesora");
    expect(rowSaleOrigin(row({ creator: null, order_number: "IC-1", sales_channel: "whatsapp", leadOrigin: "web" }))).not.toBe("leads_web");
  });

  it("cada origen está en su canal, con su nombre", () => {
    expect(saleOriginChannel("leads_web")).toBe("landing");
    expect(saleOriginChannel("leads_anuncio")).toBe("whatsapp");
    expect(saleOriginChannel("leads_sin_anuncio")).toBe("whatsapp");
    expect(saleOriginChannel("conector_ia")).toBe("whatsapp");
    expect(SALE_ORIGINS.landing).toContain("leads_web");
    expect(SALE_ORIGINS.whatsapp).not.toContain("leads_web");
    expect(SALE_ORIGIN_LABEL.leads_anuncio).toBe("Leads · desde anuncio");
    expect(SALE_ORIGIN_LABEL.leads_web).toBe("Leads · desde la página web");
    expect(SALE_ORIGIN_LABEL.leads_sin_anuncio).toBe("Leads · sin anuncio registrado");
    expect(SALE_ORIGIN_LABEL.conector_ia).toBe("Leads · sin dato de anuncio");
  });

  it("fuente del tráfico: el de anuncio es Meta; los demás no guardan la fuente", () => {
    expect(orderTrafficSource("leads_anuncio", null)).toBe("meta");
    expect(orderTrafficSource("leads_web", null)).toBe("sin_dato");
    expect(orderTrafficSource("leads_sin_anuncio", null)).toBe("sin_dato");
    expect(orderTrafficSource("conector_ia", null)).toBe("sin_dato");
  });

  it("el pedido de Gestión toma el canal nuevo", () => {
    const order = (name: string) =>
      ({ order_key: name, order_name: name, guide_number: "", created_at: "2026-12-05T15:00:00Z", tracking_status: "pending", items: [], settlement_count: 0, missing_cost_skus: [] }) as unknown as OrderProfitabilityRow;
    const channels = matchChannelsToOrders(
      [order("IC-1"), order("IC-2"), order("IC-3")],
      [
        row({ icomfly_order_id: "1", order_number: "MANUAL-A", leadOrigin: "web" }),
        row({ icomfly_order_id: "2", order_number: "MANUAL-B", leadOrigin: "anuncio" }),
        row({ icomfly_order_id: "3", order_number: "MANUAL-C" }),
      ],
    );
    expect(channels.get("IC-1")).toEqual({ channel: "landing", origin: "leads_web", source: "sin_dato" });
    expect(channels.get("IC-2")).toEqual({ channel: "whatsapp", origin: "leads_anuncio", source: "meta" });
    expect(channels.get("IC-3")).toEqual({ channel: "whatsapp", origin: "conector_ia", source: "sin_dato" });
  });
});

// ---- El paso del cron, con una base en memoria ----
type Row = Record<string, unknown>;
function memoryDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let upsert: Row[] | null = null;
    let sort: { col: string; asc: boolean } | null = null;
    let max: number | null = null;
    const q: Record<string, unknown> = {};
    const chain = (name: string, fn: (...a: never[]) => void) => {
      q[name] = (...args: never[]) => {
        fn(...args);
        return q;
      };
    };
    chain("select", () => {});
    chain("eq", (c: string, v: unknown) => filters.push((r) => r[c] === v));
    chain("gte", (c: string, v: string) => filters.push((r) => String(r[c]) >= v));
    chain("in", (c: string, v: unknown[]) => filters.push((r) => v.map(String).includes(String(r[c]))));
    chain("not", (c: string) => filters.push((r) => r[c] != null));
    chain("order", (c: string, o?: { ascending?: boolean }) => (sort = { col: c, asc: o?.ascending !== false }));
    chain("limit", (n: number) => (max = n));
    chain("upsert", (rows: Row[]) => (upsert = rows));
    q.then = (resolve: (v: unknown) => unknown) => {
      if (!(table in tables)) return Promise.resolve({ data: null, error: { code: "42P01" } }).then(resolve);
      const list = tables[table];
      if (upsert) {
        for (const row of upsert) {
          const at = list.findIndex((r) => r.store_id === row.store_id && r.icomfly_order_id === row.icomfly_order_id);
          if (at >= 0) list[at] = { ...list[at], ...row };
          else list.push({ ...row });
        }
        return Promise.resolve({ data: null, error: null }).then(resolve);
      }
      let out = list.filter((r) => filters.every((f) => f(r)));
      if (sort) {
        const { col, asc } = sort;
        out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
      }
      if (max != null) out = out.slice(0, max);
      return Promise.resolve({ data: out.map((r) => ({ ...r })), error: null }).then(resolve);
    };
    return q;
  };
  return { db: () => ({ from }) as never, tables };
}

const NOW = Date.parse("2026-12-06T12:00:00Z");
const store = { id: 1, code: "mireva-cr" as const };
const hace = (horas: number) => new Date(NOW - horas * 3_600_000).toISOString();

function tablas(): Record<string, Row[]> {
  return {
    lead_icomfly_receipts: [
      { store_id: 1, icomfly_id: 101, lead_id: 1, created_at: hace(2) }, // chat desde anuncio
      { store_id: 1, icomfly_id: 102, lead_id: 2, created_at: hace(3) }, // carrito de la página, nunca escribió
      { store_id: 1, icomfly_id: 103, lead_id: 3, created_at: hace(4) }, // botón de la página
      { store_id: 1, icomfly_id: 104, lead_id: 4, created_at: hace(5) }, // sin contacto de chat
      { store_id: 1, icomfly_id: null, lead_id: 5, created_at: hace(1) }, // recibo sin pedido
      { store_id: 1, icomfly_id: 105, lead_id: 6, created_at: hace(24 * 60) }, // más de 45 días
      { store_id: 2, icomfly_id: 201, lead_id: 9, created_at: hace(2) }, // otra tienda
    ],
    leads: [
      { store_id: 1, id: 1, crm_contact_id: "9001", first_inbound_text: "¡Hola! 👋 Me interesa el Set de Pelador Premium.", inbound_count: 4 },
      { store_id: 1, id: 2, crm_contact_id: "9002", has_cart_signal: true, first_inbound_text: null, inbound_count: 0 },
      { store_id: 1, id: 3, crm_contact_id: "9003", first_inbound_text: "Quiero más información acerca de Shilajit", inbound_count: 2 },
      { store_id: 1, id: 4, crm_contact_id: null, first_inbound_text: "precio xfa", inbound_count: 1 },
    ],
    [LEAD_ORIGIN_TABLE]: [],
  };
}
const llamarOk = () =>
  vi.fn(async (_store: string, _tool: string, args: Record<string, unknown>) =>
    args.contact_id === 9001 ? conAnuncio : { ok: true, referral: null },
  );

describe("paso del cron: origen de los leads", () => {
  it("pregunta por el contacto de cada pedido de Leads y guarda anuncio y señales, sin el texto del mensaje", async () => {
    const mem = memoryDb(tablas());
    const llamar = llamarOk();
    const summary = await avanzarOrigenDeLeads(store, NOW + 60_000, { db: mem.db, now: () => NOW, llamar: llamar as never });
    expect(summary).toEqual({ store: "mireva-cr", consultados: 4, conAnuncio: 1, sinAnuncio: 3, errores: 0, quedan: false });
    // Solo los tres con contacto de chat se preguntan a iComfly, por su id de contacto.
    expect(llamar.mock.calls.map((c) => [c[1], c[2]])).toEqual(
      expect.arrayContaining([
        ["producto_del_anuncio_de_contacto", { contact_id: 9001 }],
        ["producto_del_anuncio_de_contacto", { contact_id: 9002 }],
        ["producto_del_anuncio_de_contacto", { contact_id: 9003 }],
      ]),
    );
    expect(llamar).toHaveBeenCalledTimes(3);
    const rows = Object.fromEntries(mem.tables[LEAD_ORIGIN_TABLE].map((r) => [r.icomfly_order_id, r]));
    expect(Object.keys(rows).sort()).toEqual(["101", "102", "103", "104"]);
    expect(rows["101"]).toMatchObject({
      store_id: 1,
      lead_id: 1,
      has_referral: true,
      referral_source_url: "https://fb.me/2cmPM06qRV",
      referral_received_at: "2026-12-04T18:34:10.922Z",
      lead_cart: false,
      first_message_kind: "saludo_anuncio",
      attempts: 1,
    });
    expect(rows["102"]).toMatchObject({ has_referral: false, lead_cart: true, first_message_kind: "ninguno" });
    expect(rows["103"]).toMatchObject({ has_referral: false, lead_cart: false, first_message_kind: "boton_web" });
    expect(rows["104"]).toMatchObject({ has_referral: false, first_message_kind: "libre" });
    expect(leadOrderOriginOf(rows["101"])).toBe("anuncio");
    expect(leadOrderOriginOf(rows["102"])).toBe("web");
    expect(leadOrderOriginOf(rows["103"])).toBe("web");
    expect(leadOrderOriginOf(rows["104"])).toBe("sin_anuncio");
    expect(JSON.stringify(mem.tables[LEAD_ORIGIN_TABLE])).not.toMatch(/Pelador|Shilajit|precio xfa/);
  });

  it("no vuelve a preguntar por lo ya revisado", async () => {
    const mem = memoryDb(tablas());
    await avanzarOrigenDeLeads(store, NOW + 60_000, { db: mem.db, now: () => NOW, llamar: llamarOk() as never });
    const llamar = llamarOk();
    const again = await avanzarOrigenDeLeads(store, NOW + 60_000, { db: mem.db, now: () => NOW + 600_000, llamar: llamar as never });
    expect(again.consultados).toBe(0);
    expect(llamar).not.toHaveBeenCalled();
  });

  it("respeta el tope por corrida y avisa que quedan", async () => {
    const mem = memoryDb(tablas());
    const llamar = llamarOk();
    const first = await avanzarOrigenDeLeads(store, NOW + 60_000, { db: mem.db, now: () => NOW, llamar: llamar as never, limits: { requests: 2, concurrency: 1 } });
    expect(first).toMatchObject({ consultados: 2, quedan: true });
    // Del más nuevo al más viejo.
    expect(mem.tables[LEAD_ORIGIN_TABLE].map((r) => r.icomfly_order_id).sort()).toEqual(["101", "102"]);
    const second = await avanzarOrigenDeLeads(store, NOW + 60_000, { db: mem.db, now: () => NOW, llamar: llamar as never, limits: { requests: 2, concurrency: 1 } });
    expect(second).toMatchObject({ consultados: 2, quedan: false });
    expect(mem.tables[LEAD_ORIGIN_TABLE]).toHaveLength(4);
  });

  it("un fallo del conector se reintenta hasta 3 veces y no se guarda como «sin anuncio»", async () => {
    const mem = memoryDb(tablas());
    const falla = vi.fn(async () => {
      throw new Error("iComfly 503");
    });
    const opts = { db: mem.db, now: () => NOW, llamar: falla as never };
    const first = await avanzarOrigenDeLeads(store, NOW + 60_000, opts);
    // El pedido sin contacto no depende del conector: ese sí queda resuelto.
    expect(first).toMatchObject({ consultados: 4, errores: 3, sinAnuncio: 1 });
    expect(first.error).toBeUndefined();
    const fila = () => mem.tables[LEAD_ORIGIN_TABLE].find((r) => r.icomfly_order_id === "101")!;
    expect(fila()).toMatchObject({ has_referral: null, attempts: 1 });
    expect(leadOrderOriginOf(fila())).toBeNull();
    await avanzarOrigenDeLeads(store, NOW + 60_000, opts);
    const third = await avanzarOrigenDeLeads(store, NOW + 60_000, opts);
    expect(fila()).toMatchObject({ has_referral: null, attempts: 3 });
    // Solo fallos en esa corrida: el conector no está respondiendo.
    expect(third.error).toMatch(/no respondió/);
    const fourth = await avanzarOrigenDeLeads(store, NOW + 60_000, opts);
    expect(fourth.consultados).toBe(0);
    expect(falla).toHaveBeenCalledTimes(9);
  });

  it("sin la tabla responde «pendiente» sin llamar a iComfly", async () => {
    const t = tablas();
    delete t[LEAD_ORIGIN_TABLE];
    const llamar = llamarOk();
    const summary = await avanzarOrigenDeLeads(store, NOW + 60_000, { db: memoryDb(t).db, now: () => NOW, llamar: llamar as never });
    expect(summary.pendiente).toMatch(/20261206120000_lead_order_origins/);
    expect(summary.error).toBeUndefined();
    expect(llamar).not.toHaveBeenCalled();
  });

  it("sin tiempo no consulta nada y lo deja para la próxima", async () => {
    const mem = memoryDb(tablas());
    const llamar = llamarOk();
    const summary = await avanzarOrigenDeLeads(store, NOW - 1, { db: mem.db, now: () => NOW, llamar: llamar as never });
    expect(summary).toMatchObject({ consultados: 0, quedan: true });
    expect(llamar).not.toHaveBeenCalled();
  });
});
