import type { PrismaClient } from "@rakazo/db";

/** How many of a bot's own tickets the card shows. */
const MAX_TICKETS = 4;
const OPEN_STATUSES = ["todo", "in_progress", "in_review"];

export type RoleCardData = {
  name: string;
  role: "chief" | "lead" | "worker";
  teamName: string | null;
  leadName: string | null;
  botsBelow: number;
  assigned: Array<{ ref: string; title: string; status: string; waiting: string }>;
  assignedOpen: number;
  lastDelivered: string | null;
  /** Chief and lead only: whether the work they hold has reached the desks below them. */
  sorting: RoleCardSorting | null;
};

export type RoleCardSorting = {
  teamSize: number;
  withTicket: number;
  worked24h: number;
  oldestWaiting: string | null;
};

function waiting(since: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - since.getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/**
 * What this bot is in the organization and what is on its desk right now: read from the
 * database every turn, so a worker that has never been given anything reads that plainly
 * instead of guessing, and a lead sees the queue it is accountable for.
 */
export async function loadRoleCard(
  prisma: PrismaClient,
  input: { spaceId: string; botId: string; now: Date },
): Promise<RoleCardData | null> {
  const { spaceId, botId, now } = input;
  const bot = await prisma.bot.findFirst({
    where: { id: botId, spaceId, archivedAt: null },
    select: { name: true, isChief: true, isTeamLead: true, teamId: true },
  });
  if (!bot) return null;
  const team = bot.teamId
    ? await prisma.team.findFirst({
        where: { id: bot.teamId, spaceId, archivedAt: null },
        select: { name: true, leadBotId: true, bots: { select: { id: true } } },
      })
    : null;
  const lead = team?.leadBotId
    ? await prisma.bot.findFirst({
        where: { id: team.leadBotId, spaceId, archivedAt: null },
        select: { name: true },
      })
    : null;
  const tickets = await prisma.ticket.findMany({
    where: { spaceId, assigneeBotId: botId, archivedAt: null, status: { in: OPEN_STATUSES } },
    orderBy: { createdAt: "asc" },
    select: {
      number: true,
      title: true,
      status: true,
      createdAt: true,
      board: { select: { ticketPrefix: true } },
    },
  });
  const { _count } = await prisma.ticket.aggregate({
    where: { spaceId, assigneeBotId: botId, archivedAt: null, status: { in: OPEN_STATUSES } },
    _count: { _all: true },
  });
  const delivered = await prisma.ticket.findFirst({
    where: { spaceId, assigneeBotId: botId, status: "done", completedAt: { not: null } },
    orderBy: { completedAt: "desc" },
    select: {
      title: true,
      completedAt: true,
      number: true,
      board: { select: { ticketPrefix: true } },
    },
  });
  const role = bot.isChief ? "chief" : bot.isTeamLead ? "lead" : "worker";
  const sorting =
    role === "worker"
      ? null
      : await loadSorting(prisma, {
          spaceId,
          botId,
          role,
          teamId: bot.teamId,
          now,
          oldestWaiting: tickets[0] ? waiting(tickets[0].createdAt, now) : null,
        });
  return {
    name: bot.name,
    role,
    teamName: team?.name ?? null,
    leadName: lead?.name ?? null,
    botsBelow: team ? Math.max(0, team.bots.length - 1) : 0,
    assigned: tickets.slice(0, MAX_TICKETS).map((ticket) => ({
      ref: `${ticket.board.ticketPrefix}-${ticket.number}`,
      title: ticket.title,
      status: ticket.status,
      waiting: waiting(ticket.createdAt, now),
    })),
    assignedOpen: _count._all,
    lastDelivered: delivered
      ? `${delivered.board.ticketPrefix}-${delivered.number} «${delivered.title}» at ${delivered.completedAt!.toISOString().slice(0, 10)}`
      : null,
    sorting,
  };
}

/**
 * The one fact a chief and a lead must not have to infer: whether the work on their own desk
 * has reached the bots below them. Counted from tickets and events, never from a bot's report.
 */
async function loadSorting(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    botId: string;
    role: "chief" | "lead";
    teamId: string | null;
    now: Date;
    oldestWaiting: string | null;
  },
): Promise<RoleCardSorting> {
  const { spaceId, botId, role, teamId, now, oldestWaiting } = input;
  const below = await prisma.bot.findMany({
    where: {
      spaceId,
      archivedAt: null,
      id: { not: botId },
      ...(role === "chief"
        ? { isTeamLead: true, isChief: false }
        : { teamId: teamId ?? "__no_team__", isTeamLead: false }),
    },
    select: { id: true },
  });
  const ids = below.map((bot) => bot.id);
  if (ids.length === 0) {
    return { teamSize: 0, withTicket: 0, worked24h: 0, oldestWaiting };
  }
  const [withTicketRows, workedRows] = await Promise.all([
    prisma.ticket.groupBy({
      by: ["assigneeBotId"],
      where: {
        spaceId,
        archivedAt: null,
        status: { in: OPEN_STATUSES },
        assigneeBotId: { in: ids },
      },
      _count: { _all: true },
    }),
    prisma.event.groupBy({
      by: ["botId"],
      where: {
        spaceId,
        type: "agent.tool.called",
        createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
        botId: { in: ids },
      },
      _count: { _all: true },
    }),
  ]);
  return {
    teamSize: ids.length,
    withTicket: withTicketRows.filter((row) => row._count._all > 0).length,
    worked24h: workedRows.filter((row) => row._count._all > 0).length,
    oldestWaiting,
  };
}

const DUTY: Record<RoleCardData["role"], string> = {
  chief:
    "Your job is that the others work, not that the work gets done. When a piece of work has a bot who could do it, it belongs on that bot's desk with a ticket; when you find yourself doing it, you have taken a desk away from the team the owner paid for.",
  lead: "Your job is the queue: split what reaches you into tickets, give each to the one bot in your team who fits, read the evidence before anything is called done, and report upward what the team delivered. The team's work is not yours to do for them; when a ticket stays closed for days, you move it or you say why it cannot move.",
  worker:
    "Your job is the ticket in front of you: do it, say what you did with the evidence, and close it. You do not start work nobody gave you; if you have nothing, that is not a fault and not a reason to invent a task — say so to your lead, and offer what you could take next.",
};

/** The card is data plus one duty line; it never claims what the bot has not done. */
export function formatRoleCard(data: RoleCardData): string {
  const place = data.teamName
    ? `${data.role} in ${data.teamName}`
    : data.role === "chief"
      ? "chief of this space"
      : `${data.role} with no team yet`;
  const above =
    data.role === "chief"
      ? "Above you: the owner, and no one else."
      : `Above you: ${data.leadName ?? "no lead yet — say so instead of acting as one"}.`;
  const below =
    data.role === "chief"
      ? " Below you: the team leads. You address them; their workers hear from them, not from you."
      : data.role === "lead"
        ? ` Below you: ${data.botsBelow} bots of your team.`
        : "";
  const desk = data.assignedOpen
    ? `On your desk now (${data.assignedOpen} open): ${data.assigned
        .map(
          (ticket) => `${ticket.ref} «${ticket.title}» ${ticket.status}, waiting ${ticket.waiting}`,
        )
        .join(
          "; ",
        )}${data.assignedOpen > MAX_TICKETS ? `; and ${data.assignedOpen - MAX_TICKETS} more` : ""}.`
    : "On your desk now: nothing. No ticket is assigned to you.";
  const sorting = formatSorting(data);
  const last = data.lastDelivered
    ? `Last thing recorded as delivered by you: ${data.lastDelivered}.`
    : "Nothing is recorded as delivered by you yet.";
  return [
    "<your_job>",
    `You are ${data.name}, ${place}. ${above}${below}`,
    desk,
    ...(sorting ? [sorting] : []),
    last,
    `Reading: ${DUTY[data.role]}`,
    "If this card and your instructions disagree about what is on your desk, the card is right: it is read from the database at the start of this turn.",
    "</your_job>",
  ].join("\n");
}

/**
 * Numbers, then the one instruction that follows from them. A chief or lead that holds open
 * work while every bot below it is idle is the exact failure this card exists to end.
 */
function formatSorting(data: RoleCardData): string | null {
  const sorting = data.sorting;
  if (!sorting) return null;
  const holding = data.assignedOpen > 0;
  const stalled = holding && sorting.teamSize > 0 && sorting.withTicket === 0;
  const below =
    data.role === "chief"
      ? `Team leads below you: ${sorting.teamSize}. With a ticket on their desk right now: ${sorting.withTicket}. Ran a tool in the last 24h: ${sorting.worked24h}.`
      : `Your team: ${sorting.teamSize} bots. With a ticket on their desk right now: ${sorting.withTicket}. Ran a tool in the last 24h: ${sorting.worked24h}.`;
  const verdict = stalled
    ? `So the work on your desk is not moving down: ${data.assignedOpen} open ticket(s) with you${
        sorting.oldestWaiting ? `, the oldest waiting ${sorting.oldestWaiting}` : ""
      }, and ${sorting.withTicket} of ${sorting.teamSize} have nothing. This is not work to do yourself. ${
        data.role === "chief"
          ? "Your next call is assign_work to a team lead — never to a worker: a worker hears from its own lead, and a worker's message never reaches you."
          : "Your next call is assign_work, one ticket per member of your team that fits, carrying the part each one owns."
      } If the ticket genuinely cannot be split, say so in one line with the reason and stop.`
    : holding
      ? `Work is reaching the desks below you; keep it that way and read what comes back before you call it done.`
      : `Nothing is waiting on you, so nothing is stalled by you.`;
  return ["<sorting>", below, verdict, "</sorting>"].join("\n");
}
