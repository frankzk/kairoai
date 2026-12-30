// Conector MCP de Kairo (solo lectura, Marketing): POST con JSON-RPC 2.0.
// La clave va en `Authorization: Bearer <KAIRO_MCP_TOKEN>` (o `X-Api-Key`).
// Ver lib/kairo-mcp.ts.
import { handleMcpRequest, mcpMethodNotAllowed } from "@/lib/kairo-mcp-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Encender un lote trabaja hasta 45 s, más lo que tarde el último paso en Meta.
export const maxDuration = 120;

export const POST = (req: Request) => handleMcpRequest(req);
export const GET = () => mcpMethodNotAllowed();
export const DELETE = () => mcpMethodNotAllowed();
