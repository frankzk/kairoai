import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  avisoHuella,
  huellaAporta,
  huellaDeTelefono,
  huellaEnRiesgo,
  HUELLA_CACHE_MS,
  HUELLA_VACIA_CACHE_MS,
  limpiarCacheHuella,
  parseHuella,
  resumenHuella,
} from "../lib/icomfly-huella";

// La respuesta real de `ver_huella_cliente` para el caso que reportó logística
// (05/12/2026): 0 devueltos en la tienda, 2 en otras tiendas de la red.
const respuesta = {
  ok: true,
  pedido_id: 1,
  disponible: true,
  huella: {
    encontrada: true,
    nivel_confianza: "Muy baja",
    tipo_comprador: "Recurrente",
    tiene_historial: true,
    pct_entregados: 0,
    pct_devueltos: 100,
    red: { pedidos: 6, entregados: 0, devueltos: 2, en_transito: 0, cancelados: 1, sin_despachar: 3 },
    esta_tienda: { pedidos: 1, entregados: 0, devueltos: 0, en_transito: 0 },
    otras_tiendas: { pedidos: 5 },
    por_transportadora: [
      { transportadora: "MailAmericas CR Next Day", entregados: 0, devueltos: 1, en_transito: 0, pct_devueltos: 100 },
      { transportadora: "Sin transportadora", entregados: 0, devueltos: 1, en_transito: 0, pct_devueltos: 100 },
    ],
    sin_transportadora: 0,
  },
};
const con = (red: Record<string, number>, otras = 3, nivel = "Media") => ({
  huella: { encontrada: true, nivel_confianza: nivel, red: { pedidos: 4, ...red }, otras_tiendas: { pedidos: otras } },
});

describe("huella del cliente en la red de iComfly", () => {
  it("lee lo que devuelve iComfly", () => {
    expect(parseHuella(respuesta)).toEqual({
      nivel: "muy_baja",
      nivelTexto: "Muy baja",
      pedidos: 6,
      entregados: 0,
      devueltos: 2,
      enTransito: 0,
      cancelados: 1,
      sinDespachar: 3,
      otrasTiendas: 5,
      tasa: 0,
      transportadoras: [
        { nombre: "MailAmericas CR Next Day", entregados: 0, devueltos: 1 },
        { nombre: "Sin transportadora", entregados: 0, devueltos: 1 },
      ],
    });
  });

  it("sin huella, o con una respuesta rara, no inventa nada", () => {
    expect(parseHuella(null)).toBeNull();
    expect(parseHuella({})).toBeNull();
    expect(parseHuella({ huella: { encontrada: false } })).toBeNull();
    expect(parseHuella({ huella: { encontrada: true, red: { pedidos: 0 } } })).toBeNull();
    const rara = parseHuella({ huella: { encontrada: true, nivel_confianza: "Excelente", red: { pedidos: "3", entregados: -1, devueltos: "x" } } });
    expect(rara).toMatchObject({ nivel: null, pedidos: 3, entregados: 0, devueltos: 0, tasa: null, otrasTiendas: 0 });
  });

  it("solo aporta cuando hay pedidos en otras tiendas", () => {
    expect(huellaAporta(parseHuella(respuesta))).toBe(true);
    // Todo es de esta tienda: el historial de Kairo ya lo cuenta.
    expect(huellaAporta(parseHuella(con({ entregados: 1, devueltos: 3 }, 0)))).toBe(false);
    expect(huellaAporta(null)).toBe(false);
  });

  it("marca riesgo cuando devuelve más de lo que recibe, o con confianza baja y 2 devueltos", () => {
    expect(huellaEnRiesgo(parseHuella(respuesta))).toBe(true);
    expect(huellaEnRiesgo(parseHuella(con({ entregados: 1, devueltos: 2 })))).toBe(true);
    expect(huellaEnRiesgo(parseHuella(con({ entregados: 5, devueltos: 2 }, 3, "Baja")))).toBe(true);
    expect(huellaEnRiesgo(parseHuella(con({ entregados: 5, devueltos: 2 })))).toBe(false);
    expect(huellaEnRiesgo(parseHuella(con({ entregados: 3, devueltos: 0 }, 3, "Muy baja")))).toBe(false);
    expect(huellaEnRiesgo(parseHuella(con({ entregados: 2, devueltos: 1 }, 3, "Baja")))).toBe(false);
    expect(huellaEnRiesgo(null)).toBe(false);
  });

  it("resume y avisa con las cifras de la red", () => {
    const h = parseHuella(respuesta)!;
    expect(resumenHuella(h)).toBe("0/2 entregados · 2 devueltos");
    expect(avisoHuella(h)).toBe(
      "En otras tiendas de la red de iComfly este cliente devolvió 2 de 2 pedidos. Confirma con supervisión antes de despacharle.",
    );
    expect(resumenHuella(parseHuella(con({ entregados: 4, devueltos: 0 }))!)).toBe("4/4 entregados");
    expect(resumenHuella(parseHuella(con({}))!)).toBe("4 pedidos en la red, ninguno entregado ni devuelto aún");
    // Buen cliente, o todo en esta tienda: sin aviso.
    expect(avisoHuella(parseHuella(con({ entregados: 5, devueltos: 1 })))).toBeNull();
    expect(avisoHuella(parseHuella(con({ entregados: 0, devueltos: 3 }, 0)))).toBeNull();
    expect(avisoHuella(null)).toBeNull();
  });
});

describe("consulta de la huella", () => {
  beforeEach(() => {
    limpiarCacheHuella();
    vi.restoreAllMocks();
  });

  it("pregunta a iComfly por el teléfono y guarda la respuesta 6 horas", async () => {
    const llamar = vi.fn(async () => respuesta);
    const t = 1_000_000;
    const h = await huellaDeTelefono("mireva-cr", "+506 8381-1268", { now: t, llamar: llamar as never });
    expect(h?.devueltos).toBe(2);
    expect(llamar).toHaveBeenCalledWith("mireva-cr", "ver_huella_cliente", { telefono: "50683811268" }, { timeoutMs: 6_000 });
    await huellaDeTelefono("mireva-cr", "50683811268", { now: t + HUELLA_CACHE_MS - 1, llamar: llamar as never });
    expect(llamar).toHaveBeenCalledTimes(1);
    await huellaDeTelefono("mireva-cr", "50683811268", { now: t + HUELLA_CACHE_MS, llamar: llamar as never });
    expect(llamar).toHaveBeenCalledTimes(2);
    // Otra tienda es otra consulta: cada conector responde por sus clientes.
    await huellaDeTelefono("mireva-hn", "50683811268", { now: t, llamar: llamar as never });
    expect(llamar).toHaveBeenCalledTimes(3);
  });

  it("un teléfono sin pedidos en la tienda no tiene huella y no se registra como error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const llamar = vi.fn(async () => {
      throw new Error("iComfly: Ese pedido no es de esta tienda, o el número no está en ningún pedido de esta tienda (la huella solo se consulta por clientes propios).");
    });
    const t = 5_000_000;
    expect(await huellaDeTelefono("mireva-cr", "50672700292", { now: t, llamar: llamar as never })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    // Se reintenta a los 5 minutos: el cliente puede acabar de hacer su primer pedido.
    await huellaDeTelefono("mireva-cr", "50672700292", { now: t + HUELLA_VACIA_CACHE_MS - 1, llamar: llamar as never });
    expect(llamar).toHaveBeenCalledTimes(1);
    await huellaDeTelefono("mireva-cr", "50672700292", { now: t + HUELLA_VACIA_CACHE_MS, llamar: llamar as never });
    expect(llamar).toHaveBeenCalledTimes(2);
  });

  it("si iComfly falla o corta por el tope, devuelve null y lo anota sin el teléfono", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const llamar = vi.fn(async () => {
      throw new Error("iComfly: Límite de consultas por hora alcanzado.");
    });
    expect(await huellaDeTelefono("mireva-cr", "50683811268", { llamar: llamar as never })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/\[huella iComfly\] mireva-cr: iComfly: Límite/);
    expect(String(warn.mock.calls[0][0])).not.toContain("83811268");
  });

  it("no consulta por un teléfono incompleto", async () => {
    const llamar = vi.fn(async () => respuesta);
    expect(await huellaDeTelefono("mireva-cr", "8381", { llamar: llamar as never })).toBeNull();
    expect(await huellaDeTelefono("mireva-cr", "", { llamar: llamar as never })).toBeNull();
    expect(llamar).not.toHaveBeenCalled();
  });
});
