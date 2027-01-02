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
  /** Por qué, si quien llama lo dijo. */
  motivo?: string | null;
}

/** Falta la columna `motivo` (migración 20270102120000): el cambio se anota igual, sin él. */
const sinColumna = (error: { code?: string } | null) => ["42703", "PGRST204"].includes(String(error?.code));

export class Auditor {
  /** La base no dejó anotar: quien recorre una lista para aquí. */
  caido = false;
  constructor(private readonly quien: QuienOpera) {}

  async abrir(e: Escritura): Promise<number> {
    const { quien } = this;
    try {
      const fila = {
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
      };
      const insertar = (f: Record<string, unknown>) => getDB().from(TABLA).insert(f).select("id").single();
      let { data, error } = await insertar(e.motivo ? { ...fila, motivo: e.motivo } : fila);
      if (e.motivo && sinColumna(error)) ({ data, error } = await insertar(fila));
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
   * Los pedidos anteriores de duplicar esa misma campaña con ese nombre que
   * salieron bien o de los que no se supo el final. Si no se puede saber, no se
   * escribe: el renglón ya abierto se cierra y lanza.
   */
  async copiasPrevias(renglon: number, base: string, nombre: string): Promise<Array<{ id: number; ok: boolean | null; campana: string; edadMs: number }>> {
    try {
      const { data, error } = await getDB()
        .from(TABLA)
        .select("id,ok,resource_id,after_json,created_at")
        .eq("store_id", this.quien.storeId)
        .eq("tool_name", this.quien.herramienta)
        .eq("meta_account_id", this.quien.cuenta)
        .contains("before_json", { campaign_base_id: base })
        .lt("id", renglon)
        .order("id", { ascending: false })
        .limit(200);
      if (error) throw new Error(String(error.code ?? "error"));
      return ((data ?? []) as Array<{ id: number; ok: boolean | null; resource_id: string; after_json: Datos | null; created_at: string }>)
        .filter((f) => f.ok !== false && String(f.after_json?.nombre ?? "").toLowerCase() === nombre.toLowerCase())
        .map((f) => ({ id: Number(f.id), ok: f.ok, campana: String(f.resource_id), edadMs: Date.now() - Date.parse(f.created_at) }));
    } catch (error) {
      console.error("[mcp] auditoría sin leer:", error instanceof Error ? error.message : "error");
      await this.descartar(renglon, "No se pudo comprobar si ya se había pedido. No se escribió en Meta.");
      throw new SinAuditoria();
    }
  }

  /** Cierra un renglón que al final no escribió nada en Meta. */
  descartar(renglon: number, motivo: string): Promise<void> {
    return this.cerrar(renglon, { ok: false, error_text: motivo.slice(0, 700) });
  }

  /** Hace la escritura de un renglón ya abierto y anota cómo salió. */
  async completar<T>(renglon: number, escritura: () => Promise<T>, alTerminar?: (r: T) => { id?: string; despues?: Datos }): Promise<T> {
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
