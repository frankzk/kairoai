import { describe, expect, it } from "vitest";
import {
  actividadDesde,
  leerDesde,
  mezclarArchivo,
  mezclarCambios,
  siguienteDesde,
  VENTANA_ACTIVIDAD_MS,
} from "@/lib/leads-cambios";

type L = { id: number; nombre: string; en_archivo?: boolean };
const l = (id: number, nombre = `lead ${id}`, en_archivo?: boolean): L => ({ id, nombre, ...(en_archivo ? { en_archivo } : {}) });

describe("refresco automático de Leads", () => {
  it("pone los leads nuevos arriba y reemplaza en su lugar los que cambiaron", () => {
    const r = mezclarCambios([l(1), l(2), l(3)], [l(9, "nuevo"), l(2, "cambió")]);
    expect(r.lista.map((x) => [x.id, x.nombre])).toEqual([
      [9, "nuevo"],
      [1, "lead 1"],
      [2, "cambió"],
      [3, "lead 3"],
    ]);
    expect(r.nuevos).toBe(1);
  });

  it("saca del tablero los que pasaron a cerrado, descartado o con pedido", () => {
    const r = mezclarCambios([l(1), l(2)], [l(2, "ganado", true), l(7, "ya cerrado", true)]);
    expect(r.lista.map((x) => x.id)).toEqual([1]);
    expect(r.nuevos).toBe(0);
  });

  it("sin cambios devuelve la misma lista (no redibuja)", () => {
    const lista = [l(1)];
    expect(mezclarCambios(lista, []).lista).toBe(lista);
    expect(mezclarArchivo(lista, [])).toBe(lista);
  });

  it("el archivo, si está cargado, recibe los archivados y suelta los reabiertos", () => {
    const archivo = [l(5, "cerrado", true), l(6, "cerrado", true)];
    const r = mezclarArchivo(archivo, [l(6, "reabierto"), l(2, "recién cerrado", true), l(9, "nuevo")]);
    expect(r.map((x) => x.id)).toEqual([2, 5]);
  });

  it("la próxima consulta arranca 5 s antes de la hora del servidor", () => {
    expect(siguienteDesde("2026-12-11T20:35:55.000Z")).toBe("2026-12-11T20:35:50.000Z");
    expect(siguienteDesde("nada")).toBeNull();
  });

  it("`desde` inválido no es un refresco; uno muy viejo se recorta a un día", () => {
    const ahora = Date.parse("2026-12-11T20:00:00Z");
    expect(leerDesde(null)).toBeNull();
    expect(leerDesde("hola")).toBeNull();
    expect(leerDesde("2026-12-11T19:59:00.000Z", ahora)).toBe("2026-12-11T19:59:00.000Z");
    expect(leerDesde("2026-01-01T00:00:00Z", ahora)).toBe("2026-12-10T20:00:00.000Z");
  });

  it("solo interesan leads con actividad en la última media hora", () => {
    const desde = "2026-12-11T20:35:50.000Z";
    expect(Date.parse(desde) - Date.parse(actividadDesde(desde))).toBe(VENTANA_ACTIVIDAD_MS);
  });
});
