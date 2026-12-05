/**
 * The chief's one decision per proposal package: accept, reject, or ask for another lab round.
 *
 * The chief decides facts it was given, so this module gives it no way to make one up. A decision
 * carries a package hash and nothing else that could move a number: the numbers, the method and
 * the evidence hash are the lab's and the package's, and a field that looks like an edit is
 * refused rather than ignored. A package nobody decided before its deadline is not approved by
 * silence: it expires and the work stops, which is the safe direction.
 *
 * Two refusals keep the loop honest: a bot cannot decide a package it proposed, and a chief cannot
 * accept a package whose lab section does not match the hash sealed beside the team.
 */
import { recordAuditEvent } from "@rakazo/db";
import { labSectionHash } from "./lab-section.js";

export const LAB_DECISIONS = ["accept", "reject", "another_round"] as const;
export type LabDecision = (typeof LAB_DECISIONS)[number];

export function isLabDecision(value: unknown): value is LabDecision {
  return typeof value === "string" && (LAB_DECISIONS as readonly string[]).includes(value);
}

/** The only fields a decision may carry. */
const DECISION_FIELDS = new Set([
  "package_hash",
  "packageHash",
  "decision",
  "reason",
  "missing_evidence",
  "missingEvidence",
]);

/**
 * A decision is a judgement on a package, not a way to change it. Anything outside the allowed
 * fields is refused by name, so an attempt to pass a score, a number or a new hash is visible.
 */
export function decisionArgsError(args: Record<string, unknown>): string | undefined {
  const extra = Object.keys(args).filter((key) => !DECISION_FIELDS.has(key));
  if (!extra.length) return undefined;
  return `A decision takes no other field (${extra.join(", ")}). Numbers, the method and the evidence hash belong to the package and the lab; the chief accepts or refuses them as they are. Nothing was decided.`;
}

export type LabPackageRow = {
  id: string;
  spaceId: string;
  teamId: string;
  packageHash: string;
  labHash: string;
  proposedByBotId: string | null;
  status: string;
  decidedByBotId: string | null;
  decisionReason: string | null;
  missingEvidence: string | null;
  expiresAt: Date | null;
  decidedAt: Date | null;
  createdAt: Date;
};

export type LabDecisionDeps = {
  prisma: {
    labPackage: {
      findUnique: (input: {
        where: { spaceId_packageHash: { spaceId: string; packageHash: string } };
      }) => Promise<LabPackageRow | null>;
      create: (input: { data: Record<string, unknown> }) => Promise<LabPackageRow>;
      update: (input: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => Promise<LabPackageRow>;
    };
    team?: {
      findUnique: (input: { where: { id: string } }) => Promise<{ labHash: string | null } | null>;
    };
  };
};

export type DecideResult =
  | { error: string }
  | {
      ok: true;
      packageId: string;
      status: LabDecision | "expired";
      packageHash: string;
      note: string;
      safeStop?: true;
    };

/** File a package once. The same package filed twice is the same row, not a second decision. */
export async function submitLabPackage(
  deps: LabDecisionDeps,
  input: {
    spaceId: string;
    teamId: string;
    packageHash: string;
    labHash: string;
    proposedByBotId?: string | null;
    expiresAt?: Date | null;
  },
): Promise<{ ok: true; packageId: string; alreadyFiled: boolean } | { error: string }> {
  if (!/^[0-9a-f]{64}$/.test(input.packageHash))
    return { error: "packageHash must be the package's sha256." };
  if (!/^[0-9a-f]{64}$/.test(input.labHash))
    return { error: "labHash must be the sealed lab's sha256." };
  const existing = await deps.prisma.labPackage.findUnique({
    where: { spaceId_packageHash: { spaceId: input.spaceId, packageHash: input.packageHash } },
  });
  if (existing) return { ok: true, packageId: existing.id, alreadyFiled: true };
  const created = await deps.prisma.labPackage.create({
    data: {
      spaceId: input.spaceId,
      teamId: input.teamId,
      packageHash: input.packageHash,
      labHash: input.labHash,
      proposedByBotId: input.proposedByBotId ?? null,
      expiresAt: input.expiresAt ?? null,
    },
  });
  return { ok: true, packageId: created.id, alreadyFiled: false };
}

/**
 * The chief decides one package. Every refusal here is a rule the paste asked for, in the order
 * they matter: who may decide, what the package is, whether it is still open, whether the chief
 * proposed it, and what the decision must carry.
 */
export async function decideLabPackage(
  deps: LabDecisionDeps,
  input: {
    spaceId: string;
    packageHash: string;
    actor: { id: string; isChief: boolean };
    decision: string;
    reason?: string;
    missingEvidence?: string;
    /** Injected in tests and for a replayed decision. */
    now?: Date;
    /** The lab block as the package carried it, checked against the sealed hash. */
    lab?: unknown;
    runId?: string | null;
    threadId?: string | null;
  },
): Promise<DecideResult> {
  if (!input.actor.isChief)
    return { error: "Only the chief decides a package. A team lead sends it up and waits." };
  if (!isLabDecision(input.decision))
    return {
      error: `decision must be one of ${LAB_DECISIONS.join(", ")}. Nothing was decided.`,
    };

  const row = await deps.prisma.labPackage.findUnique({
    where: { spaceId_packageHash: { spaceId: input.spaceId, packageHash: input.packageHash } },
  });
  if (!row) return { error: "No package with that hash was filed in this space." };
  if (row.status !== "pending")
    return {
      error: `That package is already ${row.status}. A package is decided once; a new version needs a new hash.`,
    };

  const now = input.now ?? new Date();
  if (row.expiresAt && now.getTime() > row.expiresAt.getTime()) {
    const expired = await deps.prisma.labPackage.update({
      where: { id: row.id },
      data: { status: "expired", decidedByBotId: input.actor.id, decidedAt: now },
    });
    await recordAuditEvent({
      action: "lab.package.expired",
      actor: { type: "bot", id: input.actor.id, label: "chief" },
      spaceId: input.spaceId,
      target: { type: "lab_package", id: row.id },
      runId: input.runId ?? null,
      threadId: input.threadId ?? null,
      outcome: "failure",
      metadata: { packageHash: row.packageHash, note: "no decision before the deadline" },
    });
    return {
      ok: true,
      packageId: expired.id,
      status: "expired",
      packageHash: row.packageHash,
      safeStop: true,
      note: "No decision came before the deadline, so the package expired and the work stopped. Nothing was approved; a new package needs a new hash.",
    };
  }

  if (row.proposedByBotId && row.proposedByBotId === input.actor.id)
    return {
      error:
        "The chief cannot decide a package it proposed. Another reviewer decides it, or the owner does.",
    };

  // The lab must still be the one that was sealed beside the team.
  let storedLabHash: string | null = null;
  if (deps.prisma.team) {
    const team = await deps.prisma.team.findUnique({ where: { id: row.teamId } });
    storedLabHash = team?.labHash ?? null;
  }
  if (storedLabHash && storedLabHash !== row.labHash)
    return {
      error:
        "That package names a lab that is not the team's sealed lab. The package is refused whole; nothing was decided.",
    };
  if (input.lab !== undefined && labSectionHash(input.lab) !== row.labHash)
    return {
      error:
        "The lab section in this package does not match the sealed hash. The package is refused whole; nothing was decided.",
    };

  const reason = input.reason?.trim();
  const missingEvidence = input.missingEvidence?.trim();
  if (input.decision === "accept" && !reason)
    return {
      error:
        "An acceptance names what it was accepted on: the package hash and the lab result. Nothing was decided.",
    };
  if (input.decision !== "accept" && !reason)
    return { error: "A refusal records its reason. Nothing was decided." };
  if (input.decision === "another_round" && !missingEvidence)
    return {
      error: "Another round names the evidence that is missing. Nothing was decided.",
    };

  const updated = await deps.prisma.labPackage.update({
    where: { id: row.id },
    data: {
      status: input.decision,
      decidedByBotId: input.actor.id,
      decisionReason: reason,
      missingEvidence: missingEvidence ?? null,
      decidedAt: now,
    },
  });
  await recordAuditEvent({
    action: `lab.package.${input.decision}`,
    actor: { type: "bot", id: input.actor.id, label: "chief" },
    spaceId: input.spaceId,
    target: { type: "lab_package", id: row.id },
    runId: input.runId ?? null,
    threadId: input.threadId ?? null,
    outcome: "success",
    metadata: {
      packageHash: row.packageHash,
      labHash: row.labHash,
      teamId: row.teamId,
      frozen: input.decision === "accept" ? "yes" : "no",
    },
  });
  return {
    ok: true,
    packageId: updated.id,
    status: input.decision,
    packageHash: row.packageHash,
    note:
      input.decision === "accept"
        ? "Accepted and frozen under this hash. Any change needs a new package with a new hash."
        : input.decision === "reject"
          ? "Refused, with the reason recorded."
          : "Another lab round requested for the missing evidence.",
  };
}
