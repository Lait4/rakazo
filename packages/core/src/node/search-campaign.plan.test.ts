import { describe, expect, it } from "vitest";
import {
  estimateRemainingMs,
  MAX_WAVE_SIZE,
  planWave,
  type CampaignState,
  type Lead,
} from "./search-campaign.plan.js";

const open: CampaignState = {
  status: "open",
  wave: 0,
  budgetProbes: 6,
  spentProbes: 0,
  budgetTokens: 100_000,
  spentTokens: 0,
};

function lead(id: string, priority: number, cost = 1): Lead {
  return { id, source: "web", target: `t-${id}`, priority, cost, status: "new" };
}

describe("planWave", () => {
  it("takes the highest priority first, and never more than a small wave", () => {
    const plan = planWave(open, [lead("a", 1), lead("b", 3), lead("c", 2), lead("d", 3)]);
    expect(plan.leads.map((l) => l.id)).toEqual(["b", "d", "c"]);
    expect(plan.leads.length).toBe(MAX_WAVE_SIZE);
    expect(plan.wave).toBe(1);
    expect(plan.stop).toBeUndefined();
  });

  it("stops when the probe budget is spent", () => {
    const plan = planWave({ ...open, spentProbes: 6 }, [lead("a", 3)]);
    expect(plan.stop).toBe("budget-probes");
    expect(plan.leads).toEqual([]);
  });

  it("stops when the token budget is spent", () => {
    const plan = planWave({ ...open, spentTokens: 100_000 }, [lead("a", 3)]);
    expect(plan.stop).toBe("budget-tokens");
  });

  it("never starts a lead it cannot afford", () => {
    const plan = planWave({ ...open, spentProbes: 5 }, [lead("a", 3, 3)]);
    expect(plan.stop).toBe("budget-probes");
    expect(plan.leads).toEqual([]);
  });

  it("stops when nothing is left to look at", () => {
    const plan = planWave(open, []);
    expect(plan.stop).toBe("no-leads");
  });

  it("closes the patch after a run of empty probes", () => {
    const plan = planWave(open, [lead("a", 3)], { consecutiveEmptyWaves: 4 });
    expect(plan.stop).toBe("yield-below-cost");
  });

  it("does nothing once the campaign is closed", () => {
    const plan = planWave({ ...open, status: "done" }, [lead("a", 3)]);
    expect(plan.stop).toBe("closed");
  });
});

describe("estimateRemainingMs", () => {
  it("answers from observed durations, not from a promise", () => {
    expect(estimateRemainingMs({ ...open, spentProbes: 2 }, [2_000, 4_000])).toBe(12_000);
  });

  it("says nothing when there is no history", () => {
    expect(estimateRemainingMs(open, [])).toBeNull();
  });

  it("is zero once closed or spent", () => {
    expect(estimateRemainingMs({ ...open, status: "done" }, [1])).toBe(0);
    expect(estimateRemainingMs({ ...open, spentProbes: 6 }, [1])).toBe(0);
  });
});
