import type { Actor } from "@rakazo/contracts";
import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import { createRepos, recordAuditEvent } from "@rakazo/db";
import { switchBotComputer } from "../../computers/bot-computer-switch.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

/**
 * Our change (0029): the chief is the only grantor of computer access, and may grant before
 * anyone asks. Tools, models and instructions are already granted by update_bot and the
 * set_child_* tools; this closes the one capability that had no chief-only path.
 *
 * The switch itself reuses the owner's safe path: it refuses a working bot, saves and stops a
 * dedicated computer before leaving it, and keeps quota checks in one place.
 */
async function setComputerAccess(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args } = call;
  if (!bot.isChief) return call.finish({ error: "Only the chief can grant computer access." });
  const botId = String(args.bot_id ?? "");
  const mode = String(args.mode ?? "");
  if (mode !== "team" && mode !== "dedicated")
    return call.finish({ error: "mode must be team or dedicated." });
  if (!botId) return call.finish({ error: "bot_id is required." });

  const target = await deps.prisma.bot.findFirst({
    where: { id: botId, spaceId: run.spaceId, archivedAt: null },
    select: { id: true, name: true, userId: true, computer: { select: { id: true, scope: true } } },
  });
  if (!target) return call.finish({ error: "No active bot with that id in this space." });
  const previous = target.computer?.scope ?? "unknown";
  if (previous === mode)
    return call.finish({
      ok: true,
      unchanged: true,
      bot: target.name,
      mode,
      computerId: target.computer?.id,
    });

  const actor: Actor = {
    userId: target.userId,
    spaceId: run.spaceId,
    email: "",
    isDeploymentOwner: false,
  };
  try {
    const result = await switchBotComputer(
      { ...deps, repos: createRepos(deps.prisma) },
      actor,
      target.id,
      mode,
    );
    await recordAuditEvent({
      action: "chief.computer.granted",
      actor: { type: "bot", id: bot.id, label: bot.name },
      spaceId: run.spaceId,
      target: { type: "bot", id: target.id, label: target.name },
      runId: run.id,
      threadId: thread.id,
      metadata: { previous, mode, switched: result.switched },
    });
    return call.finish({
      ok: true,
      bot: target.name,
      botId: target.id,
      mode,
      computerId: target.computer?.id,
      note: "Files saved on a dedicated computer stay with that computer; a fresh home starts on the new one.",
    });
  } catch (error) {
    return call.finish({
      error: error instanceof Error ? error.message : "Computer switch failed.",
    });
  }
}

/** Nothing about a bot is hidden from the chief, including another bot's tools. */
async function listBotCapabilities(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const { args } = call;
  if (!bot.isChief)
    return call.finish({ error: "Only the chief can inspect every bot's capabilities." });
  const botId = args.bot_id ? String(args.bot_id) : undefined;
  const rows = await deps.prisma.bot.findMany({
    where: { spaceId: run.spaceId, archivedAt: null, ...(botId ? { id: botId } : {}) },
    select: {
      id: true,
      name: true,
      isChief: true,
      isTeamLead: true,
      teamId: true,
      modelProvider: true,
      modelId: true,
      disabledBuiltinTools: true,
      instructions: true,
      computer: { select: { id: true, scope: true } },
    },
  });
  const allTools = new Set(BUILTIN_TOOL_NAMES);
  return call.finish({
    bots: rows.map((row) => {
      const off = new Set(row.disabledBuiltinTools);
      return {
        id: row.id,
        name: row.name,
        role: row.isChief ? "chief" : row.isTeamLead ? "teamLead" : "worker",
        teamId: row.teamId,
        computer: row.computer?.scope ?? "unknown",
        computerId: row.computer?.id ?? null,
        model: row.modelId ? `${row.modelProvider ?? ""}:${row.modelId}` : "space default",
        instructionLength: row.instructions.length,
        disabledTools: row.disabledBuiltinTools,
        enabledTools: [...allTools].filter((name) => !off.has(name)),
      };
    }),
  });
}

export const chiefComputerTools: ToolHandlers = {
  set_computer_access: setComputerAccess,
  list_bot_capabilities: listBotCapabilities,
};
