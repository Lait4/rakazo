import { describe, expect, it, vi } from "vitest";
import {
  IGNORED_QUESTION_BLOCK_DAYS,
  WRONG_QUESTION_BLOCK_DAYS,
  blockOwnerQuestion,
  type OwnerQuestionBlockInput,
} from "./owner-question-block.js";

const input: OwnerQuestionBlockInput = {
  spaceId: "space-1",
  userId: "user-1",
  domain: "site",
  key: "tld",
  reason: "wrong",
};

function ledger(existing: { id: string; until: Date; reason: string } | null) {
  const findUnique = vi.fn(async () => existing);
  const create = vi.fn(async (_args: unknown) => ({}));
  const update = vi.fn(async (_args: unknown) => ({}));
  return { ownerQuestionBlock: { findUnique, create, update }, create, update };
}

const day = 24 * 60 * 60 * 1000;

describe("blockOwnerQuestion", () => {
  it("closes a refused question for 90 days", async () => {
    const tx = ledger(null);
    const now = new Date("2026-12-10T00:00:00Z");
    await blockOwnerQuestion(tx as never, input, now);
    expect(tx.create).toHaveBeenCalledWith({
      data: {
        ...input,
        until: new Date(now.getTime() + WRONG_QUESTION_BLOCK_DAYS * day),
        createdAt: now,
      },
    });
  });

  it("keeps an ignored card quiet for 14 days only", async () => {
    const tx = ledger(null);
    const now = new Date("2026-12-10T00:00:00Z");
    await blockOwnerQuestion(tx as never, { ...input, reason: "ignored" }, now);
    expect(tx.create).toHaveBeenCalledWith({
      data: {
        ...input,
        reason: "ignored",
        until: new Date(now.getTime() + IGNORED_QUESTION_BLOCK_DAYS * day),
        createdAt: now,
      },
    });
  });

  it("does not let an ignored card shorten a refusal he made", async () => {
    const now = new Date("2026-12-10T00:00:00Z");
    const tx = ledger({
      id: "block-1",
      until: new Date(now.getTime() + 60 * day),
      reason: "wrong",
    });
    await blockOwnerQuestion(tx as never, { ...input, reason: "ignored" }, now);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it("replaces an expired shorter block with a refusal", async () => {
    const now = new Date("2026-12-10T00:00:00Z");
    const tx = ledger({
      id: "block-1",
      until: new Date(now.getTime() - day),
      reason: "ignored",
    });
    await blockOwnerQuestion(tx as never, input, now);
    expect(tx.update).toHaveBeenCalledWith({
      where: { id: "block-1" },
      data: {
        reason: "wrong",
        until: new Date(now.getTime() + WRONG_QUESTION_BLOCK_DAYS * day),
      },
    });
  });
});
