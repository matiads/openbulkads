import { createHash, timingSafeEqual } from "node:crypto";
import { isSameOriginWrite } from "../write-origin";

// Interim access control until per-user API keys exist: one fixed secret in MCP_TOKEN.
export const MIN_TOKEN_LENGTH = 32;
export type McpAccess = { kind: "disabled" | "unauthorized" | "forbidden" | "ok" };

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
  return { kind: timingSafeEqual(digest(match[1]), digest(token)) ? "ok" : "unauthorized" };
}
