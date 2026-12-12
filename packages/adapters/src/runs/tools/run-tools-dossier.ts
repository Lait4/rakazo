import {
  DOSSIER_KINDS,
  DOSSIER_SOURCES,
  DOSSIER_TRUTHS,
  DOSSIER_KEY_MAX,
  DOSSIER_SOURCE_REF_MAX,
  DOSSIER_VALUE_MAX,
  ownerDossierItems,
  recordOwnerDossierItem,
} from "@rakazo/db";
import { z } from "zod";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

const IsoDate = z
  .string()
  .datetime({ offset: true })
  .or(z.string().date())
  .transform((value) => new Date(value));

const ReadDossierSchema = z.object({
  key: z.string().trim().min(1).max(DOSSIER_KEY_MAX).optional(),
  includeContradicted: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const SaveDossierItemSchema = z.object({
  key: z.string().trim().min(1).max(DOSSIER_KEY_MAX),
  value: z.string().trim().min(1).max(DOSSIER_VALUE_MAX),
  kind: z.enum(DOSSIER_KINDS).optional(),
  truth: z.enum(DOSSIER_TRUTHS).optional(),
  source: z.enum(DOSSIER_SOURCES).optional(),
  sourceRef: z.string().trim().max(DOSSIER_SOURCE_REF_MAX).optional(),
  observedAt: IsoDate.optional(),
  validUntil: IsoDate.optional(),
});

/**
 * The owner file: everything known about the owner, at any truth level, in one place.
 * Reading is open to every bot working for the owner; writing always keeps the old value.
 */
async function readDossier(ctx: RunContext, call: ToolCall) {
  const parsed = ReadDossierSchema.safeParse(call.args);
  if (!parsed.success)
    return call.finish({
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" "),
    });
  const { key, includeContradicted, limit } = parsed.data;
  const items = await ownerDossierItems(
    ctx.deps.prisma,
    { spaceId: ctx.run.spaceId, userId: ctx.run.userId },
    { includeContradicted, limit },
  );
  const rows = items
    .filter((item) => !key || item.key === key.toLowerCase())
    .map((item) => ({
      key: item.key,
      value: item.value,
      kind: item.kind,
      truth: item.truth,
      source: item.source,
      ...(item.sourceRef ? { sourceRef: item.sourceRef } : {}),
      confidence: item.confidence,
      observedAt: item.observedAt.toISOString(),
      ...(item.validUntil ? { validUntil: item.validUntil.toISOString() } : {}),
    }));
  const unknownKeys = rows.filter((row) => row.truth === "unknown" || row.kind === "unknown");
  return call.finish({
    count: rows.length,
    /** Anything not in the file is unknown, never assumed. */
    note: rows.length
      ? "Anything not listed here is unknown, not absent."
      : "The file is empty: everything about the owner is unknown.",
    unknownCount: unknownKeys.length,
    items: rows,
  });
}

async function saveDossierItem(ctx: RunContext, call: ToolCall) {
  const parsed = SaveDossierItemSchema.safeParse(call.args);
  if (!parsed.success)
    return call.finish({
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" "),
    });
  const write = await recordOwnerDossierItem(ctx.deps.prisma, {
    spaceId: ctx.run.spaceId,
    userId: ctx.run.userId,
    ...parsed.data,
  });
  if (!write) return call.finish({ error: "The owner file could not be written." });
  return call.finish({
    saved: write.item,
    ...(write.contradicted.length
      ? {
          contradicted: write.contradicted,
          note: "The earlier value was kept and marked contradicted. Do not decide on it; show both to the owner.",
        }
      : {}),
  });
}

/** Reading and writing the owner file. */
export const dossierTools: ToolHandlers = {
  read_dossier: readDossier,
  save_dossier_item: saveDossierItem,
};
