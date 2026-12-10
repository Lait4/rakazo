import type { JobPublisher } from "@rakazo/adapter-kit";
import { noAnswerNote } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { expireQuestionCard, scheduleQuestionExpiry } from "./question-expiry.js";

const HOUR = 60 * 60 * 1000;

function askBlock(overrides: Record<string, unknown> = {}) {
  return { kind: "ask", text: "هل أنشر التقرير؟", status: "pending", ...overrides };
}

function deps(options: {
  status?: string;
  updatedAt?: Date;
  blocks?: unknown[];
  answerRunInput?: ReturnType<typeof vi.fn>;
}) {
  const updateMany = vi.fn(async (_args: unknown) => ({ count: 1 }));
  const prisma = {
    run: {
      findUnique: vi.fn(async () => ({
        status: options.status ?? "waiting_input",
        spaceId: "space-1",
        userId: "user-1",
        updatedAt: options.updatedAt ?? new Date(Date.now() - 13 * HOUR),
      })),
    },
    message: {
      findMany: vi.fn(async () => [
        { id: "message-1", threadId: "thread-1", blocks: options.blocks ?? [askBlock()] },
      ]),
    },
    ownerOutreach: { updateMany },
  };
  const events = {
    answerRunInput: options.answerRunInput ?? vi.fn(async () => true),
  };
  const jobs = { enqueue: vi.fn(async () => undefined), enqueueIn: vi.fn(async () => undefined) };
  return {
    prisma,
    events,
    jobs,
    ownerOutreachUpdate: updateMany,
  } as unknown as {
    prisma: PrismaClient;
    events: ThreadEvents;
    jobs: JobPublisher & { enqueue: ReturnType<typeof vi.fn>; enqueueIn: ReturnType<typeof vi.fn> };
    ownerOutreachUpdate: ReturnType<typeof vi.fn>;
  };
}

describe("scheduleQuestionExpiry", () => {
  it("enqueues the close of the window in the pausing transaction", async () => {
    const d = deps({});
    await scheduleQuestionExpiry(d.jobs, {} as never, { runId: "run-1" }, 0);
    expect(d.jobs.enqueueIn).toHaveBeenCalledOnce();
    const [tx, job] = d.jobs.enqueueIn.mock.calls[0]!;
    expect(tx).toEqual({});
    expect(job.name).toBe("question.expire");
    expect(job.payload).toEqual({ runId: "run-1" });
    expect(job.replaceKey).toBe("question.expire:run-1");
    expect(job.availableAt.getTime()).toBeGreaterThan(0);
  });
});

describe("expireQuestionCard", () => {
  it("answers the question with the no-answer note and wakes the run", async () => {
    const d = deps({});
    await expect(expireQuestionCard(d, { runId: "run-1" })).resolves.toBe(true);
    const call = (d.events.answerRunInput as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call).toMatchObject({
      spaceId: "space-1",
      threadId: "thread-1",
      runId: "run-1",
      messageId: "message-1",
      answeredByUserId: "user-1",
      expired: true,
    });
    expect(call.answer).toBe(noAnswerNote("هل أنشر التقرير؟", 12 * HOUR));
    expect(d.jobs.enqueue).toHaveBeenCalledOnce();
  });

  it("leaves a run that was answered or moved on alone", async () => {
    const answerRunInput = vi.fn(async () => true);
    const d = deps({ status: "running", answerRunInput });
    await expect(expireQuestionCard(d, { runId: "run-1" })).resolves.toBe(false);
    expect(answerRunInput).not.toHaveBeenCalled();
    expect(d.jobs.enqueue).not.toHaveBeenCalled();
  });

  it("closes the ledger of a question its run moved past, so it never says waiting forever", async () => {
    const answerRunInput = vi.fn(async () => true);
    const d = deps({ status: "completed", answerRunInput });
    await expect(expireQuestionCard(d, { runId: "run-1" })).resolves.toBe(false);
    expect(d.ownerOutreachUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ runId: "run-1", status: "waiting" }),
        data: { status: "expired", evidence: "none", understoodAt: null },
      }),
    );
  });

  it("waits while the window has not passed yet", async () => {
    const answerRunInput = vi.fn(async () => true);
    const d = deps({ updatedAt: new Date(Date.now() - 60_000), answerRunInput });
    await expect(expireQuestionCard(d, { runId: "run-1" })).resolves.toBe(false);
    expect(answerRunInput).not.toHaveBeenCalled();
  });

  it("leaves approvals and secret requests to their own rules", async () => {
    const answerRunInput = vi.fn(async () => true);
    const d = deps({
      blocks: [
        askBlock({
          approvalEffectId: "effect-1",
          actions: [
            { id: "allow", label: "Allow" },
            { id: "deny", label: "Deny" },
          ],
        }),
      ],
      answerRunInput,
    });
    await expect(expireQuestionCard(d, { runId: "run-1" })).resolves.toBe(false);
    expect(answerRunInput).not.toHaveBeenCalled();
  });

  it("also closes a choice card whose options nobody picked", async () => {
    const answerRunInput = vi.fn(async () => true);
    const d = deps({
      blocks: [
        askBlock({
          actions: [
            { id: "choice-1", label: "الفيروزي" },
            { id: "choice-2", label: "الأزرق" },
          ],
        }),
      ],
      answerRunInput,
    });
    await expect(expireQuestionCard(d, { runId: "run-1" })).resolves.toBe(true);
    const call = (answerRunInput as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.answer).toBe(noAnswerNote("هل أنشر التقرير؟", 12 * HOUR));
    expect(call.expired).toBe(true);
  });

  it("reports that nothing happened when the answer could not be recorded", async () => {
    const answerRunInput = vi.fn(async () => false);
    const d = deps({ answerRunInput });
    await expect(expireQuestionCard(d, { runId: "run-1" })).resolves.toBe(false);
    expect(d.jobs.enqueue).not.toHaveBeenCalled();
  });
});
