/**
 * A team written out as one file.
 *
 * The file is a person-readable header followed by one fenced JSON block. The header is a
 * courtesy copy for whoever opens it; the block is the content, and import reads only that,
 * so a hand-edited header can never change a bot's instructions by accident.
 *
 * What travels: the team name and charter, and each member's name, description and exact
 * instructions. What stays behind: threads, memory, runs, files and secrets. A blueprint is a
 * way to start the same team somewhere else, not a backup of it.
 */
import {
  BOT_DESCRIPTION_MAX_LENGTH,
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
} from "@rakazo/contracts";

export const TEAM_BLUEPRINT_FORMAT = "rakazo-team/v1";
export const TEAM_BLUEPRINT_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const TEAM_NAME_MAX_LENGTH = 120;

export type BlueprintMember = {
  name: string;
  description: string;
  instructions: string;
};

export type TeamBlueprint = {
  format: typeof TEAM_BLUEPRINT_FORMAT;
  name: string;
  charter: string | null;
  lead: BlueprintMember | null;
  workers: BlueprintMember[];
};

export type RenderMeta = {
  exportedAt: string;
  spaceName?: string;
};

/** A file name that carries the team's name and nothing a path would read as structure. */
export function blueprintFileName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `teams/${slug || "team"}.md`;
}

function memberLine(role: "lead" | "worker", member: BlueprintMember): string {
  const description = member.description.trim() || "_no description_";
  return `- ${role} · **${member.name}** — ${description}`;
}

export function renderTeamBlueprint(blueprint: TeamBlueprint, meta: RenderMeta): string {
  const members = [
    ...(blueprint.lead ? [memberLine("lead", blueprint.lead)] : []),
    ...blueprint.workers.map((worker) => memberLine("worker", worker)),
  ];
  const header = [
    `# ${blueprint.name} — team blueprint`,
    "",
    "One team written out as a single file: its name, its charter, and the exact instructions of",
    "its lead and workers. Threads, memory, runs, files and secrets stay in the Space they came from.",
    "",
    `- Format: ${TEAM_BLUEPRINT_FORMAT}`,
    `- Exported: ${meta.exportedAt}`,
    ...(meta.spaceName ? [`- From Space: ${meta.spaceName}`] : []),
    `- Lead: ${blueprint.lead ? blueprint.lead.name : "_none_"}`,
    `- Workers: ${blueprint.workers.length}`,
    "",
    "## Charter",
    "",
    blueprint.charter?.trim() ? blueprint.charter.trim() : "_No charter yet._",
    "",
    "## Members",
    "",
    ...(members.length ? members : ["_No members yet._"]),
    "",
    "## The blueprint",
    "",
    "Everything above is a courtesy copy. The block below is the content: import reads it and",
    "nothing else, so keep it byte for byte when you copy the file.",
    "",
    "```json",
    JSON.stringify(blueprint, null, 2),
    "```",
    "",
  ].join("\n");
  return header;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function cut(value: string, max: number): { value: string; cut: boolean } {
  const trimmed = value.trim();
  return trimmed.length > max
    ? { value: trimmed.slice(0, max), cut: true }
    : { value: trimmed, cut: false };
}

function parseMember(raw: unknown, role: string): BlueprintMember | { error: string } {
  if (!raw || typeof raw !== "object") return { error: `${role} must be an object.` };
  const record = raw as Record<string, unknown>;
  const name = cut(text(record.name), BOT_NAME_MAX_LENGTH);
  if (!name.value) return { error: `${role} needs a name.` };
  const description = cut(text(record.description), BOT_DESCRIPTION_MAX_LENGTH);
  const instructions = cut(text(record.instructions), BOT_INSTRUCTIONS_MAX_LENGTH);
  return {
    name: name.value,
    description: description.value,
    instructions: instructions.value,
  };
}

/** The fenced JSON block, or the whole text when the model pasted the JSON on its own. */
export function blueprintBody(text_: string): string | undefined {
  const fenced = /```json\s*\r?\n([\s\S]*?)\r?\n```/i.exec(text_);
  if (fenced?.[1]?.trim()) return fenced[1];
  const trimmed = text_.trim();
  return trimmed.startsWith("{") ? trimmed : undefined;
}

export function parseTeamBlueprint(
  text_: string,
): { blueprint: TeamBlueprint; notes: string[] } | { error: string } {
  if (Buffer.byteLength(text_, "utf8") > TEAM_BLUEPRINT_FILE_MAX_BYTES)
    return { error: "The file is too large to be a team blueprint." };
  const body = blueprintBody(text_);
  if (!body)
    return {
      error:
        "No JSON block in this file. A team blueprint ends with one ```json block; export one with export_team to see the shape.",
    };
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { error: "The JSON block in this file does not parse. Re-export the team instead of editing it by hand." };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { error: "The JSON block is not one team object." };
  const record = raw as Record<string, unknown>;
  if (record.format !== TEAM_BLUEPRINT_FORMAT)
    return {
      error: `This file is not a ${TEAM_BLUEPRINT_FORMAT} blueprint (format: ${String(record.format ?? "missing")}).`,
    };

  const name = cut(text(record.name), TEAM_NAME_MAX_LENGTH);
  if (!name.value) return { error: "The blueprint has no team name." };

  const notes: string[] = [];
  if (name.cut) notes.push(`the team name was cut to ${TEAM_NAME_MAX_LENGTH} characters`);
  const charter = text(record.charter).trim();
  const charterCut = cut(charter, BOT_INSTRUCTIONS_MAX_LENGTH);
  if (charterCut.cut) notes.push("the charter was cut to its length limit");

  let lead: BlueprintMember | null = null;
  if (record.lead !== null && record.lead !== undefined) {
    const parsed = parseMember(record.lead, "The lead");
    if ("error" in parsed) return parsed;
    lead = parsed;
  }
  const rawWorkers = record.workers ?? [];
  if (!Array.isArray(rawWorkers)) return { error: "workers must be a list." };
  const workers: BlueprintMember[] = [];
  for (const [index, entry] of rawWorkers.entries()) {
    const parsed = parseMember(entry, `Worker ${index + 1}`);
    if ("error" in parsed) return parsed;
    workers.push(parsed);
  }

  const seen = new Set<string>();
  for (const member of [...(lead ? [lead] : []), ...workers]) {
    const key = member.name.toLowerCase();
    if (seen.has(key))
      return { error: `Two members are named "${member.name}". Names must differ.` };
    seen.add(key);
  }

  return {
    blueprint: {
      format: TEAM_BLUEPRINT_FORMAT,
      name: name.value,
      charter: charterCut.value || null,
      lead,
      workers,
    },
    notes,
  };
}
