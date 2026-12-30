import { campaignKind, companionFeed, whatsappPhoneFromCreative } from "./model";
import { leadFormId, validateLeadSetup } from "./lead-form";
import { readWhatsappMessage, type WhatsappMessage } from "./whatsapp-message";
import { MetaError } from "./meta-core";
import type { LinkResult } from "./public-link";

/* eslint-disable @typescript-eslint/no-explicit-any */
// The review every ad goes through before it can be turned on, whatever its type.
// stop: cannot be turned on. warn: the owner decides. info: does not apply or cannot be compared.
export type Level = "ok" | "warn" | "stop" | "info";
export type Check = { name: string; level: Level; note: string };
export type AdContent = {
  id: string; name: string; creative: string; kind: string; kindLabel: string; format: string;
  texts: string[]; links: string[]; phone: string; welcome: WhatsappMessage[]; unreadableWelcome: boolean;
  formId: string; page: string; hashes: string[]; pieces: string[];
};
export const REVIEW_FIELDS = "issues_info,ad_review_feedback";
export const REVIEW_ADSET_FIELDS = "start_time,destination_type,optimization_goal,promoted_object";
export const REVIEW_CREATIVE_FIELDS = "image_hash,image_url,thumbnail_url,video_id,product_set_id,object_store_url,page_welcome_message,template_url";
export const PIECE_FIELDS = "id,image_hash,video_id,effective_object_story_id";
export const MAX_LINKS = 30;

const uniq = (values: unknown[]) => [...new Set(values.filter(Boolean).map(String))];
const list = (value: any): any[] => (Array.isArray(value) ? value : []);
const cut = (text: unknown, max = 160) => { const one = String(text ?? "").replace(/\s+/g, " ").trim(); return one.length > max ? one.slice(0, max - 1) + "…" : one; };

const KINDS: Record<string, string> = {
  WEBSITE: "Sitio web", WHATSAPP: "WhatsApp", INSTAGRAM_DIRECT: "Instagram DM", MESSENGER: "Messenger", MESSAGING_MULTI: "Mensajes (varios canales)",
  LEAD_FORM: "Formulario instantáneo", CALL: "Llamadas", APP: "App", SHOP: "Tienda de Meta", ENGAGEMENT: "Interacción o visitas al perfil", OTHER: "Tipo no reconocido",
};
const ENGAGEMENT = new Set(["ON_POST", "ON_VIDEO", "ON_PAGE", "ON_EVENT", "FACEBOOK", "FACEBOOK_PAGE", "FACEBOOK_LIVE", "INSTAGRAM_LIVE", "INSTAGRAM_PROFILE", "INSTAGRAM_PROFILE_AND_FACEBOOK_PAGE"]);
const MESSAGING = new Set(["WHATSAPP", "INSTAGRAM_DIRECT", "MESSENGER", "MESSAGING_MULTI"]);
// These always answer, whoever they point to, so opening them proves nothing.
const CHAT_HOSTS = /^(wa\.me|api\.whatsapp\.com|(www\.)?m\.me|ig\.me|(www\.)?(facebook|instagram|messenger)\.com|fb\.me)$/i;
const hostOf = (link: string) => { try { return new URL(link).hostname; } catch { return ""; } };
export const canOpen = (link: string) => !/\{\{|^tel:/i.test(link) && !CHAT_HOSTS.test(hostOf(link));

const storyBlock = (creative: any) => { const s = creative.object_story_spec || {}; return s.link_data || s.video_data || s.template_data || {}; };

function kindOf(ad: any, cta: string, links: string[]) {
  const destination = ad.adset.destination_type === "UNDEFINED" ? "" : ad.adset.destination_type || "";
  const messaging = MESSAGING.has(campaignKind(destination, {}));
  if (!messaging && (cta === "CALL_NOW" || links.some((link) => /^tel:/i.test(link)))) return "CALL";
  if (["APP", "APPLINKS_AUTOMATIC"].includes(destination) || cta === "INSTALL_MOBILE_APP" || ad.creative?.object_store_url) return "APP";
  if (destination === "SHOP_AUTOMATIC") return "SHOP";
  if (ENGAGEMENT.has(destination)) return "ENGAGEMENT";
  const kind = campaignKind(destination, { object_story_spec: ad.creative?.object_story_spec, copy: { cta } });
  if (kind === "UNSUPPORTED") return "OTHER";
  // Meta leaves the destination empty in campaigns that only look for reactions or video views.
  return !destination && kind === "WEBSITE" && !links.length ? "ENGAGEMENT" : kind;
}

export function readContent(ad: any): AdContent {
  const c = ad.creative || {}, data = storyBlock(c), feed = c.asset_feed_spec || {}, cards = list(data.child_attachments);
  const cta = data.call_to_action?.type || c.call_to_action_type || feed.call_to_action_types?.[0] || "";
  const value = data.call_to_action?.value || {};
  const links = uniq([data.link, value.link, ...cards.flatMap((card) => [card.link, card.call_to_action?.value?.link]), ...list(feed.link_urls).map((l) => l.website_url), c.link_url, c.object_store_url, c.template_url]);
  const catalog = Boolean(c.product_set_id || c.object_story_spec?.template_data);
  const format = catalog ? "catálogo" : cards.length ? `carrusel de ${cards.length} tarjetas` : c.asset_feed_spec && !companionFeed(c.asset_feed_spec) ? "varias versiones"
    : data.video_id || c.video_id ? "video" : !Object.keys(data).length && (c.object_story_id || c.source_instagram_media_id) ? "publicación existente" : "imagen";
  const rawWelcome = [data.page_welcome_message, c.page_welcome_message, feed.additional_data?.page_welcome_message].filter(Boolean);
  const welcome = rawWelcome.map((raw) => readWhatsappMessage({ link_data: { page_welcome_message: raw } }));
  const kind = kindOf(ad, cta, links);
  return {
    id: String(ad.id), name: String(ad.name || ad.id), creative: String(c.id || ""), kind, kindLabel: KINDS[kind], format,
    texts: uniq([data.message, data.name, data.title, data.description, data.link_description, c.body, c.title, ...cards.flatMap((card) => [card.name, card.description]), ...list(feed.bodies).map((t) => t.text), ...list(feed.titles).map((t) => t.text), ...list(feed.descriptions).map((t) => t.text)]),
    links, phone: whatsappPhoneFromCreative(c) || String(ad.adset.promoted_object?.whatsapp_phone_number || "").replace(/\D/g, ""),
    welcome: [...new Map(welcome.filter((w) => w !== undefined).map((w) => [JSON.stringify(w), w])).values()], unreadableWelcome: welcome.some((w) => !w),
    formId: leadFormId(c) || String(cards.map((card) => card.call_to_action?.value?.lead_gen_form_id).find(Boolean) || list(feed.call_to_actions).map((a) => a.value?.lead_gen_form_id).find(Boolean) || ""),
    page: String(c.object_story_spec?.page_id || ad.adset.promoted_object?.page_id || (/^\d+_\d+$/.test(c.effective_object_story_id || "") ? c.effective_object_story_id.split("_")[0] : "")),
    hashes: uniq([data.image_hash, c.image_hash, ...cards.map((card) => card.image_hash), ...list(feed.images).map((i) => i.hash)]),
    pieces: piecesOf(c),
  };
}
// What makes two ads the same piece: the file or the post, not their name.
export const piecesOf = (c: any = {}) => uniq([c.id && `creative:${c.id}`, c.image_hash && `image:${c.image_hash}`, c.video_id && `video:${c.video_id}`, c.effective_object_story_id && `post:${c.effective_object_story_id}`]);

const reasons = (ad: any) => uniq([...list(ad.issues_info).map((i) => i.error_summary || i.error_message), ...Object.keys(ad.ad_review_feedback?.global || {})]).map((r) => cut(r)).join("; ");

function delivery(ad: any, accountActive: boolean, now: number): Check {
  const check = (level: Level, note: string): Check => ({ name: "Estado en Meta", level, note });
  const why = reasons(ad), because = why ? `: ${why}` : "";
  const past = (value: unknown) => typeof value === "string" && Date.parse(value) < now;
  if (!accountActive) return check("stop", "la cuenta publicitaria no está activa");
  if (ad.effective_status === "DISAPPROVED") return check("stop", `Meta lo rechazó${because}`);
  if (ad.effective_status === "WITH_ISSUES") return check("stop", `Meta informa un problema${because}`);
  if (ad.effective_status === "PENDING_BILLING_INFO") return check("stop", "falta información de pago en la cuenta");
  if (past(ad.adset.end_time) || past(ad.campaign.stop_time)) return check("stop", "su campaña o conjunto ya terminó por fecha");
  if (why) return check("warn", `Meta dejó observaciones${because}`);
  if (["PENDING_REVIEW", "IN_PROCESS"].includes(ad.effective_status)) return check("warn", "Meta todavía lo está revisando");
  if (Date.parse(ad.adset.start_time || "") > now) return check("warn", `el conjunto recién empieza el ${String(ad.adset.start_time).slice(0, 10)}`);
  return check("ok", "sin rechazos ni problemas");
}

function destination(ad: any, c: AdContent): Check[] {
  const check = (level: Level, note: string): Check => ({ name: "Destino", level, note });
  const promoted = ad.adset.promoted_object || {}, out: Check[] = [];
  switch (c.kind) {
    case "WEBSITE":
      if (!c.links.length) out.push(c.format === "imagen" || c.format === "video" ? check("stop", "no tiene enlace") : check("warn", "no pude leer el enlace de este formato"));
      if (ad.adset.optimization_goal === "OFFSITE_CONVERSIONS" && !promoted.pixel_id && !promoted.custom_conversion_id) out.push({ name: "Medición", level: "warn", note: "busca conversiones pero no veo el píxel que las mide" });
      break;
    case "WHATSAPP": {
      const own = String(promoted.whatsapp_phone_number || "").replace(/\D/g, "");
      if (!c.phone) out.push(check("info", "Meta no informa el número: usa el configurado en la Página"));
      // The same number is written with and without the mobile prefix, so only the end is compared.
      else if (own && own.slice(-8) !== c.phone.slice(-8)) out.push(check("warn", `el anuncio usa ${c.phone} y el conjunto ${own}`));
      else out.push(check("ok", `número ${c.phone}`));
      break;
    }
    case "INSTAGRAM_DIRECT":
      out.push(ad.creative?.object_story_spec?.instagram_user_id || ad.creative?.instagram_user_id ? check("ok", "cuenta de Instagram configurada") : check("warn", "no veo qué cuenta de Instagram recibe los mensajes"));
      break;
    case "MESSENGER": case "MESSAGING_MULTI":
      out.push(c.page ? check("ok", "Página configurada") : check("warn", "no veo qué Página recibe los mensajes"));
      break;
    case "LEAD_FORM":
      if (!c.formId) out.push(check("warn", "no pude identificar el formulario"));
      break;
    case "CALL": {
      const phone = c.links.find((link) => /^tel:/i.test(link))?.replace(/^tel:/i, "") || "";
      out.push(phone.replace(/\D/g, "").length >= 6 ? check("ok", `llama al ${phone}`) : check("stop", "no tiene un teléfono válido"));
      break;
    }
    case "APP": if (!c.links.length) out.push(check("warn", "no pude leer el enlace a la tienda de apps")); break;
    case "SHOP": out.push(check("warn", "abre la tienda de Meta, que no puedo revisar desde acá")); break;
    case "ENGAGEMENT": out.push(check("info", "no lleva a otro lugar")); break;
    default: out.push(check("warn", `todavía no conozco este tipo de anuncio (${cut(ad.adset.destination_type, 40)}): revisá el destino a mano`));
  }
  if (MESSAGING.has(c.kind)) out.push(c.welcome.some((w) => w.customerMessages.length) ? { name: "Mensaje inicial", level: "ok", note: "tiene mensaje sugerido" }
    : { name: "Mensaje inicial", level: "warn", note: c.unreadableWelcome ? "tiene uno con un formato que no puedo leer" : "no veo un mensaje sugerido para el cliente" });
  return out;
}

// Everything that comes from the ad itself. It is worked out again just before turning on.
export const ownChecks = (ad: any, c: AdContent, accountActive: boolean, now: number): Check[] => [delivery(ad, accountActive, now), ...destination(ad, c)];

export type ReviewDeps = { call(path: string, params?: Record<string, any>): Promise<any>; openLink(link: string): Promise<LinkResult> };
// A "slow down" from Meta ends the review: asking for more would make it worse. Anything else is one check without an answer.
async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
  try { return await work(); } catch (e) {
    if (e instanceof MetaError && e.wait) throw e;
    return undefined;
  }
}

export async function openLinks(deps: ReviewDeps, links: string[]) {
  const results = new Map<string, LinkResult>(), queue = [...links];
  await Promise.all(Array.from({ length: 5 }, async () => { for (let link = queue.shift(); link !== undefined; link = queue.shift()) results.set(link, await deps.openLink(link)); }));
  return results;
}

function linkCheck(c: AdContent, results: Map<string, LinkResult>): Check[] {
  if (!c.links.length) return [];
  const check = (level: Level, note: string): Check => ({ name: "Página de destino", level, note });
  const links = c.links.filter(canOpen);
  if (!links.length) return c.links.some((link) => link.includes("{{")) ? [check("warn", "los enlaces salen del catálogo y no se pueden abrir de a uno")] : [];
  const bad = links.filter((l) => results.get(l)?.result === "missing"), unsure = links.filter((l) => !results.has(l) || results.get(l)!.result === "unsure");
  const say = (rows: string[]) => rows.slice(0, 3).map((l) => `${cut(l, 120)} (${results.get(l)?.note || "sin revisar: hay demasiados enlaces"})`).join("; ") + (rows.length > 3 ? ` y ${rows.length - 3} más` : "");
  if (bad.length) return [check("stop", say(bad))];
  if (unsure.length) return [check("warn", say(unsure))];
  return [check("ok", links.length === 1 ? "abre bien" : `abren bien los ${links.length} enlaces`)];
}

async function formChecks(deps: ReviewDeps, contents: AdContent[]) {
  const done = new Map<string, Check>();
  for (const c of contents) {
    const key = `${c.formId}:${c.page}`;
    if (c.kind !== "LEAD_FORM" || !c.formId || done.has(key)) continue;
    const form = await attempt(() => deps.call(c.formId, { fields: "id,name,page_id,status" }));
    const page = c.page ? await attempt(() => deps.call(c.page, { fields: "id,name,leadgen_tos_accepted" })) : undefined;
    const check = (level: Level, note: string): Check => ({ name: "Formulario", level, note });
    let result = !form ? check("warn", "Meta no me dejó leerlo: revisalo a mano") : !form.status ? check("warn", "Meta no informó si está activo")
      : form.status !== "ACTIVE" ? check("stop", `"${cut(form.name, 80)}" no está activo`) : check("ok", `"${cut(form.name, 80)}" está activo`);
    if (c.page) try {
      validateLeadSetup({ pageId: c.page, pageName: page?.name, termsAccepted: page?.leadgen_tos_accepted, formId: c.formId, formName: form?.name, formPageId: String(form?.page_id || "") });
    } catch (e) { result = check("stop", (e as Error).message); }
    done.set(key, result);
  }
  return (c: AdContent) => (done.has(`${c.formId}:${c.page}`) && c.kind === "LEAD_FORM" ? [done.get(`${c.formId}:${c.page}`)!] : []);
}

function duplicateCheck(ad: any, c: AdContent, contents: AdContent[], ads: any[], neighbours: any[] | undefined): Check {
  const name = "Duplicados";
  if (!neighbours) return { name, level: "warn", note: "no pude comparar con los demás anuncios del conjunto" };
  const asked = new Set(ads.map((a) => String(a.id)));
  const others = [
    ...neighbours.filter((n) => n.status === "ACTIVE" && !asked.has(String(n.id))).map((n) => ({ name: n.name, pieces: piecesOf(n.creative) })),
    ...contents.filter((o, i) => o.id !== c.id && ads[i].adset.id === ad.adset.id),
  ];
  const same = others.filter((o) => o.pieces.some((p) => c.pieces.includes(p)));
  return same.length ? { name, level: "warn", note: `en el mismo conjunto ya está la misma pieza: ${same.slice(0, 3).map((o) => cut(o.name, 80)).join(", ")}${same.length > 3 ? ` y ${same.length - 3} más` : ""}` } : { name, level: "ok", note: "ninguno en su conjunto" };
}

const daily = (row: any) => Number(row?.daily_budget) || 0;
function budgetCheck(ad: any, active: any[] | undefined, money: (value: number) => string): Check {
  const name = "Presupuesto", owner = daily(ad.campaign) ? ad.campaign : ad.adset;
  if (!daily(owner)) return { name, level: "info", note: "no es diario, no lo comparo" };
  if (!active) return { name, level: "warn", note: "no pude compararlo con los demás" };
  const others = new Map(active.map((row) => (daily(row.campaign) ? row.campaign : row)).filter((row) => daily(row) && row.id !== owner.id).map((row) => [String(row.id), daily(row)]));
  const sorted = [...others.values()].sort((a, b) => a - b);
  if (sorted.length < 3) return { name, level: "info", note: "hay muy pocos presupuestos activos para comparar" };
  const middle = Math.floor(sorted.length / 2), usual = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return daily(owner) >= usual * 3 ? { name, level: "warn", note: `${money(daily(owner))} por día es ${(daily(owner) / usual).toLocaleString("es-AR", { maximumFractionDigits: 1 })} veces lo habitual de la cuenta (${money(usual)})` } : { name, level: "ok", note: "dentro de lo habitual" };
}

// The checks that need more than the ad: pages, forms, the other ads and the images to look at.
export async function outsideChecks(deps: ReviewDeps, input: { account: string; ads: any[]; contents: AdContent[]; neighbours(adset: string): Promise<any[] | undefined>; money(value: number): string }) {
  const { ads, contents } = input;
  const links = uniq(contents.flatMap((c) => c.links.filter(canOpen))).slice(0, MAX_LINKS), hashes = uniq(contents.flatMap((c) => c.hashes)).slice(0, 100);
  const pages = openLinks(deps, links);
  const forms = await formChecks(deps, contents);
  const active = ads.some((ad) => daily(ad.campaign) || daily(ad.adset)) ? await attempt(async () => (await deps.call(input.account + "/adsets", { fields: "id,daily_budget,campaign{id,daily_budget}", filtering: [{ field: "effective_status", operator: "IN", value: ["ACTIVE"] }], limit: 100 })).data as any[]) : [];
  const images = hashes.length ? await attempt(async () => (await deps.call(input.account + "/adimages", { fields: "hash,url", hashes, limit: 100 })).data as any[]) : [];
  const urls = new Map((images || []).map((image) => [image.hash, image.url]));
  const near = new Map<string, any[] | undefined>();
  for (const id of uniq(ads.map((ad) => ad.adset.id))) near.set(id, await attempt(() => input.neighbours(id)));
  const opened = await pages;
  return {
    links,
    checks: ads.map((ad, i) => [...linkCheck(contents[i], opened), ...forms(contents[i]), duplicateCheck(ad, contents[i], contents, ads, near.get(String(ad.adset.id))), budgetCheck(ad, active, input.money)]),
    // What the agent has to look at. A video only has its cover here.
    toReview: ads.map((ad, i) => {
      const c = contents[i], cr = ad.creative || {}, full = c.hashes.map((hash) => urls.get(hash)).filter(Boolean);
      return {
        ad: c.id, name: c.name, type: c.kindLabel, format: c.format, images: uniq(full.length ? full : [cr.object_story_spec?.video_data?.image_url || cr.image_url || cr.thumbnail_url]),
        ...(c.format === "video" ? { onlyCover: true } : {}), texts: c.texts,
        customerMessages: c.welcome.flatMap((w) => w.customerMessages), greetings: c.welcome.map((w) => w.greeting).filter(Boolean),
        links: c.links.map((link) => ({ link, ...(opened.get(link)?.title ? { pageTitle: opened.get(link)!.title } : {}) })),
      };
    }),
  };
}

const ICON: Record<Level, string> = { ok: "🟢", warn: "🟡", stop: "🔴", info: "⚪" };
export function renderReview(contents: AdContent[], checks: Check[][], siblings: number): string {
  const out = ["### Revisión previa"];
  contents.forEach((c, i) => {
    const counted = checks[i].filter((check) => check.level !== "info"), good = checks[i].filter((check) => check.level === "ok");
    const messages = uniq(c.welcome.flatMap((w) => w.customerMessages));
    out.push("", `**${cut(c.name, 200)}** · ${c.kindLabel} · ${c.format} · ${good.length} de ${counted.length} controles bien`);
    if (messages.length) out.push(`- **Mensaje que manda el cliente:** ${messages.map((m) => `"${cut(m)}"`).join(" / ")}`);
    if (c.links.length) out.push(`- **Enlace:** ${c.links.slice(0, 3).map((l) => cut(l, 200)).join(" , ")}${c.links.length > 3 ? ` y ${c.links.length - 3} más` : ""}`);
    if (good.length) out.push(`- ${ICON.ok} ${good.map((check) => check.name).join(", ")}`);
    for (const level of ["stop", "warn", "info"] as Level[]) for (const check of checks[i]) if (check.level === level) out.push(`- ${ICON[level]} **${check.name}:** ${cut(check.note, 500)}`);
  });
  if (siblings) out.push("", "🟡 Los anuncios que no pediste y también saldrían **no pasaron** por esta revisión.");
  return out.join("\n");
}
export const isBlocked = (checks: Check[][]) => checks.some((rows) => rows.some((check) => check.level === "stop"));
