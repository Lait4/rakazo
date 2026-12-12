import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client.js";
import {
  CHIEF_CONSTITUTION,
  CHIEF_OFFICE,
  CHIEF_OFFICE_CHARTER,
  ORG_TEAM_MEMBERS,
  orgTeamLeadInstructions,
} from "./chief-constitution.js";
import type { ChiefOfficeRepos } from "./chief-office.js";
import { ensureChiefOffice, ensureOrgTeamMembers } from "./chief-office.js";

const created: { kind: string; data: Record<string, unknown> }[] = [];

function fakePrisma(chiefExists = false) {
  created.length = 0;
  const spawnKeys = new Set<string>();
  const sections: { id: string; name: string }[] = [];
  const prisma = {
    bot: {
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where?: { spawnKey?: string; id?: string; isChief?: boolean };
        } = {}) => {
          if (where?.spawnKey) {
            return spawnKeys.has(where.spawnKey) ? { id: where.spawnKey } : null;
          }
          if (where?.id) return { id: where.id };
          if (where?.isChief) {
            if (spawnKeys.has("chief-office")) return { id: "chief-1" };
            return chiefExists ? { id: "chief-old" } : null;
          }
          return chiefExists ? { id: "chief-old" } : null;
        },
      ),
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
    botSection: {
      findFirst: vi.fn(async ({ where }: { where: { name: string } }) => {
        const found = sections.find((section) => section.name === where.name);
        return found ? { id: found.id } : null;
      }),
      create: vi.fn(async ({ data }: { data: { name: string } }) => {
        const section = { id: `section-${sections.length + 1}`, name: data.name };
        sections.push(section);
        return { id: section.id };
      }),
      count: vi.fn(async () => sections.length),
    },
  } as unknown as PrismaClient;
  const createBot = vi.fn(
    async (
      _actor: unknown,
      input: { name: string; spawnKey?: string },
    ): Promise<{ id: string; name: string; threadId: string }> => {
      if (input.spawnKey) spawnKeys.add(input.spawnKey);
      return {
        id:
          input.name === CHIEF_OFFICE.chiefName
            ? "chief-1"
            : input.name === CHIEF_OFFICE.leadName
              ? "lead-1"
              : `worker-${input.spawnKey?.split(":").at(-1)}`,
        name: input.name,
        threadId: "t",
      };
    },
  );
  return { prisma, repos: { createBot } as unknown as ChiefOfficeRepos, createBot };
}

describe("ensureChiefOffice", () => {
  it("creates the Chief and the eight-member organizing team in one pass", async () => {
    const { prisma, repos, createBot } = fakePrisma();
    const result = await ensureChiefOffice(prisma, { spaceId: "s1", userId: "u1" }, { repos });
    expect(result).toEqual({
      created: true,
      chiefId: "chief-1",
      teamId: "team-1",
      leadId: "lead-1",
    });
    const calls = createBot.mock.calls.map(([, input]) => input);
    expect(calls.map((input) => input.name)).toEqual([
      CHIEF_OFFICE.chiefName,
      CHIEF_OFFICE.leadName,
      ...ORG_TEAM_MEMBERS.map((member) => member.name),
    ]);
    const chiefCall = calls[0]! as unknown as {
      instructions: string;
      fleetManagement: boolean;
    };
    expect(chiefCall.instructions).toBe(CHIEF_CONSTITUTION);
    expect(chiefCall.fleetManagement).toBe(true);
    const leadCall = calls[1]! as unknown as {
      instructions: string;
      parentBotId: string;
    };
    expect(leadCall.instructions).toContain("team-1");
    expect(leadCall.parentBotId).toBe("chief-1");

    // Every worker belongs to the lead and to the same team; none is a second lead.
    for (const [index, member] of ORG_TEAM_MEMBERS.entries()) {
      const call = calls[index + 2]! as unknown as {
        instructions: string;
        description: string;
        parentBotId: string;
        spawnKey: string;
      };
      expect(call.instructions.length).toBeGreaterThan(100);
      expect(call.description).toBe(member.description);
      expect(call.parentBotId).toBe("lead-1");
      expect(call.spawnKey).toBe(`org-worker:team-1:${member.key}`);
      expect(call.instructions).toContain("لا تكلم الرئيس العام");
      expect(call.instructions).toContain("لا تعتمد ولا توظّف");
      expect(call.instructions).toContain("تفويضًا ضيقًا مؤقتًا");
      expect(call.instructions).toContain("البصمة");
    }
    const teamUpdates = created
      .map((entry) => (entry.data as { data?: { teamId?: string; isTeamLead?: boolean } }).data)
      .filter((data) => data?.teamId === "team-1");
    expect(teamUpdates).toHaveLength(ORG_TEAM_MEMBERS.length + 1);
    expect(teamUpdates.filter((data) => data?.isTeamLead)).toHaveLength(1);

    // The team is one visible group: the lead and its eight workers sit in a single section
    // named after the team, so the roster shows the group instead of nine loose bots.
    const sectionUpdates = created
      .map((entry) => entry.data as { where?: { id?: string }; data?: { sectionId?: string } })
      .filter((entry) => entry.data?.sectionId);
    // The Chief heads the group too, so the sidebar never shows it as "Unassigned".
    expect(sectionUpdates).toHaveLength(ORG_TEAM_MEMBERS.length + 2);
    expect(sectionUpdates.map((entry) => entry.where?.id).sort()).toEqual(
      ["chief-1", "lead-1", ...ORG_TEAM_MEMBERS.map((member) => `worker-${member.key}`)].sort(),
    );
    expect(sectionUpdates[0]!.data!.sectionId).toBe("section-1");
  });

  it("fills a partial team without duplicating a member", async () => {
    const { prisma, repos, createBot } = fakePrisma();
    const input = { spaceId: "s1", userId: "u1", teamId: "team-1", leadId: "lead-1" };
    const first = await ensureOrgTeamMembers(prisma, input, { repos });
    expect(first.createdNames).toEqual(ORG_TEAM_MEMBERS.map((member) => member.name));
    createBot.mockClear();
    const second = await ensureOrgTeamMembers(prisma, input, { repos });
    expect(second.createdNames).toEqual([]);
    expect(createBot).not.toHaveBeenCalled();
    // A retry reuses the group instead of creating a second one with the same name.
    expect(
      (prisma as unknown as { botSection: { create: { mock: { calls: unknown[] } } } }).botSection
        .create.mock.calls,
    ).toHaveLength(1);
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
    expect(createBot).not.toHaveBeenCalled();
  });

  it("keeps the constitution and the team's rules the files say", async () => {
    const file = await readFile(
      new URL("../../../../config/chief-constitution.md", import.meta.url),
      "utf8",
    );
    expect(CHIEF_CONSTITUTION.trim()).toBe(file.trim());
    expect(orgTeamLeadInstructions("team-1")).toContain("أنت المرسل الوحيد للرئيس العام");
    expect(orgTeamLeadInstructions("team-1")).toContain("ولا تقدر تعدّلها أو تحذفها");
    expect(CHIEF_OFFICE_CHARTER).toContain("المالك يطلق");
    expect(ORG_TEAM_MEMBERS).toHaveLength(8);
    expect(new Set(ORG_TEAM_MEMBERS.map((member) => member.name)).size).toBe(8);
  });
});
