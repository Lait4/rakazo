import { randomBytes } from "node:crypto";
import { getLogger } from "@rakazo/logging";
import { ensureChiefOffice } from "../bots/chief-office.js";
import type { PrismaClient } from "../database/client.js";
import { isUniqueViolation } from "../database/prisma-errors.js";

type OrganizationClient = Pick<
  PrismaClient,
  | "organization"
  | "member"
  | "space"
  | "spaceMember"
  | "memoryDocument"
  | "notificationPreference"
  | "user"
>;

function newId(): string {
  return randomBytes(16).toString("hex");
}

/**
 * An organization owned by `userId`, with a default Space of the same id and name. Each step
 * joins an existing row instead of failing, so a concurrent call with the same slug converges.
 * Returns the organization's id, which is also its default Space's.
 */
export async function createOrganizationWithDefaultSpace(
  prisma: OrganizationClient,
  input: { userId: string; orgId: string; name: string; slug: string },
): Promise<string> {
  const { userId, name, slug } = input;
  let orgId = input.orgId;
  try {
    await prisma.organization.create({
      data: { id: orgId, name, slug, createdAt: new Date() },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    orgId = (await prisma.organization.findUniqueOrThrow({ where: { slug } })).id;
  }
  // Before the Space, so the trigger joining members to the default Space finds none and the
  // SpaceMember below cannot collide, which would abort a caller's transaction.
  await prisma.member
    .create({
      data: { id: newId(), organizationId: orgId, userId, role: "owner", createdAt: new Date() },
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  await prisma.space
    .create({
      data: {
        id: orgId,
        organizationId: orgId,
        name,
        isDefault: true,
        createdByUserId: userId,
        createdAt: new Date(),
      },
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  await prisma.spaceMember
    .create({
      data: {
        id: newId(),
        spaceId: orgId,
        organizationId: orgId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  const hasMemory = await prisma.memoryDocument.findFirst({
    where: { spaceId: orgId, userId, scope: "user", path: "MEMORY.md" },
  });
  if (!hasMemory) {
    await prisma.memoryDocument
      .create({
        data: {
          spaceId: orgId,
          userId,
          scope: "user",
          path: "MEMORY.md",
          content: "# Space memory\n\nPreferences and context kept within this space live here.\n",
        },
      })
      .catch((error: unknown) => {
        if (!isUniqueViolation(error)) throw error;
      });
  }
  await prisma.notificationPreference
    .create({ data: { spaceId: orgId, userId } })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  return orgId;
}

export function personalOrganizationSlug(userId: string): string {
  return `user-${userId.slice(0, 12)}`;
}

/**
 * Turn the board lab on for the Spaces that were created before signup did it for them.
 *
 * A Space whose owner never had `board` is a Space where no ticket ever wakes a bot: the Chief
 * does everything himself and the team stands still, silently, forever. Fixing signup only helps
 * the Spaces created after the fix, so every boot repairs the ones already on disk. Only an
 * untouched set (`labs` empty or null) is repaired, so a choice made in Settings is left alone.
 */
export async function repairMissingBoardLab(
  prisma: Pick<PrismaClient, "$executeRaw">,
): Promise<number> {
  const repaired = await prisma.$executeRaw`
    UPDATE "user"
       SET labs = COALESCE(labs, '{}'::text[]) || 'board'::text
     WHERE labs IS NULL OR cardinality(labs) = 0`;
  return Number(repaired ?? 0);
}

/** Provision a personal workspace. Signup never grants deployment administration. */
export async function bootstrapUserSpace(
  prisma: OrganizationClient & Pick<PrismaClient, "deploymentSettings">,
  user: { id: string },
): Promise<{ spaceId: string }> {
  // Concurrent bootstraps for the same user (e.g. overlapping first phone inbounds) share the slug.
  const spaceId = await createOrganizationWithDefaultSpace(prisma, {
    userId: user.id,
    orgId: newId(),
    name: "Personal",
    slug: personalOrganizationSlug(user.id),
  });
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: { id: "default" },
    update: {},
  });
  // The Chief's constitution is built on tickets: a ticket is how work reaches a bot, and an
  // assignment wakes its owner. The board lab is what lets both happen, so a Space whose owner
  // never visits Settings must still start with it on; without it every team sits idle and the
  // Chief does all the work himself.
  const owner = await prisma.user.findUnique({ where: { id: user.id }, select: { labs: true } });
  if (owner && !(owner.labs ?? []).includes("board")) {
    await prisma.user
      .update({ where: { id: user.id }, data: { labs: [...(owner.labs ?? []), "board"] } })
      .catch((error) => getLogger().error("space.board_lab_failed", error, { spaceId }));
  }
  // A new Space starts with its Chief and the team that builds teams; neither has a model yet.
  // A failure here leaves a usable Space without its Chief, so it is logged, never swallowed.
  await ensureChiefOffice(prisma as PrismaClient, { spaceId, userId: user.id }).catch((error) =>
    getLogger().error("space.chief_office_failed", error, { spaceId }),
  );
  return { spaceId };
}
