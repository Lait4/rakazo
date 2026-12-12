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

/**
 * A bounded search: the internet is an ocean, so a campaign names a goal, a budget, and waves of
 * leads. The budget ends it, not the calendar; a run of empty probes stops it.
 */
export const searchCampaignDefinitions: ConnectorTool[] = [
  {
    name: "open_search_campaign",
    description:
      "Open a bounded search with the user's goal, a probe budget, and the first leads worth probing. Use it instead of roaming: the internet is an ocean, and a campaign says where it ends. Each lead keeps the inference that produced it.",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string", description: "What is being looked for, in one line." },
        budgetProbes: {
          type: "integer",
          minimum: 1,
          maximum: 40,
          description: "How many probes the whole campaign may spend. Default 12.",
        },
        budgetTokens: {
          type: "integer",
          minimum: 1,
          description: "Token ceiling for the whole campaign. Default 200000.",
        },
        leads: {
          type: "array",
          maxItems: 50,
          description: "Where to look first, highest priority first.",
          items: {
            type: "object",
            properties: {
              source: {
                type: "string",
                description: "web | local_files | account | history | memory | owner",
              },
              target: { type: "string", description: "What to look at, in one line." },
              why: { type: "string", description: "The inference that produced this lead." },
              cost: { type: "integer", minimum: 1, maximum: 5, description: "Expected probes." },
              priority: { type: "integer", minimum: 1, maximum: 3, description: "3 highest." },
            },
            required: ["source", "target"],
            additionalProperties: false,
          },
        },
      },
      required: ["goal"],
      additionalProperties: false,
    },
  },
  {
    name: "next_search_wave",
    description:
      "The next small wave of leads to probe, or the reason the campaign stops. Ask for it after recording the previous wave's results; results decide the next wave rather than a fixed plan.",
    inputSchema: {
      type: "object",
      properties: { campaignId: { type: "string" } },
      required: ["campaignId"],
      additionalProperties: false,
    },
  },
  {
    name: "record_lead_result",
    description:
      "Record what one probe found, or that it found nothing, and what it cost. A find resets the run of empty probes; empties add up until the campaign stops instead of roaming.",
    inputSchema: {
      type: "object",
      properties: {
        campaignId: { type: "string" },
        leadId: { type: "string" },
        status: { type: "string", enum: ["found", "empty", "failed", "skipped"] },
        result: { type: "string", description: "What was found, with its source." },
        probes: { type: "integer", minimum: 0, maximum: 5 },
        tokens: { type: "integer", minimum: 0 },
      },
      required: ["campaignId", "leadId", "status"],
      additionalProperties: false,
    },
  },
  {
    name: "search_campaign_status",
    description:
      "Where a campaign stands: waves, probes and tokens spent, what is left to probe. Ask for the time estimate only when the user asks how long it will take — with no finished probe there is no estimate, and say so.",
    inputSchema: {
      type: "object",
      properties: {
        campaignId: { type: "string" },
        estimate: { type: "boolean", description: "Only when the user asked how long." },
        observedProbeMs: {
          type: "array",
          items: { type: "integer", minimum: 1 },
          description: "Durations of probes that already finished, for the estimate.",
        },
      },
      required: ["campaignId"],
      additionalProperties: false,
    },
  },
];
