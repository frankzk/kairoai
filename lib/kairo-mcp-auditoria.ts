// Auditoría de lo que una clave del conector MCP escribe EN VIVO en Meta
// (30/12/2026). Tabla kairo_mcp_audit_log, migración 20261230200000.
//
// El renglón se guarda ANTES de escribir, con ok = null, y se completa con el
// resultado. Si no se puede guardar, no se escribe en Meta: no hay cambio sin
// rastro. Un renglón que se queda en null es una escritura de la que no se supo
// el final (se cortó la red, Meta no contestó).
//
// Nunca lleva tokens, ni la clave, ni datos de clientes: solo ids de Meta,
// nombres de campañas y conjuntos, estados y presupuestos.
import { getDB } from "./db";
import { PublicadorError } from "./marketing-publicador-server";

const TABLA = "kairo_mcp_audit_log";
/** Dos pedidos iguales de duplicar en este tiempo son uno repetido. */
export const REPETIDO_MS = 10 * 60_000;

export type TipoMeta = "campaign" | "adset" | "ad";
type Datos = Record<string, string | number | boolean | null>;

export interface QuienOpera {
  keyId: number;
  autor: string;
  storeId: number;
  herramienta: string;
  cuenta: string;
}

/** No se pudo anotar: no se escribió nada en Meta, y no tiene sentido seguir con lo demás. */
export class SinAuditoria extends PublicadorError {
  constructor() {
    super("datos", "Kairo no pudo anotar el cambio en la auditoría, así que no lo hizo. No cambió nada en Meta. Si se repite, avisa a quien administra Kairo.", 503);
    this.name = "SinAuditoria";
  }
}

export interface Escritura {
  tipo: TipoMeta;
  id: string;
  antes: Datos;
  despues: Datos;
}

export class Auditor {
  /** La base no dejó anotar: quien recorre una lista para aquí. */
  caido = false;
  constructor(private readonly quien: QuienOpera) {}

  private async abrir(e: Escritura): Promise<number> {
    const { quien } = this;
    try {
      const { data, error } = await getDB()
        .from(TABLA)
        .insert({
          key_id: quien.keyId,
          autor: quien.autor,
          store_id: quien.storeId,
          tool_name: quien.herramienta,
          meta_account_id: quien.cuenta,
          resource_type: e.tipo,
          resource_id: e.id,
          before_json: e.antes,
          after_json: e.despues,
          ok: null,
        })
        .select("id")
        .single();
      const id = Number((data as { id?: unknown } | null)?.id);
      if (error || !Number.isSafeInteger(id) || id <= 0) throw new Error(String(error?.code ?? "sin id"));
      return id;
    } catch (error) {
      this.caido = true;
      console.error("[mcp] auditoría sin guardar:", error instanceof Error ? error.message : "error");
      throw new SinAuditoria();
    }
  }

  private async cerrar(id: number, cambios: Record<string, unknown>): Promise<void> {
    try {
      const { error } = await getDB()
        .from(TABLA)
        .update({ ...cambios, finished_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw new Error(String(error.code ?? "error"));
    } catch (error) {
      // La escritura ya se hizo (o se rechazó): el renglón queda sin resultado, no se pierde.
      console.error(`[mcp] auditoría ${id} sin cerrar:`, error instanceof Error ? error.message : "error");
    }
  }

  /**
   * Anota, escribe y anota cómo salió. `alTerminar` completa el renglón con lo
   * que se supo después (el id de una campaña nueva, el valor releído).
   */
  async escribir<T>(e: Escritura, escritura: () => Promise<T>, alTerminar?: (r: T) => { id?: string; despues?: Datos }): Promise<T> {
    const renglon = await this.abrir(e);
    return this.completar(renglon, escritura, alTerminar);
  }

  /**
   * Igual, para algo que no se puede repetir (duplicar una campaña): si el mismo
   * pedido ya se hizo o sigue en curso, no escribe y lanza `repetido`.
   */
  async escribirUnaVez<T>(
    e: Escritura & { clave: string },
    repetido: string,
    escritura: () => Promise<T>,
    alTerminar?: (r: T) => { id?: string; despues?: Datos },
  ): Promise<T> {
    const renglon = await this.abrir(e);
    let otro: boolean;
    try {
      const { data, error } = await getDB()
        .from(TABLA)
        .select("id,ok,after_json")
        .eq("store_id", this.quien.storeId)
        .eq("tool_name", this.quien.herramienta)
        .eq("meta_account_id", this.quien.cuenta)
        .gte("created_at", new Date(Date.now() - REPETIDO_MS).toISOString())
        .lt("id", renglon)
        .limit(200);
      if (error) throw new Error(String(error.code ?? "error"));
      otro = ((data ?? []) as Array<{ ok: boolean | null; after_json: Datos | null }>).some((f) => f.ok !== false && f.after_json?.[e.clave] === e.despues[e.clave]);
    } catch (error) {
      console.error("[mcp] auditoría sin leer:", error instanceof Error ? error.message : "error");
      await this.cerrar(renglon, { ok: false, error_text: "No se pudo comprobar si ya se había pedido. No se escribió en Meta." });
      throw new SinAuditoria();
    }
    if (otro) {
      await this.cerrar(renglon, { ok: false, error_text: "Pedido repetido. No se escribió en Meta." });
      throw new PublicadorError("datos", repetido, 409);
    }
    return this.completar(renglon, escritura, alTerminar);
  }

  private async completar<T>(renglon: number, escritura: () => Promise<T>, alTerminar?: (r: T) => { id?: string; despues?: Datos }): Promise<T> {
    let r: T;
    try {
      r = await escritura();
    } catch (error) {
      const conocido = error instanceof PublicadorError;
      // Sin respuesta de Meta no se sabe si cambió: ok se queda en null.
      const incierto = !conocido || error.fallo === "temporal";
      await this.cerrar(renglon, { ...(incierto ? {} : { ok: false }), error_text: (conocido ? error.texto : "Error interno de Kairo.").slice(0, 700) });
      throw error;
    }
    const final = alTerminar?.(r);
    await this.cerrar(renglon, { ok: true, ...(final?.id ? { resource_id: final.id } : {}), ...(final?.despues ? { after_json: final.despues } : {}) });
    return r;
  }
}
