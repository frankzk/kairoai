// Imágenes y videos desde el chat de Kairo (pedido de Leny, 07/12/2026).
//
// POR QUE ESTE TEST EXISTE: el chat de Leads solo mandaba texto y notas de voz;
// para mandar una foto o un video del producto había que irse a iComfly. Salen
// por la misma ruta que el audio, con tope de 4 MB (Vercel corta en 4,5 MB).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADJUNTO_MAX_BYTES,
  errorDeAdjunto,
  etiquetaDeAdjunto,
  extensionDeAdjunto,
  medidasAchicadas,
  planDeAdjunto,
  tipoDeAdjunto,
} from "@/lib/chat-adjuntos";
import { reglaDe } from "@/lib/permisos";

describe("adjuntos del chat", () => {
  it("reconoce los formatos que WhatsApp acepta", () => {
    expect(tipoDeAdjunto("image/jpeg")).toBe("image");
    expect(tipoDeAdjunto("image/png")).toBe("image");
    expect(tipoDeAdjunto("video/mp4")).toBe("video");
    expect(tipoDeAdjunto("video/3gpp")).toBe("video");
    expect(tipoDeAdjunto("video/quicktime")).toBeNull();
    expect(tipoDeAdjunto("audio/mp4")).toBeNull();
    expect(extensionDeAdjunto("image/jpeg")).toBe("jpg");
    expect(extensionDeAdjunto("video/mp4; codecs=avc1")).toBe("mp4");
  });

  it("una imagen pesada o en WEBP se achica; una liviana va tal cual", () => {
    expect(planDeAdjunto({ type: "image/jpeg", size: 300_000 })).toBe("enviar");
    expect(planDeAdjunto({ type: "image/jpeg", size: ADJUNTO_MAX_BYTES + 1 })).toBe("achicar");
    expect(planDeAdjunto({ type: "image/webp", size: 10_000 })).toBe("achicar");
    expect(planDeAdjunto({ type: "image/heic", size: 10_000 })).toEqual({
      error: "Formato de imagen no admitido. Usa JPG o PNG.",
    });
  });

  it("un video de más de 4 MB o en .MOV no sale, y se dice por qué", () => {
    expect(planDeAdjunto({ type: "video/mp4", size: 3_000_000 })).toBe("enviar");
    expect(planDeAdjunto({ type: "video/mp4", size: ADJUNTO_MAX_BYTES + 1 })).toEqual({
      error: "El video pesa más de 4 MB. Manda uno más corto (unos 20 segundos) o más liviano.",
    });
    expect(planDeAdjunto({ type: "video/quicktime", size: 1000 })).toEqual({
      error: "WhatsApp no acepta videos .MOV. Expórtalo como MP4 e inténtalo de nuevo.",
    });
    expect(planDeAdjunto({ type: "application/pdf", size: 1000 })).toEqual({
      error: "Solo se pueden enviar imágenes (JPG, PNG) o videos (MP4).",
    });
    expect(planDeAdjunto({ type: "image/png", size: 0 })).toEqual({ error: "El archivo está vacío." });
  });

  it("el servidor rechaza lo que no esté listo para enviar", () => {
    expect(errorDeAdjunto({ type: "image/png", size: 1000 })).toBeNull();
    expect(errorDeAdjunto({ type: "image/png", size: ADJUNTO_MAX_BYTES + 1 })).toBe("La imagen pesa más de 4 MB.");
    expect(errorDeAdjunto({ type: "image/webp", size: 1000 })).toBe("La imagen pesa más de 4 MB.");
  });

  it("achica al lado mayor de 2048 px sin agrandar", () => {
    expect(medidasAchicadas(4000, 3000)).toEqual({ ancho: 2048, alto: 1536 });
    expect(medidasAchicadas(1080, 1920)).toEqual({ ancho: 1080, alto: 1920 });
    expect(medidasAchicadas(3000, 6000)).toEqual({ ancho: 1024, alto: 2048 });
  });

  it("deja en el historial qué se mandó", () => {
    expect(etiquetaDeAdjunto("image")).toBe("📷 Imagen");
    expect(etiquetaDeAdjunto("video", "  Así se usa  ")).toBe("🎬 Video: Así se usa");
  });

  it("enviar un archivo pide el mismo permiso que enviar texto", () => {
    expect(reglaDe("/api/leads/123/send/media", "POST")).toEqual(reglaDe("/api/leads/123/send", "POST"));
    expect(reglaDe("/api/leads/123/send/media", "POST")).not.toBeNull();
  });
});

describe("sendChatMedia con imagen y video", () => {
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

  it("manda mediaType image con el pie como message", async () => {
    let form: FormData | null = null;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      form = init.body as FormData;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });
    const { sendChatMedia } = await import("@/lib/icomfly-chat");
    const imagen = new Blob([new Uint8Array([1, 2])], { type: "image/jpeg" });
    await sendChatMedia("c1", 71, { data: imagen, filename: "imagen_1.jpg", mediaType: "image", message: "Mira" });
    expect(form!.get("mediaType")).toBe("image");
    expect(form!.get("message")).toBe("Mira");
    expect((form!.get("media") as File).name).toBe("imagen_1.jpg");
  });

  it("el rechazo de WhatsApp dice qué no salió", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: false, error: "Número bloqueado por WhatsApp" }), { status: 200 }));
    const { sendChatMedia } = await import("@/lib/icomfly-chat");
    const video = new Blob([new Uint8Array([1])], { type: "video/mp4" });
    await expect(sendChatMedia("c1", 71, { data: video, filename: "v.mp4", mediaType: "video" })).rejects.toThrow(
      "iComfly no envió el video: Número bloqueado por WhatsApp",
    );
  });

  // Lo que respondió iComfly el 07/12/2026 al mandar una imagen fuera de las 24 horas.
  const VENTANA = JSON.stringify({
    success: false,
    code: "window_closed",
    windowState: "expired",
    message: "Ventana de 24h cerrada: pasaron más de 24 horas desde el último mensaje del cliente. Reábrela con una plantilla aprobada.",
  });

  it("la ventana de 24 horas cerrada se explica en claro, no como JSON", async () => {
    vi.stubGlobal("fetch", async () => new Response(VENTANA, { status: 409 }));
    const { sendChatMedia, sendChatMessage, VENTANA_CERRADA } = await import("@/lib/icomfly-chat");
    const imagen = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    await expect(sendChatMedia("c1", 71, { data: imagen, filename: "i.jpg", mediaType: "image" })).rejects.toThrow(VENTANA_CERRADA);
    await expect(sendChatMessage("c1", 71, "Hola")).rejects.toThrow(VENTANA_CERRADA);
    // También si llega como 200 con success:false.
    vi.stubGlobal("fetch", async () => new Response(VENTANA, { status: 200 }));
    await expect(sendChatMedia("c1", 71, { data: imagen, filename: "i.jpg", mediaType: "image" })).rejects.toThrow(VENTANA_CERRADA);
  });

  it("otros rechazos muestran el mensaje de iComfly, no el JSON", async () => {
    const { motivoDeRechazo } = await import("@/lib/icomfly-chat");
    expect(motivoDeRechazo(400, JSON.stringify({ success: false, message: "Archivo no válido" }))).toBe("Archivo no válido");
    expect(motivoDeRechazo(502, "")).toBe("iComfly respondió 502.");
    expect(motivoDeRechazo(500, "boom")).toBe("iComfly respondió 500: boom");
  });
});
