import type { Pool } from 'pg';

function collectFromObject(obj: unknown, keys: Set<string>) {
  if (!obj || typeof obj !== 'object') return;
  const record = obj as Record<string, unknown>;
  const uploadKey = record.uploadKey;
  if (typeof uploadKey === 'string' && uploadKey) keys.add(uploadKey);
  // A plan waiting for approval holds its files inside its ads.
  if (Array.isArray(record.ads)) for (const ad of record.ads) collectFromObject(ad, keys);
  const key = record.key;
  if (typeof key === 'string' && key) keys.add(key);
}

function isExpired(state: string) {
  try {
    return Date.parse(JSON.parse(state)?.approval?.expiresAt) < Date.now();
  } catch {
    return false;
  }
}

/** Media keys referenced by jobs that are not done (failed/uncertain jobs keep their media). */
export async function listProtectedMediaKeys(pool: Pool): Promise<Set<string>> {
  const keys = new Set<string>();
  const { rows } = await pool.query<{ payload: string; state: string; status: string }>(
    "SELECT payload, state, status FROM jobs WHERE status <> 'done'",
  );
  for (const row of rows) {
    // An expired plan can no longer be approved, so it stops holding its files.
    if (row.status === 'pending_approval' && isExpired(row.state)) continue;
    for (const raw of [row.payload, row.state]) {
      try {
        collectFromObject(JSON.parse(raw), keys);
      } catch {
        /* skip malformed */
      }
    }
  }
  return keys;
}
