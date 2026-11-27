import { describe, expect, it } from "vitest";
import type { RolePolicy } from "./role-policy.js";
import {
  getRolePolicy,
  matchesTool,
  reloadRolePolicy,
  roleGate,
  rolePlanGate,
} from "./role-policy.js";

const policy = (overrides: Partial<RolePolicy> = {}): RolePolicy => ({
  mode: "enforce",
  default: "deny",
  roles: {
    chief: {
      allow: ["web_search", "send_email", "list_fleet"],
      deny: ["shell"],
      requiresApproval: ["send_email"],
    },
    builder: {
      allow: ["shell", "read_file", "write_file"],
      deny: ["send_email"],
      requiresApproval: [],
    },
  },
  bots: { "bot-chief": "chief", "bot-builder": "builder" },
  source: "test",
  loadedAt: 0,
  ...overrides,
});

describe("role ceiling", () => {
  it("does nothing when the mode is off", () => {
    const decision = roleGate({ botId: "nobody", tool: "shell" }, policy({ mode: "off" }));
    expect(decision.denied).toBe(false);
    expect(decision.reason).toBe("disabled");
  });

  it("allows a tool named in the role", () => {
    expect(roleGate({ botId: "bot-chief", tool: "web_search" }, policy()).denied).toBe(false);
  });

  it("refuses a tool outside the role (silence is refusal)", () => {
    const decision = roleGate({ botId: "bot-chief", tool: "launch_app" }, policy());
    expect(decision.denied).toBe(true);
    expect(decision.reason).toBe("not-allowed");
  });

  it("makes an explicit deny win over an allow", () => {
    const wide = policy();
    const chief = wide.roles.chief;
    expect(chief).toBeDefined();
    chief?.allow.push("shell");
    const decision = roleGate({ botId: "bot-chief", tool: "shell" }, wide);
    expect(decision.denied).toBe(true);
    expect(decision.reason).toBe("explicit-deny");
  });

  it("refuses a bot with no role when the default is deny", () => {
    const decision = roleGate({ botId: "unknown", tool: "web_search" }, policy());
    expect(decision.denied).toBe(true);
    expect(decision.reason).toBe("unmapped-bot");
  });

  it("matches connector-prefixed and wildcard tools", () => {
    expect(matchesTool("send_email", "gmail_send_email")).toBe(true);
    expect(matchesTool("email_*", "email_send")).toBe(true);
    expect(roleGate({ botId: "bot-chief", tool: "gmail_send_email" }, policy()).denied).toBe(false);
    expect(roleGate({ botId: "bot-builder", tool: "gmail_send_email" }, policy()).denied).toBe(
      true,
    );
  });

  it("reports approval requirements without changing the decision", () => {
    const decision = roleGate({ botId: "bot-chief", tool: "send_email" }, policy());
    expect(decision.requiresApproval).toBe(true);
    expect(decision.denied).toBe(false);
  });

  it("checks a whole batch before any action runs", () => {
    const checked = rolePlanGate(
      { botId: "bot-builder", tools: ["read_file", "send_email"] },
      policy(),
    );
    expect(checked.denied).toHaveLength(1);
    expect(checked.denied[0]?.tool).toBe("send_email");
  });

  it("fails safe when the roles file is missing", () => {
    const previousMode = process.env.RAKAZO_ROLES_MODE;
    const previousFile = process.env.RAKAZO_ROLES_FILE;
    process.env.RAKAZO_ROLES_MODE = "enforce";
    process.env.RAKAZO_ROLES_FILE = "/nonexistent/yahya-roles.yaml";
    reloadRolePolicy();
    try {
      const loaded = getRolePolicy();
      expect(loaded.mode).toBe("off");
      expect(loaded.error).toContain("not found");
      expect(roleGate({ botId: "any", tool: "shell" }, loaded).denied).toBe(false);
    } finally {
      if (previousMode === undefined) delete process.env.RAKAZO_ROLES_MODE;
      else process.env.RAKAZO_ROLES_MODE = previousMode;
      if (previousFile === undefined) delete process.env.RAKAZO_ROLES_FILE;
      else process.env.RAKAZO_ROLES_FILE = previousFile;
      reloadRolePolicy();
    }
  });
});
