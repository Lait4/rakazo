/**
 * The owner file as the chief reads it every turn: one place, every item, at its own truth level.
 * A contradiction is shown as a contradiction, never resolved here — the chief shows both to the
 * owner. Nothing outside this block exists; a gap is `unknown`, not absent.
 */
export type OwnerFileRow = {
  key: string;
  value: string;
  kind: string;
  truth: string;
  source: string;
  sourceRef?: string | null;
  confidence: number;
  observedAt: Date;
  validUntil?: Date | null;
};

const LIMIT = 80;
const VALUE_SHOWN = 300;

function day(date: Date | null | undefined) {
  return date ? date.toISOString().slice(0, 10) : "";
}

export function renderOwnerFile(rows: readonly OwnerFileRow[], now = new Date()): string {
  const lines: string[] = [];
  const shown = rows.slice(0, LIMIT);
  for (const row of shown) {
    const flags = [row.kind, row.truth, row.source];
    const stale = row.validUntil && row.validUntil.getTime() <= now.getTime();
    const meta = [
      ...flags,
      `seen ${day(row.observedAt)}`,
      row.validUntil ? `until ${day(row.validUntil)}${stale ? " STALE" : ""}` : "",
      `confidence ${row.confidence}/5`,
      row.sourceRef ? `at ${row.sourceRef}` : "",
    ].filter(Boolean);
    lines.push(
      `- ${row.key}: ${row.value.slice(0, VALUE_SHOWN)} — ${meta.join(" · ")}`,
    );
  }
  const contradicted = rows.filter((row) => row.truth === "contradicted").length;
  const stale = rows.filter(
    (row) => row.validUntil && row.validUntil.getTime() <= now.getTime(),
  ).length;
  if (!rows.length)
    return [
      "<owner_file>",
      "The owner file is empty: everything about the owner is unknown.",
      "Ask, then write the answer with save_dossier_item. Never assume.",
      "</owner_file>",
    ].join("\n");
  return [
    "<owner_file>",
    "What is known about the owner, at its own truth level. Anything not here is unknown, not absent.",
    ...lines,
    rows.length > shown.length ? `… ${rows.length - shown.length} more items not shown.` : "",
    contradicted
      ? `${contradicted} contradicted item(s): show both values to the owner once; decide nothing on them.`
      : "",
    stale ? `${stale} item(s) past their validity date: re-check before use.` : "",
    "</owner_file>",
  ]
    .filter(Boolean)
    .join("\n");
}
