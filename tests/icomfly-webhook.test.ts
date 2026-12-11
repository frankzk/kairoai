import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  decidirPasada,
  ejecutarPasada,
  eventoDe,
  firmaValida,
  idDelAviso,
  secretoDeTienda,
  variableDelSecreto,
  VENTANA_PASADA_MS,
  type DepsPasada,
} from "@/lib/icomfly-webhook";

const SECRETO = "whsec_prueba";
const cuerpo = JSON.stringify({ event: "message_received", id: "evt_1", chat_id: "abc" });
const hex = createHmac("sha256", SECRETO).update(cuerpo).digest("hex");
const b64 = createHmac("sha256", SECRETO).update(cuerpo).digest("base64");

describe("firma del aviso de iComfly", () => {
  it("acepta la firma correcta en hex o base64, con o sin prefijo", () => {
    expect(firmaValida(cuerpo, hex, SECRETO)).toBe(true);
    expect(firmaValida(cuerpo, `sha256=${hex}`, SECRETO)).toBe(true);
    expect(firmaValida(cuerpo, hex.toUpperCase(), SECRETO)).toBe(true);
    expect(firmaValida(cuerpo, b64, SECRETO)).toBe(true);
  });

  it("rechaza firma ausente, de otra clave o de otro cuerpo", () => {
    expect(firmaValida(cuerpo, null, SECRETO)).toBe(false);
    expect(firmaValida(cuerpo, "", SECRETO)).toBe(false);
    expect(firmaValida(cuerpo, "no-es-una-firma", SECRETO)).toBe(false);
    expect(firmaValida(cuerpo, createHmac("sha256", "otra").update(cuerpo).digest("hex"), SECRETO)).toBe(false);
    expect(firmaValida(`${cuerpo} `, hex, SECRETO)).toBe(false);
    expect(firmaValida(cuerpo, hex, "")).toBe(false);
  });

  it("cada tienda tiene su variable y no se mezclan", () => {
    expect(variableDelSecreto("mireva-cr")).toBe("ICOMFLY_WEBHOOK_SECRET_CR");
    expect(variableDelSecreto("mireva-hn")).toBe("ICOMFLY_WEBHOOK_SECRET_HN");
    expect(variableDelSecreto("mireva-sv")).toBe("ICOMFLY_WEBHOOK_SECRET_SV");
    expect(variableDelSecreto("otra")).toBeNull();
    expect(secretoDeTienda("mireva-hn", { ICOMFLY_WEBHOOK_SECRET_CR: "a" })).toBeNull();
    expect(secretoDeTienda("mireva-cr", { ICOMFLY_WEBHOOK_SECRET_CR: " a " })).toBe("a");
  });
});

describe("evento e id del aviso", () => {
  it("lee el evento venga con el nombre que venga", () => {
    expect(eventoDe({ event: "message_received" })).toBe("message_received");
    expect(eventoDe({ evento: "chat_bot_toggled" })).toBe("chat_bot_toggled");
    expect(eventoDe({ type: "x" })).toBe("x");
    expect(eventoDe(null)).toBe("desconocido");
  });

  it("usa el id propio y, si no hay, la huella del cuerpo (igual en un reintento)", () => {
    expect(idDelAviso({ id: "evt_1" }, cuerpo)).toBe("evt_1");
    expect(idDelAviso({}, cuerpo, "entrega-9")).toBe("entrega-9");
    const huella = idDelAviso({}, cuerpo);
    expect(huella).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(idDelAviso(null, cuerpo)).toBe(huella);
    expect(idDelAviso({}, `${cuerpo}x`)).not.toBe(huella);
  });
});

describe("turno de la pasada rápida", () => {
  const T = 1_000_000;
  it("sincroniza si la última pasada ya cerró su ventana", () => {
    expect(decidirPasada(T, null, T)).toEqual({ accion: "sincronizar" });
    expect(decidirPasada(T, T - VENTANA_PASADA_MS, T)).toEqual({ accion: "sincronizar" });
  });

  it("se da por cubierto si otra pasada empezó después de que llegó el aviso", () => {
    expect(decidirPasada(T, T + 1_500, T + 2_000)).toEqual({ accion: "cubierto" });
  });

  it("espera a que cierre la ventana si la pasada empezó antes del aviso", () => {
    expect(decidirPasada(T, T - 3_000, T)).toEqual({ accion: "esperar", ms: VENTANA_PASADA_MS - 3_000 + 50 });
    // Empezó casi a la vez: no se confía en el reloj, se espera.
    expect(decidirPasada(T, T + 200, T + 300).accion).toBe("esperar");
  });

  const deps = (over: Partial<DepsPasada> = {}): DepsPasada => ({
    tomarTurno: vi.fn(async () => ({ tomado: true, ultimoInicio: T })),
    sincronizar: vi.fn(async () => ({ nuevos: 0 })),
    repartir: vi.fn(async () => undefined),
    dormir: vi.fn(async () => undefined),
    ahora: () => T,
    ...over,
  });

  it("con turno sincroniza; reparte solo si entró un lead nuevo", async () => {
    const sin = deps();
    expect(await ejecutarPasada(T, sin)).toEqual({ hecho: "sincronizado", nuevos: 0, repartido: false });
    expect(sin.repartir).not.toHaveBeenCalled();
    const con = deps({ sincronizar: vi.fn(async () => ({ nuevos: 2 })) });
    expect(await ejecutarPasada(T, con)).toEqual({ hecho: "sincronizado", nuevos: 2, repartido: true });
    expect(con.repartir).toHaveBeenCalledTimes(1);
  });

  it("si el reparto falla, el lead igual quedó sincronizado", async () => {
    const d = deps({ sincronizar: vi.fn(async () => ({ nuevos: 1 })), repartir: vi.fn(async () => Promise.reject(new Error("x"))) });
    expect(await ejecutarPasada(T, d)).toEqual({ hecho: "sincronizado", nuevos: 1, repartido: false });
  });

  it("sin turno espera y vuelve a pedirlo: ningún mensaje queda para el cron", async () => {
    const tomarTurno = vi
      .fn()
      .mockResolvedValueOnce({ tomado: false, ultimoInicio: T - 2_000 })
      .mockResolvedValueOnce({ tomado: true, ultimoInicio: T + 6_000 });
    const d = deps({ tomarTurno });
    expect((await ejecutarPasada(T, d)).hecho).toBe("sincronizado");
    expect(d.dormir).toHaveBeenCalledWith(VENTANA_PASADA_MS - 2_000 + 50);
    expect(d.sincronizar).toHaveBeenCalledTimes(1);
  });

  it("no sincroniza si otra pasada posterior ya lo cubre", async () => {
    const d = deps({ tomarTurno: vi.fn(async () => ({ tomado: false, ultimoInicio: T + 3_000 })) });
    expect(await ejecutarPasada(T, d)).toEqual({ hecho: "cubierto" });
    expect(d.sincronizar).not.toHaveBeenCalled();
  });
});
