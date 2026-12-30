import { after } from "next/server.js";
import { repositories } from "./repositories";
import { executeRun, listRunJobs, runAndRecord } from "./run-executor";

const activeRuns = new Set<string>();

export function scheduleRun(user: string, runId: string) {
  after(async () => {
    const key = JSON.stringify([user, runId]);
    if (activeRuns.has(key)) return;
    activeRuns.add(key);
    try {
      await runAndRecord(async () => {
        let result = await executeRun(user, runId);
        // Only an approved audience batch can wait for its source. Bound automatic
        // checks and keep the next eligible time in storage across restarts.
        for (let check = 0; check < 10 && result.status === "partial"; check++) {
          const jobs = await listRunJobs(user, runId);
          if (jobs.some(job => ["uncertain", "failed", "working"].includes(job.status))) break;
          const next = jobs.filter(job => job.kind === "audience" && job.status === "waiting")
            .map(job => Number(job.state.nextCheck)).filter(Number.isFinite);
          if (!next.length) break;
          await new Promise(resolve => setTimeout(resolve, Math.max(1000, Math.min(...next) - Date.now())));
          result = await executeRun(user, runId);
        }
        return result;
      }, async (error) => {
        const plan = (await listRunJobs(user, runId)).find((job) => job.kind === "run-plan");
        if (!plan || plan.status !== "done") return;
        const state = { ...plan.state, runError: error };
        await (await repositories()).jobs.update(plan.id, user, {
          state: JSON.stringify(state), updated: Date.now(), expectedStatuses: ["done"],
        });
      });
    } catch {
      console.error("No se pudo registrar el estado de la carga.");
    } finally {
      activeRuns.delete(key);
    }
  });
}
