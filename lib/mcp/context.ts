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

export function serverContext(): McpContext {
  let session: Promise<McpSession> | undefined;
  return {
    resolve() {
      session ||= (async () => {
        const [{ meta }, { settings, selectedAccounts }, { createJob }, { executeRun, listRunJobs }, { after }] = await Promise.all([
          import("../server"), import("../settings"), import("../job-create"), import("../run-executor"), import("next/server"),
        ]);
        const user = await ownerFromEnv();
        return {
          user,
          call: await meta(user),
          selectedAccounts: async () => selectedAccounts((await settings(user)).selected_accounts),
          planSecret: process.env.MCP_TOKEN,
          now: () => Date.now(),
          createJob: (payload) => createJob(user, payload),
          listRunJobs: (runId) => listRunJobs(user, runId),
          // Runs continue after the MCP response; claims keep a browser resume from double-writing.
          startRun: (runId) => after(() => executeRun(user, runId).catch((e) => console.error("MCP run failed", runId, e))),
        };
      })();
      return session;
    },
  };
}
