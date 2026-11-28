import { describe, expect, it, vi } from "vitest";
import { budgetVerdict, checkAgentBudget, readAgentBudgetCaps } from "./agent-budget.js";

describe("agent budget", () => {
  it("treats an unset or invalid cap as no ceiling", () => {
    expect(readAgentBudgetCaps({})).toEqual({ runUsd: Infinity, botUsd: Infinity });
    expect(readAgentBudgetCaps({ RAKAZO_AGENT_RUN_USD: "abc" }).runUsd).toBe(Infinity);
    expect(readAgentBudgetCaps({ RAKAZO_AGENT_BOT_USD: "1.5" }).botUsd).toBe(1.5);
  });

  it("refuses spend above a ceiling", () => {
    expect(
      budgetVerdict(
        { runUsd: 1, botUsd: 2 },
        { runUsd: 1.0001, botUsd: 0.5 },
      ),
    ).toHaveProperty("error");
    expect(budgetVerdict({ runUsd: 1, botUsd: 2 }, { runUsd: 1, botUsd: 0.5 })).toEqual({});
  });

  it("does not query usage when no ceiling is set", async () => {
    vi.stubEnv("RAKAZO_AGENT_RUN_USD", "");
    vi.stubEnv("RAKAZO_AGENT_BOT_USD", "");
    const aggregate = vi.fn();
    await expect(checkAgentBudget({ usageRecord: { aggregate } } as never, {})).resolves.toEqual({});
    expect(aggregate).not.toHaveBeenCalled();
  });

  it("reads today's spend before allowing delegation", async () => {
    vi.stubEnv("RAKAZO_AGENT_RUN_USD", "1");
    vi.stubEnv("RAKAZO_AGENT_BOT_USD", "");
    const aggregate = vi.fn(async () => ({ _sum: { costUsd: 2 } }));
    const verdict = await checkAgentBudget(
      { usageRecord: { aggregate } } as never,
      { runId: "run-1", botId: "bot-1", now: new Date("2026-01-02T00:00:00Z") },
    );
    expect(verdict).toHaveProperty("error");
    expect(aggregate).toHaveBeenCalledWith({
      where: {
        runId: "run-1",
        createdAt: { gte: new Date("2026-01-01T00:00:00Z") },
      },
      _sum: { costUsd: true },
    });
  });
});
