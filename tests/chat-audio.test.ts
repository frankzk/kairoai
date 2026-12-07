import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_MAX_BYTES,
  duracionDeAudio,
  elegirMimeGrabacion,
  errorDeAudio,
  etiquetaNotaDeVoz,
  extensionDeAudio,
  mimeBase,
} from "@/lib/chat-audio";
import { reglaDe } from "@/lib/permisos";

describe("notas de voz del chat", () => {
  it("elige el formato en el orden del panel de iComfly: mp4, ogg, webm", () => {
    expect(elegirMimeGrabacion(() => true)).toBe("audio/mp4");
    expect(elegirMimeGrabacion((m) => m !== "audio/mp4")).toBe("audio/ogg");
    expect(elegirMimeGrabacion((m) => m === "audio/webm")).toBe("audio/webm");
    expect(elegirMimeGrabacion(() => false)).toBeNull();
    // Un navegador que lanza en un formato sigue con el siguiente.
    expect(
      elegirMimeGrabacion((m) => {
        if (m === "audio/mp4") throw new Error("no");
        return m === "audio/webm";
      }),
    ).toBe("audio/webm");
  });

  it("la extensión sale del tipo, con o sin códec", () => {
    expect(mimeBase("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(extensionDeAudio("audio/webm;codecs=opus")).toBe("webm");
    expect(extensionDeAudio("audio/mp4")).toBe("m4a");
    expect(extensionDeAudio("audio/ogg; codecs=opus")).toBe("ogg");
    expect(extensionDeAudio("video/mp4")).toBeNull();
    expect(extensionDeAudio("")).toBeNull();
  });

  it("no deja pasar lo que no es audio, lo vacío ni lo que excede el tope", () => {
    expect(errorDeAudio({ type: "audio/mp4", size: 50_000 })).toBeNull();
    expect(errorDeAudio({ type: "image/png", size: 50_000 })).toBe("Formato de audio no admitido.");
    expect(errorDeAudio({ type: "audio/mp4", size: 0 })).toBe("El audio está vacío.");
    expect(errorDeAudio({ type: "audio/mp4", size: AUDIO_MAX_BYTES + 1 })).toContain("muy largo");
  });

  it("muestra la duración como el reloj de WhatsApp", () => {
    expect(duracionDeAudio(0)).toBe("0:00");
    expect(duracionDeAudio(7)).toBe("0:07");
    expect(duracionDeAudio(83)).toBe("1:23");
    expect(duracionDeAudio(Number.NaN)).toBe("0:00");
    expect(etiquetaNotaDeVoz(83)).toBe("Nota de voz (1:23)");
  });

  it("enviar audio pide el mismo permiso que enviar texto", () => {
    expect(reglaDe("/api/leads/123/send/audio", "POST")).toEqual(reglaDe("/api/leads/123/send", "POST"));
    expect(reglaDe("/api/leads/123/send/audio", "POST")).not.toBeNull();
  });
});

describe("sendChatMedia: el mismo POST del panel de iComfly, en multipart", () => {
  const env = { ...process.env };
  beforeEach(() => {
    vi.resetModules();
    delete process.env.ICOMFLY_EMAIL;
    delete process.env.ICOMFLY_PASSWORD;
    process.env.ICOMFLY_TOKEN = "tok";
  });
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
  });

  const audio = () => new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mp4" });

  it("manda message, media y mediaType a …/send con la tienda activa", async () => {
    const llamadas: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      llamadas.push({ url, init });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });
    const { sendChatMedia } = await import("@/lib/icomfly-chat");
    await sendChatMedia("conv 9", 71, { data: audio(), filename: "audio_1.m4a", mediaType: "audio" });
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].url).toMatch(/\/chat\/conversations\/conv%209\/send$/);
    const headers = llamadas[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok");
    expect(headers["X-Active-Store-Ids"]).toBe("71");
    // Sin Content-Type propio: el multipart lleva su boundary.
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain("content-type");
    const form = llamadas[0].init.body as FormData;
    expect(form.get("message")).toBe("");
    expect(form.get("mediaType")).toBe("audio");
    const media = form.get("media") as File;
    expect(media.name).toBe("audio_1.m4a");
    expect(media.size).toBe(3);
  });

  it("un 200 con success:false es un error, con el motivo de iComfly", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: false, error: "Número bloqueado por WhatsApp" }), { status: 200 }));
    const { sendChatMedia } = await import("@/lib/icomfly-chat");
    await expect(sendChatMedia("c1", 71, { data: audio(), filename: "a.m4a", mediaType: "audio" })).rejects.toThrow(
      "iComfly no envió el audio: Número bloqueado por WhatsApp",
    );
  });

  it("un error HTTP no se da por enviado, y un audio vacío ni sale", async () => {
    const fetchMock = vi.fn(async () => new Response("boom", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const { sendChatMedia } = await import("@/lib/icomfly-chat");
    await expect(sendChatMedia("c1", 71, { data: audio(), filename: "a.m4a", mediaType: "audio" })).rejects.toThrow("iComfly respondió 500: boom");
    fetchMock.mockClear();
    await expect(sendChatMedia("c1", 71, { data: new Blob([]), filename: "a.m4a", mediaType: "audio" })).rejects.toThrow("vacio");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
