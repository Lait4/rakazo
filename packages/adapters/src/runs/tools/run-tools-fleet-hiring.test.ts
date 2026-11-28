import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnBot } from "../../bots/child-bots.js";
import { fleetTools } from "./run-tools-fleet.js";

vi.mock("../../bots/child-bots.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnBot: vi.fn(),
}));

function callSpawn(isChief: boolean) {
  const ctx = {
    deps: {},
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
    runId: "run-1",
    bot: { id: "bot-1", name: "Lead", spaceId: "space-1", isChief },
    thread: { id: "thread-1" },
  };
  return fleetTools.spawn_bot!(
    ctx as never,
    {
      name: "spawn_bot",
      args: { name: "Worker" },
      effectKey: "effect-1",
      finish: async (result: unknown) => result,
      persistEffectResult: async () => true,
    } as never,
  );
}

beforeEach(() => {
  vi.mocked(spawnBot).mockReset();
  vi.stubEnv("RAKAZO_HIRING_MODE", "enforce");
});

describe("spawn_bot hiring gate", () => {
  it("refuses a non-chief when hiring is enforced", async () => {
    await expect(callSpawn(false)).resolves.toEqual({
      error: "Only the chief can create bots. Ask your team lead to request a worker.",
    });
    expect(spawnBot).not.toHaveBeenCalled();
  });

  it("leaves the original behaviour when hiring is off", async () => {
    vi.stubEnv("RAKAZO_HIRING_MODE", "off");
    vi.mocked(spawnBot).mockResolvedValue({ botId: "worker-1", name: "Worker" } as never);
    await expect(callSpawn(false)).resolves.toEqual({ botId: "worker-1", name: "Worker" });
    expect(spawnBot).toHaveBeenCalledOnce();
  });
});
