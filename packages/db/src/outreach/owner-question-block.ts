import type { Prisma } from "../database/client.js";

type Tx = Prisma.TransactionClient;

/** A partial test client may not carry the table; production always does (generated client). */
function blocksIn(tx: Tx) {
  return (tx as Tx & { ownerQuestionBlock?: Tx["ownerQuestionBlock"] }).ownerQuestionBlock;
}

export type OwnerQuestionBlockReason = "wrong" | "ignored";

/** A boundary the owner set by turning a question down keeps the question quiet this long. */
export const WRONG_QUESTION_BLOCK_DAYS = 90;
/** A card nobody answered is a soft signal: it stays quiet long enough to not nag, no longer. */
export const IGNORED_QUESTION_BLOCK_DAYS = 14;

export type OwnerQuestionBlockInput = {
  spaceId: string;
  userId: string;
  domain: string;
  key: string;
  reason: OwnerQuestionBlockReason;
};

/**
 * Remembers that this question should not come back. A refused question is a boundary the owner
 * set; an ignored one is a soft no. Both expire, because a boundary he set before a project
 * changed is not a rule forever. A later refusal replaces an earlier one, and the longer window
 * wins, so an ignored card cannot shorten a deliberate "do not ask me this".
 */
export async function blockOwnerQuestion(
  tx: Tx,
  input: OwnerQuestionBlockInput,
  now = new Date(),
): Promise<void> {
  const blocks = blocksIn(tx);
  if (!blocks) return;
  const days =
    input.reason === "wrong" ? WRONG_QUESTION_BLOCK_DAYS : IGNORED_QUESTION_BLOCK_DAYS;
  const until = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const existing = await blocks.findUnique({
    where: {
      spaceId_userId_domain_key: {
        spaceId: input.spaceId,
        userId: input.userId,
        domain: input.domain,
        key: input.key,
      },
    },
    select: { id: true, until: true, reason: true },
  });
  if (!existing) {
    await blocks.create({
      data: { ...input, until, createdAt: now },
    });
    return;
  }
  if (existing.until.getTime() >= until.getTime()) return;
  await blocks.update({
    where: { id: existing.id },
    data: { reason: input.reason, until },
  });
}

/** The boundaries still in force, as the gate reads them before a card is made. */
export async function activeQuestionBlocks(
  tx: Tx,
  input: { spaceId: string; userId: string },
  now = new Date(),
): Promise<Array<{ domain: string; key: string; reason: string; until: Date }>> {
  const blocks = blocksIn(tx);
  if (!blocks) return [];
  return blocks.findMany({
    where: { spaceId: input.spaceId, userId: input.userId, until: { gt: now } },
    select: { domain: true, key: true, reason: true, until: true },
  });
}
