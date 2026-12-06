import { isReservedActionKey } from "@rakazo/contracts";
import { recordAuditEvent } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import {
  decidePermission,
  deliverEscalation,
  readPathLedger,
  recordPathAttempt,
  requestPermission,
} from "../../authority/authority-store.js";
import type { EscalationUrgency } from "../../authority/escalation-delivery.js";
import { ESCALATION_URGENCY } from "../../authority/escalation-delivery.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

const log = getLogger();

function urgencyOf(value: unknown): EscalationUrgency {
  const text = String(value ?? "today");
  return (ESCALATION_URGENCY as readonly string[]).includes(text)
    ? (text as EscalationUrgency)
    : "today";
}

/**
 * Reaching the owner is a delivery with a receipt, and calling something impossible needs the
 * paths already recorded. Both tools answer with what is proven and what is still missing.
 */
async function escalateToOwner(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const args = call.args as Record<string, unknown>;
  const text = String(args.text ?? "").trim();
  if (!text)
    return call.finish({ error: "Say in one or two sentences what the owner must know or do." });
  const goal = String(args.goal ?? "").trim();
  const reserved = args.action ? isReservedActionKey(String(args.action)) : false;
  // Anything reserved for the owner, or a real safety stop, goes out at once. Everything else
  // must show the ledger: paths tried, each with its error, and no new one left to try.
  if (goal && !reserved) {
    const ledger = await readPathLedger(deps.prisma, {
      spaceId: run.spaceId,
      goal,
      now: deps.now?.() ?? new Date(),
    });
    if (!ledger.impossible)
      return call.finish({
        delivered: false,
        blocked: true,
        missing: ledger.missing,
        ledger: ledger.text,
        note: "The owner is not reached yet: this is not proven impossible, and the missing paths are listed. Try them, record each with record_path_attempt, then escalate.",
      });
  }
  const receipt = await deliverEscalation(deps.prisma, {
    spaceId: run.spaceId,
    botId: bot.id,
    bot: bot.name,
    text,
    reason: String(args.reason ?? "the chief needs the owner").slice(0, 1000),
    urgency: urgencyOf(args.urgency),
    now: deps.now?.() ?? new Date(),
  });
  return call.finish({
    delivered: receipt.delivered,
    channel: receipt.channel,
    httpStatus: receipt.status,
    note: receipt.note,
  });
}

async function recordPath(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const args = call.args as Record<string, unknown>;
  const goal = String(args.goal ?? "").trim();
  const path = String(args.path ?? "").trim();
  const error = String(args.error ?? "").trim();
  if (!goal || !path || !error)
    return call.finish({
      error: "A recorded attempt needs the goal, the path tried, and the error it gave.",
    });
  await recordPathAttempt(deps.prisma, {
    spaceId: run.spaceId,
    botId: bot.id,
    goal,
    path,
    error,
    now: deps.now?.() ?? new Date(),
  });
  const ledger = await readPathLedger(deps.prisma, {
    spaceId: run.spaceId,
    goal,
    now: deps.now?.() ?? new Date(),
  });
  return call.finish({
    recorded: true,
    impossible: ledger.impossible,
    missing: ledger.missing,
    ledger: ledger.text,
  });
}

async function requestPermissionTool(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const args = call.args as Record<string, unknown>;
  const action = String(args.action ?? "").trim();
  const justification = String(args.justification ?? "").trim();
  if (!action || !justification)
    return call.finish({ error: "Say which action and why the team needs it for its own work." });
  const outcome = await requestPermission(deps.prisma, {
    spaceId: run.spaceId,
    fromBotId: bot.id,
    teamId: bot.teamId ?? null,
    action,
    scope: args.scope ? String(args.scope) : null,
    justification,
    evidence: args.evidence ? String(args.evidence) : null,
    now: deps.now?.() ?? new Date(),
  });
  if (!outcome.ok) return call.finish({ granted: false, error: outcome.error });
  await recordAuditEvent({
    action: "permission.requested",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    metadata: { requestId: outcome.requestId, action },
  }).catch((error) => log.warn("permission request audit write failed", error));
  return call.finish({
    requested: true,
    requestId: outcome.requestId,
    duplicate: outcome.duplicate,
    note: "The chief decides this once, with its reason. Nothing is granted until it does.",
  });
}

async function decidePermissionTool(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  if (!bot.isChief) return call.finish({ error: "Only the chief decides a permission request." });
  const args = call.args as Record<string, unknown>;
  const decision = String(args.decision ?? "");
  if (decision !== "approve" && decision !== "reject" && decision !== "modify")
    return call.finish({ error: "decision must be approve, reject or modify." });
  const outcome = await decidePermission(deps.prisma, {
    spaceId: run.spaceId,
    chiefBotId: bot.id,
    requestId: String(args.request_id ?? ""),
    decision,
    reason: String(args.reason ?? ""),
    scope: args.scope ? String(args.scope) : undefined,
    now: deps.now?.() ?? new Date(),
  });
  return call.finish(outcome.ok ? { ...outcome } : { decided: false, error: outcome.error });
}

export const authorityTools: ToolHandlers = {
  escalate_to_owner: escalateToOwner,
  record_path_attempt: recordPath,
  request_permission: requestPermissionTool,
  decide_permission: decidePermissionTool,
};
