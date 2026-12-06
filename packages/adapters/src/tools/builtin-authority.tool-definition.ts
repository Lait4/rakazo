import type { ConnectorTool } from "@rakazo/adapter-kit";

/** Our change (0035): reaching the owner, proving a goal blocked, and a team's permission ask. */
export const authorityTools: ConnectorTool[] = [
  {
    name: "escalate_to_owner",
    description:
      "Reach the owner and report whether it arrived. A reserved action goes out at once; anything else needs its recorded paths to prove it impossible.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        goal: { type: "string", description: "The blocked goal to check." },
        action: { type: "string", description: "The reserved action, when asking." },
        urgency: { type: "string", enum: ["now", "today", "fyi"] },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "record_path_attempt",
    description:
      "Record one path tried toward a goal and the error it gave. Impossible is judged from these.",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string" },
        path: { type: "string" },
        error: { type: "string" },
      },
      required: ["goal", "path", "error"],
      additionalProperties: false,
    },
  },
  {
    name: "request_permission",
    description:
      "Ask the chief for one action the team needs; nothing is granted until it decides.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string" },
        scope: { type: "string" },
        justification: { type: "string" },
        evidence: { type: "string" },
      },
      required: ["action", "justification"],
      additionalProperties: false,
    },
  },
  {
    name: "decide_permission",
    description: "The chief decides one pending request once, with its reason.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string" },
        decision: { type: "string", enum: ["approve", "reject", "modify"] },
        reason: { type: "string" },
        scope: { type: "string" },
      },
      required: ["request_id", "decision", "reason"],
      additionalProperties: false,
    },
  },
];
