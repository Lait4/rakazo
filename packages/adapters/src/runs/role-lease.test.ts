import { describe, expect, it, vi } from "vitest";
import { checkRoleLease, leaseEnforced, leaseHours } from "./role-lease.js";

describe("role lease", () => {
  it("is inert unless enforced", async () => {
    vi.stubEnv("RAKAZO_LEASE_MODE", "off");
    const findFirst = vi.fn();
    expect(leaseEnforced()).toBe(false);
    await expect(
      checkRoleLease({ roleLease: { findFirst } } as never, { botId: "b", role: "researcher" }),
    ).resolves.toEqual({});
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("refuses when no unexpired lease exists", async () => {
    vi.stubEnv("RAKAZO_LEASE_MODE", "enforce");
    const findFirst = vi.fn(async () => null);
    const verdict = await checkRoleLease({ roleLease: { findFirst } } as never, {
      botId: "b",
      role: "researcher",
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(verdict).toHaveProperty("error");
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        botId: "b",
        role: "researcher",
        expiresAt: { gt: new Date("2026-01-01T00:00:00Z") },
      },
      orderBy: { expiresAt: "desc" },
    });
  });

  it("allows a live lease and reads a bounded duration", async () => {
    vi.stubEnv("RAKAZO_LEASE_MODE", "enforce");
    vi.stubEnv("RAKAZO_LEASE_HOURS", "8");
    expect(leaseHours()).toBe(8);
    const findFirst = vi.fn(async () => ({ id: "lease-1" }));
    await expect(
      checkRoleLease({ roleLease: { findFirst } } as never, { botId: "b", role: "researcher" }),
    ).resolves.toEqual({});
  });
});
