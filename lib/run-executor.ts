import { canResumeRejectedJob } from "./media-retry";

// Server-side port of the browser's resumeRun: drives every job of a run to completion
// without a tab open. Same jobs, same claims, so a browser and a server run never double-write.

export type RunJob = { id: string; kind: string; status: string; payload: any; state: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type JobView = { id: string; status: string; state: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
export type RunDeps = {
  listRunJobs(user: string, runId: string): Promise<RunJob[]>;
  createJob(user: string, payload: any): Promise<JobView>; // eslint-disable-line @typescript-eslint/no-explicit-any
  advanceJob(user: string, jobId: string, retryPreparation?: boolean): Promise<JobView>;
  sleep(ms: number): Promise<void>;
  authorize?(user: string, plan: RunJob): Promise<void>;
};
export type RunAd = { name: string; jobId?: string; status: string; adId?: string; error?: string };
export type RunResult = { runId: string; name: string; status: "done" | "partial" | "failed"; campaignId?: string; adsetIds: string[]; ads: RunAd[]; error?: string };

const MAX_STEPS = 200;

// Owner-scoped jobs of one run, parsed.
export async function listRunJobs(user: string, runId: string): Promise<RunJob[]> {
  const { repositories } = await import("./repositories");
  const rows = await (await repositories()).jobs.listRun(user, runId);
  return rows
    .map((row) => ({ id: row.id, kind: row.kind, status: row.status, payload: JSON.parse(row.payload), state: JSON.parse(row.state) }))
    .filter((job) => job.payload.runId === runId);
}

async function defaultDeps(): Promise<RunDeps> {
  const [{ createJob }, { advanceJob }, { meta }, { createReadMemo }] = await Promise.all([import("./job-create"), import("./job-runner"), import("./server"), import("./meta-read-memo")]);
  // Ads of one run share their adset and model: check each once, not once per ad.
  const remember = createReadMemo(2 * 60_000);
  return {
    listRunJobs,
    authorize: (user, plan) => import("./run-approval").then(({ authorizeRun }) => authorizeRun(user, plan)),
    createJob: async (user, payload) => createJob(user, payload, undefined, remember(await meta(user))),
    advanceJob: (user, jobId, retry) => advanceJob(user, jobId, retry),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

// Advances one job until it settles. Cooldowns (thrown before the claim) and Meta's
// video processing (status "waiting") are waited out instead of failing the run.
async function settle(user: string, job: JobView, deps: RunDeps): Promise<JobView> {
  let current = job;
  if (current.status === "failed" && canResumeRejectedJob({ ...current, kind: (job as RunJob).kind })) current = await step(user, current.id, deps, true);
  for (let i = 0; i < MAX_STEPS && ["ready", "waiting"].includes(current.status); i++) {
    if (current.status === "waiting") await deps.sleep(Math.min(60000, Math.max(10000, (Number(current.state?.wait) || 10) * 1000)));
    current = await step(user, current.id, deps, false);
  }
  return current;
}

async function step(user: string, jobId: string, deps: RunDeps, retry: boolean): Promise<JobView> {
  for (let i = 0; ; i++) {
    try {
      return await deps.advanceJob(user, jobId, retry);
    } catch (e) {
      const error = e as { code?: number; wait?: number };
      if (error.code !== 429 || !error.wait || i >= MAX_STEPS) throw e;
      await deps.sleep((error.wait + 1) * 1000);
    }
  }
}

async function create(user: string, payload: any, deps: RunDeps): Promise<JobView> { // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let i = 0; ; i++) {
    try {
      return await deps.createJob(user, payload);
    } catch (e) {
      const error = e as { code?: number; wait?: number };
      if (error.code !== 429 || !error.wait || i >= MAX_STEPS) throw e;
      await deps.sleep((error.wait + 1) * 1000);
    }
  }
}

export async function executeRun(user: string, runId: string, injected?: RunDeps): Promise<RunResult> {
  const base = injected || (await defaultDeps());
  const operations = await base.listRunJobs(user, runId);
  const planJob = operations.find((job) => job.kind === "run-plan" && job.payload.runId === runId);
  if (!planJob) throw new Error("Carga inexistente.");
  if (planJob.status !== "done") throw new Error("La carga requiere aprobación desde Historial.");
  await base.authorize?.(user, planJob);
  const deps: RunDeps = {
    ...base,
    advanceJob: async (owner, id, retry) => {
      await base.authorize?.(owner, planJob);
      return base.advanceJob(owner, id, retry);
    },
  };
  const plan = planJob.payload;
  const result: RunResult = { runId, name: plan.runName || plan.campaignName || "", status: "done", adsetIds: [], ads: [] };
  if (plan.placement === "audiences") {
    const {runAudiences} = await import("./audience-run");
    const {repositories} = await import("./repositories");
    const {meta} = await import("./server");
    const {authorizeRun} = await import("./run-approval");
    const {invalidateReads} = await import("./mcp/context");
    try {
      return await runAudiences(user, planJob, result, (await repositories()).jobs, await meta(user), () => authorizeRun(user, planJob));
    } finally {
      invalidateReads(user);
    }
  }
  const groups = plan.placement === "ads" ? [] : plan.structureGroups?.length ? plan.structureGroups : [{ key: "legacy", name: plan.adsetName }];
  const targetSets = new Map<string, string>();
  let targetCampaign = plan.campaign;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const kind = plan.placement === "campaign" && i === 0 ? "template" : "adset-copy";
    const payload = kind === "template"
      ? { kind, runId, runName: plan.runName, runIndex: 1, runTotal: plan.runTotal, account: plan.account, campaign: plan.campaign, name: plan.campaignName, adsetIds: [plan.adset], adsetName: group.name }
      : { kind, runId, runName: plan.runName, runIndex: i + 1, runTotal: plan.runTotal, account: plan.account, campaign: targetCampaign, adset: plan.adset, name: group.name };
    if (plan.audiences) Object.assign(payload, {audiences:plan.audiences});
    let structure: JobView | undefined = operations.find((job) => job.kind === kind && Number(job.payload.runIndex) === i + 1);
    try {
      if (!structure) structure = { ...(await create(user, payload, deps)), kind } as JobView;
      if (structure.status !== "done") structure = await settle(user, { ...structure, kind } as RunJob, deps);
    } catch (e) {
      return { ...result, status: "failed", error: (e as Error).message };
    }
    if (structure.status !== "done") return { ...result, status: "failed", error: structure.state?.error || "La estructura requiere revisión." };
    if (kind === "template") targetCampaign = structure.state.campaignId;
    const target = kind === "template" ? structure.state.copiedSets?.[0]?.id : structure.state.adsetId;
    if (!targetCampaign || !target) return { ...result, status: "failed", error: "No se encontró la estructura de destino de la carga." };
    targetSets.set(group.key, target);
    result.adsetIds.push(target);
  }
  if (plan.placement !== "ads") result.campaignId = targetCampaign;
  const planned = [...plan.ads].sort((a, b) => a.runIndex - b.runIndex);
  for (const adPayload of planned) {
    const payload = { ...adPayload, adset: plan.placement === "ads" ? adPayload.adset : targetSets.get(adPayload.targetGroup || groups[0]?.key) };
    let job: JobView | undefined = operations.find((candidate) => candidate.kind === "ad" && candidate.payload.runIndex === payload.runIndex);
    try {
      if (!job) job = await create(user, payload, deps);
      if (job.status !== "done") job = await settle(user, { ...job, kind: "ad" } as RunJob, deps);
      result.ads.push({ name: payload.name, jobId: job.id, status: job.status, ...(job.state?.adId ? { adId: job.state.adId } : {}), ...(job.status !== "done" ? { error: job.state?.error || "El anuncio requiere revisión." } : {}) });
    } catch (e) {
      result.ads.push({ name: payload.name, ...(job ? { jobId: job.id } : {}), status: "failed", error: (e as Error).message });
    }
  }
  if (result.ads.some((ad) => ad.status !== "done")) result.status = "partial";
  return result;
}

export async function runAndRecord(run: () => Promise<{ status: string; error?: string }>, record: (error: string | undefined) => Promise<void>) {
  await record(undefined);
  try {
    const result = await run();
    if (result.status === "failed") await record(result.error || "La carga falló.");
  } catch (e) {
    await record((e as Error).message || "La carga falló.");
  }
}
