import type { PrismaClient } from "@rakazo/db";

/** Leases are opt-in, like the role ceiling. Off means no query and no change. */
export function leaseEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RAKAZO_LEASE_MODE === "enforce";
}

export function leaseHours(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.RAKAZO_LEASE_HOURS ?? "24");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 24;
}

/** An expired or missing lease is refusal; silence is never authority. */
export async function checkRoleLease(
  prisma: Pick<PrismaClient, "roleLease">,
  input: { botId: string; role: string; now?: Date },
): Promise<{ error?: string }> {
  if (!leaseEnforced()) return {};
  const lease = await prisma.roleLease.findFirst({
    where: {
      botId: input.botId,
      role: input.role,
      expiresAt: { gt: input.now ?? new Date() },
    },
    orderBy: { expiresAt: "desc" },
  });
  if (!lease)
    return {
      error: `The ${input.role} permission has expired or was never granted. Ask the chief for a new lease.`,
    };
  return {};
}
