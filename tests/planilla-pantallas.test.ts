// Planilla: las pantallas se abren sin caerse (20/12/2026).
//
// POR QUE ESTE TEST EXISTE: al agregar la tienda de cada persona, «Personal y
// salarios» usaba la lista de la tienda antes de armarla. Compilaba y pasaban
// todas las pruebas, pero en producción la pantalla se caía al abrirla
// («Application error: a client-side exception has occurred»). Este test
// dibuja de verdad cada pieza de la pestaña Planilla.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AvisoFlotante, DetallePersona, PagosAnteriores, Salarios } from "../components/PlanillaTab";
import type { Linea, PersonaPlanilla } from "../lib/planilla-db";

const persona = (id: number, extra: Partial<PersonaPlanilla> = {}): PersonaPlanilla => ({
  id,
  name: `Persona ${id}`,
  role: "Asesora",
  active: true,
  salario_quincenal: 675,
  moneda: "PEN",
  metodo_pago: "Transferencia",
  cuenta_pago: "",
  fecha_salida: null,
  store_id: 1,
  ...extra,
});
const accion = async () => true;

describe("«Personal y salarios»", () => {
  it("se abre y muestra a la gente de la tienda con su selector de tienda", () => {
    const html = renderToStaticMarkup(
      createElement(Salarios, { personas: [persona(1), persona(2, { store_id: 2 }), persona(3, { active: false, fecha_salida: "2026-11-20" })], storeId: 1, accion, onClose: () => {} })
    );
    expect(html).toContain("Personal y salarios");
    expect(html).toContain('aria-label="Salario por quincena de Persona 1"');
    expect(html).toContain('aria-label="Tienda de la planilla de Persona 1"');
    // La de otra tienda no se edita aquí: va aparte, con su tienda.
    expect(html).not.toContain('aria-label="Salario por quincena de Persona 2"');
    expect(html).toContain("En la planilla de otras tiendas (1)");
    expect(html).toContain("Cobra en Honduras");
    expect(html).toContain("Salió el 20/11/2026");
  });

  it("se abre sin personal, y con personal sin tienda (antes de la migración)", () => {
    expect(renderToStaticMarkup(createElement(Salarios, { personas: [], storeId: 1, accion, onClose: () => {} }))).toContain("Personal y salarios");
    const html = renderToStaticMarkup(createElement(Salarios, { personas: [persona(1, { store_id: null })], storeId: null, accion, onClose: () => {} }));
    expect(html).toContain('aria-label="Salario por quincena de Persona 1"');
    expect(html).toContain("Sin tienda");
  });
});

describe("el aviso flotante y los pagos anteriores", () => {
  it("el aviso se dibuja como estado, y el error como alerta", () => {
    const ok = renderToStaticMarkup(createElement(AvisoFlotante, { texto: "Abono registrado a Persona 1.", error: false, onClose: () => {} }));
    expect(ok).toContain('role="status"');
    expect(ok).toContain("Abono registrado a Persona 1.");
    expect(ok).toContain("bottom-4");
    expect(renderToStaticMarkup(createElement(AvisoFlotante, { texto: "No se pudo guardar.", error: true, onClose: () => {} }))).toContain('role="alert"');
  });

  it("los pagos anteriores se dibujan por mes", () => {
    const html = renderToStaticMarkup(
      createElement(PagosAnteriores, {
        pagos: [{ id: 1, expense_date: "2026-08-15", month: "2026-08", platform: "Persona 1", category: "Sueldo quincena", description: "", amount: 1000 }],
      })
    );
    expect(html).toContain("Pagos anteriores");
    expect(html).toContain("2026-08 · 1 pago");
  });
});

// 21/12/2026: el abono va a Gastos en la moneda de la tienda. Antes el panel
// decía «→CRC» y convertía a colones también en la quincena de Honduras.
describe("el panel de una persona", () => {
  const linea = (extra: Partial<Linea> = {}): Linea => ({
    id: 10,
    period_id: 1,
    staff_id: 1,
    staff_name: "Persona A",
    staff_role: "Asesora",
    base: 675,
    moneda: "PEN",
    notes: "",
    ajustes: [],
    abonos: [],
    totales: { base: 675, sumas: 0, restas: 0, total: 675, abonado: 0, saldo: 675, estado: "pendiente" },
    metodo_pago: "Transferencia",
    cuenta_pago: "",
    ...extra,
  });
  const dibujar = (monedaTienda: string, l = linea()) =>
    renderToStaticMarkup(createElement(DetallePersona, { linea: l, monedaTienda, editable: true, ocupado: false, eventos: [], onClose: () => {}, accion }));

  it("en Honduras pide el tipo de cambio a lempiras", () => {
    const html = dibujar("HNL");
    expect(html).toContain("Tipo de cambio PEN a lempiras");
    expect(html).not.toContain("CRC");
    expect(html).not.toContain("colones");
  });

  it("en Costa Rica lo pide a colones, y no lo pide si la persona cobra en la moneda de la tienda", () => {
    expect(dibujar("CRC")).toContain("Tipo de cambio PEN a colones");
    expect(dibujar("HNL", linea({ moneda: "HNL" }))).not.toContain("Tipo de cambio");
  });

  it("un abono ya registrado muestra su monto en la moneda de la tienda", () => {
    const abono = { id: 1, line_id: 10, amount: 675, exchange_rate: 7.84, amount_crc: 5292, paid_on: "2026-12-15", method: "Transferencia", reference: "", note: "", expense_id: 5, created_by: "Persona Z", created_at: "2026-12-15T15:00:00Z", voided_at: null, voided_by: null, void_reason: null };
    const html = dibujar("HNL", linea({ abonos: [abono] }));
    expect(html).toContain("TC 7.84 = L 5");
  });
});
