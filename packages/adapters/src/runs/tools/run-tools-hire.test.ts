import { recordAuditEvent } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnBot } from "../../bots/child-bots.js";
import { messageBot } from "../../messaging/bot-messages.js";
import { hireTools } from "./run-tools-hire.js";

vi.mock("../../bots/child-bots.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnBot: vi.fn(),
}));

vi.mock("../../messaging/bot-messages.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  messageBot: vi.fn(async () => ({ ok: true, botId: "chief-1", name: "Chief", delivered: "" })),
}));

/** The ceiling is off in these tests unless one turns it on: a role name is then a label. */
const roleCeiling = vi.hoisted(() => ({
  mode: "off" as string,
  roles: { worker: { allow: ["*"], deny: [] } } as Record<string, unknown>,
}));

vi.mock("@rakazo/core/node/role-policy", () => ({
  getRolePolicy: () => ({
    mode: roleCeiling.mode,
    default: "deny",
    bots: {},
    roles: roleCeiling.roles,
  }),
}));

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordAuditEvent: vi.fn(async () => undefined),
}));

function fakeCtx(bot: { isTeamLead: boolean; teamId: string | null }) {
  const create = vi.fn(async (input: { data: Record<string, unknown> }) => ({
    id: "hire-1",
    ...input.data,
  }));
  const ctx = {
    deps: { prisma: { bot: { findUnique: async () => bot }, hireRequest: { create } } },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
    bot: { id: "bot-1", name: "Lead" },
    thread: { id: "thread-1" },
  };
  const call = (args: Record<string, unknown>) =>
    hireTools.request_hire!(
      ctx as never,
      {
        name: "request_hire",
        args,
        finish: async (result: unknown) => result,
      } as never,
    );
  return { call, create };
}

beforeEach(() => {
  vi.mocked(recordAuditEvent).mockClear();
  vi.mocked(spawnBot).mockReset();
  vi.mocked(messageBot).mockClear();
  roleCeiling.mode = "off";
  vi.stubEnv("RAKAZO_HIRING_MODE", "enforce");
  vi.stubEnv("RAKAZO_AGENT_RUN_USD", "");
  vi.stubEnv("RAKAZO_AGENT_BOT_USD", "");
});

describe("request_hire", () => {
  it("tells a lead it does not hire, and files nothing", async () => {
    const { call, create } = fakeCtx({ isTeamLead: true, teamId: "team-1" });
    const result = (await call({
      team_id: "team-1",
      role_name: "Researcher",
      reason: "Need sources",
      tools: ["web_search"],
    })) as { error: string };
    expect(result.error).toContain("does not hire or request a hire");
    expect(result.error).toContain("approve_hire");
    expect(result.error).toContain("report_to_chief");
    expect(result.error).toContain("Nothing was filed");
    expect(create).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("gives the same rule to a bot that is not a lead", async () => {
    const { call, create } = fakeCtx({ isTeamLead: false, teamId: "team-1" });
    const result = (await call({ team_id: "team-1", role_name: "Researcher" })) as {
      error: string;
    };
    expect(result.error).toContain("Only the chief appoints a worker");
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps the rule first and adds the switch when hiring is off", async () => {
    vi.stubEnv("RAKAZO_HIRING_MODE", "off");
    const { call, create } = fakeCtx({ isTeamLead: true, teamId: "team-1" });
    const result = (await call({ team_id: "team-1", role_name: "Researcher" })) as {
      error: string;
    };
    expect(result.error).toContain("does not hire or request a hire");
    expect(result.error).toContain("RAKAZO_HIRING_MODE=enforce");
    expect(create).not.toHaveBeenCalled();
  });
});

function fakeChiefCtx(
  chief: boolean,
  request: Record<string, unknown> | null,
  team: Record<string, unknown> | null = { id: "team-1" },
) {
  const updateBot = vi.fn(async () => undefined);
  const updateRequest = vi.fn(async () => undefined);
  const createLease = vi.fn(async () => undefined);
  const createRequest = vi.fn(async (input: { data: Record<string, unknown> }) => ({
    id: "hire-direct-1",
    ...input.data,
  }));
  const ctx = {
    deps: {
      prisma: {
        bot: { update: updateBot, count: async () => 0 },
        botSection: {
          findFirst: async () => null,
          create: async () => ({ id: "section-1" }),
          count: async () => 0,
        },
        team: { findFirst: async () => team, findUnique: async () => team },
        hireRequest: {
          findFirst: async () => request,
          update: updateRequest,
          create: createRequest,
        },
        roleLease: { create: createLease },
      },
    },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
    bot: { id: "chief-1", name: "Chief", spaceId: "space-1", isChief: chief },
    thread: { id: "thread-1" },
    runId: "run-1",
  };
  const call = (args: Record<string, unknown>) =>
    hireTools.approve_hire!(
      ctx as never,
      {
        name: "approve_hire",
        args,
        effectKey: "effect-1",
        finish: async (result: unknown) => result,
        persistEffectResult: async () => true,
      } as never,
    );
  return { call, updateBot, updateRequest, createLease, createRequest };
}

const pending = {
  id: "hire-1",
  teamId: "team-1",
  roleName: "researcher",
  tools: ["web_search"],
  status: "pending",
};

describe("approve_hire", () => {
  it("refuses a non-chief", async () => {
    const { call } = fakeChiefCtx(false, pending);
    await expect(call({ request_id: "hire-1" })).resolves.toEqual({
      error: "Only the chief can appoint a worker.",
    });
    expect(spawnBot).not.toHaveBeenCalled();
  });

  it("refuses when hiring is off", async () => {
    vi.stubEnv("RAKAZO_HIRING_MODE", "off");
    const { call } = fakeChiefCtx(true, pending);
    await expect(call({ request_id: "hire-1" })).resolves.toEqual({
      error: "Hiring is off. Set RAKAZO_HIRING_MODE=enforce.",
    });
    expect(spawnBot).not.toHaveBeenCalled();
  });

  it("appoints from a pending request and binds the worker to its team", async () => {
    vi.mocked(spawnBot).mockResolvedValue({ botId: "worker-1", name: "Researcher" } as never);
    const { call, updateBot, updateRequest, createLease } = fakeChiefCtx(true, pending);
    await expect(call({ request_id: "hire-1" })).resolves.toEqual({
      botId: "worker-1",
      name: "Researcher",
    });
    expect(spawnBot).toHaveBeenCalledOnce();
    expect(updateBot).toHaveBeenCalledWith({
      where: { id: "worker-1" },
      data: expect.objectContaining({
        teamId: "team-1",
        appointedByBotId: "chief-1",
        disabledBuiltinTools: expect.arrayContaining(["shell"]),
      }),
    });
    expect(updateBot).toHaveBeenCalledWith({
      where: { id: "worker-1" },
      data: expect.objectContaining({
        disabledBuiltinTools: expect.not.arrayContaining(["web_search"]),
      }),
    });
    expect(updateRequest).toHaveBeenCalledWith({
      where: { id: "hire-1" },
      data: expect.objectContaining({ status: "approved", approvedByBotId: "chief-1" }),
    });
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "hire.approved" }),
    );
    expect(createLease).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ botId: "worker-1", grantedByBotId: "chief-1" }),
      }),
    );
  });

  it("appoints directly with team_id and role_name, with no request filed before", async () => {
    vi.mocked(spawnBot).mockResolvedValue({ botId: "worker-2", name: "Analyst" } as never);
    const { call, createRequest, updateBot, createLease } = fakeChiefCtx(true, null);
    await expect(
      call({
        team_id: "team-1",
        role_name: "Data Analyst",
        reason: "The lead reported a gap in sourcing",
        tools: ["web_search"],
      }),
    ).resolves.toEqual({ botId: "worker-2", name: "Analyst" });
    expect(createRequest).toHaveBeenCalledWith({
      data: expect.objectContaining({
        teamId: "team-1",
        roleName: "data-analyst",
        requestedByBotId: "chief-1",
        status: "approved",
        approvedByBotId: "chief-1",
        reason: "The lead reported a gap in sourcing",
      }),
    });
    expect(updateBot).toHaveBeenCalledWith({
      where: { id: "worker-2" },
      data: expect.objectContaining({ teamId: "team-1", appointedByBotId: "chief-1" }),
    });
    expect(createLease).toHaveBeenCalledOnce();
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "hire.approved" }),
    );
  });

  it("refuses a direct appointment into a team that is not in this space", async () => {
    const { call, createRequest } = fakeChiefCtx(true, null, null);
    await expect(call({ team_id: "team-9", role_name: "Analyst" })).resolves.toEqual({
      error: "No team with that id in this space.",
    });
    expect(createRequest).not.toHaveBeenCalled();
    expect(spawnBot).not.toHaveBeenCalled();
  });

  it("asks for team and role when no request id is given", async () => {
    const { call, createRequest } = fakeChiefCtx(true, null);
    await expect(call({})).resolves.toEqual({
      error: "Appoint directly with team_id and role_name, or pass request_id of a pending request.",
    });
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("refuses to appoint another chief directly", async () => {
    const { call, createRequest } = fakeChiefCtx(true, null);
    await expect(call({ team_id: "team-1", role_name: "Chief" })).resolves.toEqual({
      error: "The chief cannot appoint itself or another chief.",
    });
    expect(createRequest).not.toHaveBeenCalled();
  });

  // Our change (0044): with the ceiling enforced, an unknown role name refuses every tool on
  // the new worker, so the appointment is refused instead of producing a bot that cannot work.
  it("refuses a role name the ceiling does not know, and names the ones it does", async () => {
    roleCeiling.mode = "enforce";
    const { call, createRequest, createLease } = fakeChiefCtx(true, null);
    const result = (await call({ team_id: "team-1", role_name: "محلل-بيانات" })) as {
      error: string;
    };
    expect(result.error).toContain("is not a role on this deployment");
    expect(result.error).toContain("worker");
    expect(spawnBot).not.toHaveBeenCalled();
    expect(createRequest).not.toHaveBeenCalled();
    expect(createLease).not.toHaveBeenCalled();
  });

  it("appoints a role the ceiling knows while it is enforced", async () => {
    roleCeiling.mode = "enforce";
    vi.mocked(spawnBot).mockResolvedValue({ botId: "worker-3", name: "Worker" } as never);
    const { call, createLease } = fakeChiefCtx(true, null);
    await expect(
      call({ team_id: "team-1", role_name: "worker", tools: ["read_file"] }),
    ).resolves.toEqual({
      botId: "worker-3",
      name: "Worker",
    });
    expect(createLease).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ role: "worker" }) }),
    );
  });

  it("refuses an appointment that names no tools, and files nothing", async () => {
    const { call, createLease, createRequest } = fakeChiefCtx(true, null);
    const result = (await call({ team_id: "team-1", role_name: "worker" })) as {
      error?: string;
    };
    expect(result.error).toContain("read_file");
    expect(spawnBot).not.toHaveBeenCalled();
    expect(createLease).not.toHaveBeenCalled();
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("refuses a request to appoint another chief", async () => {
    const { call } = fakeChiefCtx(true, { ...pending, roleName: "Chief" });
    await expect(call({ request_id: "hire-1" })).resolves.toEqual({
      error: "The chief cannot appoint itself or another chief.",
    });
    expect(spawnBot).not.toHaveBeenCalled();
  });

  it("does not mark a failed spawn as approved", async () => {
    vi.mocked(spawnBot).mockResolvedValue({ error: "no room" } as never);
    const { call, updateRequest } = fakeChiefCtx(true, pending);
    await expect(call({ request_id: "hire-1" })).resolves.toEqual({ error: "no room" });
    expect(updateRequest).not.toHaveBeenCalled();
  });
});

describe("assign_bot_to_team", () => {
  function fakeAssignCtx(input: {
    chief?: boolean;
    target?: Record<string, unknown> | null;
    team?: Record<string, unknown> | null;
  }) {
    const updateBot = vi.fn(async () => undefined);
    const updateTeam = vi.fn(async () => undefined);
    const ctx = {
      deps: {
        prisma: {
          bot: {
            findFirst: async () => input.target ?? null,
            update: updateBot,
            count: async () => 0,
          },
          botSection: {
            findFirst: async () => null,
            create: async () => ({ id: "section-1" }),
            count: async () => 0,
          },
          team: {
            findFirst: async () => input.team ?? null,
            findUnique: async () => input.team ?? null,
            update: updateTeam,
          },
          $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
            fn({ bot: { update: updateBot }, team: { update: updateTeam } }),
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: { id: "chief-1", name: "Chief", spaceId: "space-1", isChief: input.chief ?? true },
      thread: { id: "thread-1" },
    };
    const call = (args: Record<string, unknown>) =>
      hireTools.assign_bot_to_team!(
        ctx as never,
        { name: "assign_bot_to_team", args, finish: async (result: unknown) => result } as never,
      );
    return { call, updateBot, updateTeam };
  }

  const member = {
    id: "scout-1",
    name: "scout",
    isChief: false,
    isTeamLead: false,
    teamId: null,
    team: null,
  };
  const team = { id: "team-1", name: "فريق-بحث", leadBotId: "lead-1" };

  it("refuses a non-chief", async () => {
    const { call } = fakeAssignCtx({ chief: false, target: member, team });
    await expect(call({ bot_id: "scout-1", team_id: "team-1" })).resolves.toEqual({
      error: "Only the chief can assign a bot to a team.",
    });
  });

  it("moves an existing bot without archiving it", async () => {
    const { call, updateBot, updateTeam } = fakeAssignCtx({ target: member, team });
    await expect(call({ bot_id: "scout-1", team_id: "team-1" })).resolves.toEqual({
      ok: true,
      bot: { id: "scout-1", name: "scout" },
      team: { id: "team-1", name: "فريق-بحث" },
      role: "member",
      previousTeam: null,
    });
    expect(updateBot).toHaveBeenCalledWith({
      where: { id: "scout-1" },
      data: { teamId: "team-1", isTeamLead: false, appointedByBotId: "chief-1" },
    });
    expect(updateTeam).not.toHaveBeenCalled();
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "team.bot.assigned" }),
    );
  });

  it("refuses to strip a lead from another team", async () => {
    const { call, updateBot } = fakeAssignCtx({
      target: { ...member, isTeamLead: true, teamId: "team-2", team: { name: "تجربة" } },
      team,
    });
    await expect(call({ bot_id: "scout-1", team_id: "team-1" })).resolves.toEqual({
      error: 'That bot leads "تجربة". Assign a new lead there first.',
    });
    expect(updateBot).not.toHaveBeenCalled();
  });

  it("promotes a member and demotes the previous lead to a member", async () => {
    const { call, updateBot, updateTeam } = fakeAssignCtx({ target: member, team });
    await expect(call({ bot_id: "scout-1", team_id: "team-1", as_lead: true })).resolves.toEqual({
      ok: true,
      bot: { id: "scout-1", name: "scout" },
      team: { id: "team-1", name: "فريق-بحث" },
      role: "lead",
      previousTeam: null,
    });
    expect(updateBot).toHaveBeenCalledWith({
      where: { id: "lead-1" },
      data: { isTeamLead: false },
    });
    expect(updateBot).toHaveBeenCalledWith({
      where: { id: "scout-1" },
      data: { teamId: "team-1", isTeamLead: true, appointedByBotId: "chief-1" },
    });
    expect(updateTeam).toHaveBeenCalledWith({
      where: { id: "team-1" },
      data: { leadBotId: "scout-1" },
    });
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "team.lead.changed" }),
    );
  });

  it("refuses the chief itself", async () => {
    const { call } = fakeAssignCtx({ target: { ...member, id: "chief-1", isChief: true }, team });
    await expect(call({ bot_id: "chief-1", team_id: "team-1" })).resolves.toEqual({
      error: "The chief cannot join a team.",
    });
  });

  it("refuses an unknown team", async () => {
    const { call } = fakeAssignCtx({ target: member, team: null });
    await expect(call({ bot_id: "scout-1", team_id: "team-1" })).resolves.toEqual({
      error: "Unknown team in this space.",
    });
  });
});

describe("work request chain", () => {
  function chainCtx(
    input: {
      bot?: Record<string, unknown>;
      team?: Record<string, unknown> | null;
      target?: Record<string, unknown> | null;
      request?: Record<string, unknown> | null;
      rows?: Record<string, unknown>[];
    } = {},
  ) {
    const create = vi.fn(async (value: { data: Record<string, unknown> }) => ({
      id: "req-new",
      ...value.data,
    }));
    const update = vi.fn(
      async (value: { where: { id: string }; data: Record<string, unknown> }) => ({
        id: value.where.id,
        ...value.data,
      }),
    );
    const findMany = vi.fn(async () => input.rows ?? []);
    const ctx = {
      deps: {
        prisma: {
          bot: {
            findUnique: async ({ where }: { where: { id: string } }) =>
              where.id === "lead-1"
                ? { id: "lead-1", name: "Lead", archivedAt: null }
                : (input.bot ?? {
                    id: "worker-1",
                    name: "Worker",
                    isChief: false,
                    isTeamLead: false,
                    teamId: "team-1",
                  }),
            findFirst: async () => input.target ?? null,
            findMany: async () => [],
            count: async () => 0,
          },
          team: {
            findFirst: async () =>
              input.team === undefined
                ? { id: "team-1", name: "فريق-بحث", leadBotId: "lead-1" }
                : input.team,
            findMany: async () => [],
          },
          workRequest: {
            findUnique: async () => null,
            findFirst: async () => input.request ?? null,
            findMany,
            create,
            update,
          },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: {
        id: "worker-1",
        name: "Worker",
        spaceId: "space-1",
        isChief: false,
        isTeamLead: false,
      },
      thread: { id: "thread-1" },
    };
    const call = (tool: string, args: Record<string, unknown>) =>
      hireTools[tool]!(
        ctx as never,
        {
          name: tool,
          args,
          effectKey: "effect-1",
          finish: async (result: unknown) => result,
          persistEffectResult: async () => true,
        } as never,
      );
    return { call, create, update, findMany };
  }

  it("a worker's request goes to its own lead, not the chief", async () => {
    const { call, create } = chainCtx();
    await expect(
      call("request_to_lead", {
        kind: "information",
        summary: "Need the source list",
        unknowns: "Which sources count as trusted here",
        acceptance: "One checked list with links",
      }),
    ).resolves.toEqual({ ok: true, requestId: "req-new", delivered: true, to: "Lead" });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          toBotId: "lead-1",
          teamId: "team-1",
          requestedByBotId: "worker-1",
          depth: 0,
          unknowns: "Which sources count as trusted here",
          acceptance: "One checked list with links",
        }),
      }),
    );
  });

  it("a contradiction creates a replacement and invalidates the old request", async () => {
    const { call, create, update } = chainCtx({
      request: {
        id: "req-old",
        status: "approved",
        summary: "Use the first source list",
        requestedByBotId: "worker-1",
        toBotId: "lead-1",
      },
    });
    await expect(
      call("request_to_lead", {
        kind: "information",
        summary: "Use the corrected source list",
        contradicts_request_id: "req-old",
      }),
    ).resolves.toEqual({ ok: true, requestId: "req-new", delivered: true, to: "Lead" });
    expect(update).toHaveBeenCalledWith({
      where: { id: "req-old" },
      data: { status: "invalidated" },
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ dedupeKey: "work-request-contradiction:effect-1" }),
      }),
    );
  });

  it("the chief cannot send a worker request", async () => {
    const { call, create } = chainCtx({
      bot: { id: "chief-1", name: "Chief", isChief: true, isTeamLead: false, teamId: null },
    });
    await expect(call("request_to_lead", { kind: "other", summary: "x" })).resolves.toEqual({
      error: "The chief answers requests; it does not send one to a lead.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("a lead cannot assign work outside its own team", async () => {
    const leadBot = {
      id: "lead-1",
      name: "Lead",
      isChief: false,
      isTeamLead: true,
      teamId: "team-1",
    };
    const { call, create } = chainCtx({
      bot: leadBot,
      target: { id: "other-1", name: "Other", isTeamLead: false, teamId: "team-2" },
    });
    await expect(
      call("assign_work", { bot_id: "other-1", summary: "Do the thing" }),
    ).resolves.toEqual({ error: "You can only assign work to a worker in your own team." });
    expect(create).not.toHaveBeenCalled();
  });

  it("closing without evidence is refused", async () => {
    const { call, update } = chainCtx({
      request: { id: "req-1", toBotId: "worker-1", status: "pending" },
    });
    await expect(call("close_request", { request_id: "req-1", evidence: "x" })).resolves.toEqual({
      error: "Evidence is required: a link, file path, id, or test result.",
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("closing with evidence marks the request done", async () => {
    const { call, update } = chainCtx({
      request: {
        id: "req-1",
        toBotId: "worker-1",
        requestedByBotId: "lead-1",
        status: "pending",
        summary: "Write the note",
      },
    });
    await expect(
      call("close_request", {
        request_id: "req-1",
        evidence: "file:///home/ubuntu/note.md",
        unknowns: "none",
      }),
    ).resolves.toEqual({ ok: true, requestId: "req-1", status: "done", delivered: true });
    expect(update).toHaveBeenCalledWith({
      where: { id: "req-1" },
      data: expect.objectContaining({ status: "done", evidence: "file:///home/ubuntu/note.md" }),
    });
  });

  it("incoming list only reads requests addressed to this bot", async () => {
    const { call, findMany } = chainCtx({ rows: [] });
    await call("list_team_requests", { direction: "in", status: "pending" });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ toBotId: "worker-1", status: "pending" }),
      }),
    );
  });
});

describe("team charter (0031)", () => {
  function charterCtx(
    options: {
      isChief?: boolean;
      team?: Record<string, unknown> | null;
      botTeamId?: string | null;
    } = {},
  ) {
    const update = vi.fn(
      async (value: { where: { id: string }; data: Record<string, unknown> }) => ({
        id: value.where.id,
        name: "فريق-بحث",
        ...value.data,
      }),
    );
    const ctx = {
      deps: {
        prisma: {
          bot: {
            findUnique: async () => ({
              teamId: options.botTeamId === undefined ? "team-1" : options.botTeamId,
            }),
          },
          team: {
            findFirst: async () =>
              options.team === undefined
                ? { id: "team-1", name: "فريق-بحث", charter: "Purpose, boundaries and evidence." }
                : options.team,
            update,
          },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: {
        id: "chief-1",
        name: "Chief",
        spaceId: "space-1",
        isChief: options.isChief ?? true,
        isTeamLead: false,
      },
      thread: { id: "thread-1" },
    };
    const call = (tool: string, args: Record<string, unknown>) =>
      hireTools[tool]!(
        ctx as never,
        {
          name: tool,
          args,
          effectKey: "effect-1",
          bypassApproval: false,
          finish: async (result: unknown) => result,
          persistEffectResult: async () => true,
        } as never,
      );
    return { call, update };
  }

  const charter =
    "This team watches the owner's health and calendar. It does not spend money, publish, delete, or sign as the owner. It reports one checked source per claim and closes work with a link or id.";

  it("only the chief sets a charter", async () => {
    const { call, update } = charterCtx({ isChief: false });
    await expect(call("set_team_charter", { team_id: "team-1", charter })).resolves.toEqual({
      error: "Only the chief can set a team charter.",
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("the chief stores the charter on the team", async () => {
    const { call, update } = charterCtx();
    await expect(call("set_team_charter", { team_id: "team-1", charter })).resolves.toEqual({
      ok: true,
      teamId: "team-1",
      team: "فريق-بحث",
      charter,
    });
    expect(update).toHaveBeenCalledWith({
      where: { id: "team-1" },
      data: { charter },
      select: { id: true, name: true, charter: true },
    });
  });

  it("a worker reads its own team's charter", async () => {
    const { call } = charterCtx({ isChief: false });
    await expect(call("read_team_charter", {})).resolves.toEqual({
      ok: true,
      teamId: "team-1",
      team: "فريق-بحث",
      charter: "Purpose, boundaries and evidence.",
      note: undefined,
    });
  });

  it("a missing charter is reported, not invented", async () => {
    const { call } = charterCtx({
      isChief: false,
      team: { id: "team-1", name: "فريق-بحث", charter: null },
    });
    await expect(call("read_team_charter", {})).resolves.toEqual({
      ok: true,
      teamId: "team-1",
      team: "فريق-بحث",
      charter: null,
      note: "This team has no charter yet. Ask the chief to set one.",
    });
  });
});

describe("grant_action (0030)", () => {
  function grantCtx(
    options: {
      isChief?: boolean;
      bypassApproval?: boolean;
      approved?: boolean;
      target?: Record<string, unknown> | null;
      duplicate?: Record<string, unknown> | null;
    } = {},
  ) {
    const create = vi.fn(async (value: { data: Record<string, unknown> }) => ({
      id: "grant-new",
      ...value.data,
    }));
    const ctx = {
      deps: {
        prisma: {
          bot: {
            findFirst: async () =>
              options.target === undefined ? { id: "worker-1", name: "Worker" } : options.target,
          },
          grant: {
            findUnique: async () => options.duplicate ?? null,
            create,
          },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: {
        id: "chief-1",
        name: "Chief",
        spaceId: "space-1",
        isChief: options.isChief ?? true,
        isTeamLead: false,
      },
      thread: { id: "thread-1" },
    };
    const call = (args: Record<string, unknown>) =>
      hireTools.grant_action!(
        ctx as never,
        {
          name: "grant_action",
          args,
          effectKey: "effect-1",
          bypassApproval: options.bypassApproval ?? false,
          nextApprovedTool: options.approved ? "grant_action" : undefined,
          finish: async (result: unknown) => result,
          persistEffectResult: async () => true,
        } as never,
      );
    return { call, create };
  }

  const valid = {
    action: "money",
    bot_id: "worker-1",
    reason: "The team needs to pay a checked invoice.",
  };

  it("records an owner grant after explicit approval", async () => {
    const { call, create } = grantCtx({ approved: true });
    await expect(call(valid)).resolves.toEqual({
      ok: true,
      grantId: "grant-new",
      action: "money",
      bot: "Worker",
      expiresAt: expect.any(String),
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "money",
        source: "owner",
        grantedByUserId: "user-1",
        grantedByBotId: "chief-1",
        granteeBotId: "worker-1",
        dedupeKey: "grant-action:effect-1",
      }),
    });
  });

  it("refuses money that skipped the owner card", async () => {
    const { call, create } = grantCtx({ bypassApproval: true });
    await expect(call(valid)).resolves.toEqual({
      error: "Spending money needs the owner's own approval, not the chief's.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("grants a permission the chief authorizes, without the owner", async () => {
    const { call, create } = grantCtx({ bypassApproval: true });
    await expect(
      call({ ...valid, action: "publishing", reason: "Publish the team's weekly report." }),
    ).resolves.toMatchObject({ ok: true, action: "publishing" });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ source: "chief" }) }),
    );
  });

  it("refuses a non-chief grant request", async () => {
    const { call, create } = grantCtx({ isChief: false });
    await expect(call(valid)).resolves.toEqual({ error: "Only the chief can ask for a grant." });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses an unknown action", async () => {
    const { call, create } = grantCtx();
    await expect(call({ ...valid, action: "anything" })).resolves.toEqual({
      error: "Unknown reserved action.",
    });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("request_to_chief (0028)", () => {
  function leadCtx(isTeamLead: boolean) {
    const create = vi.fn(async (input: { data: Record<string, unknown> }) => ({
      id: "req-1",
      ...input.data,
    }));
    const ctx = {
      deps: {
        prisma: {
          bot: {
            findUnique: async () => ({ isTeamLead, teamId: "team-1" }),
            findFirst: async () => ({ id: "chief-1", name: "Chief" }),
          },
          workRequest: { findUnique: async () => null, create },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: { id: "lead-1", name: "Lead", spaceId: "space-1" },
      thread: { id: "thread-1" },
    };
    const call = (args: Record<string, unknown>) =>
      hireTools.request_to_chief!(
        ctx as never,
        {
          name: "request_to_chief",
          args,
          effectKey: "effect-1",
          finish: async (result: unknown) => result,
        } as never,
      );
    return { call, create };
  }

  it("records the request and wakes the chief", async () => {
    const { call, create } = leadCtx(true);
    await expect(
      call({ kind: "budget", summary: "Need more tokens", details: "Two workers are blocked" }),
    ).resolves.toEqual({
      ok: true,
      requestId: "req-1",
      delivered: true,
      chief: "Chief",
      to: "Chief",
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "budget",
          summary: "Need more tokens",
          teamId: "team-1",
          requestedByBotId: "lead-1",
        }),
      }),
    );
    expect(messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { id: "lead-1", name: "Lead" },
      expect.objectContaining({ bot_id: "chief-1", intent: "request" }),
    );
  });

  it("refuses a bot that is not a team lead", async () => {
    const { call, create } = leadCtx(false);
    await expect(call({ kind: "budget", summary: "More tokens" })).resolves.toEqual({
      error: "Only a team lead can send a request to the chief.",
    });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("resolve_chief_request (0028)", () => {
  it("records the decision and replies to the lead", async () => {
    const update = vi.fn(async () => ({ id: "req-1", status: "approved" }));
    const ctx = {
      deps: {
        prisma: {
          workRequest: {
            findFirst: async () => ({
              id: "req-1",
              summary: "Need a tool",
              status: "pending",
              teamId: "team-1",
              kind: "permission",
              requestedByBotId: "lead-1",
            }),
            update,
          },
          bot: { findUnique: async () => ({ id: "lead-1", name: "Lead", archivedAt: null }) },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: { id: "chief-1", name: "Chief", isChief: true, spaceId: "space-1" },
      thread: { id: "thread-1" },
    };
    const result = await hireTools.resolve_chief_request!(
      ctx as never,
      {
        name: "resolve_chief_request",
        args: { request_id: "req-1", status: "approved", note: "Granted" },
        effectKey: "effect-1",
        finish: async (value: unknown) => value,
      } as never,
    );
    expect(result).toEqual({ ok: true, requestId: "req-1", status: "approved", delivered: true });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "approved", resolution: "Granted" }),
      }),
    );
    expect(messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ intent: "result" }),
    );
  });
});

describe("report_to_chief", () => {
  function reportCtx(options: { isTeamLead?: boolean; teamId?: string | null } = {}) {
    const create = vi.fn(async (input: { data: Record<string, unknown> }) => ({
      id: "report-1",
      ...input.data,
    }));
    const ctx = {
      deps: {
        prisma: {
          bot: {
            findUnique: async () => ({
              isTeamLead: options.isTeamLead ?? true,
              teamId: options.teamId === undefined ? "team-1" : options.teamId,
              name: "Lead",
            }),
            findFirst: async () => ({ id: "chief-1", name: "Chief" }),
          },
          workRequest: { findUnique: async () => null, create },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: { id: "lead-1", name: "Lead", spaceId: "space-1" },
      thread: { id: "thread-1" },
    };
    const call = (args: Record<string, unknown>) =>
      hireTools.report_to_chief!(
        ctx as never,
        {
          name: "report_to_chief",
          args,
          effectKey: "effect-report-1",
          finish: async (result: unknown) => result,
        } as never,
      );
    return { call, create };
  }

  it("files the bundle with its evidence and a digest of the stored fields", async () => {
    const { call, create } = reportCtx();
    const result = (await call({
      goal: "أضف بوت عتاد",
      done: [{ what: "مسح المزوّدين", evidence: "providers.md السطور 1-40" }],
      not_done: [{ what: "اختبار الدفع", why: "لا مفتاح" }],
      needs: ["مفتاح اختبار"],
      blockers: ["لا صلاحية"],
    })) as { ok: boolean; digest: string; done: number };

    expect(result.ok).toBe(true);
    expect(result.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(result.done).toBe(1);
    const data = create.mock.calls[0]![0].data as Record<string, string>;
    expect(data.kind).toBe("report");
    expect(data.summary).toBe("أضف بوت عتاد");
    expect(data.evidence).toContain("providers.md");
    expect(data.details).toContain("لم يُنجز");
    expect(data.details).toContain(result.digest);
    expect(data.teamId).toBe("team-1");
  });

  it("refuses a finished item with no evidence", async () => {
    const { call, create } = reportCtx();
    await expect(
      call({ goal: "شيء", done: [{ what: "بلا دليل" }] }),
    ).resolves.toEqual({ error: "Every done item needs evidence: بلا دليل" });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses an unfinished item with no reason and an empty bundle", async () => {
    const { call, create } = reportCtx();
    await expect(
      call({ goal: "شيء", not_done: [{ what: "مهمة" }] }),
    ).resolves.toEqual({ error: "Every not_done item needs a reason: مهمة" });
    await expect(call({ goal: "شيء", done: [], not_done: [] })).resolves.toEqual({
      error: "A report needs at least one done or not_done item.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a bot that is not a team lead", async () => {
    const { call, create } = reportCtx({ isTeamLead: false });
    await expect(call({ goal: "شيء", done: [{ what: "أ", evidence: "ب" }] })).resolves.toEqual({
      error: "Only a team lead reports to the chief. Workers use request_to_lead.",
    });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("set_bot_tools (0047)", () => {
  function fakeEquipCtx(input: {
    chief?: boolean;
    target?: Record<string, unknown> | null;
  }) {
    const updateBot = vi.fn(async () => undefined);
    const ctx = {
      deps: {
        prisma: {
          bot: { findFirst: async () => input.target ?? null, update: updateBot },
        },
      },
      run: { id: "run-1", userId: "user-1", spaceId: "space-1", threadId: "thread-1" },
      bot: { id: "chief-1", name: "Chief", spaceId: "space-1", isChief: input.chief ?? true },
      thread: { id: "thread-1" },
      runId: "run-1",
    };
    const call = (args: Record<string, unknown>) =>
      hireTools.set_bot_tools!(ctx as never, {
        name: "set_bot_tools",
        args,
        finish: async (result: unknown) => result,
      } as never);
    return { call, updateBot };
  }

  const worker = { id: "worker-1", name: "عامل", isChief: false, teamId: "team-1" };

  it("turns off everything the chief did not list, keeping the request loop", async () => {
    const { call, updateBot } = fakeEquipCtx({ target: worker });
    const result = (await call({
      bot_id: "worker-1",
      tools: ["read_file", "write_file", "shell"],
      reason: "needs to write the report",
    })) as { ok?: boolean; tools: string[] };
    expect(result.ok).toBe(true);
    expect(result.tools).toContain("request_to_lead");
    const written = (updateBot.mock.calls as unknown[][])[0]![0] as {
      data: { disabledBuiltinTools: string[] };
    };
    expect(written.data.disabledBuiltinTools).toContain("web_search");
    expect(written.data.disabledBuiltinTools).not.toContain("read_file");
    expect(written.data.disabledBuiltinTools).not.toContain("request_to_lead");
  });

  it("keeps the cadence tools of a team lead, whatever its job list says", async () => {
    const lead = { id: "lead-1", name: "قائد", isChief: false, isTeamLead: true, teamId: "team-1" };
    const { call, updateBot } = fakeEquipCtx({ target: lead });
    await call({ bot_id: "lead-1", tools: ["read_file"], reason: "its team needs a daily loop" });
    const written = (updateBot.mock.calls as unknown[][])[0]![0] as {
      data: { disabledBuiltinTools: string[] };
    };
    expect(written.data.disabledBuiltinTools).not.toContain("schedule_create");
    expect(written.data.disabledBuiltinTools).toContain("shell");
  });

  it("refuses when the caller is not the chief", async () => {
    const { call, updateBot } = fakeEquipCtx({ chief: false, target: worker });
    const result = (await call({ bot_id: "worker-1", tools: ["shell"] })) as { error?: string };
    expect(result.error).toContain("chief");
    expect(updateBot).not.toHaveBeenCalled();
  });

  it("refuses a bot outside a team, and a name the runtime does not offer", async () => {
    const loose = fakeEquipCtx({ target: { ...worker, teamId: null } });
    const noTeam = (await loose.call({ bot_id: "worker-1", tools: ["shell"] })) as {
      error?: string;
    };
    expect(noTeam.error).toContain("team");

    const real = fakeEquipCtx({ target: worker });
    const unknown = (await real.call({
      bot_id: "worker-1",
      tools: ["shell", "make_coffee"],
    })) as { error?: string };
    expect(unknown.error).toContain("make_coffee");
    expect(real.updateBot).not.toHaveBeenCalled();
  });
});
