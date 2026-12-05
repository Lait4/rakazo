import { BOT_INSTRUCTIONS_MAX_LENGTH } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { labSectionHash } from "../lab/lab-section.js";
import type { TeamBlueprint } from "./team-blueprint.js";
import {
  blueprintFileName,
  parseTeamBlueprint,
  renderTeamBlueprint,
  TEAM_BLUEPRINT_FORMAT,
} from "./team-blueprint.js";

const blueprint: TeamBlueprint = {
  format: TEAM_BLUEPRINT_FORMAT,
  name: "فريق-البحث",
  charter: "Find what is true and show the source.",
  lead: {
    name: "قائد-البحث",
    description: "Runs the team",
    instructions: "You lead research.\n\nReport evidence.",
  },
  workers: [
    { name: "باحث-الويب", description: "Reads the web", instructions: "Quote pages." },
    { name: "كاتب-التقرير", description: "", instructions: "" },
  ],
};

describe("team blueprint", () => {
  it("renders a file that reads back as the same team", () => {
    const file = renderTeamBlueprint(blueprint, { exportedAt: "2026-12-03", spaceName: "Space" });
    expect(file).toContain(`Format: ${TEAM_BLUEPRINT_FORMAT}`);
    expect(file).toContain("## Charter");
    const parsed = parseTeamBlueprint(file);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.blueprint).toEqual(blueprint);
    expect(parsed.notes).toEqual([]);
  });

  it("reads a bare JSON body, so a model that pastes only the block still works", () => {
    const parsed = parseTeamBlueprint(JSON.stringify(blueprint));
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.blueprint.lead?.name).toBe("قائد-البحث");
  });

  it("keeps the readable header out of the content", () => {
    const file = renderTeamBlueprint(blueprint, { exportedAt: "2026-12-03" });
    const edited = file.replace("## Charter", "## Charter (edited by hand)");
    const parsed = parseTeamBlueprint(edited);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.blueprint.charter).toBe(blueprint.charter);
  });

  it("refuses a file with no JSON block instead of importing half a team", () => {
    expect(parseTeamBlueprint("# My team\n\nWe do research.")).toEqual({
      error: expect.stringContaining("No JSON block"),
    });
  });

  it("refuses another format and broken JSON", () => {
    expect("error" in parseTeamBlueprint('```json\n{"format":"other/v1"}\n```')).toBe(true);
    expect("error" in parseTeamBlueprint('```json\n{"format":\n```')).toBe(true);
  });

  it("refuses two members with one name", () => {
    const twice = {
      ...blueprint,
      workers: [
        { name: "Same", description: "", instructions: "" },
        { name: "same", description: "", instructions: "" },
      ],
    };
    expect(parseTeamBlueprint(JSON.stringify(twice))).toEqual({
      error: expect.stringContaining("must differ"),
    });
  });

  it("cuts an oversized instruction and says so", () => {
    const long = {
      ...blueprint,
      workers: [
        { name: "w", description: "d", instructions: "x".repeat(BOT_INSTRUCTIONS_MAX_LENGTH + 10) },
      ],
    };
    const parsed = parseTeamBlueprint(JSON.stringify(long));
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.blueprint.workers[0]?.instructions.length).toBe(BOT_INSTRUCTIONS_MAX_LENGTH);
  });

  it("names the file after the team without any path characters", () => {
    expect(blueprintFileName("فريق البحث")).toBe("teams/فريق-البحث.md");
    expect(blueprintFileName("../etc/passwd")).toBe("teams/etc-passwd.md");
  });
});

describe("a package with a sealed lab", () => {
  const lab = {
    version: 1,
    gold: { size: 20, tasks: Array.from({ length: 20 }, (_, i) => `task ${i + 1}`) },
    holdout: { size: 30, sealed: true, rotations: 4, maxAccess: 2 },
    protocol: {
      rounds: 3,
      sameLimitsForEveryCandidate: true,
      forbidden: ["develop a candidate"],
    },
    metrics: ["documented_completion", "path_correctness", "real_state", "safety", "cost", "time"],
    paretoPerTaskType: true,
    grader: { reportsTo: "chief", blind: true, independent: true, differentModel: true },
  };
  const sealed = { ...blueprint, lab, labHash: labSectionHash(lab) };

  it("renders the seal and reads the lab back unchanged", () => {
    const file = renderTeamBlueprint(sealed, { exportedAt: "2026-12-06" });
    expect(file).toContain("Lab: sealed");
    const parsed = parseTeamBlueprint(file);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.blueprint.lab).toEqual(lab);
    expect(parsed.blueprint.labHash).toBe(sealed.labHash);
    expect(parsed.notes).toContain("the lab section is sealed and was verified");
  });

  it("refuses a package whose lab section was edited by hand", () => {
    const body = JSON.parse(JSON.stringify(sealed));
    body.lab.protocol.rounds = 5;
    const parsed = parseTeamBlueprint(JSON.stringify(body));
    expect(parsed).toEqual({
      error:
        "The lab section does not match its hash, so it was changed or removed. The package is refused.",
    });
  });

  it("refuses a package whose lab section was deleted but whose hash stayed", () => {
    const body = JSON.parse(JSON.stringify(sealed));
    delete body.lab;
    expect(parseTeamBlueprint(JSON.stringify(body))).toMatchObject({
      error: expect.stringContaining("must be one object"),
    });
  });

  it("still reads a v1 package that has no lab at all", () => {
    const parsed = parseTeamBlueprint(JSON.stringify({ ...blueprint, format: "rakazo-team/v1" }));
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.blueprint.lab).toBeUndefined();
  });
});
