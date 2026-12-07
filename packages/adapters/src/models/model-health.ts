import { normalizeRunError } from "@rakazo/core";
import type { ModelRoleChoice } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";

/**
 * Which models actually work, read from the runs that already happened.
 *
 * The record is the run itself: no health table, no probe job and no model call decides this.
 * A run that failed carries the provider's answer in `runs.error`, and `normalizeRunError`
 * already turns that into a kind. So a dead key is visible the moment it died, and it stays
 * visible after the process restarts.
 *
 * The policy is deterministic on purpose: the model must not be the thing that decides whether
 * its own provider is alive. A refused key is dead at once; a rate limit cools; a model that
 * keeps producing unusable output is avoided for a while. Nothing here is permanent: every dead
 * verdict expires into a probation attempt, so a restored key comes back by itself.
 */
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Kinds that mean the model cannot be used until a person changes something. */
const DEAD_KINDS = new Set(["key", "credit", "spending", "auth", "access"]);
/** Kinds that mean the provider asked us to slow down, not that the model is gone. */
const COOLING_KINDS = new Set(["rate"]);
/** Kinds that mean this model produced something unusable rather than refusing to run. */
const UNSTABLE_KINDS = new Set(["model", "context", "output"]);

/** A dead model is tried again after this, as one probation run, not as the default. */
const DEAD_PROBATION_MS = 6 * HOUR;
const COOLING_FOR_MS = 30 * 60_000;
const UNSTABLE_FOR_MS = 2 * HOUR;
const UNSTABLE_STRIKES = 3;
/** Only recent history counts: a key fixed last month must not keep a model benched. */
const HISTORY_WINDOW_MS = 7 * DAY;

export type ModelHealthState = "ok" | "cooling" | "dead" | "unstable";

export type ModelHealth = {
  provider: string;
  modelId: string;
  state: ModelHealthState;
  /** Failed runs seen in the window. */
  failures: number;
  successes: number;
  /** The error kind behind the verdict, when there was one. */
  reason?: string;
  lastFailureAt?: Date;
  /** The state stops applying at this time; a probation attempt follows. */
  until?: Date;
};

type RunRow = {
  status: string;
  error: string | null;
  modelProvider: string | null;
  modelId: string | null;
  createdAt: Date;
};

type HealthDb = Pick<PrismaClient, "run">;

export function modelKey(provider: string, modelId: string): string {
  return `${provider}\u0000${modelId}`;
}

/**
 * Turns the recent runs of a Space into one verdict per provider/model pair. Pure, so the rules
 * can be tested without a database.
 */
export function summarizeModelHealth(
  rows: RunRow[],
  now: Date = new Date(),
): Map<string, ModelHealth> {
  const nowMs = now.getTime();
  const windowStart = nowMs - HISTORY_WINDOW_MS;
  const byModel = new Map<string, ModelHealth>();

  for (const row of rows) {
    const provider = row.modelProvider;
    const modelId = row.modelId;
    if (!provider || !modelId) continue;
    if (row.createdAt.getTime() < windowStart) continue;
    const key = modelKey(provider, modelId);
    const entry =
      byModel.get(key) ??
      ({ provider, modelId, state: "ok" as const, failures: 0, successes: 0 } as ModelHealth);
    byModel.set(key, entry);

    if (row.status === "completed") {
      entry.successes += 1;
      continue;
    }
    if (row.status !== "failed") continue;
    entry.failures += 1;
    const kind = row.error ? normalizeRunError(row.error).kind : undefined;
    const at = row.createdAt;
    // The latest failure is the one that decides; older ones only count strikes.
    const later =
      !entry.lastFailureAt || at.getTime() >= entry.lastFailureAt.getTime();
    if (later) {
      entry.lastFailureAt = at;
      entry.reason = kind;
    }
    if (kind && DEAD_KINDS.has(kind)) {
      const until = new Date(at.getTime() + DEAD_PROBATION_MS);
      if (!entry.until || until.getTime() > entry.until.getTime()) {
        entry.state = "dead";
        entry.until = until;
      }
    } else if (kind && COOLING_KINDS.has(kind)) {
      const until = new Date(at.getTime() + COOLING_FOR_MS);
      if (entry.state !== "dead" && (!entry.until || until.getTime() > entry.until.getTime())) {
        entry.state = "cooling";
        entry.until = until;
      }
    } else if (kind && UNSTABLE_KINDS.has(kind)) {
      const unstableUntil = new Date(at.getTime() + UNSTABLE_FOR_MS);
      if (
        entry.state !== "dead" &&
        entry.state !== "cooling" &&
        entry.failures >= UNSTABLE_STRIKES &&
        entry.failures > entry.successes &&
        (!entry.until || unstableUntil.getTime() > entry.until.getTime())
      ) {
        entry.state = "unstable";
        entry.until = unstableUntil;
      }
    }
  }

  // A verdict that has expired is over: the model goes back in the rotation and gets tried.
  for (const entry of byModel.values()) {
    if (entry.until && entry.until.getTime() <= nowMs) {
      entry.state = "ok";
      entry.until = undefined;
    }
  }
  return byModel;
}

export async function loadModelHealth(
  prisma: HealthDb,
  input: { spaceId: string; now?: Date; days?: number },
): Promise<Map<string, ModelHealth>> {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - (input.days ?? 7) * DAY);
  const rows = await prisma.run.findMany({
    where: {
      spaceId: input.spaceId,
      modelProvider: { not: null },
      modelId: { not: null },
      createdAt: { gte: since },
    },
    select: {
      status: true,
      error: true,
      modelProvider: true,
      modelId: true,
      createdAt: true,
    },
    take: 2000,
    orderBy: { createdAt: "desc" },
  });
  return summarizeModelHealth(rows, now);
}

/**
 * Puts the models that are known to work first, keeping the member's own order among equals.
 * Nothing is dropped: a dead model moves to the end and stays there as the last resort, so a
 * Space whose every model looks dead still tries rather than refusing to run at all.
 */
export function orderByModelHealth<T extends { provider: string; modelId: string }>(
  choices: T[],
  health: Map<string, ModelHealth>,
): T[] {
  const rank = (choice: T) => {
    const state = health.get(modelKey(choice.provider, choice.modelId))?.state ?? "ok";
    if (state === "ok") return 0;
    if (state === "cooling") return 1;
    if (state === "unstable") return 2;
    return 3;
  };
  return choices
    .map((choice, index) => ({ choice, index, rank: rank(choice) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.choice);
}

/** The models a Space should not be relying on now, for the chief's own picture. */
export async function unavailableModels(
  prisma: HealthDb,
  input: { spaceId: string; now?: Date },
): Promise<ModelHealth[]> {
  const health = await loadModelHealth(prisma, input);
  return [...health.values()].filter((entry) => entry.state !== "ok");
}

export type ModelHealthChoice = ModelRoleChoice & { healthState?: ModelHealthState };
