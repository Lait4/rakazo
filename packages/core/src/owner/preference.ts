/**
 * The owner's calibrated twin, as a gate rather than a feeling: a stored preference can decide
 * for the owner only while four conditions hold together. Any one of them failing sends the
 * decision back to the owner. The gate is code so a confident-sounding prompt cannot widen it.
 */

/** The confidence at which repeated answers are strong enough to decide without asking. */
export const PREFERENCE_ACT_CONFIDENCE = 3;

/**
 * The confidence at which the record itself answers a repeated question, whatever the chief
 * labelled it. Asking the owner a fourth time for the same answer is not caution, it is amnesia;
 * the one exception the gate keeps is a question the owner asked to be asked (explicit) or one
 * that changes his standing rules (owner_category).
 */
export const PREFERENCE_KNOWN_CONFIDENCE = 4;

/** A preference older than this is a memory, not current evidence. */
export const PREFERENCE_FRESH_DAYS = 180;

export type OwnerPreferenceRow = {
  value: string;
  confidence: number;
  evidenceCount: number;
  lastEvidenceAt: Date;
};

export type PreferenceAction = {
  /** The decision's risk if the twin is wrong. */
  risk: "low" | "medium" | "high";
  /** Whether the owner can undo it without loss. */
  reversible: boolean;
  /** Whether the decision is inside the preference's own domain. */
  inScope: boolean;
};

export type PreferenceDecision = {
  allowed: boolean;
  /** Every condition that failed, in the order they are checked; empty when allowed. */
  blockers: string[];
  /** What the chief must say when it decides: the value, confidence and reversibility. */
  statement?: string;
};

/** Why a preference cannot decide: thin evidence, stale evidence, or an act it must not cover. */
export function preferenceDecision(
  row: OwnerPreferenceRow | null,
  action: PreferenceAction,
  now = Date.now(),
): PreferenceDecision {
  if (!row) return { allowed: false, blockers: ["no_evidence"] };
  const blockers: string[] = [];
  if (row.confidence < PREFERENCE_ACT_CONFIDENCE) blockers.push("confidence_below_3");
  const ageDays = (now - row.lastEvidenceAt.getTime()) / (24 * 60 * 60 * 1000);
  if (ageDays > PREFERENCE_FRESH_DAYS) blockers.push("evidence_stale");
  if (action.risk !== "low") blockers.push("risk_not_low");
  if (!action.reversible) blockers.push("irreversible");
  if (!action.inScope) blockers.push("outside_domain");
  if (blockers.length > 0) return { allowed: false, blockers };
  return {
    allowed: true,
    blockers: [],
    statement:
      `I decided "${row.value}" at confidence ${row.confidence}/5, from ` +
      `${row.evidenceCount} answer(s) of yours; it is reversible — correct me if I am wrong.`,
  };
}

/** The card action that says "this is not a question for me" instead of answering it. */
export const OWNER_QUESTION_WRONG_ANSWER_ID = "owner-question-wrong";
