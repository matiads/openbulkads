import { requireMcpAccount } from "./scope";
import { z } from "zod";
import { account, allPages } from "../meta-core";
import { CREATIVE_FIELDS, campaignKind, describeModel } from "../model";
import { filterAccounts } from "../account-selection";
import type { McpTool } from "./protocol";
import type { McpContext } from "./context";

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
    description: "Lista campañas de una cuenta. Los presupuestos están en la moneda de la cuenta (no en centavos). Usá search para filtrar por nombre.",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "ID de la cuenta, por ejemplo act_900000000000001" },
        search: { type: "string", description: "Texto a buscar en el nombre (sin distinguir mayúsculas)" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      required: ["account"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const input = parseArgs(z.object({ account: accountId, search: z.string().optional(), limit: z.number().int().min(1).max(200).default(50) }), args);
      const { call, selectedAccounts } = await ctx.resolve();
      requireMcpAccount(await selectedAccounts(), input.account);
      const data = await allPages((p) => call(account(input.account) + "/campaigns", p), { fields: "id,name,objective,status,daily_budget,lifetime_budget" });
      const needle = (input.search || "").toLowerCase();
      const matches = data.filter((c: any) => !needle || String(c.name).toLowerCase().includes(needle)); // eslint-disable-line @typescript-eslint/no-explicit-any
      return { total: matches.length, campaigns: matches.slice(0, input.limit).map((c: any) => ({ id: c.id, name: c.name, objective: c.objective, status: c.status, ...budgets(c) })) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
  {
    name: "list_ads",
    description: "Lista los anuncios de una campaña con su conjunto, para elegir un anuncio modelo.",
    inputSchema: { type: "object", properties: { campaign: { type: "string", description: "ID de la campaña" } }, required: ["campaign"], additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ campaign: metaId }), args);
      const { call, selectedAccounts } = await ctx.resolve();
      const allowed = await selectedAccounts();
      if (!allowed.length) requireMcpAccount(allowed, "");
      const campaign = await call(input.campaign, { fields: "account_id" });
      requireMcpAccount(allowed, campaign.account_id);
      const data = await allPages((p) => call(input.campaign + "/ads", p), { fields: "id,name,status,adset{id,name}" });
      return { ads: data.map((a: any) => ({ id: a.id, name: a.name, status: a.status, adset: { id: a.adset?.id, name: a.adset?.name } })) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
  {
    name: "get_ad",
    description: "Describe un anuncio modelo: su campaña, su conjunto (optimización y conversión), la identidad (Página e Instagram) y el copy. Es la base para plan_campaign.",
    inputSchema: { type: "object", properties: { ad: { type: "string", description: "ID del anuncio" } }, required: ["ad"], additionalProperties: false },
    async run(args, ctx) {
      const input = parseArgs(z.object({ ad: metaId }), args);
      const { call, selectedAccounts } = await ctx.resolve();
      const allowed = await selectedAccounts();
      if (!allowed.length) requireMcpAccount(allowed, "");
      const ownership = await call(input.ad, { fields: "account_id" });
      requireMcpAccount(allowed, ownership.account_id);
      const v = await call(input.ad, {
        fields: `id,name,status,account_id,campaign{id,name,objective,status,daily_budget,lifetime_budget},adset{id,name,status,optimization_goal,destination_type,promoted_object,daily_budget,lifetime_budget},creative{${CREATIVE_FIELDS}}`,
      });
      const model = describeModel(v.creative || {});
      return {
        ad: { id: v.id, name: v.name, status: v.status },
        account: account(v.account_id),
        campaign: { id: v.campaign?.id, name: v.campaign?.name, objective: v.campaign?.objective, status: v.campaign?.status, ...budgets(v.campaign || {}) },
        adset: { id: v.adset?.id, name: v.adset?.name, status: v.adset?.status, optimizationGoal: v.adset?.optimization_goal, destinationType: v.adset?.destination_type, promotedObject: v.adset?.promoted_object, ...budgets(v.adset || {}) },
        model: { creativeId: model.creativeId, supported: model.supported, reason: model.reason, kind: campaignKind(v.adset?.destination_type || "", model), page: model.page, instagram: model.instagram, copy: model.copy },
      };
    },
  },
];
