/**
 * The three levels above a snapshot: what is about to happen, what a change would do, and whether
 * the model itself was right last time.
 *
 * All three are pure functions over the runtime model so their arithmetic can be tested without a
 * database. Each warning carries its numbers; a warn without a number is not allowed here, because
 * "the team looks overloaded" is exactly the kind of claim the chief must not make.
 */
import type { RuntimeModel } from "./runtime-model.js";

export type Forecast = {
  kind: "queue" | "cost" | "bot_collapse" | "stuck_run" | "tool_failing";
  /** One sentence with the numbers that produced it. */
  claim: string;
  /** When it lands, in minutes from now, when the rate allows an estimate. */
  inMinutes: number | null;
};

const MIN_QUEUE_ALARM_MINUTES = 180;
const COST_ALARM_RATIO = 1.0;

/** What the current rates lead to, with each claim tied to the number that produced it. */
export function forecastRuntime(model: RuntimeModel): Forecast[] {
  const out: Forecast[] = [];

  const oldestTicket = model.queues.oldestTicketMinutes;
  if (
    oldestTicket !== null &&
    oldestTicket >= MIN_QUEUE_ALARM_MINUTES &&
    model.queues.ticketsOpen > 1
  ) {
    out.push({
      kind: "queue",
      claim: `${model.queues.ticketsOpen} tickets are open and the oldest has waited ${oldestTicket}m, so the queue is not draining at the current rate.`,
      inMinutes: oldestTicket,
    });
  }

  const cap = model.cost.capUsd;
  const projected = model.cost.projectedDayUsd;
  if (cap !== null && cap > 0 && projected !== null && projected >= cap * COST_ALARM_RATIO) {
    const used = model.cost.todayUsd;
    const over = projected - cap;
    out.push({
      kind: "cost",
      claim: `$${used.toFixed(4)} spent today projects to $${projected} by midnight against a $${cap} cap, $${over.toFixed(4)} over.`,
      inMinutes: used > 0 ? Math.max(1, Math.round(((cap - used) / (used || 1)) * 24 * 60)) : null,
    });
  }

  for (const bot of model.bots) {
    if (bot.state === "stuck" && bot.runningMinutes !== null) {
      out.push({
        kind: "stuck_run",
        claim: `${bot.name} has been in one run for ${bot.runningMinutes}m and has produced no result yet.`,
        inMinutes: 0,
      });
    }
    if (bot.runs >= 4 && bot.successRate !== null && bot.successRate <= 0.5) {
      out.push({
        kind: "bot_collapse",
        claim: `${bot.name} failed ${bot.failed} of ${bot.runs} runs in the last week (${Math.round(bot.successRate * 100)}% success), so more work sent there is likely to fail the same way.`,
        inMinutes: null,
      });
    }
  }

  for (const tool of model.tools) {
    if (tool.calls >= 5 && tool.successRate !== null && tool.successRate <= 0.6) {
      out.push({
        kind: "tool_failing",
        claim: `${tool.name} failed ${tool.failed} of ${tool.calls} calls in the last 24h (${Math.round(tool.successRate * 100)}% ok).`,
        inMinutes: null,
      });
    }
  }

  return out;
}

export function formatForecast(forecasts: Forecast[]): string {
  if (!forecasts.length)
    return "Forecast: nothing in the current numbers points to a break in the next day.";
  return [
    "Forecast (from the numbers above, not from a bot's opinion):",
    ...forecasts.map((forecast) => `- ${forecast.claim}`),
  ].join("\n");
}

export type Change =
  | { kind: "add_team"; name: string; bots: number }
  | { kind: "add_bot"; team: string | null }
  | { kind: "share_tool"; tool: string; bots: number };

export type Simulation = {
  change: Change;
  /** What has to be true for this simulation to mean anything. */
  assumptions: string[];
  effects: Array<{ name: string; before: number | null; after: number | null; unit: string }>;
  warnings: string[];
  overlapsWith: string[];
};

/**
 * Run a proposed change against the current numbers before ordering it. It does not invent a
 * hidden model: every effect is a ratio of numbers already in the snapshot, and an effect that
 * cannot be computed from them is reported as unknown rather than guessed.
 */
export function simulateChange(model: RuntimeModel, change: Change): Simulation {
  const assumptions: string[] = [];
  const effects: Simulation["effects"] = [];
  const warnings: string[] = [];
  const overlapsWith: string[] = [];

  const botsNow = model.bots.length;
  const newBots = change.kind === "add_team" ? change.bots : change.kind === "add_bot" ? 1 : 0;
  const botsAfter = botsNow + newBots;

  if (newBots > 0) {
    assumptions.push(
      "a new bot costs what an average bot costs today, and takes the same share of the queue",
    );
    effects.push({
      name: "bots",
      before: botsNow,
      after: botsAfter,
      unit: "bots",
    });
    const perBotToday = model.cost.runsToday ? model.cost.todayUsd / model.cost.runsToday : null;
    effects.push({
      name: "cost today if the new bots run like the current ones",
      before: model.cost.todayUsd,
      after:
        perBotToday === null
          ? null
          : Number((model.cost.todayUsd + perBotToday * newBots).toFixed(4)),
      unit: "usd",
    });
    if (perBotToday === null)
      warnings.push("No run cost today yet, so the cost effect is unknown.");
    if (model.cost.capUsd !== null && model.cost.capUsd > 0) {
      const after = perBotToday === null ? null : model.cost.todayUsd + perBotToday * newBots;
      if (after !== null && after > model.cost.capUsd)
        warnings.push(
          `That projects $${after.toFixed(4)} against a $${model.cost.capUsd} daily cap.`,
        );
    }
    if (model.teams.length >= 19) warnings.push("Teams are already at the ceiling of 20.");
    const teamSizes = model.teams.map((team) => team.workers);
    const biggest = teamSizes.length ? Math.max(...teamSizes) : 0;
    if (change.kind === "add_team" && change.bots > 4)
      warnings.push(
        `A team of ${change.bots} workers exceeds the stock limit of 4 workers per team.`,
      );
    if (biggest + 1 > 4) warnings.push(`The largest team already holds ${biggest} workers.`);
  }

  if (change.kind === "share_tool") {
    const tool = model.tools.find((row) => row.name === change.tool);
    assumptions.push(
      "callers keep the same rate per bot, so contention grows with the number of bots",
    );
    if (!tool) {
      warnings.push(
        `No recorded calls for ${change.tool} in the last 24h, so contention is unknown.`,
      );
      effects.push({ name: `${change.tool} calls`, before: null, after: null, unit: "calls/24h" });
    } else {
      const perBot = botsNow ? tool.calls / botsNow : tool.calls;
      effects.push({
        name: `${change.tool} calls`,
        before: tool.calls,
        after: Math.round(perBot * (botsNow + change.bots)),
        unit: "calls/24h",
      });
      if (tool.successRate !== null && tool.successRate < 0.9)
        warnings.push(
          `${change.tool} already fails ${Math.round((1 - tool.successRate) * 100)}% of calls; sharing it spreads that failure.`,
        );
      for (const relation of model.relations) {
        if (relation.kind === "owns" && change.bots > 0) overlapsWith.push(relation.to);
      }
    }
  }

  if (model.queues.oldestTicketMinutes !== null && model.queues.oldestTicketMinutes > 240)
    warnings.push(
      `The queue already has a ticket waiting ${model.queues.oldestTicketMinutes}m; a new team adds handovers before it adds throughput.`,
    );

  return { change, assumptions, effects, warnings, overlapsWith };
}

export function formatSimulation(simulation: Simulation): string {
  const lines = [`Simulation — ${simulation.change.kind}:`];
  for (const effect of simulation.effects)
    lines.push(
      `- ${effect.name}: ${effect.before ?? "unknown"} → ${effect.after ?? "unknown"} ${effect.unit}`,
    );
  if (simulation.warnings.length) lines.push(`Warnings: ${simulation.warnings.join(" ")}`);
  else lines.push("Warnings: none from the current numbers.");
  if (simulation.assumptions.length) lines.push(`Assumes: ${simulation.assumptions.join("; ")}.`);
  return lines.join("\n");
}

export type PredictionRecord = {
  /** What the model said, as JSON text. */
  predicted: string;
  /** What was measured after the change, as JSON text; null while the change is still running. */
  actual: string | null;
  /** The tolerance the prediction was made with, for example 0.25 for 25%. */
  tolerance: number;
};

export type Calibration = {
  samples: number;
  /** Mean relative error over the pairs that could be compared. */
  meanError: number | null;
  verdict: "no_history" | "trusted" | "loose" | "wrong";
  /** What the chief should do with its own model after this record. */
  adjust: string;
};

function numbersIn(text: string | null): number[] {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.filter((v): v is number => typeof v === "number");
    if (parsed && typeof parsed === "object")
      return Object.values(parsed as Record<string, unknown>).filter(
        (v): v is number => typeof v === "number",
      );
  } catch {
    return [];
  }
  return [];
}

/**
 * Compare the model's own predictions with what happened. This is the level that keeps the model
 * honest: if it was wrong, its confidence drops rather than its claims getting louder.
 */
export function calibrationOf(records: PredictionRecord[]): Calibration {
  const pairs = records
    .filter((record) => record.actual !== null)
    .map((record) => {
      const predicted = numbersIn(record.predicted);
      const actual = numbersIn(record.actual);
      if (!predicted.length || predicted.length !== actual.length) return null;
      const errors = predicted.map((value, index) => {
        const target = actual[index] as number;
        const scale = Math.max(Math.abs(target), Math.abs(value), 1);
        return Math.abs(value - target) / scale;
      });
      return {
        error: errors.reduce((a, b) => a + b, 0) / errors.length,
        tolerance: record.tolerance,
      };
    })
    .filter((pair): pair is { error: number; tolerance: number } => pair !== null);

  if (!pairs.length)
    return {
      samples: 0,
      meanError: null,
      verdict: "no_history",
      adjust: "No prediction has been closed yet, so the model has no record of its own to trust.",
    };

  const meanError = pairs.reduce((sum, pair) => sum + pair.error, 0) / pairs.length;
  const tolerance = pairs[pairs.length - 1]!.tolerance;
  const verdict: Calibration["verdict"] =
    meanError <= tolerance ? "trusted" : meanError <= tolerance * 2 ? "loose" : "wrong";
  const adjust =
    verdict === "trusted"
      ? `Model error ${Math.round(meanError * 100)}% is inside the ${Math.round(tolerance * 100)}% tolerance; keep its weight.`
      : verdict === "loose"
        ? `Model error ${Math.round(meanError * 100)}% is up to twice the tolerance; widen the ranges and say so before ordering a change.`
        : `Model error ${Math.round(meanError * 100)}% is beyond twice the tolerance; lower this model's confidence and fall back to the last snapshot that matched reality.`;
  return { samples: pairs.length, meanError, verdict, adjust };
}
