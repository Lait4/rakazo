/**
 * A bounded search, planned in code rather than in a model's head. The internet is an ocean, not a
 * sea: a campaign names a goal and a budget, and every wave is a small set of leads chosen by
 * priority then cost until the budget or the returns end it. Nothing here calls a model.
 */

export type StopReason =
  | "closed"
  | "budget-probes"
  | "budget-tokens"
  | "no-leads"
  | "yield-below-cost";

export type CampaignState = {
  status: string;
  wave: number;
  budgetProbes: number;
  spentProbes: number;
  budgetTokens: number;
  spentTokens: number;
};

export type Lead = {
  id: string;
  source: string;
  target: string;
  priority: number;
  cost: number;
  status: string;
};

export type WavePlan = {
  /** Leads to run now; empty when the campaign stops. */
  leads: Lead[];
  /** The wave number this plan starts. */
  wave: number;
  probes: number;
  stop?: StopReason;
};

/** A few at a time: a wide fan-out buys noise and tokens, not truth. */
export const MAX_WAVE_SIZE = 3;

/**
 * Empty probes in a row after which the patch is exhausted. Counted per probe, so the threshold is
 * slightly more than one full wave of three.
 */
export const EMPTY_WAVES_BEFORE_STOP = 4;

export function planWave(
  state: CampaignState,
  leads: readonly Lead[],
  options: { maxWaveSize?: number; consecutiveEmptyWaves?: number } = {},
): WavePlan {
  const wave = state.wave + 1;
  const maxWaveSize = options.maxWaveSize ?? MAX_WAVE_SIZE;
  if (state.status !== "open") return { leads: [], wave, probes: 0, stop: "closed" };
  if (state.spentProbes >= state.budgetProbes) {
    return { leads: [], wave, probes: 0, stop: "budget-probes" };
  }
  if (state.spentTokens >= state.budgetTokens) {
    return { leads: [], wave, probes: 0, stop: "budget-tokens" };
  }
  if ((options.consecutiveEmptyWaves ?? 0) >= EMPTY_WAVES_BEFORE_STOP) {
    return { leads: [], wave, probes: 0, stop: "yield-below-cost" };
  }
  const candidates = leads
    .filter((lead) => lead.status === "new")
    .sort((a, b) => b.priority - a.priority || a.cost - b.cost || a.id.localeCompare(b.id));
  if (!candidates.length) return { leads: [], wave, probes: 0, stop: "no-leads" };

  const chosen: Lead[] = [];
  let probes = 0;
  for (const lead of candidates) {
    if (chosen.length >= maxWaveSize) break;
    if (state.spentProbes + probes + lead.cost > state.budgetProbes) break;
    chosen.push(lead);
    probes += lead.cost;
  }
  if (!chosen.length) return { leads: [], wave, probes: 0, stop: "budget-probes" };
  return { leads: chosen, wave, probes };
}

/**
 * How much longer, asked only when the owner asks. Built from observed probe durations, never a
 * fixed promise: with no history there is no estimate, and the answer says so.
 */
export function estimateRemainingMs(
  state: CampaignState,
  observedProbeMs: readonly number[],
): number | null {
  if (state.status !== "open") return 0;
  const remaining = Math.max(0, state.budgetProbes - state.spentProbes);
  if (!remaining) return 0;
  const sample = observedProbeMs.filter((ms) => ms > 0);
  if (!sample.length) return null;
  const average = sample.reduce((sum, ms) => sum + ms, 0) / sample.length;
  return Math.round(remaining * average);
}
