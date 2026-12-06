/**
 * Actions that never become a bot's own decision. A matching call can only run when an active
 * owner-signed Grant row exists; the chief may ask for one, but cannot grant it to itself.
 *
 * These are deliberately named at the action level, not inferred from free-text prompts. A
 * connector's declared action is included, so "publish" or "charge" cannot hide behind a plugin.
 */
export const RESERVED_ACTIONS = [
  {
    key: "money",
    label: "spending money",
    builtinTools: ["paid_request"],
    connectorActions: ["pay", "purchase", "checkout", "charge", "buy", "order", "bill"],
  },
  {
    key: "publishing",
    label: "publishing outside Rakazo",
    builtinTools: [],
    connectorActions: ["publish", "post"],
  },
  {
    key: "deletion",
    label: "deleting shared data",
    // Only shared data. Forgetting one's own run secret or scratch memory is housekeeping,
    // not deleting something that belongs to the owner or another bot.
    builtinTools: [
      "archive_bot",
      "delete_email",
      "delete_shared_memory",
      "skill_delete",
      "remove_mcp_server",
    ],
    connectorActions: ["delete", "remove", "archive", "revoke", "erase", "destroy"],
  },
  {
    key: "signing",
    label: "signing or sending in the owner's name",
    builtinTools: ["claim_email_address", "send_email"],
    // Email and document actions only. A bot messaging a teammate or a chat channel is not
    // signing as the owner; those sends stay with the ordinary approval rules.
    connectorActions: ["send_email", "reply_email", "sign", "submit"],
  },
  {
    key: "core_rules",
    label: "changing core rules",
    builtinTools: [],
    connectorActions: [
      "set_role",
      "update_role",
      "set_policy",
      "update_policy",
      "set_rules",
      "update_rules",
      "change_rules",
    ],
  },
] as const;

export type ReservedActionKey = (typeof RESERVED_ACTIONS)[number]["key"];

const reservedActionKeys = new Set<string>(RESERVED_ACTIONS.map((action) => action.key));

export function isReservedActionKey(value: string): value is ReservedActionKey {
  return reservedActionKeys.has(value);
}

function actionMatches(candidate: string, token: string): boolean {
  return new RegExp(
    `(^|[_\\-])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[_\\-])`,
    "i",
  ).test(candidate);
}

/**
 * Resolve a tool call to one reserved action. Built-in names are matched exactly; connector
 * actions are matched as tokens, so gmail_send_email is "send_email" while gmail_list_messages is not.
 */
export function reservedActionForCall(input: {
  builtinNames: readonly string[];
  connectorActions?: readonly string[];
}): ReservedActionKey | null {
  for (const action of RESERVED_ACTIONS) {
    if (
      input.builtinNames.some((name) => (action.builtinTools as readonly string[]).includes(name))
    )
      return action.key;
    for (const candidate of input.connectorActions ?? []) {
      if (action.connectorActions.some((token) => actionMatches(candidate, token)))
        return action.key;
    }
  }
  return null;
}
