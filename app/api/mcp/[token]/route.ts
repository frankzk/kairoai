// Conector MCP de Kairo para los asistentes que solo aceptan una URL (sin
// encabezados): la clave es el último tramo, /api/mcp/<KAIRO_MCP_TOKEN>.
// Cuando el asistente lo permita, es mejor /api/mcp con la clave en el encabezado.
import { handleMcpRequest, mcpMethodNotAllowed } from "@/lib/kairo-mcp-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Encender un lote trabaja hasta 45 s, más lo que tarde el último paso en Meta.
export const maxDuration = 120;

export const POST = (req: Request, { params }: { params: { token: string } }) =>
  handleMcpRequest(req, params.token);
export const GET = () => mcpMethodNotAllowed();
export const DELETE = () => mcpMethodNotAllowed();
