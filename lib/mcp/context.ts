import { createHmac } from "node:crypto";
import type { RunApproval } from "../run-approval";
import type { RunJob } from "../run-executor";

// What every MCP tool gets: the owner bound to MCP_TOKEN and a Meta caller that honors
// the same per-owner cooldown as the UI. Resolved lazily so initialize/tools/list never touch Meta.
export type MetaCall = (path: string, params?: Record<string, unknown>, method?: string) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type JobView = { id: string; status: string; state: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
export type McpSession = {
  user: string;
  call: MetaCall;
  selectedAccounts(): Promise<string[]>;
  // Write side (plan/execute/run tools). Optional so read-only sessions stay minimal.
  planSecret?: string;
  now?(): number;
  // Runs every createJob check without storing a job (plan time).
  prepareJob?(payload: unknown): Promise<{ payload: unknown; state: unknown; status: string }>;
  submitRun?(payload: unknown, approval: RunApproval): Promise<JobView>;
  listRunJobs?(runId: string): Promise<RunJob[]>;
  startRun?(runId: string): void;
};
export type McpContext = { resolve(): Promise<McpSession> };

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
        const [{ meta, runtime }, { mcpStatus, ownerFromEnv }, { createJob, prepareJob }, { listRunJobs }, { scheduleRun }] = await Promise.all([
          import("../server"), import("./scope"), import("../job-create"), import("../run-executor"), import("../schedule-run"),
        ]);
        const user = await ownerFromEnv();
        return {
          user,
          call: await meta(user),
          selectedAccounts: async () => (await mcpStatus(user)).accounts,
          planSecret: planSecretFrom(runtime.TOKEN_ENCRYPTION_KEY),
          now: () => Date.now(),
          prepareJob: (payload) => prepareJob(user, payload),
          submitRun: (payload, approval) => createJob(user, payload, approval),
          listRunJobs: (runId) => listRunJobs(user, runId),
          startRun: (runId) => scheduleRun(user, runId),
        };
      })();
      return session;
    },
  };
}
