import { describe, expect, it } from "vitest";
import type { RouteBot } from "./message-hierarchy.js";
import { botMessageRoute, hierarchyMode, routeVerdict } from "./message-hierarchy.js";

const chief: RouteBot = { id: "chief", isChief: true, isTeamLead: false, teamId: null };
const leadA: RouteBot = { id: "lead-a", isChief: false, isTeamLead: true, teamId: "team-a" };
const workerA: RouteBot = { id: "worker-a", isChief: false, isTeamLead: false, teamId: "team-a" };
const workerA2: RouteBot = { id: "worker-a2", isChief: false, isTeamLead: false, teamId: "team-a" };
const leadB: RouteBot = { id: "lead-b", isChief: false, isTeamLead: true, teamId: "team-b" };
const workerB: RouteBot = { id: "worker-b", isChief: false, isTeamLead: false, teamId: "team-b" };
const loner: RouteBot = { id: "loner", isChief: false, isTeamLead: false, teamId: null };

describe("botMessageRoute", () => {
  it("lets a worker speak inside its own team and to its own lead", () => {
    expect(botMessageRoute(workerA, leadA)).toEqual({ allowed: true });
    expect(botMessageRoute(workerA, workerA2)).toEqual({ allowed: true });
    expect(botMessageRoute(leadA, workerA)).toEqual({ allowed: true });
  });

  it("sends a worker up through its lead, never straight to the chief", () => {
    const decision = botMessageRoute(workerA, chief);
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.code).toBe("worker_to_chief");
    expect(decision.reason).toContain("request_to_lead");
  });

  it("keeps a team's business off another team", () => {
    expect(botMessageRoute(workerA, workerB)).toMatchObject({
      allowed: false,
      code: "worker_to_other_team",
    });
    expect(botMessageRoute(workerA, leadB)).toMatchObject({
      allowed: false,
      code: "worker_to_other_team",
    });
    expect(botMessageRoute(leadA, leadB)).toMatchObject({ allowed: false, code: "lead_to_lead" });
    expect(botMessageRoute(leadA, workerB)).toMatchObject({
      allowed: false,
      code: "lead_to_other_team",
    });
  });

  it("lets the chief address leads only, not workers", () => {
    expect(botMessageRoute(chief, leadA)).toEqual({ allowed: true });
    const decision = botMessageRoute(chief, workerA);
    expect(decision).toMatchObject({ allowed: false, code: "chief_to_worker" });
    if (decision.allowed) return;
    expect(decision.reason).toContain("assign_work");
  });

  it("gives a bot with no team the chief as its only address", () => {
    expect(botMessageRoute(loner, chief)).toEqual({ allowed: true });
    expect(botMessageRoute(loner, workerA)).toMatchObject({
      allowed: false,
      code: "unassigned_to_other",
    });
  });

  it("refuses a bot messaging itself and a second chief", () => {
    expect(botMessageRoute(workerA, workerA)).toMatchObject({ allowed: false, code: "self" });
    expect(botMessageRoute(chief, { ...chief, id: "chief-2" })).toMatchObject({
      allowed: false,
      code: "chief_to_chief",
    });
  });
});

describe("routeVerdict", () => {
  it("delivers everything when the rule is off, the stock behavior", () => {
    expect(routeVerdict(workerA, chief, "off")).toEqual({ allowed: true, blocked: false });
  });

  it("records without stopping in audit mode", () => {
    expect(routeVerdict(workerA, chief, "audit")).toMatchObject({
      allowed: false,
      blocked: false,
      code: "worker_to_chief",
    });
  });

  it("stops the message in enforce mode", () => {
    expect(routeVerdict(workerA, chief, "enforce")).toMatchObject({
      allowed: false,
      blocked: true,
      code: "worker_to_chief",
    });
  });
});

describe("hierarchyMode", () => {
  it("defaults to enforce, and only an explicit off opens the chain", () => {
    expect(hierarchyMode({ RAKAZO_HIERARCHY_MODE: "enforce" })).toBe("enforce");
    expect(hierarchyMode({ RAKAZO_HIERARCHY_MODE: "AUDIT" })).toBe("audit");
    expect(hierarchyMode({ RAKAZO_HIERARCHY_MODE: "off" })).toBe("off");
    expect(hierarchyMode({ RAKAZO_HIERARCHY_MODE: "strict" })).toBe("enforce");
    expect(hierarchyMode({})).toBe("enforce");
  });
});
