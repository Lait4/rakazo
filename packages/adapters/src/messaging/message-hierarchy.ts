/**
 * Who may speak to whom, as a ceiling on top of the one messaging path.
 *
 * The chain is fixed: a worker speaks inside its own team and to its own lead, a lead speaks to
 * its own team and to the chief, and the chief speaks to leads. A worker that wants the chief
 * goes through its lead with `request_to_lead`; a bot that wants another team goes to its own
 * lead. This module answers only "is this address allowed", so the messaging tool stays the one
 * delivery path and the refusal is recorded instead of happening silently.
 *
 * `RAKAZO_HIERARCHY_MODE`:
 * - `off`: every address is allowed.
 * - `audit`: the refusal is recorded, the message is still delivered.
 * - `enforce` (the default): the refusal is recorded and the message is not delivered.
 *
 * The default is `enforce` and not `off`: the chain is a rule of the system, not a feature to be
 * switched on. An install that forgets the variable must still start with leads as the chief's
 * only channel, otherwise "a worker never reaches the chief" is a sentence with nothing behind it.
 *
 * The mode is read per call, so a deployment switches it without a rebuild.
 */

export type HierarchyMode = "off" | "audit" | "enforce";

export function hierarchyMode(env: NodeJS.ProcessEnv = process.env): HierarchyMode {
  const raw = (env.RAKAZO_HIERARCHY_MODE ?? "enforce").trim().toLowerCase();
  if (raw === "off") return "off";
  return raw === "audit" ? "audit" : "enforce";
}

/** The part of a bot's row this decision reads. */
export type RouteBot = {
  id: string;
  isChief: boolean;
  isTeamLead: boolean;
  teamId: string | null;
};

export type RouteRefusal = {
  /** A stable code, so a refusal is counted rather than parsed out of its text. */
  code: string;
  reason: string;
};

export type RouteDecision = { allowed: true } | ({ allowed: false } & RouteRefusal);

const ALLOWED: RouteDecision = { allowed: true };

const refuse = (code: string, reason: string): RouteDecision => ({
  allowed: false,
  code,
  reason,
});

/**
 * The address rule alone. It reads no database and no environment, so the chain is testable on
 * its own and the tool cannot drift from it.
 */
export function botMessageRoute(sender: RouteBot, recipient: RouteBot): RouteDecision {
  if (sender.id === recipient.id) return refuse("self", "A bot cannot message itself.");

  // The chief: down to leads, never around them and never to another chief.
  if (sender.isChief) {
    if (recipient.isChief) return refuse("chief_to_chief", "There is one chief in a space.");
    if (recipient.isTeamLead) return ALLOWED;
    return refuse(
      "chief_to_worker",
      "The chief addresses team leads, not workers. Assign the work to the lead with assign_work; the lead distributes it inside the team.",
    );
  }

  // Up to the chief: a lead's channel, or an unassigned bot that has no lead to ask.
  if (recipient.isChief) {
    if (sender.isTeamLead) return ALLOWED;
    if (!sender.teamId) return ALLOWED; // no team, so the chief is this bot's only channel
    return refuse(
      "worker_to_chief",
      "The chief is reached through your team lead. Use request_to_lead; the lead passes it on as one signed package.",
    );
  }

  // Sideways: inside one team only, and never lead to lead across teams.
  if (sender.isTeamLead && recipient.isTeamLead)
    return refuse(
      "lead_to_lead",
      "Team leads do not address each other. Send it to the chief, who decides what the other team may know.",
    );
  if (sender.teamId && recipient.teamId === sender.teamId) return ALLOWED;
  if (sender.isTeamLead)
    return refuse(
      "lead_to_other_team",
      "A team lead addresses its own team and the chief only. Send this to the chief, who decides what the other team may know.",
    );
  if (!sender.teamId)
    return refuse(
      "unassigned_to_other",
      "You are not in a team, so you have no peers to address. Send this to the chief as a request.",
    );
  return refuse(
    "worker_to_other_team",
    "A bot addresses its own team only. Send this to your lead; the lead takes it up with the chief.",
  );
}

/** The policy decision for one message: the mode, the rule, and what to do with the answer. */
export type RouteVerdict =
  | { allowed: true; blocked: false }
  | { allowed: false; blocked: true; code: string; reason: string }
  | { allowed: false; blocked: false; code: string; reason: string };

export function routeVerdict(
  sender: RouteBot,
  recipient: RouteBot,
  mode: HierarchyMode = hierarchyMode(),
): RouteVerdict {
  const decision = botMessageRoute(sender, recipient);
  // Off is the stock behavior: the rule describes the chain but does not stand in its way.
  if (mode === "off" || decision.allowed) return { allowed: true, blocked: false };
  return {
    allowed: false,
    blocked: mode === "enforce",
    code: decision.code,
    reason: decision.reason,
  };
}
