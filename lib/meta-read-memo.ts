type Call = (path: string, params?: Record<string, any>, method?: string) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAX_ENTRIES = 500;

// Remembers Meta reads for a short time so one load never asks the same thing twice.
// Opt-in: status polling must keep using the plain caller. Failures are not remembered.
export function createReadMemo(ttlMs: number, now: () => number = Date.now) {
  const entries = new Map<string, { expires: number; value: Promise<unknown> }>();
  return (call: Call): Call => async (path, params = {}, method = "GET") => {
    if (method !== "GET") {
      entries.clear();
      return call(path, params, method);
    }
    const key = JSON.stringify([path, Object.entries(params).sort(([a], [b]) => (a < b ? -1 : 1))]);
    let entry = entries.get(key);
    if (!entry || entry.expires <= now()) {
      entries.delete(key);
      if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
      const created = { expires: now() + ttlMs, value: call(path, params) as Promise<unknown> };
      created.value.catch(() => { if (entries.get(key) === created) entries.delete(key); });
      entries.set(key, created);
      entry = created;
    }
    // Callers may edit what they get; the remembered copy must stay as Meta sent it.
    return structuredClone(await entry.value);
  };
}
