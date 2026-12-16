// Envío a iComfly con el usuario de cada asesora.
//
// POR QUE ESTE TEST EXISTE: iComfly muestra «Respondido por» el usuario que
// inició sesión. Si la asesora tiene su usuario configurado, Kairo envía con
// él; si no puede (sin configurar, contraseña mala, usuario sin acceso), envía
// con la cuenta general como antes. Lo que no puede pasar: que un mensaje
// salga dos veces, o que la contraseña aparezca en un error.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asesorasConUsuario, cuentaDeAsesora, variablesDeAsesora } from "../lib/icomfly-cuentas";

const GENERAL = { ICOMFLY_EMAIL: "general@x.test", ICOMFLY_PASSWORD: "clave-general" };
const SANDRA = { ICOMFLY_ASESORA_32_EMAIL: "persona.a@x.test", ICOMFLY_ASESORA_32_PASSWORD: "clave-de-persona-a" };

interface Llamada {
  url: string;
  auth: string | null;
  cuerpo: unknown;
}

/** iComfly de mentira: login por correo y envío; anota cada llamada. */
function icomfly(respuestas: { login?: Record<string, number>; enviar?: Record<string, number | "red"> } = {}) {
  const llamadas: Llamada[] = [];
  const fetcher = vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
    const url = String(entrada);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const cuerpo = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    llamadas.push({ url, auth: headers.Authorization ?? null, cuerpo });
    if (url.endsWith("/auth/login")) {
      const email = (cuerpo as { email: string }).email;
      const status = respuestas.login?.[email] ?? 200;
      if (status !== 200) return new Response("credenciales inválidas", { status });
      return new Response(JSON.stringify({ token: `tok-${email}` }), { status: 200 });
    }
    const token = (headers.Authorization ?? "").replace("Bearer ", "");
    const status = respuestas.enviar?.[token] ?? 200;
    if (status === "red") throw new TypeError("fetch failed");
    if (status === 409) return new Response(JSON.stringify({ success: false, code: "window_closed", message: "Ventana de 24h cerrada" }), { status });
    return new Response(JSON.stringify({ success: status === 200 }), { status });
  });
  vi.stubGlobal("fetch", fetcher);
  const envios = () => llamadas.filter((l) => l.url.includes("/send"));
  return { llamadas, envios };
}

async function modulo() {
  vi.resetModules(); // cada prueba con los cachés de tokens vacíos
  return import("../lib/icomfly-chat");
}

function entorno(vars: Record<string, string>) {
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("usuario de iComfly de cada asesora", () => {
  it("lee la pareja de variables por número de asesora, y nada si falta una", () => {
    expect(variablesDeAsesora(32)).toEqual({ email: "ICOMFLY_ASESORA_32_EMAIL", password: "ICOMFLY_ASESORA_32_PASSWORD" });
    expect(cuentaDeAsesora(32, SANDRA)).toEqual({ clave: "asesora:32", email: "persona.a@x.test", password: "clave-de-persona-a" });
    expect(cuentaDeAsesora(32, { ICOMFLY_ASESORA_32_EMAIL: "persona.a@x.test" })).toBeNull();
    expect(cuentaDeAsesora(null, SANDRA)).toBeNull();
    expect(asesorasConUsuario([31, 32, 33], SANDRA)).toEqual([32]);
  });

  it("con su usuario configurado, el mensaje sale con su sesión y una sola vez", async () => {
    entorno({ ...GENERAL, ...SANDRA });
    const ic = icomfly();
    const { sendChatMessage } = await modulo();
    expect(await sendChatMessage("55", 7, "Hola", { asesora: 32 })).toEqual({ firma: "asesora" });
    expect(ic.envios()).toHaveLength(1);
    expect(ic.envios()[0].auth).toBe("Bearer tok-persona.a@x.test");
    expect(ic.llamadas.some((l) => (l.cuerpo as { email?: string })?.email === "general@x.test")).toBe(false);
  });

  it("sin su usuario configurado, sale con la cuenta general como antes", async () => {
    entorno(GENERAL);
    const ic = icomfly();
    const { sendChatMessage } = await modulo();
    expect(await sendChatMessage("55", 7, "Hola", { asesora: 32 })).toEqual({ firma: "general" });
    expect(ic.envios().map((e) => e.auth)).toEqual(["Bearer tok-general@x.test"]);
  });

  it("si su inicio de sesión falla, sale con la cuenta general, y el error no lleva su contraseña", async () => {
    entorno({ ...GENERAL, ...SANDRA });
    const ic = icomfly({ login: { "persona.a@x.test": 401 } });
    const { sendChatMessage } = await modulo();
    expect(await sendChatMessage("55", 7, "Hola", { asesora: 32 })).toEqual({ firma: "general" });
    expect(ic.envios().map((e) => e.auth)).toEqual(["Bearer tok-general@x.test"]);
    const avisos = (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
    expect(avisos).not.toContain("clave-de-persona-a");
  });

  it("si iComfly no deja enviar a su usuario (403), sale con la cuenta general", async () => {
    entorno({ ...GENERAL, ...SANDRA });
    const ic = icomfly({ enviar: { "tok-persona.a@x.test": 403 } });
    const { sendChatMessage } = await modulo();
    expect(await sendChatMessage("55", 7, "Hola", { asesora: 32 })).toEqual({ firma: "general" });
    expect(ic.envios().map((e) => e.auth)).toEqual(["Bearer tok-persona.a@x.test", "Bearer tok-general@x.test"]);
  });

  it("un rechazo del mensaje (ventana cerrada) no se reintenta con otra cuenta", async () => {
    entorno({ ...GENERAL, ...SANDRA });
    const ic = icomfly({ enviar: { "tok-persona.a@x.test": 409 } });
    const { sendChatMessage, VENTANA_CERRADA } = await modulo();
    await expect(sendChatMessage("55", 7, "Hola", { asesora: 32 })).rejects.toThrow(VENTANA_CERRADA);
    expect(ic.envios()).toHaveLength(1);
  });

  it("un corte de red a mitad del envío no se reintenta con la cuenta general: podría duplicarlo", async () => {
    entorno({ ...GENERAL, ...SANDRA });
    const ic = icomfly({ enviar: { "tok-persona.a@x.test": "red" } });
    const { sendChatMessage } = await modulo();
    await expect(sendChatMessage("55", 7, "Hola", { asesora: 32 })).rejects.toThrow();
    expect(ic.envios()).toHaveLength(1);
  });

  it("un audio o una imagen también salen con su usuario", async () => {
    entorno({ ...GENERAL, ...SANDRA });
    const ic = icomfly();
    const { sendChatMedia } = await modulo();
    const r = await sendChatMedia("55", 7, { data: new Blob(["x"]), filename: "a.mp3", mediaType: "audio" }, { asesora: 32 });
    expect(r).toEqual({ firma: "asesora" });
    expect(ic.envios()).toHaveLength(1);
    expect(ic.envios()[0].auth).toBe("Bearer tok-persona.a@x.test");
    expect(ic.envios()[0].cuerpo).toBeInstanceOf(FormData);
  });
});
