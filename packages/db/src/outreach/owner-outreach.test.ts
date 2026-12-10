import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import {
  closeSupersededOwnerQuestions,
  markOwnerAnswered,
  markOwnerExpired,
  ownerOutreachSummary,
  recordOwnerQuestion,
} from "./owner-outreach.js";

const original = process.env.ANSWER_WINDOW_EXPIRE_AFTER_MS;
afterEach(() => {
  if (original === undefined) delete process.env.ANSWER_WINDOW_EXPIRE_AFTER_MS;
  else process.env.ANSWER_WINDOW_EXPIRE_AFTER_MS = original;
});

function ledger() {
  const create = vi.fn(async (_args: { data: Record<string, unknown> }) => ({}));
  const updateMany = vi.fn(async (_args: unknown) => ({ count: 1 }));
  return { ownerOutreach: { create, updateMany }, create, updateMany };
}

describe("recordOwnerQuestion", () => {
  it("writes a waiting row with the answer window as its deadline", async () => {
    delete process.env.ANSWER_WINDOW_EXPIRE_AFTER_MS;
    const tx = ledger();
    const now = Date.parse("2026-12-09T00:00:00Z");
    await recordOwnerQuestion(
      tx as never,
      {
        spaceId: "space-1",
        userId: "user-1",
        runId: "run-1",
        threadId: "thread-1",
        askMessageId: "message-1",
        text: "هل أنشر التقرير؟",
      },
      now,
    );
    const data = tx.create.mock.calls[0]![0].data as Record<string, unknown> & { deadline: Date };
    expect(data).toMatchObject({
      status: "waiting",
      evidence: "none",
      channel: "app",
      spaceId: "space-1",
      userId: "user-1",
      runId: "run-1",
      threadId: "thread-1",
      askMessageId: "message-1",
    });
    expect(data.deadline.getTime()).toBe(now + 12 * 60 * 60 * 1000);
  });

  it("leaves the deadline empty when the window is turned off", async () => {
    process.env.ANSWER_WINDOW_EXPIRE_AFTER_MS = "0";
    const tx = ledger();
    await recordOwnerQuestion(tx as never, {
      spaceId: "space-1",
      userId: "user-1",
      runId: "run-1",
      threadId: "thread-1",
      askMessageId: "message-1",
    });
    expect((tx.create.mock.calls[0]![0].data as { deadline: Date | null }).deadline).toBeNull();
  });

  it("writes nothing into a partial client without the ledger", async () => {
    await expect(
      recordOwnerQuestion({} as never, {
        spaceId: "space-1",
        userId: "user-1",
        runId: "run-1",
        threadId: "thread-1",
        askMessageId: "message-1",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("closing a waiting row", () => {
  it("records an answer as explicit understanding, not as a delivery receipt", async () => {
    const tx = ledger();
    await markOwnerAnswered(tx as never, { runId: "run-1" });
    expect(tx.updateMany).toHaveBeenCalledWith({
      where: { runId: "run-1", status: "waiting" },
      data: { status: "answered", evidence: "explicit", understoodAt: expect.any(Date) },
    });
  });

  it("records an expiry as silence: no evidence, no understanding", async () => {
    const tx = ledger();
    await markOwnerExpired(tx as never, { runId: "run-1" });
    expect(tx.updateMany).toHaveBeenCalledWith({
      where: { runId: "run-1", status: "waiting" },
      data: { status: "expired", evidence: "none", understoodAt: null },
    });
  });

  it("closes a question its run moved past, once the window has passed", async () => {
    const tx = ledger();
    const now = Date.parse("2026-12-10T12:00:00Z");
    await expect(closeSupersededOwnerQuestions(tx as never, { runId: "run-1" }, now)).resolves.toBe(
      1,
    );
    expect(tx.updateMany).toHaveBeenCalledWith({
      where: {
        runId: "run-1",
        status: "waiting",
        deadline: { lte: new Date(now) },
      },
      data: { status: "expired", evidence: "none", understoodAt: null },
    });
  });

  it("leaves a superseded question inside its window alone", async () => {
    const tx = {
      ownerOutreach: {
        create: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
    };
    await expect(closeSupersededOwnerQuestions(tx as never, { runId: "run-1" })).resolves.toBe(0);
  });
});

describe("ownerOutreachSummary", () => {
  function prisma(rows: Array<{ status: string; createdAt: Date; understoodAt: Date | null }>) {
    return {
      ownerOutreach: { findMany: vi.fn(async () => rows) },
    } as unknown as PrismaClient;
  }

  it("counts outcomes and takes the median answer time", async () => {
    const start = Date.parse("2026-12-09T00:00:00Z");
    const at = (minutes: number) => new Date(start + minutes * 60_000);
    const report = await ownerOutreachSummary(
      prisma([
        { status: "answered", createdAt: at(0), understoodAt: at(10) },
        { status: "answered", createdAt: at(0), understoodAt: at(30) },
        { status: "answered", createdAt: at(0), understoodAt: at(20) },
        { status: "expired", createdAt: at(0), understoodAt: null },
        { status: "waiting", createdAt: at(0), understoodAt: null },
      ]),
      { spaceId: "space-1", userId: "user-1" },
    );
    expect(report).toEqual({
      asked: 5,
      answered: 3,
      expired: 1,
      waiting: 1,
      medianAnswerMs: 20 * 60_000,
    });
  });

  it("reports no median when nothing was answered", async () => {
    const report = await ownerOutreachSummary(
      prisma([{ status: "expired", createdAt: new Date(), understoodAt: null }]),
      { spaceId: "space-1", userId: "user-1" },
    );
    expect(report.medianAnswerMs).toBeNull();
  });
});
