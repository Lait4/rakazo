import { describe, expect, it, vi } from "vitest";
import { chiefPulse } from "./chief-pulse.js";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const SINCE = new Date("2026-12-01T09:00:00.000Z");

type Rows = {
  requests?: number;
  hires?: number;
  failed?: number;
  stuck?: number;
  openTickets?: number;
  staleTickets?: number;
  messages?: number;
  agendaDue?: number;
};

function fakeDb(rows: Rows = {}) {
  const count = (value: number) => vi.fn(async () => value);
  return {
    workRequest: { count: count(rows.requests ?? 0) },
    hireRequest: { count: count(rows.hires ?? 0) },
    run: {
      count: vi.fn(async (args: { where: { status?: unknown } }) =>
        typeof args.where.status === "string" ? (rows.failed ?? 0) : (rows.stuck ?? 0),
      ),
    },
    ticket: {
      count: vi.fn(async (args: { where: { updatedAt?: unknown } }) =>
        args.where.updatedAt ? (rows.staleTickets ?? 0) : (rows.openTickets ?? 0),
      ),
    },
    message: { count: count(rows.messages ?? 0) },
    chiefAgendaItem: { count: count(rows.agendaDue ?? 0) },
  };
}

const input = {
  spaceId: "space-1",
  botId: "chief-1",
  threadId: "thread-1",
  since: SINCE,
  now: NOW,
};

describe("chiefPulse", () => {
  it("stays asleep on a quiet space and still reports the numbers", async () => {
    const pulse = await chiefPulse(fakeDb() as never, input);
    expect(pulse.wake).toBe(false);
    expect(pulse.counts).toMatchObject({ requests: 0, failed: 0, messages: 0 });
    expect(pulse.digest).toContain("رسائل جديدة في محادثتك: 0");
    expect(pulse.digest).toContain(SINCE.toISOString());
  });

  it("wakes on a failure after the watermark and only counts those", async () => {
    const db = fakeDb({ failed: 1 });
    const pulse = await chiefPulse(db as never, input);
    expect(pulse.wake).toBe(true);
    expect(db.run.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "failed", updatedAt: { gte: SINCE } }),
      }),
    );
    expect(pulse.digest).toContain("تشغيلات فاشلة: 1");
  });

  it("treats open tickets as background, and stale ones as news", async () => {
    expect((await chiefPulse(fakeDb({ openTickets: 4 }) as never, input)).wake).toBe(false);
    expect((await chiefPulse(fakeDb({ staleTickets: 1 }) as never, input)).wake).toBe(true);
  });

  it("wakes for an unanswered request, a hire, a stuck run or a new message", async () => {
    for (const row of ["requests", "hires", "stuck", "messages", "agendaDue"] as const) {
      const pulse = await chiefPulse(fakeDb({ [row]: 1 }) as never, input);
      expect(pulse.wake, row).toBe(true);
    }
  });

  it("wakes only for an agenda item the chief itself dated", async () => {
    const db = fakeDb({ agendaDue: 1 });
    const pulse = await chiefPulse(db as never, input);
    expect(pulse.wake).toBe(true);
    expect(db.chiefAgendaItem.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          spaceId: "space-1",
          botId: "chief-1",
          status: "open",
          reopenAt: { not: null, lte: NOW },
        },
      }),
    );
    expect(pulse.digest).toContain("بنود أجندتك المستحقة: 1");
  });

  it("never treats the chief's own replies as news", async () => {
    const db = fakeDb();
    await chiefPulse(db as never, input);
    expect(db.message.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          threadId: "thread-1",
          OR: [{ botId: null }, { botId: { not: "chief-1" } }],
        }),
      }),
    );
  });
});
