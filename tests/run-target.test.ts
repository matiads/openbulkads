import { test } from "node:test";
import assert from "node:assert/strict";
import { runTarget } from "../lib/run-target";

const base = { campaign: "900000000000008", adset: "900000000000003" };

test("a new-campaign run points at the copied campaign and adset, not the model it copied", () => {
  const jobs = [
    { kind: "template", state: { stage: "done", campaignId: "900000000000009", copiedSets: [{ id: "900000000000010", name: "Sample Shirt" }] } },
    { kind: "ad", state: { stage: "done", adId: "900000000000011" } },
  ];
  assert.deepEqual(runTarget({ ...base, placement: "campaign" }, jobs), { campaignId: "900000000000009", adsetId: "900000000000010" });
});

test("a new-adset run keeps the selected campaign and points at the copied adset", () => {
  const jobs = [{ kind: "adset-copy", state: { stage: "done", adsetId: "555" } }];
  assert.deepEqual(runTarget({ ...base, placement: "adset" }, jobs), { campaignId: base.campaign, adsetId: "555" });
});

test("an existing-structure run and a run whose structure is not created yet fall back to the plan", () => {
  assert.deepEqual(runTarget({ ...base, placement: "ads" }, [{ kind: "ad", state: { stage: "prepare" } }]), { campaignId: base.campaign, adsetId: base.adset });
  assert.deepEqual(runTarget({ ...base, placement: "campaign" }, [{ kind: "template", state: { stage: "copy_campaign" } }]), { campaignId: base.campaign, adsetId: base.adset });
});

test("a campaign built from scratch points at the created campaign and its first adset", () => {
  const jobs = [{ kind: "campaign", state: { stage: "done", campaignId: "900", createdSets: [{ id: "901" }, { id: "902" }] } }];
  assert.deepEqual(runTarget(undefined, jobs), { campaignId: "900", adsetId: "901" });
});
