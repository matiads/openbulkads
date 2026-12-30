import { test } from "node:test";
import assert from "node:assert/strict";
import { companionFeed, describeModel, feedDestinations, keepsFeed } from "../lib/model";
import { withPageToken } from "../lib/page-token";
import { readTools } from "../lib/mcp/tools-read";
import { runTools } from "../lib/mcp/tools-run";
import type { McpContext, McpSession } from "../lib/mcp/context";

/* eslint-disable @typescript-eslint/no-explicit-any */
const action = (app: string, type = "MESSAGE_PAGE") => ({ type, value: { app_destination: app, link: "https://example.com/" } });
const several = { optimization_type: "DOF_MESSAGING_DESTINATION", call_to_actions: [action("MESSENGER"), action("WHATSAPP", "WHATSAPP_MESSAGE")] };
const saved = { ...several, additional_data: { is_click_to_message: true, multi_share_end_card: false } };
const addon = { message_extensions: [{ type: "whatsapp" }] };
const welcome = JSON.stringify({ media_type: "text", text_format: { customer_action_type: "ice_breakers", message: { text: "Bienvenido", ice_breakers: [{ title: "Quiero info", response: null }] } } });
const creative = (feed: any, over: any = {}) => ({ id: "12", account_id: "1", asset_feed_spec: feed, object_story_spec: { page_id: "2", video_data: { video_id: "5", title: "T", message: "M", page_welcome_message: welcome, call_to_action: { type: "MESSAGE_PAGE", value: { app_destination: "MESSENGER", link: "https://example.com/" } }, ...over } } });
const row = (destination: string, c: any) => ({ id: "7", name: "Base", status: "ACTIVE", account_id: "1", campaign: { id: "8", name: "Campaña", objective: "OUTCOME_ENGAGEMENT", status: "ACTIVE", daily_budget: "1000" }, adset: { id: "3", name: "Conjunto", destination_type: destination }, creative: c });
const formCreative = { id: "12", account_id: "1", object_story_spec: { page_id: "2", link_data: { image_hash: "h", name: "T", message: "M", link: "http://fb.me/", call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "44" } } } } };

test("several destinations and the WhatsApp add-on keep their single file; anything else is still rejected", () => {
  assert.deepEqual(companionFeed(saved), several);
  assert.deepEqual(companionFeed(addon), addon);
  assert.deepEqual(feedDestinations(several), ["Messenger", "WhatsApp"]);
  const model: any = describeModel(creative(saved));
  assert.equal(model.supported, true);
  assert.deepEqual(model.feed, several);
  for (const feed of [
    {}, { images: [] }, { ...several, images: [{ hash: "h" }] }, { ...several, optimization_type: "REGULAR" }, { ...several, call_to_actions: [] },
    { optimization_type: several.optimization_type }, { ...several, call_to_actions: [action("OTRO")] }, { message_extensions: [{ type: "otro" }] }, { message_extensions: [] },
    { ...several, additional_data: { otro: true } }, { ...addon, titles: [{ text: "x" }] },
  ]) assert.equal(describeModel(creative(feed)).supported, false, JSON.stringify(feed));
  assert.equal(describeModel({ id: "1", asset_feed_spec: several, object_story_spec: { page_id: "2", link_data: { child_attachments: [{}] } } }).supported, false);
});

test("the final read has to show every destination and add-on", () => {
  assert.equal(keepsFeed({ ...saved, call_to_actions: [...several.call_to_actions].reverse() }, several), true);
  assert.equal(keepsFeed({ ...several, call_to_actions: [action("MESSENGER")] }, several), false);
  assert.equal(keepsFeed(undefined, several), false);
  assert.equal(keepsFeed({}, addon), false);
  assert.equal(keepsFeed(addon, addon), true);
});

test("only the list of forms uses the Page's token, asked once and never returned", async () => {
  const calls: any[] = [];
  const call = withPageToken(async (token, path, params, method) => {
    calls.push([token, path, method]);
    return params?.fields === "access_token" ? { id: path, access_token: "page-token" } : { data: [{ id: "44" }] };
  }, "user-token");
  const results = [await call("2/leadgen_forms", { fields: "id,name" }), await call("2/leadgen_forms"), await call("44"), await call("2/leadgen_forms", {}, "POST")];
  assert.deepEqual(calls, [["user-token", "2", undefined], ["page-token", "2/leadgen_forms", "GET"], ["page-token", "2/leadgen_forms", "GET"], ["user-token", "44", "GET"], ["user-token", "2/leadgen_forms", "POST"]]);
  assert.doesNotMatch(JSON.stringify(results), /token/);
  let answers = 0;
  const denied = withPageToken(async () => (answers++, { id: "2" }), "user-token");
  await assert.rejects(denied("2/leadgen_forms"), /pages_show_list/);
  await assert.rejects(denied("2/leadgen_forms"), /pages_show_list/);
  assert.equal(answers, 2);
});

const getAd = (responses: Record<string, any>) => {
  const ctx = { resolve: async () => ({ user: "alice", call: async (path: string) => { if (!(path in responses)) throw new Error(`unexpected ${path}`); return responses[path]; }, selectedAccounts: async () => ["act_1"] }) } as unknown as McpContext;
  return readTools.find((t) => t.name === "get_ad")!.run({ ad: "7" }, ctx) as Promise<any>;
};
test("get_ad names the form, or gives its ID when Meta does not show the name", async () => {
  const base = { "7": row("ON_AD", formCreative), "2": { id: "2", name: "Página" } };
  assert.deepEqual((await getAd({ ...base, "44": { id: "44", name: "Contacto", page_id: "2", status: "ACTIVE" } })).model.leadForm, { id: "44", name: "Contacto", status: "ACTIVE" });
  assert.deepEqual((await getAd(base)).model.leadForm, { id: "44" });
  const multi = (await getAd({ "7": row("MESSAGING_MESSENGER_WHATSAPP", creative(saved)) })).model;
  assert.deepEqual([multi.supported, multi.kind, multi.destinations, multi.leadForm], [true, "MESSAGING_MULTI", ["Messenger", "WhatsApp"], undefined]);
  assert.equal((await getAd({ "7": row("WEBSITE", creative(addon)) })).model.whatsappExtension, true);
});

async function plan(model: any, state: any = {}, over: any = {}) {
  const session = { user: "alice", planSecret: "k".repeat(40), now: () => Date.parse("2026-10-30T12:00:00Z"), selectedAccounts: async () => ["act_1"], call: async (path: string) => { assert.equal(path, "7"); return model; }, prepareJob: async (payload: any) => ({ payload, state: payload.kind === "ad" ? state : {}, status: "ready" }), submitRun: async () => assert.fail(), listRunJobs: async () => [], startRun: () => assert.fail() } as unknown as McpSession;
  const result: any = await runTools.find((t) => t.name === "plan_campaign")!.run({ account: "act_1", modelAd: "7", campaignName: "Nueva", adsetName: "Nuevo", ads: [{ name: "Pieza", type: "image", drive: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" }], ...over }, { resolve: async () => session });
  return result.preview as string;
}
test("the preview the owner approves says which form and which destinations", async () => {
  const lead = row("ON_AD", formCreative);
  assert.match(await plan(lead, { leadSetup: { pageId: "2", formId: "44", formName: "Contacto", formStatus: "ACTIVE" } }), /formulario instantáneo "Contacto" \(ID 44\)/);
  assert.match(await plan(lead, { leadSetup: { pageId: "2", formId: "44", formName: "Contacto", formStatus: "ARCHIVED" } }), /no está activo: ARCHIVED/);
  assert.match(await plan(lead, { leadSetup: { pageId: "2", formId: "44" } }), /formulario instantáneo ID 44 \(Meta no dejó leer el nombre\)/);
  const multi = await plan(row("MESSAGING_MESSENGER_WHATSAPP", creative(saved)));
  assert.match(multi, /Messenger y WhatsApp \(los mismos del anuncio base\)/);
  assert.match(multi, /Quiero info/);
  assert.match(await plan(row("WEBSITE", creative(addon, { call_to_action: { type: "SHOP_NOW", value: { link: "https://example.com/" } } }))), /contacto por WhatsApp, igual al anuncio base/);
});
