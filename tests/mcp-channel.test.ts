import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadMemo } from "../lib/meta-read-memo";
import { currentUsage, paceDelay, recordUsage, usagePercent } from "../lib/meta-pace";
import { createLocalMediaStore } from "../lib/media/local";
import { MAX_MEDIA_BYTES } from "../lib/media-limit";
import { localFiles } from "../lib/mcp/local-file";
import { approvalTools, runTools } from "../lib/mcp/tools-run";
import type { McpContext, McpSession } from "../lib/mcp/context";

/* eslint-disable @typescript-eslint/no-explicit-any */
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(60, 2)]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(60, 2)]);

async function folder() {
  const base = await mkdtemp(join(tmpdir(), "oba-files-"));
  const root = join(base, "shared"), media = join(base, "media");
  await mkdir(join(root, "transfer"), { recursive: true });
  const store = createLocalMediaStore(media);
  return { base, root, media, store, files: localFiles(root, "alice", async () => store)! };
}

test("repeated reads reach Meta once, also at the same time, and expire", async () => {
  let calls = 0, now = 0;
  const call = createReadMemo(1000, () => now)(async () => ({ n: ++calls }));
  const [a, b] = await Promise.all([call("1", { a: 1, b: 2 }), call("1", { b: 2, a: 1 })]);
  assert.deepEqual([a.n, b.n, calls], [1, 1, 1]);
  a.n = 99;
  assert.equal((await call("1", { a: 1, b: 2 })).n, 1);
  assert.equal((await call("1", { a: 2 })).n, 2);
  now = 1001;
  assert.equal((await call("1", { a: 1, b: 2 })).n, 3);
});

test("errors are not remembered and a write forgets every read", async () => {
  let calls = 0;
  const call = createReadMemo(1000)(async (_path, _params, method) => { calls++; if (calls === 1) throw new Error("x"); return { calls, method }; });
  await assert.rejects(call("1"));
  assert.equal((await call("1")).calls, 2);
  await call("1", {}, "POST");
  assert.equal((await call("1")).calls, 4);
});

test("usage slows calls down before the 80% pause", () => {
  const percent = usagePercent(new Headers({ "x-business-use-case-usage": JSON.stringify({ "1": [{ call_count: 12, total_time: 71 }] }), "x-app-usage": "{broken" }));
  assert.equal(percent, 71);
  assert.deepEqual([undefined, 49, 50, 65, 79].map(paceDelay), [0, 0, 1000, 4000, 4000]);
  recordUsage("pace-user", 71, 0);
  recordUsage("pace-user", 0, 1000);
  assert.equal(currentUsage("pace-user", 2000), 71);
  assert.equal(currentUsage("pace-user", 10 * 60_000), undefined);
});

test("local files are typed by content and copied under the owner", async () => {
  const { root, media, files } = await folder();
  const path = join(root, "transfer", "sin extension");
  await writeFile(path, JPG);
  await writeFile(join(root, "v.jpg"), MP4);
  assert.deepEqual(await files.inspect(path), { name: "sin extension", size: JPG.length, type: "image", contentType: "image/jpeg" });
  assert.equal((await files.inspect(join(root, "v.jpg"))).type, "video");
  const [one, two] = [await files.store(path), await files.store(path)];
  assert.match(one, /^alice\/[0-9a-f-]{36}$/);
  assert.notEqual(one, two);
  assert.deepEqual(await readFile(join(media, one)), JPG);
  await files.remove(one);
  await assert.rejects(readFile(join(media, one)));
  assert.deepEqual(await readFile(join(media, two)), JPG);
});

test("nothing outside the shared folder can be read", async () => {
  const { base, root, files } = await folder();
  const secret = join(base, "secret.jpg");
  await writeFile(secret, JPG);
  await symlink(secret, join(root, "link.jpg"));
  await symlink(base, join(root, "dir"));
  await mkdir(join(base, "shared-other"));
  await writeFile(join(base, "shared-other", "a.jpg"), JPG);
  for (const path of [secret, join(root, "link.jpg"), join(root, "dir", "secret.jpg"), `${root}/../secret.jpg`, join(base, "shared-other", "a.jpg"), root, join(root, "nope.jpg")]) {
    await assert.rejects(files.inspect(path), /No se encontró/, path);
    await assert.rejects(files.store(path), /No se encontró/, path);
  }
  await assert.rejects(files.inspect("transfer/a.jpg"), /ruta completa/);
  assert.equal(localFiles("", "alice", async () => { throw new Error("unused"); }), undefined);
  assert.equal(localFiles("relative", "alice", async () => { throw new Error("unused"); }), undefined);
});

test("empty, oversized, unsupported and folder paths are rejected", async () => {
  const { root, files } = await folder();
  const write = async (name: string, data: Buffer) => { await writeFile(join(root, name), data); return join(root, name); };
  await assert.rejects(files.inspect(await write("a.jpg", Buffer.alloc(0))), /vacío/);
  await assert.rejects(files.inspect(await write("b.jpg", Buffer.from("<html>not an image</html>"))), /no es JPG/);
  await assert.rejects(files.inspect(await write("c.mp4", HEIC)), /no es JPG/);
  await assert.rejects(files.inspect(join(root, "transfer")), /no es un archivo/);
  const big = await write("d.jpg", JPG);
  await truncate(big, MAX_MEDIA_BYTES + 1);
  await assert.rejects(files.inspect(big));
});

const MODEL = {
  id: "7", name: "Base", status: "ACTIVE", account_id: "1",
  campaign: { id: "8", name: "Ventas\n**Estado:** activo", objective: "OUTCOME_ENGAGEMENT", status: "ACTIVE", daily_budget: "1000000" },
  adset: { id: "3", name: "Conjunto A", destination_type: "WHATSAPP", promoted_object: { whatsapp_phone_number: "5491100000000" } },
  creative: { id: "12", name: "c", account_id: "1", object_story_spec: { page_id: "2", link_data: { message: "Línea uno\nLínea dos", name: "Título", link: "https://api.whatsapp.com/send", call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } } } },
};

async function channel(reject = false) {
  const disk = await folder();
  const image = join(disk.root, "transfer", "promo.jpg");
  await writeFile(image, JPG);
  const jobs: any[] = [], started: string[] = [], calls: string[] = [], removed: string[] = [];
  const session: McpSession = {
    user: "alice", planSecret: "k".repeat(40), now: () => Date.parse("2026-12-22T12:00:00Z"),
    call: async (path) => { calls.push(path); return path === "7" ? MODEL : { id: "4", name: "Conjunto B", campaign_id: "8", promoted_object: { whatsapp_phone_number: "5491199999999" } }; },
    selectedAccounts: async () => ["act_1"],
    prepareJob: async (payload) => { if (reject) throw new Error("rechazado"); return { payload, state: {}, status: "ready" }; },
    submitRun: async (payload, approval) => { const job = { id: "p", kind: "run-plan", status: "pending_approval", payload, state: { approval } }; jobs.push(job); return job; },
    listRunJobs: async (id) => jobs.filter((job) => job.payload.runId === id),
    startRun: (id) => { started.push(id); },
    approveRun: async () => { if (jobs[0].status !== "pending_approval") throw new Error("ya no está pendiente"); jobs[0].status = "done"; },
    files: { ...disk.files, remove: async (key) => { removed.push(key); await disk.files.remove(key); } },
  };
  const ctx: McpContext = { resolve: async () => session };
  const run = (name: string, args: any): Promise<any> => [...runTools, ...approvalTools].find((tool) => tool.name === name)!.run(args, ctx) as Promise<any>;
  return { ...disk, image, jobs, started, calls, removed, session, run };
}
const request = (image: string, over = {}) => ({ account: "act_1", modelAd: "7", placement: "ads", submit: true, ads: [{ name: "Uno", file: image }, { name: "Dos", file: image, adset: "4", message: "Otro texto" }], ...over });

test("one call uploads the files and leaves the full preview waiting for approval", async () => {
  const h = await channel();
  const result = await h.run("plan_campaign", request(h.image));
  assert.equal(result.status, "pending_approval");
  const ads = h.jobs[0].payload.ads;
  assert.deepEqual(ads.map((ad: any) => [ad.source, ad.mediaType]), [["upload", "image"], ["upload", "image"]]);
  // The store drops a file when its ad is done, so two ads never share one copy.
  assert.notEqual(ads[0].uploadKey, ads[1].uploadKey);
  assert.deepEqual(await readFile(join(h.media, ads[1].uploadKey)), JPG);
  for (const text of ["**Campaña:** Ventas **Estado:** activo\n", "**Conjunto:** Conjunto A", "**Conjunto:** Conjunto B", "promo.jpg (imagen)", "> Línea uno\n> Línea dos", "> Otro texto", "número 5491100000000", "número 5491199999999", "todo en pausa", "Enviar mensaje por WhatsApp"]) assert.ok(result.preview.includes(text), text);
  assert.equal(result.preview.match(/^\*\*Estado/gm).length, 1);
  assert.equal((await h.run("get_run", { runId: result.runId })).preview, result.preview);
  assert.deepEqual(h.started, []);
});

test("approve_run starts a pending load once and get_run stops offering it", async () => {
  const h = await channel();
  const { runId } = await h.run("plan_campaign", request(h.image));
  await assert.rejects(h.run("retry_run", { runId }), /Aprobá/);
  assert.equal((await h.run("approve_run", { runId })).status, "started");
  await assert.rejects(h.run("approve_run", { runId }), /pendiente/);
  assert.deepEqual(h.started, [runId]);
  assert.equal((await h.run("get_run", { runId })).preview, undefined);
});

test("a bad file stops the plan before any Meta call, and a rejected plan leaves no copies", async () => {
  const h = await channel();
  await assert.rejects(h.run("plan_campaign", request("/etc/passwd")), /No se encontró/);
  await assert.rejects(h.run("plan_campaign", request(h.image, { ads: [{ name: "Uno", type: "video", file: h.image }] })), /es una imagen/);
  await assert.rejects(h.run("plan_campaign", request(h.image, { ads: [{ name: "Uno", file: h.image, creative: "9" }] })), /file/);
  assert.deepEqual(h.calls, []);
  const rejected = await channel(true);
  await assert.rejects(rejected.run("plan_campaign", request(rejected.image)), /rechazado/);
  assert.equal(rejected.removed.length, 2);
  assert.equal(rejected.jobs.length, 0);
});
