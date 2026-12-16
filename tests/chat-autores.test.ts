// Quién envió cada mensaje saliente del chat de un lead.
//
// POR QUE ESTE TEST EXISTE: iComfly firma todo lo que sale desde Kairo con
// una sola cuenta, así que el nombre de la asesora se recupera emparejando cada
// mensaje con la gestión «WhatsApp enviado» que Kairo guarda segundos después.
// Si el emparejamiento se corre, el chat diría que un mensaje lo mandó otra
// persona.
import { describe, expect, it } from "vitest";
import { AUTOR_IA, AUTOR_ICOMFLY, autoresDeMensajes } from "../lib/chat-autores";
import type { ConversationMessage } from "../lib/leads-types";

const T = Date.parse("2026-12-16T22:00:00Z");
const msg = (id: string, segundos: number, extra: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id,
  direction: "outbound",
  timestamp: T + segundos * 1000,
  sender: "admin",
  ...extra,
});
const NOMBRES = new Map([
  [32, "Persona A"],
  [33, "Persona B"],
]);

describe("autor de cada mensaje saliente", () => {
  it("pone el nombre de la asesora cuya gestión se guardó segundos después", () => {
    const autores = autoresDeMensajes([msg("a", 0)], [{ vendedora: 32, at: T + 40 }], NOMBRES);
    expect(autores.get("a")).toBe("Persona A");
  });

  it("los mensajes del bot son de la IA, aunque haya una gestión a esa hora", () => {
    const autores = autoresDeMensajes([msg("bot", 0, { sender: "bot" })], [{ vendedora: 32, at: T + 100 }], NOMBRES);
    expect(autores.get("bot")).toBe(AUTOR_IA);
  });

  it("un mensaje humano sin gestión de Kairo se mandó desde iComfly", () => {
    const autores = autoresDeMensajes([msg("ic", 0)], [{ vendedora: 32, at: T + 10 * 60_000 }], NOMBRES);
    expect(autores.get("ic")).toBe(AUTOR_ICOMFLY);
  });

  it("cada gestión se usa una sola vez y va al mensaje más cercano en hora", () => {
    const autores = autoresDeMensajes(
      [msg("audio", 0), msg("imagen", 14)],
      [
        { vendedora: 32, at: T + 50 },
        { vendedora: 33, at: T + 14_100 },
      ],
      NOMBRES,
    );
    expect(autores.get("audio")).toBe("Persona A");
    expect(autores.get("imagen")).toBe("Persona B");

    // Dos mensajes y una sola gestión: el segundo queda «Desde iComfly».
    const una = autoresDeMensajes([msg("x", 0), msg("y", 30)], [{ vendedora: 32, at: T + 200 }], NOMBRES);
    expect(una.get("x")).toBe("Persona A");
    expect(una.get("y")).toBe(AUTOR_ICOMFLY);
  });

  it("un video que tardó en subirse todavía se empareja; una gestión muy anterior, no", () => {
    expect(autoresDeMensajes([msg("v", 0)], [{ vendedora: 32, at: T + 80_000 }], NOMBRES).get("v")).toBe("Persona A");
    expect(autoresDeMensajes([msg("v", 0)], [{ vendedora: 32, at: T - 60_000 }], NOMBRES).get("v")).toBe(AUTOR_ICOMFLY);
  });

  it("los mensajes del cliente no llevan autor, y una asesora sin nombre se muestra por su número", () => {
    const autores = autoresDeMensajes(
      [msg("cli", 0, { direction: "inbound", sender: "customer" }), msg("z", 5)],
      [{ vendedora: 99, at: T + 5_100 }],
      NOMBRES,
    );
    expect(autores.has("cli")).toBe(false);
    expect(autores.get("z")).toBe("Asesora 99");
  });
});
