import type { PrismaClient } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configuredOwnerChannels,
  readActivityDigest,
  readOwnerPresence,
} from "./owner-presence.js";

const NOW = new Date("2026-12-12T18:00:00.000Z");

type MockDb = Record<
  "ownerOutreach" | "message" | "run" | "userDevice" | "ticket" | "event",
  Record<string, ReturnType<typeof vi.fn>>
>;

function fakePrisma(): MockDb {
  const base: MockDb = {
    message: { findFirst: vi.fn(async () => null) },
    run: { findFirst: vi.fn(async () => null) },
    userDevice: { findFirst: vi.fn(async () => null) },
    ownerOutreach: { findFirst: vi.fn(async () => null) },
    ticket: { count: vi.fn(async () => 0) },
    event: { count: vi.fn(async () => 0) },
  };
  return base;
}

const asClient = (fake: object) => fake as unknown as PrismaClient;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("configuredOwnerChannels", () => {
  it("always has the app, and adds a relay only when one is configured", () => {
    expect(configuredOwnerChannels({})).toEqual(["app"]);
    expect(configuredOwnerChannels({ RAKAZO_ESCALATION_URL: "https://relay.example/x" })).toEqual([
      "app",
      "chat",
    ]);
    expect(
      configuredOwnerChannels({
        RAKAZO_ESCALATION_URL: "https://relay.example/x",
        RAKAZO_OWNER_PHONE: "+100",
      }),
    ).toEqual(["app", "chat", "phone"]);
  });

  it("counts a self-hosted push endpoint as a real second channel", () => {
    expect(configuredOwnerChannels({ RAKAZO_OWNER_PUSH_URL: "https://ntfy.example/t" })).toEqual([
      "app",
      "push",
    ]);
    expect(configuredOwnerChannels({ RAKAZO_OWNER_PUSH_URL: "http://ntfy.example/t" })).toEqual([
      "app",
    ]);
    expect(
      configuredOwnerChannels({
        RAKAZO_OWNER_PUSH_URL: "https://ntfy.example/t",
        RAKAZO_OWNER_PHONE: "+100",
      }),
    ).toEqual(["app", "push", "phone"]);
  });

  it("refuses a relay that is not https", () => {
    expect(configuredOwnerChannels({ RAKAZO_ESCALATION_URL: "http://relay.example/x" })).toEqual([
      "app",
    ]);
  });
});

describe("readOwnerPresence", () => {
  it("reports minutes since the newest sighting and where he was last reached", async () => {
    const prisma = fakePrisma();
    prisma.userDevice.findFirst = vi.fn(async () => ({
      lastSeenAt: new Date(NOW.getTime() - 5 * 60_000),
      createdAt: NOW,
    }));
    prisma.ownerOutreach.findFirst = vi.fn(async () => ({ channel: "chat" }));
    const presence = await readOwnerPresence(asClient(prisma), {
      spaceId: "space1",
      userId: "user1",
      now: NOW,
    });
    expect(presence.seenMinutesAgo).toBe(5);
    expect(presence.hasDevice).toBe(true);
    expect(presence.lastChannel).toBe("chat");
    expect(presence.lastDeliveredChannel).toBe("chat");
  });

  it("says never seen instead of guessing when no record answers", async () => {
    const presence = await readOwnerPresence(asClient(fakePrisma()), {
      spaceId: "space1",
      userId: "user1",
      now: NOW,
    });
    expect(presence.seenMinutesAgo).toBeNull();
    expect(presence.hasDevice).toBe(false);
    expect(presence.lastChannel).toBeNull();
  });

  it("keeps reading when one source fails: a missing fact is absent, not invented", async () => {
    const prisma = fakePrisma();
    prisma.run.findFirst = vi.fn(async () => {
      throw new Error("relation does not exist");
    });
    prisma.message.findFirst = vi.fn(async () => ({
      createdAt: new Date(NOW.getTime() - 60 * 60_000),
    }));
    const presence = await readOwnerPresence(asClient(prisma), {
      spaceId: "space1",
      userId: "user1",
      now: NOW,
    });
    expect(presence.seenMinutesAgo).toBe(60);
  });
});

describe("readActivityDigest", () => {
  it("counts finished, open and touched for the day and the week", async () => {
    const prisma = fakePrisma();
    prisma.ticket.count = vi.fn(async () => 2);
    prisma.event.count = vi.fn(async () => 7);
    const digest = await readActivityDigest(asClient(prisma), {
      spaceId: "space1",
      userId: "user1",
      label: "ما جرى لك",
      now: NOW,
    });
    expect(digest.today).toEqual({ done: 2, doing: 2, touched: 7 });
    expect(digest.week).toEqual({ done: 2, doing: 2, touched: 7 });
    expect(digest.label).toBe("ما جرى لك");
  });

  it("reads a bot's own rows when a bot is the subject", async () => {
    const prisma = fakePrisma();
    await readActivityDigest(asClient(prisma), {
      spaceId: "space1",
      userId: "user1",
      label: "بوت",
      botId: "bot1",
      now: NOW,
    });
    const [countArgs] = prisma.event.count!.mock.calls[0] as [{ where: Record<string, unknown> }];
    expect(countArgs.where).toMatchObject({
      spaceId: "space1",
      botId: "bot1",
      type: "agent.tool.called",
    });
  });
});
