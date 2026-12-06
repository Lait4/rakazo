import type { ConnectorTool } from "@rakazo/adapter-kit";

/**
 * Our change (0035): reaching the owner, proving a goal impossible, and a team asking for one
 * action the chief then grants, changes or refuses with its reason.
 */
export const authorityTools: ConnectorTool[] = [
  {
    name: "escalate_to_owner",
    description:
      "Reach the owner through a configured channel and report whether it arrived. Any action reserved for the owner goes out at once. Anything else must name the goal it was blocked on, and is refused unless the recorded paths already prove it impossible.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "What the owner must know or do, in one or two sentences.",
        },
        reason: { type: "string", description: "Why the owner, not the chief." },
        urgency: { type: "string", enum: ["now", "today", "fyi"] },
        action: {
          type: "string",
          description: "The reserved action, when this is a permission ask.",
        },
        goal: { type: "string", description: "The blocked goal whose recorded paths are checked." },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "record_path_attempt",
    description:
      "Write down one path tried toward a goal and the error it gave. Impossible is judged from these rows, so record before giving up, not after.",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string" },
        path: { type: "string", description: "What was tried, specifically." },
        error: { type: "string", description: "The error or refusal it returned." },
      },
      required: ["goal", "path", "error"],
      additionalProperties: false,
    },
  },
  {
    name: "request_permission",
    description:
      "Ask the chief for one action the team needs to do its own work. Reserved actions cannot be granted here, so they go to the owner instead. Nothing is granted until the chief decides.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string" },
        scope: { type: "string", description: "What the grant is limited to." },
        justification: { type: "string", description: "Why the team's own work needs it." },
        evidence: { type: "string", description: "What it already tried or produced." },
      },
      required: ["action", "justification"],
      additionalProperties: false,
    },
  },
  {
    name: "decide_permission",
    description:
      "The chief decides one pending permission request, once, with its reason. Approve or modify creates a chief-sourced grant; reject closes it. A reserved action is refused here.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string" },
        decision: { type: "string", enum: ["approve", "reject", "modify"] },
        reason: { type: "string" },
        scope: { type: "string", description: "For modify: the narrower scope granted." },
      },
      required: ["request_id", "decision", "reason"],
      additionalProperties: false,
    },
  },
];
