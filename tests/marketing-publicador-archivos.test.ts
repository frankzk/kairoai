// Publicador: las dos rutas que sirven archivos de Drive desde el dominio de Kairo.
//
// POR QUE ESTE TEST EXISTE: a la cuenta de servicio le puede compartir archivos
// cualquiera que conozca su correo (Drive no pide aceptar). Si estas rutas
// sirvieran lo que sea que haya en Drive, un SVG con código abierto desde un
// enlace correría con la sesión de quien publica. Solo salen los formatos de
// un creativo, y con una política que no deja ejecutar nada.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  identity: null as null | { id: number; nombre: string; permisos: string[]; tiendas: string[] },
  drive: { flujoDeArchivo: vi.fn(), miniaturaDe: vi.fn() },
}));
vi.mock("@/lib/identidad", () => ({ identidadActual: () => mocks.identity }));
vi.mock("@/lib/stores", () => ({
  getRequiredStoreFromSearchParams: (params: URLSearchParams) => (params.get("store") === "mireva-cr" ? { id: 1, code: "mireva-cr" } : null),
}));
vi.mock("@/lib/drive-server", async (original) => ({ ...(await original<typeof import("../lib/drive-server")>()), ...mocks.drive }));

import { GET as video } from "@/app/api/marketing/publicador/video/route";
import { GET as miniatura } from "@/app/api/marketing/publicador/miniatura/route";

const ARCHIVO = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const pedir = (ruta: string, cabeceras: Record<string, string> = {}) =>
  new NextRequest(`http://x/api/marketing/publicador/${ruta}?store=mireva-cr&archivo=${ARCHIVO}`, { headers: cabeceras });
const deDrive = (tipo: string, status = 206) => {
  const cancel = vi.fn(async () => undefined);
  const respuesta = new Response(new Uint8Array([1, 2, 3]), { status, headers: { "content-type": tipo, "content-range": "bytes 0-2/3", "content-length": "3" } });
  Object.defineProperty(respuesta, "body", { value: { cancel } });
  return { respuesta, cancel };
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity = { id: 5, nombre: "Persona A", permisos: ["marketing", "marketing_publicar"], tiendas: ["mireva-cr"] };
});

describe("reproducir un archivo de Drive", () => {
  it("sirve un video con el rango que pidió el reproductor y sin dejar ejecutar nada", async () => {
    mocks.drive.flujoDeArchivo.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-2/3" } }));
    const res = await video(pedir("video", { range: "bytes=0-2" }));
    expect(res.status).toBe(206);
    expect(mocks.drive.flujoDeArchivo).toHaveBeenCalledWith(ARCHIVO, "bytes=0-2");
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("content-range")).toBe("bytes 0-2/3");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("no sirve un SVG, un HTML ni ningún otro tipo, aunque Drive diga que es imagen", async () => {
    for (const tipo of ["image/svg+xml", "text/html", "image/svg+xml; charset=utf-8", "application/pdf", "video/x-matroska", ""]) {
      const { respuesta, cancel } = deDrive(tipo);
      mocks.drive.flujoDeArchivo.mockResolvedValue(respuesta);
      const res = await video(pedir("video"));
      expect(res.status).toBe(415);
      expect(await res.text()).toBe("");
      expect(cancel).toHaveBeenCalled();
    }
  });

  it("sin el permiso de publicar no se pide nada a Drive", async () => {
    mocks.identity = { id: 5, nombre: "Persona A", permisos: ["marketing"], tiendas: ["mireva-cr"] };
    expect((await video(pedir("video"))).status).toBe(403);
    expect((await miniatura(pedir("miniatura"))).status).toBe(403);
    expect(mocks.drive.flujoDeArchivo).not.toHaveBeenCalled();
    expect(mocks.drive.miniaturaDe).not.toHaveBeenCalled();
  });
});

describe("miniatura", () => {
  it("sirve la imagen que generó Drive", async () => {
    mocks.drive.miniaturaDe.mockResolvedValue({ bytes: Buffer.from("jpeg"), tipo: "image/jpeg" });
    const res = await miniatura(pedir("miniatura"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("una miniatura que no es una imagen de mapa de bits no se sirve", async () => {
    mocks.drive.miniaturaDe.mockResolvedValue({ bytes: Buffer.from("<svg/>"), tipo: "image/svg+xml" });
    expect((await miniatura(pedir("miniatura"))).status).toBe(404);
  });
});
