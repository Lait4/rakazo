import type { PrismaClient } from "../generated/prisma/client.js";

/**
 * Our change (0047): a team owns a sidebar group the moment it exists.
 *
 * Teams are structures, but the roster only knows bot sections. Until now a newly created
 * team appeared as its members under "Unassigned", so the owner had to tidy up by hand after
 * every hire — work nobody had been asked to do and nobody did. Making the section here, next
 * to the team itself, means every path that puts a bot in a team also organizes the roster:
 * a new team, an approved hire, and a move between teams. The organizing is not a separate
 * task a bot must remember; it is a consequence of joining.
 */
export async function ensureTeamSection(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    userId: string;
    name: string;
    botIds: readonly (string | null | undefined)[];
  },
): Promise<string> {
  const name =
    String(input.name ?? "")
      .trim()
      .slice(0, 120) || "Team";
  const section =
    (await prisma.botSection.findFirst({
      where: { spaceId: input.spaceId, name },
      select: { id: true },
    })) ??
    (await prisma.botSection.create({
      data: {
        spaceId: input.spaceId,
        userId: input.userId,
        name,
        position: await prisma.botSection.count({ where: { spaceId: input.spaceId } }),
      },
      select: { id: true },
    }));

  for (const botId of input.botIds) {
    if (!botId) continue;
    await prisma.bot.update({ where: { id: botId }, data: { sectionId: section.id } });
  }
  return section.id;
}
