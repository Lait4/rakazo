import { describe, expect, it, vi } from "vitest";
import {
  advanceCampaign,
  openSearchCampaign,
  recordLeadResult,
} from "./search-campaign.js";

function stub() {
  const create = vi.fn(async (args: unknown) => ({
    id: "campaign-1",
    goal: "what the owner owns",
    status: "open",
    stoppedReason: null,
    wave: 0,
    budgetProbes: 12,
    budgetTokens: 200_000,
    spentProbes: 0,
    spentTokens: 0,
    emptyWaves: 0,
    ...(args as { data?: object }).data,
  }));
  const createMany = vi.fn(async (_args: unknown) => ({ count: 1 }));
  const updateCampaign = vi.fn(async (_args: unknown) => ({
    id: "campaign-1",
    status: "open",
    stoppedReason: null,
    wave: 1,
    budgetProbes: 12,
    budgetTokens: 200_000,
    spentProbes: 1,
    spentTokens: 0,
    emptyWaves: 1,
  }));
  const updateLead = vi.fn(async (_args: unknown) => ({
    id: "lead-1",
    status: "empty",
    target: "vat records",
  }));
  return {
    searchCampaign: { create, update: updateCampaign },
    searchLead: { createMany, update: updateLead },
    create,
    createMany,
    updateCampaign,
    updateLead,
  };
}

const scope = { spaceId: "space-1", userId: "user-1", botId: "bot-1" };

describe("openSearchCampaign", () => {
  it("clamps the budget and keeps the inference behind each lead", async () => {
    const tx = stub();
    await openSearchCampaign(tx as never, {
      ...scope,
      goal: "  what the owner owns ",
      budgetProbes: 9_999,
      leads: [
        { source: "web", target: "vat number", why: "owner mentioned tax", priority: 9, cost: 0 },
      ],
    });
    expect(tx.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ goal: "what the owner owns", budgetProbes: 40 }),
      }),
    );
    expect(tx.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          source: "web",
          target: "vat number",
          why: "owner mentioned tax",
          priority: 3,
          cost: 1,
        }),
      ],
    });
  });

  it("is silent when the table is missing", async () => {
    expect(await openSearchCampaign({} as never, { ...scope, goal: "x" })).toBeNull();
  });
});

describe("recordLeadResult", () => {
  it("pays for the probe and counts a run of empties", async () => {
    const tx = stub();
    const written = await recordLeadResult(tx as never, {
      campaignId: "campaign-1",
      leadId: "lead-1",
      status: "empty",
      probes: 2,
      now: new Date("2026-12-11T00:00:00Z"),
    });
    expect(written?.lead.status).toBe("empty");
    expect(tx.updateCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          spentProbes: { increment: 2 },
          emptyWaves: { increment: 1 },
        }),
      }),
    );
  });

  it("resets the run of empties on a find", async () => {
    const tx = stub();
    await recordLeadResult(tx as never, {
      campaignId: "campaign-1",
      leadId: "lead-1",
      status: "found",
    });
    expect(tx.updateCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ emptyWaves: 0 }) }),
    );
  });
});

describe("advanceCampaign", () => {
  it("closes with the reason the planner gave", async () => {
    const tx = stub();
    await advanceCampaign(tx as never, "campaign-1", { close: "budget-probes" });
    expect(tx.updateCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "done", stoppedReason: "budget-probes" }),
      }),
    );
  });
});
