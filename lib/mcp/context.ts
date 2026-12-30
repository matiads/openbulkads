import { createHmac } from "node:crypto";
import type { RunApproval } from "../run-approval";
import type { RunJob } from "../run-executor";
import type { StatusDeps } from "../status-change";
import { createReadMemo } from "../meta-read-memo";
import { localFiles, type LocalFiles } from "./local-file";

const READ_TTL_MS = 5 * 60_000;
// Requests are stateless, so reads are remembered per owner across them.
const readers = new Map<string, ReturnType<typeof createReadMemo>>();
export function invalidateReads(user: string) { readers.delete(user); }
function readerFor(user: string) {
  let reader = readers.get(user);
  if (!reader) readers.set(user, (reader = createReadMemo(READ_TTL_MS)));
  return reader;
}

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
  approveRun?(runId: string): Promise<void>;
  files?: LocalFiles;
  statusChanges?: StatusDeps;
  // Known state of Meta's limits, without calling Meta.
  limits?(): Promise<{ pausedSeconds: number; usagePercent?: number }>;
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
        const [{ meta, runtime, connection }, { mcpStatus, ownerFromEnv }, { createJob, prepareJob }, { listRunJobs }, { scheduleRun }, { prepareRunStart }, { mediaStore }, { currentUsage }, { repositories }, { after }, { openLink }] = await Promise.all([
          import("../server"), import("./scope"), import("../job-create"), import("../run-executor"), import("../schedule-run"), import("../run-approval"), import("../media/storage"), import("../meta-pace"), import("../repositories"), import("next/server.js"), import("../public-link"),
        ]);
        const user = await ownerFromEnv();
        const direct = await meta(user);
        const call = readerFor(user)(direct);
        return {
          user,
          call,
          selectedAccounts: async () => (await mcpStatus(user)).accounts,
          planSecret: planSecretFrom(runtime.TOKEN_ENCRYPTION_KEY),
          now: () => Date.now(),
          prepareJob: (payload) => prepareJob(user, payload, call),
          submitRun: (payload, approval) => createJob(user, payload, approval, call),
          listRunJobs: (runId) => listRunJobs(user, runId),
          startRun: (runId) => scheduleRun(user, runId),
          approveRun: (runId) => prepareRunStart(user, runId, "approve", undefined, "chat"),
          files: localFiles(process.env.MCP_FILES_ROOT, user, mediaStore),
          statusChanges: process.env.MCP_STATUS_CHANGES === "true" ? {
            user,
            // Reads skip the memory; writes go through it so list_ads forgets the old state.
            call: (path, params, method = "GET") => (method === "GET" ? direct : call)(path, params, method),
            openLink: (link) => openLink(link),
            jobs: (await repositories()).jobs,
            now: Date.now,
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            background: (work) => after(() => work),
          } : undefined,
          limits: async () => {
            const wait = Math.ceil(((await connection(user)).cooldown - Date.now()) / 1000);
            return { pausedSeconds: Math.max(0, wait), usagePercent: currentUsage(user) };
          },
        };
      })();
      return session;
    },
  };
}
