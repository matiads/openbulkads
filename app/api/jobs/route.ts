import { repositories } from "@/lib/repositories";
import { owner, json, fail } from "@/lib/server";
import { createJob } from "@/lib/job-create";
import { advanceJob } from "@/lib/job-runner";
export async function GET(r: Request) {
  try {
    const user = await owner(r),
      results = await (await repositories()).jobs.list(user);
    return json({
      data: results.map((row) => ({
        ...row,
        state: JSON.parse(row.state),
        payload: JSON.parse(row.payload),
      })),
    });
  } catch (e) {
    return fail(e);
  }
}
export async function POST(r: Request) {
  try {
    const user = await owner(r, true);
    return json(await createJob(user, await r.json()));
  } catch (e) {
    return fail(e);
  }
}
export async function PATCH(r: Request) {
  try {
    const user = await owner(r, true);
    const { jobId, retryPreparation } = (await r.json()) as any;
    return json(await advanceJob(user, jobId, retryPreparation));
  } catch (e) {
    return fail(e);
  }
}
