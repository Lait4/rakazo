/**
 * How long a question stays open before the system carries on without an answer.
 *
 * A company does not stop because the person at the top has not replied, and the person is not
 * dropped from the conversation either: the question ends with a written note saying nobody
 * answered, what was not done, and what still waits. Nothing is approved by silence.
 */
export const OWNER_ANSWER_WINDOW_AFTER_MS = 12 * 60 * 60 * 1000;

const ANSWER_WINDOW_MIN_MS = 60 * 1000;
const ANSWER_WINDOW_MAX_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The deployment's `ANSWER_WINDOW_EXPIRE_AFTER_MS`: a span from one minute to thirty days closes the
 * question after it, and `0` turns the window off so a question waits until answered. A blank,
 * unreadable, or out-of-range value keeps the twelve-hour default.
 */
export function ownerAnswerWindowAfterMs(
  raw: string | undefined = process.env.ANSWER_WINDOW_EXPIRE_AFTER_MS,
): number {
  if (raw?.trim() === "0") return 0;
  const value = raw?.trim() ? Number(raw) : Number.NaN;
  return Number.isFinite(value) && value >= ANSWER_WINDOW_MIN_MS && value <= ANSWER_WINDOW_MAX_MS
    ? value
    : OWNER_ANSWER_WINDOW_AFTER_MS;
}

/** Whether a question posted now gets a deadline at all. */
export function answerWindowOpen(raw: string | undefined = process.env.ANSWER_WINDOW_EXPIRE_AFTER_MS) {
  return ownerAnswerWindowAfterMs(raw) > 0;
}

/**
 * What the run reads in place of an answer once the window has passed. It is written as the
 * answer to the question so the resumed turn cannot mistake silence for consent: it names the
 * acts silence can never authorise, and asks for one line about what still waits.
 */
export function noAnswerNote(question: string, windowMs = OWNER_ANSWER_WINDOW_AFTER_MS): string {
  const span =
    windowMs < 60 * 60 * 1000
      ? `${Math.max(1, Math.round(windowMs / 60_000))} minute${Math.round(windowMs / 60_000) === 1 ? "" : "s"}`
      : (() => {
          const hours = Math.round((windowMs / (60 * 60 * 1000)) * 10) / 10;
          return `${hours} hour${hours === 1 ? "" : "s"}`;
        })();
  return [
    `Nobody answered "${question.trim()}" within ${span}.`,
    "This is not consent: nothing was approved, and nothing was denied.",
    "Do not ask this same question again.",
    "Continue with the part that needs no answer from the owner.",
    "Leave money, publishing, deleting, and signing untouched; those wait for the owner.",
    "End your reply with one short line naming what still waits for the owner and that it is not done.",
  ].join(" ");
}
