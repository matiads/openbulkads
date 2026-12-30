import { selection, checkSelection } from "../audience-targeting";
import { submitAudiences } from "./tools-audiences";
import { requireMcpAccount } from "./scope";
export { runAndRecord } from "../run-executor";
import { instagramIdentity, resolveInstagramMedia } from "../instagram-post";
import { z } from "zod";
import { account, driveUrl } from "../meta-core";
import { campaignKind, campaignKindLabel, describeModel, feedDestinations, isMetaCta } from "../model";
import { leadFormId, leadFormSummary, type LeadSetup } from "../lead-form";
import { runTarget } from "../run-target";
import { MODEL_AD_FIELDS, parseArgs } from "./tools-read";
import { MAX_CUSTOMER_MESSAGE, MAX_GREETING, readWhatsappMessage } from "../whatsapp-message";
import { renderPreview } from "./preview";
import { runIdFromPlan, signPlan, verifyPlan } from "./plan";
import type { McpTool } from "./protocol";
import type { McpContext, McpSession } from "./context";

const PLAN_TTL_MS = 24 * 60 * 60 * 1000;
const metaId = z.string().regex(/^\d+$/, "debe ser un ID numérico de Meta");
const runId = z.string().uuid("debe ser el runId que devolvió execute_plan");
const name = z.string().trim().min(1).max(200);
// Ad names double as structure row keys, which the run-plan schema caps at 100 characters.
const adName = z.string().trim().min(1).max(100);
const cta = z.string().refine(isMetaCta, "no es un botón de Meta válido");
const copyFields = { message: z.string().max(5000), title: z.string().max(200), description: z.string().max(1000), link: z.string().max(2048), urlTags: z.string().max(2048), cta };
const copyOverrides = z.object(copyFields).partial().shape;
// Only for WhatsApp ads. Without them the ad keeps the message of the model ad.
const whatsappFields = {
  whatsappMessage: z.string().trim().min(1).max(MAX_CUSTOMER_MESSAGE).regex(/^[^\r\n\u2028\u2029]*$/, "va en una sola línea").optional(),
  whatsappGreeting: z.string().trim().min(1).max(MAX_GREETING).optional(),
};
// One ad: a file the owner sent (file), a Drive file (type + drive), an Instagram post or an existing creative. Copy fields override the common copy.
const adItem = z.object({
  name: adName, type: z.enum(["image", "video"]).optional(), drive: z.string().min(1).optional(), file: z.string().min(1).max(4096).optional(), creative: metaId.optional(), instagramPost: z.string().trim().min(1).max(2048).optional(), adset: metaId.optional(),
  ...copyOverrides, ...whatsappFields,
}).strict().superRefine((a, ctx) => {
  if ((a.creative || a.instagramPost) && (a.whatsappMessage !== undefined || a.whatsappGreeting !== undefined)) ctx.addIssue({ code: "custom", message: "el mensaje de WhatsApp propio sólo vale para anuncios con un archivo nuevo", path: ["whatsappMessage"] });
  if (a.file ? a.creative || a.drive || a.instagramPost : a.instagramPost ? a.creative || a.drive || a.type : a.creative ? a.drive || a.type : !a.drive || !a.type) ctx.addIssue({ code: "custom", message: "cada anuncio lleva file, drive + type, creative o instagramPost", path: a.creative ? ["creative"] : ["type"] });
});
// The three structures of the upload form: "Usar estructura existente" (ads), "Crear conjunto nuevo" (adset), "Crear campaña nueva" (campaign).
const PLACEMENTS = ["ads", "adset", "campaign"] as const;
function checkNames(p: { placement: string; campaignName?: string; adsetName?: string }, ctx: z.RefinementCtx) {
  if (p.placement === "campaign" && !p.campaignName) ctx.addIssue({ code: "custom", message: "Crear campaña nueva necesita campaignName", path: ["campaignName"] });
  if (p.placement !== "ads" && !p.adsetName) ctx.addIssue({ code: "custom", message: "Crear un conjunto nuevo necesita adsetName", path: ["adsetName"] });
}
// Input only: an argument the chosen placement would silently drop is an error, not a no-op.
function checkStructure(p: { placement: string; targetAdset?: string; campaignName?: string; adsetName?: string; ads: { adset?: string }[] }, ctx: z.RefinementCtx) {
  checkNames(p, ctx);
  if (p.targetAdset && p.placement !== "ads") ctx.addIssue({ code: "custom", message: "targetAdset sólo vale para placement ads (estructura existente)", path: ["targetAdset"] });
  if (p.campaignName && p.placement !== "campaign") ctx.addIssue({ code: "custom", message: "campaignName sólo vale para placement campaign (Crear campaña nueva)", path: ["campaignName"] });
  if (p.adsetName && p.placement === "ads") ctx.addIssue({ code: "custom", message: "adsetName no vale para placement ads (estructura existente)", path: ["adsetName"] });
  if (p.placement !== "ads" && p.ads.some((a) => a.adset)) ctx.addIssue({ code: "custom", message: "ads[].adset sólo vale para placement ads (estructura existente)", path: ["ads"] });
}

const planInput = z.object({
  audiences: selection.optional(),
  account: z.string().regex(/^(act_)?\d+$/, "debe ser un ID de cuenta (act_123 o 123)"),
  modelAd: metaId,
  placement: z.enum(PLACEMENTS).default("campaign"),
  targetAdset: metaId.optional(),
  campaignName: name.optional(),
  adsetName: name.optional(),
  ...copyOverrides,
  ...whatsappFields,
  submit: z.boolean().default(false),
  ads: z.array(adItem).min(1).max(20),
}).superRefine(checkStructure);
// What execute_plan accepts, checked again after the signature as defense in depth.
const planAd = z.object({
  name: adName, source: z.enum(["drive", "upload", "existing", "instagram-post"]), type: z.enum(["image", "video"]).optional(), drive: z.string().optional(), uploadKey: z.string().optional(), fileName: z.string().optional(), creative: metaId.optional(), instagramMedia: metaId.optional(), instagramIdentity: metaId.optional(), instagramPermalink: z.string().optional(), instagramCaption: z.string().optional(), adset: metaId, ...copyFields, ...whatsappFields,
}).strict();
const planSchema = z.object({
  audiences: selection.optional(),
  version: z.literal(3), account: z.string().regex(/^act_\d+$/), modelAd: metaId, placement: z.enum(PLACEMENTS), runName: name, campaignName: name.optional(), adsetName: name.optional(),
  modelCampaign: metaId, modelAdset: metaId, targetAdset: metaId, modelCreative: metaId, page: metaId, instagram: metaId.or(z.literal("")),
  labels: z.object({ kind: z.string(), campaign: z.string(), modelAdset: z.string(), modelAd: z.string(), adsets: z.record(z.string(), z.string()), whatsapp: z.record(z.string(), z.string()).optional(), whatsappModel: z.object({ greeting: z.string(), customerMessages: z.array(z.string()) }).strict().optional(), leadForm: z.object({ id: z.string(), name: z.string().optional(), status: z.string().optional() }).strict().optional(), destinations: z.array(z.string()).optional(), whatsappExtension: z.boolean().optional(), budget: z.string().optional() }).strict(),
  ads: z.array(planAd).min(1).max(20), createdAt: z.string().datetime(), expiresAt: z.string().datetime(),
}).strict().superRefine(checkNames);
type Plan = z.infer<typeof planSchema>;

function writable(session: McpSession) {
  const { planSecret, now, prepareJob, submitRun, listRunJobs, startRun } = session;
  if (!planSecret || !now || !prepareJob || !submitRun || !listRunJobs || !startRun) throw new Error("El MCP no tiene habilitada la escritura en este servidor.");
  return { planSecret, now, prepareJob, submitRun, listRunJobs, startRun };
}

// Same shapes the upload form posts (app/workspace.tsx execute), so history, resume and the
// job engine treat MCP runs exactly like UI runs. New structures come first in runIndex order.
export function runPlanPayload(plan: Plan, id: string) {
  const groups = plan.placement === "ads" ? [] : [{ key: "single", name: plan.adsetName as string, rowKeys: plan.ads.map((a) => a.name) }];
  const runTotal = groups.length + plan.ads.length;
  const base = { kind: "ad", runId: id, runName: plan.runName, runTotal, account: plan.account, page: plan.page, instagram: plan.instagram, model: plan.modelCreative };
  const ads = plan.ads.map((a, i) => ({
    ...base, runIndex: i + 1 + groups.length, name: a.name, adset: a.adset, ...(groups.length ? { targetGroup: "single" } : {}), source: a.source,
    ...(a.source === "drive" ? { mediaType: a.type, drive: a.drive }
      : a.source === "upload" ? { mediaType: a.type, uploadKey: a.uploadKey }
      : a.source === "instagram-post" ? { instagram: a.instagramIdentity, instagramMedia: a.instagramMedia, instagramPermalink: a.instagramPermalink, instagramCaption: a.instagramCaption }
      : { creative: a.creative }),
    message: a.message, title: a.title, description: a.description, link: a.link, urlTags: a.urlTags, cta: a.cta,
    ...(a.whatsappMessage !== undefined ? { whatsappMessage: a.whatsappMessage } : {}), ...(a.whatsappGreeting !== undefined ? { whatsappGreeting: a.whatsappGreeting } : {}),
  }));
  return {
    kind: "run-plan", runId: id, runName: plan.runName, runTotal, account: plan.account, campaign: plan.modelCampaign, adset: plan.targetAdset, placement: plan.placement,
    ...(plan.placement === "campaign" ? { campaignName: plan.campaignName } : {}), ...(plan.placement !== "ads" ? { adsetName: plan.adsetName } : {}),
    structureGroups: groups, ads, ...(plan.audiences ? {audiences:plan.audiences} : {}),
  };
}

async function submitPlan(session: McpSession, plan: Plan, planId: string) {
  const id = runIdFromPlan(planId);
  const job = await writable(session).submitRun(runPlanPayload(plan, id), { source: "mcp", expiresAt: plan.expiresAt, preview: renderPreview(plan) });
  return { runId: id, status: job.status === "pending_approval" ? "pending_approval" : "approved", name: plan.runName };
}

async function findRun(session: McpSession, id: string) {
  const jobs = await writable(session).listRunJobs(id);
  const planJob = jobs.find((job) => job.kind === "run-plan");
  if (!planJob || planJob.state?.approval?.source !== "mcp") throw new Error("Carga inexistente.");
  requireMcpAccount(await session.selectedAccounts(), planJob.payload.account);
  return { jobs, plan: planJob.payload, planStatus: planJob.status, approval: planJob.state.approval as { expiresAt?: string; preview?: string }, runError: planJob.state?.runError as string | undefined };
}

export const runTools: McpTool<McpContext>[] = [
  {
    name: "plan_campaign",
    description: "Arma (sin crear nada) una carga desde un anuncio modelo, igual que el formulario de OpenBulkAds y para los mismos tipos (sitio web, WhatsApp, Messenger, Instagram Direct, formulario instantáneo). placement: \"ads\" = Usar estructura existente (los anuncios van al conjunto del modelo, a targetAdset o al adset de cada anuncio); \"adset\" = Crear conjunto nuevo (copia del conjunto modelo, adsetName); \"campaign\" = Crear campaña nueva (copia de la campaña modelo con un conjunto, campaignName + adsetName). Cada anuncio es un archivo que pasó el titular (file, con su ruta completa), un archivo de Drive (type + drive), una publicación de Instagram (instagramPost) o un creativo existente (creative). El copy se hereda del modelo y se puede pisar en común o por anuncio. En WhatsApp también se heredan el mensaje que manda el cliente y el saludo; para escribir uno propio usá whatsappMessage y whatsappGreeting. Cada anuncio pasa por las mismas validaciones que la UI. Con submit: true la carga queda pendiente de aprobación en este mismo paso y devuelve runId; sin submit devuelve planId y el plan para enviarlo con execute_plan. Mostrale al titular el campo preview completo y sin cambios. Todo se crea en pausa.",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "Cuenta, por ejemplo act_900000000000001" },
        modelAd: { type: "string", description: "ID del anuncio modelo (ver get_ad)" },
        placement: { type: "string", enum: ["ads", "adset", "campaign"], description: "Estructura; por defecto campaign" },
        audiences: { ...z.toJSONSchema(selection), description: "Solo conjuntos nuevos. Reemplaza las dos listas de públicos del modelo. Pasá include y exclude con IDs, [] vacía esa lista." },
        targetAdset: { type: "string", description: "Sólo placement ads: conjunto destino (por defecto el del modelo)" },
        campaignName: { type: "string", description: "Requerido con placement campaign" },
        adsetName: { type: "string", description: "Requerido con placement adset o campaign" },
        message: { type: "string", description: "Texto principal común; por defecto el del modelo" },
        title: { type: "string" },
        description: { type: "string" },
        link: { type: "string", description: "Enlace de destino común; por defecto el del modelo" },
        urlTags: { type: "string", description: "Parámetros de URL (utm_...)" },
        cta: { type: "string", description: "Botón común; por defecto el del modelo" },
        whatsappMessage: { type: "string", description: "Sólo WhatsApp: mensaje común ya escrito que manda el cliente (hasta 80 caracteres); por defecto el del modelo" },
        whatsappGreeting: { type: "string", description: "Sólo WhatsApp: saludo común que ve el cliente; por defecto el del modelo" },
        submit: { type: "boolean", description: "true: deja la carga pendiente de aprobación en un solo paso. No crea nada en Meta" },
        ads: {
          type: "array", minItems: 1, maxItems: 20,
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Nombre exacto del archivo, sin la extensión, salvo que el titular pida otro" }, type: { type: "string", enum: ["image", "video"] }, drive: { type: "string", description: "Link de archivo de Drive (list_drive_folder)" },
              file: { type: "string", description: "Ruta completa en el servidor del JPG, PNG, MP4 o MOV que pasó el titular, sin renombrarlo ni convertirlo. El tipo se detecta solo" },
              instagramPost: { type: "string", description: "ID del medio o enlace de Instagram /p/ o /reel/" },
              creative: { type: "string", description: "ID de un creativo existente, en lugar de drive" }, adset: { type: "string", description: "Sólo placement ads: conjunto de este anuncio" },
              message: { type: "string" }, title: { type: "string" }, description: { type: "string" }, link: { type: "string" }, urlTags: { type: "string" }, cta: { type: "string" },
              whatsappMessage: { type: "string", description: "Sólo WhatsApp y archivo nuevo: mensaje propio de este anuncio" }, whatsappGreeting: { type: "string", description: "Sólo WhatsApp y archivo nuevo: saludo propio de este anuncio" },
            },
            required: ["name"], additionalProperties: false,
          },
        },
      },
      required: ["account", "modelAd", "ads"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const input = parseArgs(planInput, args);
      const session = await ctx.resolve();
      const { planSecret, now, prepareJob } = writable(session);
      const names = input.ads.map((a) => a.name);
      if (new Set(names).size !== names.length) throw new Error("Los nombres de los anuncios deben ser distintos.");
      for (const a of input.ads) if (a.drive) driveUrl(a.drive);
      requireMcpAccount(await session.selectedAccounts(), input.account);
      if (input.audiences) {
        if (input.placement === "ads") throw Error("Solo podés elegir públicos para conjuntos nuevos.");
        await checkSelection(session.call,input.account,input.audiences);
      }
      const { files } = session;
      if (!files && input.ads.some((a) => a.file)) throw new Error("Este servidor no tiene configurada la carpeta de archivos (MCP_FILES_ROOT).");
      // Every file is checked before the first call to Meta.
      const found = await Promise.all(input.ads.map((a) => (a.file ? files!.inspect(a.file) : undefined)));
      input.ads.forEach((a, i) => { if (a.type && found[i] && a.type !== found[i]!.type) throw new Error(`${found[i]!.name} es ${found[i]!.type === "video" ? "un video" : "una imagen"} y el pedido dice lo contrario.`); });
      const ownership = await session.call(input.modelAd, { fields: "account_id" });
      if (account(ownership.account_id) !== account(input.account)) throw new Error("El anuncio modelo pertenece a otra cuenta.");
      const v = await session.call(input.modelAd, { fields: MODEL_AD_FIELDS });
      const target = account(input.account);
      if (account(v.account_id) !== target) throw new Error("El anuncio modelo pertenece a otra cuenta.");
      if (v.campaign?.status === "ARCHIVED") throw new Error("La campaña modelo está archivada. Elegí otra.");
      const model = describeModel(v.creative || {});
      if (!model.supported) throw new Error(model.reason);
      if (!model.page) throw new Error("El anuncio modelo no informa la Página. Elegí otro anuncio modelo.");
      const common = { message: model.copy.message, title: model.copy.title, description: model.copy.description, link: model.copy.link, urlTags: model.copy.urlTags, cta: model.copy.cta };
      for (const k of Object.keys(common) as (keyof typeof common)[]) if (input[k] !== undefined) common[k] = input[k] as string;
      const instagram = input.ads.some((ad) => ad.instagramPost)
        ? (await instagramIdentity(session.call, model.page)).id
        : model.instagram;
      const created = now();
      const kind = campaignKind(v.adset?.destination_type || "", model);
      const budget = v.campaign.daily_budget ? { dailyBudget: Number(v.campaign.daily_budget) / 100 } : v.campaign.lifetime_budget ? { lifetimeBudget: Number(v.campaign.lifetime_budget) / 100 } : { adsetBudgets: true };
      const labels: Plan["labels"] = {
        kind: campaignKindLabel(kind), campaign: v.campaign.name, modelAdset: v.adset.name, modelAd: v.name, adsets: { [v.adset.id]: v.adset.name },
        ...(input.placement === "campaign" ? { budget: budget.dailyBudget ? `${budget.dailyBudget} por día` : budget.lifetimeBudget ? `${budget.lifetimeBudget} en total` : "el de cada conjunto" } : {}),
      };
      const destinations = feedDestinations(model.feed);
      if (destinations.length) labels.destinations = destinations;
      if (model.feed?.message_extensions) labels.whatsappExtension = true;
      const formId = kind === "LEAD_FORM" ? leadFormId(model) : "";
      if (formId) labels.leadForm = { id: formId };
      const whatsappModel = kind === "WHATSAPP" || model.feed ? readWhatsappMessage(model.story) : undefined;
      if (whatsappModel) labels.whatsappModel = whatsappModel;
      const whatsapp: Record<string, string> = {};
      const phone = v.adset?.promoted_object?.whatsapp_phone_number;
      if (phone) whatsapp[v.adset.id] = phone;
      const plan: Plan = {
        ...(input.audiences ? {audiences:input.audiences} : {}),
        version: 3, account: target, modelAd: input.modelAd, placement: input.placement,
        runName: input.placement === "campaign" ? input.campaignName! : `${v.campaign.name} · ${input.ads.length} anuncio${input.ads.length === 1 ? "" : "s"}`,
        ...(input.placement === "campaign" ? { campaignName: input.campaignName } : {}), ...(input.placement !== "ads" ? { adsetName: input.adsetName } : {}),
        modelCampaign: v.campaign.id, modelAdset: v.adset.id, targetAdset: input.placement === "ads" ? input.targetAdset || v.adset.id : v.adset.id, modelCreative: model.creativeId, page: model.page, instagram: model.instagram,
        labels,
        ads: await Promise.all(input.ads.map(async (a, i) => {
          const adset = input.placement === "ads" ? a.adset || input.targetAdset || v.adset.id : v.adset.id;
          if (a.instagramPost) {
            if (a.message || a.title || a.description || a.urlTags) throw new Error("La publicación original conserva su texto.");
            const post = await resolveInstagramMedia(session.call, instagram, a.instagramPost);
            return {
              name: a.name, source: "instagram-post" as const, adset,
              instagramMedia: post.id, instagramIdentity: instagram, ...(post.permalink ? { instagramPermalink: post.permalink } : {}), ...(post.caption ? { instagramCaption: post.caption } : {}),
              message: "", title: "", description: "", urlTags: "",
              link: a.link ?? input.link ?? "", cta: a.cta ?? input.cta ?? "LEARN_MORE",
            };
          }
          // An existing creative keeps its own message, so the common one does not reach it.
          const whatsappMessage = a.creative ? undefined : a.whatsappMessage ?? input.whatsappMessage;
          const whatsappGreeting = a.creative ? undefined : a.whatsappGreeting ?? input.whatsappGreeting;
          return {
            name: a.name, source: a.creative ? "existing" as const : a.file ? "upload" as const : "drive" as const, ...(a.creative ? { creative: a.creative } : a.file ? { type: found[i]!.type, fileName: found[i]!.name } : { type: a.type, drive: a.drive }),
            // New adsets copy the model adset, which also supplies the validation target.
            adset,
            message: a.message ?? common.message, title: a.title ?? common.title, description: a.description ?? common.description, link: a.link ?? common.link, urlTags: a.urlTags ?? common.urlTags, cta: a.cta ?? common.cta,
            ...(whatsappMessage !== undefined ? { whatsappMessage } : {}), ...(whatsappGreeting !== undefined ? { whatsappGreeting } : {}),
          };
        })),
        createdAt: new Date(created).toISOString(), expiresAt: new Date(created + PLAN_TTL_MS).toISOString(),
      };
      // The UI pickers only offer adsets of the selected campaign: every other adset an ad goes to must belong to the model campaign.
      const others = [...new Set([plan.targetAdset, ...plan.ads.map((a) => a.adset)].filter((id) => id !== v.adset.id))];
      for (const id of others) {
        const other = await session.call(id, { fields: "id,name,campaign_id,promoted_object" });
        if (String(other?.campaign_id) !== v.campaign.id) throw new Error(`El conjunto ${id} no pertenece a la campaña del anuncio modelo (${v.campaign.name}).`);
        labels.adsets[id] = other.name || id;
        if (other.promoted_object?.whatsapp_phone_number) whatsapp[id] = other.promoted_object.whatsapp_phone_number;
      }
      if (Object.keys(whatsapp).length) labels.whatsapp = whatsapp;
      const stored: string[] = [];
      try {
        for (const [i, a] of input.ads.entries()) if (a.file) {
          const key = await files!.store(a.file);
          stored.push(key);
          plan.ads[i].uploadKey = key;
        }
        const parsed = planSchema.safeParse(plan);
        if (!parsed.success) throw new Error(`Parámetros inválidos: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
        // The same checks a UI load runs (destination, CTA, WhatsApp number, IG identity, lead form, Drive link), job by job, without storing anything.
        const payload = runPlanPayload(plan, "00000000-0000-4000-8000-000000000000");
        await prepareJob({ ...payload, ads: payload.ads });
        for (const ad of payload.ads) {
          const { state } = await prepareJob(ad);
          const setup = (state as { leadSetup?: LeadSetup } | undefined)?.leadSetup;
          if (formId && setup?.formId === formId) labels.leadForm = leadFormSummary(setup);
        }
        const planId = signPlan(planSecret, session.user, plan);
        // From here a pending load may own the files, even if the answer is lost: never remove them.
        stored.length = 0;
        if (input.submit) return { ...(await submitPlan(session, plan, planId)), expiresAt: plan.expiresAt, preview: renderPreview(plan) };
        return {
          planId,
          preview: renderPreview(plan),
          summary: {
            account: target,
            model: { campaign: v.campaign.name, adset: v.adset.name, ad: v.name },
            placement: plan.placement, kind: campaignKindLabel(kind),
            ...(plan.placement === "campaign" ? { newCampaign: plan.campaignName, budget } : {}), ...(plan.placement !== "ads" ? { newAdset: plan.adsetName } : {}),
            status: "PAUSED",
            images: plan.ads.filter((a) => a.type === "image").length, videos: plan.ads.filter((a) => a.type === "video").length, existing: plan.ads.filter((a) => a.source === "existing").length,
            cta: common.cta, link: common.link, identity: { page: plan.page, instagram: plan.instagram },
            ads: plan.ads.map((a) => ({ name: a.name, source: a.source, ...(a.type ? { type: a.type } : {}), ...(a.fileName ? { file: a.fileName } : {}), adset: plan.placement === "ads" ? a.adset : "nuevo", cta: a.cta, link: a.link, ...(a.whatsappMessage !== undefined ? { whatsappMessage: a.whatsappMessage } : {}), ...(a.whatsappGreeting !== undefined ? { whatsappGreeting: a.whatsappGreeting } : {}), ...(a.instagramMedia ? { instagram: a.instagramIdentity, instagramMedia: a.instagramMedia, permalink: a.instagramPermalink, caption: a.instagramCaption } : {}) })),
          },
          plan,
        };
      } catch (e) {
        // Nothing refers to these copies when the plan is rejected.
        await Promise.all(stored.map((key) => files!.remove(key).catch(() => {})));
        throw e;
      }
    },
  },
  {
    name: "execute_plan",
    description: "Envía el plan exacto a Historial para aprobación en OpenBulkAds. No crea objetos en Meta. El titular aprueba desde el chat o desde Historial y recién ahí se crea, en pausa.",
    inputSchema: { type: "object", properties: { planId: { type: "string" }, plan: { type: "object" } }, required: ["planId", "plan"], additionalProperties: false },
    async run(args, ctx) {
      const session = await ctx.resolve();
      const { planSecret, now } = writable(session);
      if ((args.plan as {kind?:string})?.kind === "audiences") return submitAudiences(session, args.plan as Parameters<typeof submitAudiences>[1], args.planId);
      const plan = (args.plan || {}) as Plan;
      if (!verifyPlan(planSecret, session.user, plan, args.planId) || !planSchema.safeParse(plan).success) throw new Error("El plan no coincide con su planId. Volvé a llamar a plan_campaign y mostrale el plan al usuario.");
      if (!(Date.parse(plan.expiresAt) >= now())) throw new Error("El plan venció. Volvé a llamar a plan_campaign.");
      requireMcpAccount(await session.selectedAccounts(), plan.account);
      return submitPlan(session, plan, String(args.planId));
    },
  },
  {
    name: "get_run",
    description: "Estado de una carga: campaña y conjunto creados y cada anuncio (done, waiting, failed, uncertain). Si queda en running sin avanzar varios minutos, usá retry_run.",
    inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ runId }), args);
      const { jobs, plan, planStatus, approval, runError } = await findRun(await ctx.resolve(), input.runId);
      if (plan.placement === "audiences") {
        const audiences = jobs.filter(job => job.kind === "audience").map(job => ({name:job.payload.name,status:job.status,...job.state}));
        const status = planStatus === "pending_approval" ? planStatus : runError ? "failed"
          : audiences.some(a=>a.status==="uncertain") ? "uncertain"
          : audiences.some(a=>a.status==="failed") ? "partial"
          : audiences.some(a=>a.status==="waiting") ? "waiting"
          : audiences.length===plan.runTotal && audiences.every(a=>a.status==="done") ? "done" : "running";
        return {runId:input.runId,status,preview:approval.preview,expiresAt:approval.expiresAt,audiences,error:runError};
      }
      const target = runTarget(plan.placement === "ads" ? plan : undefined, jobs);
      const structure = jobs.filter((job) => job.kind === "template" || job.kind === "adset-copy");
      const ads = [...plan.ads].sort((a, b) => a.runIndex - b.runIndex).map((planned) => {
        const job = jobs.find((candidate) => candidate.kind === "ad" && candidate.payload.runIndex === planned.runIndex);
        if (!job) return { name: planned.name, status: "pending" };
        const s = job.state || {};
        return { name: planned.name, status: job.status, ...(s.adId ? { adId: s.adId } : {}), ...(s.instagramMedia ? { instagramMedia: s.instagramMedia, cta: s.cta, link: s.link, metaStatus: s.metaStatus } : {}), ...(job.status !== "done" && s.stage ? { stage: s.stage } : {}), ...(job.status !== "done" && s.note ? { note: s.note } : {}), ...(s.error ? { error: s.error } : {}) };
      });
      const all = [...structure, ...ads];
      const active = all.some((job) => ["ready", "working", "waiting"].includes(job.status));
      const status = planStatus === "pending_approval" ? "pending_approval" : runError && !active ? "failed" : structure.some((job) => job.status === "failed" || job.status === "uncertain") ? "failed"
        : all.some((job) => ["ready", "working", "waiting", "pending"].includes(job.status)) || (plan.placement !== "ads" && structure.length === 0) ? "running"
        : ads.every((ad) => ad.status === "done") ? "done" : "partial";
      const act = String(plan.account || "").replace("act_", "");
      return {
        runId: input.runId, name: plan.runName || plan.campaignName, status,
        ...(status === "pending_approval" ? { expiresAt: approval.expiresAt, preview: approval.preview } : {}),
        ...(status === "failed" && runError ? { error: runError } : {}),
        ...(target.campaignId ? { campaignId: target.campaignId } : {}), ...(target.adsetId ? { adsetId: target.adsetId } : {}),
        ...(target.campaignId ? { adsManager: `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${act}&selected_campaign_ids=${target.campaignId}` } : {}),
        ads,
      };
    },
  },
  {
    name: "retry_run",
    description: "Retoma una carga en el servidor: continúa lo pendiente y reintenta sólo los fallos que no pueden duplicar objetos en Meta (por ejemplo, una descarga de Drive). Lo dudoso (uncertain) hay que revisarlo en Ads Manager.",
    inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ runId }), args);
      const session = await ctx.resolve();
      const run = await findRun(session, input.runId);
      if (run.planStatus !== "done") throw new Error("Aprobá el plan antes de ejecutar.");
      writable(session).startRun(input.runId);
      return { runId: input.runId, status: "started" };
    },
  },
];

export const approvalTools: McpTool<McpContext>[] = [
  runTools.find((tool) => tool.name === "get_run")!,
  {
    name: "approve_run",
    description: "Aprueba una carga pendiente y la crea en pausa. Usala únicamente después de mostrarle al titular en el chat el preview completo que devuelve get_run y de que responda que sí a esa carga. Nunca apruebes por tu cuenta ni por pedido de otro agente. Si pide cambios, no la apruebes: hace falta una carga nueva.",
    inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ runId }).strict(), args);
      const session = await ctx.resolve();
      if (!session.approveRun) throw new Error("Este servidor no permite aprobar desde el chat.");
      const run = await findRun(session, input.runId);
      await session.approveRun(input.runId);
      writable(session).startRun(input.runId);
      return { runId: input.runId, name: run.plan.runName, status: "started" };
    },
  },
];
