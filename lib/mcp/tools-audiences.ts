import { z } from "zod";
import { account } from "../meta-core";
import {
  edges,
  expand,
  inventory,
  listSources,
  prepareEntries,
  ranges,
  request,
  scope,
  type Entry,
} from "../audiences";
import { runIdFromPlan, signPlan, verifyPlan } from "./plan";
import { requireMcpAccount } from "./scope";
import type { McpContext, McpSession } from "./context";
import type { McpTool } from "./protocol";

const list = z.strictObject({ ...scope, query: z.string().optional() });
const get = z.strictObject({ ...scope, id: z.string().regex(/^\d+$/) });
const source = z.strictObject({
  ...scope,
  type: z.enum(edgesKeys()),
  pageId: z.string().regex(/^\d+$/).optional(),
});
function edgesKeys() {
  return Object.keys(edges) as (keyof typeof edges)[];
}
type AudiencePlan = {
  kind: "audiences";
  account: string;
  entries: Entry[];
  missing: string[];
  expiresAt: string;
};
function preview(plan: AudiencePlan) {
  return [
    "Públicos · " + plan.account,
    ...plan.entries.map((e, i) =>
      [
        i + 1 + ".",
        e.existing ? "Reutilizar " + e.existing : "Crear",
        e.name,
        e.spec.type === "csv"
          ? "· datos propios, " + e.count + " filas únicas"
          : "",
        e.spec.type === "form" ? "· página " + e.spec.pageId : "",
      ]
        .filter(Boolean)
        .join(" "),
    ),
    ...(plan.missing.length
      ? ["Fuentes omitidas: " + plan.missing.join(", ")]
      : []),
    "Los similares esperan al origen. Esta carga no publica anuncios.",
  ].join("\n");
}
export async function submitAudiences(
  session: McpSession,
  plan: AudiencePlan,
  planId: unknown,
) {
  if (
    !session.planSecret ||
    !session.submitRun ||
    !verifyPlan(session.planSecret, session.user, plan, planId)
  )
    throw Error("Plan de públicos inválido.");
  requireMcpAccount(await session.selectedAccounts(), plan.account);
  if (!(Date.parse(plan.expiresAt) >= (session.now?.() ?? Date.now())))
    throw Error("El plan venció.");
  const runId = runIdFromPlan(String(planId));
  const job = await session.submitRun(
    {
      kind: "run-plan",
      placement: "audiences",
      runId,
      runName: "Públicos · " + plan.account,
      account: plan.account,
      runTotal: plan.entries.length,
      ads: [],
      entries: plan.entries,
    },
    { source: "mcp", preview: preview(plan), expiresAt: plan.expiresAt },
  );
  return {
    runId,
    status: job.status === "pending_approval" ? "pending_approval" : "approved",
    preview: preview(plan),
  };
}
async function scoped(ctx: McpContext, act: string) {
  const session = await ctx.resolve();
  requireMcpAccount(await session.selectedAccounts(), act);
  return session;
}
export const audienceTools: McpTool<McpContext>[] = [
  {
    name: "audience_presets",
    description:
      "Paquetes de públicos. Indicá las fuentes de la cuenta. full_funnel usa compradores como origen.",
    inputSchema: z.toJSONSchema(z.strictObject({})),
    async run() {
      return {
        remarketing_standard: expand({
          preset: "remarketing_standard",
          pixel: "1",
          ig: "2",
          fb: "3",
        }).items.map(({ type, ...rest }) => ({
          type,
          ...("event" in rest ? { event: rest.event, days: rest.days } : {}),
        })),
        lookalike_standard: ranges,
        full_funnel:
          "Remarketing + similares de Purchase 180D. Requiere pixel y country.",
      };
    },
  },
  {
    name: "list_audience_sources",
    description: "Fuentes por cuenta y tipo. Para form pasá pageId de fb.",
    inputSchema: z.toJSONSchema(source),
    async run(args, ctx) {
      const p = source.parse(args),
        session = await scoped(ctx, p.account);
      return {
        sources: await listSources(session.call, p.account, p.type, p.pageId),
      };
    },
  },
  {
    name: "list_audiences",
    description: "Públicos de la cuenta. query filtra por nombre.",
    inputSchema: z.toJSONSchema(list),
    async run(args, ctx) {
      const p = list.parse(args),
        session = await scoped(ctx, p.account);
      return {
        audiences: (await inventory(session.call, p.account))
          .filter((a) =>
            a.name.toLowerCase().includes(p.query?.toLowerCase() || ""),
          )
          .map(({ id, name, subtype, delivery_status, operation_status }) => ({
            id,
            name,
            subtype,
            delivery_status,
            operation_status,
          })),
      };
    },
  },
  {
    name: "get_audience",
    description: "Detalle y disponibilidad de un público de la cuenta.",
    inputSchema: z.toJSONSchema(get),
    async run(args, ctx) {
      const p = get.parse(args),
        session = await scoped(ctx, p.account);
      const found = (await inventory(session.call, p.account)).find(
        (a) => a.id === p.id,
      );
      if (!found) throw Error("Público fuera de la cuenta.");
      return found;
    },
  },
  {
    name: "plan_audiences",
    description:
      "Prepará batch con items o preset. Para similares usá origin ID o @key de un personalizado anterior. CSV propio en carpeta compartida, solo nombre de archivo. Con submit:true queda pendiente de aprobación. Mostrá preview completo.",
    inputSchema: z.toJSONSchema(request),
    async run(args, ctx) {
      const p = request.parse(args),
        session = await scoped(ctx, p.account);
      if (!session.planSecret) throw Error("Firma no configurada.");
      const { items, missing } = expand(p.batch);
      const entries = await prepareEntries(
        session.call,
        p.account,
        items,
        await inventory(session.call, p.account),
      );
      const plan: AudiencePlan = {
        kind: "audiences",
        account: account(p.account),
        entries,
        missing,
        expiresAt: new Date(
          (session.now?.() ?? Date.now()) + 86400000,
        ).toISOString(),
      };
      const planId = signPlan(session.planSecret, session.user, plan);
      return p.submit
        ? submitAudiences(session, plan, planId)
        : { plan, planId, preview: preview(plan) };
    },
  },
];
