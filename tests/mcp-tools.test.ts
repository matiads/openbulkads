import { test } from "node:test";
import assert from "node:assert/strict";
import { readTools } from "../lib/mcp/tools-read";
import type { McpContext } from "../lib/mcp/context";

function context(responses: Record<string, any>, selection: string[] | null = null) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const calls: Array<[string, Record<string, unknown>]> = [];
  const ctx: McpContext = {
    resolve: async () => ({
      user: "alice",
      call: async (path: string, params: Record<string, unknown> = {}) => {
        calls.push([path, params]);
        if (!(path in responses)) throw new Error(`unexpected ${path}`);
        return responses[path];
      },
      selectedAccounts: async () => selection,
    }),
  };
  return { ctx, calls };
}
const tool = (name: string) => readTools.find((t) => t.name === name)!;

test("list_accounts returns only the accounts selected in Configuración", async () => {
  const { ctx } = context({ "me/adaccounts": { data: [{ id: "act_1", name: "Demo Store", account_status: 1, currency: "ARS" }, { id: "act_2", name: "Otra", account_status: 2, currency: "USD" }] } }, ["act_1"]);
  assert.deepEqual(await tool("list_accounts").run({}, ctx), { accounts: [{ id: "act_1", name: "Demo Store", currency: "ARS", active: true }] });
});

test("list_campaigns filters by name, converts budgets from minor units and caps the list", async () => {
  const { ctx, calls } = context({ "act_1/campaigns": { data: [
    { id: "10", name: "Ventas - Remera Térmica", objective: "OUTCOME_SALES", status: "ACTIVE", daily_budget: "1000000" },
    { id: "11", name: "Mensajes - Instagram", objective: "OUTCOME_ENGAGEMENT", status: "PAUSED", lifetime_budget: "500000" },
  ] } });
  const result: any = await tool("list_campaigns").run({ account: "1", search: "remera" }, ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(calls[0][0], "act_1/campaigns");
  assert.deepEqual(result, { total: 1, campaigns: [{ id: "10", name: "Ventas - Remera Térmica", objective: "OUTCOME_SALES", status: "ACTIVE", dailyBudget: 10000 }] });
  await assert.rejects(tool("list_campaigns").run({}, ctx), /account/);
});

test("list_ads lists a campaign's ads with their adset", async () => {
  const { ctx } = context({ "10/ads": { data: [{ id: "100", name: "PAUTA - REMERA", status: "ACTIVE", adset: { id: "50", name: "Remera Termica - Videos" } }] } });
  assert.deepEqual(await tool("list_ads").run({ campaign: "10" }, ctx), { ads: [{ id: "100", name: "PAUTA - REMERA", status: "ACTIVE", adset: { id: "50", name: "Remera Termica - Videos" } }] });
  await assert.rejects(tool("list_ads").run({ campaign: "act_1" }, ctx), /campaign/);
});

test("get_ad describes the model ad: campaign, adset, identity and copy", async () => {
  const { ctx } = context({ "100": {
    id: "100", name: "PAUTA - REMERA", status: "ACTIVE", account_id: "1",
    campaign: { id: "10", name: "Ventas - Remera Térmica", objective: "OUTCOME_SALES", status: "ACTIVE", daily_budget: "1000000" },
    adset: { id: "50", name: "Remera Termica - Videos", status: "ACTIVE", optimization_goal: "OFFSITE_CONVERSIONS", destination_type: "UNDEFINED", promoted_object: { pixel_id: "9", custom_event_type: "PURCHASE" } },
    creative: { id: "200", name: "c", account_id: "1", object_story_spec: { page_id: "300", instagram_user_id: "400", video_data: { video_id: "500", title: "4.9/5", message: "Todo lo que necesitás", call_to_action: { type: "SHOP_NOW", value: { link: "https://shop.example/" } } } } },
  } });
  const result: any = await tool("get_ad").run({ ad: "100" }, ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(result.ad, { id: "100", name: "PAUTA - REMERA", status: "ACTIVE" });
  assert.equal(result.account, "act_1");
  assert.deepEqual(result.campaign, { id: "10", name: "Ventas - Remera Térmica", objective: "OUTCOME_SALES", status: "ACTIVE", dailyBudget: 10000 });
  assert.deepEqual(result.adset, { id: "50", name: "Remera Termica - Videos", status: "ACTIVE", optimizationGoal: "OFFSITE_CONVERSIONS", destinationType: "UNDEFINED", promotedObject: { pixel_id: "9", custom_event_type: "PURCHASE" } });
  assert.deepEqual(result.model, { creativeId: "200", supported: true, reason: "", kind: "WEBSITE", page: "300", instagram: "400", copy: { message: "Todo lo que necesitás", title: "4.9/5", description: "", link: "https://shop.example/", urlTags: "", cta: "SHOP_NOW" } });
});
