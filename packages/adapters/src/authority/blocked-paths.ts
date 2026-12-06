/**
 * A goal is not "impossible" because one path failed. The chief may go back to the owner only
 * after it has tried distinct paths, each with its recorded error, and stopped finding new ones.
 * These are pure rules so the claim can be checked without trusting the caller's summary.
 */

export type PathAttempt = {
  path: string;
  error: string;
  at: Date;
};

export type PathLedger = {
  goal: string;
  attempts: PathAttempt[];
  distinctPaths: number;
  lastAttemptAt: Date | null;
};

export const MIN_ATTEMPTS_BEFORE_IMPOSSIBLE = 3;
export const MIN_QUIET_HOURS_BEFORE_IMPOSSIBLE = 1;

export function pathLedger(goal: string, attempts: PathAttempt[]): PathLedger {
  const distinct = new Set(attempts.map((attempt) => attempt.path.trim().toLowerCase()));
  const last = attempts.reduce<Date | null>(
    (latest, attempt) => (!latest || attempt.at > latest ? attempt.at : latest),
    null,
  );
  return {
    goal,
    attempts,
    distinctPaths: distinct.size,
    lastAttemptAt: last,
  };
}

export type ImpossibleVerdict = {
  impossible: boolean;
  missing: string[];
};

/**
 * True only when every path in the ledger failed with a real error, at least three distinct
 * paths were tried, and no new path was tried in the last hour (so the chief stopped because it
 * ran out of paths, not because it got bored).
 */
export function provenImpossible(
  ledger: PathLedger,
  input: { now: Date; minPaths?: number; quietHours?: number },
): ImpossibleVerdict {
  const minPaths = input.minPaths ?? MIN_ATTEMPTS_BEFORE_IMPOSSIBLE;
  const quietHours = input.quietHours ?? MIN_QUIET_HOURS_BEFORE_IMPOSSIBLE;
  const missing: string[] = [];
  const failed = ledger.attempts.filter((attempt) => attempt.error.trim());
  if (ledger.distinctPaths < minPaths)
    missing.push(
      `only ${ledger.distinctPaths} distinct path(s) tried, ${minPaths} needed (each with its recorded error)`,
    );
  if (failed.length < minPaths)
    missing.push("some attempts carry no recorded error, so they prove nothing");
  if (!ledger.lastAttemptAt) missing.push("no attempt is recorded at all");
  else {
    const quietMs = input.now.getTime() - ledger.lastAttemptAt.getTime();
    if (quietMs < quietHours * 3_600_000)
      missing.push(
        `the last attempt was ${Math.max(0, Math.round(quietMs / 60_000))}m ago, and ${quietHours * 60}m of no new path is needed before calling it impossible`,
      );
  }
  return { impossible: missing.length === 0, missing };
}

export function formatLedger(ledger: PathLedger, verdict: ImpossibleVerdict): string {
  const lines = ledger.attempts.map(
    (attempt) => `- ${attempt.path}: ${attempt.error} (${attempt.at.toISOString()})`,
  );
  return [
    `<path_ledger goal="${ledger.goal}">`,
    `Paths tried: ${ledger.distinctPaths}.`,
    ...lines,
    verdict.impossible
      ? "Verdict: proven impossible on the recorded paths. The owner may be asked."
      : `Verdict: not impossible yet. Missing: ${verdict.missing.join("; ")}.`,
    "</path_ledger>",
  ].join("\n");
}
