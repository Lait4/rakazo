import { describe, expect, it, vi } from "vitest";
import { inventoryTools } from "./run-tools-inventory.js";

type RunRow = {
  status: string;
  error: string | null;
  modelProvider: string | null;
  modelId: string | null;
  createdAt: Date;
};

function fakeCtx(input: {
  credentials?: Array<Record<string, unknown>>;
  bots?: Array<Record<string, unknown>>;
  preferences?: Array<Record<string, unknown>>;
  userPreferences?: Array<Record<string, unknown>>;
  userRoles?: Array<Record<string, unknown>>;
  runs?: RunRow[];
}) {
  const runs = input.runs ?? [];
  const ctx = {
    deps: {
      prisma: {
        userModelCredential: { findMany: vi.fn(async () => input.credentials ?? []) },
        bot: {
          findMany: vi.fn(async (args: { where: Record<string, unknown> }) => {
            const bots = input.bots ?? [];
            const id = args.where.id;
            return id ? bots.filter((bot) => bot.id === id) : bots;
          }),
        },
        spaceModelPreference: { findMany: vi.fn(async () => input.preferences ?? []) },
        userModelPreference: { findMany: vi.fn(async () => input.userPreferences ?? []) },
        userModelRoleChoice: { findMany: vi.fn(async () => input.userRoles ?? []) },
        run: { findMany: vi.fn(async () => runs) },
      },
    },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
    bot: { id: "bot-steward", name: "أمين-العتاد والمفاتيح" },
    thread: { id: "thread-1" },
  };
  const call = (name: "list_model_keys" | "model_health_report" | "privileges_matrix", args = {}) =>
    inventoryTools[name]!(
      ctx as never,
      { name, args, finish: async (result: unknown) => result } as never,
    );
  return { call, ctx };
}

const credential = (overrides: Record<string, unknown> = {}) => ({
  id: "cred-1",
  provider: "openai-compatible",
  label: "deepseek-free",
  supportsImages: false,
  createdAt: new Date("2026-12-01T10:00:00.000Z"),
  ...overrides,
});

const bot = (overrides: Record<string, unknown> = {}) => ({
  id: "bot-1",
  name: "باحث-التنظيم",
  isChief: false,
  isTeamLead: false,
  teamId: "team-1",
  modelProvider: "openai-compatible",
  modelId: "deepseek-v3",
  disabledBuiltinTools: [],
  computer: { id: "computer-1", scope: "team" },
  ...overrides,
});

describe("list_model_keys", () => {
  it("lists provider and label and returns no secret material", async () => {
    const { call } = fakeCtx({
      credentials: [credential()],
      bots: [bot()],
      preferences: [{ credentialId: "cred-1", modelId: "deepseek-v3" }],
    });
    const result = (await call("list_model_keys")) as Record<string, unknown>;
    expect(JSON.stringify(result)).not.toContain("secretId");
    expect(result.sensitiveData).toContain("only provider");
    expect(JSON.stringify(result)).not.toContain("sk-");
    expect(result.providerCount).toBe(1);
    expect(result.keys).toEqual([
      expect.objectContaining({
        provider: "openai-compatible",
        label: "deepseek-free",
        spaceDefaultModel: "deepseek-v3",
        botsUsing: 1,
        botNames: ["باحث-التنظيم"],
      }),
    ]);
  });

  it("says a key every bot relies on is one point of failure", async () => {
    const { call } = fakeCtx({
      credentials: [credential()],
      bots: [bot(), bot({ id: "bot-2", name: "الرئيس", isChief: true })],
    });
    const result = (await call("list_model_keys")) as { notes: string[] };
    expect(result.notes.join(" ")).toContain("نقطة فشل واحدة");
  });

  it("counts a bot that runs on the owner's default as using the key", async () => {
    const { call } = fakeCtx({
      credentials: [credential()],
      bots: [bot({ modelProvider: null }), bot({ id: "bot-2", name: "الرئيس", modelProvider: null })],
      userPreferences: [{ credentialId: "cred-1", modelId: "deepseek-v3" }],
      userRoles: [{ role: "main", credentialId: "cred-1" }],
    });
    const result = (await call("list_model_keys")) as {
      keys: Array<{ botsUsing: number; botsUsingSpaceDefault: number }>;
      notes: string[];
    };
    expect(result.keys[0]).toEqual(
      expect.objectContaining({ botsUsing: 2, botsUsingSpaceDefault: 2 }),
    );
    expect(result.notes.join(" ")).toContain("لا تثبيت صريح");
    expect(result.keys[0]).toEqual(expect.objectContaining({ spaceDefaultModel: "deepseek-v3" }));
    expect(result.notes.join(" ")).not.toContain("لا بوت يستخدم");
  });

  it("does not count a bot on the owner's default for a credential that is not the default", async () => {
    const { call } = fakeCtx({
      credentials: [credential()],
      bots: [bot({ modelProvider: null })],
      preferences: [],
      userPreferences: [],
      userRoles: [],
    });
    const result = (await call("list_model_keys")) as { keys: Array<{ botsUsing: number }> };
    expect(result.keys[0]!.botsUsing).toBe(0);
  });

  it("says a key no bot uses is unused", async () => {
    const { call } = fakeCtx({
      credentials: [credential()],
      bots: [bot({ modelProvider: "openrouter" })],
    });
    const result = (await call("list_model_keys")) as { notes: string[] };
    expect(result.notes.join(" ")).toContain("لا بوت يستخدم هذا المفتاح");
  });

  it("tells the steward that only the owner adds a key when there is none", async () => {
    const { call } = fakeCtx({ credentials: [], bots: [] });
    const result = (await call("list_model_keys")) as { notes: string[]; providerCount: number };
    expect(result.providerCount).toBe(0);
    expect(result.notes.join(" ")).toContain("المالك وحده يضيفه");
  });
});

describe("model_health_report", () => {
  it("reports a refused key as dead with its reason", async () => {
    const { call } = fakeCtx({
      runs: [
        {
          status: "failed",
          error: '401 {"error":{"message":"Invalid API key"}}',
          modelProvider: "openai-compatible",
          modelId: "deepseek-v3",
          createdAt: new Date(),
        },
      ],
    });
    const result = (await call("model_health_report")) as {
      models: Array<{ state: string; reason?: string }>;
      unavailable: unknown[];
      summary: string;
    };
    expect(result.models[0]).toEqual(
      expect.objectContaining({ state: "dead", reason: "auth" }),
    );
    expect(result.unavailable).toHaveLength(1);
    expect(result.summary).toContain("لا يُعتمد عليه");
  });

  it("says plainly that it measured runs and did not test a key", async () => {
    const { call } = fakeCtx({ runs: [] });
    const result = (await call("model_health_report")) as { note: string; summary: string };
    expect(result.note).toContain("لا اختبار مفتاح");
    expect(result.summary).toContain("لا حكم على أي موديل");
  });

  it("counts successes so a healthy model is not called broken", async () => {
    const { call } = fakeCtx({
      runs: [
        {
          status: "completed",
          error: null,
          modelProvider: "openrouter",
          modelId: "free-model",
          createdAt: new Date(),
        },
      ],
    });
    const result = (await call("model_health_report")) as {
      unavailable: unknown[];
      summary: string;
    };
    expect(result.unavailable).toHaveLength(0);
    expect(result.summary).toContain("تعمل");
  });
});

describe("privileges_matrix", () => {
  it("summarises every bot and names the chief as the only grantor", async () => {
    const { call } = fakeCtx({
      bots: [bot({ id: "chief-1", name: "الرئيس", isChief: true }), bot()],
    });
    const result = (await call("privileges_matrix")) as {
      bots: Array<Record<string, unknown>>;
      grants: { grantComputerAccess: string[] };
      totalTools: number;
    };
    expect(result.bots.map((row) => row.role)).toEqual(["chief", "worker"]);
    expect(result.bots[1]).not.toHaveProperty("enabledTools");
    expect(result.grants.grantComputerAccess).toEqual(["الرئيس"]);
    expect(result.totalTools).toBeGreaterThan(20);
  });

  it("gives one bot's full enabled and disabled tool lists on request", async () => {
    const { call } = fakeCtx({
      bots: [bot({ id: "bot-1", disabledBuiltinTools: ["shell"] })],
    });
    const result = (await call("privileges_matrix", { bot_id: "bot-1" })) as {
      bots: Array<{ enabledTools: string[]; disabledTools: string[] }>;
    };
    expect(result.bots[0]!.disabledTools).toEqual(["shell"]);
    expect(result.bots[0]!.enabledTools).not.toContain("shell");
  });

  it("refuses an id that is not an active bot in this space", async () => {
    const { call } = fakeCtx({ bots: [bot()] });
    await expect(call("privileges_matrix", { bot_id: "nope" })).resolves.toEqual({
      error: "No active bot with that id in this space.",
    });
  });
});
