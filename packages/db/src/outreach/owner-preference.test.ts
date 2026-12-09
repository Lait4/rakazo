import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import {
  activeOwnerPreferences,
  learnOwnerPreference,
  type OwnerPreferenceInput,
} from "./owner-preference.js";

const input: OwnerPreferenceInput = {
  spaceId: "space-1",
  userId: "user-1",
  domain: "brand",
  key: "domain",
  value: "rakazo.sa",
};

function ledger(existing: { id: string; value: string; confidence: number } | null) {
  const findUnique = vi.fn(async () => existing);
  const create = vi.fn(async (_args: unknown) => ({}));
  const update = vi.fn(async (_args: unknown) => ({}));
  return { ownerPreference: { findUnique, create, update }, create, update, findUnique };
}

describe("learnOwnerPreference", () => {
  it("starts a new preference at confidence 2 with one answer of evidence", async () => {
    const tx = ledger(null);
    const now = new Date("2026-12-09T00:00:00Z");
    await learnOwnerPreference(tx as never, input, now);
    expect(tx.create).toHaveBeenCalledWith({
      data: {
        spaceId: "space-1",
        userId: "user-1",
        domain: "brand",
        key: "domain",
        value: "rakazo.sa",
        confidence: 2,
        evidenceCount: 1,
        source: "answer",
        status: "active",
        lastEvidenceAt: now,
      },
    });
    expect(tx.update).not.toHaveBeenCalled();
  });

  it("raises confidence when the owner answers the same way again", async () => {
    const tx = ledger({ id: "preference-1", value: "rakazo.sa", confidence: 3 });
    await learnOwnerPreference(tx as never, input);
    expect(tx.update).toHaveBeenCalledWith({
      where: { id: "preference-1" },
      data: expect.objectContaining({
        confidence: 4,
        evidenceCount: { increment: 1 },
      }),
    });
  });

  it("keeps the old value beside a corrected one and restarts the count", async () => {
    const tx = ledger({ id: "preference-1", value: "rakazo.sa", confidence: 4 });
    await learnOwnerPreference(tx as never, { ...input, value: "rakazo.com" });
    expect(tx.update).toHaveBeenCalledWith({
      where: { id: "preference-1" },
      data: expect.objectContaining({
        previousValue: "rakazo.sa",
        value: "rakazo.com",
        confidence: 1,
        evidenceCount: 1,
        source: "correction",
      }),
    });
  });

  it("never rises above 5", async () => {
    const tx = ledger({ id: "preference-1", value: "rakazo.sa", confidence: 5 });
    await learnOwnerPreference(tx as never, input);
    expect(tx.update.mock.calls[0]![0]).toMatchObject({
      data: { confidence: 5, evidenceCount: { increment: 1 } },
    });
  });

  it("ignores an empty value and a client without the table", async () => {
    const tx = ledger(null);
    await learnOwnerPreference(tx as never, { ...input, value: "   " });
    await learnOwnerPreference({} as never, input);
    expect(tx.create).not.toHaveBeenCalled();
  });
});

describe("activeOwnerPreferences", () => {
  it("reads only the owner's active rows, newest evidence first", async () => {
    const findMany = vi.fn(async () => []);
    await activeOwnerPreferences(
      { ownerPreference: { findMany } } as unknown as PrismaClient,
      { spaceId: "space-1", userId: "user-1" },
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId: "space-1", userId: "user-1", status: "active" },
        orderBy: { lastEvidenceAt: "desc" },
      }),
    );
  });
});
