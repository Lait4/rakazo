import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client.js";
import { CHIEF_CONSTITUTION, CHIEF_OFFICE } from "./chief-constitution.js";
import type { ChiefOfficeRepos } from "./chief-office.js";
import { ensureChiefOffice } from "./chief-office.js";

const created: { kind: string; data: Record<string, unknown> }[] = [];

function fakePrisma(chiefExists = false) {
  created.length = 0;
  const prisma = {
    bot: {
      findFirst: vi.fn(async () => (chiefExists ? { id: "chief-old" } : null)),
      update: vi.fn(async ({ where, data }: never) => {
        created.push({ kind: "bot.update", data: { where, data } as never });
        return {};
      }),
    },
    team: {
      findFirst: vi.fn(async () => ({ id: "team-old", leadBotId: "lead-old" })),
      create: vi.fn(async () => ({ id: "team-1" })),
      update: vi.fn(async () => ({})),
    },
  } as unknown as PrismaClient;
  const createBot = vi.fn(async (_actor: unknown, input: { name: string }) => ({
    id: input.name === CHIEF_OFFICE.chiefName ? "chief-1" : "lead-1",
    name: input.name,
    threadId: "t",
  }));
  return { prisma, repos: { createBot } as unknown as ChiefOfficeRepos, createBot };
}

describe("ensureChiefOffice", () => {
  it("creates the Chief, the organizing team and its lead, in one pass", async () => {
    const { prisma, repos, createBot } = fakePrisma();
    const result = await ensureChiefOffice(prisma, { spaceId: "s1", userId: "u1" }, { repos });
    expect(result).toEqual({
      created: true,
      chiefId: "chief-1",
      teamId: "team-1",
      leadId: "lead-1",
    });
    const names = createBot.mock.calls.map(
      ([, input]) => (input as unknown as { name: string }).name,
    );
    expect(names).toEqual([CHIEF_OFFICE.chiefName, CHIEF_OFFICE.leadName]);
    const chiefCall = createBot.mock.calls[0]![1] as unknown as {
      instructions: string;
      fleetManagement: boolean;
    };
    expect(chiefCall.instructions).toBe(CHIEF_CONSTITUTION);
    expect(chiefCall.fleetManagement).toBe(true);
    const leadCall = createBot.mock.calls[1]![1] as unknown as {
      instructions: string;
      parentBotId: string;
    };
    expect(leadCall.instructions).toContain("team-1");
    expect(leadCall.parentBotId).toBe("chief-1");
  });

  it("writes nothing when the Space already has a Chief", async () => {
    const { prisma, repos, createBot } = fakePrisma(true);
    const result = await ensureChiefOffice(prisma, { spaceId: "s1", userId: "u1" }, { repos });
    expect(result).toEqual({
      created: false,
      chiefId: "chief-old",
      teamId: "team-old",
      leadId: "lead-old",
    });
    expect(repos.createBot).not.toHaveBeenCalled();
  });

  it("keeps the constitution the file says", async () => {
    const file = await readFile(
      new URL("../../../../config/chief-constitution.md", import.meta.url),
      "utf8",
    );
    expect(CHIEF_CONSTITUTION.trim()).toBe(file.trim());
  });
});
