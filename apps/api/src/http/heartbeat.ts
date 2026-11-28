/**
 * Signed, keyless heartbeat — our change 0003.
 *
 * `/health` is a constant liveness body and `/ready` only probes the database. This
 * route publishes the few numbers an external watcher needs, and nothing else: no
 * names, no message text, no secrets, no file paths. The watcher needs no account;
 * it only reads the document and notices when it stops changing.
 */

import { createHmac, randomUUID } from "node:crypto";
import { statfsSync } from "node:fs";
import { getRolePolicy } from "@rakazo/core/node/role-policy";
import { runAsSystem } from "@rakazo/db";
import type { PrismaClient } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { Hono } from "hono";
import { databaseProbe } from "./health.js";

const bootId = randomUUID();
const DATABASE_CHECK_TIMEOUT_MS = 1500;

/** A hung probe counts as down; never let a heartbeat request hang forever. */
async function databaseUp(check: () => Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve()
        .then(check)
        .then(
          () => true,
          () => false,
        ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), DATABASE_CHECK_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type ModelUse = { provider: string; model: string; at: string };

export type RunningRuns = { count: number; oldestAgeSec: number | null };

export type HeartbeatDeps = {
  database: () => Promise<unknown>;
  lastCompletedRun: () => Promise<Date | null>;
  /** Provider/model, never a credential id or secret. */
  lastModelUses: () => Promise<ModelUse[]>;
  /** Counts and age only — enough to notice a run that started but never succeeded. */
  runningRuns?: () => Promise<RunningRuns>;
};

function diskFreePercent(): number | null {
  try {
    const stats = statfsSync(process.cwd());
    const total = BigInt(stats.blocks) * BigInt(stats.bsize);
    if (total === 0n) return null;
    return Number((BigInt(stats.bavail) * 100n) / total);
  } catch {
    return null;
  }
}

export function heartbeatDeps(prisma: PrismaClient): HeartbeatDeps {
  return {
    database: databaseProbe(prisma),
    // A keyless public route has no tenant context; these reads must run as the system
    // or the database's row-security extension refuses every query.
    lastCompletedRun: async () =>
      runAsSystem("heartbeat last completed run", async () =>
        (
          await prisma.run.findFirst({
            where: { status: "completed" },
            orderBy: { completedAt: "desc" },
            select: { completedAt: true },
          })
        )?.completedAt ?? null,
      ),
    lastModelUses: async () =>
      runAsSystem("heartbeat last model uses", async () =>
        (
          await prisma.usageRecord.groupBy({
            by: ["provider", "model"],
            _max: { createdAt: true },
          })
        ).map((row) => ({
          provider: row.provider,
          model: row.model,
          at: (row._max.createdAt ?? new Date(0)).toISOString(),
        })),
      ),
    runningRuns: async () =>
      runAsSystem("heartbeat running runs", async () => {
        const count = await prisma.run.count({ where: { status: "running" } });
        if (count === 0) return { count: 0, oldestAgeSec: null };
        const oldest = await prisma.run.findFirst({
          where: { status: "running" },
          orderBy: { createdAt: "asc" },
          select: { createdAt: true },
        });
        return {
          count,
          oldestAgeSec: oldest
            ? Math.max(0, Math.floor((Date.now() - oldest.createdAt.getTime()) / 1000))
            : null,
        };
      }),
  };
}

export function heartbeatRoutes(deps: HeartbeatDeps): Hono {
  const app = new Hono();
  app.get("/heartbeat", async (c) => {
    const [dbOk, lastRun, lastModelUses, running] = await Promise.all([
      databaseUp(deps.database),
      bestEffort("heartbeat.lastCompletedRun", deps.lastCompletedRun()),
      bestEffort("heartbeat.lastModelUses", deps.lastModelUses()),
      bestEffort("heartbeat.runningRuns", deps.runningRuns?.() ?? Promise.resolve(undefined)),
    ]);
    const rolePolicy = getRolePolicy();
    const body: Record<string, unknown> = {
      v: 1,
      ts: Date.now(),
      boot: bootId,
      db: dbOk,
      lastRunAt: lastRun ? lastRun.toISOString() : null,
      lastModelUses,
      ...(running
        ? { runningRuns: running.count, oldestRunningAgeSec: running.oldestAgeSec }
        : {}),
      diskFreePct: diskFreePercent(),
      roleMode: rolePolicy.mode,
      // Counts only: enough to see that the ceiling file loaded, never a role or bot name.
      roleRoles: Object.keys(rolePolicy.roles).length,
      roleBots: Object.keys(rolePolicy.bots).length,
    };
    if (rolePolicy.error) body.roleError = "config-unreadable";
    const key = process.env.RAKAZO_HEARTBEAT_KEY;
    body.sig = key ? createHmac("sha256", key).update(JSON.stringify(body)).digest("hex") : null;
    return c.json(body);
  });
  return app;
}
