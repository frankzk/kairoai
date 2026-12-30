// Drive para el Publicador de Marketing: qué carpeta nombra un enlace, qué
// archivos sirven como anuncio, y la lectura con cuenta de servicio.
import { generateKeyPairSync, createVerify } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  carpetaDeEnlace,
  consultaDeCarpeta,
  creativoDe,
  creativosDeCarpeta,
  MAX_VIDEO_BYTES,
  palabrasDeBusqueda,
  proporcionDe,
  sinExtension,
  type ArchivoDrive,
} from "../lib/drive";
import {
  cuentaDeServicio,
  descargarTramo,
  DRIVE_ENV,
  DriveError,
  driveConfigurado,
  flujoDeArchivo,
  jwtDeCuenta,
  listarCreativos,
  listarSubcarpetas,
  miniaturaDe,
  olvidarTokenDrive,
  textoDeFalloDrive,
} from "../lib/drive-server";

const CARPETA = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";

describe("enlace de carpeta", () => {
  it("saca el id de los enlaces habituales y del id suelto", () => {
    expect(carpetaDeEnlace(`https://drive.google.com/drive/folders/${CARPETA}?usp=sharing`)).toBe(CARPETA);
    expect(carpetaDeEnlace(`https://drive.google.com/drive/u/2/folders/${CARPETA}`)).toBe(CARPETA);
    expect(carpetaDeEnlace(`https://drive.google.com/open?id=${CARPETA}`)).toBe(CARPETA);
    expect(carpetaDeEnlace(`  ${CARPETA}  `)).toBe(CARPETA);
  });

  it("rechaza lo que no es una carpeta de Drive", () => {
    expect(carpetaDeEnlace("")).toBeNull();
    expect(carpetaDeEnlace("https://example.com/drive/folders/" + CARPETA)).toBeNull();
    expect(carpetaDeEnlace(`https://drive.google.com/file/d/${CARPETA}/view`)).toBeNull();
    expect(carpetaDeEnlace("mi carpeta de videos")).toBeNull();
  });
});

describe("buscar en la carpeta", () => {
  it("parte el filtro en palabras como lo compara la pantalla, y lo acota", () => {
    expect(palabrasDeBusqueda("  Sugar   COMPLEX ")).toEqual(["sugar", "complex"]);
    expect(palabrasDeBusqueda("")).toEqual([]);
    expect(palabrasDeBusqueda(null)).toEqual([]);
    expect(palabrasDeBusqueda("a b c d e f g h")).toHaveLength(6);
    expect(palabrasDeBusqueda("x".repeat(200))[0]).toHaveLength(60);
  });

  it("sin filtro pide solo videos e imágenes de la carpeta", () => {
    expect(consultaDeCarpeta(CARPETA)).toBe(`'${CARPETA}' in parents and trashed = false and (mimeType contains 'video/' or mimeType contains 'image/')`);
    expect(consultaDeCarpeta(CARPETA, [], "imagen")).toBe(`'${CARPETA}' in parents and trashed = false and mimeType contains 'image/'`);
  });

  it("cada palabra del filtro es una condición sobre el nombre, con comillas escapadas", () => {
    expect(consultaDeCarpeta(CARPETA, ["sugar", "o'neil", "a\\b"])).toBe(
      `'${CARPETA}' in parents and trashed = false and (mimeType contains 'video/' or mimeType contains 'image/')` +
        ` and name contains 'sugar' and name contains 'o\\'neil' and name contains 'a\\\\b'`,
    );
  });
});

const archivo = (extra: Partial<ArchivoDrive>): ArchivoDrive => ({
  id: "f1",
  name: "FATBURN_1512_A 1.mp4",
  mimeType: "video/mp4",
  size: 20 * 1024 * 1024,
  md5: "abc",
  modifiedTime: "2026-12-15T10:00:00Z",
  width: 1080,
  height: 1920,
  durationMs: 24_000,
  webViewLink: null,
  ...extra,
});

describe("qué archivo sirve como anuncio", () => {
  it("un MP4 vertical está listo y trae su proporción", () => {
    expect(creativoDe(archivo({}))).toMatchObject({ tipo: "video", problemas: [], proporcion: "9:16" });
  });

  it("reconoce las proporciones de Meta con un margen pequeño", () => {
    expect(proporcionDe(1080, 1350)).toBe("4:5");
    expect(proporcionDe(1080, 1080)).toBe("1:1");
    expect(proporcionDe(1920, 1080)).toBe("16:9");
    expect(proporcionDe(1080, 1914)).toBe("9:16");
    expect(proporcionDe(1000, 1500)).toBe("otra");
    expect(proporcionDe(null, 1080)).toBeNull();
  });

  it("lo que no es video ni imagen no se lista", () => {
    expect(creativoDe(archivo({ mimeType: "application/vnd.google-apps.folder" }))).toBeNull();
    expect(creativoDe(archivo({ mimeType: "application/pdf" }))).toBeNull();
  });

  it("un video o imagen con problema se lista con el motivo", () => {
    expect(creativoDe(archivo({ mimeType: "video/x-matroska" }))?.problemas).toEqual(["Formato no admitido: usa MP4 o MOV."]);
    expect(creativoDe(archivo({ size: MAX_VIDEO_BYTES + 1 }))?.problemas[0]).toMatch(/máximo es 1024 MB/);
    expect(creativoDe(archivo({ durationMs: 400 }))?.problemas).toEqual(["El video dura menos de un segundo."]);
    expect(creativoDe(archivo({ mimeType: "image/webp", name: "a.webp", size: 500_000 }))?.problemas).toEqual(["Formato no admitido: usa JPG o PNG."]);
    expect(creativoDe(archivo({ mimeType: "image/jpeg", name: "a.jpg", size: 9 * 1024 * 1024 }))?.problemas).toEqual(["Pesa 9 MB; el máximo es 8 MB."]);
    expect(creativoDe(archivo({ size: null }))?.problemas).toEqual(["Drive no informa el tamaño del archivo."]);
  });

  it("ordena por nombre como los ve una persona", () => {
    const filas = ["v 10.mp4", "v 2.mp4", "v 1.mp4"].map((name, i) => ({ id: `f${i}`, name, mimeType: "video/mp4", size: "1000" }));
    expect(creativosDeCarpeta(filas).map((c) => c.name)).toEqual(["v 1.mp4", "v 2.mp4", "v 10.mp4"]);
  });

  it("propone el nombre del anuncio sin la extensión", () => {
    expect(sinExtension("FATBURN_1512_A 1.mp4")).toBe("FATBURN_1512_A 1");
    expect(sinExtension("v1.2 final.mov")).toBe("v1.2 final");
    expect(sinExtension("sin extension")).toBe("sin extension");
  });
});

// Clave de prueba generada aquí: nunca una real.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const CLAVE = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ENV = { [DRIVE_ENV]: JSON.stringify({ client_email: "kairo@proyecto.iam.gserviceaccount.com", private_key: CLAVE }) };

function respuestas(cola: Array<{ status?: number; json?: unknown; bytes?: Buffer; largo?: number }>) {
  const llamadas: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    llamadas.push({ url: String(url), init: init ?? {} });
    const r = cola.shift() ?? { status: 500, json: {} };
    return new Response(r.bytes ? new Uint8Array(r.bytes) : JSON.stringify(r.json ?? {}), {
      status: r.status ?? 200,
      headers: r.largo != null ? { "content-length": String(r.largo) } : undefined,
    });
  });
  return { fetcher: fetcher as unknown as typeof fetch, llamadas };
}
const TOKEN = { json: { access_token: "tok", expires_in: 3600 } };

beforeEach(() => olvidarTokenDrive());

describe("cuenta de servicio", () => {
  it("sin la variable queda pendiente de configurar, con el nombre de la variable", () => {
    expect(driveConfigurado({})).toEqual({ listo: false, correo: null, motivo: expect.stringContaining(DRIVE_ENV) });
    expect(() => cuentaDeServicio({ [DRIVE_ENV]: "no es json" })).toThrow(DriveError);
    expect(driveConfigurado(ENV)).toMatchObject({ listo: true, correo: "kairo@proyecto.iam.gserviceaccount.com" });
  });

  it("firma un JWT de solo lectura que Google puede verificar", () => {
    const jwt = jwtDeCuenta(cuentaDeServicio(ENV), 1_800_000_000_000);
    const [cabecera, cuerpo, firma] = jwt.split(".");
    expect(JSON.parse(Buffer.from(cuerpo, "base64url").toString())).toEqual({
      iss: "kairo@proyecto.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/drive.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    expect(createVerify("RSA-SHA256").update(`${cabecera}.${cuerpo}`).verify(publicKey, Buffer.from(firma, "base64url"))).toBe(true);
  });

  it("el mensaje de falta de acceso dice con qué correo compartir, y nunca la clave", () => {
    const texto = textoDeFalloDrive(new DriveError("sin_acceso", "kairo@proyecto.iam.gserviceaccount.com"));
    expect(texto).toContain("kairo@proyecto.iam.gserviceaccount.com");
    expect(texto).not.toContain("PRIVATE KEY");
  });
});

describe("leer la carpeta", () => {
  it("lista videos e imágenes y reutiliza el token", async () => {
    const { fetcher, llamadas } = respuestas([
      TOKEN,
      { json: { files: [{ id: "a", name: "uno.mp4", mimeType: "video/mp4", size: "1000" }, { id: "b", name: "notas.pdf", mimeType: "application/pdf" }] } },
      { json: { files: [] } },
    ]);
    const primera = await listarCreativos(CARPETA, { env: ENV, fetcher });
    await listarCreativos(CARPETA, { env: ENV, fetcher });
    expect(primera).toEqual({ creativos: [expect.objectContaining({ id: "a", tipo: "video" })], incompleta: false });
    expect(llamadas).toHaveLength(3); // un token, dos listados
    expect(new URL(llamadas[1].url).searchParams.get("q")).toBe(
      `'${CARPETA}' in parents and trashed = false and (mimeType contains 'video/' or mimeType contains 'image/')`,
    );
    expect(new URL(llamadas[1].url).searchParams.get("orderBy")).toBe("name");
    expect((llamadas[1].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(llamadas[1].url).not.toContain("tok");
  });

  it("el filtro, el tipo y el orden van a Drive, sobre la carpeta entera", async () => {
    const { fetcher, llamadas } = respuestas([TOKEN, { json: { files: [{ id: "s", name: "GC SUGAR COMPLEX 0209 (01).mp4", mimeType: "video/mp4", size: "1000" }] } }]);
    const r = await listarCreativos(CARPETA, { env: ENV, fetcher }, { palabras: ["sugar", "0209"], tipo: "video", orden: "reciente" });
    expect(r.creativos.map((c) => c.id)).toEqual(["s"]);
    const pedido = new URL(llamadas[1].url).searchParams;
    expect(pedido.get("q")).toBe(`'${CARPETA}' in parents and trashed = false and mimeType contains 'video/' and name contains 'sugar' and name contains '0209'`);
    expect(pedido.get("orderBy")).toBe("modifiedTime desc");
  });

  it("avisa que la carpeta sigue cuando Drive manda otra página después del tope", async () => {
    const pagina = (n: number) => ({ json: { files: [{ id: `f${n}`, name: `${n}.mp4`, mimeType: "video/mp4", size: "1000" }], nextPageToken: `p${n + 1}` } });
    const { fetcher, llamadas } = respuestas([TOKEN, pagina(1), pagina(2), pagina(3), pagina(4), pagina(5)]);
    const r = await listarCreativos(CARPETA, { env: ENV, fetcher });
    expect(r.incompleta).toBe(true);
    expect(r.creativos).toHaveLength(5);
    expect(llamadas).toHaveLength(6); // un token y cinco páginas: no sigue de largo
    expect(new URL(llamadas[2].url).searchParams.get("pageToken")).toBe("p2");
  });

  it("las subcarpetas del primer nivel, la más reciente primero", async () => {
    const { fetcher, llamadas } = respuestas([TOKEN, { json: { files: [{ id: "c1", name: "3012", modifiedTime: "2026-12-30T00:00:00Z" }, { name: "sin id" }] } }]);
    expect(await listarSubcarpetas(CARPETA, { env: ENV, fetcher })).toEqual({ subcarpetas: [{ id: "c1", nombre: "3012", modificada: "2026-12-30T00:00:00Z" }], incompleta: false });
    const pedido = new URL(llamadas[1].url).searchParams;
    expect(pedido.get("q")).toBe(`'${CARPETA}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`);
    expect(pedido.get("orderBy")).toBe("modifiedTime desc");
  });

  it("una carpeta sin compartir avisa con el correo de la cuenta", async () => {
    const { fetcher } = respuestas([TOKEN, { status: 404, json: { error: { code: 404 } } }]);
    await expect(listarCreativos(CARPETA, { env: ENV, fetcher })).rejects.toMatchObject({
      fallo: "no_existe",
      correo: "kairo@proyecto.iam.gserviceaccount.com",
    });
  });

  it("un 403 por cuota es un límite, no falta de acceso", async () => {
    const { fetcher } = respuestas([TOKEN, { status: 403, json: { error: { errors: [{ reason: "userRateLimitExceeded" }] } } }]);
    await expect(listarCreativos(CARPETA, { env: ENV, fetcher })).rejects.toMatchObject({ fallo: "limite" });
  });

  it("una clave que Google rechaza se informa como clave inválida", async () => {
    const { fetcher } = respuestas([{ status: 400, json: { error: "invalid_grant" } }]);
    await expect(listarCreativos(CARPETA, { env: ENV, fetcher })).rejects.toMatchObject({ fallo: "clave_invalida" });
  });
});

describe("descargar por tramos", () => {
  it("pide solo el rango y devuelve exactamente esos bytes", async () => {
    const { fetcher, llamadas } = respuestas([TOKEN, { status: 206, bytes: Buffer.from("cdef") }]);
    const tramo = await descargarTramo("f1", 2, 6, { env: ENV, fetcher });
    expect(tramo.toString()).toBe("cdef");
    expect((llamadas[1].init.headers as Record<string, string>).Range).toBe("bytes=2-5");
    expect(llamadas[1].url).toContain("alt=media");
  });

  it("si Drive ignora el rango y manda el archivo entero, corta sin leerlo", async () => {
    const entero = Buffer.alloc(1000, 1);
    const { fetcher } = respuestas([TOKEN, { status: 200, bytes: entero, largo: 1000 }]);
    await expect(descargarTramo("f1", 2, 6, { env: ENV, fetcher })).rejects.toMatchObject({ fallo: "temporal" });
  });

  it("un 200 sirve solo cuando lo pedido era el archivo entero (una imagen)", async () => {
    const { fetcher } = respuestas([TOKEN, { status: 200, bytes: Buffer.from("foto"), largo: 4 }]);
    expect((await descargarTramo("f1", 0, 4, { env: ENV, fetcher })).toString()).toBe("foto");
  });

  it("un tramo incompleto es un fallo, no un video cortado", async () => {
    const { fetcher } = respuestas([TOKEN, { status: 206, bytes: Buffer.from("cd") }]);
    await expect(descargarTramo("f1", 2, 6, { env: ENV, fetcher })).rejects.toMatchObject({ fallo: "temporal" });
  });
});

describe("miniatura y reproducción", () => {
  it("pide la miniatura a Google con credenciales y al ancho de la cuadrícula", async () => {
    const { fetcher, llamadas } = respuestas([
      TOKEN,
      { json: { thumbnailLink: "https://lh3.googleusercontent.com/drive-storage/abc=s220", mimeType: "video/mp4" } },
      { bytes: Buffer.from("jpeg") },
    ]);
    const mini = await miniaturaDe("f1", { env: ENV, fetcher });
    expect(mini?.bytes.toString()).toBe("jpeg");
    expect(llamadas[2].url).toBe("https://lh3.googleusercontent.com/drive-storage/abc=s480");
    expect((llamadas[2].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("nunca manda el token a un sitio que no sea de Google", async () => {
    const { fetcher, llamadas } = respuestas([TOKEN, { json: { thumbnailLink: "https://ejemplo.com/x=s220", mimeType: "video/mp4" } }]);
    expect(await miniaturaDe("f1", { env: ENV, fetcher })).toBeNull();
    expect(llamadas).toHaveLength(2);
  });

  it("sin miniatura todavía, o si no es video ni imagen, devuelve null", async () => {
    const sin = respuestas([TOKEN, { json: { mimeType: "video/mp4" } }]);
    expect(await miniaturaDe("f1", { env: ENV, fetcher: sin.fetcher })).toBeNull();
    olvidarTokenDrive();
    const pdf = respuestas([TOKEN, { json: { thumbnailLink: "https://lh3.googleusercontent.com/a=s220", mimeType: "application/pdf" } }]);
    expect(await miniaturaDe("f1", { env: ENV, fetcher: pdf.fetcher })).toBeNull();
  });

  it("reenvía el rango que pide el reproductor y descarta uno mal formado", async () => {
    const a = respuestas([TOKEN, { status: 206, bytes: Buffer.from("xy") }]);
    await flujoDeArchivo("f1", "bytes=100-199", { env: ENV, fetcher: a.fetcher });
    expect((a.llamadas[1].init.headers as Record<string, string>).Range).toBe("bytes=100-199");
    olvidarTokenDrive();
    const b = respuestas([TOKEN, { status: 206, bytes: Buffer.from("xy") }]);
    await flujoDeArchivo("f1", "bytes=0-10, 20-30\r\nX: y", { env: ENV, fetcher: b.fetcher });
    expect((b.llamadas[1].init.headers as Record<string, string>).Range).toBe("bytes=0-");
  });
});
