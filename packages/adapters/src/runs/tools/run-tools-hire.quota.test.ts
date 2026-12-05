import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnBot } from "../../bots/child-bots.js";
import { hireTools } from "./run-tools-hire.js";

vi.mock("../../bots/child-bots.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnBot: vi.fn(),
}));

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordAuditEvent: vi.fn(async () => undefined),
}));

function callArgs(args: Record<string, unknown>) {
  return {
    args,
    effectKey: "effect-1",
    finish: async (result: unknown) => result,
    persistEffectResult: async () => true,
  } as never;
}

beforeEach(() => {
  vi.mocked(spawnBot).mockReset();
  vi.stubEnv("RAKAZO_HIRING_MODE", "enforce");
  vi.stubEnv("RAKAZO_AGENT_RUN_USD", "");
  vi.stubEnv("RAKAZO_AGENT_BOT_USD", "");
});

describe("span-of-control enforcement", () => {
  it("refuses a worker when the team is full, without spawning anyone", async () => {
    vi.stubEnv("RAKAZO_TEAM_WORKERS_MAX", "4");
    const ctx = {
      deps: {
        prisma: {
          bot: { count: async () => 4 },
          hireRequest: {
            findFirst: async () => ({
              id: "hire-1",
              teamId: "team-1",
              roleName: "researcher",
              requestedByBotId: "lead-1",
              tools: ["web_search"],
            }),
          },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: { id: "chief-1", name: "Chief", spaceId: "space-1", isChief: true },
      thread: { id: "thread-1" },
      runId: "run-1",
    };
    const result = await hireTools.approve_hire!(
      ctx as never,
      callArgs({ request_id: "hire-1" }),
    );
    expect(result).toEqual({
      error: expect.stringContaining("Workers in this team limit reached (4)"),
    });
    expect(spawnBot).not.toHaveBeenCalled();
  });

  it("refuses a team past the ceiling and points it at the owner", async () => {
    vi.stubEnv("RAKAZO_TEAMS_MAX", "2");
    const ctx = {
      deps: {
        prisma: {
          team: { findUnique: async () => null, count: async () => 2 },
          bot: { count: async () => 0 },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: { id: "chief-1", name: "Chief", spaceId: "space-1", isChief: true },
      thread: { id: "thread-1" },
    };
    const result = (await hireTools.create_team!(
      ctx as never,
      callArgs({ name: "فريق-سابع" }),
    )) as { error: string };
    expect(result).toEqual({
      error: expect.stringContaining("Open teams limit reached (2)"),
    });
    expect(result.error).toContain("the owner");
    expect(spawnBot).not.toHaveBeenCalled();
  });
});
