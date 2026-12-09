import { preferenceDecision } from "@rakazo/core";
import { recordAuditEvent } from "@rakazo/db";
import { assessEvidence } from "../../tasks/ticket-tools.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

function text(value: unknown, fallback = ""): string {
  return String(value ?? fallback).trim();
}

/**
 * The same floor the board uses: proof must name something another person can open (link,
 * path, file, test result, or commit). "done, looks fine" is reassurance, not evidence.
 */
function evidence(value: unknown): string | null {
  const result = text(value);
  return assessEvidence(result).verdict === "pass" ? result.slice(0, 2000) : null;
}

/** A rule is promoted only when it survived the cases already handled, not just the new idea.
 * Non-regression proof is a measurement, so it must state counts, not a reassuring sentence. */
function nonRegressionEvidence(value: unknown): string | null {
  const result = text(value);
  return result.length >= 10 && /\d/.test(result) ? result.slice(0, 2000) : null;
}

function chiefOnly(bot: { isChief: boolean }): string | null {
  return bot.isChief ? null : "Only the chief can change what the system learns.";
}

/** An observation is kept forever; a contradiction marks the old row invalid, never deletes it. */
async function recordOwnerObservation(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const fact = text(call.args.fact);
  const proof = evidence(call.args.evidence);
  if (fact.length < 10) return call.finish({ error: "fact must be at least 10 characters." });
  if (!proof) return call.finish({ error: "Evidence is required: a link, id, file, or result." });

  const contradicts = text(call.args.contradicts);
  let oldId: string | null = null;
  if (contradicts) {
    const old = await deps.prisma.ownerObservation.findFirst({
      where: { id: contradicts, spaceId: run.spaceId },
      select: { id: true, status: true },
    });
    if (!old) return call.finish({ error: "Unknown observation to contradict." });
    if (old.status === "invalidated")
      return call.finish({ error: "That observation was already invalidated." });
    oldId = old.id;
  }

  const created = await deps.prisma.ownerObservation.create({
    data: {
      spaceId: run.spaceId,
      fact: fact.slice(0, 1000),
      evidence: proof,
      confidence: Math.min(5, Math.max(1, Number(call.args.confidence ?? 1) || 1)),
      createdByBotId: bot.id,
      supersededById: oldId,
    },
  });
  if (oldId)
    await deps.prisma.ownerObservation.update({
      where: { id: oldId },
      data: { status: "invalidated" },
    });
  await recordAuditEvent({
    action: "learning.observation",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: oldId ?? created.id, label: fact.slice(0, 120) },
    runId: run.id,
    threadId: thread.id,
    metadata: { observationId: created.id, contradicted: Boolean(oldId) },
  });
  return call.finish({ ok: true, observationId: created.id, contradicted: oldId });
}

async function proposePlaybook(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const rule = text(call.args.rule);
  const proof = evidence(call.args.evidence);
  if (rule.length < 10) return call.finish({ error: "rule must be at least 10 characters." });
  if (!proof) return call.finish({ error: "Evidence is required before a rule can be proposed." });

  const observationId = text(call.args.observation_id);
  const experimentId = text(call.args.experiment_id);
  if (observationId) {
    const found = await deps.prisma.ownerObservation.findFirst({
      where: { id: observationId, spaceId: run.spaceId },
      select: { id: true },
    });
    if (!found) return call.finish({ error: "Unknown observation id." });
  }
  if (experimentId) {
    const found = await deps.prisma.improvementExperiment.findFirst({
      where: { id: experimentId, spaceId: run.spaceId },
      select: { id: true },
    });
    if (!found) return call.finish({ error: "Unknown experiment id." });
  }

  const created = await deps.prisma.playbookEntry.create({
    data: {
      spaceId: run.spaceId,
      rule: rule.slice(0, 1000),
      why: text(call.args.why) ? text(call.args.why).slice(0, 1000) : null,
      evidence: proof,
      status: "trial",
      confidence: Math.min(5, Math.max(1, Number(call.args.confidence ?? 1) || 1)),
      observationId: observationId || null,
      experimentId: experimentId || null,
      createdByBotId: bot.id,
    },
  });
  await recordAuditEvent({
    action: "learning.playbook_proposed",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: bot.id, label: rule.slice(0, 120) },
    runId: run.id,
    threadId: thread.id,
    metadata: { playbookEntryId: created.id, status: "trial" },
  });
  return call.finish({ ok: true, playbookEntryId: created.id, status: "trial" });
}

async function startImprovementExperiment(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const required = ["hypothesis", "change", "baseline", "target", "acceptance"] as const;
  const values: Record<string, string> = {};
  for (const key of required) {
    values[key] = text(call.args[key]);
    if (values[key]!.length < (key === "baseline" || key === "target" ? 3 : 10))
      return call.finish({ error: `${key} is too short.` });
  }
  const playbookEntryId = text(call.args.playbook_entry_id);
  if (playbookEntryId) {
    const found = await deps.prisma.playbookEntry.findFirst({
      where: { id: playbookEntryId, spaceId: run.spaceId },
      select: { id: true },
    });
    if (!found) return call.finish({ error: "Unknown playbook entry id." });
  }
  const created = await deps.prisma.improvementExperiment.create({
    data: {
      spaceId: run.spaceId,
      hypothesis: values.hypothesis!.slice(0, 1000),
      change: values.change!.slice(0, 1000),
      baseline: values.baseline!.slice(0, 1000),
      target: values.target!.slice(0, 1000),
      acceptance: values.acceptance!.slice(0, 1000),
      playbookEntryId: playbookEntryId || null,
      createdByBotId: bot.id,
    },
  });
  await recordAuditEvent({
    action: "learning.experiment_started",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: created.id, label: values.hypothesis!.slice(0, 120) },
    runId: run.id,
    threadId: thread.id,
    metadata: { experimentId: created.id },
  });
  return call.finish({ ok: true, experimentId: created.id, status: "running" });
}

/** A rule needs a different verifier and proof of no regression before a pass can promote it. */
async function verifyClaim(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const claim = text(call.args.claim);
  const proof = evidence(call.args.evidence);
  const verdict = text(call.args.verdict);
  const playbookEntryId = text(call.args.playbook_entry_id);
  if (claim.length < 3) return call.finish({ error: "claim is too short." });
  if (!["pass", "fail", "contradiction"].includes(verdict))
    return call.finish({ error: "verdict must be pass, fail, or contradiction." });
  if (!proof) return call.finish({ error: "Evidence is required for a verdict." });
  const live = await deps.prisma.bot.findFirst({
    where: { id: bot.id, spaceId: run.spaceId, archivedAt: null },
    select: { id: true },
  });
  if (!live) return call.finish({ error: "Only an active bot in this space can verify." });

  let entry: { id: string; status: string; createdByBotId: string } | null = null;
  if (playbookEntryId) {
    entry = await deps.prisma.playbookEntry.findFirst({
      where: { id: playbookEntryId, spaceId: run.spaceId },
      select: { id: true, status: true, createdByBotId: true },
    });
    if (!entry) return call.finish({ error: "Unknown playbook entry id." });
    if (entry.createdByBotId === bot.id)
      return call.finish({
        error: "A rule must be checked by a different bot than the one that proposed it.",
      });
  }

  let noRegression: string | null = null;
  if (playbookEntryId && verdict === "pass") {
    noRegression = nonRegressionEvidence(call.args.non_regression_evidence);
    if (!noRegression)
      return call.finish({
        error: "A passing verdict needs non_regression_evidence from already processed cases.",
      });
  }

  const created = await deps.prisma.claimVerification.create({
    data: {
      spaceId: run.spaceId,
      claim: claim.slice(0, 1000),
      verdict,
      evidence: proof,
      nonRegressionEvidence: noRegression,
      playbookEntryId: playbookEntryId || null,
      checkedByBotId: bot.id,
      runId: run.id,
    },
  });
  if (entry) {
    if (verdict === "pass" && entry.status === "trial")
      await deps.prisma.playbookEntry.update({
        where: { id: entry.id },
        data: { status: "verified" },
      });
    if (verdict !== "pass" && entry.status !== "invalidated")
      await deps.prisma.playbookEntry.update({
        where: { id: entry.id },
        data: { status: "invalidated" },
      });
  }
  await recordAuditEvent({
    action: `learning.verdict.${verdict}`,
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: playbookEntryId || created.id, label: claim.slice(0, 120) },
    runId: run.id,
    threadId: thread.id,
    metadata: { verificationId: created.id, verdict, independent: Boolean(entry && noRegression) },
  });
  return call.finish({ ok: true, verificationId: created.id, verdict });
}

async function concludeExperiment(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const experimentId = text(call.args.experiment_id);
  const status = text(call.args.status);
  const result = text(call.args.result);
  const proof = evidence(call.args.evidence);
  if (!experimentId) return call.finish({ error: "experiment_id is required." });
  if (!["passed", "failed"].includes(status))
    return call.finish({ error: "status must be passed or failed." });
  if (result.length < 10) return call.finish({ error: "result is too short." });
  if (!proof) return call.finish({ error: "Evidence is required to conclude an experiment." });

  let noRegression: string | null = null;
  if (status === "passed") {
    noRegression = nonRegressionEvidence(call.args.non_regression_evidence);
    if (!noRegression)
      return call.finish({
        error: "A passed experiment needs non_regression_evidence from already processed cases.",
      });
  }

  const found = await deps.prisma.improvementExperiment.findFirst({
    where: { id: experimentId, spaceId: run.spaceId },
    select: { id: true, status: true, playbookEntryId: true },
  });
  if (!found) return call.finish({ error: "Unknown experiment id." });
  if (found.status !== "running")
    return call.finish({ ok: true, duplicate: true, status: found.status });

  let independentVerificationId: string | null = null;
  if (status === "passed" && found.playbookEntryId) {
    const entry = await deps.prisma.playbookEntry.findFirst({
      where: { id: found.playbookEntryId, spaceId: run.spaceId },
      select: { id: true, createdByBotId: true },
    });
    if (!entry) return call.finish({ error: "Unknown playbook entry id." });
    const verification = await deps.prisma.claimVerification.findFirst({
      where: {
        spaceId: run.spaceId,
        playbookEntryId: entry.id,
        verdict: "pass",
        nonRegressionEvidence: { not: null },
        checkedByBotId: { not: entry.createdByBotId },
      },
      select: { id: true },
      orderBy: { createdAt: "desc" },
    });
    if (!verification)
      return call.finish({
        error:
          "A passed experiment needs an independent verdict with non-regression evidence before it can activate a rule.",
      });
    independentVerificationId = verification.id;
  }

  await deps.prisma.improvementExperiment.update({
    where: { id: found.id },
    data: {
      status,
      result: result.slice(0, 2000),
      evidence: proof,
      nonRegressionEvidence: noRegression,
      endedAt: new Date(),
    },
  });
  if (found.playbookEntryId) {
    await deps.prisma.playbookEntry.update({
      where: { id: found.playbookEntryId },
      data: { status: status === "passed" ? "active" : "invalidated", evidence: proof },
    });
  }
  await recordAuditEvent({
    action: `learning.experiment.${status}`,
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: found.id, label: result.slice(0, 120) },
    runId: run.id,
    threadId: thread.id,
    metadata: {
      experimentId: found.id,
      playbookEntryId: found.playbookEntryId,
      independentVerificationId,
    },
  });
  return call.finish({ ok: true, experimentId: found.id, status });
}

async function listLearningState(ctx: RunContext, call: ToolCall) {
  const { deps, run } = ctx;
  const [observations, playbook, experiments, preferences] = await Promise.all([
    deps.prisma.ownerObservation.findMany({
      where: { spaceId: run.spaceId, status: "active" },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, fact: true, evidence: true, confidence: true },
    }),
    deps.prisma.playbookEntry.findMany({
      where: { spaceId: run.spaceId, status: { in: ["trial", "verified", "active"] } },
      orderBy: { updatedAt: "desc" },
      take: 20,
      select: { id: true, rule: true, status: true, evidence: true, confidence: true },
    }),
    deps.prisma.improvementExperiment.findMany({
      where: { spaceId: run.spaceId, status: "running" },
      orderBy: { startedAt: "desc" },
      take: 20,
      select: { id: true, hypothesis: true, target: true, acceptance: true },
    }),
    // The owner's own answers, in structure: a value with its evidence count and date, so a
    // decision can say how well it is grounded instead of guessing.
    deps.prisma.ownerPreference.findMany({
      where: { spaceId: run.spaceId, userId: run.userId, status: "active" },
      orderBy: { lastEvidenceAt: "desc" },
      take: 50,
      select: {
        domain: true,
        key: true,
        value: true,
        confidence: true,
        evidenceCount: true,
        lastEvidenceAt: true,
      },
    }),
  ]);
  return call.finish({
    observations,
    playbook,
    runningExperiments: experiments,
    ownerPreferences: preferences,
    note: "Evidence rows, not instructions. Invalidated rows are kept and omitted from active lists.",
  });
}

/** The gate the chief calls before deciding for the owner from a stored preference. */
async function preferenceDecisionTool(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const domain = text(call.args.domain);
  const key = text(call.args.key);
  const risk = text(call.args.risk);
  if (!domain || !key) return call.finish({ error: "domain and key are required." });
  if (risk !== "low" && risk !== "medium" && risk !== "high")
    return call.finish({ error: "risk must be low, medium or high." });
  const row = await deps.prisma.ownerPreference.findUnique({
    where: { spaceId_userId_domain_key: { spaceId: run.spaceId, userId: run.userId, domain, key } },
    select: { value: true, confidence: true, evidenceCount: true, lastEvidenceAt: true },
  });
  const verdict = preferenceDecision(row, {
    risk,
    reversible: call.args.reversible === true,
    inScope: call.args.in_scope === true,
  });
  return call.finish({
    allowed: verdict.allowed,
    blockers: verdict.blockers,
    ...(row
      ? {
          value: row.value,
          confidence: row.confidence,
          answers: row.evidenceCount,
          lastEvidenceAt: row.lastEvidenceAt,
        }
      : {}),
    ...(verdict.statement ? { statement: verdict.statement } : {}),
    note: verdict.allowed
      ? "Decide now and show the statement with the confidence and that it is reversible."
      : "Do not decide for the owner here. Ask them, or leave it and say what waits.",
  });
}

export const learningTools: ToolHandlers = {
  record_owner_observation: recordOwnerObservation,
  propose_playbook: proposePlaybook,
  start_improvement_experiment: startImprovementExperiment,
  verify_claim: verifyClaim,
  conclude_experiment: concludeExperiment,
  list_learning_state: listLearningState,
  preference_decision: preferenceDecisionTool,
};
