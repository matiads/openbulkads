import { createHash, timingSafeEqual } from "node:crypto";
import { isSameOriginWrite } from "../write-origin";

// Interim access control until per-user API keys exist: one fixed secret in MCP_TOKEN.
export const MIN_TOKEN_LENGTH = 32;
// operator prepares loads; approver only reads a pending load and approves it after the owner says yes in the chat.
export type McpRole = "operator" | "approver";
export type McpAccess = { kind: "disabled" | "unauthorized" | "forbidden" | "ok"; role?: McpRole };

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function mcpAccess(request: Request, env: Record<string, string | undefined>): Promise<McpAccess> {
  const token = env.MCP_TOKEN || "";
  // A missing or weak secret keeps the endpoint off instead of exposing Meta writes.
  if (token.length < MIN_TOKEN_LENGTH) return { kind: "disabled" };
  // Defense in depth only (the Bearer token is the control): MCP clients send no Origin, a browser
  // does. It does not stop DNS rebinding where Origin and Host both name the attacker's domain.
  if (request.headers.get("origin") && !isSameOriginWrite(request)) return { kind: "forbidden" };
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") || "");
  if (!match) return { kind: "unauthorized" };
  // Equal-length digests keep the comparison constant-time regardless of the supplied length.
  const given = digest(match[1]);
  if (timingSafeEqual(given, digest(token))) return { kind: "ok", role: "operator" };
  const approver = env.MCP_APPROVER_TOKEN || "";
  // Same value for both roles would let the operator approve its own loads, so it never counts as approver.
  if (approver.length >= MIN_TOKEN_LENGTH && approver !== token && timingSafeEqual(given, digest(approver))) return { kind: "ok", role: "approver" };
  return { kind: "unauthorized" };
}
