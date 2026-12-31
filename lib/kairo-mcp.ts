// Conector MCP de Kairo (04/12/2026). De solo lectura, salvo para las claves a
// las que se les dio permiso de publicar en pausa o de operar en vivo (30/12/2026).
//
// Pedido del dueño: que su asistente (Grok Bot) pueda entrar a leer los datos
// de Marketing. Kairo expone un servidor MCP (Model Context Protocol) por HTTP
// en /api/mcp: un POST con JSON-RPC 2.0 y la respuesta en JSON, sin sesiones
// ni streaming. Aquí vive el protocolo y la comprobación de la clave; las
// herramientas están en lib/kairo-mcp-marketing.ts (lectura),
// lib/kairo-mcp-publicador.ts (crear anuncios en pausa) y
// lib/kairo-mcp-operador.ts (encender, pausar, presupuestos, duplicar).
//
// Reglas de seguridad:
//   - Entra solo quien trae una clave encendida: las que se crean en Kairo
//     (Usuarios y accesos › Claves para asistentes, lib/kairo-mcp-claves.ts) o la
//     de la variable KAIRO_MCP_TOKEN (≥ 32 caracteres). Sin ninguna, nadie entra.
//   - La clave se compara en tiempo constante. Nunca se registra ni se devuelve.
//   - Las herramientas de Marketing solo leen. Las del Publicador, que dejan
//     anuncios EN PAUSA en la cola, y las que operan en vivo son dos permisos
//     aparte, por tienda: sin el suyo no se listan ni se pueden llamar.
//   - Las que operan en vivo tienen un tope de presupuesto por clave y anotan cada
//     escritura en kairo_mcp_audit_log. Ninguna herramienta borra ni archiva.
//   - Solo agregados: ningún nombre, teléfono ni pedido de un cliente.
//
// Sin red ni base: se prueba en tests/kairo-mcp.test.ts.
import { createHash, timingSafeEqual } from "node:crypto";

/** Versiones del protocolo que se aceptan; la primera es la que se ofrece. */
export const MCP_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_TOKEN_MIN = 32;

export const MCP_SERVER_INFO = {
  name: "kairo-marketing",
  title: "Kairo · Marketing (solo lectura)",
  version: "1.0.0",
};

export const MCP_INSTRUCTIONS =
  "Datos de Marketing de las tiendas Mireva en Kairo, de solo lectura. Empieza por `kairo_tiendas`: " +
  "lista las tiendas, las metas y cómo se calcula cada cifra. Todos los montos están en USD. " +
  "«CPA real» = gasto en pauta ÷ pedidos reales (creados menos anulados); «CPA con todos los pedidos» = " +
  "gasto ÷ pedidos creados (anulados incluidos). No son el CPA del píxel de Meta. Un valor null significa " +
  "«sin dato» (no es cero). Las cifras de los últimos 2 días pueden cambiar: todavía pueden anularse pedidos.";

/** ¿La clave recibida es la configurada? En tiempo constante; falso si no hay clave válida. */
export function mcpTokenOk(provided: string | null | undefined, expected: string | null | undefined): boolean {
  const esperado = (expected ?? "").trim();
  const recibido = (provided ?? "").trim();
  if (esperado.length < MCP_TOKEN_MIN || !recibido) return false;
  const a = createHash("sha256").update(recibido).digest();
  const b = createHash("sha256").update(esperado).digest();
  return timingSafeEqual(a, b);
}

/** La clave de la petición: `Authorization: Bearer …`, `X-Api-Key`, o el tramo final de la URL. */
export function mcpTokenFrom(headers: Headers, pathToken?: string | null): string | null {
  const auth = headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(auth.trim())?.[1];
  return bearer?.trim() || headers.get("x-api-key")?.trim() || pathToken?.trim() || null;
}

export interface McpTool<Ctx> {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * Solo las que escriben. `idempotente`: repetirla con lo mismo no cambia nada
   * más. `enVivo`: cambia pauta que ya corre o puede empezar a gastar.
   */
  escribe?: { idempotente: boolean; enVivo?: boolean };
  run: (args: Record<string, unknown>, ctx: Ctx) => Promise<unknown>;
}

/** Error que se le muestra al asistente tal cual (argumento inválido, dato no disponible). */
export class McpToolError extends Error {}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: "2.0" as const,
  id: id ?? null,
  error: { code, message },
});
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0" as const, id, result });

/**
 * Atiende un mensaje JSON-RPC. Devuelve la respuesta, o null si era una
 * notificación (sin `id`), que no se contesta.
 */
export async function handleMcpMessage<Ctx>(
  message: unknown,
  tools: McpTool<Ctx>[],
  ctx: Ctx,
  /** Lo que se suma a las instrucciones según lo que puede hacer la clave. */
  extra = "",
): Promise<Json | null> {
  if (!isObj(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string")
    return rpcError(isObj(message) ? message.id : null, -32600, "Petición JSON-RPC inválida.");
  const { id, method } = message;
  const params = isObj(message.params) ? message.params : {};
  const esNotificacion = id === undefined || id === null;
  if (esNotificacion) return null;

  switch (method) {
    case "initialize": {
      const pedida = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return rpcResult(id, {
        protocolVersion: (MCP_VERSIONS as readonly string[]).includes(pedida) ? pedida : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: extra ? { ...MCP_SERVER_INFO, title: "Kairo · Marketing" } : MCP_SERVER_INFO,
        instructions: extra ? MCP_INSTRUCTIONS.replace(", de solo lectura.", ".") + extra : MCP_INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, {
        tools: tools.map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: {
            title: tool.title,
            readOnlyHint: !tool.escribe,
            destructiveHint: tool.escribe?.enVivo ?? false,
            idempotentHint: tool.escribe?.idempotente ?? true,
            openWorldHint: Boolean(tool.escribe),
          },
        })),
      });
    case "tools/call": {
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return rpcError(id, -32602, `Herramienta desconocida: ${String(params.name ?? "")}.`);
      try {
        const data = await tool.run(isObj(params.arguments) ? params.arguments : {}, ctx);
        // Solo texto JSON: mandarlo además como contenido estructurado duplica lo
        // que el asistente tiene que leer (y pagar) sin darle nada nuevo.
        return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(data) }], isError: false });
      } catch (error) {
        // Solo el mensaje pensado para el asistente; cualquier otro error va genérico.
        // Al registro va el tipo de error, no su texto (podría traer datos internos).
        if (!(error instanceof McpToolError))
          console.error(`[mcp] ${tool.name} falló (${error instanceof Error ? error.name : "error"})`);
        const text =
          error instanceof McpToolError
            ? error.message
            : "No se pudieron leer los datos de Kairo. Vuelve a intentarlo en unos segundos.";
        return rpcResult(id, { content: [{ type: "text", text }], isError: true });
      }
    }
    // Sin recursos ni prompts: listas vacías para los clientes que las piden igual.
    case "resources/list":
      return rpcResult(id, { resources: [] });
    case "resources/templates/list":
      return rpcResult(id, { resourceTemplates: [] });
    case "prompts/list":
      return rpcResult(id, { prompts: [] });
    default:
      return rpcError(id, -32601, `Método no disponible: ${method}.`);
  }
}

/** Un mensaje o un lote. null = solo notificaciones (se responde 202 sin cuerpo). */
export async function handleMcpBody<Ctx>(
  body: unknown,
  tools: McpTool<Ctx>[],
  ctx: Ctx,
  extra = "",
): Promise<Json | Json[] | null> {
  if (Array.isArray(body)) {
    if (!body.length) return rpcError(null, -32600, "Lote vacío.");
    if (body.length > 20) return rpcError(null, -32600, "Lote demasiado grande (máximo 20).");
    const out: Json[] = [];
    // De a uno: cada herramienta lee de Meta y de la base; en paralelo se pisan.
    for (const message of body) {
      const reply = await handleMcpMessage(message, tools, ctx, extra);
      if (reply) out.push(reply);
    }
    return out.length ? out : null;
  }
  return handleMcpMessage(body, tools, ctx, extra);
}
