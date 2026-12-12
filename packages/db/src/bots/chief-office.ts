import { getLogger } from "@rakazo/logging";
import type { PrismaClient } from "../generated/prisma/client.js";
import { createThreadMessage } from "../threads/messages.js";
import { createRepos } from "./bot-repository.js";
import {
  CHIEF_CONSTITUTION,
  CHIEF_DESCRIPTION,
  CHIEF_GREETING,
  CHIEF_OFFICE,
  CHIEF_OFFICE_CHARTER,
  ORG_TEAM_MEMBERS,
  orgTeamLeadInstructions,
} from "./chief-constitution.js";
import { ensureTeamSection } from "./team-section.js";

export type ChiefOfficeRepos = Pick<ReturnType<typeof createRepos>, "createBot">;

/**
 * The Chief's first message, written once into its own thread before the owner says anything.
 * Static text, not a run: a Chief born with the Space has no model and no permissions yet, so a
 * real run could neither speak nor pay for itself. Idempotent: a thread that already holds any
 * message is left alone, so a retry or a restart never greets the owner twice.
 */
export async function ensureChiefGreeting(
  prisma: PrismaClient,
  input: { chiefId: string },
): Promise<{ created: boolean }> {
  const thread = await prisma.thread.findUnique({
    where: { botId: input.chiefId },
    select: { id: true },
  });
  if (!thread) return { created: false };
  const spoken = await prisma.message.findFirst({
    where: { threadId: thread.id },
    select: { id: true },
  });
  if (spoken) return { created: false };
  await createThreadMessage(prisma, {
    threadId: thread.id,
    role: "bot",
    botId: input.chiefId,
    blocks: [{ kind: "text", text: CHIEF_GREETING }],
  });
  return { created: true };
}

export type ChiefOfficeResult = {
  /** False when the Space already had a Chief; nothing is written then. */
  created: boolean;
  chiefId: string | null;
  teamId: string | null;
  leadId: string | null;
};

/**
 * A new Space starts with the layer that organizes it: its Chief, and the eight-member team that
 * proposes and designs teams. The Chief has no model and no permissions of its own; those arrive
 * with the owner's configuration.
 * Idempotent: a Space that already has a Chief is left exactly as it is.
 */
export async function ensureChiefOffice(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string },
  deps: { repos?: ChiefOfficeRepos } = {},
): Promise<ChiefOfficeResult> {
  const existingChief = await prisma.bot.findFirst({
    where: { spaceId: input.spaceId, isChief: true, archivedAt: null },
    select: { id: true },
  });
  if (existingChief) {
    const team = await prisma.team.findFirst({
      where: { spaceId: input.spaceId, name: CHIEF_OFFICE.teamName, archivedAt: null },
      select: { id: true, leadBotId: true },
    });
    // A Space created before the greeting existed gets it on its next bootstrap, once.
    await ensureChiefGreeting(prisma, { chiefId: existingChief.id }).catch((error) =>
      getLogger().error("space.chief_greeting_failed", error, { spaceId: input.spaceId }),
    );
    return {
      created: false,
      chiefId: existingChief.id,
      teamId: team?.id ?? null,
      leadId: team?.leadBotId ?? null,
    };
  }

  const repos = deps.repos ?? createRepos(prisma);
  const actor = {
    userId: input.userId,
    spaceId: input.spaceId,
    email: "",
    isDeploymentOwner: false,
  };

  const chief = await repos.createBot(actor, {
    name: CHIEF_OFFICE.chiefName,
    description: CHIEF_DESCRIPTION,
    instructions: CHIEF_CONSTITUTION,
    notifyOnFinish: true,
    fleetManagement: true,
    spawnKey: "chief-office",
  });
  await prisma.bot.update({
    where: { id: chief.id },
    data: { isChief: true, fleetManagement: true },
  });

  const team = await prisma.team.create({
    data: {
      spaceId: input.spaceId,
      userId: input.userId,
      name: CHIEF_OFFICE.teamName,
      charter: CHIEF_OFFICE_CHARTER,
      createdByBotId: chief.id,
    },
    select: { id: true },
  });

  const lead = await repos.createBot(actor, {
    name: CHIEF_OFFICE.leadName,
    description: `يقود ${CHIEF_OFFICE.teamName}: يقترح الفرق على الرئيس، ولا يدير شغلها.`,
    instructions: orgTeamLeadInstructions(team.id),
    notifyOnFinish: true,
    parentBotId: chief.id,
    spawnKey: `team-lead:${team.id}`,
  });
  await prisma.bot.update({ where: { id: lead.id }, data: { teamId: team.id, isTeamLead: true } });
  await prisma.team.update({ where: { id: team.id }, data: { leadBotId: lead.id } });

  // The proposing team is born whole: one lead and the seven workers that carry its cycle.
  await ensureOrgTeamMembers(
    prisma,
    { spaceId: input.spaceId, userId: input.userId, teamId: team.id, leadId: lead.id },
    { repos },
  );

  // The greeting comes after the whole office exists, so nothing it says can be missing yet.
  await ensureChiefGreeting(prisma, { chiefId: chief.id }).catch((error) =>
    getLogger().error("space.chief_greeting_failed", error, { spaceId: input.spaceId }),
  );

  return { created: true, chiefId: chief.id, teamId: team.id, leadId: lead.id };
}

/**
 * Fills the seven permanent workers of the proposing team. Each spawn key is fixed, so a retry
 * after a partial create completes the team instead of duplicating a member. Used at bootstrap
 * and by a one-off backfill of Spaces created before the team had its full roster.
 */
export async function ensureOrgTeamMembers(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string; teamId: string; leadId: string },
  deps: { repos?: ChiefOfficeRepos } = {},
): Promise<{ createdNames: string[] }> {
  const repos = deps.repos ?? createRepos(prisma);
  const actor = {
    userId: input.userId,
    spaceId: input.spaceId,
    email: "",
    isDeploymentOwner: false,
  };
  const createdNames: string[] = [];
  const memberIds: string[] = [];
  for (const member of ORG_TEAM_MEMBERS) {
    const spawnKey = `org-worker:${input.teamId}:${member.key}`;
    const existing = await prisma.bot.findFirst({
      where: { spaceId: input.spaceId, spawnKey },
      select: { id: true },
    });
    if (existing) {
      memberIds.push(existing.id);
      continue;
    }
    const worker = await repos.createBot(actor, {
      name: member.name,
      description: member.description,
      instructions: member.instructions,
      notifyOnFinish: true,
      parentBotId: input.leadId,
      spawnKey,
    });
    await prisma.bot.update({ where: { id: worker.id }, data: { teamId: input.teamId } });
    memberIds.push(worker.id);
    createdNames.push(member.name);
  }

  // The roster is one visible group in the sidebar, not eight loose bots. A bot section is the
  // system's own grouping: the same collapsible header other sections use, shared by the team.
  // The Chief runs the office but sits outside its team, so the roster left it alone under
  // "Unassigned". It heads the same group instead.
  const chief = await prisma.bot.findFirst({
    where: { spaceId: input.spaceId, isChief: true },
    select: { id: true },
  });
  await ensureTeamSection(prisma, {
    spaceId: input.spaceId,
    userId: input.userId,
    name: CHIEF_OFFICE.teamName,
    botIds: [chief?.id, input.leadId, ...memberIds],
  });

  return { createdNames };
}
