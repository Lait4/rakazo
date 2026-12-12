import { describe, expect, it } from "vitest";
import type { OwnerPresence } from "./owner-delivery.plan.js";
import {
  channelForPresence,
  delayAfterAttempts,
  formatActivityDigest,
  OWNER_DELIVERY_MAX_ATTEMPTS,
  planOwnerDelivery,
} from "./owner-delivery.plan.js";

const T0 = 1_700_000_000_000;

function presence(over: Partial<OwnerPresence> = {}): OwnerPresence {
  return {
    seenMinutesAgo: 600,
    lastChannel: null,
    hasDevice: true,
    configured: ["app", "chat"],
    ...over,
  };
}

describe("channelForPresence", () => {
  it("picks the channel he was seen on when he was seen just now", () => {
    expect(channelForPresence(presence({ seenMinutesAgo: 3, lastChannel: "chat" }))).toBe("chat");
  });

  it("falls back to the app when he is around and has a device", () => {
    expect(channelForPresence(presence({ seenMinutesAgo: 60, lastChannel: "phone" }))).toBe("app");
  });

  it("takes the first configured channel when he is not around at all", () => {
    expect(
      channelForPresence({
        seenMinutesAgo: null,
        lastChannel: null,
        hasDevice: false,
        configured: ["chat", "app"],
      }),
    ).toBe("chat");
  });

  it("returns null when nothing is configured, and skips an excluded channel", () => {
    expect(channelForPresence(presence({ configured: [] }))).toBeNull();
    expect(channelForPresence(presence(), ["app"])).toBe("chat");
  });
});

describe("delayAfterAttempts", () => {
  it("grows 15m, 1h, 4h, 12h, 24h and holds at the last", () => {
    expect([1, 2, 3, 4, 5, 9].map(delayAfterAttempts)).toEqual([
      900_000, 3_600_000, 14_400_000, 43_200_000, 86_400_000, 86_400_000,
    ]);
  });
});

describe("planOwnerDelivery", () => {
  it("stops for good on an answer or an explicit stop", () => {
    expect(
      planOwnerDelivery({
        status: "answered",
        readAt: null,
        attempts: [],
        presence: presence(),
        now: T0,
      }),
    ).toEqual({ action: "give_up", reason: "answered" });
    expect(
      planOwnerDelivery({
        status: "stopped",
        readAt: null,
        attempts: [],
        presence: presence(),
        now: T0,
      }),
    ).toEqual({ action: "give_up", reason: "stopped-by-owner" });
  });

  it("never tries more than the cap", () => {
    const attempts = Array.from({ length: OWNER_DELIVERY_MAX_ATTEMPTS }, (_, i) => ({
      channel: "app",
      at: T0 - i,
      delivered: false,
    }));
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: null,
        attempts,
        presence: presence(),
        now: T0,
      }),
    ).toEqual({ action: "give_up", reason: "attempts-exhausted" });
  });

  it("does not chase a message he has already read", () => {
    const attempts = [
      { channel: "app", at: T0 - 90_000, delivered: true },
      { channel: "app", at: T0 - 60_000, delivered: true },
    ];
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: T0 - 10_000,
        attempts,
        presence: presence(),
        now: T0,
      }),
    ).toEqual({ action: "give_up", reason: "read-without-answer" });
  });

  it("sends the first attempt to where he is, not to the first channel in the list", () => {
    const plan = planOwnerDelivery({
      status: "waiting",
      readAt: null,
      attempts: [],
      presence: presence({ seenMinutesAgo: 2, lastChannel: "chat" }),
      now: T0,
    });
    expect(plan).toEqual({
      action: "send",
      channel: "chat",
      at: T0,
      reason: "the question went to chat",
    });
  });

  it("waits 15 minutes after a delivered message, then moves on to another channel", () => {
    const attempts = [{ channel: "app", at: T0 - 60_000, delivered: true }];
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: null,
        attempts,
        presence: presence(),
        now: T0,
      }),
    ).toMatchObject({ action: "wait", at: T0 - 60_000 + 900_000 });
    const later = planOwnerDelivery({
      status: "waiting",
      readAt: null,
      attempts,
      presence: presence(),
      now: T0 + 900_000,
    });
    expect(later).toMatchObject({
      action: "send",
      channel: "app",
      reason: "no answer on app; moving to app",
    });
  });

  it("retries an undelivered attempt in five minutes, on the next channel", () => {
    const attempts = [{ channel: "app", at: T0, delivered: false }];
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: null,
        attempts,
        presence: presence(),
        now: T0 + 60_000,
      }),
    ).toMatchObject({ action: "wait", at: T0 + 300_000 });
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: null,
        attempts,
        presence: presence(),
        now: T0 + 300_000,
      }),
    ).toMatchObject({
      action: "send",
      channel: "app",
      reason: "app did not reach him; trying app",
    });
    const attempts2 = [{ channel: "chat", at: T0, delivered: false }];
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: null,
        attempts: attempts2,
        presence: presence(),
        now: T0 + 300_000,
        exclude: ["chat"],
      }),
    ).toMatchObject({ action: "send", channel: "app" });
  });

  it("says so when this install has nowhere to send", () => {
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: null,
        attempts: [],
        presence: presence({ configured: [] }),
        now: T0,
      }),
    ).toEqual({ action: "no-channel", reason: "no channel is configured for this install" });
    expect(
      planOwnerDelivery({
        status: "waiting",
        readAt: null,
        attempts: [],
        presence: presence(),
        now: T0,
        exclude: ["app", "chat"],
      }),
    ).toMatchObject({ action: "no-channel" });
  });
});

describe("formatActivityDigest", () => {
  it("prints numbers, and admits an empty day instead of praising", () => {
    expect(
      formatActivityDigest({
        label: "بوت",
        today: { done: 2, doing: 1, touched: 5 },
        week: { done: 9, doing: 3, touched: 40 },
      }),
    ).toBe(
      '<activity what="بوت">اليوم: أُنجز 2 · قيد العمل 1 · تحرّك 5 | هذا الأسبوع: أُنجز 9 · قيد العمل 3 · تحرّك 40</activity>',
    );
    expect(
      formatActivityDigest({
        label: "بوت",
        today: { done: 0, doing: 0, touched: 0 },
        week: { done: 0, doing: 0, touched: 0 },
      }),
    ).toContain("لا شيء مسجَّل");
  });
});
