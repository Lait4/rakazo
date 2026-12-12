import type { PrismaClient } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deliverOwnerQuestion,
  listDeliveryAttempts,
  sweepOwnerDeliveries,
  withOwnerLock,
} from "./owner-delivery.js";

const NOW = new Date("2026-12-12T18:00:00.000Z");

function outreach(over: Record<string, unknown> = {}) {
  return {
    id: "out1",
    spaceId: "space1",
    userId: "user1",
    status: "waiting",
    askMessageId: "msg1",
    readAt: null as Date | null,
    detail: null as string | null,
    ...over,
  };
}

type MockDb = Record<
  "ownerOutreach" | "escalationDelivery" | "message" | "run" | "userDevice" | "ticket" | "event",
  Record<string, ReturnType<typeof vi.fn>>
> & { $queryRaw: ReturnType<typeof vi.fn>; $executeRaw: ReturnType<typeof vi.fn> };

function fakePrisma(): MockDb {
  const base: MockDb = {
    ownerOutreach: {
      findUnique: vi.fn(async (_args?: unknown) => outreach()),
      findFirst: vi.fn(async (_args?: unknown) => null),
      updateMany: vi.fn(async (_args?: unknown) => ({ count: 1 })),
      findMany: vi.fn(async (_args?: unknown) => []),
    },
    escalationDelivery: {
      findMany: vi.fn(async (_args?: unknown) => []),
      create: vi.fn(async (_args?: unknown) => ({})),
    },
    message: {
      findFirst: vi.fn(async (_args?: unknown) => null),
      findUnique: vi.fn(async (_args?: unknown) => ({
        blocks: [{ kind: "text", text: "هل تقدر تبدأ اليوم؟" }],
      })),
    },
    run: { findFirst: vi.fn(async (_args?: unknown) => null) },
    userDevice: { findFirst: vi.fn(async (_args?: unknown) => null) },
    ticket: { count: vi.fn(async (_args?: unknown) => 0) },
    event: { count: vi.fn(async (_args?: unknown) => 0) },
    // Advisory locks answer as Postgres would: the first sweep takes the question.
    $queryRaw: vi.fn(async (_args?: unknown) => [{ locked: true }]),
    $executeRaw: vi.fn(async (_args?: unknown) => 1),
  };
  return base;
}

type Fake = ReturnType<typeof fakePrisma>;

/** The arguments of the last call, whatever the mock's generic signature says. */
function lastArgs(
  fn: unknown,
): Record<string, never> & { data?: Record<string, unknown>; where?: Record<string, unknown> } {
  const calls = (fn as { mock: { calls: unknown[][] } }).mock.calls;
  return (calls[calls.length - 1]?.[0] ?? {}) as never;
}

const asDeps = (prisma: Fake) => ({ prisma: prisma as unknown as PrismaClient });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("deliverOwnerQuestion", () => {
  it("delivers on the app, writes the attempt, and records the confirmation", async () => {
    const prisma = fakePrisma();
    const step = await deliverOwnerQuestion(asDeps(prisma), { outreachId: "out1", now: NOW });
    expect(step).toEqual({ action: "send", channel: "app", delivered: true, error: null });
    expect(prisma.escalationDelivery.create).toHaveBeenCalledOnce();
    const created = lastArgs(prisma.escalationDelivery.create).data!;
    expect(created.reason).toContain("owner_outreach=out1 attempt=1");
    expect(created.text).toContain("هل تقدر تبدأ اليوم؟");
    expect(created.text).toContain("<activity");
    expect(created.delivered).toBe(true);
    const update = lastArgs(prisma.ownerOutreach.updateMany).data!;
    expect(update.deliveredAt).toEqual(NOW);
    expect(update.channel).toBe("app");
    expect(update.detail).toContain("confirmation app");
  });

  it("does not claim delivery when the question is no longer in the thread", async () => {
    const prisma = fakePrisma();
    prisma.message.findUnique = vi.fn(async (_args?: unknown) => null);
    const step = await deliverOwnerQuestion(asDeps(prisma), { outreachId: "out1", now: NOW });
    expect(step).toMatchObject({ action: "send", channel: "app", delivered: false });
    const created = lastArgs(prisma.escalationDelivery.create).data!;
    expect(created.delivered).toBe(false);
    expect(lastArgs(prisma.ownerOutreach.updateMany).data!.deliveredAt).toBeUndefined();
  });

  it("stops on an answer and writes no attempt", async () => {
    const prisma = fakePrisma();
    prisma.ownerOutreach.findUnique = vi.fn(async (_args?: unknown) =>
      outreach({ status: "answered" }),
    );
    const step = await deliverOwnerQuestion(asDeps(prisma), { outreachId: "out1", now: NOW });
    expect(step).toEqual({ action: "give_up", reason: "answered" });
    expect(prisma.escalationDelivery.create).not.toHaveBeenCalled();
    expect(prisma.ownerOutreach.updateMany).not.toHaveBeenCalled();
  });

  it("goes to the app first even when a relay is configured, because the ladder starts where he is", async () => {
    vi.stubEnv("RAKAZO_ESCALATION_URL", "https://relay.example/hook");
    const fetchMock = vi.fn(async () => ({ ok: true, status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const prisma = fakePrisma();
    const step = await deliverOwnerQuestion(asDeps(prisma), { outreachId: "out1", now: NOW });
    expect(step).toMatchObject({ action: "send", channel: "app" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await listDeliveryAttempts(prisma as unknown as PrismaClient, "out1")).toEqual([]);
  });

  it("goes to the owner's own push endpoint and records the answer it got", async () => {
    vi.stubEnv("RAKAZO_OWNER_PUSH_URL", "https://ntfy.example/owner-topic");
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const prisma = fakePrisma();
    prisma.escalationDelivery.findMany = vi.fn(async (_args?: unknown) => [
      {
        channel: "app",
        delivered: false,
        error: "no answer",
        createdAt: new Date(NOW.getTime() - 600_000),
      },
    ]);
    const step = await deliverOwnerQuestion(asDeps(prisma), { outreachId: "out1", now: NOW });
    expect(step).toMatchObject({ action: "send", channel: "push", delivered: true });
    const created = lastArgs(prisma.escalationDelivery.create).data!;
    expect(created.channel).toBe("push");
    expect(created.httpStatus).toBe(200);
    expect(created.delivered).toBe(true);
  });

  it("says not delivered when the push endpoint refuses, and keeps the question waiting", async () => {
    vi.stubEnv("RAKAZO_OWNER_PUSH_URL", "https://ntfy.example/owner-topic");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 403 })),
    );
    const prisma = fakePrisma();
    prisma.escalationDelivery.findMany = vi.fn(async (_args?: unknown) => [
      {
        channel: "app",
        delivered: false,
        error: "no answer",
        createdAt: new Date(NOW.getTime() - 600_000),
      },
    ]);
    const step = await deliverOwnerQuestion(asDeps(prisma), { outreachId: "out1", now: NOW });
    expect(step).toMatchObject({ action: "send", channel: "push", delivered: false });
    expect(lastArgs(prisma.escalationDelivery.create).data!.delivered).toBe(false);
  });

  it("holds a question through the owner's night and writes no attempt", async () => {
    vi.stubEnv("RAKAZO_OWNER_TZ_OFFSET_MINUTES", "0");
    const prisma = fakePrisma();
    const night = new Date("2026-12-12T23:30:00.000Z");
    const step = await deliverOwnerQuestion(asDeps(prisma), { outreachId: "out1", now: night });
    expect(step).toEqual({ action: "wait", at: Date.UTC(2026, 11, 13, 7) });
    expect(prisma.escalationDelivery.create).not.toHaveBeenCalled();
  });

  it("reports a missing question row instead of inventing one", async () => {
    const prisma = fakePrisma();
    prisma.ownerOutreach.findUnique = vi.fn(async (_args?: unknown) => null);
    expect(await deliverOwnerQuestion(asDeps(prisma), { outreachId: "gone" })).toEqual({
      action: "missing",
    });
  });
});

describe("sweepOwnerDeliveries", () => {
  it("counts what it did, question by question", async () => {
    const prisma = fakePrisma();
    prisma.ownerOutreach.findMany = vi.fn(async (_args?: unknown) => [{ id: "out1" }]);
    const counts = await sweepOwnerDeliveries(asDeps(prisma), { now: NOW });
    expect(counts).toEqual({
      considered: 1,
      sent: 1,
      waited: 0,
      stopped: 0,
      noChannel: 0,
      skipped: 0,
    });
  });

  it("skips a question another replica holds instead of sending it twice", async () => {
    const prisma = fakePrisma();
    prisma.ownerOutreach.findMany = vi.fn(async (_args?: unknown) => [{ id: "out1" }]);
    prisma.$queryRaw = vi.fn(async (_args?: unknown) => [{ locked: false }]);
    const counts = await sweepOwnerDeliveries(asDeps(prisma), { now: NOW });
    expect(counts).toMatchObject({ considered: 1, sent: 0, skipped: 1 });
    expect(prisma.escalationDelivery.create).not.toHaveBeenCalled();
  });

  it("still delivers when the database has no advisory locks", async () => {
    const prisma = fakePrisma();
    prisma.$queryRaw = vi.fn(async () => {
      throw new Error("function pg_try_advisory_lock does not exist");
    });
    const step = await withOwnerLock(asDeps(prisma).prisma, "out1", async () => "sent");
    expect(step).toBe("sent");
  });

  it("survives one failing question and still handles the rest", async () => {
    const prisma = fakePrisma();
    prisma.ownerOutreach.findMany = vi.fn(async (_args?: unknown) => [{ id: "a" }, { id: "b" }]);
    prisma.ownerOutreach.findUnique = vi
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce(outreach({ id: "b" }));
    const counts = await sweepOwnerDeliveries(asDeps(prisma), { now: NOW });
    expect(counts.considered).toBe(2);
    expect(counts.sent).toBe(1);
  });
});
