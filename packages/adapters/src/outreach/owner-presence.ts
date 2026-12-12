import type { ActivityDigest, OwnerChannelId, OwnerPresence } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { escalationChannel } from "../authority/escalation-delivery.js";

/**
 * Presence is read, never assumed. The chief answering "I told him" is worth nothing; a row that
 * says when the owner was last seen, on which channel, and whether a device can take a push is
 * worth everything. Nothing here guesses beyond its records: an unreadable source contributes
 * nothing and shows as absent, so a missing fact never becomes a comfortable one.
 */

const MINUTE = 60_000;

/** The channels this install can really send through. The app is always here. */
export function configuredOwnerChannels(
  env: Record<string, string | undefined> = process.env,
): OwnerChannelId[] {
  const channels: OwnerChannelId[] = ["app"];
  if (escalationChannel(env)) {
    // One HTTPS relay carries a message to whatever person-to-person app it points at: the
    // adapter is the relay, so a Telegram bot or a mail bridge plugs in without touching this file.
    channels.push("chat");
  }
  if (ownsPushUrl(env)) {
    // A self-hosted push endpoint (ntfy or gotify) is a phone that exists without an account,
    // which is the cheapest real second channel: no relay, no vendor, no credentials to paste.
    channels.push("push");
  }
  if (env.RAKAZO_OWNER_PHONE?.trim() && (escalationChannel(env) || ownsPushUrl(env))) {
    channels.push("phone");
  }
  return channels;
}

/** The owner's own push endpoint: a plain HTTPS URL that takes a title and a body. */
function ownsPushUrl(env: Record<string, string | undefined>): string | null {
  const url = env.RAKAZO_OWNER_PUSH_URL?.trim();
  return url && /^https:\/\//.test(url) ? url : null;
}

export function ownerPushUrl(env: Record<string, string | undefined> = process.env): string | null {
  return ownsPushUrl(env);
}

export type OwnerPresenceReading = OwnerPresence & {
  lastMessageAt: Date | null;
  lastRunAt: Date | null;
  deviceLastSeenAt: Date | null;
  lastDeliveredChannel: OwnerChannelId | null;
};

/** When was the owner actually seen, and where. Minutes, from records only. */
export async function readOwnerPresence(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string; now?: Date },
): Promise<OwnerPresenceReading> {
  const now = input.now ?? new Date();
  const [lastOwnMessage, lastRun, device, lastDelivered] = await Promise.all([
    prisma.message
      .findFirst({
        where: { authorUserId: input.userId, thread: { userId: input.userId } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      })
      .catch(() => null),
    prisma.run
      .findFirst({
        where: { bot: { userId: input.userId, spaceId: input.spaceId } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      })
      .catch(() => null),
    prisma.userDevice
      .findFirst({
        where: { userId: input.userId, revokedAt: null },
        orderBy: { lastSeenAt: "desc" },
        select: { lastSeenAt: true, createdAt: true },
      })
      .catch(() => null),
    prisma.ownerOutreach
      .findFirst({
        where: { userId: input.userId, deliveredAt: { not: null } },
        orderBy: { deliveredAt: "desc" },
        select: { channel: true },
      })
      .catch(() => null),
  ]);
  const lastMessageAt = lastOwnMessage?.createdAt ?? null;
  const lastRunAt = lastRun?.createdAt ?? null;
  const deviceLastSeenAt = device?.lastSeenAt ?? null;
  const seen = [lastMessageAt, lastRunAt, deviceLastSeenAt].filter((at): at is Date => Boolean(at));
  const newest = seen.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const channel = (lastDelivered?.channel ?? null) as OwnerChannelId | null;
  return {
    seenMinutesAgo: newest
      ? Math.max(0, Math.round((now.getTime() - newest.getTime()) / MINUTE))
      : null,
    lastChannel: channel,
    hasDevice: Boolean(device),
    configured: configuredOwnerChannels(),
    lastMessageAt,
    lastRunAt,
    deviceLastSeenAt,
    lastDeliveredChannel: channel,
  };
}

/**
 * What this person did, in numbers, for the header every message carries.
 *
 * For the owner the subject is the space itself: what was finished for him, what is open, and how
 * much actually happened. For a bot it is that bot's own rows. Either way the numbers come from
 * records; a bot that did nothing reads "لا شيء مسجَّل" and cannot write its way out of it.
 */
export async function readActivityDigest(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string; label: string; botId?: string; now?: Date },
): Promise<ActivityDigest> {
  const now = input.now ?? new Date();
  const dayStart = new Date(now.getTime() - 24 * 60 * MINUTE);
  const weekStart = new Date(now.getTime() - 7 * 24 * 60 * MINUTE);
  const ticketScope = input.botId
    ? { spaceId: input.spaceId, assigneeBotId: input.botId, archivedAt: null }
    : { spaceId: input.spaceId, archivedAt: null };
  const touchedScope = {
    spaceId: input.spaceId,
    type: "agent.tool.called",
    ...(input.botId ? { botId: input.botId } : {}),
  };
  const [doneToday, doneWeek, open, touchedToday, touchedWeek] = await Promise.all([
    prisma.ticket
      .count({ where: { ...ticketScope, completedAt: { gte: dayStart } } })
      .catch(() => 0),
    prisma.ticket
      .count({ where: { ...ticketScope, completedAt: { gte: weekStart } } })
      .catch(() => 0),
    prisma.ticket.count({ where: { ...ticketScope, completedAt: null } }).catch(() => 0),
    prisma.event.count({ where: { ...touchedScope, createdAt: { gte: dayStart } } }).catch(() => 0),
    prisma.event
      .count({ where: { ...touchedScope, createdAt: { gte: weekStart } } })
      .catch(() => 0),
  ]);
  return {
    label: input.label,
    today: { done: doneToday, doing: open, touched: touchedToday },
    week: { done: doneWeek, doing: open, touched: touchedWeek },
  };
}
