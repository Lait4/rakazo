import { recordAuditEvent } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hireTools } from "./run-tools-hire.js";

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
