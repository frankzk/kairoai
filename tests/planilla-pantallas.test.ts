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
import { AvisoFlotante, PagosAnteriores, Salarios } from "../components/PlanillaTab";
import type { PersonaPlanilla } from "../lib/planilla-db";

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
