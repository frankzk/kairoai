// Ventana de 24 horas de WhatsApp en el chat de Kairo.
//
// POR QUE ESTE TEST EXISTE: el 07/12/2026 una asesora adjuntó una imagen a un
// cliente que no escribía hace más de 24 horas y recién al enviar salió el
// error de iComfly (409 window_closed). La operación pidió avisar desde antes
// que no se puede enviar nada.
import { describe, expect, it } from "vitest";
import { AVISO_CIERRE_MS, VENTANA_MS, esVentanaCerrada, estadoVentana, tiempoRestante, VENTANA_CERRADA } from "@/lib/chat-ventana";
import { motivoDeRechazo } from "@/lib/icomfly-chat";

const H = 60 * 60 * 1000;
const ahora = Date.parse("2026-12-07T17:00:00Z");
const msg = (direction: "inbound" | "outbound", hace: number) => ({ direction, timestamp: ahora - hace });

describe("ventana de 24 horas", () => {
  it("cuenta desde el último mensaje del CLIENTE, no desde el nuestro", () => {
    const v = estadoVentana([msg("inbound", 30 * H), msg("outbound", 1 * H)], ahora);
    expect(v).toEqual({ estado: "cerrada", ultimoDelCliente: ahora - 30 * H });
  });

  it("abierta con el tiempo que le queda, y avisa cuando faltan 2 horas o menos", () => {
    const v = estadoVentana([msg("inbound", 5 * H), msg("inbound", 23 * H)], ahora);
    expect(v).toEqual({ estado: "abierta", ultimoDelCliente: ahora - 5 * H, cierra: ahora - 5 * H + VENTANA_MS, porCerrar: false });
    const casi = estadoVentana([msg("inbound", VENTANA_MS - AVISO_CIERRE_MS)], ahora);
    expect(casi).toMatchObject({ estado: "abierta", porCerrar: true });
  });

  it("justo a las 24 horas ya está cerrada", () => {
    expect(estadoVentana([msg("inbound", VENTANA_MS)], ahora).estado).toBe("cerrada");
  });

  it("si el cliente nunca escribió, está cerrada; sin mensajes no se sabe", () => {
    expect(estadoVentana([msg("outbound", 1 * H)], ahora)).toEqual({ estado: "cerrada", ultimoDelCliente: null });
    expect(estadoVentana([], ahora)).toEqual({ estado: "desconocida" });
  });

  it("dice cuánto falta en horas y minutos", () => {
    expect(tiempoRestante(80 * 60_000)).toBe("1 h 20 min");
    expect(tiempoRestante(2 * H)).toBe("2 h");
    expect(tiempoRestante(35 * 60_000)).toBe("35 min");
    expect(tiempoRestante(20_000)).toBe("menos de 1 min");
  });

  it("reconoce el rechazo de iComfly como ventana cerrada", () => {
    const rechazo = motivoDeRechazo(409, JSON.stringify({ success: false, code: "window_closed", windowState: "expired" }));
    expect(rechazo).toBe(VENTANA_CERRADA);
    expect(esVentanaCerrada(rechazo)).toBe(true);
    expect(esVentanaCerrada("Otro error")).toBe(false);
  });
});
