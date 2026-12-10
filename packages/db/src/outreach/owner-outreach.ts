import { ownerAnswerWindowAfterMs } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";

type Tx = Prisma.TransactionClient;

/** A partial test client may not carry the ledger; production always does (the client is generated). */
function ledgerIn(tx: Tx) {
  return (tx as Tx & { ownerOutreach?: Tx["ownerOutreach"] }).ownerOutreach;
}

/**
 * Records that a question went out to the owner, with the window after which it expires.
 * Nothing beyond "waiting" is claimed: the sender has no proof the owner saw it.
 */
export async function recordOwnerQuestion(
  tx: Tx,
  input: {
    spaceId: string;
    userId: string;
    runId: string;
    threadId: string;
    askMessageId: string;
    text?: string;
  },
  now = Date.now(),
): Promise<void> {
  const ledger = ledgerIn(tx);
  if (!ledger) return;
  const windowMs = ownerAnswerWindowAfterMs();
  await ledger.create({
    data: {
      spaceId: input.spaceId,
      userId: input.userId,
      runId: input.runId,
      threadId: input.threadId,
      askMessageId: input.askMessageId,
      channel: "app",
      status: "waiting",
      evidence: "none",
      deadline: windowMs > 0 ? new Date(now + windowMs) : null,
      detail: input.text?.slice(0, 500),
    },
  });
}

/**
 * The owner answered (or dismissed) the question: that answer is the proof of understanding.
 * A keyed run has one waiting row; a second answer for the same run changes nothing.
 */
export async function markOwnerAnswered(
  tx: Tx,
  input: { runId: string; at?: Date },
): Promise<void> {
  const ledger = ledgerIn(tx);
  if (!ledger) return;
  const at = input.at ?? new Date();
  await ledger.updateMany({
    where: { runId: input.runId, status: "waiting" },
    data: {
      status: "answered",
      evidence: "explicit",
      understoodAt: at,
    },
  });
}

/**
 * The window passed with no answer. The question reached the owner only as far as the app can
 * prove — it was written, and nothing more — so understanding stays unproven.
 */
export async function markOwnerExpired(tx: Tx, input: { runId: string; at?: Date }): Promise<void> {
  const ledger = ledgerIn(tx);
  if (!ledger) return;
  await ledger.updateMany({
    where: { runId: input.runId, status: "waiting" },
    data: { status: "expired", evidence: "none", understoodAt: null },
  });
}

/**
 * A run that moved on without an answer leaves its row saying "waiting" for a question nobody can
 * answer any more — a claim the ledger cannot keep. Once the window has passed, silence is the
 * truth, so the row is closed as silence. Rows still inside their window stay waiting.
 */
export async function closeSupersededOwnerQuestions(
  prisma: PrismaClient,
  input: { runId: string },
  now = Date.now(),
): Promise<number> {
  const ledger = ledgerIn(prisma as unknown as Tx);
  if (!ledger) return 0;
  const closed = await ledger.updateMany({
    where: { runId: input.runId, status: "waiting", deadline: { lte: new Date(now) } },
    data: { status: "expired", evidence: "none", understoodAt: null },
  });
  return closed.count;
}

export type OwnerOutreachSummary = {
  asked: number;
  answered: number;
  expired: number;
  waiting: number;
  /** Median time from question to answer, in ms; null when nothing was answered. */
  medianAnswerMs: number | null;
};

/** The ledger as a report: how often a question reached an answer, and how long it took. */
export async function ownerOutreachSummary(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string; since?: Date },
): Promise<OwnerOutreachSummary> {
  const rows = await prisma.ownerOutreach.findMany({
    where: {
      spaceId: input.spaceId,
      userId: input.userId,
      ...(input.since ? { createdAt: { gte: input.since } } : {}),
    },
    select: { status: true, createdAt: true, understoodAt: true },
  });
  const answered = rows.filter((row) => row.status === "answered");
  const durations = answered
    .map((row) => (row.understoodAt ? row.understoodAt.getTime() - row.createdAt.getTime() : null))
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  return {
    asked: rows.length,
    answered: answered.length,
    expired: rows.filter((row) => row.status === "expired").length,
    waiting: rows.filter((row) => row.status === "waiting").length,
    medianAnswerMs:
      durations.length === 0
        ? null
        : durations.length % 2 === 1
          ? durations[middle]!
          : Math.round((durations[middle - 1]! + durations[middle]!) / 2),
  };
}
