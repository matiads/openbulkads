import { selection, checkSelection } from "./audience-targeting";
import { recoverySource } from "@/lib/recovery-source";
import { repositories } from "@/lib/repositories";
import { selectTemplateSets } from "@/lib/template-selection";
import { RECOVERY_FIELDS } from "@/lib/attribution-recovery";
import { CREATIVE_FIELDS, CTAS, campaignKind, describeModel, promotedObjectFromCreative, whatsappPhoneFromLink, isMetaCta, validateDestinationLink } from "@/lib/model";
import { buildCampaignParams, buildAdSetParams, validateSets, BID_STRATEGIES } from "@/lib/campaign-build";
import { instagramIdentity, resolveInstagramMedia, INSTAGRAM_WEB_CTAS, supportsInstagramWebDestination } from "@/lib/instagram-post";
import type { RunApproval } from "@/lib/run-approval";
import { createReadMemo } from "@/lib/meta-read-memo";
import { hasWhatsappOverride, MAX_CUSTOMER_MESSAGE, MAX_GREETING, writeWhatsappMessage } from "@/lib/whatsapp-message";
import { z } from "zod";
import { meta } from "@/lib/server";
import { mediaStore } from "@/lib/media/storage";
import { account, id, allPages, driveUrl } from "@/lib/meta-core";
import { assertDraftParent } from "@/lib/draft-parent";
import { inspectLeadSetup, leadFormId, validateLeadSetup } from "@/lib/lead-form";

const identifier = z.string().regex(/^\d+$/);
const runFields = {
  runId: z.string().uuid().optional(),
  runName: z.string().trim().min(1).max(200).optional(),
  runIndex: z.number().int().min(1).max(50).optional(),
  runTotal: z.number().int().min(1).max(50).optional(),
};
const adSchema = z.object({
  ...runFields,
  kind: z.literal("ad"),
  account: z.string(),
  adset: identifier,
  name: z.string().trim().min(1).max(200),
  source: z.enum(["existing", "drive", "upload", "instagram-post"]),
  creative: identifier.optional(),
  instagramMedia: identifier.optional(),
  instagramPermalink: z.string().max(2048).optional(),
  instagramCaption: z.string().max(5000).optional(),
  mediaType: z.enum(["image", "video"]).default("image"),
  drive: z.string().optional(),
  uploadKey: z.string().optional(),
  page: identifier.optional(),
  instagram: identifier.or(z.literal("")).optional(),
  message: z.string().max(5000).default(""),
  title: z.string().max(200).default(""),
  description: z.string().max(1000).default(""),
  urlTags: z.string().max(2048).default(""),
  model: identifier.optional(),
  link: z.string().optional(),
  cta: z.string().refine(isMetaCta, "Botón de Meta inválido.").default("LEARN_MORE"),
  targetGroup: z.string().max(200).optional(),
  whatsappMessage: z.string().trim().min(1).max(MAX_CUSTOMER_MESSAGE).optional(),
  whatsappGreeting: z.string().trim().min(1).max(MAX_GREETING).optional(),
});
const templateSchema = z.object({
  audiences: selection.optional(),
  ...runFields,
  kind: z.literal("template"),
  account: z.string(),
  campaign: identifier,
  name: z.string().trim().min(1).max(200),
  adsetIds: z.array(identifier).min(1).max(20).optional(),
  adsetName: z.string().trim().min(1).max(200).optional(),
});
const adsetCopySchema = z.object({
  audiences: selection.optional(),
  ...runFields,
  kind: z.literal("adset-copy"),
  account: z.string(),
  campaign: identifier,
  adset: identifier,
  name: z.string().trim().min(1).max(200),
});
const runStructureGroupSchema = z.object({
  key: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  rowKeys: z.array(z.string().min(1).max(100)).max(50).optional(),
});
const runPlanSchema = z.object({
  audiences: selection.optional(),
  ...runFields,
  kind: z.literal("run-plan"),
  account: z.string(),
  campaign: identifier,
  adset: identifier,
  placement: z.enum(["ads", "adset", "campaign"]),
  campaignName: z.string().trim().max(200).default(""),
  adsetName: z.string().trim().max(200).default(""),
  structureGroups: z.array(runStructureGroupSchema).max(20).optional(),
  ads: z.array(adSchema).min(1).max(20),
});
const targetingSchema = z.object({
  countries: z
    .array(z.string().regex(/^[A-Z]{2}$/))
    .max(300)
    .default([]),
  ageMin: z.number().int().min(18).max(65).nullable().default(null),
  ageMax: z.number().int().min(18).max(65).nullable().default(null),
  genders: z
    .array(z.union([z.literal(1), z.literal(2)]))
    .max(2)
    .default([]),
});
const campaignSetSchema = z.object({
  key: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  rowKeys: z.array(z.string().min(1).max(100)).max(50).optional(),
});
const campaignSchema = z.object({
  ...runFields,
  kind: z.literal("campaign"),
  account: z.string(),
  modelAdset: identifier,
  creativeModel: identifier.optional(),
  name: z.string().trim().min(1).max(200),
  cbo: z.boolean().default(false),
  budgetType: z.enum(["daily", "lifetime"]).default("daily"),
  budgetAmount: z.number().int().min(0).default(0),
  bidStrategy: z.enum(BID_STRATEGIES as [string, ...string[]]).default("LOWEST_COST_WITHOUT_CAP"),
  bidAmount: z.number().int().min(0).default(0),
  adBudgetType: z.enum(["daily", "lifetime"]).default("daily"),
  adBudgetAmount: z.number().int().min(0).default(0),
  startTime: z.string().datetime().optional(),
  endTime: z.string().datetime().optional(),
  targeting: targetingSchema.optional(),
  sets: z.array(campaignSetSchema).min(1).max(20),
});
type MetaReader = Awaited<ReturnType<typeof meta>>;
// Validates one owner-scoped job without storing it: parse, Meta reads and every check.
// Used by createJob and by MCP plans, so both reject exactly the same input.
// Reads are remembered only for this validation unless the caller shares a longer-lived reader.
export async function prepareJob(user: string, input: any, reader?: MetaReader) {
  const call = reader ?? createReadMemo(60_000)(await meta(user));
  const p: any = input.kind === "campaign" ? campaignSchema.parse(input) : input.kind === "template" ? templateSchema.parse(input) : input.kind === "adset-copy" ? adsetCopySchema.parse(input) : input.kind === "run-plan" ? runPlanSchema.parse(input) : adSchema.parse(input);
  p.account = account(p.account);
  if (p.audiences && p.kind !== "run-plan") {
    if (p.kind === "template" && (!p.adsetName || p.adsetIds?.length !== 1)) throw Error("Elegí un único conjunto nuevo.");
    await checkSelection(call,p.account,p.audiences);
  }
  let state: any = {}, initialStatus = "ready";
  if (p.kind === "run-plan") {
    for (const ad of p.ads) {
      if (account(ad.account) !== p.account) throw new Error("La cuenta del anuncio no coincide con la carga.");
      await prepareJob(user, ad, call);
    }
    state = { stage: "planned" };
    initialStatus = "done";
  } else if (p.kind === "campaign") {
    let m = await call(p.modelAdset, { fields: RECOVERY_FIELDS });
    if (account(m.account_id) !== p.account) throw new Error("El conjunto modelo pertenece a otra cuenta.");
    const mc = await call(m.campaign_id, {
      fields: "id,account_id,status,objective,daily_budget,lifetime_budget,special_ad_categories",
    });
    if (account(mc.account_id) !== p.account) throw new Error("La campaña del conjunto modelo pertenece a otra cuenta.");
    if (mc.status === "ARCHIVED") throw new Error("La campaña modelo está archivada. Elegí otra.");
    if (p.creativeModel) {
      const c = await call(p.creativeModel, { fields: CREATIVE_FIELDS });
      if (account(c.account_id) !== p.account) throw new Error("El creativo modelo pertenece a otra cuenta.");
      const creative = describeModel(c);
      if (!creative.supported) throw new Error("El creativo modelo no tiene una estructura básica compatible.");
      if (m.promoted_object?.page_id && creative.page !== m.promoted_object.page_id) throw new Error("La Página del creativo modelo no coincide con el conjunto modelo.");
      if (!m.promoted_object && ["WHATSAPP", "INSTAGRAM_DIRECT", "MESSENGER"].includes(m.destination_type)) {
        m.promoted_object = promotedObjectFromCreative(m.destination_type, creative);
        m.recovery_page_source = "creative_model";
      }
    } else if (!m.promoted_object && ["WHATSAPP", "INSTAGRAM_DIRECT", "MESSENGER"].includes(m.destination_type)) m = await recoverySource(call, p.modelAdset);
    p.sets = validateSets(p.sets);
    buildCampaignParams(p, mc);
    buildAdSetParams(p, m, "0", p.name);
    state = {
      stage: "create_campaign",
      model: m,
      modelCampaign: mc,
      sets: p.sets,
      createdSets: [],
    };
  } else if (p.kind === "template") {
    const c = await call(id(p.campaign), {
      fields: "id,account_id,name,status,objective,daily_budget,lifetime_budget,special_ad_categories",
    });
    if (account(c.account_id) !== p.account) throw new Error("La plantilla debe ser de la cuenta seleccionada.");
    const sets = await allPages((q) => call(p.campaign + "/adsets", q), {
      fields: "id,name",
    });
    const selected = selectTemplateSets(sets, p.adsetIds);
    if (p.adsetIds !== undefined) p.adsetIds = selected.ids;
    state = {
      stage: "copy_campaign",
      sets: selected.sets,
      copiedSets: [],
      template: c,
      autoAttribution: true,
    };
  } else if (p.kind === "adset-copy") {
    const source = await call(p.adset, { fields: "id,account_id,campaign_id,name,status" });
    const target = await call(p.campaign, { fields: "id,account_id,status" });
    if (account(source.account_id) !== p.account || account(target.account_id) !== p.account) throw new Error("La campaña y el conjunto base deben pertenecer a la cuenta seleccionada.");
    assertDraftParent("campaign", target.status);
    state = { stage: "copy_adset", source };
  } else {
    const set = await call(p.adset, {
      fields: "id,account_id,campaign_id,status,effective_status,destination_type,promoted_object",
    });
    if (account(set.account_id) !== p.account) throw new Error("El conjunto no pertenece a la cuenta seleccionada.");
    assertDraftParent("adset", set.status);
    if (hasWhatsappOverride(p) && p.source !== "drive" && p.source !== "upload") throw new Error("El mensaje de WhatsApp propio sólo vale para anuncios con un archivo nuevo.");
    state = {
      stage: p.source === "existing" ? "ad" : "prepare",
      destination: set.destination_type,
    };
    if (p.source === "existing") {
      if (!p.creative) throw new Error("Seleccioná un creativo existente.");
      const c = await call(p.creative, { fields: "id,account_id" });
      if (account(c.account_id) !== p.account) throw new Error("El creativo pertenece a otra cuenta.");
      state.creativeId = p.creative;
    } else if (p.source === "instagram-post") {
      if (!p.page || !p.instagram || !p.instagramMedia) throw new Error("Falta la identidad o el ID de la publicación de Instagram.");
      if (p.message || p.title || p.description || p.urlTags) throw new Error("El anuncio conserva el texto de la publicación original.");
      if (set.promoted_object?.page_id && set.promoted_object.page_id !== p.page) throw new Error("La Página no coincide con el conjunto.");
      if (!supportsInstagramWebDestination(set.destination_type)) throw new Error("Seleccioná un conjunto con destino web.");
      if (!(INSTAGRAM_WEB_CTAS as readonly string[]).includes(p.cta)) throw new Error("Seleccioná un botón con destino web.");
      if (!p.link) throw new Error("Ingresá un destino web HTTPS para la publicación.");
      validateDestinationLink("WEBSITE", p.link);
      const instagram = await instagramIdentity(call, p.page);
      if (instagram.id !== p.instagram) throw new Error("La cuenta de Instagram no está vinculada a la Página seleccionada.");
      await resolveInstagramMedia(call, p.instagram, p.instagramMedia);
      state.stage = "creative";
    } else {
      if (!p.model) throw new Error("Elegí un anuncio base. Su formulario, mensajería o conversión se hereda automáticamente.");
      if (!p.page) throw new Error("Falta el ID de la Página.");
      if (set.promoted_object?.page_id && set.promoted_object.page_id !== p.page) throw new Error("La Página no coincide con el conjunto.");
      if (set.destination_type === "WHATSAPP" && p.cta !== "WHATSAPP_MESSAGE") throw new Error("WhatsApp requiere el botón Enviar mensaje por WhatsApp del anuncio base.");
      const suppliedWhatsApp = whatsappPhoneFromLink(p.link || "");
      if (set.destination_type === "WHATSAPP" && suppliedWhatsApp && set.promoted_object?.whatsapp_phone_number && suppliedWhatsApp !== set.promoted_object.whatsapp_phone_number.replace(/\D/g, "")) throw new Error("El número de WhatsApp debe coincidir con el conjunto.");
      if (set.destination_type === "INSTAGRAM_DIRECT" && (!p.instagram || p.cta !== "INSTAGRAM_MESSAGE")) throw new Error("Instagram Direct requiere ID de Instagram y botón de mensaje.");
      const c = await call(p.model, { fields: CREATIVE_FIELDS });
      if (account(c.account_id) !== p.account) throw new Error("El anuncio base debe pertenecer a la misma cuenta.");
      const model = describeModel(c);
      if (!model.supported) throw new Error(model.reason);
      if (p.cta !== model.copy.cta && !(CTAS as readonly string[]).includes(p.cta)) throw new Error("El botón debe heredarse del anuncio base o ser una opción compatible de OpenBulkAds.");
      if (model.page !== p.page || (model.instagram && model.instagram !== p.instagram)) throw new Error("La identidad debe coincidir con el anuncio base.");
      const expectedKind = campaignKind(set.destination_type, model);
      if (expectedKind === "UNSUPPORTED") throw new Error(`El destino ${set.destination_type || "desconocido"} todavía no está cubierto por la carga rápida.`);
      validateDestinationLink(expectedKind, p.link || "");
      if (expectedKind === "WHATSAPP" && p.cta !== "WHATSAPP_MESSAGE") throw new Error("WhatsApp requiere el botón Enviar mensaje por WhatsApp del anuncio base.");
      if (expectedKind === "WHATSAPP" && suppliedWhatsApp && set.promoted_object?.whatsapp_phone_number && suppliedWhatsApp !== set.promoted_object.whatsapp_phone_number.replace(/\D/g, "")) throw new Error("El número de WhatsApp debe coincidir con el conjunto.");
      if (expectedKind === "INSTAGRAM_DIRECT" && (!p.instagram || p.cta !== "INSTAGRAM_MESSAGE")) throw new Error("Instagram Direct requiere ID de Instagram y botón de mensaje.");
      if (expectedKind === "WHATSAPP" && model.copy.cta !== "WHATSAPP_MESSAGE") throw new Error("El anuncio base no contiene una plantilla válida de WhatsApp.");
      if (expectedKind === "INSTAGRAM_DIRECT" && model.copy.cta !== "INSTAGRAM_MESSAGE") throw new Error("El anuncio base no contiene una plantilla válida de Instagram DM.");
      if (expectedKind === "MESSENGER" && !["MESSAGE_PAGE", "SEND_MESSAGE"].includes(model.copy.cta)) throw new Error("El anuncio base no contiene una plantilla válida de Facebook Messages.");
      if (model.feed?.call_to_actions) {
        if (expectedKind !== "MESSAGING_MULTI") throw new Error("El anuncio base abre varios canales de mensajes y el conjunto no. Elegí un conjunto con los mismos destinos.");
        if (p.cta !== model.copy.cta || (p.link && p.link !== model.copy.link)) throw new Error("Este anuncio abre varios canales de mensajes: el botón y el destino se heredan del anuncio base.");
      }
      if (hasWhatsappOverride(p)) {
        if (expectedKind !== "WHATSAPP") throw new Error("El mensaje de WhatsApp propio sólo vale para anuncios de WhatsApp.");
        const story = model.story;
        writeWhatsappMessage((story.link_data || story.video_data || story.template_data).page_welcome_message, p);
      }
      state.model = model;
      state.campaignKind = expectedKind;
      if (expectedKind === "LEAD_FORM") {
        state.leadSetup = await inspectLeadSetup(call, p.page, leadFormId(model));
        validateLeadSetup(state.leadSetup);
      }
      if (p.source === "drive") driveUrl(p.drive || "");
      if (p.source === "upload" && (!p.uploadKey?.startsWith(user + "/") || !(await (await mediaStore()).head(p.uploadKey)))) throw new Error("Subí un archivo primero.");
    }
  }
  return { payload: p, state, status: initialStatus };
}
// Validates and stores one owner-scoped job. Shared by POST /api/jobs and server-side runs.
export async function createJob(user: string, input: any, approval?: RunApproval, reader?: MetaReader) {
  // Only the server can supply approval metadata for a signed audience batch.
  const { payload: p, state, status } = approval?.source === "mcp" && input.kind === "run-plan" && input.placement === "audiences"
    ? {payload:input,state:{stage:"planned"},status:"done"}
    : await prepareJob(user, input, reader);
  if (approval && p.kind !== "run-plan") throw new Error("Sólo se pueden aprobar planes.");
  const initialStatus = approval ? "pending_approval" : status;
  if (approval) Object.assign(state, { stage: "pending_approval", approval });
  const jobs = (await repositories()).jobs;
  const canonical = JSON.stringify(p),
    identityPayload = { ...p };
  delete identityPayload.runName;
  delete identityPayload.runIndex;
  delete identityPayload.runTotal;
  if (!identityPayload.description) delete identityPayload.description;
  if (!identityPayload.urlTags) delete identityPayload.urlTags;
  const planKey = p.kind === "run-plan" && p.runId ? p.runId as string : undefined;
  // Keep old run records addressable and reject a changed plan using the same run ID.
  const previousPlan = planKey ? (await jobs.listRun(user, planKey)).find((job) => job.kind === "run-plan") : undefined;
  const identity = planKey ? JSON.stringify([user, "run-plan", planKey]) : user + JSON.stringify(identityPayload);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity))))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const now = Date.now();
  const result = previousPlan
    ? { kind: "existing" as const, job: previousPlan }
    : await jobs.create({ id: hash, owner: user, kind: p.kind, payload: canonical, state: JSON.stringify(state), status: initialStatus, created: now, updated: now });
  if (result.kind === 'conflict') throw new Error('Trabajo existente de otro usuario.');
  if (planKey && result.job.payload !== canonical) throw new Error("El ID de carga ya corresponde a otro plan.");
  const { id: savedId, status: savedStatus, state: savedState } = result.job;
  return { id: savedId, status: savedStatus, state: JSON.parse(savedState) };
}
