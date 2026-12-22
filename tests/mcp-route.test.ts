import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Bundle the real route with fake tool context so no database or Meta call is made.
const virtual: Record<string, string> = {
  "mcp/server": `export const toolsFor=(role)=>[{name:'whoami',description:'d',inputSchema:{type:'object'},run:async(_a,ctx)=>({role,user:(await ctx.resolve()).user})}]; export const mcpContext=()=>({resolve:async()=>{globalThis.mcpResolved=(globalThis.mcpResolved||0)+1;return {user:'alice'};}});`,
};
const result = await build({ entryPoints: ["app/api/mcp/route.ts"], bundle: true, write: false, platform: "node", format: "esm", packages: "external", plugins: [{ name: "fake", setup(plugin) {
  plugin.onResolve({ filter: /^@\/lib\/mcp\/server$/ }, () => ({ path: "mcp/server", namespace: "fake" }));
  plugin.onLoad({ filter: /.*/, namespace: "fake" }, (args) => ({ contents: virtual[args.path], loader: "js" }));
} }] });
const route = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const TOKEN = "s".repeat(40);
const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
  route.POST(new Request("https://ads.example/api/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const g = globalThis as typeof globalThis & { mcpResolved?: number };

test("without MCP_TOKEN the endpoint answers 404 and never resolves the owner", async () => {
  delete process.env.MCP_TOKEN;
  g.mcpResolved = 0;
  const res = await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami" } });
  assert.equal(res.status, 404);
  assert.equal(g.mcpResolved, 0);
});

test("a missing or wrong token is 401 with a Bearer challenge; a foreign Origin is 403", async () => {
  process.env.MCP_TOKEN = TOKEN;
  g.mcpResolved = 0;
  const missing = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {});
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get("www-authenticate"), "Bearer");
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: "Bearer nope" })).status, 401);
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" })).status, 403);
  assert.equal(g.mcpResolved, 0);
});

test("an authorized tools/call runs the tool for the configured owner", async () => {
  process.env.MCP_TOKEN = TOKEN;
  const res = await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "whoami", arguments: {} } });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).result.structuredContent, { role: "operator", user: "alice" });
});

test("the approver key gets its own role, and never when it repeats the operator key", async () => {
  process.env.MCP_TOKEN = TOKEN;
  process.env.MCP_APPROVER_TOKEN = "a".repeat(40);
  const call = { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "whoami", arguments: {} } };
  assert.equal((await (await post(call, { authorization: `Bearer ${"a".repeat(40)}` })).json()).result.structuredContent.role, "approver");
  process.env.MCP_APPROVER_TOKEN = TOKEN;
  assert.equal((await (await post(call)).json()).result.structuredContent.role, "operator");
  delete process.env.MCP_APPROVER_TOKEN;
  assert.equal((await post(call, { authorization: `Bearer ${"a".repeat(40)}` })).status, 401);
});

test("notifications are accepted with 202, bad JSON is a parse error and batches are rejected", async () => {
  process.env.MCP_TOKEN = TOKEN;
  const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(note.status, 202);
  assert.equal(await note.text(), "");
  const bad = await post("{not json");
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, -32700);
  const batch = await post([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
  assert.equal(batch.status, 400);
  assert.equal((await batch.json()).error.code, -32600);
});

test("GET has no event stream: 405", async () => {
  process.env.MCP_TOKEN = TOKEN;
  const res = await route.GET(new Request("https://ads.example/api/mcp", { headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("allow"), "POST");
});
