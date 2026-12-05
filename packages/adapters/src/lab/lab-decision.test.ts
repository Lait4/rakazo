import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LabPackageRow } from "./lab-decision.js";
import { decideLabPackage, decisionArgsError, submitLabPackage } from "./lab-decision.js";
import { labSectionHash } from "./lab-section.js";

const audit = vi.hoisted(() => ({ recordAuditEvent: vi.fn(async () => undefined) }));
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/db")>()),
  recordAuditEvent: audit.recordAuditEvent,
}));

const PKG = "a".repeat(64);
const LAB_HASH = "b".repeat(64);

const lab = {
  version: 1,
  gold: { size: 20, tasks: Array.from({ length: 20 }, (_, i) => `t${i}`) },
  holdout: { size: 20, sealed: true, rotations: 2, maxAccess: 2 },
  protocol: { rounds: 2, sameLimitsForEveryCandidate: true, forbidden: ["develop"] },
  metrics: ["documented_completion", "path_correctness", "real_state", "safety", "cost", "time"],
  paretoPerTaskType: true,
  grader: { reportsTo: "chief", blind: true, independent: true, differentModel: true },
};

function row(overrides: Partial<LabPackageRow> = {}): LabPackageRow {
  return {
    id: "pkg-1",
    spaceId: "space-1",
    teamId: "team-1",
    packageHash: PKG,
    labHash: LAB_HASH,
    proposedByBotId: "lead-1",
    status: "pending",
    decidedByBotId: null,
    decisionReason: null,
    missingEvidence: null,
    expiresAt: null,
    decidedAt: null,
    createdAt: new Date("2027-01-01T00:00:00Z"),
    ...overrides,
  };
}

function deps(current: LabPackageRow | null, teamLabHash: string | null = LAB_HASH) {
  return {
    prisma: {
      labPackage: {
        findUnique: vi.fn(async () => current),
        create: vi.fn(
          async ({ data }: { data: Record<string, unknown> }) =>
            ({
              ...row(),
              ...data,
            }) as LabPackageRow,
        ),
        update: vi.fn(
          async ({ data }: { data: Record<string, unknown> }) =>
            ({
              ...(current ?? row()),
              ...data,
            }) as LabPackageRow,
        ),
      },
      team: { findUnique: vi.fn(async () => ({ labHash: teamLabHash })) },
    },
  };
}

const chief = { id: "chief-1", isChief: true };
const lead = { id: "lead-1", isChief: false };

beforeEach(() => vi.clearAllMocks());

describe("the chief decides a package", () => {
  it("accepts a package by its hash and freezes it", async () => {
    const store = deps(row());
    const result = await decideLabPackage(store, {
      spaceId: "space-1",
      packageHash: PKG,
      actor: chief,
      decision: "accept",
      reason: "lab: 18/20 gold, 12/20 holdout, safety clean",
    });
    expect(result).toMatchObject({ ok: true, status: "accept" });
    expect(store.prisma.labPackage.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "accept" }) }),
    );
    expect(audit.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "lab.package.accept", outcome: "success" }),
    );
  });

  it("refuses a lead that tries to decide", async () => {
    const result = await decideLabPackage(deps(row()), {
      spaceId: "space-1",
      packageHash: PKG,
      actor: lead,
      decision: "accept",
      reason: "looks good",
    });
    expect(result).toEqual({
      error: "Only the chief decides a package. A team lead sends it up and waits.",
    });
  });

  it("refuses a chief deciding its own proposal", async () => {
    const result = await decideLabPackage(deps(row({ proposedByBotId: chief.id })), {
      spaceId: "space-1",
      packageHash: PKG,
      actor: chief,
      decision: "accept",
      reason: "my own work",
    });
    expect(result).toEqual({
      error:
        "The chief cannot decide a package it proposed. Another reviewer decides it, or the owner does.",
    });
  });

  it("does not approve by silence: a package past its deadline expires and stops", async () => {
    const store = deps(row({ expiresAt: new Date("2027-01-02T00:00:00Z") }));
    const result = await decideLabPackage(store, {
      spaceId: "space-1",
      packageHash: PKG,
      actor: chief,
      decision: "accept",
      reason: "late",
      now: new Date("2027-01-03T00:00:00Z"),
    });
    expect(result).toMatchObject({ ok: true, status: "expired", safeStop: true });
    expect(audit.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "lab.package.expired", outcome: "failure" }),
    );
  });

  it("refuses a package whose lab is not the team's sealed lab", async () => {
    const store = deps(row(), "c".repeat(64));
    const result = await decideLabPackage(store, {
      spaceId: "space-1",
      packageHash: PKG,
      actor: chief,
      decision: "accept",
      reason: "ok",
    });
    expect(result).toMatchObject({
      error: expect.stringContaining("not the team's sealed lab"),
    });
  });

  it("refuses a lab block that does not match the sealed hash", async () => {
    const result = await decideLabPackage(deps(row()), {
      spaceId: "space-1",
      packageHash: PKG,
      actor: chief,
      decision: "accept",
      reason: "ok",
      lab: { ...lab, protocol: { ...lab.protocol, rounds: 9 } },
    });
    expect(result).toMatchObject({
      error: expect.stringContaining("does not match the sealed hash"),
    });
  });

  it("requires a reason, and a named gap for another round", async () => {
    expect(
      await decideLabPackage(deps(row()), {
        spaceId: "space-1",
        packageHash: PKG,
        actor: chief,
        decision: "accept",
      }),
    ).toMatchObject({ error: expect.stringContaining("An acceptance names") });
    expect(
      await decideLabPackage(deps(row()), {
        spaceId: "space-1",
        packageHash: PKG,
        actor: chief,
        decision: "another_round",
        reason: "not yet",
      }),
    ).toMatchObject({ error: expect.stringContaining("names the evidence") });
  });

  it("decides a package once", async () => {
    const result = await decideLabPackage(deps(row({ status: "accept" })), {
      spaceId: "space-1",
      packageHash: PKG,
      actor: chief,
      decision: "reject",
      reason: "changed my mind",
    });
    expect(result).toMatchObject({ error: expect.stringContaining("already accept") });
  });

  it("refuses an unknown package", async () => {
    const result = await decideLabPackage(deps(null), {
      spaceId: "space-1",
      packageHash: PKG,
      actor: chief,
      decision: "accept",
      reason: "ok",
    });
    expect(result).toEqual({ error: "No package with that hash was filed in this space." });
  });
});

describe("a decision carries no numbers", () => {
  it("refuses any field outside the decision's own", () => {
    expect(decisionArgsError({ package_hash: PKG, decision: "accept", score: 9 })).toContain(
      "score",
    );
    expect(
      decisionArgsError({ package_hash: PKG, decision: "accept", evidence_hash: "x" }),
    ).toContain("evidence_hash");
    expect(
      decisionArgsError({ package_hash: PKG, decision: "accept", reason: "ok" }),
    ).toBeUndefined();
  });
});

describe("filing a package", () => {
  it("files once and reports the same row the second time", async () => {
    const store = deps(null);
    const first = await submitLabPackage(store, {
      spaceId: "space-1",
      teamId: "team-1",
      packageHash: PKG,
      labHash: LAB_HASH,
      proposedByBotId: "lead-1",
    });
    expect(first).toMatchObject({ ok: true, alreadyFiled: false });
    const again = await submitLabPackage(deps(row()), {
      spaceId: "space-1",
      teamId: "team-1",
      packageHash: PKG,
      labHash: LAB_HASH,
    });
    expect(again).toMatchObject({ ok: true, alreadyFiled: true });
  });

  it("refuses a hash that is not one", async () => {
    expect(
      await submitLabPackage(deps(null), {
        spaceId: "space-1",
        teamId: "team-1",
        packageHash: "nope",
        labHash: LAB_HASH,
      }),
    ).toMatchObject({ error: expect.stringContaining("sha256") });
  });
});

describe("the sealed lab used above", () => {
  it("hashes stably", () => {
    expect(labSectionHash(lab)).toBe(labSectionHash(JSON.parse(JSON.stringify(lab))));
  });
});
