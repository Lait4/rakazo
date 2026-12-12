import { describe, expect, it, vi } from "vitest";
import { recordOwnerDossierItem } from "./owner-dossier.js";

const base = { spaceId: "space-1", userId: "user-1", key: "Budget", value: "  no money " };

type Live = { id: string; value: string; confidence: number };

function ledger(live: Live[]) {
  const findMany = vi.fn(async (_args: unknown) => live);
  const create = vi.fn(async (_args: unknown) => ({
    id: "new",
    key: "budget",
    value: "no money",
    truth: "claimed",
    confidence: 2,
  }));
  const update = vi.fn(async (_args: unknown) => ({
    id: "new",
    key: "budget",
    value: "no money",
    truth: "claimed",
    confidence: 2,
  }));
  return { ownerDossierItem: { findMany, create, update }, findMany, create, update };
}

describe("recordOwnerDossierItem", () => {
  it("writes a first claim as claimed, from the owner, at confidence 2", async () => {
    const tx = ledger([]);
    const now = new Date("2026-12-11T00:00:00Z");
    const write = await recordOwnerDossierItem(tx as never, base, now);
    expect(tx.create).toHaveBeenCalledWith({
      data: {
        spaceId: "space-1",
        userId: "user-1",
        key: "budget",
        value: "no money",
        kind: "fact",
        truth: "claimed",
        source: "owner",
        sourceRef: null,
        confidence: 2,
        observedAt: now,
        validUntil: null,
      },
      select: { id: true, key: true, value: true, truth: true, confidence: true },
    });
    expect(write?.contradicted).toEqual([]);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it("counts the same claim again as evidence, not as a new item", async () => {
    const tx = ledger([{ id: "old", value: "no money", confidence: 3 }]);
    await recordOwnerDossierItem(tx as never, base);
    expect(tx.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "old" }, data: expect.objectContaining({ confidence: 4 }) }),
    );
    expect(tx.create).not.toHaveBeenCalled();
  });

  it("keeps the old value and marks it contradicted when a different value arrives", async () => {
    const tx = ledger([{ id: "old", value: "no money", confidence: 2 }]);
    const write = await recordOwnerDossierItem(tx as never, { ...base, value: "300 a month" });
    expect(tx.create).toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith({
      where: { id: "old" },
      data: { truth: "contradicted", supersededById: "new" },
    });
    expect(write?.contradicted).toEqual(["no money"]);
  });

  it("ignores an empty key or value", async () => {
    const tx = ledger([]);
    expect(await recordOwnerDossierItem(tx as never, { ...base, value: "   " })).toBeNull();
    expect(await recordOwnerDossierItem(tx as never, { ...base, key: " " })).toBeNull();
    expect(tx.create).not.toHaveBeenCalled();
  });

  it("does nothing on a client without the table", async () => {
    expect(await recordOwnerDossierItem({} as never, base)).toBeNull();
  });
});
