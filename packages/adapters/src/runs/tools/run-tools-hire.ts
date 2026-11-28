import { recordAuditEvent } from "@rakazo/db";
import { uncertainEffectResult } from "../../approvals/approval-effect.js";
import { spawnBot } from "../../bots/child-bots.js";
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

export const hireTools: ToolHandlers = {
  request_hire: requestHire,
  approve_hire: approveHire,
};
