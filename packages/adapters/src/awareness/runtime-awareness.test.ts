import { describe, expect, it } from "vitest";
import type { RuntimeModel } from "./index.js";
import {
  botLiveState,
  calibrationOf,
  forecastRuntime,
  formatRuntimeModel,
  simulateChange,
} from "./index.js";

function model(overrides: Partial<RuntimeModel> = {}): RuntimeModel {
  return {
    at: new Date("2026-12-06T12:00:00Z"),
    bots: [
      {
        name: "الرئيس",
        role: "chief",
        team: null,
        state: "ready",
        lastSeenMinutes: 4,
        runningMinutes: null,
        runs: 12,
        failed: 1,
        successRate: 11 / 12,
        note: null,
      },
    ],
    teams: [{ name: "فريق-البحث", lead: "قائد-البحث", workers: 1, running: 0 }],
    queues: {
      ticketsOpen: 0,
      oldestTicketMinutes: null,
      runsRunning: 0,
      oldestRunMinutes: null,
      requestsPending: 0,
      oldestRequestMinutes: null,
    },
    cost: { todayUsd: 0.4, capUsd: 2, runsToday: 20, projectedDayUsd: 0.8 },
    tools: [],
    relations: [],
    unobserved: [],
    ...overrides,
  };
}

describe("the live state of a bot", () => {
  it("reads a running run as running, and a long one as stuck", () => {
    expect(botLiveState({ runningMinutes: 3, lastSeenMinutes: null })).toBe("running");
    expect(botLiveState({ runningMinutes: 46, lastSeenMinutes: null })).toBe("stuck");
  });

  it("never calls a bot that has not appeared fine", () => {
    expect(botLiveState({ runningMinutes: null, lastSeenMinutes: null })).toBe("unobserved");
    expect(botLiveState({ runningMinutes: null, lastSeenMinutes: 2000 })).toBe("unobserved");
    expect(botLiveState({ runningMinutes: null, lastSeenMinutes: 5 })).toBe("ready");
  });
});

describe("the live block", () => {
  it("says what is unobserved instead of leaving it out", () => {
    const text = formatRuntimeModel(
      model({ unobserved: ["tool record (no completed tool events in 24h)"] }),
    );
    expect(text).toContain("Unobserved: tool record");
    expect(text).toContain("الرئيس (chief): ready");
  });
});

describe("forecast: what the numbers point to", () => {
  it("warns about a queue that is not draining, with the wait", () => {
    const warnings = forecastRuntime(
      model({
        queues: {
          ticketsOpen: 3,
          oldestTicketMinutes: 400,
          runsRunning: 0,
          oldestRunMinutes: null,
          requestsPending: 0,
          oldestRequestMinutes: null,
        },
      }),
    );
    expect(warnings[0]).toMatchObject({ kind: "queue" });
    expect(warnings[0]?.claim).toContain("400m");
  });

  it("warns about cost before the cap is hit, and says the overshoot", () => {
    const warnings = forecastRuntime(
      model({ cost: { todayUsd: 1.5, capUsd: 2, runsToday: 30, projectedDayUsd: 3 } }),
    );
    expect(warnings.find((w) => w.kind === "cost")?.claim).toContain("$1.0000 over");
  });

  it("calls a bot that fails half its runs a collapse risk, not a lazy bot", () => {
    const warnings = forecastRuntime(
      model({
        bots: [
          {
            name: "عامل-1",
            role: "worker",
            team: "فريق-البحث",
            state: "ready",
            lastSeenMinutes: 10,
            runningMinutes: null,
            runs: 6,
            failed: 4,
            successRate: 2 / 6,
            note: "failing 4 of 6 runs",
          },
        ],
      }),
    );
    expect(warnings.find((w) => w.kind === "bot_collapse")?.claim).toContain("4 of 6 runs");
  });

  it("says nothing when the numbers are quiet", () => {
    expect(forecastRuntime(model())).toEqual([]);
  });
});

describe("simulation: try the change before ordering it", () => {
  it("shows the cost of a new team and warns when it breaks the cap", () => {
    const simulation = simulateChange(model(), { kind: "add_team", name: "فريق-ثالث", bots: 2 });
    const cost = simulation.effects.find((effect) => effect.unit === "usd");
    expect(cost?.before).toBe(0.4);
    expect(cost?.after).toBeCloseTo(0.44, 2);
    expect(simulation.assumptions[0]).toContain("average bot");
  });

  it("refuses to guess when there is no run cost to go on", () => {
    const simulation = simulateChange(
      model({ cost: { todayUsd: 0, capUsd: null, runsToday: 0, projectedDayUsd: null } }),
      { kind: "add_bot", team: null },
    );
    expect(simulation.effects.find((effect) => effect.unit === "usd")?.after).toBeNull();
    expect(simulation.warnings.join(" ")).toContain("unknown");
  });

  it("counts tool contention per bot and repeats an existing failure rate", () => {
    const simulation = simulateChange(
      model({
        tools: [{ name: "read_page", calls: 40, failed: 12, successRate: 0.7, avgMs: 900 }],
      }),
      { kind: "share_tool", tool: "read_page", bots: 3 },
    );
    expect(simulation.effects[0]).toMatchObject({ before: 40, after: 160, unit: "calls/24h" });
    expect(simulation.warnings.join(" ")).toContain("30% of calls");
  });

  it("says unknown for a tool the record does not cover", () => {
    const simulation = simulateChange(model(), { kind: "share_tool", tool: "never_used", bots: 1 });
    expect(simulation.effects[0]).toMatchObject({ before: null, after: null });
    expect(simulation.warnings.join(" ")).toContain("unknown");
  });
});

describe("learning from its own changes", () => {
  it("has no opinion before any prediction is closed", () => {
    expect(calibrationOf([{ predicted: "[10]", actual: null, tolerance: 0.25 }]).verdict).toBe(
      "no_history",
    );
  });

  it("keeps the model's weight when the error is inside the tolerance", () => {
    const calibration = calibrationOf([{ predicted: "[100]", actual: "[110]", tolerance: 0.25 }]);
    expect(calibration).toMatchObject({ samples: 1, verdict: "trusted" });
    expect(calibration.meanError).toBeCloseTo(0.0909, 3);
  });

  it("lowers confidence when the model was wrong, and says to fall back", () => {
    const calibration = calibrationOf([{ predicted: "[100]", actual: "[400]", tolerance: 0.25 }]);
    expect(calibration.verdict).toBe("wrong");
    expect(calibration.adjust).toContain("lower this model's confidence");
  });
});
