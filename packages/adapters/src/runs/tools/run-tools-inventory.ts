import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import { loadModelHealth, type ModelHealth, type ModelHealthState } from "../../models/model-health.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

/**
 * 0040: the steward of hardware and keys.
 *
 * These tools measure and record, they never change anything. No key material passes through
 * them — a credential is listed by provider, label and date, and the secret stays encrypted in
 * `secrets` where only the owner's settings screen reads it. Granting is not here either: the
 * chief alone grants computer access (`set_computer_access`), and the steward only assembles the
 * numbered request the chief answers.
 *
 * Why read-only: the model must not decide whether its own provider is alive, and a bot that
 * could rewrite keys or permissions would be deciding. Measuring is a separate, honest job.
 */

const WORST_FIRST: Record<ModelHealthState, number> = { dead: 0, unstable: 1, cooling: 2, ok: 3 };

function serializableHealth(entry: ModelHealth) {
  return {
    provider: entry.provider,
    modelId: entry.modelId,
    state: entry.state,
    successes: entry.successes,
    failures: entry.failures,
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(entry.lastFailureAt ? { lastFailureAt: entry.lastFailureAt.toISOString() } : {}),
    ...(entry.until ? { until: entry.until.toISOString() } : {}),
  };
}

/** The keys the owner saved for this Space, by provider and label. Never the secret itself. */
async function listModelKeys(ctx: RunContext, call: ToolCall) {
  const { deps, run } = ctx;
  const [credentials, bots, preferences, userPreferences, userRoles, health] = await Promise.all([
    deps.prisma.userModelCredential.findMany({
      where: { userId: run.userId },
      select: {
        id: true,
        provider: true,
        label: true,
        supportsImages: true,
        createdAt: true,
      },
      orderBy: [{ provider: "asc" }, { createdAt: "asc" }],
    }),
    deps.prisma.bot.findMany({
      where: { spaceId: run.spaceId, archivedAt: null },
      select: { name: true, modelProvider: true, modelId: true },
    }),
    deps.prisma.spaceModelPreference.findMany({
      where: { spaceId: run.spaceId, userId: run.userId },
      select: { credentialId: true, modelId: true },
    }),
    // The default a bot with no provider of its own actually runs on. The owner's own
    // preference and the "main" role are where that lives, not the per-space preference.
    deps.prisma.userModelPreference.findMany({
      where: { userId: run.userId },
      select: { credentialId: true, modelId: true },
    }),
    deps.prisma.userModelRoleChoice.findMany({
      where: { userId: run.userId },
      select: { role: true, credentialId: true },
    }),
    loadModelHealth(deps.prisma, { spaceId: run.spaceId }),
  ]);

  const healthByProvider = new Map<string, ModelHealth[]>();
  for (const entry of health.values()) {
    const list = healthByProvider.get(entry.provider) ?? [];
    list.push(entry);
    healthByProvider.set(entry.provider, list);
  }

  const defaultCredentialIds = new Set<string>([
    ...preferences.map((pref) => pref.credentialId),
    ...userPreferences.map((pref) => pref.credentialId),
    ...userRoles
      .filter((choice) => choice.role === "main" && choice.credentialId)
      .map((choice) => choice.credentialId as string),
  ]);

  const rows = credentials.map((credential) => {
    // A bot with no provider of its own runs on the Space default, which is this credential
    // when the owner chose it. Counting only explicit pins reported "no bot uses this key"
    // while all ten bots were running on it.
    const pinned = bots.filter((bot) => bot.modelProvider === credential.provider);
    const viaDefault = defaultCredentialIds.has(credential.id)
      ? bots.filter((bot) => bot.modelProvider === null)
      : [];
    const usingBots = [...new Set([...pinned, ...viaDefault].map((bot) => bot.name))];
    const spaceDefault =
      preferences.find((pref) => pref.credentialId === credential.id) ??
      userPreferences.find((pref) => pref.credentialId === credential.id);
    const models = (healthByProvider.get(credential.provider) ?? [])
      .slice()
      .sort((a, b) => WORST_FIRST[a.state] - WORST_FIRST[b.state] || a.modelId.localeCompare(b.modelId))
      .map(serializableHealth);
    return {
      provider: credential.provider,
      label: credential.label,
      addedAt: credential.createdAt.toISOString(),
      supportsImages: credential.supportsImages,
      spaceDefaultModel: spaceDefault?.modelId ?? null,
      botsUsing: usingBots.length,
      botsUsingSpaceDefault: viaDefault.length,
      botNames: usingBots,
      models,
    };
  });

  // A key nobody uses and a key everybody uses are both worth saying out loud, not inferring.
  const notes: string[] = [];
  for (const row of rows) {
    if (row.botsUsing === 0) notes.push(`${row.provider}/${row.label}: لا بوت يستخدم هذا المفتاح.`);
    else if (row.botsUsingSpaceDefault === row.botsUsing)
      notes.push(
        `${row.provider}/${row.label}: كل مستخدميه (${row.botsUsing}) على الموديل الافتراضي للفضاء، لا تثبيت صريح.`,
      );
    if (bots.length > 0 && row.botsUsing === bots.length)
      notes.push(`${row.provider}/${row.label}: كل البوتات تعتمد عليه — نقطة فشل واحدة.`);
  }
  if (rows.length === 0) notes.push("لا يوجد مفتاح محفوظ لهذه المساحة: المالك وحده يضيفه.");

  return call.finish({
    keys: rows,
    providerCount: new Set(rows.map((row) => row.provider)).size,
    botCount: bots.length,
    notes,
    sensitiveData: "none — only provider, label and dates are read.",
  });
}

/** What the recent runs say about each provider/model pair, worst first. */
async function modelHealthReport(ctx: RunContext, call: ToolCall) {
  const { deps, run } = ctx;
  const health = await loadModelHealth(deps.prisma, { spaceId: run.spaceId });
  const entries = [...health.values()]
    .sort((a, b) => WORST_FIRST[a.state] - WORST_FIRST[b.state] || a.modelId.localeCompare(b.modelId))
    .map(serializableHealth);
  const unavailable = entries.filter((entry) => entry.state !== "ok");
  const model = entries.length;
  return call.finish({
    windowDays: 7,
    models: entries,
    unavailable,
    summary:
      model === 0
        ? "لا تشغيل مسجّل بمزوّد وموديل في آخر 7 أيام؛ لا حكم على أي موديل."
        : unavailable.length === 0
          ? `كل الموديلات المرصودة (${model}) تعمل: لا فشل في آخر 7 أيام.`
          : `${unavailable.length} من ${model} لا يُعتمد عليه الآن. السبب مكتوب مع كل واحد.`,
    source: "runs",
    note: "هذا قياس من التشغيل الفعلي، لا اختبار مفتاح. اختبار المفتاح يفعله المالك من شاشة الإعدادات.",
  });
}

/** Which bot holds which tool, model and computer — the sheet the team proposes from. */
async function privilegesMatrix(ctx: RunContext, call: ToolCall) {
  const { deps, run } = ctx;
  const { args } = call;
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
      computer: { select: { id: true, scope: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  if (botId && rows.length === 0)
    return call.finish({ error: "No active bot with that id in this space." });

  const allTools = [...BUILTIN_TOOL_NAMES];
  const bots = rows.map((row) => {
    const off = new Set(row.disabledBuiltinTools);
    const enabled = allTools.filter((name) => !off.has(name));
    return {
      id: row.id,
      name: row.name,
      role: row.isChief ? "chief" : row.isTeamLead ? "teamLead" : "worker",
      teamId: row.teamId,
      computer: row.computer?.scope ?? "unknown",
      model: row.modelId ? `${row.modelProvider ?? ""}:${row.modelId}` : "space default",
      enabledToolCount: enabled.length,
      disabledToolCount: allTools.length - enabled.length,
      ...(botId ? { enabledTools: enabled, disabledTools: allTools.filter((name) => off.has(name)) } : {}),
    };
  });

  return call.finish({
    bots,
    totalTools: allTools.length,
    detailHint: "أضف bot_id لترى قائمة أدوات بوت واحد مفعّلة ومعطّلة.",
    grants: {
      grantComputerAccess: bots.filter((bot) => bot.role === "chief").map((bot) => bot.name),
      inspectEveryBot: bots.filter((bot) => bot.role === "chief").map((bot) => bot.name),
    },
    note: "القياس فقط: منح الصلاحية قرار الرئيس، وإضافة المفتاح فعل المالك.",
  });
}

export const inventoryTools: ToolHandlers = {
  list_model_keys: listModelKeys,
  model_health_report: modelHealthReport,
  privileges_matrix: privilegesMatrix,
};
