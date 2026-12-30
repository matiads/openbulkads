import { test } from "node:test";
import assert from "node:assert/strict";
import { runTools } from "../lib/mcp/tools-run";
import type { McpContext, McpSession } from "../lib/mcp/context";

const SECRET = "k".repeat(40);
const MODEL_AD = {
  id: "900000000000007", name: "20260417 - PAUTA - REMERA TERMICA", status: "ACTIVE", account_id: "900000000000001",
  campaign: { id: "900000000000008", name: "Ventas - Remera Térmica", objective: "OUTCOME_SALES", status: "ACTIVE", daily_budget: "1000000" },
  adset: { id: "900000000000003", name: "Remera Termica - Videos", destination_type: "UNDEFINED" },
  creative: { id: "900000000000012", name: "c", account_id: "900000000000001", object_story_spec: { page_id: "900000000000002", instagram_user_id: "900000000000014", video_data: { video_id: "1", title: "4.9/5", message: "Todo lo que necesitás", call_to_action: { type: "SHOP_NOW", value: { link: "https://shop.example/sample-shirt/" } } } } },
};
const MESSAGE = "CYBER DEMO 🔥\n\n✅ 35% OFF por transferencia";
const input = (over: Record<string, unknown> = {}) => ({
  account: "act_900000000000001",
  modelAd: "900000000000007",
  campaignName: "Cyber Demo - Sample Shirt",
  adsetName: "Sample Shirt",
  message: MESSAGE,
  title: "CYBER DEMO 🔥 35% OFF x transferencia",
  link: "https://shop.example/",
  ads: [
    { name: "Demo Sale - Sample Shirt-1", type: "image", drive: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" },
    { name: "Demo Sale-Sample Shirt-Video", type: "video", drive: "https://drive.google.com/file/d/1examplevideoxxxxxxxxxxxxxxxxxx/view" },
  ],
  ...over,
});

function harness(options: { model?: any; now?: number; jobs?: any[]; reject?: (payload: any) => string | undefined; adsets?: Record<string, any> } = {}) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const created: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const prepared: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const started: string[] = [];
  const jobs = options.jobs || [];
  const session: McpSession = {
    user: "alice",
    call: async (path: string) => {
      if (path === MODEL_AD.id) return options.model || MODEL_AD;
      if (options.adsets?.[path]) return options.adsets[path];
      throw new Error(`unexpected ${path}`);
    },
    selectedAccounts: async () => ["act_900000000000001", "act_1"],
    planSecret: SECRET,
    now: () => options.now ?? Date.parse("2026-10-30T12:00:00Z"),
    prepareJob: async (payload) => { prepared.push(payload); const error = options.reject?.(payload); if (error) throw new Error(error); return { payload, state: {}, status: "ready" }; },
    submitRun: async (payload, approval) => {
      const value = payload as { runId: string };
      const previous = jobs.find((j) => j.kind === "run-plan" && j.payload.runId === value.runId);
      if (previous) return previous;
      created.push(value);
      const job = { id: "plan-job", kind: "run-plan", status: "pending_approval", payload: value, state: { stage: "pending_approval", approval } };
      jobs.push(job);
      return job;
    },
    listRunJobs: async (runId) => jobs.filter((j) => j.payload.runId === runId),
    startRun: (runId) => { started.push(runId); },
  };
  const ctx: McpContext = { resolve: async () => session };
  const tool = (name: string) => runTools.find((t) => t.name === name)!;
  return { ctx, created, prepared, started, tool, session };
}

test("plan_campaign previews a new campaign copied from the model ad and creates nothing", async () => {
  const { ctx, created, tool } = harness();
  const result: any = await tool("plan_campaign").run(input(), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.match(result.planId, /^[a-f0-9]{32}$/);
  assert.equal(created.length, 0);
  assert.deepEqual(result.summary, {
    account: "act_900000000000001",
    model: { campaign: "Ventas - Remera Térmica", adset: "Remera Termica - Videos", ad: "20260417 - PAUTA - REMERA TERMICA" },
    placement: "campaign",
    kind: "Sitio web / conversiones",
    newCampaign: "Cyber Demo - Sample Shirt",
    newAdset: "Sample Shirt",
    budget: { dailyBudget: 10000 },
    status: "PAUSED",
    images: 1,
    videos: 1,
    existing: 0,
    cta: "SHOP_NOW",
    link: "https://shop.example/",
    identity: { page: "900000000000002", instagram: "900000000000014" },
    ads: [
      { name: "Demo Sale - Sample Shirt-1", source: "drive", type: "image", adset: "nuevo", cta: "SHOP_NOW", link: "https://shop.example/" },
      { name: "Demo Sale-Sample Shirt-Video", source: "drive", type: "video", adset: "nuevo", cta: "SHOP_NOW", link: "https://shop.example/" },
    ],
  });
  assert.equal(result.plan.ads[0].message, MESSAGE);
  assert.deepEqual(result.plan.ads.map((a: any) => [a.name, a.type]), [["Demo Sale - Sample Shirt-1", "image"], ["Demo Sale-Sample Shirt-Video", "video"]]); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(result.plan.expiresAt, "2026-10-31T12:00:00.000Z");
});

test("plan_campaign rejects what the upload form would reject", async () => {
  const { ctx, tool } = harness();
  const plan = tool("plan_campaign");
  const many = Array.from({ length: 21 }, (_, i) => ({ name: `a${i}`, type: "image", drive: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" }));
  await assert.rejects(plan.run(input({ ads: many }), ctx), /ads/);
  await assert.rejects(plan.run(input({ ads: [input().ads[0], input().ads[0]] }), ctx), /nombres de los anuncios/);
  await assert.rejects(plan.run(input({ ads: [{ name: "x", type: "image", drive: "https://example.com/x.jpg" }] }), ctx), /drive.google.com/);
  await assert.rejects(plan.run(input({ cta: "not a cta" }), ctx), /cta/);
  await assert.rejects(plan.run(input({ account: "act_999" }), ctx), /no está habilitada/);
  await assert.rejects(plan.run(input({ account: "act_1" }), ctx), /otra cuenta/);
  const carousel = { ...MODEL_AD, creative: { ...MODEL_AD.creative, asset_feed_spec: { images: [] } } };
  await assert.rejects(harness({ model: carousel }).tool("plan_campaign").run(input(), harness({ model: carousel }).ctx), /carrusel/);
});

const WA_MODEL = {
  ...MODEL_AD,
  campaign: { ...MODEL_AD.campaign, name: "WhatsApp - Portabilidad" },
  adset: { id: "900000000000005", name: "ADV", destination_type: "WHATSAPP" },
  creative: { id: "900000000000013", name: "c", account_id: "900000000000001", object_story_spec: { page_id: "900000000000002", link_data: { message: "Pasate a Claro", name: "✅ Planes desde $30.949 al mes", link: "https://api.whatsapp.com/send", call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } } } },
};
const DRIVE = "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view";

test("plan_campaign validates every ad through prepareJob and rejects with its error, creating nothing (S7)", async () => {
  const h = harness({ model: WA_MODEL, reject: (p) => (p.kind === "ad" && p.cta !== "WHATSAPP_MESSAGE" ? "WhatsApp requiere el botón Enviar mensaje por WhatsApp del anuncio base." : undefined) });
  await assert.rejects(h.tool("plan_campaign").run({ account: "act_900000000000001", modelAd: WA_MODEL.id, placement: "ads", cta: "SHOP_NOW", ads: [{ name: "story_claro_porta", type: "image", drive: DRIVE }] }, h.ctx), /WhatsApp requiere el botón/);
  assert.equal(h.created.length, 0);
  assert.equal(h.started.length, 0);
});

test("plan_campaign loads WhatsApp ads into the model's existing adset with the model copy by default (S7)", async () => {
  const h = harness({ model: WA_MODEL });
  const preview: any = await h.tool("plan_campaign").run({ account: "act_900000000000001", modelAd: WA_MODEL.id, placement: "ads", ads: [{ name: "story_claro_porta", type: "image", drive: DRIVE }, { name: "feed_claro_porta", creative: "777" }] }, h.ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(preview.summary.kind, "WhatsApp");
  assert.equal(preview.summary.placement, "ads");
  assert.equal(preview.summary.existing, 1);
  assert.equal(preview.summary.newCampaign, undefined);
  assert.deepEqual(h.prepared.map((p) => [p.kind, p.adset, p.source, p.cta]), [["run-plan", "900000000000005", undefined, undefined], ["ad", "900000000000005", "drive", "WHATSAPP_MESSAGE"], ["ad", "900000000000005", "existing", "WHATSAPP_MESSAGE"]]);
  await h.tool("execute_plan").run({ planId: preview.planId, plan: preview.plan }, h.ctx);
  const run = h.created[0];
  const ad = { kind: "ad", runId: run.runId, runName: "WhatsApp - Portabilidad · 2 anuncios", runTotal: 2, account: "act_900000000000001", adset: "900000000000005", page: "900000000000002", instagram: "", message: "Pasate a Claro", title: "✅ Planes desde $30.949 al mes", description: "", link: "https://api.whatsapp.com/send", urlTags: "", cta: "WHATSAPP_MESSAGE", model: "900000000000013" };
  assert.deepEqual(run, {
    kind: "run-plan", runId: run.runId, runName: "WhatsApp - Portabilidad · 2 anuncios", runTotal: 2, account: "act_900000000000001",
    campaign: "900000000000008", adset: "900000000000005", placement: "ads", structureGroups: [],
    ads: [
      { ...ad, runIndex: 1, name: "story_claro_porta", source: "drive", mediaType: "image", drive: DRIVE },
      { ...ad, runIndex: 2, name: "feed_claro_porta", source: "existing", creative: "777" },
    ],
  });
});

test("plan_campaign copies the model adset for a new adset and honors per-ad copy (S7)", async () => {
  const h = harness({ model: WA_MODEL });
  const preview: any = await h.tool("plan_campaign").run({ account: "act_900000000000001", modelAd: WA_MODEL.id, placement: "adset", adsetName: "ADV 2", ads: [{ name: "a", type: "video", drive: DRIVE, message: "Otro texto", title: "Otro título" }] }, h.ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(preview.summary.newAdset, "ADV 2");
  await h.tool("execute_plan").run({ planId: preview.planId, plan: preview.plan }, h.ctx);
  const run = h.created[0];
  assert.equal(run.placement, "adset");
  assert.equal(run.adsetName, "ADV 2");
  assert.equal(run.campaignName, undefined);
  assert.equal(run.runName, "WhatsApp - Portabilidad · 1 anuncio");
  assert.deepEqual(run.structureGroups, [{ key: "single", name: "ADV 2", rowKeys: ["a"] }]);
  assert.deepEqual([run.ads[0].runIndex, run.ads[0].targetGroup, run.ads[0].adset, run.ads[0].message, run.ads[0].title], [2, "single", "900000000000005", "Otro texto", "Otro título"]);
});

test("plan_campaign requires the names each structure creates and target adsets only for existing structures", async () => {
  const h = harness({ model: WA_MODEL });
  const base = { account: "act_900000000000001", modelAd: WA_MODEL.id, ads: [{ name: "a", type: "image", drive: DRIVE }] };
  await assert.rejects(h.tool("plan_campaign").run({ ...base, placement: "campaign", adsetName: "x" }, h.ctx), /campaignName/);
  await assert.rejects(h.tool("plan_campaign").run({ ...base, placement: "adset" }, h.ctx), /adsetName/);
  await assert.rejects(h.tool("plan_campaign").run({ ...base, placement: "adset", adsetName: "x", ads: [{ name: "a", type: "image", drive: DRIVE, adset: "5" }] }, h.ctx), /adset/);
  await assert.rejects(h.tool("plan_campaign").run({ ...base, placement: "ads", ads: [{ name: "a", drive: DRIVE }] }, h.ctx), /type/);
  assert.equal(h.created.length, 0);
});

test("execute_plan sends the same run shape to Historial and never starts it", async () => {
  const { ctx, created, started, tool } = harness();
  const preview: any = await tool("plan_campaign").run(input(), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  const result: any = await tool("execute_plan").run({ planId: preview.planId, plan: preview.plan }, ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(created.length, 1);
  const run = created[0];
  assert.match(run.runId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const ad = { kind: "ad", runId: run.runId, runName: "Cyber Demo - Sample Shirt", runTotal: 3, account: "act_900000000000001", adset: "900000000000003", targetGroup: "single", source: "drive", page: "900000000000002", instagram: "900000000000014", message: MESSAGE, title: "CYBER DEMO 🔥 35% OFF x transferencia", description: "", link: "https://shop.example/", urlTags: "", cta: "SHOP_NOW", model: "900000000000012" };
  assert.deepEqual(run, {
    kind: "run-plan", runId: run.runId, runName: "Cyber Demo - Sample Shirt", runTotal: 3, account: "act_900000000000001",
    campaign: "900000000000008", adset: "900000000000003", placement: "campaign", campaignName: "Cyber Demo - Sample Shirt", adsetName: "Sample Shirt",
    structureGroups: [{ key: "single", name: "Sample Shirt", rowKeys: ["Demo Sale - Sample Shirt-1", "Demo Sale-Sample Shirt-Video"] }],
    ads: [
      { ...ad, runIndex: 2, name: "Demo Sale - Sample Shirt-1", mediaType: "image", drive: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" },
      { ...ad, runIndex: 3, name: "Demo Sale-Sample Shirt-Video", mediaType: "video", drive: "https://drive.google.com/file/d/1examplevideoxxxxxxxxxxxxxxxxxx/view" },
    ],
  });
  assert.deepEqual(started, []);
  assert.deepEqual(result, { runId: run.runId, status: "pending_approval", name: "Cyber Demo - Sample Shirt" });
  // Executing the same approved plan again targets the same run, so jobs are reused, never duplicated.
  const again: any = await tool("execute_plan").run({ planId: preview.planId, plan: preview.plan }, ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(again.runId, run.runId);
  assert.equal(created.length, 1);
  const status = await tool("get_run").run({ runId: run.runId }, ctx) as { status: string };
  assert.equal(status.status, "pending_approval");
  await assert.rejects(tool("retry_run").run({ runId: run.runId }, ctx), /Aprobá el plan/);
  assert.deepEqual(started, []);
});

test("execute_plan refuses a plan that changed after the preview, a wrong planId or an expired plan", async () => {
  const { ctx, created, started, tool } = harness();
  const preview: any = await tool("plan_campaign").run(input(), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  await assert.rejects(tool("execute_plan").run({ planId: preview.planId, plan: { ...preview.plan, message: "otro copy" } }, ctx), /plan_campaign/);
  await assert.rejects(tool("execute_plan").run({ planId: "0".repeat(32), plan: preview.plan }, ctx), /plan_campaign/);
  const later = harness({ now: Date.parse("2026-11-01T12:00:00Z") });
  await assert.rejects(later.tool("execute_plan").run({ planId: preview.planId, plan: preview.plan }, later.ctx), /venció/);
  assert.equal(created.length + later.created.length, 0);
  assert.equal(started.length + later.started.length, 0);
});

const RUN = "11111111-1111-4111-8111-111111111111";
const runJobs = [
  { id: "p", kind: "run-plan", status: "done", payload: { kind: "run-plan", runId: RUN, runName: "Cyber", placement: "campaign", campaign: "10", adset: "20", account: "act_1", ads: [{ name: "a", runIndex: 2 }, { name: "b", runIndex: 3 }] }, state: { stage: "planned", approval: { source: "mcp" } } },
  { id: "t", kind: "template", status: "done", payload: { kind: "template", runId: RUN, runIndex: 1 }, state: { stage: "done", campaignId: "C9", copiedSets: [{ id: "S9" }] } },
  { id: "ja", kind: "ad", status: "done", payload: { kind: "ad", runId: RUN, runIndex: 2, name: "a" }, state: { stage: "done", adId: "A1" } },
  { id: "jb", kind: "ad", status: "waiting", payload: { kind: "ad", runId: RUN, runIndex: 3, name: "b" }, state: { stage: "video", note: "Meta está procesando el video." } },
];

test("get_run reports the created campaign, adset and each ad", async () => {
  const { ctx, tool } = harness({ jobs: runJobs });
  const result: any = await tool("get_run").run({ runId: RUN }, ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(result, {
    runId: RUN, name: "Cyber", status: "running", campaignId: "C9", adsetId: "S9",
    adsManager: "https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1&selected_campaign_ids=C9",
    ads: [{ name: "a", status: "done", adId: "A1" }, { name: "b", status: "waiting", stage: "video", note: "Meta está procesando el video." }],
  });
  const done = runJobs.map((j) => (j.id === "jb" ? { ...j, status: "failed", state: { stage: "creative", error: "Meta rechazó el creativo." } } : j));
  const partial: any = await harness({ jobs: done }).tool("get_run").run({ runId: RUN }, harness({ jobs: done }).ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(partial.status, "partial");
  assert.deepEqual(partial.ads[1], { name: "b", status: "failed", stage: "creative", error: "Meta rechazó el creativo." });
  await assert.rejects(tool("get_run").run({ runId: "22222222-2222-4222-8222-222222222222" }, ctx), /Carga inexistente/);
});

test("retry_run resumes an existing run on the server", async () => {
  const { ctx, started, tool } = harness({ jobs: runJobs });
  assert.deepEqual(await tool("retry_run").run({ runId: RUN }, ctx), { runId: RUN, status: "started" });
  assert.deepEqual(started, [RUN]);
  await assert.rejects(tool("retry_run").run({ runId: "22222222-2222-4222-8222-222222222222" }, ctx), /Carga inexistente/);
});

test("only the approver key with the switch on can turn ads on or off; nothing deletes", async () => {
  const { mcpTools, toolsFor } = await import("../lib/mcp/server");
  assert.deepEqual(toolsFor("approver", {}).map((t) => t.name), ["get_run", "approve_run"]);
  const on = { MCP_STATUS_CHANGES: "true" };
  assert.deepEqual(toolsFor("approver", on).map((t) => t.name).sort(), ["activate_ads", "approve_run", "check_delivery", "get_change", "get_limits", "get_run", "list_accounts", "list_ads", "list_campaigns", "pause_ads", "preview_activation", "review_activation"]);
  assert.deepEqual(toolsFor("operator", on), mcpTools);
  assert.equal(toolsFor("operator").some((t) => t.name === "approve_run"), false);
  assert.deepEqual(toolsFor(undefined), []);
  assert.deepEqual(mcpTools.map((t) => t.name).sort(), ["audience_presets", "execute_plan", "get_ad", "get_audience", "get_limits", "get_run", "list_accounts", "list_ads", "list_audience_sources", "list_audiences", "list_campaigns", "list_drive_folder", "plan_audiences", "plan_campaign", "retry_run"]);
});

import { createHmac } from "node:crypto";
import { stableStringify } from "../lib/mcp/plan";
test("a client holding only the Bearer token cannot sign its own plan (S4)", async () => {
  const { ctx, created, started, tool } = harness();
  const preview: any = await tool("plan_campaign").run(input(), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  const forged = { ...preview.plan, cta: "LEARN_MORE", ads: [{ name: "x", type: "image", drive: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" }] };
  const MCP_TOKEN = "t".repeat(40);
  const planId = createHmac("sha256", MCP_TOKEN).update("alice\n" + stableStringify(forged)).digest("hex").slice(0, 32);
  await assert.rejects(tool("execute_plan").run({ planId, plan: forged }, ctx), /plan_campaign/);
  assert.equal(created.length, 0);
  assert.equal(started.length, 0);
  assert.notEqual(SECRET, MCP_TOKEN);
});

test("execute_plan re-validates the plan shape even with a valid signature", async () => {
  const { ctx, created, tool, session } = harness();
  const { signPlan } = await import("../lib/mcp/plan");
  const preview: any = await tool("plan_campaign").run(input(), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  const bad = { ...preview.plan, account: "not-an-account" };
  await assert.rejects(tool("execute_plan").run({ planId: signPlan(SECRET, "alice", bad), plan: bad }, ctx), /plan_campaign/);
  assert.equal(created.length, 0);
  assert.ok(session);
});

test("ad names longer than the run schema allows are rejected at plan time (D3)", async () => {
  const { ctx, tool } = harness();
  await assert.rejects(tool("plan_campaign").run(input({ ads: [{ name: "n".repeat(150), type: "image", drive: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" }] }), ctx), /ads\.0\.name/);
});

test("a run that failed before creating any job is reported as failed with its error (S1)", async () => {
  const failedPlan = [{ ...runJobs[0], state: { stage: "planned", approval: { source: "mcp" }, runError: "La campaña modelo está archivada." } }];
  const { ctx, tool } = harness({ jobs: failedPlan });
  const result: any = await tool("get_run").run({ runId: RUN }, ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(result.status, "failed");
  assert.equal(result.error, "La campaña modelo está archivada.");
  assert.equal(result.campaignId, undefined);
});

import { runAndRecord } from "../lib/mcp/tools-run";
test("server runs record a failed outcome on the run and clear it when a retry starts", async () => {
  const marks: Array<string | undefined> = [];
  await runAndRecord(async () => ({ status: "failed", error: "Meta rechazó la copia." }), async (e) => { marks.push(e); });
  assert.deepEqual(marks, [undefined, "Meta rechazó la copia."]);
  marks.length = 0;
  await runAndRecord(async () => { throw new Error("se cayó"); }, async (e) => { marks.push(e); });
  assert.deepEqual(marks, [undefined, "se cayó"]);
  marks.length = 0;
  await runAndRecord(async () => ({ status: "partial" }), async (e) => { marks.push(e); });
  assert.deepEqual(marks, [undefined]);
});

import { planSecretFrom } from "../lib/mcp/context";
test("the plan signing key is derived from the server-only encryption key", () => {
  const key = "A".repeat(43) + "=";
  assert.equal(planSecretFrom(undefined), undefined);
  assert.equal(planSecretFrom(key), planSecretFrom(key));
  assert.notEqual(planSecretFrom(key), key);
  assert.match(planSecretFrom(key)!, /^[a-f0-9]{64}$/);
});

test("a model ad without a Page is rejected at plan time, not after approval", async () => {
  const story = { ...MODEL_AD.creative.object_story_spec } as Record<string, unknown>;
  delete story.page_id;
  const noPage = { ...MODEL_AD, creative: { ...MODEL_AD.creative, object_story_spec: story } };
  const h = harness({ model: noPage });
  await assert.rejects(h.tool("plan_campaign").run(input(), h.ctx), /no informa la Página/);
});

test("explicit structure arguments that the placement would drop are rejected (S7)", async () => {
  const { ctx, created, tool } = harness();
  await assert.rejects(tool("plan_campaign").run(input({ targetAdset: "900000000000004" }), ctx), /targetAdset/);
  await assert.rejects(tool("plan_campaign").run(input({ placement: "ads" }), ctx), /campaignName/);
  await assert.rejects(tool("plan_campaign").run(input({ placement: "ads", campaignName: undefined }), ctx), /adsetName/);
  await assert.rejects(tool("plan_campaign").run(input({ placement: "adset" }), ctx), /campaignName/);
  assert.equal(created.length, 0);
});

test("placement ads records the chosen target adset as the run's adset, only within the model campaign (S7, history IDs)", async () => {
  const adsets = { "900000000000004": { id: "900000000000004", campaign_id: "900000000000008" }, "900000000000006": { id: "900000000000006", campaign_id: "555" } };
  const { ctx, created, tool } = harness({ adsets });
  const r: any = await tool("plan_campaign").run(input({ placement: "ads", campaignName: undefined, adsetName: undefined, targetAdset: "900000000000004" }), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  await tool("execute_plan").run({ planId: r.planId, plan: r.plan }, ctx);
  assert.equal(created[0].campaign, "900000000000008");
  assert.equal(created[0].adset, "900000000000004");
  assert.deepEqual(created[0].ads.map((a: any) => a.adset), ["900000000000004", "900000000000004"]); // eslint-disable-line @typescript-eslint/no-explicit-any
  await assert.rejects(tool("plan_campaign").run(input({ placement: "ads", campaignName: undefined, adsetName: undefined, targetAdset: "900000000000006" }), ctx), /campaña del anuncio modelo/);
  const perAd = input({ placement: "ads", campaignName: undefined, adsetName: undefined, ads: [{ ...input().ads[0], adset: "900000000000006" }] });
  await assert.rejects(tool("plan_campaign").run(perAd, ctx), /campaña del anuncio modelo/);
  assert.equal(created.length, 1);
});

test("placement adset names the run like the upload form (S7)", async () => {
  const { ctx, tool } = harness();
  const r: any = await tool("plan_campaign").run(input({ placement: "adset", campaignName: undefined }), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(r.plan.runName, "Ventas - Remera Térmica · 2 anuncios");
});

test("get_run reports done for a run into an existing adset, which creates no structure jobs (D5)", async () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const jobs = [
    { id: "p", kind: "run-plan", status: "done", payload: { kind: "run-plan", runId: id, runName: "WA · 1 anuncio", placement: "ads", campaign: "10", adset: "20", account: "act_1", ads: [{ name: "a", runIndex: 1 }] }, state: { stage: "planned", approval: { source: "mcp" } } },
    { id: "ja", kind: "ad", status: "done", payload: { kind: "ad", runId: id, runIndex: 1, name: "a" }, state: { stage: "done", adId: "A1" } },
  ];
  const { ctx, tool } = harness({ jobs });
  const result: any = await tool("get_run").run({ runId: id }, ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(result.status, "done");
  assert.deepEqual([result.campaignId, result.adsetId], ["10", "20"]);
  const pending: any = await harness({ jobs: [jobs[0]] }).tool("get_run").run({ runId: id }, harness({ jobs: [jobs[0]] }).ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(pending.status, "running");
});

test("Instagram ID and reel URL resolve to the same original in a read-only plan", async () => {
  const media = { id: "12345", owner: { id: "444" }, permalink: "https://www.instagram.com/reel/Sample_1/", caption: "Original" };
  const { ctx, created, tool, session, prepared } = harness({ adsets: {
    "900000000000002": { instagram_business_account: { id: "444" } },
    "12345": media,
    "444/media": { data: [media] },
  } });
  const call = session.call;
  session.call = async (path, params, method) => {
    assert.ok(!method || method === "GET");
    return call(path, params);
  };
  const result = await tool("plan_campaign").run(input({
    ads: [
      { name: "By ID", instagramPost: "12345", cta: "SHOP_NOW" },
      { name: "By link", instagramPost: "https://instagram.com/reel/Sample_1?igsh=example", cta: "SHOP_NOW" },
    ],
  }), ctx) as {
    planId: string;
    plan: unknown;
    summary: { ads: { instagramMedia: string; permalink: string; caption: string; cta: string; link: string }[] };
  };
  assert.deepEqual(result.summary.ads.map((ad) => [ad.instagramMedia, ad.permalink, ad.caption, ad.cta, ad.link]), [
    [media.id, media.permalink, media.caption, "SHOP_NOW", "https://shop.example/"],
    [media.id, media.permalink, media.caption, "SHOP_NOW", "https://shop.example/"],
  ]);
  assert.deepEqual(prepared.slice(1).map((ad) => [ad.instagram, ad.instagramMedia, ad.message]), [["444", "12345", ""], ["444", "12345", ""]]);
  assert.equal(created.length, 0);
  await tool("execute_plan").run({ planId: result.planId, plan: JSON.parse(JSON.stringify(result.plan)) }, ctx);
  assert.equal(created[0].ads[0].instagramMedia, "12345");
});
