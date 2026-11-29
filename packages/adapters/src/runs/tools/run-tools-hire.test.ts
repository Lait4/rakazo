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
  vi.stubEnv("RAKAZO_HIRING_MODE", "enforce");
  vi.stubEnv("RAKAZO_AGENT_RUN_USD", "");
  vi.stubEnv("RAKAZO_AGENT_BOT_USD", "");
});

describe("request_hire", () => {
  it("records a pending request for the lead's own team", async () => {
    const { call, create } = fakeCtx({ isTeamLead: true, teamId: "team-1" });
    await expect(
      call({ team_id: "team-1", role_name: "Researcher", reason: "Need sources", tools: ["web_search"] }),
    ).resolves.toEqual({ ok: true, requestId: "hire-1", status: "pending" });
    expect(create).toHaveBeenCalledOnce();
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "hire.requested", metadata: expect.objectContaining({ roleName: "Researcher" }) }),
    );
  });

  it("refuses a bot that is not a team lead", async () => {
    const { call, create } = fakeCtx({ isTeamLead: false, teamId: "team-1" });
    await expect(call({ team_id: "team-1", role_name: "Researcher" })).resolves.toEqual({
      error: "Only a team lead can request a worker.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a request for another team", async () => {
    const { call, create } = fakeCtx({ isTeamLead: true, teamId: "team-1" });
    await expect(call({ team_id: "team-2", role_name: "Researcher" })).resolves.toEqual({
      error: "You can only request a worker for your own team.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a request with no role name", async () => {
    const { call, create } = fakeCtx({ isTeamLead: true, teamId: "team-1" });
    await expect(call({ team_id: "team-1" })).resolves.toEqual({
      error: "team_id and role_name are required.",
    });
    expect(create).not.toHaveBeenCalled();
  });
});

function fakeChiefCtx(chief: boolean, request: Record<string, unknown> | null) {
  const updateBot = vi.fn(async () => undefined);
  const updateRequest = vi.fn(async () => undefined);
  const createLease = vi.fn(async () => undefined);
  const ctx = {
    deps: {
      prisma: {
        bot: { update: updateBot },
        hireRequest: { findFirst: async () => request, update: updateRequest },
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
  return { call, updateBot, updateRequest, createLease };
}

const pending = {
  id: "hire-1",
  teamId: "team-1",
  roleName: "Researcher",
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
      data: { teamId: "team-1", appointedByBotId: "chief-1" },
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

  it("refuses a request made by the chief itself", async () => {
    const { call } = fakeChiefCtx(true, { ...pending, requestedByBotId: "chief-1" });
    await expect(call({ request_id: "hire-1" })).resolves.toEqual({
      error: "The chief cannot appoint itself or another chief.",
    });
    expect(spawnBot).not.toHaveBeenCalled();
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
          chiefRequest: { findUnique: async () => null, create },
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
    ).resolves.toEqual({ ok: true, requestId: "req-1", delivered: true, chief: "Chief" });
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
          chiefRequest: {
            findFirst: async () => ({ id: "req-1", summary: "Need a tool", status: "pending", teamId: "team-1", kind: "permission", requestedByBotId: "lead-1" }),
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
      expect.objectContaining({ data: expect.objectContaining({ status: "approved", resolution: "Granted" }) }),
    );
    expect(messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ intent: "result" }),
    );
  });
});
