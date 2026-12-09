// Planilla: quien deja de trabajar sale de las quincenas siguientes (09/12/2026).
//
// POR QUE ESTE TEST EXISTE: Daleska, Deysi y Fabiola ya no trabajaban y seguían
// entrando en cada quincena nueva. Con la fecha de salida entran solo hasta la
// quincena de su último sueldo; las anteriores conservan su registro.
import { describe, expect, it } from "vitest";
import { entraEnQuincena, quincenaDe } from "@/lib/planilla";

const inicio = (key: string) => quincenaDe(key)!.startsOn;

describe("quién entra en una quincena", () => {
  it("sin fecha de salida, entra si está activa", () => {
    expect(entraEnQuincena({ active: true }, inicio("2026-12-1"))).toBe(true);
    expect(entraEnQuincena({ active: false, fecha_salida: null }, inicio("2026-12-1"))).toBe(false);
  });

  it("con fecha de salida, entra hasta la quincena de su último sueldo y no después", () => {
    const fabiola = { active: false, fecha_salida: "2026-11-20" };
    expect(entraEnQuincena(fabiola, inicio("2026-11-1"))).toBe(true); // 1–15 nov
    expect(entraEnQuincena(fabiola, inicio("2026-11-2"))).toBe(true); // 16–30 nov: su último sueldo
    expect(entraEnQuincena(fabiola, inicio("2026-12-1"))).toBe(false); // 1–15 dic: ya no
  });

  it("si su último día es el primero de una quincena, esa quincena todavía le toca", () => {
    expect(entraEnQuincena({ active: false, fecha_salida: "2026-12-01" }, inicio("2026-12-1"))).toBe(true);
    expect(entraEnQuincena({ active: false, fecha_salida: "2026-11-30" }, inicio("2026-12-1"))).toBe(false);
  });
});
