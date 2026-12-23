import { MetaError } from "../meta-core";

// Minimal stateless MCP server over JSON-RPC 2.0: initialize, ping, tools/list, tools/call.
// No sessions, no server-initiated messages, so one POST in gives one JSON response out.

export const LATEST_PROTOCOL = "2025-06-18";
const SUPPORTED_PROTOCOLS = [LATEST_PROTOCOL, "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "openbulkads", version: "0.2.0" };

type Json = Record<string, unknown>;
export type McpTool<Ctx = unknown> = {
  name: string;
  description: string;
  inputSchema: Json;
  run(args: Json, ctx: Ctx): Promise<unknown>;
};
type RpcId = string | number | null;

const reply = (id: RpcId, result: unknown) => ({ jsonrpc: "2.0", id, result });
export const rpcError = (id: RpcId, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

// Meta errors and the plain Errors OpenBulkAds throws carry user-facing Spanish messages.
// Anything else (driver, system or programming errors) may leak hosts or credentials.
function publicMessage(e: unknown) {
  const error = e as Error & { code?: unknown };
  if (error instanceof MetaError || (error?.constructor === Error && typeof error.code !== "string" && error.message)) return error.message;
  console.error("MCP tool failed", e);
  return "Error interno de OpenBulkAds. Revisá los logs del servidor.";
}

export async function handleMessage<Ctx>(message: unknown, tools: McpTool<Ctx>[], ctx: Ctx) {
  const msg = (message && typeof message === "object" && !Array.isArray(message) ? message : {}) as Json;
  const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
  const validId = !("id" in msg) || msg.id === null || id !== null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !validId) return rpcError(id, -32600, "Invalid Request");
  // Notifications (no id) are acknowledged by the transport, never answered.
  if (!("id" in msg)) return null;
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Json;
  switch (msg.method) {
    case "initialize": {
      const requested = String(params.protocolVersion || "");
      return reply(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : LATEST_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "OpenBulkAds crea anuncios de Meta siempre en pausa. Planificá con plan_campaign (submit: true lo deja pendiente en un solo paso) y mostrale al titular el preview completo. Nada se crea ni se enciende hasta que apruebe. Cuidá los límites de Meta: no repitas lecturas y, si pide una pausa, esperá sin reintentar.",
      });
    }
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = tools.find((candidate) => candidate.name === params.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(params.name)}`);
      try {
        const value = await tool.run((params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Json, ctx);
        const structured = value && typeof value === "object" && !Array.isArray(value) ? { structuredContent: value } : {};
        return reply(id, { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], ...structured });
      } catch (e) {
        // Tool failures go back to the model as results so it can explain or adjust, not as protocol errors.
        return reply(id, { content: [{ type: "text", text: publicMessage(e) }], isError: true });
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}
