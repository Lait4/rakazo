import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getRolePolicy, reloadRolePolicy, validateRolePolicy } from "@rakazo/core/node/role-policy";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_AGENT_TOOL_NAMES } from "./run-tool-selection.js";

const rolesFile = fileURLToPath(new URL("../../../../../config/roles.yaml", import.meta.url));
const previousMode = process.env.RAKAZO_ROLES_MODE;
const previousFile = process.env.RAKAZO_ROLES_FILE;

afterEach(() => {
  if (previousMode === undefined) delete process.env.RAKAZO_ROLES_MODE;
  else process.env.RAKAZO_ROLES_MODE = previousMode;
  if (previousFile === undefined) delete process.env.RAKAZO_ROLES_FILE;
  else process.env.RAKAZO_ROLES_FILE = previousFile;
  reloadRolePolicy();
});

describe("shipped roles.yaml", () => {
  it("loads and passes the ceiling check against the real builtin tool catalogue", () => {
    process.env.RAKAZO_ROLES_MODE = "audit";
    process.env.RAKAZO_ROLES_FILE = rolesFile;
    reloadRolePolicy();
    const policy = getRolePolicy();
    expect(policy.error).toBeUndefined();
    expect(Object.keys(policy.roles).length).toBeGreaterThan(0);
    const issues = validateRolePolicy(policy, [...BUILTIN_AGENT_TOOL_NAMES]);
    expect(issues.filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("does not reintroduce the two fields that were never enforced", () => {
    const raw = readFileSync(rolesFile, "utf8");
    expect(raw).not.toContain("requires_approval");
    expect(raw).not.toContain("daily_spend");
  });
});
