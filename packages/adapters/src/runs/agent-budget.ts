import type { PrismaClient } from "@rakazo/db";

/** Daily spend ceilings for an agent run and for a bot. Unset means no ceiling. */
export interface AgentBudgetCaps {
  runUsd: number;
  botUsd: number;
}

function capFromEnv(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return Infinity;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Infinity;
}

export function readAgentBudgetCaps(env: NodeJS.ProcessEnv = process.env): AgentBudgetCaps {
  return {
    runUsd: capFromEnv(env.RAKAZO_AGENT_RUN_USD),
    botUsd: capFromEnv(env.RAKAZO_AGENT_BOT_USD),
  };
}

export function budgetVerdict(
  caps: AgentBudgetCaps,
  spend: { runUsd: number; botUsd: number },
): { error?: string } {
  if (spend.runUsd > caps.runUsd || spend.botUsd > caps.botUsd)
    return {
      error: `Agent budget exceeded. Run $${spend.runUsd.toFixed(4)} of $${caps.runUsd}; bot $${spend.botUsd.toFixed(4)} of $${caps.botUsd}.`,
    };
  return {};
}

/**
 * Read today's recorded spend before a delegation or a model call. No caps means no query,
 * so the original behaviour is untouched until an operator sets a ceiling.
 */
export async function checkAgentBudget(
  prisma: Pick<PrismaClient, "usageRecord">,
  input: { runId?: string; botId?: string; now?: Date },
): Promise<{ error?: string }> {
  const caps = readAgentBudgetCaps();
  if (!Number.isFinite(caps.runUsd) && !Number.isFinite(caps.botUsd)) return {};
  const since = input.now ?? new Date();
  const dayAgo = new Date(since.getTime() - 24 * 60 * 60 * 1000);
  let runUsd = 0;
  let botUsd = 0;
  if (Number.isFinite(caps.runUsd) && input.runId) {
    const row = await prisma.usageRecord.aggregate({
      where: { runId: input.runId, createdAt: { gte: dayAgo } },
      _sum: { costUsd: true },
    });
    runUsd = row._sum.costUsd ?? 0;
  }
  if (Number.isFinite(caps.botUsd) && input.botId) {
    const row = await prisma.usageRecord.aggregate({
      where: { botId: input.botId, createdAt: { gte: dayAgo } },
      _sum: { costUsd: true },
    });
    botUsd = row._sum.costUsd ?? 0;
  }
  return budgetVerdict(caps, { runUsd, botUsd });
}
