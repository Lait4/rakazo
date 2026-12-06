/**
 * The chief's live picture of its own system.
 *
 * Everything here is read from what the system did — runs, tickets, requests, usage, tool events —
 * never from a bot's description of itself. A field the system cannot measure is left out and named
 * in `unobserved`, so "I do not know" stays visible instead of turning into "everything is fine".
 */
import type { PrismaClient } from "@rakazo/db";

/** How long a running run may last before it reads as stuck rather than busy. */
const STUCK_MINUTES = 45;
/** A bot that has not appeared anywhere for this long is not "idle", it is unobserved. */
const STALE_MINUTES = 24 * 60;
const WINDOW_DAYS = 7;
const TOOL_WINDOW_HOURS = 24;

export type BotLiveState = "running" | "stuck" | "ready" | "quiet" | "unobserved";

export type BotLive = {
  name: string;
  role: "chief" | "lead" | "worker" | "unassigned";
  team: string | null;
  state: BotLiveState;
  /** Minutes since the latest run, ticket touch or message; null when it never appeared. */
  lastSeenMinutes: number | null;
  runningMinutes: number | null;
  runs: number;
  failed: number;
  /** Success rate over the window, or null when there is nothing to divide by. */
  successRate: number | null;
  note: string | null;
};

export type ToolLive = {
  name: string;
  calls: number;
  failed: number;
  successRate: number | null;
  avgMs: number | null;
};

export type RuntimeModel = {
  at: Date;
  bots: BotLive[];
  teams: Array<{ name: string; lead: string | null; workers: number; running: number }>;
  queues: {
    ticketsOpen: number;
    oldestTicketMinutes: number | null;
    runsRunning: number;
    oldestRunMinutes: number | null;
    requestsPending: number;
    oldestRequestMinutes: number | null;
  };
  cost: {
    todayUsd: number;
    capUsd: number | null;
    runsToday: number;
    /** What today's rate projects to by midnight, from the observed pace. */
    projectedDayUsd: number | null;
  };
  tools: ToolLive[];
  relations: Array<{ from: string; to: string; kind: "delegates" | "owns" }>;
  unobserved: string[];
};

function minutesBetween(from: Date, to: Date): number {
  return Math.max(0, Math.round((to.getTime() - from.getTime()) / 60000));
}

/** The state of one bot, from what it did last and whether it is inside a run right now. */
export function botLiveState(input: {
  runningMinutes: number | null;
  lastSeenMinutes: number | null;
}): BotLiveState {
  if (input.runningMinutes !== null)
    return input.runningMinutes > STUCK_MINUTES ? "stuck" : "running";
  if (input.lastSeenMinutes === null) return "unobserved";
  if (input.lastSeenMinutes > STALE_MINUTES) return "unobserved";
  if (input.lastSeenMinutes < 60) return "ready";
  return "quiet";
}

/** Say the state and the evidence for it in the same breath. */
export function describeBot(bot: BotLive): string {
  const seen =
    bot.lastSeenMinutes === null ? "never seen" : `last seen ${bot.lastSeenMinutes}m ago`;
  const running = bot.runningMinutes === null ? "" : `, running ${bot.runningMinutes}m`;
  const record =
    bot.successRate === null
      ? `${bot.runs} runs`
      : `${Math.round(bot.successRate * 100)}% of ${bot.runs} runs`;
  return `${bot.name} (${bot.role}${bot.team ? `, ${bot.team}` : ""}): ${bot.state}${running}, ${seen}, ${record}${bot.failed ? `, ${bot.failed} failed` : ""}`;
}

/** Read the whole live picture in one pass. */
export async function loadRuntimeModel(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string; now?: Date },
): Promise<RuntimeModel> {
  const now = input.now ?? new Date();
  const { spaceId, userId } = input;
  const runSince = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const toolSince = new Date(now.getTime() - TOOL_WINDOW_HOURS * 60 * 60 * 1000);
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);

  const unobserved: string[] = [];

  const [bots, teams, tickets, runs, requests, usage, toolEvents, spendCap] = await Promise.all([
    prisma.bot.findMany({
      where: { spaceId, userId, archivedAt: null },
      select: { id: true, name: true, isChief: true, isTeamLead: true, teamId: true },
    }),
    prisma.team.findMany({
      where: { spaceId, archivedAt: null },
      select: { id: true, name: true, leadBotId: true, bots: { select: { id: true } } },
    }),
    prisma.ticket.findMany({
      where: { spaceId, status: { notIn: ["done", "closed"] } },
      select: { createdAt: true },
    }),
    prisma.run.findMany({
      where: { spaceId, createdAt: { gte: runSince } },
      select: { botId: true, status: true, startedAt: true, completedAt: true, createdAt: true },
    }),
    prisma.workRequest.findMany({
      where: { spaceId, status: "pending" },
      select: { createdAt: true },
    }),
    prisma.usageRecord
      .aggregate({
        where: { spaceId, createdAt: { gte: dayStart } },
        _sum: { costUsd: true },
      })
      .catch(() => null),
    prisma.event
      .findMany({
        where: { spaceId, type: "agent.tool.completed", createdAt: { gte: toolSince } },
        select: { payload: true },
        take: 2000,
      })
      .catch(() => []),
    prisma.spendingLimit
      .findFirst({ where: { userId, period: "day" }, select: { amount: true, currency: true } })
      .catch(() => null),
  ]);

  if (!usage) unobserved.push("cost (usage rows could not be read)");
  if (!toolEvents.length) unobserved.push("tool record (no completed tool events in 24h)");
  if (!spendCap) unobserved.push("spending cap (no daily limit set)");

  const teamName = new Map(teams.map((team) => [team.id, team.name]));
  const botName = new Map(bots.map((bot) => [bot.id, bot.name]));

  const running = new Map<string, number>();
  const perBot = new Map<string, { runs: number; failed: number; lastSeen: Date | null }>();
  for (const run of runs) {
    const entry = perBot.get(run.botId) ?? { runs: 0, failed: 0, lastSeen: null };
    entry.runs += 1;
    if (run.status === "failed") entry.failed += 1;
    if (run.status === "running" && run.startedAt)
      running.set(run.botId, minutesBetween(run.startedAt, now));
    const seen = run.completedAt ?? run.startedAt ?? run.createdAt;
    if (!entry.lastSeen || seen > entry.lastSeen) entry.lastSeen = seen;
    perBot.set(run.botId, entry);
  }

  const live: BotLive[] = bots.map((bot) => {
    const record = perBot.get(bot.id);
    const runningMinutes = running.get(bot.id) ?? null;
    const lastSeenMinutes = record?.lastSeen ? minutesBetween(record.lastSeen, now) : null;
    const role: BotLive["role"] = bot.isChief
      ? "chief"
      : bot.isTeamLead
        ? "lead"
        : bot.teamId
          ? "worker"
          : "unassigned";
    const failureNote =
      record && record.failed > 0 && record.failed * 2 >= record.runs
        ? `failing ${record.failed} of ${record.runs} runs`
        : null;
    return {
      name: bot.name,
      role,
      team: bot.teamId ? (teamName.get(bot.teamId) ?? null) : null,
      state: botLiveState({ runningMinutes, lastSeenMinutes }),
      lastSeenMinutes,
      runningMinutes,
      runs: record?.runs ?? 0,
      failed: record?.failed ?? 0,
      successRate: record?.runs ? (record.runs - record.failed) / record.runs : null,
      note: failureNote,
    };
  });

  const oldest = (dates: Date[]): number | null =>
    dates.length
      ? minutesBetween(new Date(Math.min(...dates.map((date) => date.getTime()))), now)
      : null;

  const runningRuns = [...running.values()];
  const todayUsd = usage?._sum.costUsd ?? 0;
  const runsToday = runs.filter((run) => run.createdAt >= dayStart).length;
  const dayFraction = Math.max((now.getTime() - dayStart.getTime()) / (24 * 60 * 60 * 1000), 0.01);
  const capUsd = spendCap ? spendCap.amount / 100 : null;

  const tools = new Map<string, { calls: number; failed: number; ms: number; timed: number }>();
  for (const event of toolEvents) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const name = typeof payload.name === "string" ? payload.name : null;
    if (!name) continue;
    const entry = tools.get(name) ?? { calls: 0, failed: 0, ms: 0, timed: 0 };
    entry.calls += 1;
    const outcome = typeof payload.outcome === "string" ? payload.outcome : "";
    if (outcome && outcome !== "success" && outcome !== "ok") entry.failed += 1;
    if (typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)) {
      entry.ms += payload.durationMs;
      entry.timed += 1;
    }
    tools.set(name, entry);
  }

  const relations: RuntimeModel["relations"] = teams
    .filter((team) => team.leadBotId)
    .map((team) => ({
      from: botName.get(team.leadBotId as string) ?? "unknown",
      to: team.name,
      kind: "owns" as const,
    }));

  return {
    at: now,
    bots: live,
    teams: teams.map((team) => ({
      name: team.name,
      lead: team.leadBotId ? (botName.get(team.leadBotId) ?? null) : null,
      workers: team.bots.length,
      running: team.bots.filter((bot) => running.has(bot.id)).length,
    })),
    queues: {
      ticketsOpen: tickets.length,
      oldestTicketMinutes: oldest(tickets.map((ticket) => ticket.createdAt)),
      runsRunning: runningRuns.length,
      oldestRunMinutes: runningRuns.length ? Math.max(...runningRuns) : null,
      requestsPending: requests.length,
      oldestRequestMinutes: oldest(requests.map((request) => request.createdAt)),
    },
    cost: {
      todayUsd,
      capUsd,
      runsToday,
      projectedDayUsd: runsToday ? Number((todayUsd / dayFraction).toFixed(4)) : null,
    },
    tools: [...tools.entries()]
      .map(([name, entry]) => ({
        name,
        calls: entry.calls,
        failed: entry.failed,
        successRate: entry.calls ? (entry.calls - entry.failed) / entry.calls : null,
        avgMs: entry.timed ? Math.round(entry.ms / entry.timed) : null,
      }))
      .sort((a, b) => b.calls - a.calls),
    relations,
    unobserved,
  };
}

const MAX_BOTS = 12;
const MAX_TOOLS = 8;

/** The block the chief reads at the start of every turn. Compact on purpose. */
export function formatRuntimeModel(model: RuntimeModel): string {
  const lines = [
    `<runtime_model>`,
    `Read from runs, tickets, requests, usage and tool events at ${model.at.toISOString().slice(11, 16)} UTC. A bot's own report never enters this block.`,
    ...model.bots
      .slice(0, MAX_BOTS)
      .map((bot) => `- ${describeBot(bot)}${bot.note ? `; ${bot.note}` : ""}`),
    model.bots.length > MAX_BOTS ? `- …and ${model.bots.length - MAX_BOTS} more bots.` : "",
    `Teams: ${model.teams.length ? model.teams.map((team) => `${team.name} (lead ${team.lead ?? "none"}, ${team.workers} bots, ${team.running} running)`).join("; ") : "none"}.`,
    `Queues: ${model.queues.ticketsOpen} tickets open${model.queues.oldestTicketMinutes === null ? "" : ` (oldest waiting ${model.queues.oldestTicketMinutes}m)`}; ${model.queues.runsRunning} runs running${model.queues.oldestRunMinutes === null ? "" : ` (oldest ${model.queues.oldestRunMinutes}m)`}; ${model.queues.requestsPending} requests pending${model.queues.oldestRequestMinutes === null ? "" : ` (oldest ${model.queues.oldestRequestMinutes}m)`}.`,
    `Cost today: $${model.cost.todayUsd.toFixed(4)}${model.cost.capUsd === null ? " (no daily cap set)" : ` of $${model.cost.capUsd}`}${model.cost.projectedDayUsd === null ? "" : `; at this pace the day ends near $${model.cost.projectedDayUsd}`}.`,
    model.tools.length
      ? `Tools in the last ${TOOL_WINDOW_HOURS}h: ${model.tools
          .slice(0, MAX_TOOLS)
          .map(
            (tool) =>
              `${tool.name} ${tool.calls} calls${tool.successRate === null ? "" : ` ${Math.round(tool.successRate * 100)}% ok`}${tool.avgMs === null ? "" : ` ${tool.avgMs}ms`}`,
          )
          .join("; ")}.`
      : "Tools: no completed calls recorded in the last 24h.",
    `Unobserved: ${model.unobserved.length ? model.unobserved.join("; ") : "nothing missing"}.`,
    `</runtime_model>`,
  ].filter((line) => line !== "");
  return lines.join("\n");
}
