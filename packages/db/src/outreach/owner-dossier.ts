import type { Prisma, PrismaClient } from "../database/client.js";

type Tx = Prisma.TransactionClient | PrismaClient;

/** A partial test client may not carry the table; production always does (generated client). */
function dossierIn(tx: Tx) {
  return (tx as Tx & { ownerDossierItem?: Tx["ownerDossierItem"] }).ownerDossierItem;
}

export type DossierKind = "fact" | "preference" | "constraint" | "prohibition";
export type DossierTruth = "claimed" | "confirmed" | "contradicted" | "unknown";
export type DossierSource = "owner" | "evidence" | "inference";

export const DOSSIER_KINDS: readonly DossierKind[] = [
  "fact",
  "preference",
  "constraint",
  "prohibition",
];
export const DOSSIER_TRUTHS: readonly DossierTruth[] = [
  "claimed",
  "confirmed",
  "contradicted",
  "unknown",
];
export const DOSSIER_SOURCES: readonly DossierSource[] = ["owner", "evidence", "inference"];

export const DOSSIER_KEY_MAX = 64;
export const DOSSIER_VALUE_MAX = 2_000;
export const DOSSIER_SOURCE_REF_MAX = 500;

export type OwnerDossierInput = {
  spaceId: string;
  userId: string;
  key: string;
  value: string;
  kind?: DossierKind;
  truth?: DossierTruth;
  source?: DossierSource;
  sourceRef?: string | null;
  confidence?: number;
  /** When the owner said it or the evidence was read. Defaults to now. */
  observedAt?: Date;
  validUntil?: Date | null;
};

export type OwnerDossierWrite = {
  item: { id: string; key: string; value: string; truth: string; confidence: number };
  /** Values of live items this write moved to contradicted. Empty when nothing conflicts. */
  contradicted: string[];
};

function clean(value: string, max: number) {
  return value.trim().replace(/\s+/g, " ").slice(0, max);
}

/** Run a dossier write and the contradiction it causes as one unit. */
export async function recordOwnerDossierItem(
  tx: Tx,
  input: OwnerDossierInput,
  now = new Date(),
): Promise<OwnerDossierWrite | null> {
  const store = dossierIn(tx);
  if (!store) return null;
  const key = clean(input.key.toLowerCase(), DOSSIER_KEY_MAX);
  const value = clean(input.value, DOSSIER_VALUE_MAX);
  if (!key || !value) return null;
  const scope = { spaceId: input.spaceId, userId: input.userId };
  const live = await store.findMany({
    where: { ...scope, key, NOT: { truth: "contradicted" } },
    select: { id: true, value: true, confidence: true },
  });
  const observedAt = input.observedAt ?? now;
  const same = live.find((item) => item.value === value);
  if (same) {
    // The same claim again is evidence, not a new item: it only raises confidence.
    const item = await store.update({
      where: { id: same.id },
      data: {
        confidence: Math.min(5, same.confidence + 1),
        observedAt,
        ...(input.validUntil === undefined ? {} : { validUntil: input.validUntil }),
        ...(input.sourceRef === undefined ? {} : { sourceRef: input.sourceRef }),
      },
      select: { id: true, key: true, value: true, truth: true, confidence: true },
    });
    return { item, contradicted: [] };
  }
  const item = await store.create({
    data: {
      ...scope,
      key,
      value,
      kind: input.kind ?? "fact",
      truth: input.truth ?? "claimed",
      source: input.source ?? "owner",
      sourceRef: input.sourceRef ? clean(input.sourceRef, DOSSIER_SOURCE_REF_MAX) : null,
      confidence: Math.max(1, Math.min(5, input.confidence ?? 2)),
      observedAt,
      validUntil: input.validUntil ?? null,
    },
    select: { id: true, key: true, value: true, truth: true, confidence: true },
  });
  const others = live.filter((entry) => entry.value !== value);
  for (const other of others) {
    // The old value stays readable and keeps its own source and date; only its truth changes.
    await store.update({
      where: { id: other.id },
      data: { truth: "contradicted", supersededById: item.id },
    });
  }
  return { item, contradicted: others.map((entry) => entry.value) };
}

/** Everything known about the owner, newest observation first within each key. */
export async function ownerDossierItems(
  tx: Tx,
  scope: { spaceId: string; userId: string },
  options: { includeContradicted?: boolean; limit?: number } = {},
) {
  const store = dossierIn(tx);
  if (!store) return [];
  const rows = await store.findMany({
    where: {
      ...scope,
      ...(options.includeContradicted === false ? { NOT: { truth: "contradicted" } } : {}),
    },
    orderBy: [{ key: "asc" }, { observedAt: "desc" }],
    take: Math.max(1, Math.min(500, options.limit ?? 200)),
  });
  return rows;
}
