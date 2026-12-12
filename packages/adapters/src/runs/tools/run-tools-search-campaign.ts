import {
  advanceCampaign,
  CAMPAIGN_MAX_PROBES,
  openSearchCampaign,
  recordLeadResult,
  searchCampaign,
} from "@rakazo/db";
import { planWave, estimateRemainingMs, type CampaignState, type Lead } from "@rakazo/core";
import { z } from "zod";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

const LeadSchema = z.object({
  source: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe("web | local_files | account | history | memory | owner"),
  target: z.string().trim().min(1).max(500),
  why: z.string().trim().max(300).optional(),
  cost: z.number().int().min(1).max(5).optional(),
  priority: z.number().int().min(1).max(3).optional(),
});

const OpenSchema = z.object({
  goal: z.string().trim().min(1).max(500),
  budgetProbes: z.number().int().min(1).max(CAMPAIGN_MAX_PROBES).optional(),
  budgetTokens: z.number().int().min(1).optional(),
  leads: z.array(LeadSchema).max(50).optional(),
});

const NextWaveSchema = z.object({ campaignId: z.string().min(1) });

const ResultSchema = z.object({
  campaignId: z.string().min(1),
  leadId: z.string().min(1),
  status: z.enum(["found", "empty", "failed", "skipped"]),
  result: z.string().max(2_000).optional(),
  probes: z.number().int().min(0).max(5).optional(),
  tokens: z.number().int().min(0).optional(),
});

const StatusSchema = z.object({
  campaignId: z.string().min(1),
  /** Only when the owner asks how long; never volunteered. */
  estimate: z.boolean().optional(),
  observedProbeMs: z.array(z.number().int().min(1)).max(50).optional(),
});

function state(campaign: {
  status: string;
  wave: number;
  budgetProbes: number;
  spentProbes: number;
  budgetTokens: number;
  spentTokens: number;
}): CampaignState {
  return {
    status: campaign.status,
    wave: campaign.wave,
    budgetProbes: campaign.budgetProbes,
    spentProbes: campaign.spentProbes,
    budgetTokens: campaign.budgetTokens,
    spentTokens: campaign.spentTokens,
  };
}

function plain(campaign: {
  id: string;
  status: string;
  stoppedReason?: string | null;
  wave: number;
  budgetProbes: number;
  budgetTokens: number;
  spentProbes: number;
  spentTokens: number;
  emptyWaves: number;
}) {
  return {
    id: campaign.id,
    status: campaign.status,
    stoppedReason: campaign.stoppedReason ?? null,
    wave: campaign.wave,
    probes: `${campaign.spentProbes}/${campaign.budgetProbes}`,
    tokens: `${campaign.spentTokens}/${campaign.budgetTokens}`,
    emptyWaves: campaign.emptyWaves,
  };
}

/** Open a bounded search: a goal, a budget, and the leads worth probing first. */
async function openCampaign(ctx: RunContext, call: ToolCall) {
  const parsed = OpenSchema.safeParse(call.args);
  if (!parsed.success)
    return call.finish({
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" "),
    });
  const campaign = await openSearchCampaign(ctx.deps.prisma, {
    spaceId: ctx.run.spaceId,
    userId: ctx.run.userId,
    botId: ctx.run.botId,
    ...parsed.data,
  });
  if (!campaign) return call.finish({ error: "The search campaign could not be opened." });
  return call.finish({
    campaign: plain(campaign),
    note: "Probe the leads, record each result, then ask for the next wave. The budget ends the search, not the calendar.",
  });
}

/** The next small wave, or the reason the campaign stops. */
async function nextWave(ctx: RunContext, call: ToolCall) {
  const parsed = NextWaveSchema.safeParse(call.args);
  if (!parsed.success) return call.finish({ error: "campaignId is required." });
  const campaign = await searchCampaign(
    ctx.deps.prisma,
    { spaceId: ctx.run.spaceId, userId: ctx.run.userId },
    parsed.data.campaignId,
  );
  if (!campaign) return call.finish({ error: "No such campaign for this owner." });
  const leads: Lead[] = campaign.leads.map((lead) => ({
    id: lead.id,
    source: lead.source,
    target: lead.target,
    priority: lead.priority,
    cost: lead.cost,
    status: lead.status,
  }));
  const planned = planWave(state(campaign), leads, {
    consecutiveEmptyWaves: campaign.emptyWaves,
  });
  if (planned.stop) {
    await advanceCampaign(ctx.deps.prisma, campaign.id, {
      close: planned.stop,
      now: ctx.deps.now?.() ?? new Date(),
    });
    return call.finish({ wave: planned.wave, leads: [], stop: planned.stop });
  }
  await advanceCampaign(ctx.deps.prisma, campaign.id, { wave: planned.wave });
  return call.finish({ wave: planned.wave, leads: planned.leads, probes: planned.probes });
}

/** One probe is done: what it found, and what it cost. */
async function leadResult(ctx: RunContext, call: ToolCall) {
  const parsed = ResultSchema.safeParse(call.args);
  if (!parsed.success)
    return call.finish({
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" "),
    });
  const written = await recordLeadResult(ctx.deps.prisma, {
    ...parsed.data,
    now: ctx.deps.now?.() ?? new Date(),
  });
  if (!written) return call.finish({ error: "The result could not be recorded." });
  return call.finish({ lead: written.lead, campaign: plain(written.campaign) });
}

/** Where the campaign stands; a time estimate only when the owner asked for one. */
async function campaignStatus(ctx: RunContext, call: ToolCall) {
  const parsed = StatusSchema.safeParse(call.args);
  if (!parsed.success) return call.finish({ error: "campaignId is required." });
  const campaign = await searchCampaign(
    ctx.deps.prisma,
    { spaceId: ctx.run.spaceId, userId: ctx.run.userId },
    parsed.data.campaignId,
  );
  if (!campaign) return call.finish({ error: "No such campaign for this owner." });
  const estimateMs = parsed.data.estimate
    ? estimateRemainingMs(state(campaign), parsed.data.observedProbeMs ?? [])
    : undefined;
  return call.finish({
    campaign: plain(campaign),
    openLeads: campaign.leads.filter((lead) => lead.status === "new").length,
    found: campaign.leads.filter((lead) => lead.status === "found").length,
    ...(parsed.data.estimate
      ? {
          estimateMs,
          estimateNote:
            estimateMs === null
              ? "No probe has finished yet, so there is no estimate to give."
              : undefined,
        }
      : {}),
  });
}

/** A bounded search: a goal, a budget, waves of leads, and a reason to stop. */
export const searchCampaignTools: ToolHandlers = {
  open_search_campaign: openCampaign,
  next_search_wave: nextWave,
  record_lead_result: leadResult,
  search_campaign_status: campaignStatus,
};
