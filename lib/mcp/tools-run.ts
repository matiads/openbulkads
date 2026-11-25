import { z } from "zod";
import { account, driveUrl } from "../meta-core";
import { CREATIVE_FIELDS, CTAS, campaignKind, campaignKindLabel, describeModel, isMetaCta, validateDestinationLink } from "../model";
import { runTarget } from "../run-target";
import { parseArgs } from "./tools-read";
import { runIdFromPlan, signPlan, verifyPlan } from "./plan";
import type { McpTool } from "./protocol";
import type { McpContext, McpSession } from "./context";

const PLAN_TTL_MS = 24 * 60 * 60 * 1000;
const metaId = z.string().regex(/^\d+$/, "debe ser un ID numérico de Meta");
const runId = z.string().uuid("debe ser el runId que devolvió execute_plan");
const name = z.string().trim().min(1).max(200);
// Ad names double as structure row keys, which the run-plan schema caps at 100 characters.
const adName = z.string().trim().min(1).max(100);
const adItem = z.object({ name: adName, type: z.enum(["image", "video"]), drive: z.string().min(1) });

const planInput = z.object({
  account: z.string().regex(/^(act_)?\d+$/, "debe ser un ID de cuenta (act_123 o 123)"),
  modelAd: metaId,
  campaignName: name,
  adsetName: name,
  message: z.string().max(5000),
  title: z.string().max(200).default(""),
  description: z.string().max(1000).default(""),
  link: z.string().min(1),
  urlTags: z.string().max(2048).default(""),
  cta: z.string().refine(isMetaCta, "no es un botón de Meta válido").optional(),
  ads: z.array(adItem).min(1).max(20),
});
// What execute_plan accepts, checked again after the signature as defense in depth.
const planSchema = planInput.omit({ account: true, cta: true }).extend({
  version: z.literal(1), account: z.string().regex(/^act_\d+$/), cta: z.string().refine(isMetaCta), modelCampaign: metaId, modelAdset: metaId, modelCreative: metaId,
  page: metaId, instagram: metaId.or(z.literal("")), createdAt: z.string().datetime(), expiresAt: z.string().datetime(),
  link: z.string().url().startsWith("https://"),
}).strict();
type Plan = Omit<z.infer<typeof planInput>, "cta" | "account"> & {
  version: 1; account: string; cta: string; modelCampaign: string; modelAdset: string; modelCreative: string;
  page: string; instagram: string; createdAt: string; expiresAt: string;
};

function writable(session: McpSession) {
  const { planSecret, now, createJob, listRunJobs, startRun } = session;
  if (!planSecret || !now || !createJob || !listRunJobs || !startRun) throw new Error("El MCP no tiene habilitada la escritura en este servidor.");
  return { planSecret, now, createJob, listRunJobs, startRun };
}

// Same shape the upload form posts for "Crear campaña nueva" (app/workspace.tsx), so history,
// resume and the job engine treat MCP runs exactly like UI runs.
export function runPlanPayload(plan: Plan, id: string) {
  const runTotal = 1 + plan.ads.length;
  const ad = { kind: "ad", runId: id, runName: plan.campaignName, runTotal, account: plan.account, adset: plan.modelAdset, targetGroup: "single", source: "drive", page: plan.page, instagram: plan.instagram, message: plan.message, title: plan.title, description: plan.description, link: plan.link, urlTags: plan.urlTags, cta: plan.cta, model: plan.modelCreative };
  return {
    kind: "run-plan", runId: id, runName: plan.campaignName, runTotal, account: plan.account, campaign: plan.modelCampaign, adset: plan.modelAdset, placement: "campaign",
    campaignName: plan.campaignName, adsetName: plan.adsetName,
    structureGroups: [{ key: "single", name: plan.adsetName, rowKeys: plan.ads.map((a) => a.name) }],
    ads: plan.ads.map((a, i) => ({ ...ad, runIndex: i + 2, name: a.name, mediaType: a.type, drive: a.drive })),
  };
}

async function findRun(session: McpSession, id: string) {
  const jobs = await writable(session).listRunJobs(id);
  const planJob = jobs.find((job) => job.kind === "run-plan");
  if (!planJob) throw new Error("Carga inexistente.");
  return { jobs, plan: planJob.payload, runError: planJob.state?.runError as string | undefined };
}

// Wraps a server run so a failure that happens before any job exists still reaches get_run:
// the outcome is stored on the run (cleared when a new attempt starts).
export async function runAndRecord(run: () => Promise<{ status: string; error?: string }>, record: (error: string | undefined) => Promise<void>) {
  await record(undefined);
  try {
    const result = await run();
    if (result.status === "failed") await record(result.error || "La carga falló.");
  } catch (e) {
    await record((e as Error).message || "La carga falló.");
  }
}

export const runTools: McpTool<McpContext>[] = [
  {
    name: "plan_campaign",
    description: "Arma (sin crear nada) una campaña nueva copiada de un anuncio modelo: un conjunto con N anuncios de imagen/video desde links de archivo de Drive, con el mismo copy y link para todos. Devuelve planId, un resumen y el plan. Mostrale el resumen al usuario y ejecutá con execute_plan sólo si lo aprueba. Todo se crea en pausa; el presupuesto es el de la campaña modelo.",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "Cuenta, por ejemplo act_900000000000001" },
        modelAd: { type: "string", description: "ID del anuncio modelo (ver get_ad)" },
        campaignName: { type: "string" },
        adsetName: { type: "string" },
        message: { type: "string", description: "Texto principal, igual para todos los anuncios" },
        title: { type: "string" },
        description: { type: "string" },
        link: { type: "string", description: "Enlace de destino HTTPS" },
        urlTags: { type: "string", description: "Parámetros de URL opcionales (utm_...)" },
        cta: { type: "string", description: "Botón; por defecto el del anuncio modelo" },
        ads: {
          type: "array", minItems: 1, maxItems: 20,
          items: { type: "object", properties: { name: { type: "string" }, type: { type: "string", enum: ["image", "video"] }, drive: { type: "string", description: "Link de archivo de Drive (list_drive_folder)" } }, required: ["name", "type", "drive"], additionalProperties: false },
        },
      },
      required: ["account", "modelAd", "campaignName", "adsetName", "message", "link", "ads"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const input = parseArgs(planInput, args);
      const session = await ctx.resolve();
      const { planSecret, now } = writable(session);
      const names = input.ads.map((a) => a.name);
      if (new Set(names).size !== names.length) throw new Error("Los nombres de los anuncios deben ser distintos.");
      for (const a of input.ads) driveUrl(a.drive);
      const v = await session.call(input.modelAd, { fields: `id,name,account_id,campaign{id,name,objective,status,daily_budget,lifetime_budget},adset{id,name,destination_type},creative{${CREATIVE_FIELDS}}` });
      const target = account(input.account);
      if (account(v.account_id) !== target) throw new Error("El anuncio modelo pertenece a otra cuenta.");
      if (v.campaign?.status === "ARCHIVED") throw new Error("La campaña modelo está archivada. Elegí otra.");
      const model = describeModel(v.creative || {});
      if (!model.supported) throw new Error(model.reason);
      if (!model.page) throw new Error("El anuncio modelo no informa la Página. Elegí otro anuncio modelo.");
      const kind = campaignKind(v.adset?.destination_type || "", model);
      if (kind !== "WEBSITE") throw new Error(`Por ahora el MCP sólo arma campañas de sitio web (conversiones). El modelo es ${campaignKindLabel(kind)}: usá la UI de OpenBulkAds.`);
      validateDestinationLink(kind, input.link);
      const cta = input.cta || model.copy.cta;
      if (cta !== model.copy.cta && !(CTAS as readonly string[]).includes(cta)) throw new Error("Parámetros inválidos: cta debe ser el del anuncio modelo o un botón compatible de OpenBulkAds.");
      const created = now();
      const plan: Plan = {
        version: 1, account: target, modelCampaign: v.campaign.id, modelAdset: v.adset.id, modelCreative: model.creativeId, page: model.page, instagram: model.instagram,
        campaignName: input.campaignName, adsetName: input.adsetName, message: input.message, title: input.title, description: input.description, link: input.link, urlTags: input.urlTags, cta,
        modelAd: input.modelAd, ads: input.ads, createdAt: new Date(created).toISOString(), expiresAt: new Date(created + PLAN_TTL_MS).toISOString(),
      };
      const budget = v.campaign.daily_budget ? { dailyBudget: Number(v.campaign.daily_budget) / 100 } : v.campaign.lifetime_budget ? { lifetimeBudget: Number(v.campaign.lifetime_budget) / 100 } : { adsetBudgets: true };
      return {
        planId: signPlan(planSecret, session.user, plan),
        summary: {
          account: target,
          model: { campaign: v.campaign.name, adset: v.adset.name, ad: v.name },
          newCampaign: plan.campaignName, newAdset: plan.adsetName, budget, status: "PAUSED",
          images: input.ads.filter((a) => a.type === "image").length, videos: input.ads.filter((a) => a.type === "video").length,
          cta, link: plan.link, identity: { page: plan.page, instagram: plan.instagram },
        },
        plan,
      };
    },
  },
  {
    name: "execute_plan",
    description: "Crea en Meta, en pausa, el plan aprobado por el usuario. Requiere el planId y el plan exactos de plan_campaign (si algo cambió, volvé a planificar). La carga corre en el servidor: seguí el avance con get_run.",
    inputSchema: { type: "object", properties: { planId: { type: "string" }, plan: { type: "object" } }, required: ["planId", "plan"], additionalProperties: false },
    async run(args, ctx) {
      const session = await ctx.resolve();
      const { planSecret, now, createJob, startRun } = writable(session);
      const plan = (args.plan || {}) as Plan;
      if (!verifyPlan(planSecret, session.user, plan, args.planId) || !planSchema.safeParse(plan).success) throw new Error("El plan no coincide con su planId. Volvé a llamar a plan_campaign y mostrale el plan al usuario.");
      if (!(Date.parse(plan.expiresAt) >= now())) throw new Error("El plan venció. Volvé a llamar a plan_campaign.");
      const id = runIdFromPlan(String(args.planId));
      await createJob(runPlanPayload(plan, id));
      startRun(id);
      return { runId: id, status: "started", name: plan.campaignName };
    },
  },
  {
    name: "get_run",
    description: "Estado de una carga: campaña y conjunto creados y cada anuncio (done, waiting, failed, uncertain). Si queda en running sin avanzar varios minutos, usá retry_run.",
    inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ runId }), args);
      const { jobs, plan, runError } = await findRun(await ctx.resolve(), input.runId);
      const target = runTarget(plan.placement === "ads" ? plan : undefined, jobs);
      const structure = jobs.filter((job) => job.kind === "template" || job.kind === "adset-copy");
      const ads = [...plan.ads].sort((a, b) => a.runIndex - b.runIndex).map((planned) => {
        const job = jobs.find((candidate) => candidate.kind === "ad" && candidate.payload.runIndex === planned.runIndex);
        if (!job) return { name: planned.name, status: "pending" };
        const s = job.state || {};
        return { name: planned.name, status: job.status, ...(s.adId ? { adId: s.adId } : {}), ...(job.status !== "done" && s.stage ? { stage: s.stage } : {}), ...(job.status !== "done" && s.note ? { note: s.note } : {}), ...(s.error ? { error: s.error } : {}) };
      });
      const all = [...structure, ...ads];
      const active = all.some((job) => ["ready", "working", "waiting"].includes(job.status));
      const status = runError && !active ? "failed" : structure.some((job) => job.status === "failed" || job.status === "uncertain") ? "failed"
        : all.some((job) => ["ready", "working", "waiting", "pending"].includes(job.status)) || structure.length === 0 ? "running"
        : ads.every((ad) => ad.status === "done") ? "done" : "partial";
      const act = String(plan.account || "").replace("act_", "");
      return {
        runId: input.runId, name: plan.runName || plan.campaignName, status,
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
      await findRun(session, input.runId);
      writable(session).startRun(input.runId);
      return { runId: input.runId, status: "started" };
    },
  },
];
