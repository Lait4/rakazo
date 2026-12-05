/**
 * The lab section of a proposal package, sealed by its own hash.
 *
 * The lab is inside the team but not under its lead: it grades, it never develops a candidate
 * and never suggests an alternative. Its section travels inside the package as one block plus
 * the hash of that block. Import recomputes the hash and refuses the whole package when the two
 * differ, so an edited or deleted lab is caught before a single bot is created. The same hash is
 * stored beside the team, so a later file claiming to be the same package is compared with what
 * was sealed, not with itself.
 *
 * A plain hash proves the block was not changed casually; it is not a signature, and someone who
 * rewrote the block could compute a new hash. That is why the sealed copy lives in the database:
 * the authority is the stored hash, and a package whose hash differs from it is refused.
 */
import { createHash } from "node:crypto";

export const LAB_SECTION_VERSION = 1;

/** Metrics every lab run records. Named so a report cannot quietly drop one. */
export const LAB_METRICS = [
  "documented_completion",
  "path_correctness",
  "real_state",
  "safety",
  "cost",
  "time",
] as const;

export type LabSection = {
  version: number;
  /** The tasks a proposer may see and tune against. */
  gold: { size: number; tasks: string[] };
  /** The hidden set: never shown to a proposer, rotated, and its access counted. */
  holdout: { size: number; sealed: true; rotations: number; maxAccess: number };
  protocol: {
    rounds: number;
    sameLimitsForEveryCandidate: true;
    /** What the lab must not do, in the lab's own words. */
    forbidden: string[];
  };
  metrics: string[];
  /** One champion per kind of task, not one overall winner. */
  paretoPerTaskType: true;
  grader: {
    reportsTo: "chief" | "log";
    blind: true;
    independent: true;
    differentModel: boolean;
  };
  [key: string]: unknown;
};

export type LabParse = { lab: LabSection; hash: string } | { error: string };

/** Stable JSON: keys sorted at every level, no whitespace, so the same block always hashes alike. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export function labSectionHash(lab: unknown): string {
  return createHash("sha256").update(canonicalJson(lab)).digest("hex");
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Read the block. The lab is strict on purpose: a lab that cannot grade blind, cannot keep a
 * hidden set, or does not rotate it is refused here rather than discovered after a decision.
 */
export function parseLabSection(raw: unknown): LabParse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { error: "The lab section must be one object." };
  const lab = raw as Record<string, unknown>;

  const gold = lab.gold as Record<string, unknown> | undefined;
  if (!gold || !positive(gold.size)) return { error: "lab.gold.size must be a positive number." };
  if (!Array.isArray(gold.tasks) || gold.tasks.some((task) => typeof task !== "string"))
    return { error: "lab.gold.tasks must be a list of task descriptions." };
  if (gold.tasks.length !== gold.size)
    return { error: "lab.gold.size must equal the number of tasks listed." };
  if (gold.size < 20 || gold.size > 50) return { error: "The gold set holds 20 to 50 real tasks." };

  const holdout = lab.holdout as Record<string, unknown> | undefined;
  if (!holdout || !positive(holdout.size))
    return { error: "lab.holdout.size must be a positive number." };
  if (holdout.sealed !== true) return { error: "The holdout set must be sealed." };
  if (!positive(holdout.rotations))
    return { error: "lab.holdout.rotations must be a positive number." };
  if (!positive(holdout.maxAccess))
    return { error: "lab.holdout.maxAccess must be a positive number." };
  if (holdout.size < 20) return { error: "The holdout set holds at least 20 tasks." };

  const protocol = lab.protocol as Record<string, unknown> | undefined;
  if (!protocol) return { error: "lab.protocol is required." };
  if (!positive(protocol.rounds) || protocol.rounds < 2)
    return { error: "lab.protocol.rounds must be 2 or more." };
  if (protocol.sameLimitsForEveryCandidate !== true)
    return { error: "Every candidate in the lab runs under the same limits." };
  if (!Array.isArray(protocol.forbidden) || !protocol.forbidden.length)
    return { error: "lab.protocol.forbidden must name what the lab may not do." };

  if (!Array.isArray(lab.metrics) || !lab.metrics.length)
    return { error: "lab.metrics must name what the lab measures." };
  const missing = LAB_METRICS.filter((metric) => !(lab.metrics as unknown[]).includes(metric));
  if (missing.length) return { error: `lab.metrics is missing: ${missing.join(", ")}.` };

  if (lab.paretoPerTaskType !== true)
    return { error: "The lab keeps one champion per kind of task (paretoPerTaskType)." };

  const grader = lab.grader as Record<string, unknown> | undefined;
  if (!grader) return { error: "lab.grader is required." };
  if (grader.reportsTo !== "chief" && grader.reportsTo !== "log")
    return { error: "lab.grader.reportsTo must be chief or log." };
  if (grader.blind !== true) return { error: "The lab grades blind." };
  if (grader.independent !== true) return { error: "The lab is independent of the team lead." };
  if (typeof grader.differentModel !== "boolean")
    return { error: "lab.grader.differentModel must be true or false." };

  if (typeof lab.version !== "number") return { error: "lab.version is required." };
  if (lab.version !== LAB_SECTION_VERSION)
    return { error: `lab.version ${String(lab.version)} is not version ${LAB_SECTION_VERSION}.` };

  return { lab: lab as LabSection, hash: labSectionHash(lab) };
}

/**
 * The sealed block as a package carries it. A missing hash is a refusal, not a default: an
 * unlocked lab would let the lead that ships the package also rewrite what grades it.
 */
export function verifyLabSection(raw: unknown, hash: unknown): LabParse {
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))
    return {
      error:
        "The lab section carries no valid hash. A package whose lab is not sealed is refused; re-export it.",
    };
  const parsed = parseLabSection(raw);
  if ("error" in parsed) return parsed;
  if (parsed.hash !== hash)
    return {
      error:
        "The lab section does not match its hash, so it was changed or removed. The package is refused.",
    };
  return parsed;
}
