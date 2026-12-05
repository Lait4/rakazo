import { BOT_INSTRUCTIONS_MAX_LENGTH } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  blueprintFileName,
  parseTeamBlueprint,
  renderTeamBlueprint,
  TEAM_BLUEPRINT_FORMAT,
  type TeamBlueprint,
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
      workers: [{ name: "w", description: "d", instructions: "x".repeat(BOT_INSTRUCTIONS_MAX_LENGTH + 10) }],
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
