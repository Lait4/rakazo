import { isReservedActionKey } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { recordAuditEvent } from "@rakazo/db";
import type { PathAttempt } from "./blocked-paths.js";
import { formatLedger, pathLedger, provenImpossible } from "./blocked-paths.js";
import type { EscalationUrgency } from "./escalation-delivery.js";
import {
  describeDelivery,
  escalationChannel,
  escalationPayload,
  postEscalation,
} from "./escalation-delivery.js";

type Delivery = PrismaClient["escalationDelivery"];
type Attempt = PrismaClient["pathAttempt"];
type Request = PrismaClient["permissionRequest"];
type Grant = PrismaClient["grant"];

export type AuthorityDb = {
  escalationDelivery: Delivery;
  pathAttempt: Attempt;
  permissionRequest: Request;
  grant: Grant;
};

export type DeliveryReceipt = {
  delivered: boolean;
  channel: string | null;
  status: number | null;
  error: string | null;
  note: string;
};

/**
 * Posts the escalation and writes the attempt either way. The row is the proof the chief may
 * cite; without a 2xx there is no proof and the chief is told so in the same answer.
 */
export async function deliverEscalation(
  db: AuthorityDb,
  input: {
    spaceId: string;
    botId: string | null;
    bot: string;
    text: string;
    reason: string;
    urgency: EscalationUrgency;
    now: Date;
    env?: Record<string, string | undefined>;
  },
): Promise<DeliveryReceipt> {
  const channel = escalationChannel(input.env ?? process.env);
  const payload = escalationPayload({ ...input, now: input.now });
  const result = channel
    ? await postEscalation(channel, payload)
    : {
        delivered: false,
        channel: null,
        status: null,
        error: "no escalation channel is configured yet",
      };
  await db.escalationDelivery
    .create({
      data: {
        spaceId: input.spaceId,
        botId: input.botId,
        channel: result.channel,
        urgency: input.urgency,
        reason: input.reason.slice(0, 1000),
        text: payload.text,
        delivered: result.delivered,
        httpStatus: result.status,
        error: result.error,
        createdAt: input.now,
      },
    })
    .catch(() => undefined);
  await recordAuditEvent({
    action: "escalation.delivery",
    actor: { type: "bot", id: input.botId ?? "unknown", label: input.bot },
    spaceId: input.spaceId,
    outcome: result.delivered ? "success" : "failure",
    metadata: { channel: result.channel, status: result.status, urgency: input.urgency },
  }).catch(() => undefined);
  return { ...result, note: describeDelivery(result) };
}

/** Records one failed path toward a goal, so "impossible" can be judged on evidence. */
export async function recordPathAttempt(
  db: AuthorityDb,
  input: {
    spaceId: string;
    botId: string | null;
    goal: string;
    path: string;
    error: string;
    now: Date;
  },
): Promise<void> {
  await db.pathAttempt.create({
    data: {
      spaceId: input.spaceId,
      botId: input.botId,
      goal: input.goal.slice(0, 500),
      path: input.path.slice(0, 500),
      error: input.error.slice(0, 1000),
      at: input.now,
    },
  });
}

export async function readPathLedger(
  db: AuthorityDb,
  input: { spaceId: string; goal: string; now: Date; minPaths?: number; quietHours?: number },
): Promise<{ text: string; impossible: boolean; missing: string[] }> {
  const rows = await db.pathAttempt.findMany({
    where: { spaceId: input.spaceId, goal: input.goal.slice(0, 500) },
    orderBy: { at: "asc" },
    take: 50,
    select: { path: true, error: true, at: true },
  });
  const ledger = pathLedger(input.goal, rows as PathAttempt[]);
  const verdict = provenImpossible(ledger, {
    now: input.now,
    minPaths: input.minPaths,
    quietHours: input.quietHours,
  });
  return {
    text: formatLedger(ledger, verdict),
    impossible: verdict.impossible,
    missing: verdict.missing,
  };
}

export type PermissionOutcome =
  | { ok: true; requestId: string; duplicate: boolean }
  | { ok: false; error: string };

/** A team asks for one action; the same ask twice returns the open one instead of a second row. */
export async function requestPermission(
  db: AuthorityDb,
  input: {
    spaceId: string;
    fromBotId: string;
    teamId: string | null;
    action: string;
    scope: string | null;
    justification: string;
    evidence: string | null;
    now: Date;
  },
): Promise<PermissionOutcome> {
  if (isReservedActionKey(input.action))
    return {
      ok: false,
      error:
        "That action is reserved for the owner, who alone may grant it. Ask the owner through the escalation path; the chief cannot grant it.",
    };
  const open = await db.permissionRequest.findFirst({
    where: {
      spaceId: input.spaceId,
      fromBotId: input.fromBotId,
      action: input.action,
      status: "pending",
    },
    select: { id: true },
  });
  if (open) return { ok: true, requestId: open.id, duplicate: true };
  const created = await db.permissionRequest.create({
    data: {
      spaceId: input.spaceId,
      fromBotId: input.fromBotId,
      teamId: input.teamId,
      action: input.action.slice(0, 200),
      scope: input.scope?.slice(0, 1000) ?? null,
      justification: input.justification.slice(0, 2000),
      evidence: input.evidence?.slice(0, 2000) ?? null,
      status: "pending",
      createdAt: input.now,
    },
    select: { id: true },
  });
  return { ok: true, requestId: created.id, duplicate: false };
}

export type DecisionOutcome =
  | { ok: true; status: string; grantId: string | null }
  | { ok: false; error: string };

/** Only the chief decides. Approval creates a chief-sourced grant; reserved actions never pass. */
export async function decidePermission(
  db: AuthorityDb,
  input: {
    spaceId: string;
    chiefBotId: string;
    requestId: string;
    decision: "approve" | "reject" | "modify";
    reason: string;
    scope?: string | null;
    now: Date;
  },
): Promise<DecisionOutcome> {
  const request = await db.permissionRequest.findFirst({
    where: { id: input.requestId, spaceId: input.spaceId },
    select: { id: true, fromBotId: true, action: true, scope: true, status: true },
  });
  if (!request) return { ok: false, error: "No such permission request in this space." };
  if (request.status !== "pending")
    return { ok: false, error: `This request is already ${request.status}; it is decided once.` };
  if (!input.reason.trim())
    return { ok: false, error: "A decision needs its reason, in one line." };
  if (input.decision === "approve" && isReservedActionKey(request.action))
    return {
      ok: false,
      error: "That action is reserved for the owner and cannot be approved here.",
    };

  let grantId: string | null = null;
  if (input.decision !== "reject") {
    const grant = await db.grant.create({
      data: {
        spaceId: input.spaceId,
        action: request.action,
        scope: input.scope?.slice(0, 1000) ?? request.scope,
        source: "chief",
        grantedByBotId: input.chiefBotId,
        granteeBotId: request.fromBotId,
        reason: input.reason.slice(0, 1000),
      },
      select: { id: true },
    });
    grantId = grant.id;
  }
  await db.permissionRequest.update({
    where: { id: request.id },
    data: {
      status:
        input.decision === "approve"
          ? "approved"
          : input.decision === "modify"
            ? "modified"
            : "rejected",
      decidedByBotId: input.chiefBotId,
      decision: input.decision,
      reason: input.reason.slice(0, 1000),
      grantId,
      decidedAt: input.now,
    },
  });
  await recordAuditEvent({
    action: `permission.${input.decision}`,
    actor: { type: "bot", id: input.chiefBotId, label: "chief" },
    spaceId: input.spaceId,
    metadata: { requestId: request.id, action: request.action, grantId },
  }).catch(() => undefined);
  return {
    ok: true,
    status:
      input.decision === "approve"
        ? "approved"
        : input.decision === "modify"
          ? "modified"
          : "rejected",
    grantId,
  };
}
