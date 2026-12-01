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
      await runAndRecord(() => executeRun(user, runId), async (error) => {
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
