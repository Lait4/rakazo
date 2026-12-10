import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as Core from "@rakazo/core";
import { reloadRolePolicy } from "@rakazo/core/node/role-policy";
import type * as Db from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approvalPausedToolResult } from "../../approvals/approval-effect.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";

const plans = vi.hoisted(() => [] as string[]);
const reviewOnly = vi.hoisted(() => [] as (boolean | undefined)[]);
vi.mock("@rakazo/core", async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return {
    ...core,
    planActionGate: (input: Parameters<typeof core.planActionGate>[0]) => {
      const plan = core.planActionGate(input);
      plans.push(plan);
      reviewOnly.push(input.reviewOnly);
      return plan;
    },
  };
});
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  recordAuditEvent: vi.fn(async () => {}),
}));
// Recording the effect a person answers is where an ask begins; the test stops there.
vi.mock("../lifecycle/run-effects.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordEffect: vi.fn(async () => {
    throw new Error("asks the user");
  }),
}));

const loginUse = {
  kind: "login" as const,
  login: "work",
  site: "https://login.example.test",
  title: "login.example.test",
  fields: ["Password"],
  savedAt: "2026-09-01T00:00:01.000Z",
};

function gate(options: {
  trigger?: string;
  neverAsk?: boolean;
  rule?: "always_allow" | "deny";
  asks?: boolean;
}) {
  const args = { actions: [{ kind: "fill_secret", ref: "e1", secret: "work", field: "Password" }] };
  const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
  const request: ToolRequest = {
    name: "browser_act",
    args,
    executionId,
    connectorCall: { tool: "browser_act", args, executionId, route: undefined },
    effectRequest: args,
    resolvedTool: undefined,
    catalogRemapped: false,
    nextApprovedTool: undefined,
    approvedEffectKey: undefined,
    replayEffectToolName: "browser_act",
    fleetSummary: undefined,
    heldForApproval: false,
    settingsChange: false,
    ignoresAllowRules: false,
    purchase: undefined,
    cardUse: undefined,
    loginUse: options.asks === false ? undefined : loginUse,
  };
  const ctx = {
    deps: { prisma: {} },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: options.trigger ?? "user" },
    runId: "run-1",
    bot: { id: "bot-1", name: "Helper" },
    thread: { id: "thread-1" },
    context: { signal: new AbortController().signal },
    source: { ownerStartedRun: true },
    tools: { connector: new Map(), connectedPlugins: [] },
    state: {
      tainted: false,
      effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
    },
    trust: {
      loadApprovalRules: async () =>
        options.rule
          ? [{ effect: options.rule, matchKind: "tool", matchValue: "browser_act" }]
          : [],
      loadAutoReviewPreference: async () => ({
        enabled: false,
        skipApprovals: Boolean(options.neverAsk),
      }),
    },
  };
  return gateToolCall(ctx as never, request, undefined).then(
    (outcome) => outcome,
    (error: Error) => error.message,
  );
}

describe("gateToolCall: a login that asks first", () => {
  beforeEach(() => {
    plans.length = 0;
  });

  it("asks the user every time in Ask and Auto, even over an Always allow rule", async () => {
    for (const options of [{}, { rule: "always_allow" as const }]) {
      plans.length = 0;
      expect(await gate(options)).toBe("asks the user");
      expect(plans).toEqual(["ask"]);
    }
  });

  it("runs it without asking in Never ask", async () => {
    plans.length = 0;
    await gate({ neverAsk: true });
    expect(plans).toEqual(["allow"]);
  });

  it("asks in a webhook run too, where the card expires if nobody answers", async () => {
    plans.length = 0;
    expect(await gate({ trigger: "webhook" })).toBe("asks the user");
    expect(plans).toEqual(["ask"]);
  });

  it("is refused by a rule that blocks the tool", async () => {
    expect(await gate({ rule: "deny" })).toEqual({
      result: { error: expect.stringContaining("is blocked in this space") },
    });
  });
});

describe("gateToolCall: typing into a page after outside content, in Auto", () => {
  const typed = (
    state: { pageUrl?: string; pageUrlUncertain?: boolean },
    actions: Record<string, unknown>[] = [{ kind: "fill", ref: "e2", text: "12 Rua Nova" }],
  ) => {
    const args = { actions };
    const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
    const request = {
      name: "browser_act",
      args,
      executionId,
      connectorCall: { tool: "browser_act", args, executionId, route: undefined },
      effectRequest: args,
      replayEffectToolName: "browser_act",
      heldForApproval: false,
      settingsChange: false,
      ignoresAllowRules: false,
    } as unknown as ToolRequest;
    const ctx = {
      deps: { prisma: {}, autoReview: {} },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: "user" },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper" },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: { connector: new Map(), connectedPlugins: [] },
      state: {
        ...state,
        tainted: true,
        taintedBeyondOwnComputer: true,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        searchResultUrls: new Set<string>(),
        loadTrustedSites: async () => new Set(["example.com"]),
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: true, skipApprovals: false }),
      },
    };
    return gateToolCall(ctx as never, request, undefined).catch(() => undefined);
  };

  beforeEach(() => {
    reviewOnly.length = 0;
  });

  it("leaves typing on a site the run was given alone, and judges it once a desktop action may have moved the page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" });
    await typed({ pageUrl: "https://shop.example.com/address", pageUrlUncertain: true });
    await typed({ pageUrl: "https://forms.example.net/" });
    expect(reviewOnly).toEqual([false, true, true]);
  });

  it("judges typing after a click in the same call, which can leave the page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" }, [
      { kind: "fill", ref: "e2", text: "12 Rua Nova" },
      { kind: "click", ref: "e3" },
    ]);
    await typed({ pageUrl: "https://shop.example.com/address" }, [
      { kind: "click", ref: "e9" },
      { kind: "fill", ref: "e2", text: "12 Rua Nova" },
    ]);
    expect(reviewOnly).toEqual([false, true]);
  });
});

describe("gateToolCall: reserved actions need an owner grant", () => {
  function reservedGate(options: {
    name?: string;
    args?: Record<string, unknown>;
    route?: { connectorId: string; connectionId: string; resourceId: string; toolName: string };
    grant?: unknown;
    bot?: Record<string, unknown>;
  }) {
    const name = options.name ?? "paid_request";
    const args = options.args ?? { note: "reserved check" };
    const executionId = JSON.stringify(["pi-tool", "main", `reserved-${name}`]);
    const request: ToolRequest = {
      name,
      args,
      executionId,
      connectorCall: { tool: name, args, executionId, route: options.route },
      effectRequest: args,
      resolvedTool: undefined,
      catalogRemapped: false,
      nextApprovedTool: undefined,
      approvedEffectKey: undefined,
      replayEffectToolName: name,
      fleetSummary: undefined,
      heldForApproval: false,
      settingsChange: false,
      ignoresAllowRules: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    const ctx = {
      deps: {
        prisma: {
          grant: {
            findFirst: async () => options.grant ?? null,
            findMany: async () => (options.grant ? [options.grant] : []),
          },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: "user" },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper", ...options.bot },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: { connector: new Map(), connectedPlugins: [] },
      state: {
        tainted: false,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: false }),
      },
    };
    return gateToolCall(ctx as never, request, undefined).then(
      (outcome) => outcome,
      (error: Error) => error.message,
    );
  }

  it("refuses a reserved built-in action with no grant", async () => {
    const outcome = await reservedGate({});
    expect(outcome).toMatchObject({
      result: { error: expect.stringContaining("reserved to the owner") },
    });
  });

  it("refuses a connector action named as spending even before its card", async () => {
    const outcome = await reservedGate({
      name: "gmail_charge_card",
      route: {
        connectorId: "google",
        connectionId: "conn-1",
        resourceId: "res-1",
        toolName: "gmail_charge_card",
      },
    });
    expect(JSON.stringify(outcome)).toContain("reserved");
  });

  it("lets a call with an active owner grant reach the approval card", async () => {
    expect(
      await reservedGate({
        grant: { id: "grant-1", action: "money", source: "owner" },
      }),
    ).toBe("asks the user");
  });

  it("refuses a grant whose scope names a different target", async () => {
    const outcome = await reservedGate({
      grant: { id: "grant-1", action: "money", source: "owner", scope: "site-a.example.com" },
      args: { note: "buy on site-b.example.com" },
    });
    expect(JSON.stringify(outcome)).toContain("reserved to the owner");
  });

  it("accepts a grant whose scope is named by the call", async () => {
    expect(
      await reservedGate({
        grant: { id: "grant-1", action: "money", source: "owner", scope: "site-a.example.com" },
        args: { note: "buy on site-a.example.com" },
      }),
    ).toBe("asks the user");
  });

  it("keeps a lasting spawn in the hiring chain while hiring is enforced", async () => {
    const previous = process.env.RAKAZO_HIRING_MODE;
    process.env.RAKAZO_HIRING_MODE = "enforce";
    try {
      const outcome = await reservedGate({ name: "spawn_bot", args: { name: "Worker" } });
      expect(JSON.stringify(outcome)).toContain("the chief's decision alone");
    } finally {
      if (previous === undefined) delete process.env.RAKAZO_HIRING_MODE;
      else process.env.RAKAZO_HIRING_MODE = previous;
    }
  });

  it("reserves the chief's own instruction rewrite behind a core-rules grant", async () => {
    const outcome = await reservedGate({
      name: "update_bot",
      args: { instructions: "New constitution text" },
      bot: { isChief: true },
    });
    expect(JSON.stringify(outcome)).toContain("reserved to the owner");
  });
});

describe("gateToolCall: the role ceiling before approvals", () => {
  let dir: string;
  let previousMode: string | undefined;
  let previousFile: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rakazo-roles-"));
    writeFileSync(
      join(dir, "roles.yaml"),
      [
        "default: deny",
        "roles:",
        "  researcher:",
        "    allow: [web_search]",
        "    deny: [shell]",
        "bots:",
        "  bot-1: researcher",
        "",
      ].join("\n"),
    );
    previousMode = process.env.RAKAZO_ROLES_MODE;
    previousFile = process.env.RAKAZO_ROLES_FILE;
    process.env.RAKAZO_ROLES_FILE = join(dir, "roles.yaml");
    reloadRolePolicy();
  });

  afterEach(() => {
    if (previousMode === undefined) delete process.env.RAKAZO_ROLES_MODE;
    else process.env.RAKAZO_ROLES_MODE = previousMode;
    if (previousFile === undefined) delete process.env.RAKAZO_ROLES_FILE;
    else process.env.RAKAZO_ROLES_FILE = previousFile;
    reloadRolePolicy();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A ceiling that knows one role and no bot id: what a fresh install ships. */
  function writeWorkerRoles() {
    writeFileSync(
      join(dir, "roles.yaml"),
      ["default: deny", "roles:", "  worker:", "    allow: ['*']", "    deny: [shell]", ""].join(
        "\n",
      ),
    );
  }

  function roleCall(name: string, botOverrides: Record<string, unknown> = {}) {
    const args = name === "web_search" ? { query: "test" } : {};
    const executionId = JSON.stringify(["pi-tool", "main", "role-1"]);
    const request: ToolRequest = {
      name,
      args,
      executionId,
      connectorCall: { tool: name, args, executionId, route: undefined },
      effectRequest: args,
      resolvedTool: undefined,
      catalogRemapped: false,
      nextApprovedTool: undefined,
      approvedEffectKey: undefined,
      replayEffectToolName: name,
      fleetSummary: undefined,
      heldForApproval: false,
      settingsChange: false,
      ignoresAllowRules: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    const ctx = {
      deps: { prisma: {} },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: "user" },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper", ...botOverrides },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: { connector: new Map(), connectedPlugins: [], disabled: new Set<string>() },
      state: {
        tainted: false,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: true }),
      },
    };
    return gateToolCall(ctx as never, request, undefined).then(
      (outcome) => outcome,
      (error: Error) => ({ thrown: error.message }),
    );
  }

  it("refuses a tool outside the role before the approval engine", async () => {
    process.env.RAKAZO_ROLES_MODE = "enforce";
    reloadRolePolicy();
    const outcome = await roleCall("shell");
    expect(outcome).toMatchObject({
      result: { error: expect.stringContaining("outside the researcher role") },
    });
  });

  it("does not refuse a tool the role allows", async () => {
    process.env.RAKAZO_ROLES_MODE = "enforce";
    reloadRolePolicy();
    const outcome = await roleCall("web_search");
    expect(JSON.stringify(outcome)).not.toContain("role_denied");
  });

  // Our change (0044): a fresh install has none of our bot ids, so the role is read from the
  // appointment instead of the file. Without this every stock team member is refused everything.
  it("reads a team member as a worker with no id written in roles.yaml", async () => {
    writeWorkerRoles();
    process.env.RAKAZO_ROLES_MODE = "enforce";
    reloadRolePolicy();
    const member = { id: "bot-from-another-install", teamId: "team-1" };
    const refused = await roleCall("shell", member);
    expect(refused).toMatchObject({
      result: { error: expect.stringContaining("outside the worker role") },
    });
    const allowed = await roleCall("web_search", member);
    expect(JSON.stringify(allowed)).not.toContain("role_denied");
  });

  it("still refuses a bot with no team and no role of its own", async () => {
    writeWorkerRoles();
    process.env.RAKAZO_ROLES_MODE = "enforce";
    reloadRolePolicy();
    const outcome = await roleCall("web_search", { id: "bot-alone" });
    expect(outcome).toMatchObject({
      result: { error: expect.stringContaining("outside the default role") },
    });
  });


  it("records but does not refuse in audit mode", async () => {
    process.env.RAKAZO_ROLES_MODE = "audit";
    reloadRolePolicy();
    const warn = vi.spyOn(getLogger(), "warn");
    try {
      const outcome = await roleCall("shell");
      expect(JSON.stringify(outcome)).not.toContain("role_denied");
      expect(warn).toHaveBeenCalledWith(
        "role.would_deny",
        expect.objectContaining({ "tool.name": "shell", "role.id": "researcher" }),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("MCP resume explicit approval", () => {
  beforeEach(() => {
    plans.length = 0;
  });

  it.each([false, true])(
    "requires a person even with an existing allow rule (Auto Review enabled: %s)",
    async (autoEnabled) => {
      const name = "installed__install-1__resume";
      const executionId = JSON.stringify(["pi-tool", "main", "call-resume"]);
      const request: ToolRequest = {
        name: name,
        args: { executionId: "exec-1" },
        executionId,
        connectorCall: {
          tool: name,
          args: { executionId: "exec-1" },
          executionId,
          route: { connectorId: "installed", resourceId: "install-1", toolName: "resume" },
        },
        effectRequest: { executionId: "exec-1" },
        resolvedTool: {
          name,
          description: "Continue a paused action",
          inputSchema: { type: "object" },
          readOnly: true,
          explicitApproval: true,
        },
        catalogRemapped: false,
        nextApprovedTool: undefined,
        approvedEffectKey: undefined,
        replayEffectToolName: name,
        fleetSummary: undefined,
        heldForApproval: false,
        settingsChange: false,
        ignoresAllowRules: false,
        purchase: undefined,
        cardUse: undefined,
        loginUse: undefined,
      };
      const ctx = {
        deps: { prisma: {}, autoReview: autoEnabled ? {} : undefined },
        run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: "user" },
        runId: "run-1",
        bot: { id: "bot-1", name: "Helper" },
        thread: { id: "thread-1" },
        context: { signal: new AbortController().signal },
        source: { ownerStartedRun: true },
        tools: { connector: new Map(), connectedPlugins: [] },
        state: {
          tainted: false,
          effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
        },
        trust: {
          loadApprovalRules: async () => [
            { effect: "always_allow", matchKind: "tool", matchValue: name },
          ],
          loadAutoReviewPreference: async () => ({
            enabled: autoEnabled,
            skipApprovals: false,
          }),
        },
      };
      await expect(gateToolCall(ctx as never, request, undefined)).rejects.toThrow("asks the user");
      expect(plans).toEqual(["ask"]);
    },
  );
});

it("pauses a scoped batch when action verification is interrupted", async () => {
  const controller = new AbortController();
  const name = "mcp__notes__call";
  const args = { calls: [{ path: "tools.notes.rename" }] };
  const request = {
    name,
    args,
    executionId: "call-1",
    connectorCall: { tool: name, args, executionId: "call-1" },
    resolvedTool: {
      batch: {
        items: "calls",
        action: "path",
        approvalScope: {
          resolve: async () => {
            controller.abort();
            return undefined;
          },
        },
      },
    },
  } as unknown as ToolRequest;
  const approval = { pausePending: false };
  const ctx = { context: { signal: controller.signal }, state: { approval } };
  await expect(gateToolCall(ctx as never, request, undefined)).resolves.toEqual({
    result: approvalPausedToolResult(),
  });
  expect(approval.pausePending).toBe(true);
});
