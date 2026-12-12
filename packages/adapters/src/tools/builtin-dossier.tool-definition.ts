import type { ConnectorTool } from "@rakazo/adapter-kit";

/**
 * The owner file: one place for everything known about the owner, at any truth level.
 * Reading is open; writing never deletes — a conflicting value is kept and marked contradicted.
 */
export const dossierTools: ConnectorTool[] = [
  {
    name: "read_dossier",
    description:
      "Read the owner file: everything known about the user, at any truth level, in one place. Read it before asking the user anything already answered, and before deciding anything about them. Anything not listed is unknown, not absent — never fill a gap by assumption.",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: 'One subject only, e.g. "budget". Omit to read the whole file.',
        },
        includeContradicted: {
          type: "boolean",
          description: "Include values that a later statement contradicted. Default true.",
        },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Rows, default 200." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "save_dossier_item",
    description:
      "Write one item into the owner file: what the user said, what evidence showed, or your own inference. Always say which of the three it is, and when it was observed. A different value for the same key keeps the old item and marks it contradicted; show both to the user and decide nothing on a contradiction. Use truth=unknown to record a known gap instead of leaving it unsaid.",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: 'Canonical subject in lowercase, e.g. "budget", "platform", "tools".',
        },
        value: { type: "string", description: "The claim itself, in the user's own terms." },
        kind: {
          type: "string",
          enum: ["fact", "preference", "constraint", "prohibition"],
          description: "What sort of thing this is. Default fact.",
        },
        truth: {
          type: "string",
          enum: ["claimed", "confirmed", "contradicted", "unknown"],
          description:
            "claimed when only the user said it, confirmed when evidence agrees, contradicted when evidence disagrees, unknown for a gap the user could not fill.",
        },
        source: {
          type: "string",
          enum: ["owner", "evidence", "inference"],
          description: "Who or what this came from. Default owner.",
        },
        sourceRef: {
          type: "string",
          description: "Where the evidence is: a URL, file, page or message. Evidence only.",
        },
        observedAt: {
          type: "string",
          description: "ISO date or date-time when it was said or read. Default now.",
        },
        validUntil: {
          type: "string",
          description:
            "ISO date after which it is stale, when the fact expires, such as a trial end. Re-check it then.",
        },
      },
      required: ["key", "value"],
      additionalProperties: false,
    },
  },
];
