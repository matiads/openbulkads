import { test } from "node:test";
import assert from "node:assert/strict";
import { mcpAccess, MIN_TOKEN_LENGTH } from "../lib/mcp/auth";
import { handleMessage, LATEST_PROTOCOL, type McpTool } from "../lib/mcp/protocol";

const TOKEN = "t".repeat(MIN_TOKEN_LENGTH);
const req = (headers: Record<string, string> = {}) => new Request("https://ads.example/api/mcp", { method: "POST", headers });

test("the MCP endpoint is disabled unless MCP_TOKEN is configured with at least 32 characters", async () => {
  assert.equal((await mcpAccess(req({ authorization: `Bearer ${TOKEN}` }), {})).kind, "disabled");
  assert.equal((await mcpAccess(req({ authorization: "Bearer short" }), { MCP_TOKEN: "short" })).kind, "disabled");
  assert.equal((await mcpAccess(req({ authorization: "Bearer " }), { MCP_TOKEN: "" })).kind, "disabled");
});

test("only the exact Bearer token is accepted", async () => {
  const env = { MCP_TOKEN: TOKEN };
  assert.equal((await mcpAccess(req({ authorization: `Bearer ${TOKEN}` }), env)).kind, "ok");
  assert.equal((await mcpAccess(req(), env)).kind, "unauthorized");
  assert.equal((await mcpAccess(req({ authorization: TOKEN }), env)).kind, "unauthorized");
  assert.equal((await mcpAccess(req({ authorization: `Bearer ${TOKEN}x` }), env)).kind, "unauthorized");
  assert.equal((await mcpAccess(req({ authorization: `Bearer ${"u".repeat(MIN_TOKEN_LENGTH)}` }), env)).kind, "unauthorized");
  assert.equal((await mcpAccess(req({ authorization: `Basic ${TOKEN}` }), env)).kind, "unauthorized");
});

test("a browser request from another origin is rejected even with the token (DNS rebinding)", async () => {
  const env = { MCP_TOKEN: TOKEN };
  assert.equal((await mcpAccess(req({ authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" }), env)).kind, "forbidden");
  assert.equal((await mcpAccess(req({ authorization: `Bearer ${TOKEN}`, origin: "https://ads.example", host: "ads.example" }), env)).kind, "ok");
});

const echo: McpTool = {
  name: "echo",
  description: "Echo the input.",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: async (args) => {
    if (args.text === "boom") throw new Error("Meta rechazó la consulta.");
    return { echoed: args.text };
  },
};
const ctx = {};

test("initialize negotiates the protocol version and advertises tools", async () => {
  const res: any = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "c", version: "1" } } }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(res.id, 1);
  assert.equal(res.result.protocolVersion, "2025-03-26");
  assert.deepEqual(res.result.capabilities, { tools: { listChanged: false } });
  assert.equal(res.result.serverInfo.name, "openbulkads");
  const unknown: any = await handleMessage({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(unknown.result.protocolVersion, LATEST_PROTOCOL);
});

test("notifications get no response and ping answers an empty result", async () => {
  assert.equal(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, [echo], ctx), null);
  assert.deepEqual(await handleMessage({ jsonrpc: "2.0", id: "p", method: "ping" }, [echo], ctx), { jsonrpc: "2.0", id: "p", result: {} });
});

test("tools/list exposes name, description and input schema only", async () => {
  const res: any = await handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(res.result, { tools: [{ name: "echo", description: "Echo the input.", inputSchema: echo.inputSchema }] });
});

test("tools/call returns structured content, and a tool failure is an isError result", async () => {
  const ok: any = await handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: { text: "hola" } } }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(ok.result.structuredContent, { echoed: "hola" });
  assert.deepEqual(JSON.parse(ok.result.content[0].text), { echoed: "hola" });
  assert.equal(ok.result.isError, undefined);
  const failed: any = await handleMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "echo", arguments: { text: "boom" } } }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(failed.result, { content: [{ type: "text", text: "Meta rechazó la consulta." }], isError: true });
});

test("protocol errors use JSON-RPC codes", async () => {
  const unknownTool: any = await handleMessage({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope", arguments: {} } }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(unknownTool.error.code, -32602);
  const unknownMethod: any = await handleMessage({ jsonrpc: "2.0", id: 7, method: "resources/list" }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(unknownMethod.error.code, -32601);
  const invalid: any = await handleMessage({ id: 8, method: "ping" }, [echo], ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(invalid, { jsonrpc: "2.0", id: 8, error: { code: -32600, message: "Invalid Request" } });
});
