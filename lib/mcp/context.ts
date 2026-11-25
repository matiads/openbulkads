import { createHmac } from "node:crypto";
import type { RunJob } from "../run-executor";

// What every MCP tool gets: the owner bound to MCP_TOKEN and a Meta caller that honors
// the same per-owner cooldown as the UI. Resolved lazily so initialize/tools/list never touch Meta.
export type MetaCall = (path: string, params?: Record<string, unknown>, method?: string) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type JobView = { id: string; status: string; state: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
export type McpSession = {
  user: string;
  call: MetaCall;
  selectedAccounts(): Promise<string[] | null>;
  // Write side (plan/execute/run tools). Optional so read-only sessions stay minimal.
  planSecret?: string;
  now?(): number;
  // Runs every createJob check without storing a job (plan time).
  prepareJob?(payload: unknown): Promise<{ payload: unknown; state: unknown; status: string }>;
  createJob?(payload: unknown): Promise<JobView>;
  listRunJobs?(runId: string): Promise<RunJob[]>;
  startRun?(runId: string): void;
};
export type McpContext = { resolve(): Promise<McpSession> };

export async function ownerFromEnv(env: Record<string, string | undefined> = process.env): Promise<string> {
  const email = env.MCP_OWNER_EMAIL?.trim().toLowerCase();
  if (!email) throw new Error("Configurá MCP_OWNER_EMAIL con el email del usuario de OpenBulkAds que usa el MCP.");
  const { auth } = await import("../auth");
  const found = await (await auth.$context).internalAdapter.findUserByEmail(email);
  if (!found?.user?.id) throw new Error("MCP_OWNER_EMAIL no corresponde a ningún usuario de OpenBulkAds.");
  return found.user.id;
}

// Plans are signed with a key only the server knows. Never MCP_TOKEN: the client holds it and
// could sign its own plans, skipping plan_campaign's checks.
export function planSecretFrom(encryptionKey: string | undefined): string | undefined {
  return encryptionKey ? createHmac("sha256", encryptionKey).update("openbulkads:mcp-plan:v1").digest("hex") : undefined;
}

export function serverContext(): McpContext {
  let session: Promise<McpSession> | undefined;
  return {
    resolve() {
      session ||= (async () => {
        const [{ meta, runtime }, { settings, selectedAccounts }, { createJob, prepareJob }, { executeRun, listRunJobs }, { after }, { repositories }, { runAndRecord }] = await Promise.all([
          import("../server"), import("../settings"), import("../job-create"), import("../run-executor"), import("next/server"), import("../repositories"), import("./tools-run"),
        ]);
        const user = await ownerFromEnv();
        return {
          user,
          call: await meta(user),
          selectedAccounts: async () => selectedAccounts((await settings(user)).selected_accounts),
          planSecret: planSecretFrom(runtime.TOKEN_ENCRYPTION_KEY),
          now: () => Date.now(),
          prepareJob: (payload) => prepareJob(user, payload),
          createJob: (payload) => createJob(user, payload),
          listRunJobs: (runId) => listRunJobs(user, runId),
          // Runs continue after the MCP response; claims keep a browser resume from double-writing.
          startRun: (runId) => after(() => runAndRecord(() => executeRun(user, runId), async (error) => {
            const planJob = (await listRunJobs(user, runId)).find((job) => job.kind === "run-plan");
            if (!planJob) return;
            const state = { ...planJob.state, runError: error };
            if (!error) delete state.runError;
            if (error) console.error("MCP run failed", runId, error);
            await (await repositories()).jobs.update(planJob.id, user, { state: JSON.stringify(state), updated: Date.now(), expectedStatuses: ["done"] });
          }).catch((e) => console.error("MCP run bookkeeping failed", runId, e))),
        };
      })();
      return session;
    },
  };
}
