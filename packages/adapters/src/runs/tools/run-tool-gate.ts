import type { AgentToolExecutionObserver, ConnectorCall } from "@rakazo/adapter-kit";
import { reservedActionForCall } from "@rakazo/contracts";
import {
  approvalModeFromPreference,
  approvalRuleLabel,
  batchActions,
  clicksBeforeTyping,
  connectorKindFromToolName,
  connectorReadRequiresApproval,
  connectorToolApprovalIdentity,
  connectorToolRequiresApproval,
  decisiveActionApprovalRules,
  displayName,
  outboundSiteGate,
  outsideRunToolRequiresApproval,
  ownComputerActionNeedsReview,
  planActionGate,
  repeatsDeniedAction,
  resolveActionApprovalForTools,
  SITE_SENDING_TOOLS,
  savedContextWriteNeedsReview,
  textEditsGiven,
  toolRequiresApproval,
  toolRequiresExplicitApproval,
  writesRoutinePrompt,
} from "@rakazo/core";
import { normalizedHttpUrl, urlSite } from "@rakazo/core/egress";
import { siteAlwaysAllowed } from "@rakazo/core";
import { approvalEffectKey, toolEffectIdempotencyKey } from "@rakazo/core/node/approval-effect-key";
import { getRolePolicy, roleGate } from "@rakazo/core/node/role-policy";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn, runSecretKind } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import {
  approvalActionName,
  buildApprovalAskBlock,
  MAX_FETCH_URL_LENGTH,
} from "../../approvals/approval-ask.js";
import {
  approvalRequestRoute,
  approvalRoutesMatch,
  boundDirectApprovalDetails,
  DENIED_ACTION_ERROR,
  resolveDuplicateEffectGate,
  settleUncertainEffect,
  uncertainEffectResult,
} from "../../approvals/approval-effect.js";
import { scheduleApprovalExpiry } from "../../approvals/approval-expiry.js";
import {
  isAutoReviewCheckerConfigured,
  resolveAutoReviewChecker,
} from "../../approvals/auto-review.js";
import { pagePaymentPrecheck, paysWithWallet } from "../../billing/spending-gate.js";
import { resumeDeviceInvocation } from "../../devices/execution/device-invocations.js";
import { PHONE_APP_USAGE_TOOL } from "../../devices/tools/phone-app-usage.tool-definition.js";
import { reportBotMessageWait } from "../../messaging/bot-messages.js";
import { findConnectedModelCredential } from "../../models/model-selection.js";
import { paidRequestEffect } from "../../payments/paid-request.js";
import type { PurchaseApproval } from "../../payments/purchase-gate.js";
import { PURCHASE_CHECKED_TOOLS, purchaseApprovalOf } from "../../payments/purchase-gate.js";
import { asksRoutineEvents } from "../../routines/routine-triggers.js";
import { resolveCompletedSecretLeftover } from "../../secrets/run-secret.js";
import { scheduleRunSecretsExpiry } from "../../secrets/run-secrets-expiry.js";
import { RAKAZO_DOCS_URLS } from "../../tools/builtin-skills.prompt.js";
import { CATALOG_LOAD, CATALOG_SEARCH } from "../../tools/lazy-tool-catalog.js";
import { watchFromTool } from "../../tools/schedule-tools.js";
import type { RunContext } from "../assembly/run-context.js";
import {
  isRunTainted,
  nextMutatingEffectOccurrence,
  pauseForApproval,
  pauseForSecret,
  persistTurnCheckpoint,
} from "../assembly/run-context.js";
import { connectorTrustKeys } from "../assembly/run-trust.js";
import {
  CATALOG_APPROVAL_TOOL,
  claimEffect,
  completeEffect,
  recordEffect,
  uncertainEffectError,
} from "../lifecycle/run-effects.js";
import { enqueueSteeringContinuation, renewRunLease } from "../lifecycle/run-lifecycle.js";
import { notifyRun } from "../lifecycle/run-notifications.js";
import { publishNarrationBeforeAsk } from "../lifecycle/run-progress.js";
import { checkRoleLease, leaseEnforced } from "../role-lease.js";
import { refusal } from "../turn/tool-refusal.js";
import { auditToolCall } from "./run-tool-audit.js";
import type { ToolRequest } from "./run-tool-request.js";
import { prepareScheduleUpdateApproval } from "./run-tool-request.js";
import { reviewToolCall } from "./run-tool-review.js";
import { BUILTIN_AGENT_TOOL_NAMES, READ_ONLY_AGENT_TOOLS } from "./run-tool-selection.js";
import { callMediaTool } from "./run-tools-files.js";
import { callPaidService } from "./run-tools-integrations.js";
import {
  USER_COMPUTER_TOOLS,
  userComputerCallRefusal,
  userComputerGate,
} from "./run-tools-user-computer.js";

export type AppliedEffect = Awaited<ReturnType<typeof recordEffect>>;

const RoutineEditRequestSchema = z.object({
  expected: z.object({ prompt: z.string(), name: z.string().optional() }),
});

/** A tool call that passed its approval gate, as tool handlers receive it. */
export interface ToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly executionId: string;
  readonly observer: AgentToolExecutionObserver | undefined;
  readonly connectorCall: ConnectorCall;
  /** Idempotency key of this call's effect; also the delivery key of what it sends. */
  readonly effectKey: string;
  /** The effect recorded for this call. Read-only tools that need no approval have none. */
  readonly applied: AppliedEffect | undefined;
  readonly nextApprovedTool: string | undefined;
  /** A gated call that policy or the reviewer allowed without asking. */
  readonly bypassApproval: boolean;
  /**
   * The approved payment this call presses, counted against the user's spending limit just before
   * the press: the handler records it then, so a call that stops earlier never uses the room.
   */
  readonly spend: PurchaseApproval | undefined;
  /** This call moved its effect to executing. request_secret can hand the claim back. */
  claimedEffect: boolean;
  /** Store the result on the effect; false when it could not be stored. */
  readonly persistEffectResult: (
    result: unknown,
    tx?: Prisma.TransactionClient,
  ) => Promise<boolean>;
  /** Store the result and return it, or an uncertain-effect result when storing failed. */
  readonly finish: (result: unknown) => Promise<unknown>;
  /** Claim the effect to execute it, or return what an earlier attempt already settled. */
  readonly claimOrReturn: (from: "approved" | "intended") => Promise<unknown | undefined>;
}

export type ToolHandler = (ctx: RunContext, call: ToolCall) => Promise<unknown>;
export type ToolHandlers = Record<string, ToolHandler>;

/**
 * Our change (0027): the chief runs its own organization. These change a bot the chief owns,
 * so an owner approval card on every edit would make "the chief appoints and configures" hollow.
 * The constitution still reserves money, publishing, deletion, signing, and its own rules.
 */
const CHIEF_DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "set_child_instructions",
  "set_child_bot_model",
  "set_bot_tools",
  "allow_site",
  "assign_bot_to_team",
  // Our change (0047): the chief grants its company's permissions and schedules its own teams'
  // standing work. Asking the owner for each one turned a self-running organization into a queue
  // of cards. Money, publishing, deletion, signing and its own rules still belong to the owner.
  "grant_action",
  "schedule_create",
  "schedule_update",
  "list_fleet",
  "list_bot_capabilities",
  "web_fetch",
  // A leader's standing loop is its own management: the daily distribution of work and the
  // weekly report are the organization's cadence, not a new power over the owner.
  "create_child_routine",
  "schedule_list",
]);

function chiefActsDirectly(bot: { isChief: boolean }, toolName: string): boolean {
  return bot.isChief && CHIEF_DIRECT_TOOLS.has(toolName);
}

/**
 * Our change (0047): a lead sets its own team's cadence. The daily distribution of work belongs
 * to the lead's job, and holding it for a card left whole teams asleep. A routine written after
 * outside text, or one that names a new site or an event trigger, still asks.
 */
function leadSetsOwnCadence(
  bot: { isChief: boolean; isTeamLead?: boolean },
  toolName: string,
): boolean {
  return (
    !bot.isChief &&
    bot.isTeamLead === true &&
    (toolName === "schedule_create" || toolName === "schedule_list")
  );
}

/**
 * A grant may be limited to a target (bot id, site, file, ticket). The call must carry that
 * target; a grant for one site is not a grant for every site. Scope is free text, so the check
 * is deliberately coarse and fails closed: a call that names none of the scope's words is refused.
 */
function grantScopeMatches(
  scope: string | null | undefined,
  parts: {
    toolNames: readonly string[];
    args: unknown;
    route?: { toolName?: string | null; url?: string | null };
  },
): boolean {
  const needle = (scope ?? "").trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    JSON.stringify(parts.args ?? {}),
    ...parts.toolNames,
    parts.route?.toolName ?? "",
    parts.route?.url ?? "",
  ]
    .join(" ")
    .toLowerCase();
  if (haystack.includes(needle)) return true;
  const words = needle.split(/[^a-z0-9@:./_-]+/).filter((word) => word.length >= 4);
  return words.length > 0 && words.some((word) => haystack.includes(word));
}

/** Workers and specialists run on time-boxed leases; the chief and a lead are permanent. */
const LEASE_BOUND_ROLES: ReadonlySet<string> = new Set([
  "worker",
  "researcher",
  "builder",
  "monitor",
  "auditor",
]);

/** A host shell, a file write and a lasting spawn can do anything, so they do not inherit the
 * owner's trust in a run the owner did not start. An owner-started turn stays seamless; a spawn,
 * ticket, bot message or webhook run asks first, like any other consequential call. */
const SENSITIVE_BUILTIN_TOOLS: ReadonlySet<string> = new Set(["shell", "write_file", "spawn_bot"]);

type GateOutcome = { result: unknown; replayed?: true } | { call: ToolCall };

/**
 * Decide whether a resolved call runs, asks the owner, is reviewed, or is refused, and record
 * the effect it claims. Returns the result to hand back when the call stops here.
 */
export async function gateToolCall(
  ctx: RunContext,
  request: ToolRequest,
  observer: AgentToolExecutionObserver | undefined,
): Promise<GateOutcome> {
  const { deps, run, runId, context } = ctx;
  const { name, executionId, resolvedTool, nextApprovedTool, approvedEffectKey } = request;
  let { connectorCall } = request;
  const { replayEffectToolName } = request;
  let { args, effectRequest } = request;
  const viaConnector = !BUILTIN_AGENT_TOOL_NAMES.has(name);
  // Declared effect of the operation this call dispatches (installed API method and
  // flag). Install config is immutable per route resource, so it cannot drift before
  // execute; a catalog call uses the tool it was just resolved to.
  const connectorTool = viaConnector ? (resolvedTool ?? ctx.tools.connector.get(name)) : undefined;
  const declaredReadOnly = connectorTool?.readOnly;
  // A batch tool names the actions it runs in its arguments, so rules and the read/write
  // check look at each action, never the batch tool. An entry naming no action asks.
  const batch = connectorTool?.batch ? batchActions(connectorTool.batch, args) : undefined;
  const approvalScope = connectorTool?.batch?.approvalScope;
  if (approvalScope) {
    const binding = batch?.complete
      ? await approvalScope.resolve(batch.actions, context.signal)
      : undefined;
    if (context.signal.aborted) return { result: pauseForApproval(ctx) };
    if (!binding) {
      return {
        result: refusal(
          "connector_actions_unresolved",
          "Could not verify every action on this connection.",
        ),
      };
    }
    connectorCall = { ...connectorCall, approvalBinding: binding };
  }
  const unidentifiedAction = Boolean(batch && !batch.complete);
  const { name: approvalName, aliases: approvalAliases } = connectorToolApprovalIdentity(
    name,
    connectorCall.route,
  );
  const attachesScreenshot = name === "attach_file" && args.screenshot === true;
  const approvalToolNames = batch?.actions.length
    ? batch.actions
    : [approvalName, ...(attachesScreenshot ? ["computer_observe"] : [])];
  const explicitApproval =
    toolRequiresExplicitApproval(name) || connectorTool?.explicitApproval === true;
  // Our change (0002): role ceiling, checked before the approval engine runs. A batch
  // declares its actions up front, so the whole declared plan is checked, not just the
  // outer tool name. Audit records what would happen; enforce refuses with a reason.
  // One role derivation feeds the ceiling and the lease: an explicit YAML mapping wins, then
  // the bot's own appointment flags, then the role on its latest live lease. Without this a
  // hired worker would be "unmapped" and refused for everything in enforce mode.
  const rolePolicy = getRolePolicy();
  const roleChecksOn = rolePolicy.mode !== "off" || leaseEnforced();
  let effectiveRole: string | undefined = rolePolicy.bots[ctx.bot.id];
  if (roleChecksOn) {
    if (!effectiveRole && ctx.bot.isChief) effectiveRole = "chief";
    if (!effectiveRole && ctx.bot.isTeamLead) effectiveRole = "lead";
    if (!effectiveRole) {
      const leases = ctx.deps.prisma.roleLease;
      if (leases) {
        const lease = await leases.findFirst({
          where: { botId: ctx.bot.id, spaceId: run.spaceId, expiresAt: { gt: new Date() } },
          orderBy: { expiresAt: "desc" },
          select: { role: true },
        });
        effectiveRole = lease?.role.trim().toLowerCase() || undefined;
      }
    }
    // Our change (0044): a bot that sits in a team IS a worker — the same definition the
    // company state prints. Deriving it here means a fresh install needs no ids written in
    // roles.yaml: its Chief, lead and nine members all have a role, so nothing is unmapped
    // and refused. An id in the file still wins, which is how one member gets technician.
    if (!effectiveRole && ctx.bot.teamId) effectiveRole = "worker";
  }
  if (rolePolicy.mode !== "off") {
    const roleDenied = [...new Set([name, ...approvalToolNames])]
      .map((toolName) =>
        roleGate({ botId: ctx.bot.id, tool: toolName, role: effectiveRole }, rolePolicy),
      )
      .find((decision) => decision.denied);
    if (roleDenied) {
      if (rolePolicy.mode === "audit") {
        getLogger().warn("role.would_deny", {
          "bot.id": ctx.bot.id,
          "tool.name": roleDenied.tool,
          "role.id": roleDenied.role ?? "default",
          "denial.reason": roleDenied.reason,
        });
      } else {
        await auditToolCall(ctx, name, "denied", {
          reason: "role",
          role: roleDenied.role ?? "default",
          "denial.reason": roleDenied.reason,
        });
        return {
          result: refusal(
            "role_denied",
            `${roleDenied.tool} is outside the ${roleDenied.role ?? "default"} role and was refused. Don't retry another way; tell the user it's blocked.`,
          ),
        };
      }
    }
  }

  // Our change (0014): a role ceiling says what may run; a lease says whether it still may
  // run now. Both are checked before the approval engine. Expired means refused. The chief
  // and a team lead hold permanent appointments, so they are not lease-bound.
  if (leaseEnforced() && effectiveRole && LEASE_BOUND_ROLES.has(effectiveRole)) {
    const lease = await checkRoleLease(ctx.deps.prisma, {
      botId: ctx.bot.id,
      role: effectiveRole,
    });
    if (lease.error) return { result: refusal("lease_expired", lease.error) };
  }

  // Our change (0031): while hiring is enforced, a lasting bot has one door. spawn_bot would
  // skip the lead's request, the team binding, the role lease, and the requested tool list, so
  // the gate refuses it instead of trusting the written hint. approve_hire spawns internally.
  if (name === "spawn_bot" && (process.env.RAKAZO_HIRING_MODE ?? "off") === "enforce") {
    await auditToolCall(ctx, name, "denied", { reason: "hire_chain" });
    return {
      result: refusal(
        "spawn_requires_hire_chain",
        "Creating a lasting bot is the chief's decision alone: it appoints with approve_hire. A team lead reports the shortage and cannot hire. Don't spawn one directly.",
      ),
    };
  }

  // A reserved action stays the owner's decision even when the rest of the gate would allow it.
  // The owner's standing grant is checked here, before any approval card or auto-review can run.
  const reservedAction = reservedActionForCall({
    builtinNames: [name, ...approvalToolNames],
    connectorActions: viaConnector ? [approvalName, connectorCall.route?.toolName ?? ""] : [],
  });
  // The chief's own instructions are the company's core rules. update_bot on itself is the
  // write path for them, so it maps to the same reserved key: the chief may draft, but only an
  // owner-signed grant lets the rewrite run. Every other bot edits its own instructions freely.
  const chiefRewritesOwnRules =
    ctx.bot.isChief &&
    name === "update_bot" &&
    (args.bot_id === undefined || args.bot_id === ctx.bot.id) &&
    typeof args.instructions === "string";
  const reservedCheck = reservedAction ?? (chiefRewritesOwnRules ? "core_rules" : null);
  // The generated client always has this delegate; older test doubles do not. Only a double
  // can take the branch below, so a real deployment never skips the owner-grant check.
  const grantDelegate = ctx.deps.prisma.grant;
  if (reservedCheck && grantDelegate) {
    // Our change (0047): the chief authorizes its company's own permissions, so a lead asks the
    // chief and work moves without the owner. Spending money stays the owner's alone: it cannot be
    // undone, and no bot carries it on the owner's behalf.
    const ownerOnly = reservedCheck === "money";
    const grants = await grantDelegate.findMany({
      where: {
        spaceId: run.spaceId,
        action: reservedCheck,
        source: ownerOnly ? "owner" : { in: ["owner", "chief"] },
        granteeBotId: ctx.bot.id,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    const grant = grants.find((candidate) =>
      grantScopeMatches(candidate.scope, {
        toolNames: [name, ...approvalToolNames],
        args,
        route: connectorCall.route,
      }),
    );
    if (!grant) {
      await auditToolCall(ctx, name, "denied", {
        reason: "reserved_action",
        action: reservedCheck,
      });
      return {
        result: refusal(
          "reserved_action_needs_owner_grant",
          `${name} is reserved to the owner. Ask for an owner grant first; don't retry another way.`,
        ),
      };
    }
  }

  // Search and load return a list or a schema. They never call the connector.
  const catalogControlRead =
    !connectorCall.route?.connectionId &&
    !connectorCall.route?.resourceId &&
    (connectorCall.route?.toolName === CATALOG_SEARCH ||
      connectorCall.route?.toolName === CATALOG_LOAD);
  // A batch tool declared as a write makes each of its actions one.
  const declaredReadOnlyFor = (toolName: string) =>
    approvalScope
      ? false
      : toolName === approvalName || toolName === name || declaredReadOnly === false
        ? declaredReadOnly
        : ctx.tools.connector.get(toolName)?.readOnly;
  const connectorProviders = ctx.tools.connectedPlugins.map((plugin) => plugin.provider);
  const connectorKind = connectorKindFromToolName(approvalName, connectorProviders);
  const watch = name === "schedule_create" ? watchFromTool(args.watch) : undefined;
  const httpWatch = watch?.kind === "http";
  // paid_request with only a purchase id sends the request its approval already named.
  const sendsToSite =
    httpWatch || (SITE_SENDING_TOOLS.has(name) && (name === "web_fetch" || args.url !== undefined));
  const fetchUrl = sendsToSite
    ? normalizedHttpUrl(String(httpWatch ? watch.url : (args.url ?? "")))
    : undefined;
  const fetchSite = fetchUrl ? urlSite(fetchUrl) : undefined;
  if (sendsToSite && !fetchSite)
    return { result: refusal("fetch_url_invalid", "url must be an http(s) URL") };
  if (fetchUrl && fetchUrl.length > MAX_FETCH_URL_LENGTH)
    return {
      result: refusal(
        "fetch_url_too_long",
        `url must be at most ${MAX_FETCH_URL_LENGTH} characters`,
      ),
    };
  // The card, the stored effect and the request all use the URL the gate checked.
  if (fetchUrl) {
    args = httpWatch ? { ...args, watch: { ...watch, url: fetchUrl } } : { ...args, url: fetchUrl };
    effectRequest = name === "paid_request" ? paidRequestEffect(args) : args;
  }
  const connectorTrusts = connectorTrustKeys(
    batch?.actions,
    connectorCall.route,
    connectorKind,
    connectorProviders,
  );
  // A site nobody approved is the team's decision to make, not the owner's card: the worker tells
  // its lead, the lead asks the chief with request_to_chief, and the chief allows it with
  // allow_site. Refused here, so the run can route the request and carry on with other work.
  if (fetchUrl && fetchSite && !ctx.bot.isChief) {
    const approved = await ctx.trust.loadTrustedSites().then((sites) => sites.has(fetchSite));
    const allowedByRule = siteAlwaysAllowed(await ctx.trust.loadApprovalRules(), fetchSite);
    if (!approved && !allowedByRule)
      return {
        result: refusal(
          "site_not_approved",
          `${fetchSite} is not approved for your team yet. Ask your lead to request it with ` +
            `request_to_chief (site: ${fetchSite}, and why), and read it once the chief approves.`,
        ),
      };
  }
  // The chief is the one who approves a site for the others (allow_site), so it reads what it needs.
  const siteGate =
    fetchUrl && fetchSite && !ctx.bot.isChief
      ? outboundSiteGate({
          site: fetchSite,
          trusted:
            ctx.trust.searchResultUrls.has(fetchUrl) ||
            (name === "web_fetch" && RAKAZO_DOCS_URLS.includes(fetchUrl)) ||
            (await ctx.trust.loadTrustedSites()).has(fetchSite),
          rules: await ctx.trust.loadApprovalRules(),
        })
      : "allow";
  // A tool watch repeats its read unattended, so it passes the read check that call would now.
  const watchedTool = watch?.kind === "tool" ? watch.tool : undefined;
  const readTrusts = watchedTool
    ? connectorTrustKeys(
        undefined,
        ctx.tools.connector.get(watchedTool)?.route,
        connectorKindFromToolName(watchedTool, connectorProviders),
        connectorProviders,
      )
    : viaConnector &&
        !unidentifiedAction &&
        !explicitApproval &&
        (catalogControlRead ||
          approvalToolNames.every(
            (toolName) => !connectorToolRequiresApproval(toolName, declaredReadOnlyFor(toolName)),
          ))
      ? connectorTrusts
      : undefined;
  const connectorReadGated =
    readTrusts !== undefined &&
    connectorReadRequiresApproval({
      tainted: await isRunTainted(ctx),
      connectorTrusted: await ctx.trust
        .loadTrustedConnectors()
        .then((trusted) => readTrusts.every((trust) => trusted.has(trust))),
    });
  // Unattended shell execution or repeated HTTP requests need a person's approval once;
  // neither an allow rule nor an automatic reviewer may create them.
  const unattendedWatch = watch?.kind === "command" || httpWatch;
  // A routine's prompt counts as the owner's words when it runs, so the sites it names are
  // ones its runs may fetch. Once outside content entered this run, a routine naming a site this
  // run was not given trusts the site for every later run, so its card offers no Always allow.
  const scheduleNamesNewSite =
    (name === "schedule_create" ||
      name === "create_child_routine" ||
      (name === "schedule_update" && Boolean(args.prompt))) &&
    (await isRunTainted(ctx)) &&
    (await ctx.trust.routineNamesNewSite(String(args.prompt ?? "")));
  // An event trigger opens a standing way in for outside text (a chat app's every message, mail,
  // a webhook), so once outside content entered this run, its card offers no Always allow either.
  const routineAddsEvents =
    (name === "schedule_create" || name === "schedule_update" || name === "create_child_routine") &&
    asksRoutineEvents(args.on) &&
    (await isRunTainted(ctx));
  // A routine runs later as the owner's own words, so one written or rewritten after outside
  // content entered this run goes through the approval mode like any consequential action: text
  // the bot read must not plant a prompt that later runs with the owner's trust.
  const routineWrittenAfterOutside =
    (name === "schedule_create" ||
      name === "create_child_routine" ||
      (name === "schedule_update" && (writesRoutinePrompt(args) || asksRoutineEvents(args.on)))) &&
    (await isRunTainted(ctx));
  const savedContextWriteReviewed = await savedContextWriteNeedsReview(name, () =>
    isRunTainted(ctx),
  );
  // The page a call opens, or types into: opening one sends its whole URL to the site, like a
  // fetch, and typing sends the text to the site of the page the browser last reported.
  const opensPage = name === "browser_navigate" || name === "open_path";
  const pageTarget =
    name === "open_path"
      ? args.path
      : name === "browser_navigate"
        ? args.url
        : name === "browser_act" && !ctx.state.pageUrlUncertain && !clicksBeforeTyping(args)
          ? ctx.state.pageUrl
          : undefined;
  const pageUrl = typeof pageTarget === "string" ? normalizedHttpUrl(pageTarget) : undefined;
  const pageSite = pageUrl ? urlSite(pageUrl) : undefined;
  const mode = approvalModeFromPreference(await ctx.trust.loadAutoReviewPreference());
  // Only the approval model reads this, so only Auto looks for outside content here.
  const ownComputerActionReviewed = await ownComputerActionNeedsReview(name, args, {
    tainted: async () => mode === "auto" && (await isRunTainted(ctx)),
    pageSiteGiven: async () =>
      pageUrl !== undefined &&
      pageSite !== undefined &&
      outboundSiteGate({
        site: pageSite,
        // A search result's exact URL may be opened, as it may be fetched, but what the bot types
        // or uploads there goes to a page outside content chose.
        trusted:
          (opensPage && ctx.trust.searchResultUrls.has(pageUrl)) ||
          (await ctx.trust.loadTrustedSites()).has(pageSite),
        rules: await ctx.trust.loadApprovalRules(),
      }) === "allow",
  });
  // A page opened on a new site is judged on its URL alone, as a fetch is, when the URL is short
  // enough to show whole; a longer one is judged with the call's other arguments, under their limit.
  const newPageUrl =
    ownComputerActionReviewed && opensPage && pageSite && pageUrl!.length <= MAX_FETCH_URL_LENGTH
      ? pageUrl
      : undefined;
  // Outside text only ever informs the approval model: these go to it in Auto, and nowhere else.
  const reviewOnly =
    connectorReadGated ||
    savedContextWriteReviewed ||
    ownComputerActionReviewed ||
    (Boolean(request.settingsChange) && (await isRunTainted(ctx)));
  const { purchase, cardUse, loginUse } = request;
  // Saved logins that ask first require the owner on every use, like saved cards.
  const paying = Boolean(purchase) || Boolean(cardUse) || Boolean(loginUse);
  // Our change (0047): the chief's own management and a lead's own cadence are the company running
  // itself, so a hold the request set for an unattended run does not reach them while the run is
  // clean; text the run read from outside still holds them.
  const actsDirectly =
    chiefActsDirectly(ctx.bot, approvalName) || leadSetsOwnCadence(ctx.bot, approvalName);
  const heldByRequest =
    request.heldForApproval && !(actsDirectly && !(await isRunTainted(ctx)));
  const requiresApprovalByDefault =
    heldByRequest ||
    paying ||
    unattendedWatch ||
    // Our change (0047): the chief's own management and a lead's own cadence are named here as
    // consequential; they act on the company, not on the owner's money or name.
    (explicitApproval && !chiefActsDirectly(ctx.bot, name) && !leadSetsOwnCadence(ctx.bot, name)) ||
    routineWrittenAfterOutside ||
    siteGate === "new" ||
    unidentifiedAction ||
    (SENSITIVE_BUILTIN_TOOLS.has(name) && !ctx.source.ownerStartedRun) ||
    (!catalogControlRead &&
      approvalToolNames.some(
        (toolName) =>
          (toolRequiresApproval(toolName, viaConnector, declaredReadOnlyFor(toolName)) &&
            !chiefActsDirectly(ctx.bot, toolName) &&
            !leadSetsOwnCadence(ctx.bot, toolName)) ||
          (!viaConnector && outsideRunToolRequiresApproval(run.trigger, toolName)),
      ));
  // A reviewed call still fails closed when its review errors, and keeps its approval key.
  const gated = requiresApprovalByDefault || reviewOnly;
  // In Ask and Auto these ask a person every time, whatever started the run.
  const mandatoryInAnyRun =
    paying ||
    unattendedWatch ||
    (!chiefActsDirectly(ctx.bot, name) && !leadSetsOwnCadence(ctx.bot, name) && explicitApproval);
  // Outside text may have asked for these, so an Always allow rule saved for calls the owner asked
  // for does not skip them; they still go through the approval mode.
  const ignoresAllowRules = routineWrittenAfterOutside || request.ignoresAllowRules;
  // No allow rule skips these, and without them the tool needs no approval, so "Always allow"
  // on their card would save a rule that never takes effect.
  const asksEveryTime =
    (unattendedWatch || scheduleNamesNewSite || routineAddsEvents || ignoresAllowRules) &&
    !toolRequiresApproval(name, viaConnector);
  // Never ask refuses a capture that outside content could have requested.
  const outsideScreenshot = attachesScreenshot && request.heldForApproval;
  const resolvedRules = resolveActionApprovalForTools({
    tools: approvalToolNames.map((toolName) => ({
      name: toolName,
      aliases: toolName === approvalName ? approvalAliases : undefined,
      connectorKind:
        toolName === approvalName
          ? connectorKind
          : connectorKindFromToolName(toolName, connectorProviders),
      readOnly: declaredReadOnlyFor(toolName),
      connectionId: approvalScope?.connectionId,
      connectionRevision: approvalScope?.connectionRevision,
    })),
    wrapper: batch
      ? {
          name,
          connectorKind,
          aliases: approvalName === name ? undefined : [approvalName],
          forceAsk: Boolean(approvalScope),
        }
      : undefined,
    site: fetchSite,
    rules: await ctx.trust.loadApprovalRules(),
  });
  // Our change (0047): the chief's own management and a lead's own cadence are the company running
  // itself. The approval list defaults them to "ask", which no exemption downstream could undo, so
  // the decision itself is allowed here. A rule that blocks the tool still blocks it.
  // The owner's own "always ask" rule outranks the company's own housekeeping.
  const approvalResolved =
    actsDirectly && resolvedRules.decision === "ask" && resolvedRules.source !== "require_approval"
      ? { ...resolvedRules, decision: "allow" as const, source: "default" as const }
      : unidentifiedAction && resolvedRules.decision === "allow"
        ? { ...resolvedRules, decision: "ask" as const }
        : ignoresAllowRules && resolvedRules.source === "always_allow"
          ? { ...resolvedRules, source: "default" as const }
          : resolvedRules;
  const reviewable = mode === "auto" && !mandatoryInAnyRun;
  const injectedReview = reviewable ? deps.autoReview : undefined;
  const reviewSettings = !reviewable || injectedReview ? null : await ctx.trust.loadApprovalModel();
  const memberChecker = reviewSettings?.primarySource === "member";
  const checker = !reviewable
    ? undefined
    : reviewSettings
      ? reviewSettings.primary
        ? {
            provider: reviewSettings.primary.provider,
            model: reviewSettings.primary.modelId,
            thinkingLevel: reviewSettings.primary.thinkingLevel,
            credentialId: reviewSettings.primary.credentialId,
            creditOfferingId: reviewSettings.primary.creditOfferingId,
          }
        : null
      : resolveAutoReviewChecker();
  // Our change (0047): backups alone are not a reviewer. Without a primary there is nothing to
  // ask, and pretending otherwise let a consequential call run with no card and no review.
  const checkerConfigured =
    reviewable &&
    (Boolean(injectedReview) ||
      (checker !== null &&
        checker !== undefined &&
        (memberChecker ||
          Boolean(reviewSettings?.backups.length) ||
          isAutoReviewCheckerConfigured({ checker }) ||
          Boolean(
            await findConnectedModelCredential(
              deps.prisma,
              deps.secretStore,
              { userId: run.userId, spaceId: run.spaceId },
              checker.provider,
            ),
          ))));
  const plan = USER_COMPUTER_TOOLS.has(name)
    ? await userComputerGate(ctx, approvalResolved.decision === "deny", name, args, mode)
    : planActionGate({
        resolved: approvalResolved,
        mode,
        mandatory: mandatoryInAnyRun,
        steerable:
          mode === "never" &&
          (outsideScreenshot ||
            (name === "respond_agent_connection" &&
              (!ctx.source.ownerStartedRun || (await isRunTainted(ctx))))),
        consequential: requiresApprovalByDefault,
        reviewOnly,
        checkerConfigured,
        newDestination: siteGate === "new",
        purchase: paying,
      });
  if (plan === "deny") {
    await auditToolCall(ctx, name, "denied", {
      reason: approvalResolved.decision === "deny" ? "rule" : "never_asks",
    });
    return {
      result: refusal(
        "approval_denied",
        approvalResolved.decision === "deny"
          ? `${name} is blocked in this space${blockingRuleSuffix(approvalResolved)}. Don't try it another way; tell the user it's blocked.`
          : approvalResolved.source === "stale_connection"
            ? "The MCP connection changed and needs fresh approval. This space is set to Never ask."
            : `${name} needs the owner's approval because it could have been asked for by someone else, and this space never asks. Don't retry; tell the user.`,
      ),
    };
  }
  // Refused before its card and before any effect, which a later call would count as approval.
  // A resumed approval skips this; the call checks again when it runs.
  if (
    plan === "ask" &&
    USER_COMPUTER_TOOLS.has(name) &&
    nextApprovedTool !== name &&
    !approvedEffectKey
  ) {
    const mismatch = await userComputerCallRefusal(ctx, name, args);
    if (mismatch) {
      await auditToolCall(ctx, name, "denied", { reason: "user_computer_unsupported" });
      return { result: refusal("user_computer_unsupported", mismatch) };
    }
  }
  // A pay click counts against the user's spending limit, unless it pays with a wallet purchase,
  // which was counted when it was requested. One the limit refuses is refused before the card; the
  // handler counts it for good just before the press.
  const spends = purchase && !paysWithWallet(args) ? purchase : undefined;
  if (spends && nextApprovedTool !== name) {
    const spender = {
      userId: run.userId,
      spaceId: run.spaceId,
      botId: ctx.bot.id,
      threadId: ctx.thread.id,
    };
    const refused = await pagePaymentPrecheck(deps.prisma, spender, spends);
    if (refused) {
      await auditToolCall(ctx, name, "denied", { reason: "spending_limit" });
      return { result: refusal("spending_limit", refused) };
    }
  }
  let reviewReason: string | undefined;
  let gateDecision: "ask" | "allow" = plan === "ask" ? "ask" : "allow";
  // Auto Review passing one URL clears that call only; it does not give the run the whole site.
  let passedByReview = false;
  const needsApprovalEarly = plan === "ask" || plan === "judge";
  // The save validates an allowed edit directly. A call that can produce a card
  // needs the same validation and its before-values before the effect is stored.
  if (name === "schedule_update" && needsApprovalEarly && nextApprovedTool !== name) {
    const refused = await prepareScheduleUpdateApproval(ctx, request);
    if (refused) return { result: refused };
    effectRequest = request.effectRequest;
  }
  // An approved replay keeps its key if the policy changed. A capture also needs a
  // stable key when a retry treats the run as tainted and starts requiring approval.
  const usesApprovalKey =
    nextApprovedTool ||
    attachesScreenshot ||
    name === "request_secret" ||
    needsApprovalEarly ||
    gated;
  // Count before choosing a key so an approved replay (occurrence 0 / base
  // key) cannot collide with a later identical-args call in this attempt.
  // request_secret stays single-use: retries must reuse the same card. A code is the exception:
  // a wrong or expired one needs a new card, so each request counts, and a retry still finds its
  // own through the saved turn.
  const occurrence =
    (name === "request_secret" && args.oneTimeCode === undefined) || name === "connect_app"
      ? 0
      : nextMutatingEffectOccurrence(
          ctx,
          replayEffectToolName,
          args,
          executionId,
          approvedEffectKey,
        );
  // An approved replay claims the row the user approved. A derived key can differ
  // (another call's occurrence count), which would ask again and strand the approval.
  const effectKey =
    approvedEffectKey ??
    (usesApprovalKey && occurrence === 0
      ? approvalEffectKey(runId, replayEffectToolName, args)
      : toolEffectIdempotencyKey(runId, replayEffectToolName, args, occurrence));
  // Connector read-only hints must not bypass approval, review, or replay decisions.
  // A fetch to a new site is gated like any action, so it needs an effect to approve.
  const applied =
    READ_ONLY_AGENT_TOOLS.has(name) &&
    plan === "allow" &&
    siteGate !== "new" &&
    nextApprovedTool !== name &&
    !approvedEffectKey
      ? undefined
      : await recordEffect(
          deps,
          run,
          replayEffectToolName,
          effectKey,
          effectRequest,
          executionId,
          ctx.state.effects.consumedIds,
          batch &&
            (batch.complete
              ? batch.actions.map((action) =>
                  approvalScope
                    ? {
                        connectionId: approvalScope.connectionId,
                        path: action,
                        connectionName: approvalScope.connectionName,
                        ...(approvalScope.connectionRevision === undefined
                          ? {}
                          : {
                              connectionRevision: approvalScope.connectionRevision,
                            }),
                      }
                    : action,
                )
              : []),
        );

  if (
    approvalScope?.connectionRevision !== undefined &&
    applied?.duplicate &&
    (applied.effect.status === "intended" || applied.effect.status === "approved") &&
    !approvalRoutesMatch(
      approvalRequestRoute(applied.effect.request, CATALOG_APPROVAL_TOOL),
      approvalRequestRoute(effectRequest, CATALOG_APPROVAL_TOOL),
    )
  ) {
    return {
      result: refusal(
        "connector_connection_changed",
        "The MCP connection changed before the call could run.",
      ),
    };
  }

  // Refuse a repeat of a tool the user denied earlier in this run. Refusals carry a result,
  // so only real denies match. A stored row is checked only while it still waits for an
  // answer. web_fetch and secret_request target one site per call; request_secret and
  // connect_app name their own target.
  // Browsing goes on after a denied purchase: a purchase is checked against earlier denied purchases
  // on the same site, and other page work against earlier denied page work that bought nothing.
  const pageAction = PURCHASE_CHECKED_TOOLS.has(name);
  const repeatChecked =
    applied &&
    (!applied.duplicate || applied.effect.status === "intended") &&
    !["web_fetch", "secret_request", "request_secret", "connect_app"].includes(name);
  const deniedEarlier = repeatChecked
    ? (
        await deps.prisma.externalEffect.findMany({
          where: { runId, status: "denied", kind: replayEffectToolName },
          select: { request: true, result: true },
        })
      ).flatMap((effect) =>
        effect.result == null &&
        (!pageAction ||
          purchaseApprovalOf(
            (effect.request as { purchaseApproval?: unknown } | null)?.purchaseApproval,
          )?.site === purchase?.site)
          ? [
              boundDirectApprovalDetails(effect.request, CATALOG_APPROVAL_TOOL)?.args ??
                effect.request,
            ]
          : [],
      )
    : [];
  if (
    applied &&
    repeatsDeniedAction({ toolName: replayEffectToolName, args, denied: deniedEarlier })
  ) {
    await deps.prisma.externalEffect.updateMany({
      where: { id: applied.effect.id, status: "intended" },
      data: { status: "denied", result: { refused: "repeat" } },
    });
    return { result: refusal("action_denied_repeat", DENIED_ACTION_ERROR) };
  }

  // The effect pins the prompt used for the preview. Auto Review and the eventual write must
  // use that same prompt, even when an earlier attempt already recorded a verdict.
  const routineBaseline =
    name === "schedule_update" && textEditsGiven(args.promptEdits) && needsApprovalEarly && applied
      ? readJsonColumn(
          RoutineEditRequestSchema,
          applied.effect.request,
          { table: "ExternalEffect", column: "request", id: applied.effect.id },
          "reject",
        ).expected
      : undefined;
  const runAutoReview = async () => {
    const judged = await reviewToolCall(ctx, {
      name,
      args,
      routinePrompt: routineBaseline?.prompt,
      connectorKind,
      newSiteUrl: siteGate === "new" ? fetchUrl : newPageUrl,
      savedContextWrite: savedContextWriteReviewed,
      ownComputerAction: ownComputerActionReviewed && !newPageUrl,
      // Only a page the gate knows this call types into; one that may have changed shows none.
      pageUrl: name === "browser_act" ? pageUrl : undefined,
      matchingRules: approvalResolved.matchingRules,
      gated,
      applied,
      injectedReview,
      checker,
      reviewSettings,
      memberChecker,
    });
    if (!judged) return;
    reviewReason = judged.reason;
    gateDecision = judged.decision;
    passedByReview = judged.decision === "allow";
  };

  if (applied && plan === "judge" && (injectedReview || checker)) {
    if (!applied.duplicate) {
      await runAutoReview();
    } else {
      const priorDecision = applied.effect.reviewDecision;
      if (priorDecision === "ask" || priorDecision === "error") {
        reviewReason =
          typeof applied.effect.reviewReason === "string" ? applied.effect.reviewReason : undefined;
        gateDecision = "ask";
      } else if (priorDecision === "pass") {
        reviewReason =
          typeof applied.effect.reviewReason === "string" ? applied.effect.reviewReason : undefined;
        gateDecision = "allow";
        passedByReview = true;
      } else {
        await runAutoReview();
      }
    }
  } else if (applied?.duplicate && plan === "ask") {
    gateDecision = "ask";
  }
  if (context.signal.aborted) return { result: pauseForApproval(ctx) };

  const needsApproval = gateDecision === "ask";
  const call = createToolCall(ctx, {
    name,
    args: routineBaseline && !needsApproval ? { ...args, expected: routineBaseline } : args,
    executionId,
    observer,
    connectorCall,
    effectKey,
    applied,
    nextApprovedTool,
    bypassApproval: gateDecision === "allow" && gated,
    spend: spends,
  });
  const card = {
    reviewReason,
    summary: request.fleetSummary,
    batch: connectorTool?.batch,
    // A standing rule from this card would allow attachments without changing screen permissions.
    onceOnly: asksEveryTime || explicitApproval || attachesScreenshot,
    outgoingDraft: connectorTool?.outgoingDraft,
    allowOutgoingDraft:
      Boolean(connectorTool?.outgoingDraft || connectorTool?.batch?.outgoingDrafts) &&
      ctx.source.ownerStartedRun &&
      !ctx.source.messagingChannelRun &&
      !ctx.thread.groupId,
  };

  if (applied?.duplicate) {
    const gate = resolveDuplicateEffectGate(applied.effect, name);
    if (gate.action === "return") {
      if (name === "request_secret") {
        const replacementSecret = await deps.prisma.secret.findFirst({
          where: {
            spaceId: run.spaceId,
            userId: run.userId,
            kind: runSecretKind(runId),
          },
          select: { id: true, createdAt: true },
        });
        if (!replacementSecret) return { result: gate.result, replayed: true };
        // Crash between persist and delete leaves the same OTP row. Do not
        // resubmit it to the connector; only newer rows are replacements.
        const effectUpdatedAt = applied.effect.updatedAt;
        if (
          !(effectUpdatedAt instanceof Date) ||
          resolveCompletedSecretLeftover({
            secretCreatedAt: replacementSecret.createdAt,
            effectUpdatedAt,
          }) === "drop_leftover"
        ) {
          await deps.prisma.secret.delete({
            where: { id: replacementSecret.id },
          });
          return { result: gate.result, replayed: true };
        }
      } else {
        return { result: gate.result, replayed: true };
      }
    }
    if (gate.action === "paused") {
      if (name === "request_secret") {
        const current = await deps.prisma.run.findUnique({
          where: { id: runId },
          select: { status: true },
        });
        if (current?.status === "waiting_input") {
          return { result: pauseForSecret(ctx) };
        }
        // An intended secret request resumes protected entry below, including
        // recovery after action approval but before the card was committed.
      } else if (!needsApproval) {
        const early = await call.claimOrReturn("intended");
        if (early !== undefined) return { result: early, replayed: true };
      } else {
        const current = await deps.prisma.run.findUnique({
          where: { id: runId },
          select: { status: true },
        });
        if (current?.status === "waiting_input") {
          return { result: pauseForApproval(ctx) };
        }
        return { result: await requestApproval(ctx, call, card) };
      }
    } else if (gate.action === "uncertain") {
      return {
        result: await settleToolUncertainty(ctx, call, applied.effect.id, gate.toolName),
        replayed: true,
      };
    } else if (gate.action === "execute") {
      const early = await call.claimOrReturn("approved");
      if (early !== undefined) return { result: early, replayed: true };
    }
  } else if (needsApproval && applied) {
    return { result: await requestApproval(ctx, call, card) };
  } else if ((call.bypassApproval || attachesScreenshot) && applied) {
    const early = await call.claimOrReturn("intended");
    if (early !== undefined) return { result: early, replayed: true };
  }
  // A desktop action or a command can change the page the page browser last reported.
  if (name === "open_path" || name === "launch_app" || name === "computer_act" || name === "shell")
    ctx.state.pageUrlUncertain = true;
  // Past the gate: this destination is now one the run was given. A search result's exact
  // URL trusts only that URL, never the rest of its site, and a URL Auto Review passed (judged on
  // what that URL carries) trusts nothing beyond itself: the site's next URL is judged again.
  if (fetchSite && siteGate === "new" && !passedByReview)
    (await ctx.trust.loadTrustedSites()).add(fetchSite);
  if (viaConnector) {
    const trusted = await ctx.trust.loadTrustedConnectors();
    for (const trust of connectorTrusts) trusted.add(trust);
  }
  return { call };
}

function blockingRuleSuffix(resolved: ReturnType<typeof resolveActionApprovalForTools>): string {
  const labels = decisiveActionApprovalRules(resolved).map((rule) => {
    const value = rule.matchValue.trim().replace(/\s+/g, " ");
    return JSON.stringify(
      approvalRuleLabel(
        rule.matchKind === "connection_tool" ? rule : { ...rule, matchValue: value },
      ),
    );
  });
  if (labels.length === 0) return "";
  return ` by the saved ${labels.length === 1 ? "rule" : "rules"} ${labels.join(", ")}`;
}

function createToolCall(
  ctx: RunContext,
  fields: Omit<ToolCall, "claimedEffect" | "persistEffectResult" | "finish" | "claimOrReturn">,
): ToolCall {
  const { deps } = ctx;
  const { name, args, applied } = fields;
  const call: ToolCall = {
    ...fields,
    claimedEffect: false,
    persistEffectResult: (result, tx) =>
      applied
        ? completeEffect(
            tx ?? deps.prisma,
            applied.effect.id,
            call.claimedEffect ? "executing" : "intended",
            result,
          )
        : Promise.resolve(true),
    finish: async (result) =>
      (await call.persistEffectResult(result)) ? result : uncertainEffectResult(name, args),
    claimOrReturn: async (from) => {
      if (await claimEffect(deps, ctx.runId, applied!.effect.id, from)) {
        call.claimedEffect = true;
        return undefined;
      }
      const current = await deps.prisma.externalEffect.findUnique({
        where: { id: applied!.effect.id },
      });
      if (current) {
        const retryGate = resolveDuplicateEffectGate(current, name);
        if (retryGate.action === "return") return retryGate.result;
        if (retryGate.action === "uncertain") {
          return settleToolUncertainty(ctx, call, applied!.effect.id, name);
        }
      }
      throw uncertainEffectError(name);
    },
  };
  return call;
}

async function settleToolUncertainty(
  ctx: RunContext,
  call: ToolCall,
  effectId: string,
  toolName: string,
) {
  if (call.name === "generate_image" || call.name === "generate_video") {
    const recovered = await callMediaTool(ctx, call, true);
    if (
      recovered !== undefined &&
      (await completeEffect(ctx.deps.prisma, effectId, "executing", recovered))
    )
      return recovered;
  }
  if (call.name === PHONE_APP_USAGE_TOOL) {
    // The phone's answer or the expiry settles the effect; a restarted run waits for it.
    const recovered = await resumeDeviceInvocation(ctx.deps, effectId, ctx.context.signal);
    if (recovered !== undefined) return recovered;
  }
  if (call.name === "service_call") {
    const recovered = await callPaidService(ctx, call).catch(() => undefined);
    // Only an answer the provider settled carries a cost; anything else stays uncertain.
    if (
      recovered &&
      "cost_usd" in recovered &&
      (await completeEffect(ctx.deps.prisma, effectId, "executing", recovered))
    )
      return recovered;
  }
  return settleUncertainEffect(ctx.deps.prisma, effectId, toolName, call.args);
}

/** Ask the owner through an approval card. Parallel calls share the first call's pause. */
function requestApproval(ctx: RunContext, call: ToolCall, card: ApprovalCardOptions) {
  const { approval } = ctx.state;
  // Parallel calls can need approval at once. Only the first saves the turn and shows
  // its card; the others wait for that pause. Otherwise a later call's save could make
  // the turn resume a call other than the one the user approved.
  if (approval.request) return approval.request.then(() => pauseForApproval(ctx));
  approval.request = showApprovalCard(ctx, call, card);
  return approval.request;
}

async function showApprovalCard(ctx: RunContext, call: ToolCall, card: ApprovalCardOptions) {
  const { deps, run, runId, bot, thread } = ctx;
  const { name, args, executionId, applied } = call;
  if (!(await renewRunLease(deps, runId, ctx.workerId, ctx.fence))) {
    // Another worker owns the run now; exit without leaving a local pause card.
    return pauseForApproval(ctx);
  }
  if (ctx.replyMode === "chat") {
    // Keep narration above the card so it reads as context for the approval.
    await publishNarrationBeforeAsk(ctx);
  }
  await ctx.computer.checkpoint.flush();
  await persistTurnCheckpoint(ctx, executionId);
  await ctx.settleRunningHelpers();
  const paused = await deps.events.pauseRunForInput({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId,
    attemptId: ctx.attempt.id,
    leaseOwner: ctx.workerId,
    leaseFence: ctx.fence,
    onPaused: async (tx) => {
      await scheduleRunSecretsExpiry(deps.jobs, runId)(tx);
      await scheduleApprovalExpiry(deps.jobs, tx, {
        trigger: run.trigger,
        runId,
        effectId: applied!.effect.id,
      });
    },
    blocks: [
      buildApprovalAskBlock(
        applied!.effect.id,
        name,
        name === "update_bot" && "previousInstructions" in args ? { ...args, botId: bot.id } : args,
        ctx.secrets,
        card,
      ),
    ],
  });
  // pauseRunForInput returning false after a successful renew means the run row no
  // longer matches this worker. Exiting via pauseForApproval() would leave the run
  // stuck in "running" with no ask card — fail instead so the user can retry.
  if (!paused) {
    throw new Error("Could not pause this run for approval; try sending again.");
  }
  await enqueueSteeringContinuation(deps, paused.continuationRunId);
  await reportBotMessageWait(deps, run, bot, `approve ${name}`, ctx.attempt.id);
  await notifyRun(deps, run, {
    kind: "help",
    title: `${displayName(bot.name, "Bot")} needs approval`,
    // Only the action, with no verb: the card's title can name a recipient or subject, and a call
    // can decline rather than allow, so both stay on the card.
    body: approvalActionName(name, args, card.batch, ctx.secrets),
    botId: bot.id,
    threadId: thread.id,
  });
  return pauseForApproval(ctx);
}
