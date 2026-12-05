import { describe, expect, it, vi } from "vitest";
import { checkTeamQuota, checkWorkerQuota, teamWorkersMax, teamsMax } from "./span-limits.js";

function db(teamCount: number, botCount: number) {
  return {
    team: { count: vi.fn(async () => teamCount) },
    bot: { count: vi.fn(async () => botCount) },
  };
}

describe("span limits", () => {
  it("defaults to twenty teams and four workers per team", () => {
    vi.stubEnv("RAKAZO_TEAMS_MAX", "");
    vi.stubEnv("RAKAZO_TEAM_WORKERS_MAX", "");
    expect(teamsMax()).toBe(20);
    expect(teamWorkersMax()).toBe(4);
  });

  it("fails closed on nonsense values instead of lifting the ceiling", () => {
    vi.stubEnv("RAKAZO_TEAMS_MAX", "0");
    vi.stubEnv("RAKAZO_TEAM_WORKERS_MAX", "many");
    expect(teamsMax()).toBe(20);
    expect(teamWorkersMax()).toBe(4);
  });

  it("allows a team while there is room and names the ceiling when there is not", async () => {
    vi.stubEnv("RAKAZO_TEAMS_MAX", "2");
    const room = db(1, 0);
    await expect(
      checkTeamQuota(room as never, { spaceId: "space-1", userId: "user-1" }),
    ).resolves.toBeNull();
    expect(room.team.count).toHaveBeenCalledWith({
      where: { spaceId: "space-1", userId: "user-1", archivedAt: null },
    });

    const full = await checkTeamQuota(db(2, 0) as never, {
      spaceId: "space-1",
      userId: "user-1",
    });
    expect(full?.error).toContain("Open teams limit reached (2)");
    expect(full?.error).toContain("the owner");
  });

  it("counts only workers, not the lead, and points at the cheaper alternative", async () => {
    vi.stubEnv("RAKAZO_TEAM_WORKERS_MAX", "1");
    const db1 = db(0, 0);
    await expect(
      checkWorkerQuota(db1 as never, { spaceId: "space-1", teamId: "team-1" }),
    ).resolves.toBeNull();
    expect(db1.bot.count).toHaveBeenCalledWith({
      where: {
        spaceId: "space-1",
        teamId: "team-1",
        archivedAt: null,
        isTeamLead: false,
      },
    });

    const full = await checkWorkerQuota(db(0, 1) as never, {
      spaceId: "space-1",
      teamId: "team-1",
    });
    expect(full?.error).toContain("Workers in this team limit reached (1)");
    expect(full?.error).toContain("instead of hiring another");
  });
});
