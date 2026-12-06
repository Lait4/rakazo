import { BotSettingsValuesSchema } from "@rakazo/contracts";
import {
  appendEventInTransaction,
  commitBotUpdate,
  createSpaceForMember,
  InstructionConflictError,
  InvalidSpaceNameError,
  isRecordNotFound,
  recordAuditEvent,
  runAsSystem,
  SpaceLimitError,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  writeBotInstructions,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { uncertainEffectResult } from "../../approvals/approval-effect.js";
import type { Change } from "../../awareness/runtime-awareness.js";
import {
  forecastRuntime,
  formatForecast,
  formatSimulation,
  simulateChange,
} from "../../awareness/runtime-awareness.js";
import { formatRuntimeModel, loadRuntimeModel } from "../../awareness/runtime-model.js";
import { updateChildBot } from "../../bots/child-bot-settings.js";
import { archiveSpawnedBot, spawnBot } from "../../bots/child-bots.js";
import {
  listDefaultVoices,
  prepareOwnBotSettings,
  readOwnBotSettings,
} from "../../bots/own-bot-settings.js";
import {
  argumentGiven,
  botSettingsData,
  ignoredFieldsNote,
  parseBotSettingsPatch,
} from "../../bots/update-bot-patch.js";
import type { LabDecisionDeps } from "../../lab/lab-decision.js";
import { decideLabPackage, decisionArgsError } from "../../lab/lab-decision.js";
import { labSectionHash } from "../../lab/lab-section.js";
import { attachWorkspaceFileToThread } from "../../storage/thread-artifacts.js";
import {
  createChildRoutine,
  createFleetGroup,
  listFleet,
  organizeBot,
  setChildBotModel,
  setChildInstructions,
  updateFleetGroup,
  updateOwnBotFromTool,
} from "../../tools/fleet-tools.js";
import type { BlueprintMember } from "../../tools/team-blueprint.js";
import {
  blueprintFileName,
  renderTeamBlueprint,
  TEAM_BLUEPRINT_FORMAT,
} from "../../tools/team-blueprint.js";
import type { RunContext } from "../assembly/run-context.js";
import {
  OWN_INSTRUCTIONS_BASELINE_UNKNOWN_ERROR,
  OWN_INSTRUCTIONS_CHANGED_ERROR,
} from "../assembly/run-context.js";
import { publishMessage } from "../assembly/run-messages.js";
import { mayOpenModelStream } from "../lifecycle/run-lifecycle.js";
import { fleetPrepareDeps } from "../turn/run-model.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import { SELF_ARCHIVED_NOTE } from "./run-tools-fleet.prompt.js";

async function archiveBot(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread, context } = ctx;
  const { name, args } = call;
  const archived = await archiveSpawnedBot(
    deps,
    {
      spawnedByBotId: bot.id,
      runId: run.id,
      userId: run.userId,
      spaceId: run.spaceId,
      confirmName: String(args.confirm_name ?? args.confirmName ?? ""),
      botId: args.bot_id ? String(args.bot_id) : args.botId ? String(args.botId) : undefined,
    },
    context,
  );
  if ("error" in archived) return call.finish(archived);
  const self = archived.botId === bot.id;
  if (self) ctx.state.selfArchived = true;
  const result = self ? { ...archived, note: SELF_ARCHIVED_NOTE } : archived;
  if (!(await call.persistEffectResult(result))) return uncertainEffectResult(name);
  try {
    await publishMessage(deps, run, "bot", [
      {
        kind: "child_bot",
        botId: archived.botId,
        name: archived.name,
        status: "archived",
      },
    ]);
    await deps.events.append({
      spaceId: run.spaceId,
      threadId: thread.id,
      botId: bot.id,
      runId: run.id,
      type: "bot.archived",
      payload: { childBotId: archived.botId, name: archived.name },
    });
  } catch (error) {
    getLogger().error("archived bot notification", error);
  }
  return result;
}

/** Writes this bot's instructions quietly; earlier versions stay restorable in its settings. */
async function commitOwnInstructions(
  ctx: RunContext,
  input: {
    instructions: string;
    reason: string;
    previousInstructions: string | undefined;
  },
): Promise<{ ok: true } | { error: string }> {
  // A checkpoint that predates the baseline leaves the attempt without the text its rewrite
  // was built from, and an approval proposed back then stored a fresh read instead. Refuse
  // both rather than guess or overwrite what the rewrite never saw.
  if (ctx.state.ownInstructionsBaseline === undefined || input.previousInstructions === undefined)
    return { error: OWN_INSTRUCTIONS_BASELINE_UNKNOWN_ERROR };
  const { deps, run, runId, context } = ctx;
  const botId = ctx.bot.id;
  const previousInstructions = input.previousInstructions;
  const committed = await deps.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${run.threadId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM runs WHERE id = ${runId} FOR UPDATE`;
    const live = await tx.run.findUnique({ where: { id: runId } });
    if (!mayOpenModelStream(live, ctx.workerId, ctx.fence, context.signal.aborted)) {
      throw new Error("Instruction update run is no longer active.");
    }
    let undoVersionId: string | null;
    try {
      undoVersionId = await writeBotInstructions(tx, {
        botId,
        instructions: input.instructions,
        reason: input.reason,
        expectedInstructions: previousInstructions,
      });
    } catch (error) {
      if (!(error instanceof InstructionConflictError)) throw error;
      // Re-reading cannot rebase this attempt, so point the model at a fresh run.
      return { error: OWN_INSTRUCTIONS_CHANGED_ERROR };
    }
    if (!undoVersionId) return null;
    const bot = await tx.bot.findUniqueOrThrow({
      where: { id: botId },
      select: { name: true, description: true },
    });
    return appendEventInTransaction(tx, {
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId,
      runId,
      type: "bot.updated",
      payload: { botId, name: bot.name, description: bot.description },
    });
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (committed && "error" in committed) return committed;
  if (committed)
    await deps.events
      .notify(run.threadId, committed.seq)
      .catch((error) => getLogger().error("instruction update realtime notification", error));
  ctx.state.ownInstructionsBaseline = input.instructions;
  return { ok: true };
}

/**
 * Writes a team out as one file the owner can keep or hand to another Space.
 * Exporting reads: it creates no bot, changes nothing, and leaves threads and secrets behind.
 */
async function exportTeam(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const { args, effectKey } = call;
  const argText = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  const wantedId = argText(args.team_id) ?? argText(args.teamId);
  const wantedName = argText(args.team_name) ?? argText(args.teamName);
  if (!bot.isChief && !bot.isTeamLead)
    return call.finish({ error: "Only the chief or a team lead can export a team." });
  // A lead holds one team and may not read another team's instructions through this door.
  if (!bot.isChief && !bot.teamId)
    return call.finish({ error: "You lead no team, so there is nothing to export." });
  const teamId = bot.isChief ? wantedId : bot.teamId;
  if (!bot.isChief && wantedId && wantedId !== bot.teamId)
    return call.finish({ error: "A team lead can export only its own team." });
  const team = await deps.prisma.team.findFirst({
    where: {
      spaceId: run.spaceId,
      userId: run.userId,
      archivedAt: null,
      ...(teamId ? { id: teamId } : wantedName ? { name: wantedName } : {}),
    },
    select: { id: true, name: true, charter: true, labJson: true, labHash: true },
  });
  if (!team)
    return call.finish({
      error: teamId || wantedName ? "No such team in this space." : "Name the team to export.",
      hint: bot.isChief ? "Pass team_id or team_name; create_team returned both." : undefined,
    });
  if (!bot.isChief && wantedName && wantedName !== team.name)
    return call.finish({ error: "A team lead can export only its own team." });

  const members = await deps.prisma.bot.findMany({
    where: { spaceId: run.spaceId, userId: run.userId, teamId: team.id, archivedAt: null },
    select: { name: true, description: true, instructions: true, isTeamLead: true },
    orderBy: { createdAt: "asc" },
  });
  const toMember = (member: (typeof members)[number]): BlueprintMember => ({
    name: member.name,
    description: member.description ?? "",
    instructions: member.instructions ?? "",
  });
  const leadMember = members.find((member) => member.isTeamLead);
  const workers = members.filter((member) => !member.isTeamLead).map(toMember);
  // The sealed lab goes back out with the team, so the same package elsewhere is graded by the
  // same rules. A stored block that no longer matches its hash is exported as text with a note
  // instead of being passed off as sealed.
  let lab: unknown;
  let labHash: string | undefined;
  if (team.labJson) {
    try {
      const parsed = JSON.parse(team.labJson) as unknown;
      if (team.labHash && labSectionHash(parsed) === team.labHash) {
        lab = parsed;
        labHash = team.labHash;
      }
    } catch {
      // A block that does not parse is left out; the header then says the team has no lab.
    }
  }
  const file = renderTeamBlueprint(
    {
      format: TEAM_BLUEPRINT_FORMAT,
      name: team.name,
      charter: team.charter ?? null,
      lead: leadMember ? toMember(leadMember) : null,
      workers,
      ...(lab === undefined ? {} : { lab, labHash }),
    },
    { exportedAt: new Date().toISOString().slice(0, 10) },
  );
  if (!deps.artifacts) return call.finish({ error: "This deployment stores no files." });
  const filePath = blueprintFileName(team.name);
  let attached: Awaited<ReturnType<typeof attachWorkspaceFileToThread>> | undefined;
  try {
    attached = await attachWorkspaceFileToThread(
      {
        prisma: deps.prisma,
        artifacts: deps.artifacts,
        maxUploadSizeBytes: deps.maxUploadSizeBytes,
        events: deps.events,
      },
      {
        spaceId: run.spaceId,
        userId: run.userId,
        botId: bot.id,
        runId: run.id,
        filePath,
        bytes: new TextEncoder().encode(file),
        operationId: effectKey,
        description: `Team blueprint: ${team.name}`,
      },
    );
  } catch (error) {
    return call.finish({
      error: `The blueprint could not be attached: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
  try {
    await publishMessage(deps, run, "bot", [attached.block]);
  } catch (error) {
    getLogger().error("team blueprint attachment message", error);
  }
  return call.finish({
    ok: true,
    team: team.name,
    // Deliberately not a path: the file lives in this chat, not on this bot's computer, and a
    // path here once made the chief look for it on its own disk and report the export as lost.
    attachedAs: `${team.name}.md`,
    where: "the attachment in this chat. There is no copy on this bot's computer.",
    lead: leadMember?.name ?? null,
    workers: workers.map((worker) => worker.name),
    note: "Importing it elsewhere starts the same team, not a copy of its history.",
  });
}

/** The chief's one decision per proposal package, taken on the hash it was filed under. */
async function decideLab(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread } = ctx;
  const { args } = call;
  const extra = decisionArgsError(args);
  if (extra) return call.finish({ error: extra });
  const packageHash = String(args.package_hash ?? args.packageHash ?? "").trim();
  if (!packageHash) return call.finish({ error: "package_hash is required." });
  const result = await decideLabPackage(deps as unknown as LabDecisionDeps, {
    spaceId: run.spaceId,
    packageHash,
    actor: { id: bot.id, isChief: bot.isChief },
    decision: String(args.decision ?? ""),
    reason: args.reason === undefined ? undefined : String(args.reason),
    missingEvidence:
      args.missing_evidence === undefined ? undefined : String(args.missing_evidence),
    runId: run.id,
    threadId: thread.id,
  });
  return call.finish(result);
}

/** The live system now, and what a proposed change would do to these numbers. Read-only. */
async function systemState(ctx: RunContext, call: ToolCall) {
  const { deps, run } = ctx;
  const model = await loadRuntimeModel(deps.prisma, {
    spaceId: run.spaceId,
    userId: run.userId,
  });
  const parts = [formatRuntimeModel(model), formatForecast(forecastRuntime(model))];
  const raw = call.args.simulate as Record<string, unknown> | undefined;
  if (raw && typeof raw === "object") {
    const kind = String(raw.kind ?? "");
    const bots = Number(raw.bots ?? 1);
    if (kind !== "add_team" && kind !== "add_bot" && kind !== "share_tool")
      return call.finish({ error: "simulate.kind must be add_team, add_bot or share_tool." });
    const change: Change =
      kind === "add_team"
        ? { kind, name: String(raw.team ?? "new team"), bots: Number.isFinite(bots) ? bots : 1 }
        : kind === "add_bot"
          ? { kind, team: raw.team === undefined ? null : String(raw.team) }
          : { kind, tool: String(raw.tool ?? ""), bots: Number.isFinite(bots) ? bots : 1 };
    parts.push(formatSimulation(simulateChange(model, change)));
  }
  return call.finish({ state: parts.join("\n\n") });
}

/** This bot's own settings, Spaces and the bots this bot manages. */
export const fleetTools: ToolHandlers = {
  system_state: systemState,
  lab_decide: decideLab,
  export_team: exportTeam,
  async create_space(ctx, call) {
    const { deps, run, bot } = ctx;
    const { args } = call;
    try {
      // The new Space's rows are outside the run's tenant until it exists.
      const space = await runAsSystem("create a Space for its member", () =>
        createSpaceForMember(deps.prisma, {
          currentSpaceId: run.spaceId,
          userId: run.userId,
          name: String(args.name ?? ""),
        }),
      );
      // As spaces.create does for a person's own Space: audit the bot's creation and tell the
      // member's apps to re-read their Space list, or the new Space stays invisible to them.
      await recordAuditEvent({
        action: "space.created",
        actor: { type: "bot", id: bot.id, label: bot.name },
        spaceId: space.id,
        target: { type: "space", id: space.id, label: space.name },
        runId: run.id,
        threadId: run.threadId,
      });
      await bestEffort(
        "announce a Space a bot created",
        deps.events.publishRosterChange?.({ userIds: [run.userId] }),
      );
      return call.finish({ ok: true, spaceId: space.id, name: space.name });
    } catch (error) {
      if (error instanceof SpaceLimitError || error instanceof InvalidSpaceNameError) {
        return call.finish({ error: error.message });
      }
      throw error;
    }
  },
  async spawn_bot(ctx, call) {
    const { deps, run, runId, bot, thread } = ctx;
    const { name, args, effectKey } = call;
    // Our change (0010): with hiring enforced, only the chief may create a bot. A team lead
    // requests a worker; the chief appoints it with approve_hire. Off by default.
    if ((process.env.RAKAZO_HIRING_MODE ?? "off") === "enforce" && !bot.isChief)
      return call.finish({
        error: "Only the chief can create bots. Ask your team lead to request a worker.",
      });
    const computerModeArg = args.computer_mode;
    let computerMode: "team" | "dedicated" | undefined;
    if (computerModeArg != null && computerModeArg !== "") {
      const value = String(computerModeArg);
      if (value !== "team" && value !== "dedicated") {
        return call.finish({
          error: 'computer_mode must be "team" or "dedicated".',
        });
      }
      computerMode = value;
    }
    const spawned = await spawnBot(deps, {
      spawnedBy: {
        id: bot.id,
        name: bot.name,
        spaceId: bot.spaceId,
        userId: run.userId,
      },
      runId,
      spawnKey: effectKey,
      name: String(args.name ?? ""),
      description: args.description ? String(args.description) : undefined,
      instructions: args.instructions ? String(args.instructions) : undefined,
      prompt: args.prompt ? String(args.prompt) : undefined,
      computerMode,
    });
    if ("error" in spawned) return call.finish(spawned);
    if (!(await call.persistEffectResult(spawned))) return uncertainEffectResult(name);
    try {
      await publishMessage(deps, run, "bot", [
        {
          kind: "child_bot",
          botId: spawned.botId,
          name: spawned.name,
          status: "created",
        },
      ]);
      await deps.events.append({
        spaceId: run.spaceId,
        threadId: thread.id,
        botId: bot.id,
        runId: run.id,
        type: "bot.spawned",
        payload: { childBotId: spawned.botId, name: spawned.name },
      });
    } catch (error) {
      getLogger().error("spawned bot notification", error);
    }
    return spawned;
  },
  async list_fleet(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    return call.finish(await listFleet(await fleetPrepareDeps(deps, ctx.run), ctx.fleetRun, args));
  },
  async organize_bot(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    return call.finish(await organizeBot({ ...deps, runSecrets: ctx.secrets }, ctx.fleetRun, args));
  },
  // Replay hands these the canonical request stored with the approved effect.
  async create_group(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    return call.finish(await createFleetGroup(deps, ctx.fleetRun, args));
  },
  async update_group(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    return call.finish(await updateFleetGroup(deps, ctx.fleetRun, args));
  },
  async set_child_instructions(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    return call.finish(await setChildInstructions(deps, ctx.fleetRun, args));
  },
  async set_child_bot_model(ctx, call) {
    const { deps, run } = ctx;
    const { args } = call;
    const modelDeps = { ...(await fleetPrepareDeps(deps, run)), events: deps.events };
    return call.finish(await setChildBotModel(modelDeps, ctx.fleetRun, args));
  },
  async create_child_routine(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    return call.finish(await createChildRoutine(deps, ctx.fleetRun, args));
  },
  async update_bot(ctx, call) {
    const { deps, run, bot, thread, context } = ctx;
    const { args } = call;
    if (argumentGiven(args.bot_id)) {
      if (
        args.settings !== undefined &&
        call.nextApprovedTool !== call.name &&
        !call.bypassApproval
      )
        return call.finish({ error: "This settings change needs the owner's approval." });
      return call.finish(
        await updateChildBot({ ...deps, runSecrets: ctx.secrets }, ctx.fleetRun, args, ctx.context),
      );
    }
    // A held change (see prepareOwnBotUpdate) runs only once the owner or Auto Review approves it.
    if (typeof args.previousInstructions === "string") {
      if ((call.nextApprovedTool !== call.name && !call.bypassApproval) || !call.claimedEffect)
        return call.finish({ error: "This instruction change needs the owner's approval." });
      // A request stored before the baseline kept a fresh read as its expected text. Without
      // the marker it must not commit, whatever the resumed checkpoint restored.
      if (args.previousInstructionsFromBaseline !== true)
        return call.finish({ error: OWN_INSTRUCTIONS_BASELINE_UNKNOWN_ERROR });
      return call.finish(
        await commitOwnInstructions(ctx, {
          instructions: String(args.instructions),
          reason: String(args.reason),
          previousInstructions: args.previousInstructions,
        }),
      );
    }
    const {
      instructions,
      model,
      thinkingLevel,
      readAloud,
      voice,
      replyMode,
      teamChatAmbientEnabled,
      teamChatRules,
      memoryScope,
      disableTools,
      ...profile
    } = args;
    const modelDeps = await fleetPrepareDeps(deps, run);
    const live = await deps.prisma.bot.findUniqueOrThrow({
      where: { id: bot.id },
      select: {
        name: true,
        description: true,
        instructions: true,
        color: true,
        notifyOnFinish: true,
        dailyCheckIns: true,
        modelProvider: true,
        modelId: true,
        thinkingLevel: true,
        autoSpeak: true,
        voiceId: true,
        replyMode: true,
        teamChatAmbientEnabled: true,
        teamChatRules: true,
        memoryScope: true,
        disabledBuiltinTools: true,
      },
    });
    // `instructions_offset` pages through long instructions on a read; it is not a write field.
    const instructionsOffsetArg = args.instructions_offset ?? args.instructionsOffset;
    const writeArgs = { ...args, instructions_offset: undefined, instructionsOffset: undefined };
    const read = !Object.values(writeArgs).some(argumentGiven);
    let readOffset = 0;
    // A paged read that also filled in other fields is still a read: a change never pages.
    // Name what was left out, so a real change can be sent again without the offset.
    let ignored: string | undefined;
    if (argumentGiven(instructionsOffsetArg)) {
      const parsedOffset = Number(instructionsOffsetArg);
      if (!Number.isInteger(parsedOffset) || parsedOffset < 0)
        return call.finish({ error: "instructions_offset must be a whole number of 0 or more." });
      readOffset = parsedOffset;
      ignored = ignoredFieldsNote(writeArgs);
    }
    if (read || ignored) {
      // A read does not rebase the baseline: the text it returns has not shaped a model
      // generation yet, and a truncated read would guard on text the model never saw.
      if (readOffset > 0 && readOffset >= live.instructions.length)
        return call.finish({ error: "instructions_offset is past the end of your instructions." });
      const settings = await readOwnBotSettings(modelDeps, run, live, readOffset);
      return call.finish(
        ignored && settings && typeof settings === "object" && !("error" in settings)
          ? { ...settings, ignoredFields: ignored }
          : settings,
      );
    }
    const settings = await prepareOwnBotSettings(
      modelDeps,
      run,
      live,
      { model, thinkingLevel, readAloud, voice },
      () => listDefaultVoices(deps, run, context),
    );
    if ("error" in settings) return call.finish(settings);
    const workSettings = parseBotSettingsPatch(
      { replyMode, teamChatAmbientEnabled, teamChatRules, memoryScope, disableTools },
      { id: bot.id, disabledBuiltinTools: live.disabledBuiltinTools },
    );
    if ("error" in workSettings) return call.finish(workSettings);
    const before = BotSettingsValuesSchema.parse(
      Object.fromEntries(
        Object.keys(settings.data).map((key) => [key, live[key as keyof typeof settings.data]]),
      ),
    );
    // The profile goes first, so a rejected field leaves everything else unchanged for a retry.
    const updated = Object.values(profile).some(argumentGiven)
      ? await updateOwnBotFromTool(deps, run, thread.id, bot, profile, context)
      : undefined;
    if (updated && "error" in updated) return call.finish(updated);
    const settingsChanged = Object.entries(settings.data).some(
      ([key, value]) => before[key as keyof typeof before] !== value,
    );
    if (settingsChanged || Object.keys(workSettings.patch).length) {
      try {
        await commitBotUpdate({
          prisma: deps.prisma,
          notify: (threadId, seq) => deps.events.notify(threadId, seq),
          spaceId: run.spaceId,
          threadId: thread.id,
          botId: bot.id,
          emitBotUpdated: true,
          expectedSettings: before,
          data: { ...settings.data, ...botSettingsData(workSettings.patch) },
        });
      } catch (error) {
        if (!isRecordNotFound(error)) throw error;
        return call.finish({ error: "Your settings changed meanwhile; read them and try again." });
      }
    }
    if (settingsChanged) {
      await publishMessage(deps, run, "bot", [
        {
          kind: "ask",
          text: "Settings updated",
          status: "answered",
          settingsUpdate: { botId: bot.id, before, after: settings.data },
        },
      ]).catch((error) => getLogger().error("settings update card", error));
    }
    if (argumentGiven(instructions)) {
      const set = await commitOwnInstructions(ctx, {
        instructions: String(instructions),
        reason: "Set in chat",
        // The text the model worked from, not a fresh read: a change that landed since the
        // attempt started conflicts instead of being overwritten, and a checkpoint that
        // predates the baseline makes the commit itself refuse.
        previousInstructions: ctx.state.ownInstructionsBaseline,
      });
      if ("error" in set) return call.finish(set);
    }
    return call.finish({
      ok: true,
      ...updated,
      ...(settings.data.modelId !== undefined
        ? { model: `${settings.data.modelProvider}/${settings.data.modelId}` }
        : {}),
      ...(settings.data.thinkingLevel !== undefined
        ? { thinkingLevel: settings.data.thinkingLevel ?? "default" }
        : {}),
      ...(settings.data.autoSpeak !== undefined ? { readAloud: settings.data.autoSpeak } : {}),
      ...(settings.data.voiceId !== undefined ? { voice: settings.data.voiceId ?? "default" } : {}),
      ...workSettings.patch,
      ...(argumentGiven(instructions) ? { instructions: "updated" } : {}),
    });
  },
  archive_bot: archiveBot,
};
