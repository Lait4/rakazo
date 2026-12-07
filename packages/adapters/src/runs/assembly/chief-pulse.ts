import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { unavailableModels } from "../../models/model-health.js";

/**
 * The chief's wake gate. A clock must not start work: it may only ask "did anything happen?".
 * This answers that with counts from the database, without a model, and the scheduler wakes the
 * chief only when an answer is non-zero. A quiet tick costs five queries and no tokens.
 *
 * Every count is a question the chief would otherwise have to ask itself, so the numbers are also
 * handed to it as the reason for waking — the wake carries its own justification.
 *
 * `since` is the previous pulse's watermark, so one failure or one message wakes the chief once
 * rather than on every tick. Rows that stay unresolved (a pending request, a stale ticket) keep
 * counting until they are dealt with.
 */
type PulseDb = Pick<
  PrismaClient,
  "workRequest" | "hireRequest" | "run" | "ticket" | "message" | "chiefAgendaItem"
>;

const OPEN_TICKET_STATUSES = ["todo", "doing", "blocked"];
const STUCK_RUN_AFTER_MS = 30 * 60_000;
const STALE_TICKET_AFTER_MS = 24 * 60 * 60_000;

export type ChiefPulseCounts = {
  /** Requests addressed to the chief and not yet answered. */
  requests: number;
  /** Hiring requests waiting for a decision. */
  hires: number;
  /** Runs that failed since the last pulse. */
  failed: number;
  /** Runs still active with no progress for half an hour. */
  stuck: number;
  /** Open tickets, and how many of them moved nothing for a day. */
  openTickets: number;
  staleTickets: number;
  /** Messages in the chief's own chat since the last pulse, written by someone else. */
  messages: number;
  /** Agenda items the chief itself set a wake-up time for, that time having passed. */
  agendaDue: number;
  /** Models in this Space that recent runs showed to be dead, cooling or unusable. */
  modelsUnavailable: number;
};

export type ChiefPulse = {
  counts: ChiefPulseCounts;
  /** True when at least one count is new work, not just background state. */
  wake: boolean;
  /** One line for the prompt, in the owner's language. */
  digest: string;
};

export async function chiefPulse(
  prisma: PulseDb,
  input: { spaceId: string; botId: string; threadId: string; since: Date; now?: Date },
): Promise<ChiefPulse> {
  const now = input.now ?? new Date();
  const stuckBefore = new Date(now.getTime() - STUCK_RUN_AFTER_MS);
  const staleBefore = new Date(now.getTime() - STALE_TICKET_AFTER_MS);

  const [
    requests,
    hires,
    failed,
    stuck,
    openTickets,
    staleTickets,
    messages,
    agendaDue,
    unavailable,
  ] = await Promise.all([
      prisma.workRequest.count({
        where: { spaceId: input.spaceId, toBotId: input.botId, status: "pending" },
      }),
      prisma.hireRequest.count({ where: { spaceId: input.spaceId, status: "pending" } }),
      prisma.run.count({
        where: { spaceId: input.spaceId, status: "failed", updatedAt: { gte: input.since } },
      }),
      prisma.run.count({
        where: {
          spaceId: input.spaceId,
          status: { in: [...ACTIVE_RUN_STATUSES] },
          updatedAt: { lt: stuckBefore },
        },
      }),
      prisma.ticket.count({
        where: { spaceId: input.spaceId, status: { in: OPEN_TICKET_STATUSES } },
      }),
      prisma.ticket.count({
        where: {
          spaceId: input.spaceId,
          status: { in: OPEN_TICKET_STATUSES },
          updatedAt: { lt: staleBefore },
        },
      }),
      prisma.message.count({
        where: {
          threadId: input.threadId,
          createdAt: { gte: input.since },
          OR: [{ botId: null }, { botId: { not: input.botId } }],
        },
      }),
      // Only a time the chief chose wakes it. An open item with no `reopenAt` is its own standing
      // note and must not start a turn every pulse.
      prisma.chiefAgendaItem.count({
        where: {
          spaceId: input.spaceId,
          botId: input.botId,
          status: "open",
          reopenAt: { not: null, lte: now },
        },
      }),
      // Read from the runs that already happened, so a dead key is counted without a probe.
      unavailableModels(prisma, { spaceId: input.spaceId, now }).catch(() => []),
    ]);

  const counts: ChiefPulseCounts = {
    requests,
    hires,
    failed,
    stuck,
    openTickets,
    staleTickets,
    messages,
    agendaDue,
    modelsUnavailable: unavailable.length,
  };
  // Open tickets alone are ordinary work in progress; only tickets nobody touched for a day,
  // failures, stuck runs, unanswered requests and new messages are reasons to spend a turn.
  const wake = requests + hires + failed + stuck + staleTickets + messages + agendaDue > 0;
  return { counts, wake, digest: pulseDigest(counts, input.since, now) };
}

export function pulseDigest(counts: ChiefPulseCounts, since: Date, now: Date): string {
  const line = (label: string, value: number) => `${label}: ${value}`;
  const parts = [
    line("طلبات معلّقة إليك", counts.requests),
    line("طلبات تعيين", counts.hires),
    line("تشغيلات فاشلة", counts.failed),
    line("تشغيلات عالقة", counts.stuck),
    line("تذاكر مفتوحة", counts.openTickets),
    line("منها بلا حركة يوماً", counts.staleTickets),
    line("رسائل جديدة في محادثتك", counts.messages),
    line("بنود أجندتك المستحقة", counts.agendaDue),
    line("موديلات لا تعمل", counts.modelsUnavailable),
  ];
  return `<wake_digest since="${since.toISOString()}" at="${now.toISOString()}">
${parts.join(" · ")}
هذه أرقام من قاعدة البيانات، لا رأي. أي رقم جديد فوق الصفر سبب للنظر فيه؛ والباقي حالة عامة لا تستدعي عملاً.
</wake_digest>`;
}
