import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { HeartbeatDeps } from "./heartbeat.js";
import { heartbeatRoutes } from "./heartbeat.js";

const originalKey = process.env.RAKAZO_HEARTBEAT_KEY;

afterEach(() => {
  if (originalKey === undefined) delete process.env.RAKAZO_HEARTBEAT_KEY;
  else process.env.RAKAZO_HEARTBEAT_KEY = originalKey;
});

const deps = (overrides: Partial<HeartbeatDeps> = {}): HeartbeatDeps => ({
  database: async () => true,
  lastCompletedRun: async () => new Date("2026-11-27T01:02:03.000Z"),
  lastModelUses: async () => [
    { provider: "openai", model: "gpt-5", at: "2026-11-27T01:00:00.000Z" },
  ],
  runningRuns: async () => ({ count: 2, oldestAgeSec: 91 }),
  ...overrides,
});

describe("heartbeat route", () => {
  it("publishes numbers only and signs them when a key is configured", async () => {
    process.env.RAKAZO_HEARTBEAT_KEY = "test-signing-key";
    const response = await heartbeatRoutes(deps()).request("/heartbeat");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      v: 1,
      db: true,
      lastRunAt: "2026-11-27T01:02:03.000Z",
      lastModelUses: [{ provider: "openai", model: "gpt-5", at: "2026-11-27T01:00:00.000Z" }],
      runningRuns: 2,
      oldestRunningAgeSec: 91,
    });
    expect(typeof body.roleMode).toBe("string");
    expect(typeof body.roleRoles).toBe("number");
    expect(typeof body.roleBots).toBe("number");
    const signature = body.sig;
    expect(typeof signature).toBe("string");
    delete body.sig;
    const expected = createHmac("sha256", "test-signing-key")
      .update(JSON.stringify(body))
      .digest("hex");
    expect(signature).toBe(expected);
    expect(JSON.stringify(body)).not.toContain("sk-");
    expect(JSON.stringify(body)).not.toContain("/home/");
  });

  it("reports a dead database and absent runs honestly", async () => {
    delete process.env.RAKAZO_HEARTBEAT_KEY;
    const response = await heartbeatRoutes(
      deps({
        database: async () => {
          throw new Error("offline");
        },
        lastCompletedRun: async () => null,
        lastModelUses: async () => [],
      }),
    ).request("/heartbeat");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.db).toBe(false);
    expect(body.lastRunAt).toBeNull();
    expect(body.lastModelUses).toEqual([]);
    expect(body.sig).toBeNull();
  });
});
