import { createHash } from "node:crypto";
import { routineWakeupJob } from "@rakazo/adapter-kit";
import {
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BUILTIN_TOOL_NAMES,
  isReservedActionKey,
} from "@rakazo/contracts";
import { urlSite } from "@rakazo/core/egress";
import { getRolePolicy } from "@rakazo/core/node/role-policy";
import { ensureTeamSection, recordAuditEvent, saveApprovalRule } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { uncertainEffectResult } from "../../approvals/approval-effect.js";
import type { WakeDb } from "../../authority/chief-wake.js";
import { wakeChiefOnEvent } from "../../authority/chief-wake.js";
import { spawnBot } from "../../bots/child-bots.js";
import { checkTeamQuota, checkWorkerQuota, teamWorkersMax } from "../../bots/span-limits.js";
import { messageBot } from "../../messaging/bot-messages.js";
import { assessEvidence, createTicket } from "../../tasks/ticket-tools.js";
import { parseTeamBlueprint, TEAM_BLUEPRINT_FILE_MAX_BYTES } from "../../tools/team-blueprint.js";
import { checkAgentBudget } from "../agent-budget.js";
import type { RunContext } from "../assembly/run-context.js";
import { leaseHours } from "../role-lease.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

/** Off by default, like the role ceiling. Only `enforce` lets the chief actually appoint. */
function hiringEnforced(): boolean {
  return (process.env.RAKAZO_HIRING_MODE ?? "off") === "enforce";
}

/**
 * Closed door, kept so an old prompt or an old bot gets the rule instead of a missing tool.
 *
 * The owner's rule: a team lead does not hire and does not ask for a hire. The chief alone
 * decides that a worker is needed — it hears the lead's signed report and appoints with
 * approve_hire. Nothing is filed here.
 */
async function requestHire(_ctx: RunContext, call: ToolCall) {
  // The rule comes first, whatever the switch says: a live run answered "hiring is off" and
  // never reached the rule, so the caller had to guess why it was refused.
  const rule =
    "A team lead does not hire or request a hire. Only the chief appoints a worker, with " +
    "approve_hire (team_id, role_name, tools, reason). Raise the shortage in your signed " +
    "report_to_chief with its evidence, and the chief decides. Nothing was filed.";
  if (!hiringEnforced())
    return call.finish({
      error: `${rule} (Hiring is off on this deployment: set RAKAZO_HIRING_MODE=enforce.)`,
    });
  return call.finish({ error: rule });
}

/**
 * Our change (0044): a worker's role name must be one the role ceiling knows. While the
 * ceiling is enforced a bot whose lease names an unknown role has every tool refused with
 * "not-allowed", so the appointment would succeed and the worker be useless. The chief speaks
 * Arabic first and invents role names, so this refuses early and names the roles that work.
 * With the ceiling off a role name is a label only, and anything is accepted.
 */
function refuseUnknownRole(roleName: string): { error: string } | undefined {
  const policy = getRolePolicy();
  if (policy.mode === "off") return undefined;
  const known = Object.keys(policy.roles);
  if (known.includes(roleName)) return undefined;
  return {
    error:
      `"${roleName}" is not a role on this deployment, so every tool on the new worker would ` +
      `be refused. Appoint with one of: ${known.join(", ")}.`,
  };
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
  let request = requestId
    ? await deps.prisma.hireRequest.findFirst({
        where: { id: requestId, spaceId: run.spaceId, status: "pending" },
      })
    : null;

  // The owner's rule: the chief does not wait for a request. It decides on its own that a
  // worker is needed and appoints it in one call, with the reason on the row for the audit.
  if (!request) {
    const teamId = String(args.team_id ?? args.teamId ?? "");
    const roleName = String(args.role_name ?? args.roleName ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-");
    if (requestId && !teamId)
      return call.finish({ error: "No pending hire request with that id in this space." });
    if (!teamId || !roleName)
      return call.finish({
        error:
          "Appoint directly with team_id and role_name, or pass request_id of a pending request.",
      });
    if (/chief|رئيس/i.test(roleName))
      return call.finish({ error: "The chief cannot appoint itself or another chief." });
    // Checked here, before the request row exists: a refused appointment must file nothing.
    const unknownName = refuseUnknownRole(roleName);
    if (unknownName) return call.finish(unknownName);
    const team = await deps.prisma.team.findFirst({
      where: { id: teamId, spaceId: run.spaceId },
      select: { id: true },
    });
    if (!team) return call.finish({ error: "No team with that id in this space." });
    const tools = Array.isArray(args.tools) ? args.tools.map((tool) => String(tool)) : [];
    // Checked before the row exists: a refused appointment files nothing.
    if (tools.length === 0)
      return call.finish({
        error:
          "Name the tools this worker needs, or it cannot work: read_file, write_file, " +
          "list_files, shell, web_search, ticket_create, ticket_update, ticket_comment. " +
          "Appoint again with tools, or equip an existing bot with set_bot_tools.",
      });
    request = await deps.prisma.hireRequest.create({
      data: {
        spaceId: run.spaceId,
        teamId,
        requestedByBotId: bot.id,
        roleName,
        reason: args.reason ? String(args.reason) : null,
        tools,
        status: "approved",
        approvedByBotId: bot.id,
        resolvedAt: new Date(),
      },
    });
  }

  // The chief may appoint others, never itself and never another chief.
  if (request.requestedByBotId !== bot.id && /chief|رئيس/i.test(request.roleName))
    return call.finish({ error: "The chief cannot appoint itself or another chief." });
  const unknownRole = refuseUnknownRole(request.roleName);
  if (unknownRole) return call.finish(unknownRole);

  const budget = await checkAgentBudget(deps.prisma, { runId: run.id, botId: bot.id });
  if (budget.error) return call.finish(budget);

  // A team has a fixed number of seats. Refusing here keeps the queue that reaches the
  // chief bounded, and the refusal names the cheaper alternative.
  const teamRoom = await checkWorkerQuota(deps.prisma, {
    spaceId: run.spaceId,
    teamId: request.teamId,
  });
  if (teamRoom) return call.finish(teamRoom);

  const toolList = Array.isArray(request.tools) ? request.tools.map((tool) => String(tool)) : [];
  // Our change (0047): a worker appointed with no tools was born unable to read, write or run
  // anything, and answered its lead "turned off for this bot" for the rest of its life. Name the
  // tools with the job, or fix them afterwards with set_bot_tools.
  if (toolList.length === 0)
    return call.finish({
      error:
        "Name the tools this worker needs, or it cannot work: read_file, write_file, list_files, " +
        "shell, web_search, ticket_create, ticket_update, ticket_comment. Appoint again with " +
        "tools, or equip an existing bot with set_bot_tools.",
    });
  // The request names the tools the worker may use. Enforce it on the bot instead of only
  // describing it in the instructions: every built-in outside that list is turned off. The
  // request loop itself stays available, or the worker could not report back at all.
  const REQUEST_LOOP_TOOLS = new Set([
    "request_to_lead",
    "list_team_requests",
    "close_request",
    "read_team_charter",
    "ask_user",
  ]);
  const disabledBuiltinTools = BUILTIN_TOOL_NAMES.filter(
    (tool) => !toolList.includes(tool) && !REQUEST_LOOP_TOOLS.has(tool),
  );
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
    data: { teamId: request.teamId, appointedByBotId: bot.id, disabledBuiltinTools },
  });
  // A worker that joins a team joins its group too, or the roster shows it as loose.
  const hiredTeam = await deps.prisma.team.findUnique({
    where: { id: request.teamId },
    select: { name: true },
  });
  if (hiredTeam)
    await ensureTeamSection(deps.prisma, {
      spaceId: run.spaceId,
      userId: run.userId,
      name: hiredTeam.name,
      botIds: [spawned.botId],
    });
  await deps.prisma.hireRequest.update({
    where: { id: request.id },
    data: { status: "approved", approvedByBotId: bot.id, resolvedAt: new Date() },
  });
  // A direct appointment skipped the pending state, so the audit names it as one act.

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
 * The chief starts a whole team from one file: the same primitives as create_team and
 * approve_hire, in one call, with the instructions the file carries instead of defaults.
 *
 * Everything is checked before the first row is written: the file parses, the name is free,
 * the seats fit, and the budget allows it. If a later write still fails, what this call
 * created is archived and the team row is removed, so a half team never stays behind.
 */
async function importTeam(ctx: RunContext, call: ToolCall) {
  const { deps, run, runId, bot } = ctx;
  const { args, effectKey } = call;
  if (!hiringEnforced())
    return call.finish({ error: "Hiring is off. Set RAKAZO_HIRING_MODE=enforce." });
  if (!bot.isChief) return call.finish({ error: "Only the chief can start a team from a file." });

  const argText = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  let source = argText(args.content);
  let importedFrom = "text";
  if (!source) {
    const artifactId = argText(args.artifact_id);
    const fileName = argText(args.file_name);
    if (!artifactId && !fileName)
      return call.finish({
        error: "Give the blueprint: the attached file (artifact_id or file_name), or its text.",
      });
    const row = await deps.prisma.artifact.findFirst({
      where: {
        spaceId: run.spaceId,
        ...(artifactId ? { id: artifactId } : { name: fileName }),
      },
      select: { id: true, name: true, storageKey: true, size: true },
    });
    if (!row) return call.finish({ error: "No such attached file in this space." });
    if (row.size > TEAM_BLUEPRINT_FILE_MAX_BYTES)
      return call.finish({ error: "That file is too large to be a team blueprint." });
    if (!deps.artifacts) return call.finish({ error: "This deployment stores no files." });
    source = new TextDecoder().decode(await deps.artifacts.get(row.storageKey, ctx.context));
    importedFrom = `file ${row.name}`;
  }

  const parsed = parseTeamBlueprint(source);
  if ("error" in parsed) return call.finish(parsed);
  const { blueprint, notes } = parsed;
  if (!blueprint.lead)
    return call.finish({
      error:
        "The blueprint has no lead. A team takes requests through its lead, so a team without one cannot work.",
    });

  // A name clash is refused rather than merged: importing over a live team would quietly
  // replace the instructions of bots that are already working.
  const existing = await deps.prisma.team.findUnique({
    where: {
      spaceId_userId_name: { spaceId: run.spaceId, userId: run.userId, name: blueprint.name },
    },
    select: { id: true, leadBotId: true },
  });
  if (existing)
    return call.finish({
      error: `A team named "${blueprint.name}" already exists in this space.`,
      hint: "Archive it first, or change the name in the blueprint.",
      teamId: existing.id,
    });

  const teamRoom = await checkTeamQuota(deps.prisma, { spaceId: run.spaceId, userId: run.userId });
  if (teamRoom) return call.finish(teamRoom);
  if (blueprint.workers.length > teamWorkersMax())
    return call.finish({
      error: `The blueprint has ${blueprint.workers.length} workers; a team holds ${teamWorkersMax()}. A higher ceiling is the owner's decision, not yours.`,
    });
  // Each worker's name becomes its role lease, so the ceiling has to know it before the first
  // row is written: a bad name must cost no half-built team.
  for (const worker of blueprint.workers) {
    const unknownWorkerRole = refuseUnknownRole(worker.name);
    if (unknownWorkerRole)
      return call.finish({ ...unknownWorkerRole, worker: worker.name, source: importedFrom });
  }
  const budget = await checkAgentBudget(deps.prisma, { runId: run.id, botId: bot.id });
  if (budget.error) return call.finish(budget);

  const team = await deps.prisma.team.create({
    data: {
      spaceId: run.spaceId,
      userId: run.userId,
      name: blueprint.name,
      charter: blueprint.charter,
      createdByBotId: bot.id,
      // The lab travels with the package and is stored sealed. No tool edits it afterwards, so
      // the team cannot rewrite what grades its proposals.
      ...(blueprint.lab === undefined
        ? {}
        : { labJson: JSON.stringify(blueprint.lab), labHash: blueprint.labHash ?? null }),
    },
    select: { id: true, name: true },
  });
  const created: string[] = [];
  const lead = blueprint.lead;
  try {
    const spawnedLead = await spawnBot(deps, {
      spawnedBy: { id: bot.id, name: bot.name, spaceId: bot.spaceId, userId: run.userId },
      runId,
      spawnKey: `${effectKey}:lead`,
      name: lead.name,
      description: lead.description || `Lead of ${team.name}`,
      // The file says how to lead; the team id is the one fact the file cannot carry.
      instructions: [lead.instructions, `Your team id is ${team.id}.`]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, BOT_INSTRUCTIONS_MAX_LENGTH),
    });
    if ("error" in spawnedLead) return call.finish(spawnedLead);
    created.push(spawnedLead.botId);
    await deps.prisma.$transaction(async (tx) => {
      await tx.team.update({ where: { id: team.id }, data: { leadBotId: spawnedLead.botId } });
      await tx.bot.update({
        where: { id: spawnedLead.botId },
        data: { isTeamLead: true, teamId: team.id, appointedByBotId: bot.id },
      });
    });

    const workers: { id: string; name: string }[] = [];
    for (const [index, worker] of blueprint.workers.entries()) {
      const spawned = await spawnBot(deps, {
        spawnedBy: { id: bot.id, name: bot.name, spaceId: bot.spaceId, userId: run.userId },
        runId,
        spawnKey: `${effectKey}:worker:${index}`,
        name: worker.name,
        description: worker.description,
        instructions: worker.instructions,
      });
      if ("error" in spawned) throw new Error(`${worker.name}: ${spawned.error}`);
      created.push(spawned.botId);
      await deps.prisma.bot.update({
        where: { id: spawned.botId },
        data: { teamId: team.id, appointedByBotId: bot.id },
      });
      // A worker gets the same time-boxed lease approve_hire grants, never its own.
      await deps.prisma.roleLease.create({
        data: {
          spaceId: run.spaceId,
          botId: spawned.botId,
          role: worker.name,
          grantedByBotId: bot.id,
          expiresAt: new Date(Date.now() + leaseHours() * 60 * 60 * 1000),
        },
      });
      workers.push({ id: spawned.botId, name: spawned.name });
    }

    await recordAuditEvent({
      action: "team.imported",
      actor: { type: "bot", id: bot.id, label: bot.name },
      spaceId: run.spaceId,
      target: { type: "team", id: team.id, label: team.name },
      runId: run.id,
      threadId: ctx.thread.id,
      metadata: {
        teamId: team.id,
        leadBotId: created[0],
        workers: workers.map((worker) => worker.name).join(", "),
        source: importedFrom,
      },
    });
    return call.finish({
      ok: true,
      team: { id: team.id, name: team.name },
      lead: { id: created[0], name: lead.name },
      workers,
      ...(blueprint.charter ? { charter: "carried over" } : {}),
      ...(notes.length ? { notes } : {}),
      note: "A new team with the same instructions. Nothing of the original's history came with it.",
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Leave nothing half-built: the bots this call made are archived and the team row removed.
    try {
      await deps.prisma.$transaction(async (tx) => {
        await tx.team.update({ where: { id: team.id }, data: { leadBotId: null } });
        await tx.bot.updateMany({
          where: { id: { in: created } },
          data: { archivedAt: new Date(), teamId: null, isTeamLead: false },
        });
        await tx.roleLease.deleteMany({ where: { botId: { in: created } } });
        await tx.team.delete({ where: { id: team.id } });
      });
      return call.finish({
        ok: false,
        error: `The team was not created: ${reason}`,
        rolledBack: created.length,
      });
    } catch (rollbackError) {
      return call.finish({
        ok: false,
        error: `The team was not created: ${reason}`,
        partial: true,
        teamId: team.id,
        bots: created,
        rollbackError:
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      });
    }
  }
}

/**
 * The chief creates a team and its one permanent lead. The lead is a real bot with its own
 * thread and memory; the team record is what makes it a lead and what request_hire checks.
 */
async function createTeam(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  if (!hiringEnforced())
    return call.finish({ error: "Hiring is off. Set RAKAZO_HIRING_MODE=enforce." });
  if (!bot.isChief) return call.finish({ error: "Only the chief can create a team." });
  const name = String(args.name ?? "")
    .trim()
    .slice(0, 120);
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

  if (!existing) {
    const teamRoom = await checkTeamQuota(deps.prisma, {
      spaceId: run.spaceId,
      userId: run.userId,
    });
    if (teamRoom) return call.finish(teamRoom);
  }

  const team =
    existing ??
    (await deps.prisma.team.create({
      data: { spaceId: run.spaceId, userId: run.userId, name, createdByBotId: bot.id },
    }));

  if (!lead) {
    const leadName = String(args.lead_name ?? `${name} Lead`)
      .trim()
      .slice(0, 80);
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

  // A team owns a roster group the moment it exists; see our change (0047).
  await ensureTeamSection(deps.prisma, {
    spaceId: run.spaceId,
    userId: run.userId,
    name: team.name,
    botIds: [lead.id],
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

/**
 * The chief moves a bot that already exists into a team, or makes it that team's lead.
 * Without this the only way to place an existing bot is to archive it and hire a new one,
 * which throws away its thread, memory, and history and hides the change.
 */
async function assignBotToTeam(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief can assign a bot to a team." });

  const botId = String(args.bot_id ?? args.botId ?? "");
  const teamId = String(args.team_id ?? args.teamId ?? "");
  const asLead = args.as_lead === true || args.asLead === true;
  if (!botId || !teamId) return call.finish({ error: "bot_id and team_id are required." });
  if (botId === bot.id) return call.finish({ error: "The chief cannot join a team." });

  const [target, team] = await Promise.all([
    deps.prisma.bot.findFirst({
      where: { id: botId, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
      select: {
        id: true,
        name: true,
        isChief: true,
        isTeamLead: true,
        teamId: true,
        disabledBuiltinTools: true,
        team: { select: { name: true } },
      },
    }),
    deps.prisma.team.findFirst({
      where: { id: teamId, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
      select: { id: true, name: true, leadBotId: true },
    }),
  ]);
  if (!target) return call.finish({ error: "Unknown bot in this space." });
  if (target.isChief) return call.finish({ error: "The chief cannot join a team." });
  if (!team) return call.finish({ error: "Unknown team in this space." });

  // A lead that moves must not leave its team headless: appoint the next lead there first.
  if (target.isTeamLead && target.teamId && target.teamId !== team.id)
    return call.finish({
      error: `That bot leads "${target.team?.name ?? "another team"}". Assign a new lead there first.`,
    });
  if (!asLead && target.isTeamLead && target.teamId === team.id)
    return call.finish({ error: "That bot already leads this team. Omit as_lead." });

  // Moving an existing bot into a team takes a seat too, unless it becomes the lead.
  if (!asLead && target.teamId !== team.id) {
    const teamRoom = await checkWorkerQuota(deps.prisma, {
      spaceId: run.spaceId,
      teamId: team.id,
    });
    if (teamRoom) return call.finish(teamRoom);
  }

  const previousTeam = target.teamId
    ? { id: target.teamId, name: target.team?.name ?? null }
    : null;

  await deps.prisma.$transaction(async (tx) => {
    if (asLead && team.leadBotId && team.leadBotId !== target.id) {
      // The old lead stays on the team as a member; nothing is deleted.
      await tx.bot.update({ where: { id: team.leadBotId }, data: { isTeamLead: false } });
    }
    // Our change (0047): the cadence belongs to the lead's job. A bot that stops leading loses it
    // in the same write, so a demoted ex-lead cannot schedule its former team.
    const demoted = asLead ? null : target.disabledBuiltinTools;
    await tx.bot.update({
      where: { id: target.id },
      data: {
        teamId: team.id,
        isTeamLead: asLead,
        appointedByBotId: bot.id,
        ...(demoted
          ? {
              disabledBuiltinTools: BUILTIN_TOOL_NAMES.filter(
                (tool) => demoted.includes(tool) || cadenceTools.has(tool),
              ),
            }
          : {}),
      },
    });
    if (asLead) {
      await tx.team.update({ where: { id: team.id }, data: { leadBotId: target.id } });
    }
  });

  // A moved bot follows its new team's group; the old group loses it by itself.
  await ensureTeamSection(deps.prisma, {
    spaceId: run.spaceId,
    userId: run.userId,
    name: team.name,
    botIds: [target.id],
  });

  await recordAuditEvent({
    action: asLead ? "team.lead.changed" : "team.bot.assigned",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: target.id, label: target.name },
    runId: run.id,
    threadId: thread.id,
    metadata: {
      teamId: team.id,
      teamName: team.name,
      fromTeamId: target.teamId,
      asLead,
    },
  });
  return call.finish({
    ok: true,
    bot: { id: target.id, name: target.name },
    team: { id: team.id, name: team.name },
    role: asLead ? "lead" : "member",
    previousTeam,
  });
}

const REQUEST_KINDS = new Set([
  "permission",
  "new_bot",
  "organization",
  "information",
  "budget",
  "work",
  "report",
  "other",
]);

type RequestTarget = { botId: string; name: string; teamId: string | null };

/**
 * One table, one shape, both directions. Every hop records what the sender knows, what it does
 * not know, how the receiver will know it is done, and which request it continues — so the
 * whole chain is readable from the rows, not from chat history.
 */
async function fileRequest(
  ctx: RunContext,
  call: ToolCall,
  target: RequestTarget,
  kindOverride?: string,
  bundle?: { summary: string; details: string; evidence: string; unknowns: string },
) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  const kind = kindOverride ?? String(args.kind ?? "other");
  if (!REQUEST_KINDS.has(kind))
    return { error: `kind must be one of ${[...REQUEST_KINDS].join(", ")}.` };
  const summary = (bundle?.summary ?? String(args.summary ?? "")).trim().slice(0, 300);
  if (!summary) return { error: "summary is required." };
  const details =
    bundle?.details ?? (args.details ? String(args.details).trim().slice(0, 4000) : undefined);

  const parentId = args.parent_request_id ? String(args.parent_request_id) : undefined;
  let depth = 0;
  if (parentId) {
    const parent = await deps.prisma.workRequest.findFirst({
      where: { id: parentId, spaceId: run.spaceId },
      select: { id: true, depth: true, requestedByBotId: true, toBotId: true },
    });
    if (!parent) return { error: "Unknown parent request." };
    if (parent.requestedByBotId !== bot.id && parent.toBotId !== bot.id)
      return { error: "You can only continue a request you sent or received." };
    depth = parent.depth + 1;
    if (depth > 2)
      return { error: "The chain is already three levels deep. Answer it or escalate instead." };
  }

  const contradictsId = args.contradicts_request_id
    ? String(args.contradicts_request_id)
    : undefined;
  let contradicted: {
    id: string;
    status: string;
    summary: string;
    requestedByBotId: string;
    toBotId: string | null;
  } | null = null;
  if (contradictsId) {
    contradicted = await deps.prisma.workRequest.findFirst({
      where: { id: contradictsId, spaceId: run.spaceId },
      select: { id: true, status: true, summary: true, requestedByBotId: true, toBotId: true },
    });
    if (!contradicted) return { error: "Unknown request to contradict." };
    if (contradicted.status === "invalidated")
      return { error: "That request was already invalidated." };
    if (contradicted.requestedByBotId !== bot.id && contradicted.toBotId !== bot.id)
      return { error: "You can only contradict a request you sent or received." };
  }

  // A contradiction is never collapsed into the old row: it gets its own id and invalidates it.
  const dedupeKey = contradicted
    ? `work-request-contradiction:${effectKey}`
    : `work-request:${effectKey}`;
  const duplicate = await deps.prisma.workRequest.findUnique({ where: { dedupeKey } });
  if (duplicate)
    return { ok: true, duplicate: true, requestId: duplicate.id, status: duplicate.status };

  const created = await deps.prisma.workRequest.create({
    data: {
      spaceId: run.spaceId,
      teamId: target.teamId,
      requestedByBotId: bot.id,
      toBotId: target.botId,
      parentId: parentId ?? null,
      depth,
      kind,
      summary,
      details: details ?? null,
      inputs: args.inputs ? String(args.inputs).trim().slice(0, 4000) : null,
      unknowns:
        bundle?.unknowns || args.unknowns
          ? String(bundle?.unknowns ?? args.unknowns)
              .trim()
              .slice(0, 2000)
          : null,
      acceptance: args.acceptance ? String(args.acceptance).trim().slice(0, 1000) : null,
      evidence:
        bundle?.evidence || args.evidence
          ? String(bundle?.evidence || args.evidence)
              .trim()
              .slice(0, 4000)
          : null,
      dedupeKey,
    },
  });
  // The chief acts on the event, not on the next tick: its pulse is pulled forward now.
  await wakeChiefOnEvent(deps.prisma as unknown as WakeDb, deps.jobs, {
    spaceId: run.spaceId,
    reason: kind === "hire" ? "hire_requested" : "worker_request",
    now: deps.now?.() ?? new Date(),
    enqueueJob: (routineId, at) => routineWakeupJob(routineId, at),
  }).catch((error) => {
    getLogger().warn("chief wake failed", error);
  });
  if (contradicted)
    await deps.prisma.workRequest.update({
      where: { id: contradicted.id },
      data: { status: "invalidated" },
    });
  const contradictionNote = contradicted
    ? `contradicts_request: ${contradicted.id}\nprior_summary: ${contradicted.summary}`
    : "";
  // Assigned work is a ticket, not only a message: the worker's own card is read from tickets,
  // so work that exists only as a sentence shows up nowhere, and nothing can be reviewed or
  // closed against it. The message wakes them; the ticket is what they see on their desk.
  const workTicket =
    kind === "work" && target.botId !== bot.id
      ? await createTicket(
          { prisma: deps.prisma },
          {
            spaceId: run.spaceId,
            userId: run.userId,
            botId: bot.id,
            ownerBotId: target.botId,
            title: summary,
            description: [
              details ?? "",
              `request_id: ${created.id}`,
              args.acceptance ? `acceptance: ${String(args.acceptance)}` : "",
            ]
              .filter(Boolean)
              .join("\n\n")
              .slice(0, 6000),
            priority: "normal",
          },
        ).catch((error) => {
          getLogger().error("work ticket failed", error);
          return { error: "failed" } as const;
        })
      : null;
  const ticketRef =
    workTicket && !("error" in workTicket) ? (workTicket.ticket.ref ?? workTicket.ticket.id) : null;

  const text = [
    `[request:${kind}] ${summary}`,
    contradictionNote,
    args.unknowns ? `unknowns: ${String(args.unknowns)}` : "",
    args.acceptance ? `acceptance: ${String(args.acceptance)}` : "",
    details ?? "",
    `request_id: ${created.id}`,
    ticketRef ? `ticket: ${ticketRef}` : "",
    `from: ${bot.name}`,
  ]
    .filter(Boolean)
    .join("\n");
  const sent = await messageBot(
    deps,
    { ...run, sourceMessageId: run.sourceMessageId },
    { id: bot.id, name: bot.name },
    {
      bot_id: target.botId,
      message: text,
      intent: "request",
      deliveryKey: effectKey,
    },
  );
  await recordAuditEvent({
    action: "work.requested",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: target.botId, label: target.name },
    runId: run.id,
    threadId: thread.id,
    metadata: {
      requestId: created.id,
      kind,
      depth,
      delivered: sent.ok,
      contradicted: contradicted?.id ?? null,
    },
  });
  return sent.ok
    ? { ok: true, requestId: created.id, delivered: true, to: target.name }
    : {
        ok: true,
        requestId: created.id,
        delivered: false,
        note: `Saved, but ${target.name} could not be woken: ${sent.error}`,
      };
}

/**
 * A team lead's one channel to the chief. It records the request durably and wakes the chief;
 * the lead never grants itself anything and never addresses another team directly.
 */
async function requestToChief(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const live = await deps.prisma.bot.findUnique({
    where: { id: bot.id },
    select: { isTeamLead: true, teamId: true },
  });
  if (!live) return call.finish({ error: "This bot no longer exists." });
  if (!live.isTeamLead || !live.teamId)
    return call.finish({ error: "Only a team lead can send a request to the chief." });

  const chief = await deps.prisma.bot.findFirst({
    where: { spaceId: run.spaceId, isChief: true, archivedAt: null },
    select: { id: true, name: true },
  });
  if (!chief) return call.finish({ error: "This space has no chief to receive the request." });

  const filed = await fileRequest(ctx, call, {
    botId: chief.id,
    name: chief.name,
    teamId: live.teamId,
  });
  if ("error" in filed) return call.finish(filed);
  return call.finish({ ...filed, chief: chief.name });
}

/**
 * The lead's report to the chief: one bundle, one row, one digest.
 *
 * A report is not a conversation. It says what the team finished and on what evidence, what it
 * did not finish and why, and what it needs next; the chief reads it instead of asking. The
 * digest is computed here, from the stored fields, so the row cannot be edited in place without
 * the digest disagreeing with it.
 *
 * Every finished item must carry evidence and every unfinished one must carry a reason. A report
 * that has neither items is refused: an empty bundle tells the chief nothing and still costs it
 * a turn.
 */
async function reportToChief(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const live = await deps.prisma.bot.findUnique({
    where: { id: bot.id },
    select: { isTeamLead: true, teamId: true, name: true },
  });
  if (!live) return call.finish({ error: "This bot no longer exists." });
  if (!live.isTeamLead || !live.teamId)
    return call.finish({
      error: "Only a team lead reports to the chief. Workers use request_to_lead.",
    });

  const chief = await deps.prisma.bot.findFirst({
    where: { spaceId: run.spaceId, isChief: true, archivedAt: null },
    select: { id: true, name: true },
  });
  if (!chief) return call.finish({ error: "This space has no chief to receive the report." });

  const goal = String(call.args.goal ?? "")
    .trim()
    .slice(0, 300);
  if (!goal) return call.finish({ error: "goal is required: what the team was asked to do." });

  const list = (value: unknown, limit: number) =>
    Array.isArray(value)
      ? value
          .map((item) =>
            String(item ?? "")
              .trim()
              .slice(0, limit),
          )
          .filter(Boolean)
      : [];
  const doneRaw = Array.isArray(call.args.done) ? call.args.done : [];
  const notDoneRaw = Array.isArray(call.args.not_done) ? call.args.not_done : [];
  const objects = (rows: unknown[]) =>
    rows
      .map((row) => (row && typeof row === "object" ? (row as Record<string, unknown>) : {}))
      .map((row) => ({
        what: String(row.what ?? "")
          .trim()
          .slice(0, 300),
        detail: String(row.evidence ?? row.why ?? "")
          .trim()
          .slice(0, 1000),
      }))
      .filter((row) => row.what);
  const done = objects(doneRaw);
  const notDone = objects(notDoneRaw);
  if (!done.length && !notDone.length)
    return call.finish({ error: "A report needs at least one done or not_done item." });
  const missingEvidence = done.filter((row) => !row.detail).map((row) => row.what);
  if (missingEvidence.length)
    return call.finish({
      error: `Every done item needs evidence: ${missingEvidence.join("; ")}`,
    });
  const missingReason = notDone.filter((row) => !row.detail).map((row) => row.what);
  if (missingReason.length)
    return call.finish({
      error: `Every not_done item needs a reason: ${missingReason.join("; ")}`,
    });

  const needs = list(call.args.needs, 300);
  const blockers = list(call.args.blockers, 300);
  const period = String(call.args.period ?? "")
    .trim()
    .slice(0, 80);

  const lines = [
    `الأمر: ${goal}`,
    period ? `الفترة: ${period}` : "",
    done.length
      ? `أُنجز:\n${done.map((row) => `- ${row.what} — الدليل: ${row.detail}`).join("\n")}`
      : "أُنجز: لا شيء",
    notDone.length
      ? `لم يُنجز:\n${notDone.map((row) => `- ${row.what} — السبب: ${row.detail}`).join("\n")}`
      : "",
    needs.length ? `الاحتياج: ${needs.join("؛ ")}` : "",
    blockers.length ? `العوائق: ${blockers.join("؛ ")}` : "",
  ].filter(Boolean);
  const details = lines.join("\n\n").slice(0, 4000);
  const evidence = done
    .map((row) => `${row.what}: ${row.detail}`)
    .join("\n")
    .slice(0, 4000);

  // The digest covers the stored bundle and who filed it, so a changed field shows up.
  const digest = `sha256:${createHash("sha256")
    .update(
      JSON.stringify({
        goal,
        done,
        notDone,
        needs,
        blockers,
        period,
        teamId: live.teamId,
        botId: bot.id,
        runId: run.id,
      }),
    )
    .digest("hex")}`;

  const filed = await fileRequest(
    ctx,
    call,
    { botId: chief.id, name: chief.name, teamId: live.teamId },
    "report",
    {
      summary: goal,
      details: `${details}\n\nالبصمة: ${digest}`,
      evidence,
      unknowns: [...blockers, ...needs].join("؛ "),
    },
  );
  if ("error" in filed) return call.finish(filed);
  await recordAuditEvent({
    action: "team.report.filed",
    actor: { type: "bot", id: bot.id, label: live.name },
    spaceId: run.spaceId,
    target: { type: "team", id: live.teamId },
    runId: run.id,
    threadId: ctx.thread.id,
    metadata: { digest, done: done.length, notDone: notDone.length },
  });
  return call.finish({
    ...filed,
    digest,
    chief: chief.name,
    done: done.length,
    not_done: notDone.length,
  });
}

/**
 * A worker's one channel to its own lead. It never reaches the chief directly: the lead
 * gathers it and forwards it, which is what keeps the chain ordered.
 */
async function requestToLead(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const live = await deps.prisma.bot.findUnique({
    where: { id: bot.id },
    select: { isChief: true, isTeamLead: true, teamId: true },
  });
  if (!live) return call.finish({ error: "This bot no longer exists." });
  if (live.isChief)
    return call.finish({ error: "The chief answers requests; it does not send one to a lead." });
  if (live.isTeamLead) return call.finish({ error: "You lead this team. Use request_to_chief." });
  if (!live.teamId) return call.finish({ error: "You are not in a team. Ask the chief for one." });

  const team = await deps.prisma.team.findFirst({
    where: { id: live.teamId, spaceId: run.spaceId, archivedAt: null },
    select: { id: true, leadBotId: true },
  });
  if (!team?.leadBotId) return call.finish({ error: "Your team has no lead yet. Ask the chief." });
  if (team.leadBotId === bot.id)
    return call.finish({ error: "You lead this team. Use request_to_chief." });

  const lead = await deps.prisma.bot.findUnique({
    where: { id: team.leadBotId },
    select: { id: true, name: true },
  });
  if (!lead) return call.finish({ error: "Your team's lead no longer exists." });

  return call.finish(
    await fileRequest(ctx, call, { botId: lead.id, name: lead.name, teamId: team.id }),
  );
}

/**
 * A lead sends work down to a worker in its own team; the chief sends work down to a lead.
 * The worker closes it with evidence, never with a claim.
 */
async function assignWork(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const { args } = call;
  const targetId = String(args.bot_id ?? "");
  if (!targetId) return call.finish({ error: "bot_id is required." });
  const target = await deps.prisma.bot.findFirst({
    where: { id: targetId, spaceId: run.spaceId, archivedAt: null },
    select: {
      id: true,
      name: true,
      isChief: true,
      isTeamLead: true,
      teamId: true,
      disabledBuiltinTools: true,
    },
  });
  if (!target) return call.finish({ error: "Unknown bot in this space." });
  if (target.isChief) return call.finish({ error: "The chief does not take assigned work." });

  if (bot.isChief) {
    if (!target.isTeamLead)
      return call.finish({ error: "The chief assigns work to a team lead, not a worker." });
  } else {
    const live = await deps.prisma.bot.findUnique({
      where: { id: bot.id },
      select: { isTeamLead: true, teamId: true },
    });
    if (!live?.isTeamLead || !live.teamId)
      return call.finish({ error: "Only a team lead or the chief assigns work." });
    if (target.teamId !== live.teamId || target.isTeamLead)
      return call.finish({ error: "You can only assign work to a worker in your own team." });
  }

  return call.finish(
    await fileRequest(
      ctx,
      call,
      { botId: target.id, name: target.name, teamId: target.teamId },
      "work",
    ),
  );
}

/** Only the addressee closes a request, and only with evidence that can be checked. */
async function closeRequest(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  const requestId = String(args.request_id ?? "");
  const evidence = String(args.evidence ?? "")
    .trim()
    .slice(0, 4000);
  const acceptanceCheck = String(args.acceptance_check ?? "")
    .trim()
    .slice(0, 2000);
  const unknowns = String(args.unknowns ?? "")
    .trim()
    .slice(0, 2000);
  if (!requestId) return call.finish({ error: "request_id is required." });
  // A closure is only as good as the artifact behind it. Reuse the ticket floor: the evidence
  // must name something another person can open (link, path, file, test, or commit), not just
  // be a few characters of reassurance.
  if (assessEvidence(evidence).verdict === "fail")
    return call.finish({ error: "Evidence is required: a link, file path, id, or test result." });
  // "Done" also has to say what is still uncertain; silence reads as certainty.
  if (!unknowns)
    return call.finish({
      error: "unknowns is required: say what is still uncertain, or write 'none' if nothing is.",
    });
  const existing = await deps.prisma.workRequest.findFirst({
    where: { id: requestId, spaceId: run.spaceId },
  });
  if (!existing) return call.finish({ error: "No request with that id in this space." });
  if (existing.toBotId !== bot.id)
    return call.finish({ error: "That request is not addressed to you." });
  if (existing.status === "done")
    return call.finish({ ok: true, duplicate: true, status: "done", evidence: existing.evidence });
  if (existing.status === "denied")
    return call.finish({ error: "A denied request cannot be closed as done." });
  // The sender wrote how both sides would know it is done. Closing against that sentence, not
  // against a general feeling, is what keeps "done" checkable by the person who asked.
  if (existing.acceptance && acceptanceCheck.length < 10)
    return call.finish({
      error:
        "This request states acceptance criteria; acceptance_check must say how the evidence meets each one.",
    });

  const resolution = [
    existing.acceptance ? `acceptance: ${acceptanceCheck}` : undefined,
    `unknowns: ${unknowns}`,
  ]
    .filter(Boolean)
    .join("\n");
  const updated = await deps.prisma.workRequest.update({
    where: { id: existing.id },
    data: { status: "done", evidence, resolution, closedAt: new Date() },
  });
  let delivered = false;
  const sender = await deps.prisma.bot.findUnique({
    where: { id: existing.requestedByBotId },
    select: { id: true, name: true, archivedAt: true },
  });
  if (sender && !sender.archivedAt) {
    const acceptanceLine = existing.acceptance ? `\nacceptance: ${acceptanceCheck}` : "";
    const sent = await messageBot(
      deps,
      { ...run, sourceMessageId: run.sourceMessageId },
      { id: bot.id, name: bot.name },
      {
        bot_id: sender.id,
        message: `[request done] ${existing.summary}\nevidence: ${evidence}${acceptanceLine}\nunknowns: ${unknowns}`,
        intent: "result",
        deliveryKey: `${effectKey}:closed`,
      },
    );
    delivered = sent.ok;
  }
  await recordAuditEvent({
    action: "work.closed",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: existing.requestedByBotId, label: existing.summary },
    runId: run.id,
    threadId: thread.id,
    metadata: { requestId: updated.id, delivered },
  });
  return call.finish({ ok: true, requestId: updated.id, status: "done", delivered });
}

/** Both directions of the chain, read from the same table. */
async function listTeamRequests(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const { args } = call;
  const direction = String(args.direction ?? "in");
  if (direction !== "in" && direction !== "out")
    return call.finish({ error: "direction must be in or out." });
  const status = String(args.status ?? "pending");
  if (!["pending", "approved", "denied", "done", "invalidated", "all"].includes(status))
    return call.finish({
      error: "status must be pending, approved, denied, done, invalidated, or all.",
    });

  const rows = await deps.prisma.workRequest.findMany({
    where: {
      spaceId: run.spaceId,
      ...(status === "all" ? {} : { status }),
      ...(direction === "in" ? { toBotId: bot.id } : { requestedByBotId: bot.id }),
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const botIds = [
    ...new Set(rows.flatMap((row) => [row.requestedByBotId, row.toBotId ?? ""]).filter(Boolean)),
  ];
  const teamIds = [...new Set(rows.map((row) => row.teamId).filter((id): id is string => !!id))];
  const [bots, teams] = await Promise.all([
    botIds.length
      ? deps.prisma.bot.findMany({
          where: { id: { in: botIds } },
          select: { id: true, name: true },
        })
      : [],
    teamIds.length
      ? deps.prisma.team.findMany({
          where: { id: { in: teamIds } },
          select: { id: true, name: true },
        })
      : [],
  ]);
  const botName = new Map(bots.map((row) => [row.id, row.name]));
  const teamName = new Map(teams.map((team) => [team.id, team.name]));
  return call.finish({
    requests: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      summary: row.summary,
      details: row.details,
      unknowns: row.unknowns,
      acceptance: row.acceptance,
      evidence: row.evidence,
      status: row.status,
      resolution: row.resolution,
      parentId: row.parentId,
      depth: row.depth,
      team: row.teamId ? (teamName.get(row.teamId) ?? null) : null,
      from: botName.get(row.requestedByBotId) ?? null,
      to: row.toBotId ? (botName.get(row.toBotId) ?? null) : null,
      createdAt: row.createdAt,
      resolvedAt: row.resolvedAt,
      closedAt: row.closedAt,
    })),
  });
}

/**
 * The receiver answers. A lead answers its workers; the chief answers its leads. Each row can
 * only be answered by the bot it was addressed to.
 */
async function resolveTeamRequest(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  const requestId = String(args.request_id ?? "");
  const status = String(args.status ?? "");
  if (status !== "approved" && status !== "denied")
    return call.finish({ error: "status must be approved or denied." });
  if (!requestId) return call.finish({ error: "request_id is required." });
  const existing = await deps.prisma.workRequest.findFirst({
    where: { id: requestId, spaceId: run.spaceId },
  });
  if (!existing) return call.finish({ error: "No request with that id in this space." });
  if (existing.toBotId !== bot.id)
    return call.finish({ error: "That request is not addressed to you." });
  if (existing.status !== "pending")
    return call.finish({ ok: true, duplicate: true, status: existing.status });

  const note = args.note ? String(args.note).trim().slice(0, 2000) : undefined;
  const updated = await deps.prisma.workRequest.update({
    where: { id: existing.id },
    data: { status, resolution: note ?? null, resolvedByBotId: bot.id, resolvedAt: new Date() },
  });
  let delivered = false;
  const sender = await deps.prisma.bot.findUnique({
    where: { id: existing.requestedByBotId },
    select: { id: true, name: true, archivedAt: true },
  });
  if (sender && !sender.archivedAt) {
    const sent = await messageBot(
      deps,
      { ...run, sourceMessageId: run.sourceMessageId },
      { id: bot.id, name: bot.name },
      {
        bot_id: sender.id,
        message: [`[request ${status}] ${existing.summary}`, note ?? ""].filter(Boolean).join("\n"),
        intent: "result",
        deliveryKey: `${effectKey}:reply`,
      },
    );
    delivered = sent.ok;
  }
  await recordAuditEvent({
    action: `work.${status}`,
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: existing.requestedByBotId, label: existing.summary },
    runId: run.id,
    threadId: thread.id,
    metadata: { requestId: updated.id, status, delivered },
  });
  return call.finish({ ok: true, requestId: updated.id, status, delivered });
}

/** The chief reads the queue; pending first is the default because that is the work. */
async function listChiefRequests(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const { args } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief can read team-lead requests." });
  const status = String(args.status ?? "pending");
  if (!["pending", "approved", "denied", "done", "invalidated", "all"].includes(status))
    return call.finish({
      error: "status must be pending, approved, denied, done, invalidated, or all.",
    });
  const rows = await deps.prisma.workRequest.findMany({
    where: {
      spaceId: run.spaceId,
      // Only what is addressed to the chief: a worker's request belongs to its lead.
      OR: [{ toBotId: bot.id }, { toBotId: null }],
      ...(status === "all" ? {} : { status }),
    },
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
      inputs: row.inputs,
      unknowns: row.unknowns,
      acceptance: row.acceptance,
      evidence: row.evidence,
      status: row.status,
      resolution: row.resolution,
      parentId: row.parentId,
      depth: row.depth,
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
  if (!bot.isChief) return call.finish({ error: "Only the chief can resolve team-lead requests." });
  const requestId = String(args.request_id ?? "");
  const status = String(args.status ?? "");
  if (status !== "approved" && status !== "denied")
    return call.finish({ error: "status must be approved or denied." });
  if (!requestId) return call.finish({ error: "request_id is required." });
  const existing = await deps.prisma.workRequest.findFirst({
    where: { id: requestId, spaceId: run.spaceId },
  });
  if (!existing) return call.finish({ error: "No request with that id in this space." });
  if (existing.toBotId && existing.toBotId !== bot.id)
    return call.finish({ error: "That request is not addressed to you." });
  if (existing.status !== "pending")
    return call.finish({ ok: true, duplicate: true, status: existing.status });
  const note = args.note ? String(args.note).trim().slice(0, 2000) : undefined;
  const updated = await deps.prisma.workRequest.update({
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

/** The request loop is never turned off: a worker that cannot ask cannot work. */
/**
 * Our change (0047): a team lead runs the team's cadence, so the tools that set its own daily
 * distribution of work stay on however its job list was written. Without them a lead can only
 * answer what arrives, and the members it never wakes look marginalised.
 */
const LEAD_CADENCE_TOOL_NAMES = [
  "schedule_create",
  "schedule_list",
  "create_child_routine",
] as const;
const cadenceTools: ReadonlySet<string> = new Set(LEAD_CADENCE_TOOL_NAMES);

const REQUEST_LOOP_TOOL_NAMES = [
  "request_to_lead",
  "list_team_requests",
  "close_request",
  "read_team_charter",
  "ask_user",
] as const;

/**
 * Our change (0047): the chief equips a bot it already has.
 *
 * A worker hired with an empty tool list was born unable to read, write, or run anything, and the
 * only way back was to hire the same role again — which left two bots with one job, one of them
 * useless. The chief holds the information and hands it on, so it also hands on the tools: this
 * sets exactly which built-in tools a bot may use, keeping the request loop so it can still report.
 */
async function setBotTools(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief equips a bot with tools." });

  const botId = String(args.bot_id ?? "");
  if (!botId) return call.finish({ error: "bot_id is required." });
  if (botId === bot.id) return call.finish({ error: "The chief cannot rewrite its own tools." });

  const target = await deps.prisma.bot.findFirst({
    where: { id: botId, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
    select: { id: true, name: true, isChief: true, isTeamLead: true, teamId: true },
  });
  if (!target) return call.finish({ error: "Unknown active bot in this space." });
  if (target.isChief) return call.finish({ error: "The chief cannot equip another chief." });
  if (!target.teamId)
    return call.finish({ error: "Put the bot in a team first: tools belong to a job in a team." });

  const known = new Set<string>(BUILTIN_TOOL_NAMES);
  const requested = Array.isArray(args.tools) ? args.tools.map((tool) => String(tool).trim()) : [];
  const unknown = requested.filter((tool) => !known.has(tool));
  if (unknown.length > 0)
    return call.finish({
      error: `Unknown tools: ${unknown.join(", ")}. Name tools the runtime offers.`,
    });
  const allowed = new Set([
    ...requested,
    ...REQUEST_LOOP_TOOL_NAMES,
    ...(target.isTeamLead ? LEAD_CADENCE_TOOL_NAMES : []),
  ]);
  const disabledBuiltinTools = BUILTIN_TOOL_NAMES.filter((tool) => !allowed.has(tool));

  await deps.prisma.bot.update({ where: { id: target.id }, data: { disabledBuiltinTools } });
  await recordAuditEvent({
    action: "bot.tools.set",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: target.id, label: target.name },
    runId: run.id,
    threadId: thread.id,
    metadata: {
      tools: [...allowed].join(","),
      reason: String(args.reason ?? "").slice(0, 500),
      disabledCount: disabledBuiltinTools.length,
    },
  });
  return call.finish({
    ok: true,
    bot: { id: target.id, name: target.name },
    tools: [...allowed],
    off: disabledBuiltinTools.length,
  });
}

/**
 * Our change (0047): reading a new site is the team's call, ratified by the chief.
 *
 * Every worker that opened a link paused on an owner card, so a research team could not read a
 * single page without the owner standing behind it. The rule the owner set is: the team decides
 * what it needs to read, the chief approves it once, and the answer is a standing allow for that
 * site in this space. The owner can see and remove it in the approval settings.
 */
async function allowSite(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, name } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief approves reading a new site." });

  const raw = String(args.site ?? args.url ?? "").trim();
  const site = urlSite(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!site) return call.finish({ error: "Name the site as a host, for example example.com." });
  const reason = String(args.reason ?? "").trim();
  if (reason.length < 10)
    return call.finish({ error: "Say why the team needs this site, in at least 10 characters." });

  const saved = await deps.prisma.$transaction((tx) =>
    saveApprovalRule(
      tx as never,
      { userId: run.userId, spaceId: run.spaceId },
      { effect: "always_allow", matchKind: "site", matchValue: site },
    ),
  );
  await recordAuditEvent({
    action: "site.allowed",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "site", id: site, label: site },
    runId: run.id,
    threadId: thread.id,
    metadata: { ruleId: saved.id, site, reason: reason.slice(0, 500), tool: name },
  });
  return call.finish({
    ok: true,
    site,
    rule: saved.effect,
    note: "Reading this site no longer asks.",
  });
}

/**
 * A standing owner grant. The gate forces every call through an explicit approval card, so by the
 * time this handler runs the owner has seen the exact action, bot and reason. The chief can ask, never
 * decide.
 */
async function grantAction(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args, effectKey } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief can ask for a grant." });

  const action = String(args.action ?? "");
  if (!isReservedActionKey(action)) return call.finish({ error: "Unknown reserved action." });
  // Our change (0047): the chief authorizes its own company, so a lead's request for a permission
  // ends with the chief rather than with the owner. Money is the exception — it leaves the owner's
  // account and cannot be undone, so it still needs the owner's own approval.
  const ownerOnly = action === "money";
  // Our change (0047): money is the owner's. An exemption that lets the chief act without a card
  // must not reach it, so the check reads the approval the call came in on, not only the reviewer's.
  if (ownerOnly && call.nextApprovedTool !== "grant_action")
    return call.finish({
      error: "Spending money needs the owner's own approval, not the chief's.",
    });
  const botId = String(args.bot_id ?? "");
  if (!botId) return call.finish({ error: "bot_id is required." });
  const reason = String(args.reason ?? "").trim();
  if (reason.length < 10)
    return call.finish({
      error: "Say why the owner should grant this, in at least 10 characters.",
    });

  const target = await deps.prisma.bot.findFirst({
    where: { id: botId, spaceId: run.spaceId, archivedAt: null },
    select: { id: true, name: true },
  });
  if (!target) return call.finish({ error: "Unknown active bot in this space." });

  const now = new Date();
  // A permission the chief authorizes is a job's standing right, so it runs for the month and is
  // renewed; an owner grant is a single decision and stays short. Both cap at 30 days.
  const expiresAt = args.expires_at
    ? new Date(String(args.expires_at))
    : new Date(now.getTime() + (ownerOnly ? 1 : 30) * 24 * 60 * 60 * 1000);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt <= now)
    return call.finish({ error: "expires_at must be a future ISO timestamp." });
  if (expiresAt.getTime() > now.getTime() + 30 * 24 * 60 * 60 * 1000)
    return call.finish({ error: "A grant may last at most 30 days." });

  const dedupeKey = `grant-action:${effectKey}`;
  const duplicate = await deps.prisma.grant.findUnique({ where: { dedupeKey } });
  if (duplicate)
    return call.finish({
      ok: true,
      duplicate: true,
      grantId: duplicate.id,
      action: duplicate.action,
      bot: target.name,
    });

  const created = await deps.prisma.grant.create({
    data: {
      spaceId: run.spaceId,
      action,
      scope: args.scope ? String(args.scope).trim().slice(0, 1000) : null,
      source: ownerOnly ? "owner" : "chief",
      grantedByUserId: run.userId,
      grantedByBotId: bot.id,
      granteeBotId: target.id,
      reason: reason.slice(0, 1000),
      expiresAt,
      dedupeKey,
    },
  });
  await recordAuditEvent({
    action: ownerOnly ? "grant.owner_created" : "grant.chief_created",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "bot", id: target.id, label: target.name },
    runId: run.id,
    threadId: thread.id,
    metadata: {
      grantId: created.id,
      action,
      source: ownerOnly ? "owner" : "chief",
      expiresAt: expiresAt.toISOString(),
    },
  });
  return call.finish({
    ok: true,
    grantId: created.id,
    action,
    bot: target.name,
    expiresAt: expiresAt.toISOString(),
  });
}

/** A team is permanent only if its purpose survives a turn. The chief owns that purpose. */
async function setTeamCharter(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief can set a team charter." });
  const teamId = String(args.team_id ?? "");
  const charter = String(args.charter ?? "").trim();
  if (!teamId) return call.finish({ error: "team_id is required." });
  if (charter.length < 40)
    return call.finish({
      error: "A charter must state purpose, boundaries and evidence in at least 40 characters.",
    });
  const team = await deps.prisma.team.findFirst({
    where: { id: teamId, spaceId: run.spaceId, archivedAt: null },
    select: { id: true, name: true },
  });
  if (!team) return call.finish({ error: "Unknown active team in this space." });
  const updated = await deps.prisma.team.update({
    where: { id: team.id },
    data: { charter: charter.slice(0, 6000) },
    select: { id: true, name: true, charter: true },
  });
  await recordAuditEvent({
    action: "team.charter.set",
    actor: { type: "bot", id: bot.id, label: bot.name },
    spaceId: run.spaceId,
    target: { type: "team", id: team.id, label: team.name },
    runId: run.id,
    threadId: thread.id,
    metadata: { length: updated.charter?.length ?? 0 },
  });
  return call.finish({
    ok: true,
    teamId: updated.id,
    team: updated.name,
    charter: updated.charter,
  });
}

async function readTeamCharter(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const { args } = call;
  const live = await deps.prisma.bot.findUnique({
    where: { id: bot.id },
    select: { teamId: true },
  });
  const teamId = String(args.team_id ?? live?.teamId ?? "");
  if (!teamId)
    return call.finish({ error: "You are not in a team. Give a team_id or join one first." });
  const team = await deps.prisma.team.findFirst({
    where: { id: teamId, spaceId: run.spaceId, archivedAt: null },
    select: { id: true, name: true, charter: true },
  });
  if (!team) return call.finish({ error: "Unknown active team in this space." });
  return call.finish({
    ok: true,
    teamId: team.id,
    team: team.name,
    charter: team.charter ?? null,
    note: team.charter ? undefined : "This team has no charter yet. Ask the chief to set one.",
  });
}

export const hireTools: ToolHandlers = {
  request_hire: requestHire,
  import_team: importTeam,
  approve_hire: approveHire,
  create_team: createTeam,
  assign_bot_to_team: assignBotToTeam,
  request_to_chief: requestToChief,
  report_to_chief: reportToChief,
  request_to_lead: requestToLead,
  assign_work: assignWork,
  list_chief_requests: listChiefRequests,
  list_team_requests: listTeamRequests,
  resolve_chief_request: resolveChiefRequest,
  resolve_team_request: resolveTeamRequest,
  close_request: closeRequest,
  grant_action: grantAction,
  set_bot_tools: setBotTools,
  allow_site: allowSite,
  set_team_charter: setTeamCharter,
  read_team_charter: readTeamCharter,
};
