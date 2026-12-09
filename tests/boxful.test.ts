// Lectura de liquidaciones de Boxful (Honduras) con la cuenta de la tienda.
//
// POR QUE ESTE TEST EXISTE: el diagnóstico devuelve la forma de las
// respuestas de Boxful para armar la importación automática. No puede soltar
// el token, la contraseña ni datos de clientes.
import { describe, expect, it } from "vitest";
import {
  BoxfulApiError,
  boxfulConfig,
  boxfulLogin,
  boxfulSettlements,
  faltanEnvBoxful,
  formaDe,
  tokenDeLogin,
} from "../lib/boxful";

const env = { BOXFUL_HN_EMAIL: " equipo@ejemplo.com ", BOXFUL_HN_PASSWORD: "x" };

describe("variables de Boxful", () => {
  it("Honduras y Costa Rica, cada una con sus variables; El Salvador no", () => {
    expect(boxfulConfig("mireva-hn", env)).toEqual({ email: "equipo@ejemplo.com", password: "x" });
    // Costa Rica nunca usa las de Honduras.
    expect(boxfulConfig("mireva-cr", env)).toBeNull();
    expect(boxfulConfig("mireva-cr", { BOXFUL_CR_EMAIL: "cr@ejemplo.com", BOXFUL_CR_PASSWORD: "y" })).toEqual({
      email: "cr@ejemplo.com",
      password: "y",
    });
    expect(faltanEnvBoxful("mireva-cr", env)).toEqual(["BOXFUL_CR_EMAIL", "BOXFUL_CR_PASSWORD"]);
    expect(boxfulConfig("mireva-sv", env)).toBeNull();
    expect(faltanEnvBoxful("mireva-sv", env)).toEqual([]);
    expect(boxfulConfig("mireva-hn", {})).toBeNull();
    expect(faltanEnvBoxful("mireva-hn", { BOXFUL_HN_EMAIL: "a@b.c" })).toEqual(["BOXFUL_HN_PASSWORD"]);
  });
});

describe("inicio de sesión", () => {
  it("toma el token suelto o dentro de data", () => {
    expect(tokenDeLogin({ accessToken: "abcdefghijkl" })).toBe("abcdefghijkl");
    expect(tokenDeLogin({ data: { accessToken: "abcdefghijkl" } })).toBe("abcdefghijkl");
    expect(tokenDeLogin({ status: "success" })).toBeNull();
  });

  it("manda correo y contraseña a /auth/client con el encabezado de la página", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ accessToken: "token-de-prueba-123" }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await boxfulLogin({ email: "a@b.c", password: "p" }, fetcher);
    expect(out.token).toBe("token-de-prueba-123");
    expect(seen!.url).toBe("https://api-web.goboxful.com/auth/client");
    expect(JSON.parse(String(seen!.init.body))).toEqual({ email: "a@b.c", password: "p" });
    expect((seen!.init.headers as Record<string, string>)["x-frontend-source"]).toBe("Boxful-FE-Platform-2024");
  });

  it("sin token dice que puede estar pidiendo un código", async () => {
    const fetcher = (async () => new Response(JSON.stringify({ status: "otp" }), { status: 200 })) as unknown as typeof fetch;
    await expect(boxfulLogin({ email: "a@b.c", password: "p" }, fetcher)).rejects.toThrow(/código de verificación/);
  });

  it("un rechazo dice el estado y el mensaje de Boxful, no el cuerpo", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ message: "Unauthorized", statusCode: 401, email: "a@b.c" }), { status: 401 })) as unknown as typeof fetch;
    const err = await boxfulLogin({ email: "a@b.c", password: "p" }, fetcher).catch((e) => e);
    expect(err).toBeInstanceOf(BoxfulApiError);
    expect(err.message).toBe("Boxful respondió 401: Unauthorized");
    expect(err.status).toBe(401);
  });
});

describe("liquidaciones", () => {
  it("lee la lista con el token y el rango", async () => {
    let url = "";
    let auth = "";
    const fetcher = (async (u: string, init: RequestInit) => {
      url = u;
      auth = (init.headers as Record<string, string>).Authorization;
      return new Response(JSON.stringify({ status: "success", settlements: [{ a: 1 }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const list = await boxfulSettlements("tok-123456789", new Date("2026-11-01T05:00:00Z"), new Date("2026-12-01T04:59:00Z"), fetcher);
    expect(list).toEqual([{ a: 1 }]);
    expect(url).toBe(
      "https://api-web.goboxful.com/settlement/client?begin=2026-11-01T05%3A00%3A00.000Z&end=2026-12-01T04%3A59%3A00.000Z&search=",
    );
    expect(auth).toBe("Bearer tok-123456789");
  });
});

describe("forma de una respuesta", () => {
  it("muestra campos y tipos, fechas y estados; nunca datos de clientes ni tokens", () => {
    const forma = formaDe({
      _id: "6aed0ff686518d7e14f76f05",
      confirmationNumber: "2352476-2353166",
      createdAt: "2026-11-05T15:00:00.000Z",
      paid: 93919.79,
      status: "paid",
      accessToken: "secreto-largo-123",
      shipments: [{ firstName: "Jose", phone: "99915700", amount: 3339, courier: "Forza" }],
    }) as Record<string, any>;
    expect(forma._id).toBe("texto(24)");
    expect(forma.confirmationNumber).toBe("2352476-2353166");
    expect(forma.createdAt).toBe("2026-11-05T15:00:00.000Z");
    expect(forma.paid).toBe(93919.79);
    expect(forma.status).toBe("paid");
    expect(forma.accessToken).toBe("(oculto)");
    expect(forma.shipments.lista).toBe(1);
    expect(forma.shipments.primero).toMatchObject({ firstName: "texto(4)", phone: "texto(8)", courier: "Forza" });
    // Montos dentro de cada envío: solo el tipo.
    expect(forma.shipments.primero.amount).toBe("número");
  });
});
