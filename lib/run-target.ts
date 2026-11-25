type TargetPlan = { campaign?: string; adset?: string; placement?: string } | undefined;
type TargetJob = { kind: string; state?: { stage?: string; campaignId?: string; adsetId?: string; copiedSets?: { id: string }[]; createdSets?: { id: string }[] } };

// The campaign and adset a run wrote into. Structures a run created win over the plan,
// whose campaign/adset are the model it copied from (or the existing target for "ads").
export function runTarget(plan: TargetPlan, jobs: TargetJob[]): { campaignId?: string; adsetId?: string } {
  const created = jobs.find((job) => (job.kind === "template" || job.kind === "campaign") && job.state?.campaignId);
  const createdSet = jobs.map((job) => job.state?.copiedSets?.[0]?.id || job.state?.createdSets?.[0]?.id || (job.kind === "adset-copy" ? job.state?.adsetId : undefined)).find(Boolean);
  return { campaignId: created?.state?.campaignId || plan?.campaign, adsetId: createdSet || plan?.adset };
}
