#!/usr/bin/env node
// Local bridge for AI agents: MCP over stdio on one side, OpenBulkAds' /api/mcp on the other.
//
//   docker compose exec -T app node scripts/mcp-bridge.mjs operator
//
// It runs where the keys already live, so no key is copied into an agent's configuration.
// operator prepares loads; approver approves them (only when MCP_APPROVER_TOKEN is set).
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { loadSecretEnv } from "./container-start.mjs";

export const KEYS = { operator: "MCP_TOKEN", approver: "MCP_APPROVER_TOKEN" };
const META_VERSION = "io.modelcontextprotocol/protocolVersion";

// Protocol 2026-07-28 repeats part of the body in headers over HTTP; stdio clients do not send them.
export function modernHeaders(message) {
  const version = message?.params?._meta?.[META_VERSION];
  if (typeof version !== "string") return {};
  const safe = (value) => (/^[\x21-\x7e]+$/.test(value) && !value.startsWith("=?base64?") ? value : `=?base64?${Buffer.from(value).toString("base64")}?=`);
  return {
    "MCP-Protocol-Version": safe(version),
    "Mcp-Method": safe(String(message.method)),
    ...(typeof message.params.name === "string" ? { "Mcp-Name": safe(message.params.name) } : {}),
  };
}

// Returns the line to print, or undefined when nothing must be answered (notifications).
export async function forward(line, { url, token, fetch: send = fetch }) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  const id = message?.id;
  try {
    const response = await send(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, ...modernHeaders(message) },
      body: line,
    });
    const text = await response.text();
    if (id === undefined) return undefined;
    const body = JSON.parse(text);
    if (body?.jsonrpc !== "2.0") throw new Error(`OpenBulkAds respondió ${response.status}.`);
    return JSON.stringify(body);
  } catch (error) {
    if (id === undefined) return undefined;
    // Never retried here: the request may have reached the server.
    const reason = error instanceof SyntaxError ? "OpenBulkAds dio una respuesta inesperada." : error instanceof Error ? error.message : String(error);
    return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: `${reason} No repitas la acción: revisá el estado con get_run (cargas) o get_change (encender y apagar).` } });
  }
}

async function main(role = process.argv[2] || "operator") {
  if (!Object.hasOwn(KEYS, role)) throw new Error("Uso: mcp-bridge.mjs operator|approver");
  const token = { ...process.env, ...loadSecretEnv() }[KEYS[role]];
  if (!token) throw new Error(`Falta ${KEYS[role]} en la configuración de OpenBulkAds. Ver docs/mcp.md.`);
  const url = process.env.OPENBULKADS_MCP_URL || `http://127.0.0.1:${process.env.PORT || 3000}/api/mcp`;
  createInterface({ input: process.stdin }).on("line", async (line) => {
    if (!line.trim()) return;
    const answer = await forward(line, { url, token });
    if (answer) process.stdout.write(`${answer}\n`);
  });
}

if (process.argv[1] && path.basename(fileURLToPath(import.meta.url)) === "mcp-bridge.mjs" && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`mcp-bridge: ${error.message}`);
    process.exit(1);
  });
}
