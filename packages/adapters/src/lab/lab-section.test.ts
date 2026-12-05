import { describe, expect, it } from "vitest";
import { canonicalJson, LAB_METRICS, labSectionHash, verifyLabSection } from "./lab-section.js";

const lab = {
  version: 1,
  gold: { size: 20, tasks: Array.from({ length: 20 }, (_, i) => `task ${i + 1}`) },
  holdout: { size: 30, sealed: true as const, rotations: 4, maxAccess: 2 },
  protocol: {
    rounds: 3,
    sameLimitsForEveryCandidate: true as const,
    forbidden: ["develop a candidate", "suggest an alternative"],
  },
  metrics: [...LAB_METRICS],
  paretoPerTaskType: true as const,
  grader: {
    reportsTo: "chief" as const,
    blind: true as const,
    independent: true as const,
    differentModel: true,
  },
};

describe("canonicalJson", () => {
  it("gives one string whatever the key order", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}],"b":1}');
  });
});

describe("the sealed lab section", () => {
  it("accepts a well-formed block that matches its hash", () => {
    const parsed = verifyLabSection(lab, labSectionHash(lab));
    expect("error" in parsed).toBe(false);
  });

  it("refuses an edited block: the hash no longer matches", () => {
    // A change that is still well formed: only the seal can catch it.
    const edited = { ...lab, protocol: { ...lab.protocol, rounds: 4 } };
    const parsed = verifyLabSection(edited, labSectionHash(lab));
    expect(parsed).toEqual({
      error:
        "The lab section does not match its hash, so it was changed or removed. The package is refused.",
    });
  });

  it("refuses a deleted lab section: a package without the seal is not accepted", () => {
    expect(verifyLabSection(undefined, undefined)).toMatchObject({
      error: expect.stringContaining("not sealed"),
    });
  });

  it("refuses a hash that is not one", () => {
    expect(verifyLabSection(lab, "deadbeef")).toMatchObject({
      error: expect.stringContaining("no valid hash"),
    });
  });

  it("refuses a lab that grades openly or has no hidden set", () => {
    expect(
      verifyLabSection(
        { ...lab, holdout: { ...lab.holdout, sealed: false } },
        labSectionHash({ ...lab, holdout: { ...lab.holdout, sealed: false } }),
      ),
    ).toMatchObject({
      error: "The holdout set must be sealed.",
    });
    const blind = { ...lab, grader: { ...lab.grader, blind: false as unknown as true } };
    expect(verifyLabSection(blind, labSectionHash(blind))).toMatchObject({
      error: "The lab grades blind.",
    });
    const dependent = { ...lab, grader: { ...lab.grader, independent: false as unknown as true } };
    expect(verifyLabSection(dependent, labSectionHash(dependent))).toMatchObject({
      error: "The lab is independent of the team lead.",
    });
  });

  it("refuses a gold set smaller than the smallest real set", () => {
    const small = { ...lab, gold: { size: 5, tasks: lab.gold.tasks.slice(0, 5) } };
    expect(verifyLabSection(small, labSectionHash(small))).toMatchObject({
      error: "The gold set holds 20 to 50 real tasks.",
    });
  });

  it("refuses a lab missing one of the recorded metrics", () => {
    const thin = { ...lab, metrics: LAB_METRICS.filter((metric) => metric !== "safety") };
    expect(verifyLabSection(thin, labSectionHash(thin))).toMatchObject({
      error: expect.stringContaining("safety"),
    });
  });
});
