import { beforeEach, describe, expect, it, vi } from "vitest";
import { switchBotComputer } from "../../computers/bot-computer-switch.js";
import { chiefComputerTools } from "./run-tools-computers.js";

vi.mock("../../computers/bot-computer-switch.js", () => ({
  switchBotComputer: vi.fn(async () => ({ bot: {}, switched: true })),
}));

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createRepos: vi.fn(() => ({})),
  recordAuditEvent: vi.fn(async () => undefined),
}));

function ctx(isChief: boolean, mode = "team") {
  const prisma = {
    bot: {
      findFirst: vi.fn(async () => ({
        id: "target-1",
        name: "Worker",
        userId: "user-1",
        computer: { id: "computer-team", scope: mode },
      })),
      findMany: vi.fn(async () => [
        {
          id: "target-1",
          name: "Worker",
          isChief: false,
          isTeamLead: false,
          teamId: "team-1",
          modelProvider: "openai-compatible",
          modelId: "model-x",
          disabledBuiltinTools: ["shell"],
          instructions: "Do work",
          computer: { id: "computer-team", scope: "team" },
        },
      ]),
    },
  };
  const runCtx = {
    deps: { prisma, sandbox: {}, home: {}, events: {} },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
    bot: { id: "chief-1", name: "Chief", isChief, spaceId: "space-1" },
    thread: { id: "thread-1" },
  };
  const call = (name: string, args: Record<string, unknown>) =>
    chiefComputerTools[name]!(
      runCtx as never,
      { name, args, effectKey: "effect-1", finish: async (result: unknown) => result } as never,
    );
  return { call, prisma };
}

beforeEach(() => {
  vi.mocked(switchBotComputer).mockClear();
});

describe("chief computer authority (0029)", () => {
  it("refuses a bot that is not the chief", async () => {
    const { call } = ctx(false);
    await expect(
      call("set_computer_access", { bot_id: "target-1", mode: "dedicated" }),
    ).resolves.toEqual({
      error: "Only the chief can grant computer access.",
    });
    expect(switchBotComputer).not.toHaveBeenCalled();
  });

  it("lets the chief grant a dedicated computer proactively", async () => {
    const { call } = ctx(true);
    const result = await call("set_computer_access", {
      bot_id: "target-1",
      mode: "dedicated",
    });
    expect(result).toMatchObject({ ok: true, mode: "dedicated" });
    expect(switchBotComputer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ spaceId: "space-1" }),
      "target-1",
      "dedicated",
    );
  });

  it("does not switch when the bot already has that mode", async () => {
    const { call } = ctx(true, "team");
    await expect(
      call("set_computer_access", { bot_id: "target-1", mode: "team" }),
    ).resolves.toMatchObject({
      ok: true,
      unchanged: true,
    });
    expect(switchBotComputer).not.toHaveBeenCalled();
  });

  it("shows every bot's capabilities to the chief", async () => {
    const { call } = ctx(true);
    const result = (await call("list_bot_capabilities", {})) as {
      bots: Array<{ name: string; computer: string; enabledTools: string[] }>;
    };
    expect(result.bots).toHaveLength(1);
    expect(result.bots[0]).toMatchObject({ name: "Worker", computer: "team" });
    expect(result.bots[0]!.enabledTools).toContain("list_fleet");
    expect(result.bots[0]!.enabledTools).not.toContain("shell");
  });
});
