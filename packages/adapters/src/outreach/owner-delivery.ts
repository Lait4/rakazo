import type { OwnerDeliveryPlan } from "@rakazo/core";
import { formatActivityDigest, planOwnerDelivery } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { historyMessageText } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type { DeliveryResult } from "../authority/escalation-delivery.js";
import { escalationChannel, postEscalation } from "../authority/escalation-delivery.js";
import { ownerPushUrl, readActivityDigest, readOwnerPresence } from "./owner-presence.js";

/**
 * One question, followed until it is answered or reported as not delivered. Every attempt is
 * written to the delivery ledger *before* it is sent, so a gap can never be read as "he knows",
 * and the confirmation is written after it lands, so a send is a fact and not a guess.
 */

/** Attempt rows are keyed to their question here: the ledger has no outreach column yet. */
const REASON_PREFIX = "owner_outreach=";

export type OwnerDeliveryDeps = {
  prisma: PrismaClient;
  env?: Record<string, string | undefined>;
};

export type DeliveryAttemptRow = {
  channel: string;
  at: number;
  delivered: boolean;
  error: string | null;
};

export type DeliveryStep =
  | { action: "send"; channel: string; delivered: boolean; error: string | null }
  | { action: "wait"; at: number }
  | { action: "give_up"; reason: string }
  | { action: "no-channel"; reason: string }
  | { action: "missing" };

export async function listDeliveryAttempts(
  prisma: PrismaClient,
  outreachId: string,
): Promise<DeliveryAttemptRow[]> {
  const rows = await prisma.escalationDelivery.findMany({
    where: { reason: { startsWith: `${REASON_PREFIX}${outreachId} ` } },
    orderBy: { createdAt: "asc" },
    select: { channel: true, delivered: true, error: true, createdAt: true },
  });
  return rows.map((row) => ({
    channel: row.channel ?? "none",
    at: row.createdAt.getTime(),
    delivered: row.delivered,
    error: row.error,
  }));
}

/** Where a question can go, resolved here so the planner stays pure. */
async function sendThroughChannel(
  deps: OwnerDeliveryDeps,
  input: { channel: string; text: string; askMessageId: string | null; now: Date },
): Promise<DeliveryResult> {
  if (input.channel === "app") {
    // The app message already exists; delivery means it is still there to be read.
    const message = input.askMessageId
      ? await deps.prisma.message
          .findUnique({ where: { id: input.askMessageId }, select: { id: true } })
          .catch(() => null)
      : null;
    return message
      ? { delivered: true, channel: "app", status: null, error: null }
      : {
          delivered: false,
          channel: "app",
          status: null,
          error: "the question is no longer in the thread",
        };
  }
  if (input.channel === "push") {
    const url = ownerPushUrl(deps.env ?? process.env);
    if (!url) {
      return {
        delivered: false,
        channel: "push",
        status: null,
        error: "no push endpoint is configured for this install",
      };
    }
    return postPush(url, input.text, input.now);
  }
  const channel = escalationChannel(deps.env ?? process.env);
  if (!channel) {
    return {
      delivered: false,
      channel: input.channel,
      status: null,
      error: "no relay is configured for this install",
    };
  }
  return postEscalation(channel, {
    text: input.text.slice(0, 2000),
    urgency: "today",
    bot: "chief",
    reason: `owner question via ${input.channel}`,
    at: input.now.toISOString(),
    source: "rakazo",
  });
}

/**
 * A push is a plain POST with the text as the body and the title in a header, which is what a
 * self-hosted ntfy topic and most gateways accept. A 2xx is a delivery; nothing else is.
 */
export async function postPush(url: string, text: string, now: Date): Promise<DeliveryResult> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { title: "رسالة من راكازو", priority: "default" },
      body: `${text.slice(0, 2000)}\n\n${now.toISOString()}`,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return {
        delivered: false,
        channel: "push",
        status: response.status,
        error: `the push endpoint answered ${response.status}`,
      };
    }
    return { delivered: true, channel: "push", status: response.status, error: null };
  } catch (error) {
    return {
      delivered: false,
      channel: "push",
      status: null,
      error: error instanceof Error ? error.message.slice(0, 300) : "unknown error",
    };
  }
}

export async function deliverOwnerQuestion(
  deps: OwnerDeliveryDeps,
  input: { outreachId: string; now?: Date },
): Promise<DeliveryStep> {
  const now = input.now ?? new Date();
  const logger = getLogger();
  const row = await deps.prisma.ownerOutreach.findUnique({
    where: { id: input.outreachId },
    select: {
      id: true,
      spaceId: true,
      userId: true,
      status: true,
      askMessageId: true,
      readAt: true,
      detail: true,
    },
  });
  if (!row) return { action: "missing" };
  const attempts = await listDeliveryAttempts(deps.prisma, row.id);
  const presence = await readOwnerPresence(deps.prisma, {
    spaceId: row.spaceId,
    userId: row.userId,
    now,
  });
  const plan: OwnerDeliveryPlan = planOwnerDelivery({
    jitter: Math.random(),
    quietHours: quietHoursFromEnv(deps.env ?? process.env),
    status: row.status,
    readAt: row.readAt ? row.readAt.getTime() : null,
    attempts,
    presence,
    now: now.getTime(),
    exclude: attempts.filter((attempt) => !attempt.delivered).map((attempt) => attempt.channel),
  });

  if (plan.action === "wait") return { action: "wait", at: plan.at };
  if (plan.action === "give_up") {
    if (plan.reason !== "answered") {
      await deps.prisma.ownerOutreach
        .updateMany({
          where: { id: row.id, status: { in: ["waiting", "expired"] } },
          data: { status: "failed", detail: appendDetail(row.detail, `stopped: ${plan.reason}`) },
        })
        .catch(() => undefined);
      logger.info("owner_delivery.stopped", { outreach: row.id, reason: plan.reason });
    }
    return { action: "give_up", reason: plan.reason };
  }

  const ask = row.askMessageId
    ? await deps.prisma.message
        .findUnique({ where: { id: row.askMessageId }, select: { blocks: true } })
        .catch(() => null)
    : null;
  const askText = ask ? historyMessageText(ask.blocks) : "";
  const digest = await readActivityDigest(deps.prisma, {
    spaceId: row.spaceId,
    userId: row.userId,
    label: "ما جرى لك",
    now,
  });
  const body = `${formatActivityDigest(digest)}\n${askText}`.trim();

  if (plan.action === "no-channel") {
    await deps.prisma.escalationDelivery
      .create({
        data: {
          spaceId: row.spaceId,
          botId: null,
          channel: null,
          urgency: "today",
          reason: `${REASON_PREFIX}${row.id} attempt=${attempts.length + 1} ${plan.reason}`,
          text: body.slice(0, 2000),
          delivered: false,
          httpStatus: null,
          error: plan.reason,
          createdAt: now,
        },
      })
      .catch(() => undefined);
    logger.warn("owner_delivery.no_channel", { outreach: row.id });
    return { action: "no-channel", reason: plan.reason };
  }

  const result = await sendThroughChannel(deps, {
    channel: plan.channel,
    text: body,
    askMessageId: row.askMessageId,
    now,
  });
  await deps.prisma.escalationDelivery
    .create({
      data: {
        spaceId: row.spaceId,
        botId: null,
        channel: result.channel,
        urgency: "today",
        reason: `${REASON_PREFIX}${row.id} attempt=${attempts.length + 1} ${plan.reason}`,
        text: body.slice(0, 2000),
        delivered: result.delivered,
        httpStatus: result.status,
        error: result.error,
        createdAt: now,
      },
    })
    .catch(() => undefined);

  if (!result.delivered) {
    await deps.prisma.ownerOutreach
      .updateMany({
        where: { id: row.id, status: { in: ["waiting", "expired"] } },
        data: {
          channel: plan.channel,
          detail: appendDetail(row.detail, `${plan.channel}: ${result.error ?? "not delivered"}`),
        },
      })
      .catch(() => undefined);
    logger.warn("owner_delivery.not_delivered", {
      outreach: row.id,
      channel: plan.channel,
      error: result.error,
    });
    return { action: "send", channel: plan.channel, delivered: false, error: result.error };
  }

  await deps.prisma.ownerOutreach
    .updateMany({
      where: { id: row.id, status: { in: ["waiting", "expired"] } },
      data: {
        channel: plan.channel,
        deliveredAt: now,
        status: "waiting",
        detail: appendDetail(row.detail, `confirmation ${plan.channel} @ ${now.toISOString()}`),
      },
    })
    .catch(() => undefined);
  logger.info("owner_delivery.delivered", { outreach: row.id, channel: plan.channel });
  return { action: "send", channel: plan.channel, delivered: true, error: null };
}

/** The questions due for a follow-up, oldest first. */
/**
 * Two workers sweeping at the same minute must not both send the same question. The lock is the
 * database's, not ours: a replica that cannot take it skips this question and the other one sends.
 * A database that has no advisory locks must not stop delivery, so a failed lock call runs unlocked.
 */
export async function withOwnerLock<T>(
  prisma: PrismaClient,
  id: string,
  run: () => Promise<T>,
): Promise<T | null> {
  const rows = await prisma.$queryRaw<
    { locked: boolean }[]
  >`SELECT pg_try_advisory_lock(hashtext(${id})) AS locked`.catch(() => null);
  if (!rows) return run();
  if (!rows[0]?.locked) return null;
  try {
    return await run();
  } finally {
    await prisma.$queryRaw`SELECT pg_advisory_unlock(hashtext(${id}))`.catch(() => null);
  }
}

export async function sweepOwnerDeliveries(
  deps: OwnerDeliveryDeps,
  input: { now?: Date; limit?: number } = {},
): Promise<{
  considered: number;
  sent: number;
  waited: number;
  stopped: number;
  noChannel: number;
  /** Another replica held the question; it sends, not us. */
  skipped: number;
}> {
  const now = input.now ?? new Date();
  const rows = await deps.prisma.ownerOutreach.findMany({
    where: { status: "waiting", OR: [{ deadline: null }, { deadline: { lte: now } }] },
    orderBy: { createdAt: "asc" },
    take: input.limit ?? 20,
    select: { id: true },
  });
  const counts = {
    considered: rows.length,
    sent: 0,
    waited: 0,
    stopped: 0,
    noChannel: 0,
    skipped: 0,
  };
  for (const row of rows) {
    const step = await withOwnerLock(deps.prisma, row.id, () =>
      deliverOwnerQuestion(deps, { outreachId: row.id, now }),
    ).catch(() => null);
    if (!step) {
      counts.skipped += 1;
      continue;
    }
    if (step.action === "send" && step.delivered) counts.sent += 1;
    else if (step.action === "wait") counts.waited += 1;
    else if (step.action === "give_up") counts.stopped += 1;
    else if (step.action === "no-channel") counts.noChannel += 1;
  }
  return counts;
}

/**
 * The owner's night, when the install knows where he is. An offset is a guess until the space has a
 * time zone, so an absent offset means no quiet hours rather than a silent hour invented by us.
 */
function quietHoursFromEnv(
  env: Record<string, string | undefined>,
): { startMinute: number; endMinute: number; offsetMinutes: number } | undefined {
  const offset = Number.parseInt(env.RAKAZO_OWNER_TZ_OFFSET_MINUTES ?? "", 10);
  if (!Number.isFinite(offset)) return undefined;
  return { startMinute: 23 * 60, endMinute: 7 * 60, offsetMinutes: offset };
}

const DETAIL_LIMIT = 1000;

function appendDetail(detail: string | null, line: string): string {
  const next = `${detail ? `${detail}\n` : ""}${line}`;
  return next.slice(-DETAIL_LIMIT);
}
