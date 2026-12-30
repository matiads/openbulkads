import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mcpAccounts, soleOwner } from "../lib/mcp/scope";
import { instructionsFor, toolsFor } from "../lib/mcp/server";
import { forward, modernHeaders } from "../scripts/mcp-bridge.mjs";

test("without MCP_ALLOWED_ACCOUNTS the agent gets the accounts the owner chose, and none before choosing", () => {
  assert.deepEqual(mcpAccounts(undefined, null), []);
  assert.deepEqual(mcpAccounts("", ["act_1", "act_2"]), ["act_1", "act_2"]);
  assert.deepEqual(mcpAccounts("2,3", ["act_1", "act_2"]), ["act_2"]);
  assert.deepEqual(mcpAccounts("3", null), ["act_3"]);
  assert.deepEqual(mcpAccounts("no-es-un-id", ["act_1"]), [], "a malformed list never widens the scope");
});

test("the owner is implicit only when there is exactly one user", () => {
  assert.equal(soleOwner([{ id: "ana" }]), "ana");
  assert.throws(() => soleOwner([]), /setup/);
  assert.throws(() => soleOwner([{ id: "ana" }, { id: "beto" }]), /MCP_OWNER_EMAIL/);
});

test("each key gets its own instructions and every tool says whether it writes", () => {
  assert.match(instructionsFor("operator"), /No podés aprobar/);
  for (const rule of [/nombre exacto del archivo/, /No inventes textos/, /Nunca lo supongas por el cliente/, /manda sobre cualquier ficha/, /nunca directo en Meta/, /si pide una pausa, esperá/]) assert.match(instructionsFor("operator"), rule);
  // Some clients cut long instructions, and the last rules are about Meta's limits.
  assert.ok(instructionsFor("operator").length < 2000);
  assert.doesNotMatch(instructionsFor("approver", {}), /activate_ads/);
  assert.match(instructionsFor("approver", { MCP_STATUS_CHANGES: "true" }), /activate_ads/);
  const all = [...toolsFor("operator"), ...toolsFor("approver", { MCP_STATUS_CHANGES: "true" })];
  const writes = [...new Set(all.filter((tool) => !tool.annotations?.readOnlyHint).map((tool) => tool.name))].sort();
  assert.deepEqual(writes, ["activate_ads", "approve_run", "execute_plan", "pause_ads", "plan_audiences", "plan_campaign", "retry_run"]);
  assert.deepEqual([...new Set(all.filter((tool) => tool.annotations?.destructiveHint).map((tool) => tool.name))].sort(), ["activate_ads", "pause_ads"]);
});

test("the bridge adds the 2026-07-28 headers only to requests of that version", () => {
  assert.deepEqual(modernHeaders({ method: "tools/list", params: {} }), {});
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  assert.deepEqual(modernHeaders({ method: "tools/call", params: { _meta, name: "get_ad" } }), { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "get_ad" });
  assert.equal((modernHeaders({ method: "tools/call", params: { _meta, name: "año" } }) as Record<string, string>)["Mcp-Name"], `=?base64?${Buffer.from("año").toString("base64")}?=`);
});

test("the bridge never retries and says how to check when the answer is lost", async () => {
  let calls = 0;
  const broken = (async () => { calls++; throw new Error("fetch failed"); }) as unknown as typeof fetch;
  const answer = JSON.parse((await forward('{"jsonrpc":"2.0","id":7,"method":"tools/call"}', { url: "http://x", token: "k", fetch: broken }))!);
  assert.equal(calls, 1);
  assert.equal(answer.id, 7);
  assert.match(answer.error.message, /No repitas la acción/);
  assert.equal(await forward('{"jsonrpc":"2.0","method":"notifications/initialized"}', { url: "http://x", token: "k", fetch: broken }), undefined);
  assert.equal(JSON.parse((await forward("{roto", { url: "http://x", token: "k", fetch: broken }))!).error.code, -32700);
});

test("the bridge process uses the key of its role and keeps it out of its output", async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(String(req.headers.authorization));
    req.resume().on("end", () => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} })));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const run = (role: string, env: Record<string, string>) => new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["scripts/mcp-bridge.mjs", role], { env: { PATH: process.env.PATH, PORT: String(port), OPENBULKADS_SECRET_DIR: "/nonexistent", ...env } as unknown as NodeJS.ProcessEnv });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  });
  try {
    const keys = { MCP_TOKEN: "clave-operadora", MCP_APPROVER_TOKEN: "clave-aprobadora" };
    assert.deepEqual(await run("operator", keys), { code: 0, out: '{"jsonrpc":"2.0","id":1,"result":{}}\n' });
    await run("approver", keys);
    assert.deepEqual(seen, ["Bearer clave-operadora", "Bearer clave-aprobadora"]);
    const missing = await run("approver", { MCP_TOKEN: "clave-operadora" });
    assert.equal(missing.code, 1);
    assert.match(missing.out, /Falta MCP_APPROVER_TOKEN/);
    assert.doesNotMatch(missing.out, /clave-/);
    assert.equal((await run("root", keys)).code, 1);
  } finally {
    server.close();
  }
});
