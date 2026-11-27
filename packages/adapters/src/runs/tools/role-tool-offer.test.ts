import type { RoleMode, RolePolicy } from "@rakazo/core/node/role-policy";
import { describe, expect, it } from "vitest";
import { filterToolsByRole } from "./run-tool-selection.js";

const tools = [
  { name: "web_search" },
  { name: "read_file" },
  { name: "shell" },
  { name: "send_email" },
  { name: "gmail_send_email" },
];

function policy(mode: RoleMode, botId = "bot-1"): RolePolicy {
  return {
    mode,
    default: "deny",
    roles: {
      researcher: {
        allow: ["web_search", "read_file", "send_email"],
        deny: ["shell"],
      },
    },
    bots: { [botId]: "researcher" },
    source: "test",
    loadedAt: 0,
  };
}

describe("filterToolsByRole", () => {
  it("leaves the offered list unchanged when the ceiling is off", () => {
    expect(filterToolsByRole(tools, "bot-1", policy("off")).map((tool) => tool.name)).toEqual(
      tools.map((tool) => tool.name),
    );
  });

  it("leaves the offered list unchanged in audit so denials can be recorded", () => {
    expect(filterToolsByRole(tools, "bot-1", policy("audit")).map((tool) => tool.name)).toEqual(
      tools.map((tool) => tool.name),
    );
  });

  it("hides denied tools before the model sees them in enforce", () => {
    expect(filterToolsByRole(tools, "bot-1", policy("enforce")).map((tool) => tool.name)).toEqual([
      "web_search",
      "read_file",
      "send_email",
      "gmail_send_email",
    ]);
  });

  it("hides every tool from a bot with no role", () => {
    expect(filterToolsByRole(tools, "unmapped", policy("enforce"))).toEqual([]);
  });

  it("does not mutate the source list", () => {
    const before = [...tools];
    filterToolsByRole(tools, "bot-1", policy("enforce"));
    expect(tools.map((tool) => tool.name)).toEqual(before.map((tool) => tool.name));
  });
});
