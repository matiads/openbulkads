import { test } from "node:test";
import assert from "node:assert/strict";
import { keepsWhatsappMessage, readWhatsappMessage, writeWhatsappMessage } from "../lib/whatsapp-message";
import { modelStory } from "../lib/model";
import { runTools, runPlanPayload } from "../lib/mcp/tools-run";
import type { McpContext, McpSession } from "../lib/mcp/context";

/* eslint-disable @typescript-eslint/no-explicit-any */
const CONFIG = {
  type: "VISUAL_EDITOR", version: 2, media_type: "text", auto_follow_up: { text: "¿Alguna duda?" },
  text_format: { customer_action_type: "ice_breakers", message: { ice_breakers: [{ title: "Hola, quiero un producto", response: null }], quick_replies: [], text: "Bienvenido 👋" } },
  image_format: { customer_action_type: "quick_replies", message: { quick_replies: [{ title: "Más información" }], text: "Bienvenido 👋" } },
  ai_generated_icebreaker_toggle_enabled: true, template_id: "123", template_version: 6,
};
const RAW = JSON.stringify(CONFIG);
const story = (raw: unknown = RAW) => ({ page_id: "2", link_data: { message: "Texto", name: "Título", link: "https://api.whatsapp.com/send", page_welcome_message: raw, call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } } });

test("reads the greeting and customer message, and nothing from an unknown layout", () => {
  assert.deepEqual(readWhatsappMessage(story()), { greeting: "Bienvenido 👋", customerMessages: ["Hola, quiero un producto"] });
  for (const raw of [undefined, "", "Hola", "null", JSON.stringify({ media_type: "image" })]) assert.equal(readWhatsappMessage(story(raw ?? null)), undefined);
});

test("writes the own message, keeps the rest and detaches the saved template", () => {
  const result = writeWhatsappMessage(RAW, { whatsappMessage: "Hola, quiero el B" });
  assert.equal(typeof result, "string");
  const config = JSON.parse(result as string);
  assert.deepEqual(config.text_format.message, { ...CONFIG.text_format.message, ice_breakers: [{ title: "Hola, quiero el B", response: null }] });
  assert.deepEqual([config.image_format, config.auto_follow_up], [CONFIG.image_format, CONFIG.auto_follow_up]);
  assert.deepEqual([config.template_id, config.template_version, config.ai_generated_icebreaker_toggle_enabled], [undefined, undefined, false]);
  const greeted: any = writeWhatsappMessage(CONFIG, { whatsappGreeting: "Buenas" });
  assert.deepEqual([greeted.text_format.message.text, greeted.image_format.message.text, greeted.text_format.message.ice_breakers[0].title], ["Buenas", "Buenas", "Hola, quiero un producto"]);
  assert.equal(CONFIG.template_id, "123");
  assert.throws(() => writeWhatsappMessage(undefined, { whatsappMessage: "x" }), /no tiene un mensaje de WhatsApp/);
});

test("the creative carries the own message for images and videos, and the model's when omitted", () => {
  const p = { page: "2", message: "m", title: "t", description: "", link: "https://api.whatsapp.com/send", cta: "WHATSAPP_MESSAGE" };
  const s = { model: { story: story() }, imageHash: "h", videoId: "v", thumbnail: "x" };
  assert.equal(modelStory({ ...p, mediaType: "image" }, s).link_data.page_welcome_message, RAW);
  for (const mediaType of ["image", "video"]) assert.deepEqual(readWhatsappMessage(modelStory({ ...p, mediaType, whatsappMessage: "Quiero B" }, s))?.customerMessages, ["Quiero B"]);
});

test("detects when Meta did not keep the approved texts", () => {
  const own = { whatsappMessage: "Quiero B" };
  assert.equal(keepsWhatsappMessage(story(writeWhatsappMessage(RAW, own)), own), true);
  assert.equal(keepsWhatsappMessage(story(), own), false);
  assert.equal(keepsWhatsappMessage(story(null), own), false);
  assert.equal(keepsWhatsappMessage(undefined, own), false);
});

function plan(input: object, raw: unknown = RAW) {
  const model = { id: "7", name: "Base", account_id: "1", campaign: { id: "8", name: "WhatsApp", status: "ACTIVE" }, adset: { id: "5", name: "ADV", destination_type: "WHATSAPP" }, creative: { id: "13", account_id: "1", object_story_spec: story(raw) } };
  const session = {
    user: "alice", call: async () => model, selectedAccounts: async () => ["act_1"], planSecret: "k".repeat(40), now: () => Date.parse("2026-10-30T12:00:00Z"),
    prepareJob: async (payload: any) => ({ payload, state: {}, status: "ready" }), submitRun: async () => { throw new Error("unused"); }, listRunJobs: async () => [], startRun: () => {},
  } as unknown as McpSession;
  const ctx: McpContext = { resolve: async () => session };
  return runTools.find((t) => t.name === "plan_campaign")!.run({ account: "act_1", modelAd: "7", placement: "ads", ...input }, ctx) as Promise<any>;
}
const file = { type: "image", drive: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" };

test("plan_campaign shows each WhatsApp message and sends only the own ones", async () => {
  const result = await plan({ ads: [{ name: "a", ...file, whatsappMessage: "Quiero A" }, { name: "b", ...file }, { name: "c", creative: "9" }] });
  assert.match(result.preview, /cliente:\*\* "Quiero A"\n- \*\*Saludo de WhatsApp:\*\* Bienvenido 👋 \(igual al anuncio base\)/);
  assert.match(result.preview, /cliente:\*\* "Hola, quiero un producto" \(igual al anuncio base\)/);
  const { ads } = runPlanPayload(result.plan, "id") as any;
  assert.deepEqual(ads.map((a: any) => a.whatsappMessage), ["Quiero A", undefined, undefined]);
  assert.equal("whatsappMessage" in ads[1], false);
});

test("plan_campaign applies a common message except to existing creatives, and rejects invalid ones", async () => {
  const result = await plan({ whatsappMessage: "Quiero X", ads: [{ name: "a", ...file }, { name: "b", ...file, whatsappMessage: "Quiero B" }, { name: "c", creative: "9" }] });
  assert.deepEqual(result.plan.ads.map((a: any) => a.whatsappMessage), ["Quiero X", "Quiero B", undefined]);
  await assert.rejects(plan({ ads: [{ name: "c", creative: "9", whatsappMessage: "x" }] }), /archivo nuevo/);
  await assert.rejects(plan({ ads: [{ name: "a", ...file, whatsappMessage: "x".repeat(81) }] }), /whatsappMessage/);
  await assert.rejects(plan({ ads: [{ name: "a", ...file, whatsappMessage: "a\nb" }] }), /una sola línea/);
  assert.match((await plan({ ads: [{ name: "a", ...file }] }, null)).preview, /no se pudo leer/);
});
