import type { PrismaClient } from "../generated/prisma/client.js";
import { createRepos } from "./bot-repository.js";
import {
  CHIEF_CONSTITUTION,
  CHIEF_DESCRIPTION,
  CHIEF_OFFICE,
  CHIEF_OFFICE_CHARTER,
  orgTeamLeadInstructions,
} from "./chief-constitution.js";

export type ChiefOfficeRepos = Pick<ReturnType<typeof createRepos>, "createBot">;

export type ChiefOfficeResult = {
  /** False when the Space already had a Chief; nothing is written then. */
  created: boolean;
  chiefId: string | null;
  teamId: string | null;
  leadId: string | null;
};

/**
 * A new Space starts with the layer that organizes it: its Chief, and the team that builds teams.
 * The Chief has no model and no permissions of its own; those arrive with the owner's configuration.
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

  return { created: true, chiefId: chief.id, teamId: team.id, leadId: lead.id };
}
