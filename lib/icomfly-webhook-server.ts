// Lado servidor de los avisos de iComfly (ver lib/icomfly-webhook.ts).
import { getDB } from "./db";
import { runLeadsSync } from "./leads-sync";
import { runLeadAssignment } from "./leads-assignment-server";
import { ejecutarPasada, VENTANA_PASADA_MS, type ResultadoPasada, type TurnoPasada } from "./icomfly-webhook";

const claveTurno = (storeId: number) => `icomfly_webhook:${storeId}`;

/**
 * Anota el aviso (lead_webhook_events: tienda + id unico). "repetido" si
 * iComfly lo esta reintentando. Si la tabla falla, se procesa igual: perder la
 * anotacion no puede dejar a un lead sin entrar.
 */
export async function registrarAviso(storeId: number, topic: string, webhookId: string): Promise<"nuevo" | "repetido"> {
  const { error } = await getDB().from("lead_webhook_events").insert({ store_id: storeId, topic, webhook_id: webhookId });
  if (!error) return "nuevo";
  if (String((error as { code?: string }).code) === "23505") return "repetido";
  console.warn(`[icomfly-webhook] no se pudo anotar el aviso: ${error.message}`);
  return "nuevo";
}

export async function anotarErrorDeAviso(storeId: number, webhookId: string, mensaje: string): Promise<void> {
  await getDB()
    .from("lead_webhook_events")
    .update({ error: mensaje.slice(0, 500) })
    .eq("store_id", storeId)
    .eq("webhook_id", webhookId);
}

/** Los avisos solo sirven para depurar: se guardan 7 dias. */
export async function limpiarAvisosViejos(): Promise<void> {
  const limite = new Date(Date.now() - 7 * 86_400_000).toISOString();
  await getDB().from("lead_webhook_events").delete().lt("created_at", limite);
}

/**
 * Turno de la pasada rapida de una tienda. Un UPDATE condicional sobre
 * lead_sync_state: solo una instancia lo gana por ventana, aunque lleguen
 * veinte avisos a la vez.
 */
export async function tomarTurnoPasada(storeId: number, ahora = Date.now()): Promise<TurnoPasada> {
  const db = getDB();
  const key = claveTurno(storeId);
  // La fila existe siempre con una marca (nunca null), para que el filtro `lt` alcance.
  await db
    .from("lead_sync_state")
    .upsert({ source_key: key, watermark: new Date(0).toISOString() }, { onConflict: "source_key", ignoreDuplicates: true });
  const iso = new Date(ahora).toISOString();
  const { data, error } = await db
    .from("lead_sync_state")
    .update({ watermark: iso, updated_at: iso })
    .eq("source_key", key)
    .lt("watermark", new Date(ahora - VENTANA_PASADA_MS).toISOString())
    .select("source_key");
  if (error) throw new Error(`tomarTurnoPasada: ${error.message}`);
  if ((data ?? []).length > 0) return { tomado: true, ultimoInicio: ahora };
  const { data: fila } = await db.from("lead_sync_state").select("watermark").eq("source_key", key).maybeSingle();
  const marca = typeof fila?.watermark === "string" ? Date.parse(fila.watermark) : NaN;
  return { tomado: false, ultimoInicio: Number.isFinite(marca) ? marca : null };
}

/** Pasada rapida completa de una tienda tras un aviso valido. */
export function pasadaRapidaDeTienda(
  store: { id: number; code: string },
  externalStoreId: number | undefined,
  llegada: number,
): Promise<ResultadoPasada> {
  return ejecutarPasada(llegada, {
    tomarTurno: () => tomarTurnoPasada(store.id),
    sincronizar: async () => {
      const r = await runLeadsSync({ store: store.code, externalStoreId, maxPages: 1, rapido: true });
      return { nuevos: r.leads_new };
    },
    repartir: () => runLeadAssignment({ id: store.id, code: store.code }),
    dormir: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ahora: () => Date.now(),
  });
}
