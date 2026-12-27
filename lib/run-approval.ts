import { MetaError } from "./meta-core";
import { requireMcpAccount, mcpStatus } from "./mcp/scope";
import { repositories } from "./repositories";
import { listRunJobs, type RunJob } from "./run-executor";

export type RunApproval = { source: "mcp"; expiresAt: string; preview?: string };

export type ApprovalVia = "web" | "chat";

export async function authorizeRun(user: string, plan: RunJob) {
  if (plan.state?.approval?.source === "mcp") {
    requireMcpAccount((await mcpStatus(user)).accounts, plan.payload.account);
  }
}

export async function prepareRunStart(user: string, runId: string, action: "approve" | "retry", dependencies = {
  list: listRunJobs,
  authorize: authorizeRun,
  confirm: async (job: RunJob, owner: string, via: ApprovalVia) =>
    (await repositories()).jobs.update(job.id, owner, {
      state: JSON.stringify({ ...job.state, stage: "planned", approvedAt: new Date().toISOString(), approvedVia: via }),
      status: "done", updated: Date.now(), expectedStatuses: ["pending_approval"],
    }),
  now: Date.now,
}, via: ApprovalVia = "web") {
  const plan = (await dependencies.list(user, runId)).find((job) => job.kind === "run-plan");
  if (!plan) throw new MetaError("Carga inexistente.", 404);
  await dependencies.authorize(user, plan);
  if (action === "approve") {
    if (plan.status !== "pending_approval" || plan.state.approval?.source !== "mcp") {
      throw new MetaError("La carga ya no está pendiente de aprobación.", 409);
    }
    if (!(Date.parse(plan.state.approval.expiresAt) >= dependencies.now())) {
      throw new MetaError("El plan venció. Pedí un plan nuevo desde MCP.", 409);
    }
    if (!await dependencies.confirm(plan, user, via)) throw new MetaError("Otra solicitud ya aprobó esta carga.", 409);
  } else if (plan.status !== "done") {
    throw new MetaError("Aprobá el plan en Historial antes de ejecutar.", 403);
  }
}
