import { BOT_INSTRUCTIONS_MAX_LENGTH } from "@rakazo/contracts";
import { recordAuditEvent } from "@rakazo/db";
import { uncertainEffectResult } from "../../approvals/approval-effect.js";
import { spawnBot } from "../../bots/child-bots.js";
import { messageBot } from "../../messaging/bot-messages.js";
import { checkAgentBudget } from "../agent-budget.js";
import { leaseHours } from "../role-lease.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

/** Off by default, like the role ceiling. Only `enforce` lets the chief actually appoint. */
function hiringEnforced(): boolean {
  return (process.env.RAKAZO_HIRING_MODE ?? "off") === "enforce";
}

/**
 * A team lead asks for a worker. The request is inert until the chief approves it;
 * the lead cannot appoint anyone, and cannot ask on behalf of another team.
 */
async function requestHire(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args } = call;
  const teamId = String(args.team_id ?? args.teamId ?? "");
  const roleName = String(args.role_name ?? args.roleName ?? "");
  if (!teamId || !roleName)
    return call.finish({ error: "team_id and role_name are required." });

  const live = await deps.prisma.bot.findUnique({
    where: { id: bot.id },
    select: { isTeamLead: true, teamId: true },
  });
  if (!live) return call.finish({ error: "This bot no longer exists." });
  if (!live.isTeamLead)
    return call.finish({ error: "Only a team lead can request a worker." });
  if (!live.teamId || live.teamId !== teamId)
    return call.finish({ error: "You can only request a worker for your own team." });

  const tools = Array.isArray(args.tools) ? args.tools.map((tool) => String(tool)) : [];
  const created = await deps.prisma.hireRequest.create({
    data: {
      spaceId: run.spaceId,
      teamId,
      requestedByBotId: bot.id,
      roleName,
      reason: args.reason ? String(args.reason) : null,
      tools,
    },
  });
  await recordAuditEvent({
    action: "hire.requested",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "team", id: teamId, label: roleName },
    runId: run.id,
    threadId: thread.id,
    metadata: { hireRequestId: created.id, teamId, roleName },
  });
  return call.finish({ ok: true, requestId: created.id, status: "pending" });
}

/**
 * The chief alone turns an approved request into a worker. The new bot is bound to the
 * team and records who appointed it, so no worker exists without a request and a chief.
 */
async function approveHire(ctx: RunContext, call: ToolCall) {
  const { deps, run, runId, bot } = ctx;
  const { name, args, effectKey } = call;
  if (!hiringEnforced())
    return call.finish({ error: "Hiring is off. Set RAKAZO_HIRING_MODE=enforce." });
  if (!bot.isChief) return call.finish({ error: "Only the chief can appoint a worker." });

  const requestId = String(args.request_id ?? args.requestId ?? "");
  const request = await deps.prisma.hireRequest.findFirst({
    where: { id: requestId, spaceId: run.spaceId, status: "pending" },
  });
  if (!request)
    return call.finish({ error: "No pending hire request with that id in this space." });
  // The chief may appoint others, never itself and never another chief.
  if (request.requestedByBotId === bot.id || /chief|رئيس/i.test(request.roleName))
    return call.finish({ error: "The chief cannot appoint itself or another chief." });

  const budget = await checkAgentBudget(deps.prisma, { runId: run.id, botId: bot.id });
  if (budget.error) return call.finish(budget);

  const toolList = Array.isArray(request.tools) ? request.tools.map((tool) => String(tool)) : [];
  const spawned = await spawnBot(deps, {
    spawnedBy: {
      id: bot.id,
      name: bot.name,
      spaceId: bot.spaceId,
      userId: run.userId,
    },
    runId,
    spawnKey: effectKey,
    name: String(args.name ?? request.roleName),
    description: args.description ? String(args.description) : `Worker: ${request.roleName}`,
    instructions: args.instructions
      ? String(args.instructions)
      : `Role: ${request.roleName}. Tools you may use: ${toolList.join(", ") || "none"}.`,
    prompt: args.prompt ? String(args.prompt) : undefined,
  });
  if ("error" in spawned) return call.finish(spawned);

  await deps.prisma.bot.update({
    where: { id: spawned.botId },
    data: { teamId: request.teamId, appointedByBotId: bot.id },
  });
  await deps.prisma.hireRequest.update({
    where: { id: request.id },
    data: { status: "approved", approvedByBotId: bot.id, resolvedAt: new Date() },
  });
  // The chief grants a time-boxed lease. The worker never grants or renews its own.
  await deps.prisma.roleLease.create({
    data: {
      spaceId: run.spaceId,
      botId: spawned.botId,
      role: request.roleName,
      grantedByBotId: bot.id,
      expiresAt: new Date(Date.now() + leaseHours() * 60 * 60 * 1000),
    },
  });
  await recordAuditEvent({
    action: "hire.approved",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: spawned.botId, label: spawned.name },
    runId: run.id,
    threadId: ctx.thread.id,
    metadata: { hireRequestId: request.id, teamId: request.teamId, roleName: request.roleName },
  });
  if (!(await call.persistEffectResult(spawned))) return uncertainEffectResult(name);
  return spawned;
}

/**
 * The chief creates a team and its one permanent lead. The lead is a real bot with its own
 * thread and memory; the team record is what makes it a lead and what request_hire checks.
 */
async function createTeam(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief can create a team." });
  const name = String(args.name ?? "").trim().slice(0, 120);
  if (!name) return call.finish({ error: "name is required." });

  const existing = await deps.prisma.team.findUnique({
    where: { spaceId_userId_name: { spaceId: run.spaceId, userId: run.userId, name } },
  });
  if (existing?.leadBotId) {
    const lead = await deps.prisma.bot.findUnique({
      where: { id: existing.leadBotId },
      select: { id: true, name: true },
    });
    return call.finish({
      ok: true,
      duplicate: true,
      team: { id: existing.id, name: existing.name },
      lead,
    });
  }
  // A team left without a lead by a failed earlier attempt is finished, not redeclared.
  const duplicateTeam = Boolean(existing);

  const leadBotId = args.lead_bot_id ? String(args.lead_bot_id) : undefined;
  let lead: { id: string; name: string } | undefined;
  if (leadBotId) {
    const candidate = await deps.prisma.bot.findFirst({
      where: { id: leadBotId, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
      select: { id: true, name: true, isChief: true, teamId: true },
    });
    if (!candidate) return call.finish({ error: "Unknown bot." });
    if (candidate.isChief) return call.finish({ error: "The chief cannot lead a team." });
    if (candidate.teamId)
      return call.finish({ error: "That bot is already in a team. Pick a bot without a team." });
    lead = { id: candidate.id, name: candidate.name };
  }

  const team =
    existing ??
    (await deps.prisma.team.create({
      data: { spaceId: run.spaceId, userId: run.userId, name, createdByBotId: bot.id },
    }));

  if (!lead) {
    const leadName = String(args.lead_name ?? `${name} Lead`).trim().slice(0, 80);
    const base = String(args.lead_instructions ?? "").trim();
    const instructions = [
      base || `You lead the team "${name}". You own its work and its workers.`,
      `Your team id is ${team.id}.`,
      "Request a worker with request_hire (team_id, role_name, reason, tools).",
      "Request permissions, tools, budget, cross-team information, or organization changes with request_to_chief.",
      "Report evidence; never say done without it. Escalate to the chief; do not contact other teams directly.",
    ]
      .join("\n\n")
      .slice(0, BOT_INSTRUCTIONS_MAX_LENGTH);
    const spawned = await spawnBot(deps, {
      spawnedBy: { id: bot.id, name: bot.name, spaceId: bot.spaceId, userId: run.userId },
      runId: run.id,
      spawnKey: `${effectKey}:team-lead`,
      name: leadName,
      description: String(args.lead_description ?? `Lead of ${name}`).slice(0, 200),
      instructions,
    });
    if ("error" in spawned) {
      await deps.prisma.team.delete({ where: { id: team.id } });
      return call.finish(spawned);
    }
    lead = { id: spawned.botId, name: spawned.name };
  }

  // Interactive transaction: this client carries a database context, so Prisma's batch
  // `$transaction([...])` refuses it (see row-security.ts).
  await deps.prisma.$transaction(async (tx) => {
    await tx.team.update({ where: { id: team.id }, data: { leadBotId: lead.id } });
    await tx.bot.update({
      where: { id: lead.id },
      data: { isTeamLead: true, teamId: team.id, appointedByBotId: bot.id },
    });
  });

  await recordAuditEvent({
    action: duplicateTeam ? "team.lead.appointed" : "team.created",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "team", id: team.id, label: name },
    runId: run.id,
    threadId: thread.id,
    metadata: { teamId: team.id, leadBotId: lead.id, leadName: lead.name },
  });
  return call.finish({
    ok: true,
    ...(duplicateTeam ? { duplicate: true, note: "Finished a team left without a lead." } : {}),
    team: { id: team.id, name: team.name },
    lead,
  });
}

const CHIEF_REQUEST_KINDS = new Set([
  "permission",
  "new_bot",
  "organization",
  "information",
  "budget",
  "other",
]);

/**
 * A team lead's one channel to the chief. It records the request durably and wakes the chief;
 * the lead never grants itself anything and never addresses another team directly.
 */
async function requestToChief(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  const live = await deps.prisma.bot.findUnique({
    where: { id: bot.id },
    select: { isTeamLead: true, teamId: true },
  });
  if (!live) return call.finish({ error: "This bot no longer exists." });
  if (!live.isTeamLead || !live.teamId)
    return call.finish({ error: "Only a team lead can send a request to the chief." });
  const kind = String(args.kind ?? "other");
  if (!CHIEF_REQUEST_KINDS.has(kind))
    return call.finish({ error: `kind must be one of ${[...CHIEF_REQUEST_KINDS].join(", ")}.` });
  const summary = String(args.summary ?? "").trim().slice(0, 300);
  if (!summary) return call.finish({ error: "summary is required." });
  const details = args.details ? String(args.details).trim().slice(0, 4000) : undefined;

  const dedupeKey = `chief-request:${effectKey}`;
  const duplicate = await deps.prisma.chiefRequest.findUnique({ where: { dedupeKey } });
  if (duplicate)
    return call.finish({
      ok: true,
      duplicate: true,
      requestId: duplicate.id,
      status: duplicate.status,
    });

  const chief = await deps.prisma.bot.findFirst({
    where: { spaceId: run.spaceId, isChief: true, archivedAt: null },
    select: { id: true, name: true },
  });
  if (!chief) return call.finish({ error: "This space has no chief to receive the request." });

  const created = await deps.prisma.chiefRequest.create({
    data: {
      spaceId: run.spaceId,
      teamId: live.teamId,
      requestedByBotId: bot.id,
      kind,
      summary,
      details: details ?? null,
      dedupeKey,
    },
  });
  const text = [
    `[request:${kind}] ${summary}`,
    details ?? "",
    `request_id: ${created.id}`,
    `team_id: ${live.teamId}`,
    `from: ${bot.name}`,
  ]
    .filter(Boolean)
    .join("\n");
  const sent = await messageBot(
    deps,
    { ...run, sourceMessageId: run.sourceMessageId },
    { id: bot.id, name: bot.name },
    {
      bot_id: chief.id,
      message: text,
      intent: "request",
      deliveryKey: effectKey,
    },
  );
  await recordAuditEvent({
    action: "chief.requested",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "team", id: live.teamId, label: kind },
    runId: run.id,
    threadId: thread.id,
    metadata: { requestId: created.id, kind, delivered: sent.ok },
  });
  if (!sent.ok)
    return call.finish({
      ok: true,
      requestId: created.id,
      delivered: false,
      note: `Saved, but the chief could not be woken: ${sent.error}`,
    });
  return call.finish({ ok: true, requestId: created.id, delivered: true, chief: chief.name });
}

/** The chief reads the queue; pending first is the default because that is the work. */
async function listChiefRequests(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const { args } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief can read team-lead requests." });
  const status = String(args.status ?? "pending");
  if (!["pending", "approved", "denied", "all"].includes(status))
    return call.finish({ error: "status must be pending, approved, denied, or all." });
  const rows = await deps.prisma.chiefRequest.findMany({
    where: { spaceId: run.spaceId, ...(status === "all" ? {} : { status }) },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const teamIds = [...new Set(rows.map((row) => row.teamId).filter((id): id is string => !!id))];
  const botIds = [...new Set(rows.map((row) => row.requestedByBotId))];
  const [teams, bots] = await Promise.all([
    teamIds.length
      ? deps.prisma.team.findMany({
          where: { id: { in: teamIds } },
          select: { id: true, name: true },
        })
      : [],
    botIds.length
      ? deps.prisma.bot.findMany({
          where: { id: { in: botIds } },
          select: { id: true, name: true },
        })
      : [],
  ]);
  const teamName = new Map(teams.map((team) => [team.id, team.name]));
  const botName = new Map(bots.map((row) => [row.id, row.name]));
  return call.finish({
    requests: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      summary: row.summary,
      details: row.details,
      status: row.status,
      resolution: row.resolution,
      team: row.teamId ? (teamName.get(row.teamId) ?? null) : null,
      from: botName.get(row.requestedByBotId) ?? null,
      createdAt: row.createdAt,
      resolvedAt: row.resolvedAt,
    })),
  });
}

/** The chief answers; the lead is woken with the decision. */
async function resolveChiefRequest(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  if (!bot.isChief)
    return call.finish({ error: "Only the chief can resolve team-lead requests." });
  const requestId = String(args.request_id ?? "");
  const status = String(args.status ?? "");
  if (status !== "approved" && status !== "denied")
    return call.finish({ error: "status must be approved or denied." });
  if (!requestId) return call.finish({ error: "request_id is required." });
  const existing = await deps.prisma.chiefRequest.findFirst({
    where: { id: requestId, spaceId: run.spaceId },
  });
  if (!existing) return call.finish({ error: "No request with that id in this space." });
  if (existing.status !== "pending")
    return call.finish({ ok: true, duplicate: true, status: existing.status });
  const note = args.note ? String(args.note).trim().slice(0, 2000) : undefined;
  const updated = await deps.prisma.chiefRequest.update({
    where: { id: existing.id },
    data: {
      status,
      resolution: note ?? null,
      resolvedByBotId: bot.id,
      resolvedAt: new Date(),
    },
  });
  const lead = await deps.prisma.bot.findUnique({
    where: { id: existing.requestedByBotId },
    select: { id: true, name: true, archivedAt: true },
  });
  let delivered = false;
  if (lead && !lead.archivedAt) {
    const sent = await messageBot(
      deps,
      { ...run, sourceMessageId: run.sourceMessageId },
      { id: bot.id, name: bot.name },
      {
        bot_id: lead.id,
        message: [`[request ${status}] ${existing.summary}`, note ?? ""].filter(Boolean).join("\n"),
        intent: "result",
        deliveryKey: `${effectKey}:reply`,
      },
    );
    delivered = sent.ok;
  }
  await recordAuditEvent({
    action: `chief.request.${status}`,
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "team", id: existing.teamId ?? "", label: existing.kind },
    runId: run.id,
    threadId: thread.id,
    metadata: { requestId: updated.id, status, delivered },
  });
  return call.finish({
    ok: true,
    requestId: updated.id,
    status,
    delivered,
  });
}

export const hireTools: ToolHandlers = {
  request_hire: requestHire,
  approve_hire: approveHire,
  create_team: createTeam,
  request_to_chief: requestToChief,
  list_chief_requests: listChiefRequests,
  resolve_chief_request: resolveChiefRequest,
};
