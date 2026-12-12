import { describe, expect, it } from "vitest";
import type { CompanyStateData } from "./company-state.prompt.js";
import { formatCompanyState, loadRuntimeBriefing } from "./company-state.prompt.js";

const NOW = new Date("2026-11-29T10:00:00.000Z");

const empty: CompanyStateData = {
  teams: [],
  bots: {
    total: 1,
    chiefs: 1,
    leads: 0,
    workers: 0,
    unassigned: 0,
    sharedComputer: 1,
    dedicatedComputer: 0,
  },
  tickets: { open: 0, byStatus: {}, urgent: 0, stale: 0, doneWithoutEvidence: 0 },
  pendingHires: 0,
  pendingRequests: [],
  failedRuns: [],
  spending: { limit: null, spent: null, period: null },
  agenda: { open: 0, due: 0, items: [] },
  learning: { observations: 0, activeRules: [], runningExperiments: [], invalidatedRules: 0 },
  work: {
    youCalls: 0,
    leadCalls: 0,
    workerCalls: 0,
    idleBots: [],
    idleOf: 0,
    assignedToYou: 0,
  },
};

describe("company state (0024)", () => {
  it("names the real structure and the work waiting on the chief", () => {
    const data: CompanyStateData = {
      ...empty,
      teams: [{ name: "Research", lead: "scout", members: 3, leadOpen: 0, membersWithTicket: 3 }],
      bots: {
        total: 5,
        chiefs: 1,
        leads: 1,
        workers: 3,
        unassigned: 0,
        sharedComputer: 4,
        dedicatedComputer: 1,
      },
      tickets: {
        open: 4,
        byStatus: { doing: 2, review: 2 },
        urgent: 1,
        stale: 1,
        doneWithoutEvidence: 2,
      },
      pendingHires: 1,
      pendingRequests: [{ kind: "budget", summary: "Need more tokens", from: "scout" }],
      failedRuns: [{ bot: "worker", error: "model timeout" }],
      spending: { limit: "$10.00", spent: "$4.00", period: "a month" },
      learning: {
        observations: 3,
        activeRules: ["Answer with one checked source"],
        runningExperiments: ["Shorter daily brief"],
        invalidatedRules: 1,
      },
    };
    const text = formatCompanyState(data, NOW);
    expect(text).toContain("<company_state>");
    expect(text).toContain("Research — lead: scout — 3 bots");
    expect(text).toContain("4 on the shared Team Computer, 1 on their own");
    expect(text).toContain("doing 2, review 2");
    expect(text).toContain("1 stale");
    expect(text).toContain("2 done without evidence");
    expect(text).toContain("[budget] Need more tokens (from scout)");
    expect(text).toContain("worker: model timeout");
    expect(text).toContain("$4.00 of $10.00");
    expect(text).toContain("3 active owner observations");
    expect(text).toContain("Answer with one checked source");
    expect(text).toContain("Running improvement experiments: Shorter daily brief");
    expect(text).toContain("1 invalidated rules kept as evidence");
    expect(text).toContain("</company_state>");
  });

  it("says plainly when there is no team or no exception", () => {
    const text = formatCompanyState(empty, NOW);
    expect(text).toContain("Teams: none yet.");
    expect(text).toContain("Failed runs in the last 24h: none recorded.");
    expect(text).not.toContain("undefined");
    expect(text).not.toContain("NaN");
  });
});

describe("loadRuntimeBriefing", () => {
  const bot = (name: string, team: string | null) => ({
    id: name,
    name,
    role: team ? "worker" : "chief",
    team,
    isChief: !team,
    isTeamLead: false,
    state: "ready" as const,
    runningMinutes: null,
    lastSeenMinutes: 12,
    runs: 3,
    failed: 0,
    successRate: 1,
    note: null,
  });
  const model = {
    at: NOW,
    bots: [bot("Chief", null), bot("Baker", "Bakery"), bot("Seller", "Shop")],
    teams: [],
    queues: {
      ticketsOpen: 1,
      oldestTicketMinutes: 30,
      runsRunning: 0,
      oldestRunMinutes: null,
      requestsPending: 0,
      oldestRequestMinutes: null,
    },
    cost: { todayUsd: 0.12, capUsd: 5, projectedDayUsd: 1.4 },
    tools: [],
    relations: [],
    unobserved: [],
  };
  const forecast = { alarms: [], items: [] };
  const deps = { load: async () => model as never, forecast: () => forecast as never };
  const base = {
    spaceId: "s",
    userId: "u",
    botId: "Chief",
    now: NOW,
    isChief: true,
    teamId: null,
  };

  it("gives the chief every bot and closes the block", async () => {
    const text = await loadRuntimeBriefing({} as never, base, deps);
    expect(text).toContain("<runtime_model>");
    expect(text).toContain("Baker (worker, Bakery)");
    expect(text).toContain("Seller (worker, Shop)");
    expect(text.trimEnd().endsWith("</runtime_model>") || text.includes("</runtime_model>")).toBe(
      true,
    );
  });

  it("shows a lead only its own team, found by name", async () => {
    const prisma = {
      team: { findUnique: async () => ({ name: "Bakery" }) },
    } as never;
    const text = await loadRuntimeBriefing(prisma, { ...base, isChief: false, teamId: "t1" }, deps);
    expect(text).toContain("Baker (worker, Bakery)");
    expect(text).not.toContain("Seller");
  });

  it("says Unobserved instead of reading a failed read as calm", async () => {
    const text = await loadRuntimeBriefing({} as never, base, {
      load: async () => {
        throw new Error("connection refused");
      },
    } as never);
    expect(text).toContain("Unobserved: the live state could not be read this turn");
    expect(text).toContain("do not assume it is calm");
    expect(text).toContain("connection refused");
  });
});
