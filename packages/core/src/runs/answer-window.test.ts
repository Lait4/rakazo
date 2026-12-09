import { describe, expect, it } from "vitest";
import {
  answerWindowOpen,
  noAnswerNote,
  OWNER_ANSWER_WINDOW_AFTER_MS,
  ownerAnswerWindowAfterMs,
} from "./answer-window.js";

describe("ownerAnswerWindowAfterMs", () => {
  it("uses the deployment's span when it is a usable one", () => {
    expect(ownerAnswerWindowAfterMs("60000")).toBe(60_000);
    expect(ownerAnswerWindowAfterMs(" 5400000 ")).toBe(5_400_000);
    expect(ownerAnswerWindowAfterMs("2592000000")).toBe(2_592_000_000);
  });

  it("falls back to twelve hours when blank, unreadable, or out of range", () => {
    expect(ownerAnswerWindowAfterMs(undefined)).toBe(OWNER_ANSWER_WINDOW_AFTER_MS);
    expect(ownerAnswerWindowAfterMs("")).toBe(OWNER_ANSWER_WINDOW_AFTER_MS);
    expect(ownerAnswerWindowAfterMs("soon")).toBe(OWNER_ANSWER_WINDOW_AFTER_MS);
    expect(ownerAnswerWindowAfterMs("59999")).toBe(OWNER_ANSWER_WINDOW_AFTER_MS);
    expect(ownerAnswerWindowAfterMs("2592000001")).toBe(OWNER_ANSWER_WINDOW_AFTER_MS);
    expect(ownerAnswerWindowAfterMs("-1")).toBe(OWNER_ANSWER_WINDOW_AFTER_MS);
  });

  it("turns the window off when the deployment asks for zero", () => {
    expect(ownerAnswerWindowAfterMs("0")).toBe(0);
    expect(answerWindowOpen("0")).toBe(false);
    expect(answerWindowOpen(undefined)).toBe(true);
  });
});

describe("noAnswerNote", () => {
  const note = noAnswerNote("هل أنشر التقرير؟", 12 * 60 * 60 * 1000);

  it("names the question and the span, and says silence is not consent", () => {
    expect(note).toContain("هل أنشر التقرير؟");
    expect(note).toContain("within 12 hours");
    expect(note).toContain("This is not consent");
  });

  it("stops the same question and keeps the owner's own acts for the owner", () => {
    expect(note).toContain("Do not ask this same question again.");
    expect(note).toContain("money, publishing, deleting, and signing");
    expect(note).toContain("what still waits for the owner");
  });

  it("counts one hour in the singular", () => {
    expect(noAnswerNote("سؤال", 60 * 60 * 1000)).toContain("within 1 hour.");
  });

  it("names a span under an hour in minutes, not as zero hours", () => {
    expect(noAnswerNote("سؤال", 2 * 60 * 1000)).toContain("within 2 minutes.");
    expect(noAnswerNote("سؤال", 60 * 1000)).toContain("within 1 minute.");
  });
});
