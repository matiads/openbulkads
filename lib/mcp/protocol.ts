import pkg from "../../package.json";
import { MetaError } from "../meta-core";

// Minimal stateless MCP server over JSON-RPC 2.0. No sessions, no server-initiated messages,
// so one POST in gives one JSON response out. It speaks both eras of the protocol:
// the initialize handshake (up to 2025-11-25) and per-request metadata (2026-07-28).

export const LATEST_PROTOCOL = "2025-11-25";
const SUPPORTED_PROTOCOLS = [LATEST_PROTOCOL, "2025-06-18", "2025-03-26", "2024-11-05"];
export const MODERN_PROTOCOL = "2026-07-28";
const META = "io.modelcontextprotocol/";
const SERVER_INFO = { name: "openbulkads", version: pkg.version };
// Tools depend on the key, so a client may reuse the list for a while but never share it.
const CACHE = { ttlMs: 5 * 60_000, cacheScope: "private" };

type Json = Record<string, unknown>;
const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Json;
export type McpTool<Ctx = unknown> = {
  name: string;
  description: string;
  inputSchema: Json;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  run(args: Json, ctx: Ctx): Promise<unknown>;
};
type RpcId = string | number | null;

const reply = (id: RpcId, result: unknown) => ({ jsonrpc: "2.0", id, result });
export const rpcError = (id: RpcId, code: number, message: string, data?: Json) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });

const decodeHeader = (value: string | null) => {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value || "");
  return encoded ? Buffer.from(encoded[1], "base64").toString("utf8") : value;
};

// A request belongs to 2026-07-28 when it declares its version in _meta. Legacy clients never do.
const isModern = (message: unknown, headers?: Headers) =>
  record(record(record(message).params)._meta)[`${META}protocolVersion`] !== undefined || headers?.get("mcp-protocol-version") === MODERN_PROTOCOL;

function modernError(msg: Json, id: RpcId, headers?: Headers) {
  const params = record(msg.params);
  const meta = record(params._meta);
  const version = meta[`${META}protocolVersion`];
  if (typeof version !== "string" || !meta[`${META}clientCapabilities`] || typeof meta[`${META}clientCapabilities`] !== "object") {
    return rpcError(id, -32602, `_meta needs ${META}protocolVersion and ${META}clientCapabilities`);
  }
  if (headers) {
    const expected: [string, unknown][] = [["MCP-Protocol-Version", version], ["Mcp-Method", msg.method]];
    if (msg.method === "tools/call") expected.push(["Mcp-Name", params.name]);
    const wrong = expected.find(([name, value]) => decodeHeader(headers.get(name)) !== value);
    if (wrong) return rpcError(id, -32020, `Header mismatch: ${wrong[0]} does not match the request body`);
  }
  if (version !== MODERN_PROTOCOL) return rpcError(id, -32022, "Unsupported protocol version", { supported: [MODERN_PROTOCOL], requested: version });
  return null;
}

// Modern requests report protocol errors in the HTTP status too; legacy ones always answered 200.
export function httpStatus(message: unknown, response: object, headers?: Headers) {
  const code = (response as { error?: { code: number } }).error?.code;
  if (!code || !isModern(message, headers)) return 200;
  return code === -32601 ? 404 : 400;
}

// Meta errors and the plain Errors OpenBulkAds throws carry user-facing Spanish messages.
// Anything else (driver, system or programming errors) may leak hosts or credentials.
function publicMessage(e: unknown) {
  const error = e as Error & { code?: unknown };
  if (error instanceof MetaError || (error?.constructor === Error && typeof error.code !== "string" && error.message)) return error.message;
  console.error("MCP tool failed", e);
  return "Error interno de OpenBulkAds. Revisá los logs del servidor.";
}

export async function handleMessage<Ctx>(message: unknown, tools: McpTool<Ctx>[], ctx: Ctx, options: { instructions?: string; headers?: Headers } = {}) {
  const msg = record(message);
  const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
  const validId = !("id" in msg) || msg.id === null || id !== null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !validId) return rpcError(id, -32600, "Invalid Request");
  // Notifications (no id) are acknowledged by the transport, never answered.
  if (!("id" in msg)) return null;
  const modern = isModern(msg, options.headers);
  const invalid = modern && modernError(msg, id, options.headers);
  if (invalid) return invalid;
  const params = record(msg.params);
  const complete = modern ? { resultType: "complete" } : {};
  const instructions = options.instructions ? { instructions: options.instructions } : {};
  switch (modern && ["initialize", "ping"].includes(msg.method) ? "" : msg.method) {
    case "server/discover":
      return reply(id, {
        resultType: "complete", supportedVersions: [MODERN_PROTOCOL], capabilities: { tools: {} },
        _meta: { [`${META}serverInfo`]: SERVER_INFO }, ...instructions, ...CACHE,
      });
    case "initialize": {
      const requested = String(params.protocolVersion || "");
      return reply(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : LATEST_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        ...instructions,
      });
    }
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { ...complete, tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) })), ...(modern ? CACHE : {}) });
    case "tools/call": {
      const tool = tools.find((candidate) => candidate.name === params.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(params.name)}`);
      try {
        const value = await tool.run(record(params.arguments), ctx);
        const structured = value && typeof value === "object" && !Array.isArray(value) ? { structuredContent: value } : {};
        return reply(id, { ...complete, content: [{ type: "text", text: JSON.stringify(value, null, 2) }], ...structured });
      } catch (e) {
        // Tool failures go back to the model as results so it can explain or adjust, not as protocol errors.
        return reply(id, { ...complete, content: [{ type: "text", text: publicMessage(e) }], isError: true });
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}
