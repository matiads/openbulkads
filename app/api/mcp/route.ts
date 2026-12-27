import { mcpAccess } from "@/lib/mcp/auth";
import { handleMessage, httpStatus, rpcError } from "@/lib/mcp/protocol";
import { instructionsFor, toolsFor, mcpContext } from "@/lib/mcp/server";

// Stateless MCP (Streamable HTTP, JSON responses only). Guarded by MCP_TOKEN; see docs/mcp.md.
export async function POST(r: Request) {
  const access = await mcpAccess(r, process.env);
  if (access.kind === "disabled") return Response.json({ error: "MCP deshabilitado. Configurá MCP_TOKEN." }, { status: 404 });
  if (access.kind === "unauthorized") return Response.json({ error: "Token de MCP inválido." }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  if (access.kind === "forbidden") return Response.json({ error: "Origen no permitido." }, { status: 403 });
  let message: unknown;
  try {
    message = await r.json();
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error"), { status: 400 });
  }
  if (Array.isArray(message)) return Response.json(rpcError(null, -32600, "Batch requests are not supported"), { status: 400 });
  const response = await handleMessage(message, toolsFor(access.role), mcpContext(), { instructions: instructionsFor(access.role), headers: r.headers });
  if (response === null) return new Response(null, { status: 202 });
  return Response.json(response, { status: httpStatus(message, response, r.headers), headers: { "Cache-Control": "no-store" } });
}

export function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
