import { recordAuditEvent } from "@rakazo/db";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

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

export const hireTools: ToolHandlers = {
  request_hire: requestHire,
};
