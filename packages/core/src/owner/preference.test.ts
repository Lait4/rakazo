import { describe, expect, it } from "vitest";
import { preferenceDecision } from "./preference.js";

const now = Date.parse("2026-12-09T00:00:00Z");
const fresh = (daysAgo = 1) => new Date(now - daysAgo * 24 * 60 * 60 * 1000);
const row = {
  value: "rakazo.sa",
  confidence: 4,
  evidenceCount: 3,
  lastEvidenceAt: fresh(),
};
const lowRisk = { risk: "low" as const, reversible: true, inScope: true };

describe("preferenceDecision, the calibrated twin's gate", () => {
  it("allows a low-risk, reversible, in-domain decision from fresh evidence", () => {
    const verdict = preferenceDecision(row, lowRisk, now);
    expect(verdict.allowed).toBe(true);
    expect(verdict.statement).toContain('"rakazo.sa"');
    expect(verdict.statement).toContain("confidence 4/5");
    expect(verdict.statement).toContain("reversible");
  });

  it("refuses when the owner never answered", () => {
    expect(preferenceDecision(null, lowRisk, now)).toEqual({
      allowed: false,
      blockers: ["no_evidence"],
    });
  });

  it("refuses thin evidence", () => {
    expect(preferenceDecision({ ...row, confidence: 2 }, lowRisk, now)).toEqual({
      allowed: false,
      blockers: ["confidence_below_3"],
    });
  });

  it("refuses stale evidence, even when confidence is high", () => {
    expect(
      preferenceDecision({ ...row, lastEvidenceAt: fresh(181) }, lowRisk, now),
    ).toEqual({ allowed: false, blockers: ["evidence_stale"] });
    expect(
      preferenceDecision({ ...row, lastEvidenceAt: fresh(180) }, lowRisk, now).allowed,
    ).toBe(true);
  });

  it("never decides a risky, irreversible, or out-of-domain act", () => {
    expect(preferenceDecision(row, { ...lowRisk, risk: "medium" }, now)).toEqual({
      allowed: false,
      blockers: ["risk_not_low"],
    });
    expect(preferenceDecision(row, { ...lowRisk, reversible: false }, now)).toEqual({
      allowed: false,
      blockers: ["irreversible"],
    });
    expect(preferenceDecision(row, { ...lowRisk, inScope: false }, now)).toEqual({
      allowed: false,
      blockers: ["outside_domain"],
    });
  });

  it("names every failed condition, not only the first", () => {
    expect(
      preferenceDecision(
        { ...row, confidence: 1, lastEvidenceAt: fresh(400) },
        { risk: "high", reversible: false, inScope: false },
        now,
      ).blockers,
    ).toEqual([
      "confidence_below_3",
      "evidence_stale",
      "risk_not_low",
      "irreversible",
      "outside_domain",
    ]);
  });
});
