// No dejar entrar una liquidación que ya está en Kairo.
//
// POR QUE ESTE TEST EXISTE: en Costa Rica «Liquidación E6354D.xlsx»
// (10/11/2026, 418 envíos, ₡3 920 370) quedó dos veces en Liquidaciones porque
// se subió dos veces y nada lo frenaba: cada fila contaba doble.
import { describe, expect, it } from "vitest";
import { motivoDeDuplicado, nombreBase } from "@/lib/settlement-duplicates";

const existentes = [
  { id: 41, file_name: "Liquidación E6354D.xlsx", period_end: "2026-11-10" },
  { id: 42, file_name: "Liquidación C43C9B.xlsx", period_end: "2026-10-21" },
];

describe("liquidaciones duplicadas", () => {
  it("el mismo archivo, aunque el navegador le ponga (1) o cambie mayúsculas", () => {
    expect(nombreBase("Liquidación E6354D (1).XLSX")).toBe("liquidación e6354d");
    for (const nombre of ["Liquidación E6354D.xlsx", "Liquidación E6354D (1).xlsx", "liquidación e6354d.XLSX"]) {
      expect(motivoDeDuplicado({ fileName: nombre, guias: ["X1"] }, existentes, new Map())).toBe(
        "Esta liquidación ya está en Kairo como «Liquidación E6354D.xlsx» (corte 2026-11-10). No se volvió a importar.",
      );
    }
  });

  it("con otro nombre pero la mitad o más de sus guías ya liquidadas, también se frena", () => {
    const ya = new Map([
      ["WYN1", 42],
      ["WYN2", 42],
    ]);
    expect(motivoDeDuplicado({ fileName: "Liquidación renombrada.xlsx", guias: ["wyn1", "WYN2", "WYN3", "WYN4"] }, existentes, ya)).toBe(
      "2 de 4 guías ya están en «Liquidación C43C9B.xlsx»: parece la misma liquidación. No se volvió a importar.",
    );
  });

  it("una liquidación nueva entra, aunque traiga alguna guía ya liquidada (reenvío)", () => {
    const ya = new Map([["WYN1", 42]]);
    expect(motivoDeDuplicado({ fileName: "Liquidación 206805.xlsx", guias: ["WYN1", "WYN5", "WYN6"] }, existentes, ya)).toBeNull();
    expect(motivoDeDuplicado({ fileName: "Liquidación 206805.xlsx", guias: [] }, existentes, new Map())).toBeNull();
  });
});
