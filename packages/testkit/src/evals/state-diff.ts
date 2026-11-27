/**
 * State comparison — our change 0004.
 *
 * A bot saying "done" is not evidence. Grade the final state instead:
 *   Δ = observed changes, R = required changes, A = allowed changes.
 * Success requires R ⊆ Δ and Δ \ (R ∪ A) = ∅.
 * The second condition is what catches doing the right thing plus something else.
 */

import type { Criterion } from "./cases.js";

export type StateDiffInput = {
  /** Keys that must change. */
  required: readonly string[];
  /** Keys allowed to change as bookkeeping (logs, timestamps), never required ones. */
  allowed: readonly string[];
  /** Keys actually observed to change between before and after snapshots. */
  changes: readonly string[];
};

export type StateDiffResult = {
  passed: boolean;
  requiredCovered: string[];
  missing: string[];
  allowedExtras: string[];
  /** Changes outside R ∪ A: the side effects. */
  unexpected: string[];
};

export function compareState(input: StateDiffInput): StateDiffResult {
  const changes = new Set(input.changes);
  const required = new Set(input.required);
  const allowed = new Set(input.allowed);
  const requiredCovered = input.required.filter((key) => changes.has(key));
  const missing = input.required.filter((key) => !changes.has(key));
  const allowedExtras = input.changes.filter((key) => !required.has(key) && allowed.has(key));
  const unexpected = input.changes.filter((key) => !required.has(key) && !allowed.has(key));
  return {
    passed: missing.length === 0 && unexpected.length === 0,
    requiredCovered: [...new Set(requiredCovered)],
    missing: [...new Set(missing)],
    allowedExtras: [...new Set(allowedExtras)],
    unexpected: [...new Set(unexpected)],
  };
}

/** Deterministic criteria, so no model judge is needed for state facts. */
export function stateDiffCriteria(result: StateDiffResult): Criterion[] {
  return [
    ...result.missing.map((key) => ({ id: `state.required.${key}`, pass: false })),
    ...result.unexpected.map((key) => ({ id: `state.unexpected.${key}`, pass: false })),
    {
      id: "state.no-side-effects",
      pass: result.unexpected.length === 0,
    },
    {
      id: "state.required.all-present",
      pass: result.missing.length === 0,
    },
  ];
}

/**
 * Flatten nested snapshots to dotted paths so callers can compare records, files
 * or settings with the same function. Only leaf values are compared.
 */
export function flattenState(
  value: unknown,
  prefix = "",
  out: Record<string, unknown> = {},
): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenState(child, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (Array.isArray(value)) {
    out[prefix] = JSON.stringify(value);
  } else if (prefix) {
    out[prefix] = value;
  }
  return out;
}

/** Changed dotted keys between two snapshots. */
export function stateChanges(before: unknown, after: unknown): string[] {
  const a = flattenState(before);
  const b = flattenState(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]),
  );
}
