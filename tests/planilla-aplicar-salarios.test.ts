// Planilla › «Aplicar salarios» (20/12/2026).
//
// POR QUE ESTE TEST EXISTE: la quincena de diciembre se creó con las 34
// personas en base 0 (nadie tenía salario cargado) y había que cambiar cada
// base a mano, y quitar una por una a quien ya no trabajaba. El botón hace las
// dos cosas, pero lo pagado no se rehace: quien ya tiene abonos no se toca.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { esDeLaTienda, planAplicarSalarios, quincenaDe, resumenAplicarSalarios, type LineaParaAplicar, type PersonaParaAplicar } from "@/lib/planilla";

const db = vi.hoisted(() => ({ aplicarSalarios: vi.fn(), cambiarTienda: vi.fn() }));
vi.mock("@/lib/planilla-db", async (original) => ({ ...(await original<typeof import("../lib/planilla-db")>()), ...db }));
vi.mock("@/lib/identidad", () => ({ identidadActual: () => ({ nombre: "Persona Z" }) }));
vi.mock("@/lib/stores", async (original) => ({
  ...(await original<typeof import("../lib/stores")>()),
  getRequiredStoreFromBody: () => ({ id: 1, code: "mireva-cr" }),
  getRequiredStoreFromSearchParams: () => ({ id: 1, code: "mireva-cr" }),
}));

import { POST } from "@/app/api/finance/planilla/route";

const INICIO = quincenaDe("2026-12-1")!.startsOn;
const linea = (id: number, staff: number, extra: Partial<LineaParaAplicar> = {}): LineaParaAplicar => ({
  id,
  staff_id: staff,
  staff_name: `Persona ${staff}`,
  base: 0,
  moneda: "PEN",
  abonos: 0,
  ajustes: 0,
  ...extra,
});
const persona = (id: number, salario: number, extra: Partial<PersonaParaAplicar> = {}): PersonaParaAplicar => ({
  id,
  name: `Persona ${id}`,
  role: "Asesora",
  active: true,
  fecha_salida: null,
  salario_quincenal: salario,
  moneda: "PEN",
  ...extra,
});

describe("qué cambia al aplicar los salarios", () => {
  it("pone el salario en las bases de quien no tiene abonos", () => {
    const plan = planAplicarSalarios([linea(10, 1), linea(11, 2, { base: 675 })], [persona(1, 675), persona(2, 675)], INICIO);
    expect(plan.actualizar).toEqual([{ lineId: 10, persona: "Persona 1", antes: 0, despues: 675, monedaAntes: "PEN", moneda: "PEN" }]);
    expect(plan.quitar).toEqual([]);
    expect(plan.agregar).toEqual([]);
  });

  it("no toca a quien ya tiene abonos, aunque su base sea otra", () => {
    const plan = planAplicarSalarios([linea(10, 1, { base: 600, abonos: 1 })], [persona(1, 675)], INICIO);
    expect(plan.actualizar).toEqual([]);
    expect(plan.saltadas).toEqual([{ persona: "Persona 1", motivo: "ya tiene abonos: su base se cambia a mano" }]);
  });

  it("no pone en 0 una base cargada a mano si la persona no tiene salario", () => {
    const plan = planAplicarSalarios([linea(10, 1, { base: 500 }), linea(11, 2)], [persona(1, 0), persona(2, 0)], INICIO);
    expect(plan.actualizar).toEqual([]);
    expect(plan.saltadas).toEqual([{ persona: "Persona 2", motivo: "no tiene salario en «Personal y salarios»" }]);
  });

  it("quita a quien ya no trabaja si no tiene abonos; si los tiene, la deja", () => {
    const plan = planAplicarSalarios(
      [linea(10, 1), linea(11, 2, { abonos: 1 }), linea(12, 3)],
      [persona(1, 675, { active: false, fecha_salida: "2026-11-20" }), persona(2, 675, { active: false, fecha_salida: "2026-11-20" }), persona(3, 675, { active: false })],
      INICIO
    );
    expect(plan.quitar).toEqual([
      { lineId: 10, persona: "Persona 1" },
      { lineId: 12, persona: "Persona 3" },
    ]);
    expect(plan.saltadas).toEqual([{ persona: "Persona 2", motivo: "ya no trabaja, pero tiene abonos en esta quincena" }]);
  });

  it("quien sale dentro de la quincena todavía cobra esa quincena", () => {
    const plan = planAplicarSalarios([linea(10, 1)], [persona(1, 675, { active: false, fecha_salida: "2026-12-10" })], INICIO);
    expect(plan.quitar).toEqual([]);
    expect(plan.actualizar.map((a) => a.despues)).toEqual([675]);
  });

  it("agrega a quien trabaja y no estaba en la quincena", () => {
    const plan = planAplicarSalarios([linea(10, 1, { base: 675 })], [persona(1, 675), persona(2, 400, { role: "Seguimiento" })], INICIO);
    expect(plan.agregar).toEqual([{ staffId: 2, persona: "Persona 2", role: "Seguimiento", base: 400, moneda: "PEN" }]);
  });

  it("cambia la moneda solo si la persona no tiene ajustes en la moneda anterior", () => {
    const sinAjustes = planAplicarSalarios([linea(10, 1, { moneda: "CRC" })], [persona(1, 675)], INICIO);
    expect(sinAjustes.actualizar[0]).toMatchObject({ monedaAntes: "CRC", moneda: "PEN", despues: 675 });
    const conAjustes = planAplicarSalarios([linea(10, 1, { moneda: "CRC", ajustes: 2 })], [persona(1, 675)], INICIO);
    expect(conAjustes.actualizar).toEqual([]);
    expect(conAjustes.saltadas[0].motivo).toMatch(/ajustes en CRC/);
  });
});

// 20/12/2026: una asesora que cobra en Mireva Honduras salía en la planilla de
// Costa Rica, y «Aplicar salarios» la volvía a agregar.
describe("cada planilla solo toma a la gente de su tienda", () => {
  const CR = 1;
  const HN = 2;

  it("sin tienda en la persona o sin tienda pedida, cuenta (como antes)", () => {
    expect(esDeLaTienda({ store_id: null }, CR)).toBe(true);
    expect(esDeLaTienda({ store_id: HN }, null)).toBe(true);
    expect(esDeLaTienda({ store_id: HN }, CR)).toBe(false);
    expect(esDeLaTienda({ store_id: CR }, CR)).toBe(true);
  });

  it("quita de la quincena a quien es de otra tienda y no la vuelve a agregar", () => {
    const plan = planAplicarSalarios([linea(10, 1), linea(11, 2)], [persona(1, 675, { store_id: HN }), persona(2, 675, { store_id: CR })], INICIO, CR);
    expect(plan.quitar).toEqual([{ lineId: 10, persona: "Persona 1" }]);
    expect(plan.agregar).toEqual([]);
    expect(plan.actualizar.map((a) => a.lineId)).toEqual([11]);
  });

  it("agrega solo a la gente de esta tienda", () => {
    const plan = planAplicarSalarios([], [persona(1, 675, { store_id: HN }), persona(2, 675, { store_id: CR })], INICIO, CR);
    expect(plan.agregar.map((a) => a.staffId)).toEqual([2]);
  });

  it("si la de otra tienda ya tiene abonos aquí, no se toca y se dice por qué", () => {
    const plan = planAplicarSalarios([linea(10, 1, { abonos: 1 })], [persona(1, 675, { store_id: HN })], INICIO, CR);
    expect(plan.quitar).toEqual([]);
    expect(plan.saltadas).toEqual([{ persona: "Persona 1", motivo: "es de otra tienda, pero tiene abonos en esta quincena" }]);
  });
});

describe("lo que se le dice a la persona", () => {
  it("resume lo hecho y lo que no se tocó", () => {
    const plan = planAplicarSalarios(
      [linea(10, 1), linea(11, 2), linea(12, 3, { abonos: 1, base: 1 })],
      [persona(1, 675), persona(2, 675, { active: false }), persona(3, 675), persona(4, 400)],
      INICIO
    );
    expect(resumenAplicarSalarios(plan)).toBe(
      "Se actualizó la base de 1 persona, se quitó a 1 persona (ya no trabaja o es de otra tienda) y se agregó a 1 persona. Sin tocar: Persona 3 (ya tiene abonos: su base se cambia a mano)."
    );
  });

  it("sin cambios lo dice", () => {
    expect(resumenAplicarSalarios({ actualizar: [], quitar: [], agregar: [], saltadas: [] })).toBe("No había nada que cambiar.");
  });
});

describe("la acción en la API", () => {
  const post = (body: Record<string, unknown>) =>
    new NextRequest("http://x/api/finance/planilla", { method: "POST", body: JSON.stringify({ store: "mireva-cr", ...body }), headers: { "content-type": "application/json" } });

  it("aplica a la quincena pedida y devuelve el resumen", async () => {
    db.aplicarSalarios.mockResolvedValue({ resumen: "Se actualizó la base de 8 personas." });
    const res = await POST(post({ accion: "aplicar_salarios", period_id: 7 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, resumen: "Se actualizó la base de 8 personas." });
    expect(db.aplicarSalarios).toHaveBeenCalledWith(1, 7, "Persona Z");
  });

  it("cambia a una persona de tienda, solo a una tienda conocida", async () => {
    db.cambiarTienda.mockResolvedValue(undefined);
    expect((await POST(post({ accion: "tienda", staff_id: 5, tienda: "mireva-hn" }))).status).toBe(200);
    expect(db.cambiarTienda).toHaveBeenCalledWith(5, 2);
    db.cambiarTienda.mockClear();
    expect((await POST(post({ accion: "tienda", staff_id: 5, tienda: "otra" }))).status).toBe(400);
    expect(db.cambiarTienda).not.toHaveBeenCalled();
  });

  it("sin quincena no hace nada", async () => {
    db.aplicarSalarios.mockClear();
    expect((await POST(post({ accion: "aplicar_salarios" }))).status).toBe(400);
    expect(db.aplicarSalarios).not.toHaveBeenCalled();
  });
});
