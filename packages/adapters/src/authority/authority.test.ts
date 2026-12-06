import { afterEach, describe, expect, it, vi } from "vitest";
import { formatLedger, pathLedger, provenImpossible } from "./blocked-paths.js";
import {
  describeDelivery,
  escalationChannel,
  escalationPayload,
  postEscalation,
} from "./escalation-delivery.js";

const now = new Date("2026-12-06T12:00:00Z");
const mins = (n: number) => new Date(now.getTime() - n * 60_000);

describe("a path ledger", () => {
  it("counts distinct paths, not repeated tries on one", () => {
    const ledger = pathLedger("لاتصحي", [
      { path: "shell curl", error: "403", at: mins(300) },
      { path: "shell curl", error: "403", at: mins(280) },
      { path: "browser", error: "login wall", at: mins(200) },
    ]);
    expect(ledger.distinctPaths).toBe(2);
  });

  it("refuses to call it impossible with two paths, and says the third is missing", () => {
    const verdict = provenImpossible(
      pathLedger("g", [
        { path: "a", error: "x", at: mins(300) },
        { path: "b", error: "y", at: mins(200) },
      ]),
      { now },
    );
    expect(verdict.impossible).toBe(false);
    expect(verdict.missing.join(" ")).toContain("3 needed");
  });

  it("refuses while a new path was tried in the last hour", () => {
    const verdict = provenImpossible(
      pathLedger("g", [
        { path: "a", error: "x", at: mins(300) },
        { path: "b", error: "y", at: mins(200) },
        { path: "c", error: "z", at: mins(10) },
      ]),
      { now },
    );
    expect(verdict.impossible).toBe(false);
    expect(verdict.missing.join(" ")).toContain("60m of no new path");
  });

  it("calls it impossible only with three failed paths and a quiet hour", () => {
    const ledger = pathLedger("g", [
      { path: "a", error: "x", at: mins(400) },
      { path: "b", error: "y", at: mins(300) },
      { path: "c", error: "z", at: mins(120) },
    ]);
    const verdict = provenImpossible(ledger, { now });
    expect(verdict.impossible).toBe(true);
    expect(formatLedger(ledger, verdict)).toContain("proven impossible");
  });

  it("treats an attempt with an empty error as proving nothing", () => {
    const verdict = provenImpossible(
      pathLedger("g", [
        { path: "a", error: "", at: mins(400) },
        { path: "b", error: "y", at: mins(300) },
        { path: "c", error: "z", at: mins(200) },
      ]),
      { now },
    );
    expect(verdict.impossible).toBe(false);
  });
});

describe("reaching the owner", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("has no channel until one is configured, and says so", () => {
    expect(escalationChannel({})).toBeNull();
    expect(escalationChannel({ RAKAZO_ESCALATION_URL: "http://plain" })).toBeNull();
    expect(
      escalationChannel({ RAKAZO_ESCALATION_URL: "https://ntfy.example/topic" }),
    ).toMatchObject({
      name: "webhook",
    });
  });

  it("counts a send as delivered only on 2xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("ok", { status: 200 })),
    );
    const result = await postEscalation(
      { name: "webhook", url: "https://x.example" },
      escalationPayload({ text: "hi", urgency: "now", bot: "الرئيس", reason: "blocked", now }),
    );
    expect(result).toMatchObject({ delivered: true, status: 200 });
  });

  it("reports a 500 as not delivered, with the code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 500 })),
    );
    const result = await postEscalation(
      { name: "webhook", url: "https://x.example" },
      escalationPayload({ text: "hi", urgency: "now", bot: "الرئيس", reason: "blocked", now }),
    );
    expect(result.delivered).toBe(false);
    expect(describeDelivery(result)).toContain("NOT DELIVERED");
  });

  it("reports a network failure as not delivered, never as sent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      }),
    );
    const result = await postEscalation(
      { name: "webhook", url: "https://x.example" },
      escalationPayload({ text: "hi", urgency: "today", bot: "الرئيس", reason: "blocked", now }),
    );
    expect(result.delivered).toBe(false);
    expect(describeDelivery(result)).toContain("does not know yet");
  });
});
