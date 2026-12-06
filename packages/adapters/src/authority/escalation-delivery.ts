/**
 * Reaching the owner is not a promise the chat makes; it is a delivery with a proof.
 * Every attempt is written down before it is sent, and a send that did not answer 2xx is a
 * failure, never a success with a caveat. With no channel configured the chief says
 * "not delivered", so a silent gap can never be read as "the owner knows".
 */

export const ESCALATION_URGENCY = ["now", "today", "fyi"] as const;
export type EscalationUrgency = (typeof ESCALATION_URGENCY)[number];

export type EscalationChannel = {
  name: string;
  url: string;
  token?: string;
};

/** The only channels the runtime will post to. Anything else is unconfigured. */
export function escalationChannel(
  env: Record<string, string | undefined>,
): EscalationChannel | null {
  const url = env.RAKAZO_ESCALATION_URL?.trim();
  if (!url || !/^https:\/\//.test(url)) return null;
  return { name: "webhook", url, token: env.RAKAZO_ESCALATION_TOKEN?.trim() || undefined };
}

export type EscalationPayload = {
  text: string;
  urgency: EscalationUrgency;
  bot: string;
  reason: string;
  at: string;
  source: "rakazo";
};

export function escalationPayload(input: {
  text: string;
  urgency: EscalationUrgency;
  bot: string;
  reason: string;
  now: Date;
}): EscalationPayload {
  return {
    text: input.text.slice(0, 2000),
    urgency: input.urgency,
    bot: input.bot,
    reason: input.reason.slice(0, 500),
    at: input.now.toISOString(),
    source: "rakazo",
  };
}

export type DeliveryResult = {
  delivered: boolean;
  channel: string | null;
  status: number | null;
  error: string | null;
};

const DELIVERY_TIMEOUT_MS = 10_000;

/** Posts one escalation. A timeout, an error or a non-2xx is a failed delivery. */
export async function postEscalation(
  channel: EscalationChannel,
  payload: EscalationPayload,
): Promise<DeliveryResult> {
  try {
    const response = await fetch(channel.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(channel.token ? { authorization: `Bearer ${channel.token}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (!response.ok)
      return {
        delivered: false,
        channel: channel.name,
        status: response.status,
        error: `the channel answered ${response.status}`,
      };
    return { delivered: true, channel: channel.name, status: response.status, error: null };
  } catch (error) {
    return {
      delivered: false,
      channel: channel.name,
      status: null,
      error: error instanceof Error ? error.message.slice(0, 300) : "unknown error",
    };
  }
}

export function describeDelivery(result: DeliveryResult): string {
  return result.delivered
    ? `Delivered to the owner through ${result.channel} (HTTP ${result.status}).`
    : `NOT DELIVERED: ${result.error ?? "the delivery did not finish"}${result.channel ? ` (channel ${result.channel})` : " (no channel is configured)"}. The owner does not know yet.`;
}
