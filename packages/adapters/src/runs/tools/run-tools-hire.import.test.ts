import { recordAuditEvent } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnBot } from "../../bots/child-bots.js";
import type { TeamBlueprint } from "../../tools/team-blueprint.js";
import { renderTeamBlueprint, TEAM_BLUEPRINT_FORMAT } from "../../tools/team-blueprint.js";
import { hireTools } from "./run-tools-hire.js";

vi.mock("../../bots/child-bots.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnBot: vi.fn(),
}));

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordAuditEvent: vi.fn(async () => undefined),
}));

const blueprint: TeamBlueprint = {
  format: TEAM_BLUEPRINT_FORMAT,
  name: "فريق-الاختبار",
  charter: "Show the source or say nothing.",
  lead: {
    name: "قائد-الاختبار",
    description: "Runs it",
    instructions: "Lead.\n\nReport evidence.",
  },
  workers: [
    { name: "باحث", description: "Reads", instructions: "Quote pages." },
    { name: "كاتب", description: "", instructions: "Write short." },
  ],
};
const blueprintText = renderTeamBlueprint(blueprint, { exportedAt: "2026-12-03" });

function harness(options: { existingTeam?: boolean; workerFails?: string } = {}) {
  const createdBots: string[] = [];
  let spawnCount = 0;
  const botUpdate = vi.fn(async () => ({}));
  const botUpdateMany = vi.fn(async () => ({ count: 0 }));
  const teamCreate = vi.fn(async (input: { data: Record<string, unknown> }) => ({
    id: "team-new",
    name: input.data.name,
  }));
  const teamUpdate = vi.fn(async () => ({}));
  const teamDelete = vi.fn(async () => ({}));
  const roleLeaseCreate = vi.fn(async () => ({}));
  const roleLeaseDeleteMany = vi.fn(async () => ({ count: 0 }));
  const prisma = {
    bot: { update: botUpdate, updateMany: botUpdateMany },
    team: {
      findUnique: async () =>
        options.existingTeam ? { id: "team-old", leadBotId: "lead-old" } : null,
      count: async () => 0,
      create: teamCreate,
      update: teamUpdate,
      delete: teamDelete,
    },
    roleLease: { create: roleLeaseCreate, deleteMany: roleLeaseDeleteMany },
    hireRequest: { count: async () => 0 },
    artifact: {
      findFirst: async () => ({
        id: "art-1",
        name: "team.md",
        storageKey: "key-1",
        size: blueprintText.length,
      }),
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const ctx = {
    deps: {
      prisma,
      artifacts: { get: async () => new TextEncoder().encode(blueprintText) },
    },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
    bot: { id: "chief-1", name: "Chief", isChief: true, spaceId: "space-1" },
    thread: { id: "thread-1" },
    context: {},
    effectKey: "effect-1",
  };
  vi.mocked(spawnBot).mockImplementation((async (_deps: unknown, input: { name: string }) => {
    if (options.workerFails && input.name === options.workerFails) return { error: "name taken" };
    spawnCount += 1;
    const botId = `bot-${spawnCount}`;
    createdBots.push(botId);
    return { ok: true, botId, name: input.name };
  }) as never);

  const call = (args: Record<string, unknown>) =>
    hireTools.import_team!(
      ctx as never,
      {
        name: "import_team",
        args,
        effectKey: "effect-1",
        finish: async (r: unknown) => r,
      } as never,
    );
  return {
    call,
    teamCreate,
    teamUpdate,
    teamDelete,
    botUpdate,
    botUpdateMany,
    roleLeaseCreate,
    roleLeaseDeleteMany,
    ctx,
  };
}

beforeEach(() => {
  vi.mocked(recordAuditEvent).mockClear();
  vi.mocked(spawnBot).mockReset();
  vi.stubEnv("RAKAZO_HIRING_MODE", "enforce");
  vi.stubEnv("RAKAZO_TEAMS_MAX", "20");
  vi.stubEnv("RAKAZO_TEAM_WORKERS_MAX", "4");
  vi.stubEnv("RAKAZO_AGENT_RUN_USD", "");
  vi.stubEnv("RAKAZO_AGENT_BOT_USD", "");
});

describe("import_team", () => {
  it("starts the lead and every worker, then records one audit event", async () => {
    const h = harness();
    const result = (await h.call({ content: blueprintText })) as Record<string, unknown>;
    expect(result).toMatchObject({
      ok: true,
      team: { id: "team-new", name: "فريق-الاختبار" },
      lead: { id: "bot-1", name: "قائد-الاختبار" },
      workers: [
        { id: "bot-2", name: "باحث" },
        { id: "bot-3", name: "كاتب" },
      ],
    });
    expect(vi.mocked(spawnBot)).toHaveBeenCalledTimes(3);
    expect(h.teamUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "team-new" }, data: { leadBotId: "bot-1" } }),
    );
    // The team id is the one fact the file cannot carry, so it is appended to the lead's own text.
    const leadCall = vi.mocked(spawnBot).mock.calls[0]![1] as { instructions: string };
    expect(leadCall.instructions).toContain("Lead.");
    expect(leadCall.instructions).toContain("Your team id is team-new.");
    expect(h.roleLeaseCreate).toHaveBeenCalledTimes(2);
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "team.imported" }),
    );
  });

  it("reads the attached file when no text is pasted", async () => {
    const h = harness();
    const result = (await h.call({ artifact_id: "art-1" })) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: true, team: { name: "فريق-الاختبار" } });
  });

  it("refuses a non-chief before reading anything", async () => {
    const h = harness();
    (h.ctx.bot as { isChief: boolean }).isChief = false;
    expect(await h.call({ content: blueprintText })).toEqual({
      error: "Only the chief can start a team from a file.",
    });
    expect(h.teamCreate).not.toHaveBeenCalled();
  });

  it("refuses a name that already exists instead of writing over a live team", async () => {
    const h = harness({ existingTeam: true });
    const result = (await h.call({ content: blueprintText })) as Record<string, unknown>;
    expect(result).toMatchObject({ teamId: "team-old" });
    expect(String(result.error)).toContain("already exists");
    expect(h.teamCreate).not.toHaveBeenCalled();
    expect(vi.mocked(spawnBot)).not.toHaveBeenCalled();
  });

  it("refuses a blueprint with no lead", async () => {
    const h = harness();
    const noLead = renderTeamBlueprint(
      { ...blueprint, lead: null, workers: [] },
      { exportedAt: "2026-12-03" },
    );
    const result = (await h.call({ content: noLead })) as Record<string, unknown>;
    expect(String(result.error)).toContain("no lead");
    expect(h.teamCreate).not.toHaveBeenCalled();
  });

  it("refuses more workers than the seats allow", async () => {
    vi.stubEnv("RAKAZO_TEAM_WORKERS_MAX", "1");
    const h = harness();
    const result = (await h.call({ content: blueprintText })) as Record<string, unknown>;
    expect(String(result.error)).toContain("a team holds 1");
    expect(h.teamCreate).not.toHaveBeenCalled();
  });

  it("leaves no half team when a worker cannot be created", async () => {
    const h = harness({ workerFails: "كاتب" });
    const result = (await h.call({ content: blueprintText })) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: false, rolledBack: 2 });
    expect(h.teamDelete).toHaveBeenCalledWith({ where: { id: "team-new" } });
    expect(h.botUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["bot-1", "bot-2"] } } }),
    );
    expect(h.roleLeaseDeleteMany).toHaveBeenCalled();
  });
});
