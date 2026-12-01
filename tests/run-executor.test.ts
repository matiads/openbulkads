import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareRunStart } from "../lib/run-approval";
import { configuredMcpAccounts, requireMcpAccount } from "../lib/mcp/scope";
import { executeRun, type RunDeps, type RunJob } from "../lib/run-executor";

const RUN = "11111111-1111-4111-8111-111111111111";
const ad = (runIndex: number, name: string) => ({ kind: "ad", runId: RUN, runName: "Cyber", runIndex, runTotal: 4, account: "act_1", adset: "2", name, source: "drive", mediaType: "image", drive: "https://drive.google.com/file/d/x/view", targetGroup: "single" });
const plan = { kind: "run-plan", runId: RUN, runName: "Cyber", runTotal: 4, account: "act_1", campaign: "1", adset: "2", placement: "campaign", campaignName: "Cyber - Remera", adsetName: "Remera", structureGroups: [{ key: "single", name: "Remera", rowKeys: ["a", "b"] }], ads: [ad(3, "b"), ad(2, "a")] };

// In-memory fake of the job store: each advance moves a job one stage until it is done.
function harness(options: { script?: Record<string, Array<"cooldown" | "waiting" | "fail" | "ready">>; existing?: RunJob[] } = {}) {
  const jobs: RunJob[] = [{ id: "plan", kind: "run-plan", status: "done", payload: plan, state: { stage: "planned" } }, ...(options.existing || [])];
  const script = options.script || {};
  const calls: string[] = [];
  const sleeps: number[] = [];
  let seq = 0;
  const deps: RunDeps = {
    listRunJobs: async () => jobs.map((j) => structuredClone(j)),
    createJob: async (_user, payload) => {
      const job: RunJob = { id: `job${++seq}`, kind: payload.kind, status: "ready", payload, state: {} };
      jobs.push(job);
      calls.push(`create:${payload.kind}:${payload.name}${payload.adset ? "@" + payload.adset : ""}`);
      return { id: job.id, status: job.status, state: job.state };
    },
    advanceJob: async (_user, jobId, retry) => {
      const job = jobs.find((j) => j.id === jobId)!;
      calls.push(`advance:${job.payload.name}${retry ? ":retry" : ""}`);
      if (retry) job.status = "ready";
      const step = script[job.payload.name]?.shift();
      if (step === "cooldown") throw Object.assign(new Error("Meta necesita una pausa."), { code: 429, wait: 7 });
      if (step === "waiting") { job.status = "waiting"; job.state = { ...job.state, wait: 3 }; return { id: job.id, status: job.status, state: job.state }; }
      if (step === "fail") { job.status = "failed"; job.state = { stage: "prepare", error: "Meta rechazó el creativo." }; return { id: job.id, status: job.status, state: job.state }; }
      if (step === "ready") return { id: job.id, status: "ready", state: job.state };
      job.status = "done";
      job.state = job.kind === "template" ? { stage: "done", campaignId: "C9", copiedSets: [{ id: "S9", name: "Remera" }] } : { stage: "done", adId: `ad-${job.payload.name}` };
      return { id: job.id, status: job.status, state: job.state };
    },
    sleep: async (ms) => { sleeps.push(ms); },
  };
  return { deps, calls, sleeps, jobs };
}

test("creates the campaign structure first and then each ad inside the copied adset, in run order", async () => {
  const { deps, calls } = harness();
  const result = await executeRun("alice", RUN, deps);
  assert.deepEqual(calls, ["create:template:Cyber - Remera", "advance:Cyber - Remera", "create:ad:a@S9", "advance:a", "create:ad:b@S9", "advance:b"]);
  assert.equal(result.status, "done");
  assert.equal(result.campaignId, "C9");
  assert.deepEqual(result.adsetIds, ["S9"]);
  assert.deepEqual(result.ads, [{ name: "a", jobId: "job2", status: "done", adId: "ad-a" }, { name: "b", jobId: "job3", status: "done", adId: "ad-b" }]);
});

test("waits out an OpenBulkAds cooldown instead of failing the run", async () => {
  const { deps, sleeps } = harness({ script: { a: ["cooldown"] } });
  const result = await executeRun("alice", RUN, deps);
  assert.equal(result.status, "done");
  assert.ok(sleeps.includes(8000), `expected a 7s+1s cooldown sleep, got ${sleeps}`);
});

test("polls a waiting job (video processing) until it finishes", async () => {
  const { deps, sleeps } = harness({ script: { a: ["waiting", "waiting"] } });
  const result = await executeRun("alice", RUN, deps);
  assert.equal(result.status, "done");
  assert.deepEqual(sleeps.filter((ms) => ms >= 10000), [10000, 10000]);
});

test("keeps creating the remaining ads when one ad fails and reports the failure", async () => {
  const { deps, calls } = harness({ script: { a: ["fail"] } });
  const result = await executeRun("alice", RUN, deps);
  assert.equal(result.status, "partial");
  assert.ok(calls.includes("create:ad:b@S9"));
  assert.deepEqual(result.ads.map((a) => [a.name, a.status, a.error]), [["a", "failed", "Meta rechazó el creativo."], ["b", "done", undefined]]);
});

test("stops before creating ads when the campaign structure fails", async () => {
  const { deps, calls } = harness({ script: { "Cyber - Remera": ["fail"] } });
  const result = await executeRun("alice", RUN, deps);
  assert.equal(result.status, "failed");
  assert.equal(result.error, "Meta rechazó el creativo.");
  assert.ok(!calls.some((c) => c.startsWith("create:ad")));
});

test("re-running reuses finished jobs and retries a failed Drive download with retryPreparation", async () => {
  const existing: RunJob[] = [
    { id: "t", kind: "template", status: "done", payload: { kind: "template", runIndex: 1, name: "Cyber - Remera" }, state: { stage: "done", campaignId: "C9", copiedSets: [{ id: "S9" }] } },
    { id: "ja", kind: "ad", status: "failed", payload: { ...ad(2, "a"), adset: "S9" }, state: { stage: "prepare", error: "No se pudo descargar de Drive. Revisá el acceso mediante enlace." } },
    { id: "jb", kind: "ad", status: "done", payload: { ...ad(3, "b"), adset: "S9" }, state: { stage: "done", adId: "ad-b" } },
  ];
  const { deps, calls } = harness({ existing });
  const result = await executeRun("alice", RUN, deps);
  assert.deepEqual(calls, ["advance:a:retry"]);
  assert.equal(result.status, "done");
  assert.deepEqual(result.ads.map((a) => a.adId), ["ad-a", "ad-b"]);
});

test("does not retry a failure that could duplicate objects in Meta", async () => {
  const existing: RunJob[] = [
    { id: "t", kind: "template", status: "done", payload: { kind: "template", runIndex: 1, name: "Cyber - Remera" }, state: { stage: "done", campaignId: "C9", copiedSets: [{ id: "S9" }] } },
    { id: "ja", kind: "ad", status: "uncertain", payload: { ...ad(2, "a"), adset: "S9" }, state: { stage: "ad", error: "Respuesta ambigua de Meta." } },
  ];
  const { deps, calls } = harness({ existing });
  const result = await executeRun("alice", RUN, deps);
  assert.ok(!calls.includes("advance:a") && !calls.includes("advance:a:retry"));
  assert.deepEqual(result.ads[0], { name: "a", jobId: "ja", status: "uncertain", error: "Respuesta ambigua de Meta." });
  assert.equal(result.status, "partial");
});

test("rejects an unknown run", async () => {
  const { deps } = harness();
  await assert.rejects(executeRun("alice", "22222222-2222-4222-8222-222222222222", { ...deps, listRunJobs: async () => [] }), /Carga inexistente/);
});

test("only the owner can approve the pending run once; Historial and retries keep the same jobs", async () => {
  const { jobs, calls, deps } = harness();
  jobs[0].status = "pending_approval";
  jobs[0].state = { approval: { source: "mcp", expiresAt: "2026-12-03T00:00:00Z" } };
  let authorized = true;
  const authorization = {
    list: async (user: string) => user === "alice" ? jobs.map((job) => structuredClone(job)) : [],
    authorize: async () => requireMcpAccount(authorized ? ["act_1"] : [], "act_1"),
    now: () => Date.parse("2026-12-02T00:00:00Z"),
    confirm: async () => {
      if (jobs[0].status !== "pending_approval") return false;
      jobs[0].status = "done";
      return true;
    },
  };
  await assert.rejects(executeRun("alice", RUN, deps), /requiere aprobación/);
  await assert.rejects(prepareRunStart("bob", RUN, "approve", authorization), /inexistente/);
  await assert.rejects(prepareRunStart("alice", RUN, "retry", authorization), /Aprobá el plan/);
  await assert.rejects(prepareRunStart("alice", RUN, "approve", { ...authorization, now: () => Date.parse("2026-12-04") }), /venció/);
  authorized = false;
  await assert.rejects(prepareRunStart("alice", RUN, "approve", authorization), /no está habilitada/);
  assert.equal(calls.length, 0);
  authorized = true;
  const approvals = await Promise.allSettled([
    prepareRunStart("alice", RUN, "approve", authorization),
    prepareRunStart("alice", RUN, "approve", authorization),
  ]);
  assert.equal(approvals.filter((result) => result.status === "fulfilled").length, 1);
  const initial = await executeRun("alice", RUN, deps);
  assert.equal(initial.status, "done");
  await prepareRunStart("alice", RUN, "retry", authorization);
  assert.deepEqual((await executeRun("alice", RUN, deps)).ads, initial.ads);
  assert.equal(calls.filter((call) => call.startsWith("create:")).length, 3);
});

test("MCP account configuration fails closed and normalizes numeric IDs", () => {
  assert.deepEqual(configuredMcpAccounts(undefined), []);
  assert.deepEqual(configuredMcpAccounts("act_2, invalid"), []);
  assert.deepEqual(configuredMcpAccounts("2, act_2, 3"), ["act_2", "act_3"]);
});
