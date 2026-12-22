// Slows calls down before Meta's limit, so a load rarely reaches the 80% pause in meta-core.
const FRESH_MS = 5 * 60 * 1000;
const levels = new Map<string, { percent: number; at: number }>();

export function usagePercent(h: Headers): number {
  let max = 0;
  const visit = (o: unknown) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (["call_count", "total_cputime", "total_time", "acc_id_util_pct"].includes(k)) max = Math.max(max, Number(v) || 0);
      else visit(v);
    }
  };
  for (const name of ["x-business-use-case-usage", "x-ad-account-usage", "x-app-usage"]) {
    try { visit(JSON.parse(h.get(name) || "{}")); } catch { /* a malformed header says nothing about usage */ }
  }
  return max;
}

export function recordUsage(user: string, percent: number, now = Date.now()) {
  // Responses without usage headers keep the last known level.
  if (percent > 0) levels.set(user, { percent, at: now });
}

export function currentUsage(user: string, now = Date.now()): number | undefined {
  const level = levels.get(user);
  return level && now - level.at < FRESH_MS ? level.percent : undefined;
}

export function paceDelay(percent: number | undefined): number {
  if (!percent || percent < 50) return 0;
  return percent < 65 ? 1000 : 4000;
}

export async function pace(user: string) {
  const delay = paceDelay(currentUsage(user));
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
}
