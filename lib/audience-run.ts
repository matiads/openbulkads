import { createHash } from "node:crypto";
import {
  duplicate,
  inventory,
  parameters,
  type Entry,
  type Audience,
} from "./audiences";
import { readContacts } from "./audience-csv";
import { MetaError, id } from "./meta-core";
import type { MetaCall } from "./mcp/context";
import type { RunJob, RunResult } from "./run-executor";
import type { repositories } from "./repositories";

type Jobs = Awaited<ReturnType<typeof repositories>>["jobs"];
type Progress = {
  audienceId?: string;
  stage?: string;
  error?: string;
  reused?: boolean;
  nextCheck?: number;
  attempt?: number;
};
export function ready(seed: Audience) {
  return (
    seed.operation_status?.code === 200 &&
    seed.delivery_status?.code === 200 &&
    (seed.approximate_count_lower_bound ?? -1) >= 100
  );
}
export async function runAudiences(
  user: string,
  plan: RunJob,
  result: RunResult,
  jobs: Jobs,
  call: MetaCall,
  authorize: () => Promise<void>,
) {
  if (!plan.state.approvedAt || plan.state.approval?.source !== "mcp")
    throw Error("Se requiere aprobación del plan de públicos.");
  const { account, runId, runName, entries } = plan.payload as {
    account: string;
    runId: string;
    runName: string;
    entries: Entry[];
  };
  const origins = new Map<string, string>();
  let rows: Audience[] | undefined;
  for (const [index, entry] of entries.entries()) {
    const { spec, name } = entry;
    const jobId = createHash("sha256")
      .update(JSON.stringify([user, "audience", runId, index]))
      .digest("hex");
    const now = Date.now();
    const created = await jobs.create({
      id: jobId,
      kind: "audience",
      owner: user,
      status: "ready",
      created: now,
      updated: now,
      state: "{}",
      payload: JSON.stringify({
        account,
        runId,
        runName,
        runTotal: entries.length,
        runIndex: index + 1,
        name,
      }),
    });
    if (created.kind === "conflict") throw Error("Conflicto de carga.");
    if (created.job.status === "uncertain" || created.job.status === "working") {
      result.status = "partial";
      break;
    }
    const previous: Progress = JSON.parse(created.job.state);
    if (created.job.status === "done") {
      if ("key" in spec && spec.key)
        origins.set("@" + spec.key, id(previous.audienceId));
      continue;
    }
    if ((previous.nextCheck || 0) > now) {
      result.status = "partial";
      continue;
    }
    const claim = await jobs.claim(jobId, user, now);
    if (claim.kind !== "claimed") {
      result.status = "partial";
      if (claim.kind === "busy") break;
      continue;
    }
    const progress: Progress = JSON.parse(claim.job.state);
    const save = async (status: string) => {
      if (
        !(await jobs.update(jobId, user, {
          status,
          state: JSON.stringify(progress),
          updated: Date.now(),
          expectedStatuses: ["working"],
        }))
      )
        throw Error("La operación cambió de estado.");
    };
    let writing = false;
    try {
      await authorize();
      delete progress.error;
      delete progress.nextCheck;
      rows ??= await inventory(call, account);
      let seed: string | undefined;
      if (spec.type === "similar") {
        seed = spec.origin.startsWith("@")
          ? origins.get(spec.origin)
          : spec.origin;
        const base = rows.find((row) => row.id === seed);
        if (!base || !ready(base)) {
          progress.attempt = (progress.attempt || 0) + 1;
          progress.nextCheck =
            now + Math.min(3600000, 60000 * 2 ** Math.min(6, progress.attempt));
          progress.error =
            "Origen pendiente. Verificá disponibilidad y mínimo de 100 personas antes de retomar.";
          await save("waiting");
          result.status = "partial";
          continue;
        }
      }
      const csv =
        spec.type === "csv" && !entry.existing
          ? await readContacts(spec.file)
          : undefined;
      if (csv && csv.fingerprint !== entry.fingerprint)
        throw Error("Cambió el CSV. Prepará un plan nuevo.");
      if (!progress.audienceId) {
        const existing = duplicate(entry, rows, seed);
        if (existing !== entry.existing)
          throw Error("Cambió el inventario. Prepará un plan nuevo.");
        if (existing) {
          progress.audienceId = existing;
          progress.reused = true;
        } else {
          const body = parameters(entry, seed);
          writing = true;
          const response = await call(
            account + "/customaudiences",
            body,
            "POST",
          );
          progress.audienceId = id(response.id);
          writing = false;
          if (csv) {
            progress.stage = "upload_contacts";
            await save("working");
          }
        }
      }
      if (csv) {
        await authorize();
        writing = true;
        const response = await call(
          progress.audienceId + "/users",
          {
            payload: { schema: csv.schema, data: csv.data },
            session: {
              session_id: parseInt(jobId.slice(0, 12), 16),
              batch_seq: 1,
              last_batch_flag: true,
              estimated_num_total: csv.data.length,
            },
          },
          "POST",
        );
        if (
          Number(response.num_received) !== csv.data.length ||
          Number(response.num_invalid_entries) > 0
        )
          throw Error("Respuesta incompleta.");
        writing = false;
      }
      progress.stage = "done";
      await save("done");
      if ("key" in spec && spec.key)
        origins.set("@" + spec.key, progress.audienceId);
    } catch (error) {
      const uncertain =
        writing && (!(error instanceof MetaError) || error.ambiguous);
      const wait =
        error instanceof MetaError && (error.code === 429 || error.wait > 0);
      progress.error = uncertain
        ? "Resultado incierto. Revisá Meta antes de repetir."
        : wait
          ? "Pausa por consumo de Meta."
          : spec.type === "csv"
            ? "Revisá el CSV, los permisos y los términos de públicos."
            : (error as Error).message;
      if (wait && error instanceof MetaError)
        progress.nextCheck = Date.now() + Math.max(60, error.wait) * 1000;
      await save(uncertain ? "uncertain" : wait ? "waiting" : "failed");
      result.status = "partial";
      if (wait || uncertain) break;
    }
  }
  return result;
}
