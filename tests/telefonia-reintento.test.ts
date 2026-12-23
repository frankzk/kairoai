// Teléfono: una llamada que el principal rechaza con 503 se reintenta sola por
// el respaldo (23/12/2026).
//
// POR QUE ESTE TEST EXISTE: en Mireva El Salvador, Zadarma rechazaba con «503
// Service Unavailable» una de cada ocho llamadas (sin ruta a ese número en ese
// momento; la siguiente entraba). La asesora tenía que leer el aviso y pulsar
// «Llamar por Telnyx». Ahora esa llamada se reintenta sola, UNA vez, y al
// colgar el teléfono vuelve al principal: Telnyx cobra por minuto y no debe
// quedar puesto el resto del día por un rechazo aislado.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CallButton from "../components/CallButton";
import {
  adelantarVueltaAlPrincipal,
  cancelarVueltaAlPrincipal,
  onUsarProveedor,
  publicarEstadoTelefono,
  respaldoParaReintentar,
  volverAlPrincipalAlColgar,
  type ConfigTelefonia,
} from "../lib/telefonia-cliente";
import { esFalloDelProveedor } from "../lib/zadarma-webrtc";

const ZADARMA_CON_TELNYX: ConfigTelefonia = { principal: "zadarma", respaldo: "telnyx" };

describe("cuándo se reintenta sola", () => {
  it("el principal rechaza con 503 y hay respaldo: por el respaldo", () => {
    expect(respaldoParaReintentar({ proveedor: "zadarma", codigo: 503 }, ZADARMA_CON_TELNYX, false)).toBe("telnyx");
    // 503 antes de sonar es un fallo del proveedor: por eso llega hasta aquí.
    expect(esFalloDelProveedor("SIP Failure Code", false)).toBe(true);
  });

  it("solo una vez por llamada", () => {
    expect(respaldoParaReintentar({ proveedor: "zadarma", codigo: 503 }, ZADARMA_CON_TELNYX, true)).toBeNull();
  });

  it("otros códigos no se reintentan solos: saldo (402) y bloqueo (403) fallarían igual y hay que verlos", () => {
    for (const codigo of [402, 403, 404, 486, undefined]) {
      expect(respaldoParaReintentar({ proveedor: "zadarma", codigo }, ZADARMA_CON_TELNYX, false)).toBeNull();
    }
  });

  it("sin respaldo, o si falló el propio respaldo, no hay por dónde reintentar", () => {
    expect(respaldoParaReintentar({ proveedor: "zadarma", codigo: 503 }, { principal: "zadarma", respaldo: null }, false)).toBeNull();
    expect(respaldoParaReintentar({ proveedor: "zadarma", codigo: 503 }, null, false)).toBeNull();
    expect(respaldoParaReintentar({ proveedor: "telnyx", codigo: 503 }, ZADARMA_CON_TELNYX, false)).toBeNull();
    expect(respaldoParaReintentar({ proveedor: "zadarma", codigo: 503 }, { principal: "zadarma", respaldo: "zadarma" }, false)).toBeNull();
  });
});

describe("después del reintento, el teléfono vuelve al principal", () => {
  let usados: string[];
  let quitar: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    const ventana = Object.assign(new EventTarget(), {
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
      clearTimeout: (id?: number) => clearTimeout(id),
    });
    vi.stubGlobal("window", ventana);
    usados = [];
    quitar = onUsarProveedor((p) => usados.push(p));
  });
  afterEach(() => {
    cancelarVueltaAlPrincipal();
    quitar();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const telnyx = (enCurso: boolean) => publicarEstadoTelefono({ proveedor: "telnyx", listo: true, enCurso });

  it("al colgar la llamada del respaldo, un momento después", () => {
    volverAlPrincipalAlColgar("zadarma", "telnyx");
    telnyx(true);
    vi.advanceTimersByTime(120_000); // una llamada larga no vuelve antes de colgar
    expect(usados).toEqual([]);
    telnyx(false);
    expect(usados).toEqual([]);
    vi.advanceTimersByTime(1_500);
    expect(usados).toEqual(["zadarma"]);
    // Ya volvió: no hay nada más esperando.
    expect(adelantarVueltaAlPrincipal()).toBeNull();
  });

  it("si la llamada nunca empieza, vuelve igual", () => {
    volverAlPrincipalAlColgar("zadarma", "telnyx");
    telnyx(false);
    vi.advanceTimersByTime(29_000);
    expect(usados).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(usados).toEqual(["zadarma"]);
  });

  it("un clic en «Llamar» antes de que vuelva adelanta la vuelta", () => {
    volverAlPrincipalAlColgar("zadarma", "telnyx");
    telnyx(true);
    telnyx(false);
    expect(adelantarVueltaAlPrincipal()).toBe("zadarma");
    expect(usados).toEqual(["zadarma"]);
    vi.advanceTimersByTime(60_000);
    expect(usados).toEqual(["zadarma"]); // no vuelve dos veces
  });

  it("al cambiar de tienda se cancela, sin tocar el teléfono", () => {
    volverAlPrincipalAlColgar("zadarma", "telnyx");
    telnyx(true);
    cancelarVueltaAlPrincipal();
    telnyx(false);
    vi.advanceTimersByTime(60_000);
    expect(usados).toEqual([]);
  });

  it("si el teléfono ya es otro, no lo cambia", () => {
    volverAlPrincipalAlColgar("zadarma", "telnyx");
    publicarEstadoTelefono({ proveedor: "zadarma", listo: true, enCurso: false });
    vi.advanceTimersByTime(60_000);
    expect(usados).toEqual([]);
  });

  it("el cambio de teléfono (sin proveedor un instante) no cuenta como colgar", () => {
    volverAlPrincipalAlColgar("zadarma", "telnyx");
    publicarEstadoTelefono({ proveedor: null, listo: false, enCurso: false });
    telnyx(false);
    telnyx(true);
    vi.advanceTimersByTime(40_000);
    expect(usados).toEqual([]);
    telnyx(false);
    vi.advanceTimersByTime(1_500);
    expect(usados).toEqual(["zadarma"]);
  });
});

describe("el botón «Llamar»", () => {
  it("se dibuja", () => {
    const html = renderToStaticMarkup(createElement(CallButton, { leadId: 1, store: "mireva-sv" }));
    expect(html).toContain('aria-label="Llamar"');
  });
});
