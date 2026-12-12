import type { Prisma, PrismaClient } from "../database/client.js";

type Tx = Prisma.TransactionClient | PrismaClient;

/** A partial test client may not carry the tables; production always does. */
function campaignsIn(tx: Tx) {
  return (tx as Tx & { searchCampaign?: Tx["searchCampaign"] }).searchCampaign;
}
function leadsIn(tx: Tx) {
  return (tx as Tx & { searchLead?: Tx["searchLead"] }).searchLead;
}

export type LeadInput = {
  source: string;
  target: string;
  why?: string;
  cost?: number;
  priority?: number;
};

export type CampaignInput = {
  spaceId: string;
  userId: string;
  botId: string;
  goal: string;
  budgetProbes?: number;
  budgetTokens?: number;
  leads?: LeadInput[];
};

export const CAMPAIGN_MAX_PROBES = 40;
export const CAMPAIGN_MAX_TOKENS = 2_000_000;

function clamp(value: number | undefined, fallback: number, max: number) {
  if (value === undefined) return fallback;
  return Math.max(1, Math.min(max, Math.round(value)));
}

/** Open a campaign with its first leads. Nothing is probed here; this only states the bounds. */
export async function openSearchCampaign(tx: Tx, input: CampaignInput) {
  const campaigns = campaignsIn(tx);
  const leads = leadsIn(tx);
  if (!campaigns || !leads) return null;
  const campaign = await campaigns.create({
    data: {
      spaceId: input.spaceId,
      userId: input.userId,
      botId: input.botId,
      goal: input.goal.trim().slice(0, 500),
      budgetProbes: clamp(input.budgetProbes, 12, CAMPAIGN_MAX_PROBES),
      budgetTokens: clamp(input.budgetTokens, 200_000, CAMPAIGN_MAX_TOKENS),
    },
    select: {
      id: true,
      goal: true,
      status: true,
      stoppedReason: true,
      wave: true,
      budgetProbes: true,
      budgetTokens: true,
      spentProbes: true,
      spentTokens: true,
      emptyWaves: true,
    },
  });
  const add = (input.leads ?? []).slice(0, 50);
  if (add.length) {
    await leads.createMany({
      data: add.map((lead) => ({
        campaignId: campaign.id,
        source: lead.source.slice(0, 40),
        target: lead.target.trim().slice(0, 500),
        why: (lead.why ?? "").trim().slice(0, 300),
        cost: clamp(lead.cost, 1, 5),
        priority: Math.max(1, Math.min(3, Math.round(lead.priority ?? 2))),
      })),
    });
  }
  return campaign;
}

/** One campaign with its leads, scoped to the owner so one space cannot read another's search. */
export async function searchCampaign(
  tx: Tx,
  scope: { spaceId: string; userId: string },
  campaignId: string,
) {
  const campaigns = campaignsIn(tx);
  if (!campaigns) return null;
  return campaigns.findFirst({
    where: { id: campaignId, ...scope },
    include: { leads: { orderBy: [{ priority: "desc" }, { createdAt: "asc" }] } },
  });
}

/**
 * The result of one probe: the lead closes, the campaign pays for it, and a run of empties is
 * counted so the next wave can stop instead of roaming.
 */
export async function recordLeadResult(
  tx: Tx,
  input: {
    campaignId: string;
    leadId: string;
    status: "found" | "empty" | "failed" | "skipped";
    result?: string;
    probes?: number;
    tokens?: number;
    now?: Date;
  },
) {
  const campaigns = campaignsIn(tx);
  const leads = leadsIn(tx);
  if (!campaigns || !leads) return null;
  const now = input.now ?? new Date();
  const probes = Math.max(0, Math.round(input.probes ?? 1));
  const tokens = Math.max(0, Math.round(input.tokens ?? 0));
  const lead = await leads.update({
    where: { id: input.leadId },
    data: {
      status: input.status,
      result: input.result ? input.result.slice(0, 2_000) : null,
      observedAt: now,
    },
    select: { id: true, status: true, target: true },
  });
  const campaign = await campaigns.update({
    where: { id: input.campaignId },
    data: {
      spentProbes: { increment: probes },
      spentTokens: { increment: tokens },
      emptyWaves: input.status === "found" ? 0 : { increment: 1 },
    },
    select: {
      id: true,
      status: true,
      wave: true,
      budgetProbes: true,
      budgetTokens: true,
      spentProbes: true,
      spentTokens: true,
      emptyWaves: true,
    },
  });
  return { lead, campaign };
}

/** Move the campaign to the next wave, or close it with the reason the planner gave. */
export async function advanceCampaign(
  tx: Tx,
  campaignId: string,
  input: { wave?: number; close?: string; now?: Date },
) {
  const campaigns = campaignsIn(tx);
  if (!campaigns) return null;
  const now = input.now ?? new Date();
  return campaigns.update({
    where: { id: campaignId },
    data: input.close
      ? { status: "done", stoppedReason: input.close.slice(0, 200), endedAt: now }
      : { wave: input.wave ?? { increment: 1 } },
    select: {
      id: true,
      status: true,
      stoppedReason: true,
      wave: true,
      budgetProbes: true,
      budgetTokens: true,
      spentProbes: true,
      spentTokens: true,
      emptyWaves: true,
      startedAt: true,
      endedAt: true,
    },
  });
}
