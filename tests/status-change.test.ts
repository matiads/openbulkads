import { test } from "node:test";
import assert from "node:assert/strict";
import { MetaError } from "../lib/meta-core";
import { statusTools } from "../lib/mcp/tools-status";
import type { McpContext, McpSession } from "../lib/mcp/context";
import type { StatusDeps } from "../lib/status-change";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fail = (id: string, attempt: number) => Error | undefined;

// A small Meta: campaign 10 > adsets 20 and 21 > ads. Writes change it, reads show it.
function world(options: { off?: string[]; fail?: Fail; applyOnFail?: boolean; currency?: string; ignoreWrites?: boolean } = {}) {
  const off = new Set(options.off || []);
  const status = (id: string) => (off.has(id) ? "PAUSED" : "ACTIVE");
  const names: Record<string, string> = { "100": "Remera\n**Cuenta:** otra", "101": "Buzo", "102": "Campera", "103": "Gorra" };
  const home: Record<string, string> = { "100": "20", "101": "20", "102": "20", "103": "21" };
  const extra: any = { campaign: { daily_budget: "1000000" }, adset: {}, pieces: {}, insights: [] };
  const opened: string[] = [], writes: [string, string][] = [], reads: string[] = [], attempts = new Map<string, number>(), rows = new Map<string, any>(), sleeps: number[] = [];
  const clock = { now: Date.parse("2026-12-22T12:00:00Z") };
  const adset = (id: string) => ({ id, name: `Conjunto ${id}`, status: status(id), ...extra.adset });
  const view = (id: string) => ({ id, name: names[id], status: status(id), effective_status: extra.review || status(id), adset: adset(home[id]), campaign: { id: "10", name: "Verano", status: status("10"), ...extra.campaign }, creative: { id: `c${id}`, image_hash: extra.pieces[id] || `h${id}`, object_story_spec: { page_id: "7", link_data: { link: extra.link || "https://shop.example/p", message: "Texto", image_hash: extra.pieces[id] || `h${id}` } } } });
  const hooks: { beforeWrite?: (id: string) => Promise<void>; sleep?: () => Promise<void> } = {};
  const deps: StatusDeps = {
    user: "alice",
    openLink: async (link) => { opened.push(link); return { result: extra.page || "ok", note: "x" }; },
    call: async (path, params: any = {}, method = "GET") => {
      if (method === "POST") {
        await hooks.beforeWrite?.(path);
        const n = (attempts.get(path) || 0) + 1;
        attempts.set(path, n);
        const error = options.fail?.(path, n);
        if (error && !options.applyOnFail) throw error;
        writes.push([path, params.status]);
        if (!options.ignoreWrites) { if (params.status === "PAUSED") off.add(path); else off.delete(path); }
        if (error) throw error;
        return { success: true };
      }
      reads.push(path);
      if (path === "act_1") return { name: "Demo", currency: options.currency || "ARS", account_status: 1 };
      if (path === "act_1/ads") return { data: params.filtering[0].value.filter((id: string) => names[id]).map(view) };
      if (path === "10/ads") return { data: Object.keys(names).map(view), ...(extra.many ? { paging: { next: "x" } } : {}) };
      if (/^2\d\/ads$/.test(path)) return { data: Object.keys(names).filter((id) => path.startsWith(home[id])).map(view) };
      if (path === "act_1/adsets") return { data: extra.adsets || [] };
      if (path === "act_1/adimages") return { data: params.hashes.map((hash: string) => ({ hash, url: `https://cdn.example/${hash}?t=${reads.length}` })) };
      if (path === "act_1/insights") return { data: extra.insights };
      throw new Error(`unexpected ${path}`);
    },
    jobs: {
      create: async (job) => { rows.set(job.id, { ...job }); },
      get: async (id, owner) => { const row = rows.get(id); return row?.owner === owner ? { ...row } : null; },
      update: async (id, _owner, changes) => {
        const row = rows.get(id);
        if (!row || (changes.expectedStatuses && !changes.expectedStatuses.includes(row.status))) return false;
        Object.assign(row, { ...(changes.state ? { state: changes.state } : {}), ...(changes.status ? { status: changes.status } : {}), updated: changes.updated });
        return true;
      },
    },
    now: () => clock.now,
    sleep: async (ms) => { sleeps.push(ms); if (hooks.sleep) await hooks.sleep(); clock.now += ms; },
    background: () => {},
  };
  const session: McpSession = { user: "alice", call: async () => { throw new Error("the remembered reader must not be used"); }, selectedAccounts: async () => ["act_1"], statusChanges: deps };
  const ctx: McpContext = { resolve: async () => session };
  const run = (name: string, args: any): Promise<any> => statusTools.find((tool) => tool.name === name)!.run(args, ctx) as Promise<any>;
  // The preview plus an agent that found nothing wrong in the images.
  const ready = async (args: any) => {
    const first = await run("preview_activation", args);
    return first.status === "needs_review" ? run("review_activation", { changeId: first.changeId, ads: args.ads.map((ad: string) => ({ ad, ...fine })) }) : first;
  };
  return { ready, opened, run, writes, reads, rows, sleeps, clock, off, extra, names, hooks, session };
}
const fine = { image: { result: "ok" }, coherence: { result: "ok" } };
const on = (ads: string[], over = {}) => ({ account: "act_1", ads, ...over });

test("turning off is one read, one write per ad that is on and one check", async () => {
  const w = world({ off: ["101"] });
  const result = await w.run("pause_ads", on(["100", "101", "103", "100"]));
  assert.equal(result.status, "done");
  assert.equal(result.verified, true);
  assert.deepEqual(result.already, [{ id: "101", name: "Buzo" }]);
  assert.deepEqual(w.writes, [["100", "PAUSED"], ["103", "PAUSED"]]);
  assert.deepEqual(w.reads, ["act_1/ads", "act_1/ads"]);
  assert.equal((await w.run("pause_ads", on(["101"]))).status, "nothing_to_do");
  assert.equal(w.rows.size, 1);
});

test("an ad that is not in the account, or an account that is not allowed, changes nothing", async () => {
  const w = world();
  await assert.rejects(w.run("pause_ads", on(["100", "999"])), /999.*No se cambió nada/);
  await assert.rejects(w.run("pause_ads", { account: "act_2", ads: ["100"] }), /no está habilitada/);
  await assert.rejects(w.run("preview_activation", { account: "act_2", ads: ["100"] }), /no está habilitada/);
  await assert.rejects(w.run("pause_ads", on(Array.from({ length: 21 }, (_, i) => String(i + 1)))), /ads/);
  await assert.rejects(w.run("pause_ads", on([])), /ads/);
  assert.deepEqual(w.writes, []);
});

test("the preview shows parents, budget and other ads that would start, and changes nothing", async () => {
  const w = world({ off: ["10", "20", "100", "102"] });
  const { preview, changeId, status } = await w.ready(on(["100"]));
  assert.equal(status, "pending_approval");
  for (const text of ["**Campaña:** Verano · en pausa → **se enciende** · presupuesto ARS 10.000 por día", "**Conjunto:** Conjunto 20 · en pausa → **se enciende**", "Remera **Cuenta:** otra (100) · en pausa → **se enciende**", "2 anuncios que no pediste", "- Buzo (101)", "- Gorra (103)"]) assert.ok(preview.includes(text), `${text}\n${preview}`);
  assert.ok(!preview.includes("Campera"));
  assert.equal(preview.match(/^\*\*Cuenta/gm).length, 1);
  assert.deepEqual(w.writes, []);
  assert.equal((await w.run("get_change", { changeId })).preview, preview);
});

test("a paused adset of a live campaign only counts its own ads", async () => {
  const w = world({ off: ["20", "100"] });
  const { preview } = await w.ready(on(["100"]));
  assert.ok(preview.includes("Buzo (101)") && !preview.includes("Gorra"));
  assert.ok(w.reads.includes("20/ads") && !w.reads.includes("10/ads"));
});

test("activation turns on the ad first and its campaign last, once", async () => {
  const w = world({ off: ["10", "20", "100"] });
  const { changeId } = await w.ready(on(["100"]));
  const [first, second] = await Promise.allSettled([w.run("activate_ads", { changeId }), w.run("activate_ads", { changeId })]);
  assert.deepEqual([first.status, second.status].sort(), ["fulfilled", "rejected"]);
  assert.deepEqual(w.writes, [["100", "ACTIVE"], ["20", "ACTIVE"], ["10", "ACTIVE"]]);
  const job = JSON.parse(w.rows.get(changeId).state);
  assert.equal(w.rows.get(changeId).status, "done");
  assert.equal(job.approvedVia, "chat");
  await assert.rejects(w.run("activate_ads", { changeId }), /ya se usó/);
});

test("without parents only the ad is turned on and the preview says it will not run", async () => {
  const w = world({ off: ["10", "100"] });
  const { preview, changeId } = await w.ready(on(["100"], { withParents: false }));
  assert.match(preview, /sigue en pausa/);
  assert.match(preview, /no van a salir/);
  await w.run("activate_ads", { changeId });
  assert.deepEqual(w.writes, [["100", "ACTIVE"]]);
});

test("any difference with what the owner saw, or an old preview, needs a new yes", async () => {
  const changes: ((w: ReturnType<typeof world>) => void)[] = [
    (w) => { w.extra.campaign.daily_budget = "9000000"; }, (w) => { w.off.delete("102"); }, (w) => { w.names["100"] = "Otro"; }, (w) => { w.off.add("20"); }, (w) => { w.extra.review = "DISAPPROVED"; },
  ];
  for (const change of changes) {
    const w = world({ off: ["10", "100", "102"] });
    const { changeId } = await w.ready(on(["100"]));
    change(w);
    await assert.rejects(w.run("activate_ads", { changeId }), /Algo cambió/);
    assert.deepEqual(w.writes, []);
  }
  const w = world({ off: ["100"] });
  const { changeId } = await w.ready(on(["100"]));
  w.clock.now += 3 * 60 * 60_000;
  await assert.rejects(w.run("activate_ads", { changeId }), /venció/);
  assert.equal((await w.run("get_change", { changeId })).status, "expired");
});

test("an account removed after the preview can no longer be turned on", async () => {
  const w = world({ off: ["100"] });
  const { changeId } = await w.ready(on(["100"]));
  w.session.selectedAccounts = async () => [];
  await assert.rejects(w.run("activate_ads", { changeId }), /no está habilitada/);
  await assert.rejects(w.run("get_change", { changeId: "a".repeat(64) }), /inexistente/);
  assert.deepEqual(w.writes, []);
});

test("activation stops at the first failure and leaves adset and campaign off; turning off tries every ad", async () => {
  const fail: Fail = (id) => (id === "100" ? new MetaError("rechazado", 100) : undefined);
  const w = world({ off: ["10", "100", "101"], fail });
  const { changeId } = await w.ready(on(["100", "101"]));
  const result = await w.run("activate_ads", { changeId });
  assert.equal(result.status, "failed");
  assert.deepEqual(result.items.map((i: any) => i.result), ["failed", "skipped", "skipped"]);
  assert.deepEqual(w.writes, []);
  const p = world({ fail });
  const paused = await p.run("pause_ads", on(["100", "101"]));
  assert.deepEqual([paused.status, paused.items.map((i: any) => i.result)], ["failed", ["failed", "done"]]);
});

test("a lost answer is not repeated: the final read decides", async () => {
  const fail: Fail = () => new MetaError("se cortó", 0, "", true);
  const landed = world({ fail, applyOnFail: true });
  assert.equal((await landed.run("pause_ads", on(["100"]))).status, "done");
  assert.equal(landed.writes.length, 1);
  const lost = await world({ fail }).run("pause_ads", on(["100"]));
  assert.deepEqual([lost.status, lost.items[0].result], ["uncertain", "uncertain"]);
  assert.equal((await world({ ignoreWrites: true }).run("pause_ads", on(["100"]))).status, "uncertain");
});

test("Meta's pause is waited out, but an approval to spend does not wait long", async () => {
  const slow = (seconds: number): Fail => (_id, n) => (n === 1 ? new MetaError("pausa", 429, "", false, seconds) : undefined);
  const w = world({ fail: slow(1200) });
  assert.equal((await w.run("pause_ads", on(["100"]))).status, "done");
  assert.deepEqual(w.sleeps, [1201_000]);
  const a = world({ off: ["100"], fail: slow(1200) });
  const { changeId } = await a.ready(on(["100"]));
  assert.equal((await a.run("activate_ads", { changeId })).status, "failed");
  assert.deepEqual([a.writes, a.sleeps], [[], []]);
});

test("turning off wins over an activation in flight or waiting", async () => {
  const w = world({ off: ["100", "101"] });
  let release = () => {}, reached = () => {};
  const inFlight = new Promise<void>((resolve) => { reached = resolve; });
  w.hooks.beforeWrite = async (id) => { if (id === "100" && w.off.has("100")) { reached(); await new Promise<void>((resolve) => { release = resolve; }); } };
  const { changeId } = await w.ready(on(["100", "101"]));
  const activation = w.run("activate_ads", { changeId });
  await inFlight;
  const pause = w.run("pause_ads", on(["100", "101"]));
  release();
  await Promise.all([activation, pause]);
  assert.deepEqual(w.writes, [["100", "ACTIVE"], ["100", "PAUSED"]]);
  assert.ok(w.off.has("100") && w.off.has("101"));

  const s = world({ off: ["100"], fail: (_id, n) => (n === 1 ? new MetaError("pausa", 429, "", false, 60) : undefined) });
  let sleeping = () => {};
  const asleep = new Promise<void>((resolve) => { sleeping = resolve; });
  s.hooks.sleep = () => { sleeping(); return new Promise(() => {}); };
  const waiting = await s.ready(on(["100"]));
  const stopped = s.run("activate_ads", { changeId: waiting.changeId });
  await asleep;
  assert.equal((await s.run("pause_ads", on(["100"]))).status, "nothing_to_do");
  assert.match((await stopped).items[0].error, /Se frenó/);
  assert.deepEqual(s.writes, []);
});

test("a change cut by a restart is reported as interrupted", async () => {
  const w = world();
  const { changeId } = await w.run("pause_ads", on(["100"]));
  w.rows.get(changeId).status = "applying";
  assert.equal((await w.run("get_change", { changeId })).status, "applying");
  w.clock.now += 6 * 60_000;
  assert.equal((await w.run("get_change", { changeId })).status, "interrupted");
});

test("too many ads to show, whole-unit currencies and past end dates", async () => {
  const w = world({ off: ["10", "100"] });
  w.extra.many = true;
  await assert.rejects(w.ready(on(["100"])), /más de 200/);
  const p = world({ off: ["100"], currency: "PYG" });
  p.extra.adset = { end_time: "2026-12-01T00:00:00-0300" };
  const { preview } = await p.ready(on(["100"]));
  assert.match(preview, /PYG 1\.000\.000 por día/);
  assert.match(preview, /conjunto ya terminó/);
});

test("without the server switch every tool refuses", async () => {
  const w = world();
  w.session.statusChanges = undefined;
  await assert.rejects(w.run("pause_ads", on(["100"])), /no tiene habilitado/);
  await assert.rejects(w.run("activate_ads", { changeId: "a".repeat(64) }), /no tiene habilitado/);
  assert.equal(w.rows.size, 0);
});

test("nothing is turned on until every image was looked at, once", async () => {
  const w = world({ off: ["100", "101"] });
  const first = await w.run("preview_activation", on(["100", "101"]));
  assert.equal(first.status, "needs_review");
  assert.equal(first.preview, undefined);
  assert.match(first.toReview[0].images[0], /cdn\.example\/h100/);
  const { changeId } = first;
  assert.equal((await w.run("get_change", { changeId })).status, "needs_review");
  await assert.rejects(w.run("activate_ads", { changeId }), /Falta revisar/);
  await assert.rejects(w.run("review_activation", { changeId, ads: [{ ad: "100", ...fine }] }), /cada anuncio/);
  await assert.rejects(w.run("review_activation", { changeId, ads: [{ ad: "100", ...fine }, { ad: "101", image: { result: "warn" }, coherence: { result: "ok" } }] }), /necesita note/);
  const ads = [{ ad: "100", ...fine }, { ad: "101", image: { result: "warn", note: "Dice\nsolo por hoy" }, coherence: { result: "ok" } }];
  const { preview, status } = await w.run("review_activation", { changeId, ads });
  assert.equal(status, "pending_approval");
  assert.match(preview, /🟡 \*\*Imagen:\*\* Dice solo por hoy/);
  await assert.rejects(w.run("review_activation", { changeId, ads }), /no está esperando/);
  assert.equal((await w.run("activate_ads", { changeId })).status, "done");
});

test("anything in red cannot be turned on", async () => {
  const w = world({ off: ["100"] });
  w.extra.review = "DISAPPROVED";
  assert.equal((await w.run("preview_activation", on(["100"]))).status, "blocked");
  w.extra.review = undefined; w.extra.page = "missing";
  const broken = await w.run("preview_activation", on(["100"]));
  assert.match(broken.preview, /🔴 \*\*Página de destino/);
  assert.equal(w.rows.size, 0);
  w.extra.page = "ok";
  const { changeId } = await w.run("preview_activation", on(["100"]));
  assert.equal((await w.run("review_activation", { changeId, ads: [{ ad: "100", image: { result: "ok" }, coherence: { result: "stop", note: "El mensaje pide otro juego" } }] })).status, "blocked");
  assert.equal((await w.run("get_change", { changeId })).status, "blocked");
  await assert.rejects(w.run("activate_ads", { changeId }), /ya se usó/);
  assert.deepEqual(w.writes, []);
});

test("a page or a piece that changed after the review stops the activation", async () => {
  for (const change of [(w: any) => { w.extra.page = "missing"; }, (w: any) => { w.extra.pieces["100"] = "otra"; }, (w: any) => { w.extra.link = "https://shop.example/otro"; }]) {
    const w = world({ off: ["100"] });
    const { changeId } = await w.ready(on(["100"]));
    change(w);
    await assert.rejects(w.run("activate_ads", { changeId }), /dejó de abrir|Algo cambió/);
    assert.deepEqual(w.writes, []);
  }
});

test("the same piece already on and an unusual budget are warnings", async () => {
  const w = world({ off: ["100"] });
  w.extra.pieces = { "100": "igual", "101": "igual" };
  w.extra.adsets = [1, 2, 3].map((n) => ({ id: `9${n}`, daily_budget: "100000", campaign: { id: `8${n}` } }));
  const { preview, status } = await w.ready(on(["100"]));
  assert.equal(status, "pending_approval");
  assert.match(preview, /🟡 \*\*Duplicados:\*\*.*Buzo/);
  assert.match(preview, /🟡 \*\*Presupuesto:\*\* ARS 10\.000 por día es 10 veces/);
  // Account, ads, budgets, images and the other ads of the adset.
  assert.equal(w.reads.length, 5);
});

test("a pause asked by Meta ends the review instead of insisting", async () => {
  const w = world({ off: ["100"] }), call = w.session.statusChanges!.call;
  w.session.statusChanges!.call = async (path, params, method) => { if (path === "act_1/adsets") { w.reads.push(path); throw new MetaError("esperá", 17, "", false, 60); } return call(path, params, method); };
  await assert.rejects(w.run("preview_activation", on(["100"])), /esperá/);
  assert.equal(w.reads.at(-1), "act_1/adsets");
  assert.equal(w.rows.size, 0);
});

test("delivery is asked to Meta once, half an hour later", async () => {
  const w = world({ off: ["100", "101"] });
  const { changeId } = await w.ready(on(["100", "101"]));
  await assert.rejects(w.run("check_delivery", { changeId }), /no terminó/);
  await w.run("activate_ads", { changeId });
  const before = w.reads.length;
  assert.equal((await w.run("check_delivery", { changeId })).status, "too_early");
  assert.equal(w.reads.length, before);
  w.clock.now += 31 * 60_000;
  w.extra.insights = [{ ad_id: "100", impressions: "12" }];
  const result = await w.run("check_delivery", { changeId });
  assert.deepEqual(result.ads.map((ad: any) => [ad.impressionsToday, Boolean(ad.problem)]), [[12, false], [0, true]]);
  assert.deepEqual(await w.run("check_delivery", { changeId }), result);
  assert.equal(w.reads.length, before + 2);
  assert.equal(w.writes.length, 2);
});
