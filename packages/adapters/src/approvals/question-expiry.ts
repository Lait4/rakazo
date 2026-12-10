import type { JobPublisher, JobTransaction } from "@rakazo/adapter-kit";
import { questionExpireJob } from "@rakazo/adapter-kit";
import { noAnswerNote, ownerAnswerWindowAfterMs } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  closeSupersededOwnerQuestions,
  isTextAnswerableAsk,
  PENDING_ASK_SCAN,
  pendingAskIn,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { wakeRun } from "../runs/wakeups/wake-run.js";

/**
 * Schedules the end of the answer window for the question a run pauses on, in the transaction
 * that pauses it. Every question gets one: the system carries on without an answer instead of
 * standing still, and the note the run reads says plainly that silence approved nothing.
 */
export async function scheduleQuestionExpiry(
  jobs: JobPublisher,
  tx: JobTransaction,
  card: { runId: string },
  now = Date.now(),
): Promise<void> {
  const after = ownerAnswerWindowAfterMs();
  if (after <= 0) return;
  await jobs.enqueueIn(tx, questionExpireJob(card.runId, new Date(now + after)));
}

/**
 * Closes a question whose window has passed if it is still unanswered, and resumes the run with a
 * note in place of an answer. Returns false when the run was answered, moved on, or its card is an
 * approval or a secret request, which have their own rules.
 */
export async function expireQuestionCard(
  deps: { prisma: PrismaClient; events: ThreadEvents; jobs: JobPublisher },
  input: { runId: string },
  now = Date.now(),
): Promise<boolean> {
  const after = ownerAnswerWindowAfterMs();
  if (after <= 0) return false;
  const run = await deps.prisma.run.findUnique({
    where: { id: input.runId },
    select: { status: true, spaceId: true, userId: true, updatedAt: true },
  });
  // A run that already moved on is not waiting on the owner any more, so its question can never
  // be answered: the ledger row would say "waiting" forever. Past its window, silence is the truth.
  if (run?.status !== "waiting_input") {
    await closeSupersededOwnerQuestions(deps.prisma, input, now);
    return false;
  }
  // The window runs from the pause, so a job that fires early waits for the next delivery.
  if (now - run.updatedAt.getTime() < after) return false;
  const messages = await deps.prisma.message.findMany({
    where: { runId: input.runId, role: "bot" },
    orderBy: { createdAt: "desc" },
    take: PENDING_ASK_SCAN,
    select: { id: true, threadId: true, blocks: true },
  });
  const card = messages.find((message) => {
    const pending = pendingAskIn(message);
    return pending && isTextAnswerableAsk(pending.ask);
  });
  if (!card) {
    await closeSupersededOwnerQuestions(deps.prisma, input, now);
    return false;
  }
  const pending = pendingAskIn(card);
  if (!pending) return false;
  const answered = await deps.events.answerRunInput({
    spaceId: run.spaceId,
    threadId: card.threadId,
    runId: input.runId,
    messageId: card.id,
    answeredByUserId: run.userId,
    answer: noAnswerNote(pending.ask.text, after),
    expired: true,
  });
  if (!answered) return false;
  getLogger().info("question.expired", {
    "run.id": input.runId,
    "space.id": run.spaceId,
    "answer.window_ms": after,
  });
  await wakeRun(deps.jobs, input.runId);
  return true;
}
