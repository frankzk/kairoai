import { NextRequest, NextResponse } from "next/server";
import { getDB } from "@/lib/db";
import { readCharlieSettings } from "@/lib/marketing-charlie-settings";
import { metaAccountIds } from "@/lib/marketing-sources";
import { MARKETING_NO_ACCESS, marketingAccess } from "@/lib/marketing-access";
import { metaAuthHeaders, metaConfigFor } from "@/lib/marketing-meta-config";
import { marketingStoreInfo } from "@/lib/marketing-stores";
import { dateTime, marketingDate } from "@/lib/marketing-dates";
import { getMarketingData } from "@/lib/marketing-data";
import { isMissingColumn } from "@/lib/marketing-inventory-db";
import { presetPeriod } from "@/lib/marketing-dates";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
// Marketing permission and the requested store (Costa Rica or Honduras).
const access = marketingAccess;
export async function GET(req: NextRequest) {
  const allowed = access(req);
  if (!allowed)
    return reply({ error: MARKETING_NO_ACCESS }, 403);
  try {
    return reply(
      await readCharlieSettings(allowed.store.id, allowed.store.code),
    );
  } catch {
    return reply({ error: "No se pudo cargar la configuración Charlie." }, 503);
  }
}
export async function PATCH(req: NextRequest) {
  const allowed = access(req);
  if (!allowed || (allowed.actor.permisos as string[]).includes("solo_lectura"))
    return reply(
      { error: "No tienes permiso para cambiar esta configuración." },
      403,
    );
  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 16000)
      return reply({ error: "Solicitud demasiado grande." }, 413);
    body = JSON.parse(raw);
    if (!body || Array.isArray(body) || typeof body !== "object")
      throw new Error();
  } catch {
    return reply({ error: "Solicitud inválida." }, 400);
  }
  const audit = {
    store_id: allowed.store.id,
    updated_by: `${allowed.actor.id}:${allowed.actor.nombre}`.slice(0, 200),
    updated_at: new Date().toISOString(),
  };
  try {
    if (body.kind === "config") {
      const rate = body.crc_per_usd,
        date = body.rate_date,
        heroes = body.hero_product_keys;
      if (
        !(
          (rate === null && date === null) ||
          (typeof rate === "number" &&
            Number.isFinite(rate) &&
            rate > 0 &&
            rate <= 100000 &&
            typeof date === "string" &&
            Number.isFinite(dateTime(date)) &&
            date <= marketingDate())
        ) ||
        !Array.isArray(heroes) ||
        heroes.length > 100 ||
        heroes.some((key) => typeof key !== "string" || key.length > 300)
      )
        return reply(
          { error: "Revisa la tasa, la fecha y los productos de la oferta." },
          400,
        );
      if (heroes.length) {
        const snapshot = await getMarketingData(
          allowed.store,
          presetPeriod("today"),
        );
        if (
          heroes.some(
            (key) => !snapshot.catalog.some((product) => product.key === key),
          )
        )
          return reply(
            {
              error:
                `La oferta contiene un producto fuera del catálogo de ${marketingStoreInfo(allowed.store.code).country}.`,
            },
            400,
          );
      }
      const result = await getDB()
        .from("marketing_charlie_config")
        .upsert(
          {
            ...audit,
            crc_per_usd: rate,
            rate_date: date,
            hero_product_keys: Array.from(new Set(heroes)),
          },
          { onConflict: "store_id" },
        );
      if (result.error) throw new Error();
    } else if (
      body.kind === "pen" ||
      body.kind === "crc" ||
      body.kind === "hnl"
    ) {
      // Only the exchange rate (Estado de las cuentas, M11): the offer and the
      // other currency stay as they are. Both null = back to the official rate
      // (HNL has none: null = sin tipo de cambio).
      // Each store converts its own currency: CRC and PEN in Costa Rica, HNL
      // in Honduras. The store's currency goes in crc_per_usd/rate_date of
      // its own row (marketing_charlie_config is keyed by store_id), so
      // Honduras needs no new column.
      // El Salvador (USD) no convierte nada: no acepta ninguna tasa.
      const storeCurrency = marketingStoreInfo(allowed.store.code).currency;
      const own =
        storeCurrency === "HNL"
          ? ["hnl"]
          : storeCurrency === "USD"
            ? []
            : ["crc", "pen"];
      if (!own.includes(String(body.kind)))
        return reply({ error: "Esta tienda no usa esa moneda." }, 400);
      const pen = body.kind === "pen";
      const hnl = body.kind === "hnl";
      const rate = pen
          ? body.pen_per_usd
          : hnl
            ? body.hnl_per_usd
            : body.crc_per_usd,
        date = pen ? body.pen_rate_date : body.rate_date;
      const max = pen ? 100 : hnl ? 1000 : 100000;
      if (
        !(
          (rate === null && date === null) ||
          (typeof rate === "number" &&
            Number.isFinite(rate) &&
            rate > 0 &&
            rate < max &&
            typeof date === "string" &&
            Number.isFinite(dateTime(date)) &&
            date <= marketingDate())
        )
      )
        return reply({ error: "Revisa la tasa y la fecha." }, 400);
      const result = await getDB()
        .from("marketing_charlie_config")
        .upsert(
          pen
            ? { ...audit, pen_per_usd: rate, pen_rate_date: date }
            : { ...audit, crc_per_usd: rate, rate_date: date },
          { onConflict: "store_id" },
        );
      if (result.error && pen && isMissingColumn(result.error))
        return reply({ error: "Pendiente: aplicar migración." }, 503);
      if (result.error) throw new Error();
    } else if (body.kind === "role") {
      const account = body.account_id,
        adset = body.adset_id,
        role = body.role;
      if (
        typeof account !== "string" ||
        !metaAccountIds(process.env, allowed.store.code).includes(account) ||
        typeof adset !== "string" ||
        !/^\d{1,40}$/.test(adset) ||
        !["auto", "control", "testing", "other"].includes(String(role))
      )
        return reply({ error: "Cuenta, conjunto o rol inválido." }, 400);
      // The store's own Meta token, in the header (never in the URL).
      const meta = metaConfigFor(allowed.store.code, process.env);
      const url = new URL(
        `https://graph.facebook.com/${meta.version}/${adset}`,
      );
      url.searchParams.set("fields", "id,account_id");
      const response = await fetch(url, {
        headers: metaAuthHeaders(meta),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      const record = await response.json();
      if (record.id !== adset || record.account_id !== account)
        return reply({ error: "El conjunto no pertenece a esa cuenta." }, 400);
      const result =
        role === "auto"
          ? await getDB()
              .from("marketing_adset_roles")
              .delete()
              .eq("store_id", allowed.store.id)
              .eq("account_id", account)
              .eq("adset_id", adset)
          : await getDB()
              .from("marketing_adset_roles")
              .upsert(
                { ...audit, account_id: account, adset_id: adset, role },
                { onConflict: "store_id,account_id,adset_id" },
              );
      if (result.error) throw new Error();
    } else return reply({ error: "Tipo de ajuste inválido." }, 400);
    return reply({ saved: true });
  } catch {
    return reply(
      { error: "No se pudo guardar. El ajuste anterior se conserva." },
      503,
    );
  }
}
