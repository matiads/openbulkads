import { randomBytes } from "node:crypto";
import { account, MetaError } from "./meta-core";
import { renderActivation, type ActivationView } from "./mcp/status-preview";

/* eslint-disable @typescript-eslint/no-explicit-any */
// Turning ads on and off. Off runs at once; on needs a stored preview the owner approved.
// These jobs never use the "ready"/"working" statuses, so the upload engine cannot pick them up or wait on them.

export const STATUS_CHANGE = "status-change";
export const MAX_STATUS_ADS = 20;
const MAX_PAUSED_PARENTS = 5;
const PREVIEW_TTL_MS = 2 * 60 * 60_000;
// Turning off is worth waiting for. An approval to spend should not take effect much later.
const PAUSE_PATIENCE_MS = 60 * 60_000;
const ACTIVATE_PATIENCE_MS = 10 * 60_000;
const STALE_MS = 5 * 60_000;
const REPLY_WITHIN_MS = 25_000;

type Level = "ad" | "adset" | "campaign";
export type StatusTarget = { id: string; level: Level; name: string };
export type StatusItem = StatusTarget & { result: "pending" | "done" | "failed" | "uncertain" | "skipped"; error?: string };
type Payload = { kind: typeof STATUS_CHANGE; action: "on" | "off"; name: string; account: string; ads: string[]; withParents?: boolean; targets: StatusTarget[] };
type State = { stage: string; expiresAt?: string; preview?: string; approvedAt?: string; approvedVia?: string; items?: StatusItem[]; verified?: boolean; waitUntil?: number };
export type StatusJob = { id: string; kind: string; status: string; updated: number; payload: string; state: string };
export type StatusDeps = {
  user: string;
  // Never the remembered reader: the state of an ad must be the one Meta has now.
  call(path: string, params?: Record<string, any>, method?: string): Promise<any>;
  jobs: {
    create(job: { id: string; owner: string; kind: string; payload: string; state: string; status: string; created: number; updated: number }): Promise<unknown>;
    get(id: string, owner: string): Promise<StatusJob | null>;
    update(id: string, owner: string, changes: { state?: string; status?: string; updated: number; expectedStatuses?: string[] }): Promise<boolean>;
  };
  now(): number;
  sleep(ms: number): Promise<void>;
  // Keeps the work going after the answer is sent.
  background(work: Promise<unknown>): void;
};

const AD_FIELDS = "id,name,status,effective_status,adset{id,name,status,daily_budget,lifetime_budget,end_time},campaign{id,name,status,daily_budget,lifetime_budget,stop_time}";
const SIBLING_FIELDS = "id,name,status,adset{id,status}";
const newId = () => randomBytes(32).toString("hex");
// Turning something off stops any activation still running in the same account.
type Control = { scope: string; stop: boolean; halt(): void; halted: Promise<void>; finish(): void; finished: Promise<void> };
const activations = new Set<Control>();
function register(scope: string): Control {
  let halt = () => {}, finish = () => {};
  const halted = new Promise<void>((resolve) => { halt = resolve; });
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const control: Control = { scope, stop: false, halt, halted, finish: () => { activations.delete(control); finish(); }, finished };
  activations.add(control);
  return control;
}
// Also waits for a change already on its way to Meta, so turning off reads the state it really left.
async function stopActivations(scope: string) {
  const running = [...activations].filter((control) => control.scope === scope);
  for (const control of running) { control.stop = true; control.halt(); }
  await Promise.all(running.map((control) => control.finished));
}
const STOPPED = "Se frenó porque se pidió apagar anuncios de esta cuenta.";
const scopeOf = (user: string, act: string) => JSON.stringify([user, act]);

// One call for every ad. The edge belongs to the account, so an ad of another account is simply missing.
async function readAds(deps: StatusDeps, act: string, ids: string[]): Promise<any[]> {
  const page = await deps.call(act + "/ads", { fields: AD_FIELDS, filtering: [{ field: "id", operator: "IN", value: ids }], limit: MAX_STATUS_ADS });
  const found = new Map<string, any>((page.data || []).map((ad: any) => [String(ad.id), ad]));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new Error(`No se encontraron en la cuenta estos anuncios (o están archivados): ${missing.join(", ")}. No se cambió nada.`);
  const ads = ids.map((id) => found.get(id));
  if (ads.some((ad) => !ad.status || !ad.adset?.id || !ad.adset.status || !ad.campaign?.id || !ad.campaign.status)) throw new Error("Meta no informó el estado completo de los anuncios. No se cambió nada.");
  return ads;
}

const byId = (rows: any[]) => [...new Map<string, any>(rows.map((row) => [row.id, row])).values()];

async function describeActivation(deps: StatusDeps, act: string, ids: string[], withParents: boolean) {
  const [owner, ads] = await Promise.all([deps.call(act, { fields: "name,currency,account_status" }), readAds(deps, act, ids)]);
  if (!owner.currency) throw new Error("Meta no informó la moneda de la cuenta. No se cambió nada.");
  const adsets = byId(ads.map((ad) => ad.adset)), campaigns = byId(ads.map((ad) => ad.campaign));
  for (const parent of [...adsets, ...campaigns]) if (!["ACTIVE", "PAUSED"].includes(parent.status)) throw new Error(`"${parent.name}" está archivado o eliminado: sus anuncios no se pueden encender.`);
  const off = (rows: any[]) => rows.filter((row) => row.status === "PAUSED");
  const offAdsets = withParents ? off(adsets) : [], offCampaigns = withParents ? off(campaigns) : [];
  if (offAdsets.length + offCampaigns.length > MAX_PAUSED_PARENTS) throw new Error(`Hay más de ${MAX_PAUSED_PARENTS} campañas y conjuntos en pausa. Separá el pedido en partes.`);
  const turningOn = new Set([...offAdsets, ...offCampaigns].map((row) => row.id));
  // A paused campaign or adset can hold other ads that are on: they would start spending too.
  const parents = [...offCampaigns.map((c) => c.id), ...byId(ads.filter((ad) => turningOn.has(ad.adset.id) && !turningOn.has(ad.campaign.id)).map((ad) => ad.adset)).map((s) => s.id)];
  const siblings: any[] = [];
  for (const parent of parents) {
    const page = await deps.call(parent + "/ads", { fields: SIBLING_FIELDS, limit: 200 });
    if (page.paging?.next) throw new Error("La campaña o el conjunto en pausa tiene más de 200 anuncios y no puedo mostrarte todo lo que se encendería. Hacelo desde Ads Manager.");
    siblings.push(...(page.data || []).filter((ad: any) => ad.status === "ACTIVE" && !ids.includes(String(ad.id)) && (ad.adset?.status === "ACTIVE" || turningOn.has(ad.adset?.id))));
  }
  const target = (level: Level) => (row: any): StatusTarget => ({ id: String(row.id), level, name: String(row.name || row.id) });
  // Parents go last: nothing can spend until every requested ad was accepted.
  const targets = [...off(ads).map(target("ad")), ...offAdsets.map(target("adset")), ...offCampaigns.map(target("campaign"))];
  const view: ActivationView = {
    account: { id: act, name: owner.name || act, currency: owner.currency, active: owner.account_status === 1 },
    ads, turningOn: [...turningOn], siblings: byId(siblings).sort((a, b) => (a.id < b.id ? -1 : 1)), now: deps.now(),
  };
  return { targets, preview: renderActivation(view) };
}

const title = (action: "on" | "off", targets: StatusTarget[]) => {
  const ads = targets.filter((t) => t.level === "ad");
  const what = ads.length === 1 ? ads[0].name : ads.length ? `${ads.length} anuncios` : targets[0].name;
  return `${action === "on" ? "Encender" : "Apagar"} · ${what}`;
};

export async function previewActivation(deps: StatusDeps, input: { account: string; ads: string[]; withParents: boolean }) {
  const act = account(input.account), ads = [...new Set(input.ads)];
  const { targets, preview } = await describeActivation(deps, act, ads, input.withParents);
  if (!targets.length) return { status: "nothing_to_do", preview };
  const now = deps.now(), id = newId(), expiresAt = new Date(now + PREVIEW_TTL_MS).toISOString();
  const payload: Payload = { kind: STATUS_CHANGE, action: "on", name: title("on", targets), account: act, ads, withParents: input.withParents, targets };
  const state: State = { stage: "pending_approval", expiresAt, preview };
  await deps.jobs.create({ id, owner: deps.user, kind: STATUS_CHANGE, payload: JSON.stringify(payload), state: JSON.stringify(state), status: "pending_approval", created: now, updated: now });
  return { changeId: id, status: "pending_approval", expiresAt, preview };
}

export async function findChange(deps: StatusDeps, id: string) {
  const job = await deps.jobs.get(id, deps.user);
  if (!job || job.kind !== STATUS_CHANGE) throw new MetaError("Cambio inexistente.", 404);
  return { job, payload: JSON.parse(job.payload) as Payload, state: JSON.parse(job.state) as State };
}

export async function activate(deps: StatusDeps, id: string) {
  const { job, payload, state } = await findChange(deps, id);
  if (job.status !== "pending_approval" || payload.action !== "on") throw new MetaError("Este cambio ya se usó. Mirá cómo quedó con get_change.", 409);
  if (!(Date.parse(state.expiresAt || "") >= deps.now())) throw new MetaError("La vista previa venció. Pedí una nueva.", 409);
  const control = register(scopeOf(deps.user, payload.account));
  let next: State;
  try {
    const current = await describeActivation(deps, payload.account, payload.ads, Boolean(payload.withParents));
    // What the owner approved is exactly what they saw: any difference needs a new yes.
    if (current.preview !== state.preview || JSON.stringify(current.targets) !== JSON.stringify(payload.targets)) throw new MetaError("Algo cambió en Meta desde la vista previa. No se encendió nada: pedí una nueva y mostrásela al titular.", 409);
    if (control.stop) throw new MetaError(STOPPED, 409);
    const items: StatusItem[] = payload.targets.map((t) => ({ ...t, result: "pending" }));
    next = { ...state, stage: "applying", approvedAt: new Date(deps.now()).toISOString(), approvedVia: "chat", items };
    if (!await deps.jobs.update(id, deps.user, { state: JSON.stringify(next), status: "applying", updated: deps.now(), expectedStatuses: ["pending_approval"] })) throw new MetaError("Otra solicitud ya aprobó este cambio.", 409);
  } catch (e) {
    control.finish();
    throw e;
  }
  return follow(deps, id, apply(deps, id, payload, next, control));
}

export async function pauseAds(deps: StatusDeps, input: { account: string; ads: string[] }) {
  const act = account(input.account), ads = [...new Set(input.ads)];
  // First, before any call to Meta: an activation in progress must not turn on what is being turned off.
  await stopActivations(scopeOf(deps.user, act));
  const rows = await readAds(deps, act, ads);
  const targets: StatusTarget[] = rows.filter((ad) => ad.status !== "PAUSED").map((ad) => ({ id: String(ad.id), level: "ad", name: String(ad.name || ad.id) }));
  const already = rows.filter((ad) => ad.status === "PAUSED").map((ad) => ({ id: String(ad.id), name: ad.name }));
  if (!targets.length) return { status: "nothing_to_do", already };
  const now = deps.now(), id = newId();
  const payload: Payload = { kind: STATUS_CHANGE, action: "off", name: title("off", targets), account: act, ads, targets };
  const state: State = { stage: "applying", items: targets.map((t) => ({ ...t, result: "pending" })) };
  await deps.jobs.create({ id, owner: deps.user, kind: STATUS_CHANGE, payload: JSON.stringify(payload), state: JSON.stringify(state), status: "applying", created: now, updated: now });
  return { ...(await follow(deps, id, apply(deps, id, payload, state))), ...(already.length ? { already } : {}) };
}

// Waits a little so most changes answer with their result; the rest continue on their own.
async function follow(deps: StatusDeps, id: string, work: Promise<void>) {
  const guarded = work.catch(() => { console.error("No se pudo registrar el cambio de estado."); });
  deps.background(guarded);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([guarded, new Promise((resolve) => { timer = setTimeout(resolve, REPLY_WITHIN_MS); })]);
  clearTimeout(timer);
  return describeChange(deps, id);
}

async function apply(deps: StatusDeps, id: string, payload: Payload, state: State, control?: Control) {
  const items = state.items!, on = payload.action === "on", wanted = on ? "ACTIVE" : "PAUSED";
  let patience = on ? ACTIVATE_PATIENCE_MS : PAUSE_PATIENCE_MS;
  const save = (status: string) => deps.jobs.update(id, deps.user, { state: JSON.stringify(state), status, updated: deps.now(), expectedStatuses: ["applying"] });
  const patiently = async (operation: () => Promise<any>) => {
    for (;;) {
      if (control?.stop) throw new Error(STOPPED);
      try { return await operation(); } catch (e) {
        const error = e as MetaError;
        // Only a clear "slow down" is repeated: Meta refused it, so nothing changed.
        if (!(error instanceof MetaError) || !error.wait || error.ambiguous || error.wait * 1000 > patience) throw e;
        const ms = (error.wait + 1) * 1000;
        patience -= ms;
        state.waitUntil = deps.now() + ms;
        await save("applying");
        await Promise.race([deps.sleep(ms), ...(control ? [control.halted] : [])]);
      }
    }
  };
  try {
    for (const item of items) {
      try {
        const answer = await patiently(() => deps.call(item.id, { status: wanted }, "POST"));
        item.result = answer?.success === false ? "failed" : "done";
        if (item.result === "failed") item.error = "Meta no aceptó el cambio.";
      } catch (e) {
        const error = e as MetaError;
        item.result = error instanceof MetaError && error.ambiguous ? "uncertain" : "failed";
        item.error = error instanceof MetaError || (e as Error)?.constructor === Error ? (e as Error).message : "Error interno de OpenBulkAds.";
      }
      await save("applying");
      // Turning on stops at the first problem, before its adset or campaign. Turning off tries them all.
      if (on && item.result !== "done") break;
    }
    for (const item of items) if (item.result === "pending") item.result = "skipped";
    try {
      const rows = await patiently(() => readAds(deps, payload.account, payload.ads));
      const seen = new Map<string, string>(rows.flatMap((ad: any) => [ad, ad.adset, ad.campaign].map((row: any) => [String(row.id), row.status] as [string, string])));
      for (const item of items) {
        const ok = seen.get(item.id) === wanted;
        if (ok && item.result === "uncertain") { item.result = "done"; delete item.error; }
        else if (!ok && item.result === "done") { item.result = "uncertain"; item.error = "Meta aceptó el cambio pero todavía no lo muestra."; }
      }
      state.verified = true;
    } catch { state.verified = false; }
  } finally {
    delete state.waitUntil;
    state.stage = "done";
    await save(items.some((i) => i.result === "uncertain") ? "uncertain" : items.every((i) => i.result === "done") ? "done" : "failed").finally(() => control?.finish());
  }
}

export async function describeChange(deps: StatusDeps, id: string) {
  const { job, payload, state } = await findChange(deps, id);
  const stale = job.status === "applying" && deps.now() > Math.max(job.updated, state.waitUntil || 0) + STALE_MS;
  const pending = job.status === "pending_approval";
  const expired = pending && !(Date.parse(state.expiresAt || "") >= deps.now());
  return {
    changeId: id, action: payload.action, account: payload.account, status: expired ? "expired" : stale ? "interrupted" : job.status,
    ...(pending && !expired ? { expiresAt: state.expiresAt, preview: state.preview } : {}),
    ...(state.items ? { items: state.items } : {}),
    ...(state.verified !== undefined ? { verified: state.verified } : {}),
    ...(state.waitUntil && !stale ? { waitingUntil: new Date(state.waitUntil).toISOString() } : {}),
  };
}
