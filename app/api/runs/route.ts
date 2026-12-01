import { z } from "zod";
import { createJob } from "@/lib/job-create";
import { prepareRunStart } from "@/lib/run-approval";
import { scheduleRun } from "@/lib/schedule-run";
import { fail, json, owner } from "@/lib/server";

const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), plan: z.object({ kind: z.literal("run-plan"), runId: z.string().uuid() }).passthrough() }),
  z.object({ action: z.enum(["approve", "retry"]), runId: z.string().uuid() }),
]);

export async function POST(request: Request) {
  try {
    const user = await owner(request, true);
    const input = inputSchema.parse(await request.json());
    if (input.action === "start") {
      await createJob(user, input.plan);
      await prepareRunStart(user, input.plan.runId, "retry");
      scheduleRun(user, input.plan.runId);
      return json({ runId: input.plan.runId, status: "started" });
    }
    await prepareRunStart(user, input.runId, input.action);
    scheduleRun(user, input.runId);
    return json({ runId: input.runId, status: "started" });
  } catch (error) {
    return fail(error);
  }
}
