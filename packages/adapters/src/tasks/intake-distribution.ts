import type { PrismaClient } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type { TicketChangeNotifier } from "./ticket-changes.js";
import { createTicket } from "./ticket-tools.js";

/** Title of the one ticket the code opens so the first intake reaches a team, not only the chief. */
export const INTAKE_TICKET_TITLE = "أول مدخل من المالك: افرزه على فريقك";

const MAX_INTAKE_TEXT = 4000;

/**
 * Distribution is structural, not a model's decision: the chief's own judgement that "no team
 * can do this yet" is not audited by anything, and in practice it left every worker idle while
 * the chief did the work alone. So when the owner's first message has been answered and the
 * space still has no ticket at all, the code opens one on the team lead and wakes them, with the
 * owner's own words in it. The chief keeps every tool; nothing is taken from it.
 */
export function shouldDistributeIntake(input: {
  openTickets: number;
  leadBotId: string | null;
  ownerText: string | null;
}): boolean {
  return input.openTickets === 0 && Boolean(input.leadBotId) && Boolean(input.ownerText?.trim());
}

export async function distributeIntake(
  deps: { prisma: PrismaClient; onTicketChange?: TicketChangeNotifier },
  input: {
    spaceId: string;
    userId: string;
    chiefBotId: string;
    runId: string;
    botIsChief: boolean;
  },
): Promise<{ ticketId: string; leadBotId: string } | null> {
  if (!input.botIsChief) return null;
  const run = await deps.prisma.run.findUnique({
    where: { id: input.runId },
    select: {
      sourceMessageId: true,
      task: { select: { prompt: true } },
    },
  });
  if (!run?.sourceMessageId) return null;
  const source = await deps.prisma.message.findUnique({
    where: { id: run.sourceMessageId },
    select: { role: true },
  });
  if (source?.role !== "user") return null;
  const [openTickets, team] = await Promise.all([
    deps.prisma.ticket.count({ where: { spaceId: input.spaceId, archivedAt: null } }),
    deps.prisma.team.findFirst({
      where: { spaceId: input.spaceId, archivedAt: null, leadBotId: { not: null } },
      orderBy: { createdAt: "asc" },
      select: { leadBotId: true, name: true },
    }),
  ]);
  const ownerText = (run.task?.prompt ?? "").trim().slice(0, MAX_INTAKE_TEXT) || null;
  const leadBotId = team?.leadBotId ?? null;
  if (!shouldDistributeIntake({ openTickets, leadBotId, ownerText })) return null;
  const created = await createTicket(deps, {
    spaceId: input.spaceId,
    userId: input.userId,
    botId: input.chiefBotId,
    ownerBotId: leadBotId!,
    title: INTAKE_TICKET_TITLE,
    description: `كلام المالك كما كتبه، بلا تعديل:\n\n${ownerText}\n\nالمطلوب: افرزه على فريقك في تذاكر صغيرة، كل واحدة عند بوت واحد، ولا تبدأ أنت العمل بدلهم.`,
    priority: "high",
  });
  if ("error" in created) {
    getLogger().error("intake.distribute_failed", undefined, {
      spaceId: input.spaceId,
      error: created.error,
    });
    return null;
  }
  getLogger().info("intake.distributed", {
    spaceId: input.spaceId,
    ticketId: created.ticket.id,
    leadBotId,
    team: team?.name,
  });
  return { ticketId: created.ticket.id, leadBotId: leadBotId! };
}
