import { describe, expect, it } from "vitest";
import { appendLesson } from "./lesson-journal.js";

describe("lesson journal", () => {
  it("appends one dated lesson with its evidence", () => {
    expect(
      appendLesson(
        "Existing body",
        "Check the hash before marking done",
        "https://example.test/run",
        new Date("2026-11-28T00:00:00Z"),
      ),
    ).toBe(
      "Existing body\n- 2026-11-28 lesson: Check the hash before marking done (evidence: https://example.test/run)\n",
    );
  });

  it("keeps whitespace and length bounded", () => {
    const result = appendLesson("", `  a\n  b  `, "file", new Date("2026-11-28T00:00:00Z"));
    expect(result).toContain("lesson: a b");
  });

  it("does not write an empty lesson", () => {
    expect(appendLesson("body", "   ", "evidence")).toBe("body");
  });
});
