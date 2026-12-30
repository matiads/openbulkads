import { readWhatsappMessage } from "../whatsapp-message";
import { requireMcpAccount } from "./scope";
import { z } from "zod";
import { account, allPages } from "../meta-core";
import { CREATIVE_FIELDS, campaignKind, describeModel, feedDestinations } from "../model";
import { inspectLeadSetup, leadFormId, leadFormSummary } from "../lead-form";
import { filterAccounts } from "../account-selection";
import type { McpTool } from "./protocol";
import type { McpContext } from "./context";

// The same fields in every read of a model ad, so plan_campaign reuses what get_ad already read.
export const MODEL_AD_FIELDS = `id,name,status,account_id,campaign{id,name,objective,status,daily_budget,lifetime_budget},adset{id,name,status,optimization_goal,destination_type,promoted_object,daily_budget,lifetime_budget},creative{${CREATIVE_FIELDS}}`;

const metaId = z.string().regex(/^\d+$/, "debe ser un ID numérico de Meta");
const accountId = z.string().regex(/^(act_)?\d+$/, "debe ser un ID de cuenta (act_123 o 123)");

// Validates tool arguments with messages the model can act on.
export function parseArgs<T extends z.ZodTypeAny>(schema: T, args: unknown): z.infer<T> {
  const parsed = schema.safeParse(args);
  if (parsed.success) return parsed.data;
  throw new Error("Parámetros inválidos: " + parsed.error.issues.map((i) => `${i.path.join(".") || "(raíz)"} ${i.message}`).join("; "));
}

// Meta reports budgets in the currency's minor unit (centavos).
const money = (value: unknown) => (value === undefined || value === null || value === "" ? undefined : Number(value) / 100);
const budgets = (o: { daily_budget?: string; lifetime_budget?: string }) => ({
  ...(money(o.daily_budget) !== undefined ? { dailyBudget: money(o.daily_budget) } : {}),
  ...(money(o.lifetime_budget) !== undefined ? { lifetimeBudget: money(o.lifetime_budget) } : {}),
});

export const readTools: McpTool<McpContext>[] = [
  {
    name: "get_limits",
    description: "Estado conocido de los límites de Meta, sin consultar a Meta. Si pausedSeconds es mayor que 0, esperá ese tiempo antes de cualquier otra herramienta.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(_args, ctx) {
      const { limits } = await ctx.resolve();
      return limits ? await limits() : { pausedSeconds: 0 };
    },
  },
  {
    name: "list_accounts",
    description: "Lista las cuentas publicitarias de Meta habilitadas en OpenBulkAds (las elegidas en Configuración).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(_args, ctx) {
      const { call, selectedAccounts } = await ctx.resolve();
      const allowed = await selectedAccounts();
      if (!allowed.length) return { accounts: [] };
      const data = await allPages((p) => call("me/adaccounts", p), { fields: "id,name,account_status,currency" });
      return { accounts: filterAccounts(data, allowed).map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, active: a.account_status === 1 })) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
  {
    name: "list_campaigns",
    description: "Lista campañas de una cuenta. Los presupuestos están en la moneda de la cuenta (no en centavos). Usá siempre search con parte del nombre: evita recorrer la cuenta. more: true indica que hay más resultados.",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "ID de la cuenta, por ejemplo act_900000000000001" },
        search: { type: "string", description: "Texto a buscar en el nombre (sin distinguir mayúsculas)" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
      },
      required: ["account"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const input = parseArgs(z.object({ account: accountId, search: z.string().optional(), limit: z.number().int().min(1).max(100).default(25) }), args);
      const { call, selectedAccounts } = await ctx.resolve();
      requireMcpAccount(await selectedAccounts(), input.account);
      // One page, filtered by Meta: a full listing of a large account is what exhausts its limit.
      const page = await call(account(input.account) + "/campaigns", {
        fields: "id,name,objective,status,daily_budget,lifetime_budget", limit: input.limit,
        ...(input.search ? { filtering: [{ field: "name", operator: "CONTAIN", value: input.search }] } : {}),
      });
      const data = page.data || [];
      const needle = (input.search || "").toLowerCase();
      const matches = data.filter((c: any) => !needle || String(c.name).toLowerCase().includes(needle)); // eslint-disable-line @typescript-eslint/no-explicit-any
      return { ...(page.paging?.next ? { more: true } : {}), campaigns: matches.slice(0, input.limit).map((c: any) => ({ id: c.id, name: c.name, objective: c.objective, status: c.status, ...budgets(c) })) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
  {
    name: "list_ads",
    description: "Busca anuncios por nombre en una cuenta (account + search) o lista los de un conjunto (adset, preferido) o de una campaña (campaign). Trae hasta 50; more: true indica que hay más. status es el interruptor del anuncio y delivery si realmente puede salir (CAMPAIGN_PAUSED o ADSET_PAUSED: lo frena su campaña o conjunto). Puede tener hasta 5 minutos de atraso.",
    inputSchema: { type: "object", properties: { adset: { type: "string", description: "ID del conjunto" }, campaign: { type: "string", description: "ID de la campaña" }, account: { type: "string", description: "ID de la cuenta; va con search" }, search: { type: "string", description: "Parte del nombre del anuncio" } }, additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ campaign: metaId.optional(), adset: metaId.optional(), account: accountId.optional(), search: z.string().trim().min(2).max(200).optional() }).refine((v) => [v.campaign, v.adset, v.account].filter(Boolean).length === 1 && Boolean(v.account) === Boolean(v.search), "pasá campaign, adset o account con search, uno solo"), args);
      const { call, selectedAccounts } = await ctx.resolve();
      const allowed = await selectedAccounts();
      if (!allowed.length) requireMcpAccount(allowed, "");
      const parent = input.account ? account(input.account) : (input.adset || input.campaign) as string;
      requireMcpAccount(allowed, input.account || (await call(parent, { fields: "account_id" })).account_id);
      const page = await call(parent + "/ads", {
        fields: "id,name,status,effective_status,adset{id,name},campaign{id,name}", limit: 50,
        ...(input.search ? { filtering: [{ field: "name", operator: "CONTAIN", value: input.search }] } : {}),
      });
      return { ...(page.paging?.next ? { more: true } : {}), ads: (page.data || []).map((a: any) => ({ id: a.id, name: a.name, status: a.status, ...(a.effective_status ? { delivery: a.effective_status } : {}), adset: { id: a.adset?.id, name: a.adset?.name }, ...(a.campaign ? { campaign: { id: a.campaign.id, name: a.campaign.name } } : {}) })) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
  {
    name: "get_ad",
    description: "Describe un anuncio modelo: su campaña, su conjunto (optimización y conversión), la identidad (Página e Instagram), el copy y, si corresponde, el saludo y el mensaje que manda el cliente, los canales de mensajes o el formulario instantáneo (nombre, ID y estado). Es la base para plan_campaign.",
    inputSchema: { type: "object", properties: { ad: { type: "string", description: "ID del anuncio" } }, required: ["ad"], additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ ad: metaId }), args);
      const { call, selectedAccounts } = await ctx.resolve();
      const allowed = await selectedAccounts();
      if (!allowed.length) requireMcpAccount(allowed, "");
      const ownership = await call(input.ad, { fields: "account_id" });
      requireMcpAccount(allowed, ownership.account_id);
      const v = await call(input.ad, {
        fields: MODEL_AD_FIELDS,
      });
      const model = describeModel(v.creative || {});
      const whatsapp = readWhatsappMessage(model.story);
      const kind = campaignKind(v.adset?.destination_type || "", model);
      const formId = kind === "LEAD_FORM" ? leadFormId(v.creative) : "";
      // The same reads plan_campaign makes, so asking here first does not add calls.
      const leadForm = formId && model.page ? leadFormSummary(await inspectLeadSetup(call, model.page, formId)) : undefined;
      const destinations = feedDestinations(model.feed);
      return {
        ad: { id: v.id, name: v.name, status: v.status },
        account: account(v.account_id),
        campaign: { id: v.campaign?.id, name: v.campaign?.name, objective: v.campaign?.objective, status: v.campaign?.status, ...budgets(v.campaign || {}) },
        adset: { id: v.adset?.id, name: v.adset?.name, status: v.adset?.status, optimizationGoal: v.adset?.optimization_goal, destinationType: v.adset?.destination_type, promotedObject: v.adset?.promoted_object, ...budgets(v.adset || {}) },
        model: { creativeId: model.creativeId, supported: model.supported, reason: model.reason, kind, page: model.page, instagram: model.instagram, copy: model.copy, ...(whatsapp ? { whatsapp } : {}), ...(leadForm ? { leadForm } : {}), ...(destinations.length ? { destinations } : {}), ...(model.feed?.message_extensions ? { whatsappExtension: true } : {}) },
      };
    },
  },
];
