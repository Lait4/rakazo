import { recordAuditEvent } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { learningTools } from "./run-tools-learning.js";

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/db")>()),
  recordAuditEvent: vi.fn(async () => undefined),
}));

type Row = Record<string, unknown>;

function learningCtx(
  overrides: {
    bot?: Row;
    observation?: Row | null;
    playbook?: Row | null;
    experiment?: Row | null;
    verification?: Row | null;
    preference?: Row | null;
  } = {},
) {
  const ownerObservation = {
    findFirst: vi.fn(async () => overrides.observation ?? null),
    create: vi.fn(async (value: { data: Row }) => ({ id: "obs-new", ...value.data })),
    update: vi.fn(async () => undefined),
    count: vi.fn(async () => 0),
  };
  const playbookEntry = {
    findFirst: vi.fn(async () => overrides.playbook ?? null),
    create: vi.fn(async (value: { data: Row }) => ({ id: "play-new", ...value.data })),
    update: vi.fn(async () => undefined),
    findMany: vi.fn(async () => []),
    count: vi.fn(async () => 0),
  };
  const improvementExperiment = {
    findFirst: vi.fn(async () => overrides.experiment ?? null),
    create: vi.fn(async (value: { data: Row }) => ({ id: "exp-new", ...value.data })),
    update: vi.fn(async () => undefined),
    findMany: vi.fn(async () => []),
  };
  const claimVerification = {
    create: vi.fn(async (value: { data: Row }) => ({ id: "ver-new", ...value.data })),
    findFirst: vi.fn(async () => overrides.verification ?? null),
  };
  const bot = {
    findFirst: vi.fn(async () => ({ id: overrides.bot?.id ?? "chief-1" })),
  };
  const ownerPreference = {
    findUnique: vi.fn(async () => overrides.preference ?? null),
    findMany: vi.fn(async () => []),
  };
  const ctx = {
    deps: {
      prisma: {
        ownerObservation,
        playbookEntry,
        improvementExperiment,
        claimVerification,
        ownerPreference,
        bot,
      },
    },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
    bot: {
      id: "chief-1",
      name: "Chief",
      isChief: overrides.bot?.isChief ?? true,
    },
    thread: { id: "thread-1" },
  };
  const call = (tool: string, args: Row) =>
    learningTools[tool]!(
      ctx as never,
      {
        name: tool,
        args,
        effectKey: "effect-1",
        bypassApproval: false,
        finish: async (result: unknown) => result,
        persistEffectResult: async () => true,
      } as never,
    );
  return {
    call,
    ownerObservation,
    playbookEntry,
    improvementExperiment,
    claimVerification,
    ownerPreference,
  };
}

describe("preference_decision (owner's calibrated twin)", () => {
  it("allows a low-risk, reversible, in-domain decision and names the confidence", async () => {
    const { call, ownerPreference } = learningCtx({
      preference: {
        value: "rakazo.sa",
        confidence: 4,
        evidenceCount: 3,
        lastEvidenceAt: new Date(),
      },
    });
    const result = (await call("preference_decision", {
      domain: "brand",
      key: "domain",
      risk: "low",
      reversible: true,
      in_scope: true,
    })) as { allowed: boolean; statement?: string };
    expect(result.allowed).toBe(true);
    expect(result.statement).toContain("confidence 4/5");
    expect(ownerPreference.findUnique).toHaveBeenCalledWith({
      where: {
        spaceId_userId_domain_key: {
          spaceId: "space-1",
          userId: "user-1",
          domain: "brand",
          key: "domain",
        },
      },
      select: {
        value: true,
        confidence: true,
        evidenceCount: true,
        lastEvidenceAt: true,
      },
    });
  });

  it("refuses a risky or irreversible act even with a confident preference", async () => {
    const { call } = learningCtx({
      preference: {
        value: "rakazo.sa",
        confidence: 5,
        evidenceCount: 9,
        lastEvidenceAt: new Date(),
      },
    });
    const result = (await call("preference_decision", {
      domain: "brand",
      key: "domain",
      risk: "high",
      reversible: false,
      in_scope: true,
    })) as { allowed: boolean; blockers: string[] };
    expect(result.allowed).toBe(false);
    expect(result.blockers).toEqual(["risk_not_low", "irreversible"]);
  });

  it("refuses when the owner was never asked", async () => {
    const { call } = learningCtx();
    await expect(
      call("preference_decision", {
        domain: "brand",
        key: "domain",
        risk: "low",
        reversible: true,
        in_scope: true,
      }),
    ).resolves.toMatchObject({ allowed: false, blockers: ["no_evidence"] });
  });
});

describe("learning loop (0032)", () => {
  beforeEach(() => {
    vi.mocked(recordAuditEvent).mockClear();
  });

  it("a contradiction invalidates the old observation instead of deleting it", async () => {
    const { call, ownerObservation } = learningCtx({
      observation: { id: "obs-old", status: "active" },
    });
    await expect(
      call("record_owner_observation", {
        fact: "the owner prefers one checked source per claim.",
        evidence: "message:cmx_old https://example.com/logs/run-12.txt",
        contradicts: "obs-old",
      }),
    ).resolves.toEqual({ ok: true, observationId: "obs-new", contradicted: "obs-old" });
    expect(ownerObservation.update).toHaveBeenCalledWith({
      where: { id: "obs-old" },
      data: { status: "invalidated" },
    });
  });

  it("a playbook rule starts as a trial", async () => {
    const { call, playbookEntry } = learningCtx();
    await expect(
      call("propose_playbook", {
        rule: "Answer with one checked source and name what is unknown.",
        why: "It reduces follow-up questions.",
        evidence: "message:cmx_example https://example.com/logs/run-13.txt",
      }),
    ).resolves.toEqual({ ok: true, playbookEntryId: "play-new", status: "trial" });
    expect(playbookEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: "trial",
        evidence: "message:cmx_example https://example.com/logs/run-13.txt",
      }),
    });
  });

  it("a passing verdict verifies a trial rule with non-regression evidence", async () => {
    const { call, playbookEntry, claimVerification } = learningCtx({
      playbook: { id: "play-1", status: "trial", createdByBotId: "worker-1" },
    });
    await expect(
      call("verify_claim", {
        claim: "The rule reduced follow-up questions.",
        verdict: "pass",
        evidence: "run:run-99 https://example.com/logs/run-99.log",
        playbook_entry_id: "play-1",
        non_regression_evidence: "20 cases: 17 correct before, 17 correct after",
      }),
    ).resolves.toEqual({ ok: true, verificationId: "ver-new", verdict: "pass" });
    expect(claimVerification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        nonRegressionEvidence: "20 cases: 17 correct before, 17 correct after",
      }),
    });
    expect(playbookEntry.update).toHaveBeenCalledWith({
      where: { id: "play-1" },
      data: { status: "verified" },
    });
  });

  it("refuses a passing verdict without non-regression evidence", async () => {
    const { call, playbookEntry } = learningCtx({
      playbook: { id: "play-1", status: "trial", createdByBotId: "worker-1" },
    });
    await expect(
      call("verify_claim", {
        claim: "The rule reduced follow-up questions.",
        verdict: "pass",
        evidence: "run:run-99 https://example.com/logs/run-99.log",
        playbook_entry_id: "play-1",
      }),
    ).resolves.toEqual({
      error: "A passing verdict needs non_regression_evidence from already processed cases.",
    });
    expect(playbookEntry.update).not.toHaveBeenCalled();
  });

  it("refuses a rule checked by its own proposer", async () => {
    const { call, playbookEntry } = learningCtx({
      playbook: { id: "play-1", status: "trial", createdByBotId: "chief-1" },
    });
    await expect(
      call("verify_claim", {
        claim: "The rule reduced follow-up questions.",
        verdict: "pass",
        evidence: "run:run-99 https://example.com/logs/run-99.log",
        playbook_entry_id: "play-1",
        non_regression_evidence: "20 cases: 17 correct before and after",
      }),
    ).resolves.toEqual({
      error: "A rule must be checked by a different bot than the one that proposed it.",
    });
    expect(playbookEntry.update).not.toHaveBeenCalled();
  });

  it("a contradiction invalidates a rule and keeps the verdict", async () => {
    const { call, playbookEntry } = learningCtx({
      playbook: { id: "play-1", status: "active" },
    });
    await expect(
      call("verify_claim", {
        claim: "The rule still holds.",
        verdict: "contradiction",
        evidence: "message:cmx_new https://example.com/logs/run-14.txt",
        playbook_entry_id: "play-1",
      }),
    ).resolves.toEqual({ ok: true, verificationId: "ver-new", verdict: "contradiction" });
    expect(playbookEntry.update).toHaveBeenCalledWith({
      where: { id: "play-1" },
      data: { status: "invalidated" },
    });
  });

  it("a failed experiment invalidates its trial rule", async () => {
    const { call, playbookEntry, improvementExperiment } = learningCtx({
      experiment: { id: "exp-1", status: "running", playbookEntryId: "play-1" },
    });
    await expect(
      call("conclude_experiment", {
        experiment_id: "exp-1",
        status: "failed",
        result: "The new brief missed two required sources.",
        evidence: "run:run-100 https://example.com/logs/run-100.log",
      }),
    ).resolves.toEqual({ ok: true, experimentId: "exp-1", status: "failed" });
    expect(improvementExperiment.update).toHaveBeenCalledWith({
      where: { id: "exp-1" },
      data: expect.objectContaining({
        status: "failed",
        evidence: "run:run-100 https://example.com/logs/run-100.log",
      }),
    });
    expect(playbookEntry.update).toHaveBeenCalledWith({
      where: { id: "play-1" },
      data: expect.objectContaining({ status: "invalidated" }),
    });
  });

  it("a passed experiment activates a rule after independent non-regression verification", async () => {
    const { call, playbookEntry } = learningCtx({
      playbook: { id: "play-1", status: "trial", createdByBotId: "worker-1" },
      experiment: { id: "exp-1", status: "running", playbookEntryId: "play-1" },
      verification: { id: "ver-1" },
    });
    await expect(
      call("conclude_experiment", {
        experiment_id: "exp-1",
        status: "passed",
        result: "The new brief kept every required source.",
        evidence: "run:run-101 https://example.com/logs/run-101.log",
        non_regression_evidence: "30 cases: 24 correct before, 24 correct after",
      }),
    ).resolves.toEqual({ ok: true, experimentId: "exp-1", status: "passed" });
    expect(playbookEntry.update).toHaveBeenCalledWith({
      where: { id: "play-1" },
      data: expect.objectContaining({ status: "active" }),
    });
  });

  it("refuses a passed experiment without independent verification", async () => {
    const { call, playbookEntry } = learningCtx({
      playbook: { id: "play-1", status: "trial", createdByBotId: "worker-1" },
      experiment: { id: "exp-1", status: "running", playbookEntryId: "play-1" },
    });
    await expect(
      call("conclude_experiment", {
        experiment_id: "exp-1",
        status: "passed",
        result: "The new brief kept every required source.",
        evidence: "run:run-101 https://example.com/logs/run-101.log",
        non_regression_evidence: "30 cases: 24 correct before, 24 correct after",
      }),
    ).resolves.toEqual({
      error:
        "A passed experiment needs an independent verdict with non-regression evidence before it can activate a rule.",
    });
    expect(playbookEntry.update).not.toHaveBeenCalled();
  });

  it("refuses a verdict without evidence", async () => {
    const { call } = learningCtx();
    await expect(
      call("verify_claim", { claim: "It works", verdict: "pass", evidence: "no" }),
    ).resolves.toEqual({ error: "Evidence is required for a verdict." });
  });
});
