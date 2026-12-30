import test from "node:test";
import assert from "node:assert/strict";
import { contacts } from "../lib/audience-csv";
import {
  parameters,
  duplicate,
  expand,
  request,
  prepareEntries,
  type Entry,
} from "../lib/audiences";
import { ready, runAudiences } from "../lib/audience-run";
import {
  selection,
  targetingForCopy,
  verifySelection,
} from "../lib/audience-targeting";
import { toolsFor } from "../lib/mcp/server";
import { MetaError } from "../lib/meta-core";
import type { McpContext, MetaCall } from "../lib/mcp/context";
import type { RunJob } from "../lib/run-executor";

const web: Entry = {
  spec: {
    type: "web",
    sourceId: "44",
    event: "Purchase",
    days: 180,
    key: "buyers",
  },
  name: "buyers",
};
const similar: Entry = {
  name: "similar",
  spec: { type: "similar", country: "AR", origin: "@buyers", from: 1, to: 2 },
};
const base = {
  id: "222",
  name: "buyers",
  subtype: "WEBSITE",
  operation_status: { code: 200 },
  delivery_status: { code: 200 },
  approximate_count_lower_bound: 120,
};
test("presets, intervalos y fuentes omitidas", () => {
  const batch = expand({
    preset: "full_funnel",
    pixel: "44",
    country: "AR",
    ig: "55",
    fb: "66",
  });
  assert.equal(batch.items.length, 16);
  assert.deepEqual(batch.missing, []);
  assert.deepEqual(
    expand({ preset: "remarketing_standard", pixel: "44" }).missing,
    ["ig", "fb"],
  );
  assert.deepEqual(parameters(similar, "222").lookalike_spec, {
    country: "AR",
    starting_ratio: 0.01,
    ratio: 0.02,
  });
  assert.throws(() =>
    request.parse({
      account: "1",
      batch: { items: [{ ...web.spec, days: 181 }] },
    }),
  );
  assert.throws(() =>
    request.parse({
      account: "1",
      batch: { items: [{ type: "csv", file: "../data.csv" }] },
    }),
  );
  assert.equal(ready({ ...base, approximate_count_lower_bound: 99 }), false);
});
test("reglas, coincidencia por configuración y colisión de nombre", () => {
  const rule = parameters(web).rule;
  assert.equal(
    duplicate(web, [{ ...base, name: "otro", rule: JSON.stringify(rule) }]),
    "222",
  );
  assert.throws(() => duplicate(web, [base]), /nombre/);
  const video = parameters({
    name: "v",
    spec: { type: "video", sourceId: "1", percent: 95, days: 30 },
  });
  assert.deepEqual(video.rule, [
    { object_id: "1", event_name: "video_completed" },
  ]);
  assert.match(
    JSON.stringify(
      parameters({
        name: "cart",
        spec: { type: "web", sourceId: "1", days: 30, event: "abandoned_cart" },
      }),
    ),
    /exclusions.*Purchase/,
  );
});
test("CSV normalizado, sin contactos en el resultado visible", () => {
  const csv = contacts(
    "email,phone\nDemo@example.org,+54 11 5555 5555\ndemo@example.org,541155555555",
  );
  assert.equal(csv.data.length, 1);
  assert.equal(csv.data[0][1].length, 64);
  assert.doesNotMatch(JSON.stringify(csv), /example|55555555/);
  assert.throws(() => contacts("email\nmal"));
});
test("plan firmado de operador, permisos, aprobación y rechazo de alteraciones", async () => {
  const tool = (name: string) =>
    toolsFor("operator").find((t) => t.name === name)!;
  let submissions = 0;
  const ctx: McpContext = {
    resolve: async () => ({
      user: "demo",
      selectedAccounts: async () => ["act_1"],
      planSecret: "fixture",
      call: async (path, _, method) => {
        assert.notEqual(method, "POST");
        return { data: path.endsWith("/adspixels") ? [{ id: "44" }] : [] };
      },
      submitRun: async () => {
        submissions++;
        return { id: "id", status: "pending_approval", state: {} };
      },
      prepareJob: async () => {
        throw Error();
      },
      startRun: () => {},
      listRunJobs: async () => [],
      now: Date.now,
    }),
  };
  const args = { account: "1", batch: { items: [web.spec, similar.spec] } };
  await assert.rejects(
    tool("plan_audiences").run({ ...args, account: "2" }, ctx),
    /habilitada/,
  );
  const response = (await tool("plan_audiences").run(args, ctx)) as {
    plan: { entries: Entry[] };
    planId: string;
    preview: string;
  };
  assert.match(response.preview, /Purchase.*180D/);
  assert.equal(submissions, 0);
  const signed = { plan: response.plan, planId: response.planId };
  await tool("execute_plan").run(signed, ctx);
  response.plan.entries[0].name = "alterado";
  await assert.rejects(tool("execute_plan").run(signed, ctx), /inválido/);
  assert.equal(submissions, 1);
  assert.ok(!toolsFor("approver").some((t) => t.name === "plan_audiences"));
  await assert.rejects(
    prepareEntries(async () => ({ data: [] }), "1", [web.spec], []),
    /fuera/,
  );
});
test("el conjunto nuevo conserva sus filtros y se verifica la selección", async () => {
  const selected = selection.parse({ include: ["2"], exclude: ["3"] });
  assert.throws(() => selection.parse({ include: ["2"], exclude: ["2"] }));
  const params = await targetingForCopy(
    async () => ({ targeting: { age_min: 25 }, status: "PAUSED" }),
    "4",
    selected,
  );
  assert.equal(params.targeting.age_min, 25);
  await verifySelection(async () => params, "4", selected);
  await assert.rejects(
    verifySelection(async () => ({ targeting: {} }), "4", selected),
    /conservó/,
  );
});
function harness(call: MetaCall) {
  type Row = { id: string; state: string; status: string };
  const rows = new Map<string, Row>();
  const jobs = {
    async create(row: Row) {
      if (!rows.has(row.id)) rows.set(row.id, row);
      return { kind: "existing", job: rows.get(row.id) };
    },
    async claim(id: string) {
      const job = rows.get(id)!;
      if (!["ready", "waiting"].includes(job.status))
        return { kind: "ineligible" };
      job.status = "working";
      return { kind: "claimed", job };
    },
    async update(id: string, user: string, patch: Partial<Row>) {
      Object.assign(rows.get(id)!, patch);
      return true;
    },
  };
  const plan: RunJob = {
    id: "run",
    kind: "run-plan",
    status: "done",
    state: { approvedAt: "today", approval: { source: "mcp" } },
    payload: { account: "act_1", runId: "run", entries: [web, similar] },
  };
  const run = () =>
    runAudiences(
      "owner",
      plan,
      { status: "done", name: "demo", ads: [], adsetIds: [], runId: "run" },
      jobs as unknown as Parameters<typeof runAudiences>[3],
      call,
      async () => {},
    );
  return { run, plan, rows };
}
test("espera el origen y al retomar omite los públicos creados", async () => {
  let writes = 0;
  const { run, rows } = harness(async (path, params, method) => {
    if (method !== "POST") return { data: writes ? [base] : [] };
    writes++;
    if (writes === 2) assert.equal(params?.origin_audience_id, "222");
    return { id: writes === 1 ? "222" : "333" };
  });
  assert.equal((await run()).status, "partial");
  assert.equal(writes, 1);
  for (const row of rows.values())
    if (row.status === "waiting") row.state = "{}";
  assert.equal((await run()).status, "done");
  await run();
  assert.equal(writes, 2);
});
test("una escritura dudosa queda bloqueada y exige aprobación previa", async () => {
  let writes = 0;
  const { run, plan, rows } = harness(async (path, params, method) => {
    if (method !== "POST") return { data: [] };
    writes++;
    throw new MetaError("timeout", 0, "", true);
  });
  plan.state.approvedAt = null;
  await assert.rejects(run(), /aprobación/);
  plan.state.approvedAt = "today";
  await run();
  await run();
  assert.equal(writes, 1);
  assert.equal([...rows.values()][0].status, "uncertain");
});
