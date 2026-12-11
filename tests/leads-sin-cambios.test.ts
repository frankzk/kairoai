import { describe, expect, it } from "vitest";
import { filaSinCambios } from "@/lib/leads-sin-cambios";

const fila = {
  store_id: 1,
  phone: "50664132808",
  name: "Mi mamá Linda",
  status: "por_cerrar",
  unread_count: 1,
  chatbot_disabled: false,
  labels: ["requiere humano"],
  shopify_order_name: null,
  first_seen_at: "2026-12-11T20:32:39.000Z",
  last_interaction_at: "2026-12-11T20:40:07.000Z",
};
const enBase = { ...fila, id: 9, updated_at: "x", shopify_order_name: "#MCRC1", last_interaction_at: "2026-12-11T20:40:07+00:00" };

describe("filaSinCambios", () => {
  it("la misma fila no se reescribe (aunque la fecha venga en otro formato)", () => {
    expect(filaSinCambios(fila, enBase)).toBe(true);
  });

  it("un lead nuevo, un mensaje nuevo, una etiqueta o el bot apagado sí son cambios", () => {
    expect(filaSinCambios(fila, null)).toBe(false);
    expect(filaSinCambios({ ...fila, last_interaction_at: "2026-12-11T20:41:00.000Z" }, enBase)).toBe(false);
    expect(filaSinCambios({ ...fila, labels: [] }, enBase)).toBe(false);
    expect(filaSinCambios({ ...fila, chatbot_disabled: true }, enBase)).toBe(false);
    expect(filaSinCambios({ ...fila, unread_count: 2 }, enBase)).toBe(false);
  });

  it("null y ausente son lo mismo", () => {
    expect(filaSinCambios({ ...fila, name: null }, { ...enBase, name: undefined })).toBe(true);
  });
});
