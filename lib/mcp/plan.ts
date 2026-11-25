import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// A plan is approved by its ID: an HMAC of the exact plan, so execute_plan can prove the
// plan it receives is the one the user saw, without storing plans on the server.

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function signPlan(secret: string, user: string, plan: unknown): string {
  return createHmac("sha256", secret).update(user + "\n" + stableStringify(plan)).digest("hex").slice(0, 32);
}

export function verifyPlan(secret: string, user: string, plan: unknown, planId: unknown): boolean {
  if (typeof planId !== "string" || !/^[a-f0-9]{32}$/.test(planId)) return false;
  return timingSafeEqual(Buffer.from(signPlan(secret, user, plan)), Buffer.from(planId));
}

// Deterministic RFC 4122 v4-shaped run ID per approved plan: re-executing reuses the same jobs.
export function runIdFromPlan(planId: string): string {
  const b = createHash("sha256").update("run:" + planId).digest();
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.subarray(0, 16).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
