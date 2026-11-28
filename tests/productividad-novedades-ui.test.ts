import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CeldaNovedades } from "../components/ProductividadNovedades";
import { ListaNovedadesDePersona, telefonoNovedad, type RespuestaNovedadesDePersona } from "../components/ProductividadNovedadesModal";
import { horaDeGestion } from "../components/ProductivityLeadsModal";
import type { PersonaNovedades } from "../lib/productividad-novedades";
import type { Incident } from "../lib/incidents-types";

const persona = (over: Partial<PersonaNovedades> = {}): PersonaNovedades => ({
  nombre: "Leny", novedades: 32, acciones: 50, llamadas: 30, reprogramadas: 10, notas: 8, otras: 2, porDia: {},
  efectividad: { total: 0, entregado: 0, devuelto: 0, abierto: 0 }, ...over,
});

const incidente = (over: Partial<Incident>): Incident => ({
  id: 1, store_id: 1, incident_key: "k", source: "moovin", order_name: "MV1001", guide_number: "123456", shopify_order_id: "",
  customer_name: "María Pérez", customer_phone: "50661234567", courier: "Moovin", cod_amount: 15000, category: "cliente_no_responde",
  status: "reprogramada", detail: "", notes: "", reprogramada_para: "2026-11-30", reprogramada_at: null, intentos_llamada: 2,
  ultimo_intento_at: null, last_tracking_status: "", last_tracking_group: "delivered", manual_override: true,
  created_at: "2026-11-20T15:00:00.000Z", updated_at: "2026-11-28T15:00:00.000Z", ...over,
});

describe("el numero de Novedades en la tabla", () => {
  it("es un boton de verdad con aria-label cuando hay novedades y se puede abrir la lista", () => {
    const html = renderToStaticMarkup(createElement(CeldaNovedades, { persona: persona(), onVer: () => {} }));
    expect(html).toContain('aria-label="Ver las 32 novedades que gestionó Leny"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('type="button"');
  });

  it("con 0, o sin periodo todavia, es solo el numero", () => {
    expect(renderToStaticMarkup(createElement(CeldaNovedades, { persona: persona({ novedades: 0 }), onVer: () => {} }))).not.toContain("<button");
    const sinLista = renderToStaticMarkup(createElement(CeldaNovedades, { persona: persona() }));
    expect(sinLista).not.toContain("<button");
    expect(sinLista).toContain(">32<");
  });
});

describe("la lista de novedades de la persona", () => {
  const data: RespuestaNovedadesDePersona = {
    total: 3, acciones: 6, incompleto: false, max_novedades: 500,
    novedades: [
      { incident_id: 1, acciones: 4, primera: "2026-11-28T15:05:00.000Z", ultima: "2026-11-28T17:40:00.000Z",
        tipos: { llamada: 2, reprogramada: 1, nota: 1 }, resolvio: true, incident: incidente({}) },
      { incident_id: 2, acciones: 1, primera: "2026-11-28T16:00:00.000Z", ultima: "2026-11-28T16:00:00.000Z",
        tipos: { descartada: 1 }, resolvio: false, incident: incidente({ id: 2, order_name: "MV1002", customer_name: "José", customer_phone: "8888 7777",
          status: "descartada", reprogramada_para: null, last_tracking_group: "returned" }) },
      { incident_id: 3, acciones: 1, primera: "2026-11-28T16:30:00.000Z", ultima: "2026-11-28T16:30:00.000Z", tipos: { nota: 1 }, resolvio: false, incident: null },
    ],
  };

  it("muestra pedido, guia, courier, cliente, telefono con formato, estado, resultado, reprogramacion, horas y lo que hizo", () => {
    const html = renderToStaticMarkup(createElement(ListaNovedadesDePersona, {
      data, esperado: 3, timeZone: "America/Costa_Rica", conDia: false, onOpen: () => {},
    }));
    expect(html).toContain("MV1001");
    expect(html).toContain("Guía 123456");
    expect(html).toContain("Moovin");
    expect(html).toContain("María Pérez");
    expect(html).toContain("+506 6123-4567");
    expect(html).toContain("8888-7777");
    expect(html).toContain(">Reprogramada<");
    expect(html).toContain(">Entregado<");
    expect(html).toContain(">Devuelto<");
    expect(html).toContain("Reprog. para 30/11");
    expect(html).toContain(`${horaDeGestion("2026-11-28T15:05:00.000Z", "America/Costa_Rica", false)} a ${horaDeGestion("2026-11-28T17:40:00.000Z", "America/Costa_Rica", false)}`);
    expect(html).toContain("2 llamadas · 1 reprogramación · 1 nota");
    expect(html).toContain('aria-label="Abrir la novedad MV1001, María Pérez, Reprogramada, Entregado"');
    // Una novedad que ya no esta se cuenta, pero no se puede abrir.
    expect(html).toContain("Novedad #3");
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).not.toContain('role="status"');
  });

  it("arriba, cómo terminaron: entregadas, devueltas, abiertas y las que reprogramó", () => {
    const html = renderToStaticMarkup(createElement(ListaNovedadesDePersona, {
      data, esperado: 3, timeZone: "America/Costa_Rica", conDia: false, onOpen: () => {},
    }));
    expect(html).toContain('aria-label="Cómo terminaron los envíos"');
    expect(html).toMatch(/Entregada<\/dt><dd[^>]*><span[^>]*>1<\/span><span[^>]*>50%/);
    expect(html).toMatch(/Devuelta<\/dt><dd[^>]*><span[^>]*>1<\/span>/);
    expect(html).toMatch(/Siguen abiertas<\/dt><dd[^>]*><span[^>]*>0<\/span>/);
    expect(html).toContain("que reprogramó o dio por resueltas");
  });

  it("avisa si el numero de la tabla ya no coincide o si el periodo se recorto; sin onOpen no hay botones", () => {
    const html = renderToStaticMarkup(createElement(ListaNovedadesDePersona, {
      data: { ...data, incompleto: true }, esperado: 4, timeZone: "America/Costa_Rica", conDia: true,
    }));
    expect(html).toContain("La tabla decía 4 y ahora hay 3");
    expect(html).toContain("demasiadas acciones");
    expect(html).not.toContain("<button");
  });

  it("telefonos: como Leads si viene completo, local de 8 digitos con guion, si no tal cual", () => {
    expect(telefonoNovedad("50688887777")).toBe("+506 8888-7777");
    expect(telefonoNovedad("+504 9999-8888")).toBe("+504 9999-8888");
    expect(telefonoNovedad("88887777")).toBe("8888-7777");
    expect(telefonoNovedad("ext 12")).toBe("ext 12");
    expect(telefonoNovedad(null)).toBe("");
  });
});
