#!/usr/bin/env node
/**
 * External keyless watcher — our change 0003.
 *
 * Reads only the signed heartbeat document. It needs no Rakazo account, no API key
 * and no database access: a stopped heartbeat is itself the alarm. Run this on a
 * machine or network different from the one being watched.
 *
 *   RAKAZO_HEARTBEAT_URL=http://host:3100/heartbeat \
 *   RAKAZO_HEARTBEAT_KEY=<shared signing key> \
 *   RAKAZO_ALERT_WEBHOOK=https://... node scripts/watch-heartbeat.mjs
 */
import { createHmac } from "node:crypto";

const url = process.env.RAKAZO_HEARTBEAT_URL || "http://127.0.0.1:3100/heartbeat";
const key = process.env.RAKAZO_HEARTBEAT_KEY;
const alertWebhook = process.env.RAKAZO_ALERT_WEBHOOK;
const intervalMs = Number(process.env.RAKAZO_WATCH_INTERVAL_MS || 60_000);
const staleMs = Number(process.env.RAKAZO_WATCH_STALE_MS || 180_000);
const repeatAlertMs = Number(process.env.RAKAZO_WATCH_REPEAT_MS || 600_000);
const stuckSec = Number(process.env.RAKAZO_WATCH_STUCK_SEC || 900);

let lastState = "unknown";
let lastAlertAt = 0;

async function alert(state, detail) {
  const now = Date.now();
  if (state === lastState && now - lastAlertAt < repeatAlertMs) return;
  lastState = state;
  lastAlertAt = now;
  const message = `[rakazo-watch] ${state}: ${detail}`;
  if (alertWebhook) {
    try {
      await fetch(alertWebhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: message, state, detail, at: new Date().toISOString() }),
      });
    } catch (error) {
      console.error(`[rakazo-watch] alert channel failed: ${String(error)}`);
    }
  }
  console.error(message);
}

function signatureOf(body) {
  const unsigned = { ...body };
  delete unsigned.sig;
  return createHmac("sha256", key).update(JSON.stringify(unsigned)).digest("hex");
}

async function check() {
  let body;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return alert("unreachable", `HTTP ${response.status}`);
    body = await response.json();
  } catch (error) {
    return alert("unreachable", String(error));
  }
  if (key && body.sig !== signatureOf(body))
    return alert("signature-mismatch", "heartbeat changed in transit");
  const age = Date.now() - Number(body.ts || 0);
  if (!Number.isFinite(age) || age > staleMs)
    return alert("stale", `age=${Number.isFinite(age) ? age : "unknown"}ms`);
  if (body.db === false) return alert("database-down", "database probe failed");
  if (Number(body.oldestRunningAgeSec) > stuckSec)
    return alert(
      "stuck-run",
      `oldest running run has no completion for ${body.oldestRunningAgeSec}s`,
    );
  if (lastState !== "ok") console.log(`[rakazo-watch] recovered at ${new Date().toISOString()}`);
  lastState = "ok";
  lastAlertAt = 0;
  console.log(
    `[rakazo-watch] ok age=${age}ms boot=${String(body.boot).slice(0, 8)} lastRunAt=${body.lastRunAt ?? "none"}`,
  );
}

await check();
setInterval(() => void check(), intervalMs);
