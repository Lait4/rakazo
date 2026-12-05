/**
 * Span-of-control limits.
 *
 * The chief is the only decision maker, so every team and every worker it can add adds
 * to the queue that reaches it. Research on organisation design puts a ceiling on a
 * manager's direct reports, and the multi-agent scaling data shows diminishing returns
 * as collaboration units grow. These are hard, code-level caps, not advice: a chief that
 * wants more must ask the owner, which keeps the ceiling a system property instead of a
 * line in a prompt that drifts away.
 *
 * Both are configurable, and both fail closed on nonsense values.
 */

type Countable = { count(args: { where: Record<string, unknown> }): Promise<number> };

export type QuotaTable = { team: Countable; bot: Countable };

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Teams one chief may keep open at once. The owner's stated target: 20 teams x 4 workers. */
export function teamsMax(): number {
  return positiveInt(process.env.RAKAZO_TEAMS_MAX, 20);
}

/** Workers per team, not counting the lead (so a team tops out at lead + workers). */
export function teamWorkersMax(): number {
  return positiveInt(process.env.RAKAZO_TEAM_WORKERS_MAX, 4);
}

/** A refusal that tells the chief what to do instead of only saying no. */
function quotaError(what: string, limit: number, hint: string): { error: string } {
  return {
    error: `${what} limit reached (${limit}). ${hint} A higher ceiling is the owner's decision, not yours.`,
  };
}

/** Refuses a new team when the space is already at the ceiling. */
export async function checkTeamQuota(
  db: QuotaTable,
  where: { spaceId: string; userId: string },
): Promise<{ error: string } | null> {
  const open = await db.team.count({
    where: { spaceId: where.spaceId, userId: where.userId, archivedAt: null },
  });
  if (open < teamsMax()) return null;
  return quotaError("Open teams", teamsMax(), "Delegate to an existing team or archive one first.");
}

/** Refuses a new worker when its team is already at the ceiling. */
export async function checkWorkerQuota(
  db: QuotaTable,
  where: { spaceId: string; teamId: string },
): Promise<{ error: string } | null> {
  const inTeam = await db.bot.count({
    where: { spaceId: where.spaceId, teamId: where.teamId, archivedAt: null, isTeamLead: false },
  });
  if (inTeam < teamWorkersMax()) return null;
  return quotaError(
    "Workers in this team",
    teamWorkersMax(),
    "Give the work to the lead or an existing worker instead of hiring another.",
  );
}
