import type { Prisma, PrismaClient } from "../database/client.js";

type Tx = Prisma.TransactionClient;

/** A partial test client may not carry the table; production always does (generated client). */
function preferencesIn(tx: Tx) {
  return (tx as Tx & { ownerPreference?: Tx["ownerPreference"] }).ownerPreference;
}

export type OwnerPreferenceInput = {
  spaceId: string;
  userId: string;
  domain: string;
  key: string;
  value: string;
};

const VALUE_MAX = 200;

/**
 * Records one answer as evidence for a structured preference. The same answer again raises
 * confidence by one, up to 5; a different answer replaces the value, keeps the old one beside
 * it, and starts the count again — a change of mind is a fact, not noise to average away.
 */
export async function learnOwnerPreference(
  tx: Tx,
  input: OwnerPreferenceInput,
  now = new Date(),
): Promise<void> {
  const preferences = preferencesIn(tx);
  if (!preferences) return;
  const value = input.value.trim().slice(0, VALUE_MAX);
  if (!value) return;
  const existing = await preferences.findUnique({
    where: {
      spaceId_userId_domain_key: {
        spaceId: input.spaceId,
        userId: input.userId,
        domain: input.domain,
        key: input.key,
      },
    },
    select: { id: true, value: true, confidence: true },
  });
  if (!existing) {
    await preferences.create({
      data: {
        spaceId: input.spaceId,
        userId: input.userId,
        domain: input.domain,
        key: input.key,
        value,
        confidence: 2,
        evidenceCount: 1,
        source: "answer",
        status: "active",
        lastEvidenceAt: now,
      },
    });
    return;
  }
  if (existing.value === value) {
    await preferences.update({
      where: { id: existing.id },
      data: {
        confidence: Math.min(5, existing.confidence + 1),
        evidenceCount: { increment: 1 },
        lastEvidenceAt: now,
      },
    });
    return;
  }
  await preferences.update({
    where: { id: existing.id },
    data: {
      previousValue: existing.value,
      value,
      confidence: 1,
      evidenceCount: 1,
      source: "correction",
      lastEvidenceAt: now,
    },
  });
}

export type OwnerPreferenceRow = {
  id: string;
  domain: string;
  key: string;
  value: string;
  confidence: number;
  evidenceCount: number;
  lastEvidenceAt: Date;
};

/** The preferences a run may use: active rows for one owner in one space. */
export async function activeOwnerPreferences(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string },
): Promise<OwnerPreferenceRow[]> {
  return prisma.ownerPreference.findMany({
    where: { spaceId: input.spaceId, userId: input.userId, status: "active" },
    select: {
      id: true,
      domain: true,
      key: true,
      value: true,
      confidence: true,
      evidenceCount: true,
      lastEvidenceAt: true,
    },
    orderBy: { lastEvidenceAt: "desc" },
  });
}
