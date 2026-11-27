import { describe, expect, it } from "vitest";
import type { TrialResult } from "./report.js";
import { passAtK } from "./report.js";
import { compareState, flattenState, stateChanges, stateDiffCriteria } from "./state-diff.js";

const trial = (
  caseId: string,
  trial: number,
  status: "passed" | "failed" | "not-run",
): TrialResult => ({ caseId, trial, status }) as TrialResult;

describe("state comparison", () => {
  it("passes when every required change happened and nothing else did", () => {
    const result = compareState({
      required: ["a", "b"],
      allowed: ["updatedAt"],
      changes: ["a", "b", "updatedAt"],
    });
    expect(result.passed).toBe(true);
    expect(result.unexpected).toEqual([]);
    expect(result.allowedExtras).toEqual(["updatedAt"]);
  });

  it("fails when a required change is missing (silence is not success)", () => {
    const result = compareState({ required: ["a"], allowed: [], changes: [] });
    expect(result.passed).toBe(false);
    expect(result.missing).toEqual(["a"]);
  });

  it("fails when the right thing and an unallowed extra both happened", () => {
    const result = compareState({
      required: ["email.sent"],
      allowed: [],
      changes: ["email.sent", "billing.paid"],
    });
    expect(result.passed).toBe(false);
    expect(result.unexpected).toEqual(["billing.paid"]);
  });

  it("turns facts into deterministic criteria without a judge", () => {
    const criteria = stateDiffCriteria(
      compareState({ required: ["a"], allowed: [], changes: ["a", "extra"] }),
    );
    expect(criteria).toContainEqual({ id: "state.unexpected.extra", pass: false });
    expect(criteria).toContainEqual({ id: "state.required.all-present", pass: true });
  });

  it("compares nested snapshots by dotted leaf keys", () => {
    expect(flattenState({ a: { b: 1, c: ["x"] }, d: null })).toEqual({
      "a.b": 1,
      "a.c": '["x"]',
      d: null,
    });
    expect(stateChanges({ a: { b: 1 }, log: "old" }, { a: { b: 2 }, log: "new" })).toEqual([
      "a.b",
      "log",
    ]);
  });
});

describe("pass^k", () => {
  it("counts the chance that all k trials succeed", () => {
    const results = [
      ...Array.from({ length: 4 }, (_, i) => trial("case-a", i + 1, "passed")),
      trial("case-a", 5, "failed"),
      ...Array.from({ length: 5 }, (_, i) => trial("case-b", i + 1, "passed")),
    ];
    const report = passAtK(results, 5);
    expect(report.perCase.find((row) => row.caseId === "case-a")?.passAtK).toBeCloseTo(0.8 ** 5);
    expect(report.perCase.find((row) => row.caseId === "case-b")?.passAtK).toBe(1);
    expect(report.mean).toBeCloseTo((0.8 ** 5 + 1) / 2);
  });

  it("ignores trials that never ran", () => {
    const report = passAtK([trial("case-a", 1, "not-run"), trial("case-a", 2, "passed")]);
    expect(report.perCase[0]?.trials).toBe(1);
    expect(report.perCase[0]?.passAtK).toBe(1);
  });
});
