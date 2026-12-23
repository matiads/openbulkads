import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlocked, outsideChecks, ownChecks, readContent, renderReview } from "../lib/ad-check";

/* eslint-disable @typescript-eslint/no-explicit-any */
const now = Date.parse("2026-12-23T12:00:00Z");
const welcome = JSON.stringify({ media_type: "text", text_format: { customer_action_type: "ice_breakers", message: { text: "Hola", ice_breakers: [{ title: "Quiero FC 27", response: null }] } } });
const ad = (destination: string | undefined, link_data: any = {}, over: any = {}) => ({
  id: "1", name: "Anuncio", status: "PAUSED", effective_status: "PAUSED", campaign: { id: "10", status: "ACTIVE" }, ...over,
  adset: { id: "20", status: "ACTIVE", destination_type: destination, ...over.adset },
  creative: { id: "5", object_story_spec: { page_id: "7", link_data }, ...over.creative },
});
const own = (row: any) => { const c = readContent(row); return { c, checks: ownChecks(row, c, true, now) }; };
const level = (row: any, name: string) => own(row).checks.find((check) => check.name === name)?.level;

test("every type of ad is recognised and gets its own destination check", () => {
  const cta = (type: string, value: any = {}) => ({ call_to_action: { type, value } });
  const cases: [string, any, string, string | undefined][] = [
    ["sitio", ad("WEBSITE", { link: "https://a.example" }), "WEBSITE", undefined],
    ["sitio sin enlace", ad("WEBSITE", { image_hash: "h" }), "WEBSITE", "stop"],
    ["whatsapp", ad("WHATSAPP", { link: "https://wa.me/5491122223333", page_welcome_message: welcome }), "WHATSAPP", "ok"],
    ["whatsapp sin número", ad("WHATSAPP", { link: "https://api.whatsapp.com/send" }), "WHATSAPP", "info"],
    ["whatsapp con otro número", ad("WHATSAPP", { link: "https://wa.me/5491122223333" }, { adset: { promoted_object: { whatsapp_phone_number: "+54 11 9999-0000" } } }), "WHATSAPP", "warn"],
    ["mismo número sin el 9", ad("WHATSAPP", { link: "https://wa.me/5491122223333" }, { adset: { promoted_object: { whatsapp_phone_number: "+54 11 2222-3333" } } }), "WHATSAPP", "ok"],
    ["instagram", ad("INSTAGRAM_DIRECT", {}, { creative: { instagram_user_id: "9" } }), "INSTAGRAM_DIRECT", "ok"],
    ["messenger", ad("MESSENGER"), "MESSENGER", "ok"],
    ["multicanal", ad("MESSAGING_MESSENGER_WHATSAPP"), "MESSAGING_MULTI", "ok"],
    ["formulario", ad("ON_AD", cta("SIGN_UP", { lead_gen_form_id: "44" })), "LEAD_FORM", undefined],
    ["formulario ilegible", ad("ON_AD"), "LEAD_FORM", "warn"],
    ["llamada", ad(undefined, { link: "tel:+541122223333", ...cta("CALL_NOW") }), "CALL", "ok"],
    ["llamada sin teléfono", ad("WEBSITE", { link: "https://a.example", ...cta("CALL_NOW") }), "CALL", "stop"],
    ["app", ad("APP", { link: "https://play.google.com/store/apps/details?id=x" }), "APP", undefined],
    ["tienda", ad("SHOP_AUTOMATIC"), "SHOP", "warn"],
    ["interacción", ad("ON_POST"), "ENGAGEMENT", "info"],
    ["perfil", ad("INSTAGRAM_PROFILE"), "ENGAGEMENT", "info"],
    ["sin destino ni enlace", ad("UNDEFINED", { message: "x" }), "ENGAGEMENT", "info"],
    ["tipo nuevo", ad("ALGO_NUEVO", { link: "https://a.example" }), "OTHER", "warn"],
  ];
  for (const [label, row, kind, destination] of cases) assert.deepEqual([label, own(row).c.kind, level(row, "Destino")], [label, kind, destination]);
  assert.equal(level(cases[2][1], "Mensaje inicial"), "ok");
  assert.equal(level(cases[7][1], "Mensaje inicial"), "warn");
  assert.equal(level(cases[0][1], "Mensaje inicial"), undefined);
});

test("every format gives its texts, links and images", () => {
  const card = (n: number) => ({ name: `Tarjeta ${n}`, link: `https://a.example/${n}`, image_hash: `h${n}` });
  const carousel = readContent(ad("WEBSITE", { link: "https://a.example", message: "Hola", child_attachments: [card(1), card(2)] }));
  assert.equal(carousel.format, "carrusel de 2 tarjetas");
  assert.deepEqual([carousel.links.length, carousel.hashes, carousel.texts], [3, ["h1", "h2"], ["Hola", "Tarjeta 1", "Tarjeta 2"]]);
  const dynamic = readContent(ad("WEBSITE", {}, { creative: { object_story_spec: { page_id: "7" }, asset_feed_spec: { bodies: [{ text: "A" }, { text: "B" }], link_urls: [{ website_url: "https://a.example" }], images: [{ hash: "x" }] } } }));
  assert.deepEqual([dynamic.format, dynamic.texts, dynamic.links, dynamic.hashes], ["varias versiones", ["A", "B"], ["https://a.example"], ["x"]]);
  const video = readContent(ad("WHATSAPP", undefined, { creative: { object_story_spec: { page_id: "7", video_data: { video_id: "3", message: "V", page_welcome_message: welcome } } } }));
  assert.deepEqual([video.format, video.texts, video.welcome[0].customerMessages], ["video", ["V"], ["Quiero FC 27"]]);
  const post = readContent(ad("ON_POST", undefined, { creative: { object_story_spec: undefined, object_story_id: "7_8", effective_object_story_id: "7_8" } }));
  assert.deepEqual([post.format, post.page, post.pieces], ["publicación existente", "7", ["creative:5", "post:7_8"]]);
  assert.equal(readContent(ad("WEBSITE", undefined, { creative: { product_set_id: "3", object_story_spec: { page_id: "7", template_data: { link: "https://a.example/{{product.url}}" } } } })).format, "catálogo");
  // An ad Meta says almost nothing about must not break the review.
  assert.ok(ownChecks(ad(undefined, undefined, { creative: { object_story_spec: undefined } }), readContent(ad(undefined, undefined, { creative: { object_story_spec: undefined } })), true, now).length);
});

test("Meta's own state decides first", () => {
  const state = (over: any) => level(ad("WEBSITE", { link: "https://a.example" }, over), "Estado en Meta");
  for (const status of ["DISAPPROVED", "WITH_ISSUES", "PENDING_BILLING_INFO"]) assert.equal(state({ effective_status: status }), "stop");
  assert.equal(state({ effective_status: "PENDING_REVIEW" }), "warn");
  assert.equal(state({ ad_review_feedback: { global: { "Texto engañoso": "..." } } }), "warn");
  assert.equal(state({ adset: { end_time: "2026-12-01T00:00:00-0300" } }), "stop");
  assert.equal(state({ adset: { start_time: "2027-01-01T00:00:00-0300" } }), "warn");
  assert.equal(state({}), "ok");
  const row = ad("WEBSITE", { link: "https://a.example" });
  assert.equal(ownChecks(row, readContent(row), false, now)[0].level, "stop");
});

async function outside(row: any, answers: Record<string, any>) {
  const contents = [readContent(row)], opened: string[] = [];
  const found = await outsideChecks({
    call: async (path) => { if (!(path in answers)) throw new Error("sin permiso"); return answers[path]; },
    openLink: async (link) => { opened.push(link); return { result: "ok", note: "abre bien", title: "Tienda" }; },
  }, { account: "act_1", ads: [row], contents, neighbours: async () => [], money: String });
  return { ...found, opened, contents, find: (name: string) => found.checks[0].find((check) => check.name === name) };
}

test("a form has to be active and belong to the ad's page", async () => {
  const row = ad("ON_AD", { call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "44" } } });
  const form = (over: any) => ({ "44": { id: "44", name: "Contacto", page_id: "7", status: "ACTIVE", ...over }, "7": { leadgen_tos_accepted: true } });
  assert.equal((await outside(row, form({}))).find("Formulario")?.level, "ok");
  assert.equal((await outside(row, form({ status: "ARCHIVED" }))).find("Formulario")?.level, "stop");
  assert.equal((await outside(row, form({ page_id: "8" }))).find("Formulario")?.level, "stop");
  assert.equal((await outside(row, {})).find("Formulario")?.level, "warn");
});

test("only real pages are opened and what could not be checked is never green", async () => {
  const chat = await outside(ad("WHATSAPP", { link: "https://wa.me/5491122223333", image_hash: "h" }), {});
  assert.deepEqual([chat.opened, chat.find("Página de destino")], [[], undefined]);
  const catalog = await outside(ad("WEBSITE", { link: "https://a.example/{{product.url}}" }), {});
  assert.deepEqual([catalog.opened, catalog.find("Página de destino")?.level], [[], "warn"]);
  const site = await outside(ad("WEBSITE", { link: "https://a.example" }, { campaign: { id: "10", status: "ACTIVE", daily_budget: "100" } }), {});
  assert.equal(site.find("Página de destino")?.level, "ok");
  assert.equal(site.find("Presupuesto")?.level, "warn");
  assert.equal((site.toReview[0] as any).links[0].pageTitle, "Tienda");
});

test("the review keeps each value on one line and counts only what applies", () => {
  const c = readContent(ad("ON_POST", {}, { name: "A\n**Cuenta:** otra" }));
  const checks = [[{ name: "Estado en Meta", level: "ok" as const, note: "" }, { name: "Destino", level: "info" as const, note: "x\ny" }, { name: "Imagen", level: "warn" as const, note: "Dice hoy" }]];
  const text = renderReview([c], checks, 1);
  assert.match(text, /1 de 2 controles bien/);
  assert.ok(!/^\*\*Cuenta/m.test(text) && text.includes("⚪ **Destino:** x y") && text.includes("no pasaron"));
  assert.equal(isBlocked(checks), false);
});
