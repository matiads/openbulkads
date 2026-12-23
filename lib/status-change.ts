import { createHash, randomBytes } from "node:crypto";
import { account, MetaError } from "./meta-core";
import { moneyIn, renderActivation, type ActivationView } from "./mcp/status-preview";
import { CREATIVE_FIELDS } from "./model";
import { isBlocked, openLinks, outsideChecks, ownChecks, PIECE_FIELDS, readContent, renderReview, REVIEW_ADSET_FIELDS, REVIEW_CREATIVE_FIELDS, REVIEW_FIELDS, type AdContent, type Check } from "./ad-check";
import type { LinkResult } from "./public-link";

/* eslint-disable @typescript-eslint/no-explicit-any */
// Turning ads on and off. Off runs at once; on needs a review of every ad and a stored preview the owner approved.
// These jobs never use the "ready"/"working" statuses, so the upload engine cannot pick them up or wait on them.

export const STATUS_CHANGE = "status-change";
export const MAX_STATUS_ADS = 20;
const MAX_PAUSED_PARENTS = 5;
const MAX_COMPARED_ADSETS = 5;
const PREVIEW_TTL_MS = 2 * 60 * 60_000;
// Turning off is worth waiting for. An approval to spend should not take effect much later.
const PAUSE_PATIENCE_MS = 60 * 60_000;
const ACTIVATE_PATIENCE_MS = 10 * 60_000;
const STALE_MS = 5 * 60_000;
const REPLY_WITHIN_MS = 25_000;
// Meta needs a while to start showing an ad, so asking earlier would only spend its limits.
const DELIVERY_AFTER_MS = 30 * 60_000;

type Level = "ad" | "adset" | "campaign";
export type StatusTarget = { id: string; level: Level; name: string };
export type StatusItem = StatusTarget & { result: "pending" | "done" | "failed" | "uncertain" | "skipped"; error?: string };
type Payload = { kind: typeof STATUS_CHANGE; action: "on" | "off"; name: string; account: string; ads: string[]; withParents?: boolean; targets: StatusTarget[] };
// What the review needs until the agent has looked at the images.
type Review = { base: string; fingerprint: string; contents: AdContent[]; checks: Check[][]; siblings: number; links: string[]; toReview: unknown[]; looked?: boolean };
type Delivery = { checkedAt: string; ads: { id: string; name: string; delivery: string; impressionsToday?: number; problem?: string }[] };
type State = { stage: string; review?: Review; delivery?: Delivery; expiresAt?: string; preview?: string; approvedAt?: string; approvedVia?: string; items?: StatusItem[]; verified?: boolean; waitUntil?: number };
export type StatusJob = { id: string; kind: string; status: string; updated: number; payload: string; state: string };
export type StatusDeps = {
  user: string;
  // Never the remembered reader: the state of an ad must be the one Meta has now.
  call(path: string, params?: Record<string, any>, method?: string): Promise<any>;
  openLink(link: string): Promise<LinkResult>;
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
const FULL_AD_FIELDS = `${AD_FIELDS.replace("end_time}", `end_time,${REVIEW_ADSET_FIELDS}}`)},${REVIEW_FIELDS},creative{${CREATIVE_FIELDS},${REVIEW_CREATIVE_FIELDS}}`;
const SIBLING_FIELDS = `id,name,status,adset{id,status},creative{${PIECE_FIELDS}}`;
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
async function readAds(deps: StatusDeps, act: string, ids: string[], fields = AD_FIELDS): Promise<any[]> {
  const page = await deps.call(act + "/ads", { fields, filtering: [{ field: "id", operator: "IN", value: ids }], limit: MAX_STATUS_ADS });
  const found = new Map<string, any>((page.data || []).map((ad: any) => [String(ad.id), ad]));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new Error(`No se encontraron en la cuenta estos anuncios (o están archivados): ${missing.join(", ")}. No se cambió nada.`);
  const ads = ids.map((id) => found.get(id));
  if (ads.some((ad) => !ad.status || !ad.adset?.id || !ad.adset.status || !ad.campaign?.id || !ad.campaign.status)) throw new Error("Meta no informó el estado completo de los anuncios. No se cambió nada.");
  return ads;
}

const byId = (rows: any[]) => [...new Map<string, any>(rows.map((row) => [row.id, row])).values()];

async function describeActivation(deps: StatusDeps, act: string, ids: string[], withParents: boolean) {
  const [owner, ads] = await Promise.all([deps.call(act, { fields: "name,currency,account_status" }), readAds(deps, act, ids, FULL_AD_FIELDS)]);
  if (!owner.currency) throw new Error("Meta no informó la moneda de la cuenta. No se cambió nada.");
  const adsets = byId(ads.map((ad) => ad.adset)), campaigns = byId(ads.map((ad) => ad.campaign));
  for (const parent of [...adsets, ...campaigns]) if (!["ACTIVE", "PAUSED"].includes(parent.status)) throw new Error(`"${parent.name}" está archivado o eliminado: sus anuncios no se pueden encender.`);
  const off = (rows: any[]) => rows.filter((row) => row.status === "PAUSED");
  const offAdsets = withParents ? off(adsets) : [], offCampaigns = withParents ? off(campaigns) : [];
  if (offAdsets.length + offCampaigns.length > MAX_PAUSED_PARENTS) throw new Error(`Hay más de ${MAX_PAUSED_PARENTS} campañas y conjuntos en pausa. Separá el pedido en partes.`);
  const turningOn = new Set([...offAdsets, ...offCampaigns].map((row) => row.id));
  // A paused campaign or adset can hold other ads that are on: they would start spending too.
  const parents = [...offCampaigns.map((c) => c.id), ...byId(ads.filter((ad) => turningOn.has(ad.adset.id) && !turningOn.has(ad.campaign.id)).map((ad) => ad.adset)).map((s) => s.id)];
  const siblings: any[] = [], pages = new Map<string, any>();
  const adsOf = async (parent: string) => { if (!pages.has(parent)) pages.set(parent, await deps.call(parent + "/ads", { fields: SIBLING_FIELDS, limit: 200 })); return pages.get(parent); };
  for (const parent of parents) {
    const page = await adsOf(parent);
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
  const base = renderActivation(view), contents = ads.map(readContent), checks = ads.map((ad, i) => ownChecks(ad, contents[i], view.account.active, view.now));
  // What the owner approves and the agent looked at. Temporary image addresses stay out: they change on every read.
  const fingerprint = createHash("sha256").update(JSON.stringify([base, targets, contents, checks])).digest("hex");
  return {
    targets, base, contents, checks, fingerprint, siblings: view.siblings.length,
    // Only for the preview: activation repeats what can stop an ad, not these reads.
    outside: () => outsideChecks(deps, {
      account: act, ads, contents, money: moneyIn(owner.currency),
      neighbours: async (adset) => {
        const cached = pages.get(adset), whole = pages.get(String(ads.find((ad) => ad.adset.id === adset)?.campaign.id));
        if (!cached && whole) return (whole.data || []).filter((ad: any) => ad.adset?.id === adset);
        if (!cached && adsets.length > MAX_COMPARED_ADSETS) return undefined;
        const page = await adsOf(adset);
        return page.paging?.next ? undefined : page.data || [];
      },
    }),
  };
}

const title = (action: "on" | "off", targets: StatusTarget[]) => {
  const ads = targets.filter((t) => t.level === "ad");
  const what = ads.length === 1 ? ads[0].name : ads.length ? `${ads.length} anuncios` : targets[0].name;
  return `${action === "on" ? "Encender" : "Apagar"} · ${what}`;
};

export async function previewActivation(deps: StatusDeps, input: { account: string; ads: string[]; withParents: boolean }) {
  const act = account(input.account), ads = [...new Set(input.ads)];
  const found = await describeActivation(deps, act, ads, input.withParents), { targets, base, contents, fingerprint, siblings } = found;
  if (!targets.length) return { status: "nothing_to_do", preview: base };
  const outside = await found.outside();
  const checks = found.checks.map((own, i) => [...own, ...outside.checks[i]]);
  const preview = `${base}\n\n${renderReview(contents, checks, siblings)}`;
  // Nothing is stored, so there is nothing to approve: it has to be fixed, or asked for without the ad in red.
  if (isBlocked(checks)) return { status: "blocked", preview };
  const now = deps.now(), id = newId(), expiresAt = new Date(now + PREVIEW_TTL_MS).toISOString();
  const payload: Payload = { kind: STATUS_CHANGE, action: "on", name: title("on", targets), account: act, ads, withParents: input.withParents, targets };
  const state: State = { stage: "needs_review", expiresAt, preview, review: { base, fingerprint, contents, checks, siblings, links: outside.links, toReview: outside.toReview } };
  await deps.jobs.create({ id, owner: deps.user, kind: STATUS_CHANGE, payload: JSON.stringify(payload), state: JSON.stringify(state), status: "pending_approval", created: now, updated: now });
  return { changeId: id, status: "needs_review", expiresAt, today: new Date(now).toISOString().slice(0, 10), toReview: outside.toReview };
}

export type LookResult = { result: "ok" | "warn" | "stop"; note?: string };
export type Look = { ad: string; image: LookResult; coherence: LookResult };
// The part of the review that needs eyes: the agent looks at each image and says what it found.
export async function reviewActivation(deps: StatusDeps, id: string, looks: Look[]) {
  const { job, payload, state } = await findChange(deps, id);
  if (job.status !== "pending_approval" || !state.review || state.review.looked) throw new MetaError("Este cambio no está esperando la revisión de imágenes. Mirá cómo quedó con get_change.", 409);
  if (!(Date.parse(state.expiresAt || "") >= deps.now())) throw new MetaError("La vista previa venció. Pedí una nueva.", 409);
  const byAd = new Map(looks.map((look) => [look.ad, look]));
  if (byAd.size !== looks.length || looks.length !== payload.ads.length || payload.ads.some((ad) => !byAd.has(ad))) throw new Error("Pasá la revisión de cada anuncio de toReview, una sola vez.");
  const { base, contents, siblings } = state.review;
  const checks = state.review.checks.map((rows, i) => {
    const look = byAd.get(contents[i].id)!;
    return [...rows, { name: "Imagen", level: look.image.result, note: look.image.note || "sin observaciones" }, { name: "Coherencia", level: look.coherence.result, note: look.coherence.note || "todo habla de lo mismo" }];
  });
  const blocked = isBlocked(checks), preview = `${base}\n\n${renderReview(contents, checks, siblings)}`;
  const next: State = { ...state, stage: blocked ? "blocked" : "pending_approval", preview, review: { ...state.review, checks, looked: true, toReview: [] } };
  if (!await deps.jobs.update(id, deps.user, { state: JSON.stringify(next), status: blocked ? "failed" : "pending_approval", updated: deps.now(), expectedStatuses: ["pending_approval"] })) throw new MetaError("Este cambio ya se usó.", 409);
  return blocked ? { changeId: id, status: "blocked", preview } : { changeId: id, status: "pending_approval", expiresAt: state.expiresAt, preview };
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
  const review = state.review;
  if (!review?.looked) throw new MetaError("Falta revisar las imágenes con review_activation y mostrarle el preview al titular.", 409);
  const control = register(scopeOf(deps.user, payload.account));
  let next: State;
  try {
    const [current, pages] = await Promise.all([describeActivation(deps, payload.account, payload.ads, Boolean(payload.withParents)), openLinks(deps, review.links)]);
    // What the owner approved is exactly what they saw: any difference needs a new yes.
    if (current.fingerprint !== review.fingerprint) throw new MetaError("Algo cambió en Meta desde la vista previa. No se encendió nada: pedí una nueva y mostrásela al titular.", 409);
    const broken = [...pages].find(([, page]) => page.result === "missing");
    if (broken) throw new MetaError(`La página de destino dejó de abrir: ${broken[0]}. No se encendió nada.`, 409);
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

const DELIVERY: Record<string, string> = {
  DISAPPROVED: "Meta lo rechazó", WITH_ISSUES: "Meta informa un problema", PENDING_BILLING_INFO: "falta información de pago en la cuenta", PENDING_REVIEW: "Meta todavía lo está revisando", IN_PROCESS: "Meta todavía lo está procesando",
  PAUSED: "está apagado", ADSET_PAUSED: "su conjunto está en pausa", CAMPAIGN_PAUSED: "su campaña está en pausa",
};
// One look at Meta after turning on: did it start? The answer is kept, so asking again costs nothing. It never turns anything off.
export async function checkDelivery(deps: StatusDeps, id: string) {
  const { job, payload, state } = await findChange(deps, id);
  if (state.delivery) return { changeId: id, ...state.delivery };
  if (payload.action !== "on" || !["done", "uncertain"].includes(job.status)) throw new MetaError("Este cambio no terminó de encender anuncios. Mirá cómo quedó con get_change.", 409);
  const from = Date.parse(state.approvedAt || "") + DELIVERY_AFTER_MS;
  if (!(deps.now() >= from)) return { changeId: id, status: "too_early", checkFrom: new Date(from).toISOString() };
  const ads = await readAds(deps, payload.account, payload.ads);
  let shown: Map<string, number> | undefined;
  try {
    const page = await deps.call(payload.account + "/insights", { level: "ad", fields: "ad_id,impressions", date_preset: "today", filtering: [{ field: "ad.id", operator: "IN", value: payload.ads }], limit: MAX_STATUS_ADS });
    shown = new Map((page.data || []).map((row: any) => [String(row.ad_id), Number(row.impressions) || 0]));
  } catch (e) { if (e instanceof MetaError && e.wait) throw e; }
  const delivery: Delivery = { checkedAt: new Date(deps.now()).toISOString(), ads: ads.map((ad) => {
    const count = shown ? shown.get(String(ad.id)) || 0 : undefined;
    const problem = ad.effective_status === "ACTIVE" ? (count === 0 ? "está encendido pero hoy todavía no se mostró" : undefined) : DELIVERY[ad.effective_status] || `estado ${ad.effective_status || "desconocido"}`;
    return { id: String(ad.id), name: String(ad.name || ad.id), delivery: String(ad.effective_status || ""), ...(count !== undefined ? { impressionsToday: count } : {}), ...(problem ? { problem } : {}) };
  }) };
  await deps.jobs.update(id, deps.user, { state: JSON.stringify({ ...state, delivery }), updated: deps.now(), expectedStatuses: ["done", "uncertain"] });
  return { changeId: id, ...delivery };
}

export async function describeChange(deps: StatusDeps, id: string) {
  const { job, payload, state } = await findChange(deps, id);
  const stale = job.status === "applying" && deps.now() > Math.max(job.updated, state.waitUntil || 0) + STALE_MS;
  const pending = job.status === "pending_approval";
  const expired = pending && !(Date.parse(state.expiresAt || "") >= deps.now());
  return {
    changeId: id, action: payload.action, account: payload.account, status: expired ? "expired" : stale ? "interrupted" : state.stage === "blocked" ? "blocked" : pending && !state.review?.looked ? "needs_review" : job.status,
    ...(pending && !expired ? { expiresAt: state.expiresAt, ...(state.review?.looked ? { preview: state.preview } : { today: new Date(deps.now()).toISOString().slice(0, 10), toReview: state.review?.toReview }) } : {}),
    ...(state.stage === "blocked" ? { preview: state.preview } : {}),
    ...(state.delivery ? { delivery: state.delivery } : {}),
    ...(state.items ? { items: state.items } : {}),
    ...(state.verified !== undefined ? { verified: state.verified } : {}),
    ...(state.waitUntil && !stale ? { waitingUntil: new Date(state.waitUntil).toISOString() } : {}),
  };
}
