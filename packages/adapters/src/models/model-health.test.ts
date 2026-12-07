import { MODEL_OUTPUT_CUT_ERROR } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  modelKey,
  orderByModelHealth,
  summarizeModelHealth,
} from "./model-health.js";

const NOW = new Date("2026-05-01T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

function run(overrides: Partial<Parameters<typeof summarizeModelHealth>[0][number]>) {
  return {
    status: "completed",
    error: null,
    modelProvider: "openrouter",
    modelId: "free-model",
    createdAt: minutesAgo(10),
    ...overrides,
  };
}

describe("summarizeModelHealth", () => {
  it("calls a refused key dead and says when it will be tried again", () => {
    const health = summarizeModelHealth(
      [run({ status: "failed", error: "401 {\"error\":{\"message\":\"Invalid API key\"}}" })],
      NOW,
    );
    const entry = health.get(modelKey("openrouter", "free-model"));
    expect(entry?.state).toBe("dead");
    expect(entry?.reason).toBe("auth");
    expect(entry?.until?.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("returns an expired verdict to ok, because the key may have been restored", () => {
    const health = summarizeModelHealth(
      [
        run({
          status: "failed",
          error: "401 {\"error\":{\"message\":\"Invalid API key\"}}",
          createdAt: minutesAgo(7 * 60),
        }),
      ],
      NOW,
    );
    expect(health.get(modelKey("openrouter", "free-model"))?.state).toBe("ok");
  });

  it("cools a rate limit instead of killing the model", () => {
    const health = summarizeModelHealth(
      [run({ status: "failed", error: "429 {\"error\":{\"message\":\"Rate limit exceeded\"}}" })],
      NOW,
    );
    const entry = health.get(modelKey("openrouter", "free-model"));
    expect(entry?.state).toBe("cooling");
    expect(entry?.reason).toBe("rate");
  });

  it("avoids a model that keeps producing unusable output, and only after three tries", () => {
    const two = summarizeModelHealth(
      [
        run({ status: "failed", error: MODEL_OUTPUT_CUT_ERROR, createdAt: minutesAgo(20) }),
        run({ status: "failed", error: MODEL_OUTPUT_CUT_ERROR, createdAt: minutesAgo(30) }),
      ],
      NOW,
    );
    expect(two.get(modelKey("openrouter", "free-model"))?.state).toBe("ok");

    const three = summarizeModelHealth(
      [
        run({ status: "failed", error: MODEL_OUTPUT_CUT_ERROR, createdAt: minutesAgo(20) }),
        run({ status: "failed", error: MODEL_OUTPUT_CUT_ERROR, createdAt: minutesAgo(30) }),
        run({ status: "failed", error: MODEL_OUTPUT_CUT_ERROR, createdAt: minutesAgo(40) }),
      ],
      NOW,
    );
    expect(three.get(modelKey("openrouter", "free-model"))?.state).toBe("unstable");
  });

  it("counts successes and failures per provider and model", () => {
    const health = summarizeModelHealth(
      [
        run({}),
        run({ createdAt: minutesAgo(5) }),
        run({
          modelId: "other",
          status: "failed",
          error: "429 {\"error\":{\"message\":\"Rate limit exceeded\"}}",
        }),
        // A run that never reached a model says nothing about any model.
        run({ modelProvider: null, modelId: null, status: "failed", error: "boom" }),
      ],
      NOW,
    );
    expect(health.get(modelKey("openrouter", "free-model"))?.successes).toBe(2);
    expect(health.get(modelKey("openrouter", "other"))?.failures).toBe(1);
    expect(health.size).toBe(2);
  });
});

describe("orderByModelHealth", () => {
  const choices = [
    { provider: "openrouter", modelId: "dead-model" },
    { provider: "openrouter", modelId: "live-model" },
    { provider: "openrouter", modelId: "cool-model" },
  ];

  it("leads with a model that answers, then the cooling one, then the dead", () => {
    const health = summarizeModelHealth(
      [
        run({
          modelId: "dead-model",
          status: "failed",
          error: "401 {\"error\":{\"message\":\"Invalid API key\"}}",
        }),
        run({
          modelId: "cool-model",
          status: "failed",
          error: "429 {\"error\":{\"message\":\"Rate limit exceeded\"}}",
        }),
        run({ modelId: "live-model" }),
      ],
      NOW,
    );
    expect(orderByModelHealth(choices, health).map((choice) => choice.modelId)).toEqual([
      "live-model",
      "cool-model",
      "dead-model",
    ]);
  });

  it("keeps the member's order when every model is healthy", () => {
    expect(orderByModelHealth(choices, new Map()).map((choice) => choice.modelId)).toEqual([
      "dead-model",
      "live-model",
      "cool-model",
    ]);
  });

  it("still offers a dead model rather than nothing when the rest are dead too", () => {
    const health = summarizeModelHealth(
      [
        run({
          modelId: "dead-model",
          status: "failed",
          error: "401 {\"error\":{\"message\":\"Invalid API key\"}}",
        }),
        run({
          modelId: "live-model",
          status: "failed",
          error: "401 {\"error\":{\"message\":\"Invalid API key\"}}",
        }),
      ],
      NOW,
    );
    expect(orderByModelHealth(choices, health).map((choice) => choice.modelId)).toEqual([
      "cool-model",
      "dead-model",
      "live-model",
    ]);
  });
});
