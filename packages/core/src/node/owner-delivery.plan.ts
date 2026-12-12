/**
 * Reaching the owner is a plan with a proof, not a hope. A question leaves the chief once and is
 * then either answered, or followed up on the channel the owner is present on now, or reported as
 * not delivered. The ladder is time-based and stops on its own; nothing here calls a model, and
 * nothing assumes a reply that never came.
 *
 * The shape follows documented escalation practice rather than invention: an escalation policy is
 * a list of rules where each rule has a timeout, and the target moves down the list when nobody
 * acknowledges within it, repeating a bounded number of times (PagerDuty, "Escalation Policy
 * Basics"). Retries between attempts grow, with jitter, because a fixed interval retries in step
 * and a long one wastes the window (AWS Architecture Blog, "Exponential Backoff And Jitter").
 */

/** Where a message can go, most immediate first. `chat` is a person-to-person app, `phone` is SMS. */
export const OWNER_CHANNEL_ORDER = ["app", "chat", "phone"] as const;
export type OwnerChannelId = (typeof OWNER_CHANNEL_ORDER)[number];

/** Six attempts: the first message plus five follow-ups. */
export const OWNER_DELIVERY_MAX_ATTEMPTS = 6;

/** Wait after each attempt: 15m, 1h, 4h, 12h, 24h. The last attempt is followed by nothing. */
export const OWNER_DELIVERY_DELAYS_MS = [900_000, 3_600_000, 14_400_000, 43_200_000, 86_400_000];

/** An attempt that did not reach the owner is retried sooner than one that did and went unanswered. */
export const OWNER_RETRY_UNDELIVERED_MS = 300_000;

/** Eyes on the screen this recently means the app is where he is, not his phone. */
const PRESENT_MINUTES = 15;

/** Seen anywhere this recently: he is around, so a delivered-and-read message is not chased. */
const AROUND_MINUTES = 120;

export type OwnerPresence = {
  /** Minutes since the owner was last seen anywhere: a message, a run, a device ping. null = never. */
  seenMinutesAgo: number | null;
  /** The channel he was last seen on, when that is known. */
  lastChannel: OwnerChannelId | null;
  /** A registered device exists, so a push can plausibly land. A guess, not a proof. */
  hasDevice: boolean;
  /** The channels this install can actually send through. */
  configured: OwnerChannelId[];
};

export type DeliveryAttempt = {
  channel: string;
  /** Epoch milliseconds. */
  at: number;
  delivered: boolean;
};

export type OwnerDeliveryPlan =
  | { action: "send"; channel: OwnerChannelId; at: number; reason: string }
  | { action: "wait"; at: number; reason: string }
  | { action: "give_up"; reason: OwnerDeliveryStop }
  | { action: "no-channel"; reason: string };

/** Named for this ladder: `StopReason` in the search campaign is a different list. */
export type OwnerDeliveryStop =
  | "answered"
  | "stopped-by-owner"
  | "attempts-exhausted"
  | "read-without-answer";

/**
 * The channel the owner is most likely on right now. Presence beats preference: a ladder that
 * starts at the app for someone who has not opened it in a week is a ladder that starts nowhere.
 */
export function channelForPresence(
  presence: OwnerPresence,
  exclude: string[] = [],
): OwnerChannelId | null {
  const usable = presence.configured.filter((channel) => !exclude.includes(channel));
  if (usable.length === 0) return null;
  const seen = presence.seenMinutesAgo;
  const recent = seen !== null && seen <= PRESENT_MINUTES;
  if (recent && presence.lastChannel && usable.includes(presence.lastChannel)) {
    return presence.lastChannel;
  }
  if (seen !== null && seen <= AROUND_MINUTES && presence.hasDevice && usable.includes("app")) {
    return "app";
  }
  return usable[0] ?? null;
}

/** How long to wait after the given number of attempts. */
export function delayAfterAttempts(attempts: number): number {
  const index = Math.min(Math.max(attempts - 1, 0), OWNER_DELIVERY_DELAYS_MS.length - 1);
  return OWNER_DELIVERY_DELAYS_MS[index]!;
}

/**
 * The one decision the sweep needs: send now through this channel, wait until that moment, stop,
 * or admit that this install has nowhere to send.
 *
 * `exclude` holds channels that failed for this question already, so a failing channel does not
 * take every turn; when all are excluded the plan gives up rather than repeating the same failure.
 */
export function planOwnerDelivery(input: {
  status: string;
  readAt: number | null;
  attempts: DeliveryAttempt[];
  presence: OwnerPresence;
  now: number;
  exclude?: string[];
}): OwnerDeliveryPlan {
  const { status, attempts, presence, now } = input;
  if (status === "answered") return { action: "give_up", reason: "answered" };
  if (status === "stopped" || status === "cancelled" || status === "failed") {
    return { action: "give_up", reason: "stopped-by-owner" };
  }
  if (attempts.length >= OWNER_DELIVERY_MAX_ATTEMPTS) {
    return { action: "give_up", reason: "attempts-exhausted" };
  }
  if (input.readAt !== null && attempts.length >= 2) {
    return { action: "give_up", reason: "read-without-answer" };
  }
  const last = attempts.at(-1) ?? null;
  const waitMs = last
    ? last.delivered
      ? delayAfterAttempts(attempts.length)
      : OWNER_RETRY_UNDELIVERED_MS
    : 0;
  const nextAt = last ? last.at + waitMs : now;
  if (now < nextAt) {
    return {
      action: "wait",
      at: nextAt,
      reason: last?.delivered ? "delivered-and-unanswered" : "last-attempt-did-not-reach",
    };
  }
  const channel = channelForPresence(presence, input.exclude ?? []);
  if (!channel) {
    return { action: "no-channel", reason: "no channel is configured for this install" };
  }
  return {
    action: "send",
    channel,
    at: now,
    reason: last
      ? last.delivered
        ? `no answer on ${last.channel}; moving to ${channel}`
        : `${last.channel} did not reach him; trying ${channel}`
      : `the question went to ${channel}`,
  };
}

/**
 * The header every message to a person carries: what he did today and this week, in numbers.
 * It is read from records, so a bot cannot say "I was working" into a summary that nobody counted.
 */
export type ActivityDigest = {
  label: string;
  today: { done: number; doing: number; touched: number };
  week: { done: number; doing: number; touched: number };
};

export function formatActivityDigest(digest: ActivityDigest): string {
  const line = (span: "today" | "week") => {
    const { done, doing, touched } = digest[span];
    if (done === 0 && doing === 0 && touched === 0)
      return span === "today" ? "اليوم: لا شيء مسجَّل" : "هذا الأسبوع: لا شيء مسجَّل";
    const parts = [`أُنجز ${done}`, `قيد العمل ${doing}`, `تحرّك ${touched}`];
    return `${span === "today" ? "اليوم" : "هذا الأسبوع"}: ${parts.join(" · ")}`;
  };
  return `<activity what="${digest.label}">${line("today")} | ${line("week")}</activity>`;
}
