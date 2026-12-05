/**
 * Role ceiling for tool calls — our change 0002.
 *
 * A role is not a new database record. It is a written ceiling which is translated
 * into a decision before the ordinary approval engine runs: allow, or deny with a
 * reason. Default is deny; silence is refusal.
 *
 * This module lives under node/ because it reads a file. It is opt-in: with
 * RAKAZO_ROLES_MODE unset (or anything other than audit/enforce) it is inert and
 * the upstream behaviour is untouched.
 */

import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";

export type RoleMode = "off" | "audit" | "enforce";

/**
 * A role is only a ceiling: it names what may run and what never may. Approvals
 * stay in the one approval engine, and money stays in the one spending limit;
 * duplicating either here would create a second path for the same decision.
 */
export type RoleDefinition = {
  allow: string[];
  deny: string[];
};

export type RolePolicy = {
  mode: RoleMode;
  default: "allow" | "deny";
  roles: Record<string, RoleDefinition>;
  bots: Record<string, string>;
  source: string;
  loadedAt: number;
  /** Set when the file could not be read or parsed; the mode is then forced to off. */
  error?: string;
};

export type RoleGateInput = { botId: string; tool: string; role?: string };

export type RoleDecision = {
  denied: boolean;
  mode: RoleMode;
  role: string | undefined;
  tool: string;
  reason: "disabled" | "unmapped-bot" | "explicit-deny" | "not-allowed" | "allowed";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * A rule may name a built-in exactly (`shell`), a connector action with a prefix
 * (`gmail_send_email` matches `send_email`), or use a trailing wildcard (`email_*`).
 */
export function matchesTool(pattern: string, tool: string): boolean {
  if (pattern === tool) return true;
  if (pattern.endsWith("*")) return tool.startsWith(pattern.slice(0, -1));
  return tool.endsWith(`_${pattern}`) || tool.endsWith(`.${pattern}`);
}

function parsePolicy(raw: unknown, source: string, mode: RoleMode): RolePolicy {
  const root = isRecord(raw) ? raw : {};
  const rolesRaw = isRecord(root.roles) ? root.roles : {};
  const roles: Record<string, RoleDefinition> = {};
  for (const [name, value] of Object.entries(rolesRaw)) {
    const def = isRecord(value) ? value : {};
    roles[name] = {
      allow: asStringArray(def.allow),
      deny: asStringArray(def.deny),
    };
  }
  const botsRaw = isRecord(root.bots) ? root.bots : {};
  const bots: Record<string, string> = {};
  for (const [botId, role] of Object.entries(botsRaw)) {
    if (typeof role === "string") bots[botId] = role;
  }
  return {
    mode,
    default: root.default === "allow" ? "allow" : "deny",
    roles,
    bots,
    source,
    loadedAt: Date.now(),
  };
}

function emptyPolicy(mode: RoleMode, source: string, error?: string): RolePolicy {
  return {
    mode: error ? "off" : mode,
    default: "deny",
    roles: {},
    bots: {},
    source,
    loadedAt: Date.now(),
    ...(error ? { error } : {}),
  };
}

function modeFromEnv(): RoleMode {
  const raw = process.env.RAKAZO_ROLES_MODE;
  return raw === "audit" || raw === "enforce" ? raw : "off";
}

function rolesFile(): string {
  return resolve(process.env.RAKAZO_ROLES_FILE || "config/roles.yaml");
}

let cache: { key: string; policy: RolePolicy } | undefined;

/** Reload after editing roles.yaml without restarting the process. */
export function reloadRolePolicy(): void {
  cache = undefined;
}

/** Loaded once per file revision; safe to call on every tool call. */
export function getRolePolicy(): RolePolicy {
  const source = rolesFile();
  const mode = modeFromEnv();
  let stats: ReturnType<typeof statSync> | undefined;
  try {
    stats = statSync(source);
  } catch {
    stats = undefined;
  }
  const key = `${source}|${mode}|${stats?.mtimeMs ?? "missing"}|${stats?.size ?? 0}`;
  if (cache?.key === key) return cache.policy;
  let policy: RolePolicy;
  if (!stats) {
    policy = emptyPolicy(
      mode,
      source,
      mode === "off" ? undefined : `roles file not found: ${source}`,
    );
  } else {
    try {
      policy = parsePolicy(parseYaml(readFileSync(source, "utf8")), source, mode);
    } catch (error) {
      policy = emptyPolicy(mode, source, error instanceof Error ? error.message : String(error));
    }
  }
  cache = { key, policy };
  return policy;
}

/** Decide one tool call. In audit mode the answer is recorded, never applied. */
export function roleGate(input: RoleGateInput, policy: RolePolicy = getRolePolicy()): RoleDecision {
  const base = {
    mode: policy.mode,
    tool: input.tool,
    role: undefined as string | undefined,
  };
  if (policy.mode === "off") return { ...base, denied: false, reason: "disabled" };
  const role = input.role ?? policy.bots[input.botId];
  if (!role) return { ...base, denied: policy.default === "deny", reason: "unmapped-bot" };
  const def = policy.roles[role];
  base.role = role;
  if (!def) return { ...base, denied: true, reason: "not-allowed" };
  if (def.deny.some((rule) => matchesTool(rule, input.tool)))
    return { ...base, denied: true, reason: "explicit-deny" };
  if (def.allow.length === 0) return { ...base, denied: true, reason: "not-allowed" };
  if (def.allow.some((rule) => matchesTool(rule, input.tool)))
    return { ...base, denied: false, reason: "allowed" };
  return { ...base, denied: true, reason: "not-allowed" };
}

/**
 * Plan-level ceiling: a batch tool can dispatch many actions in one call, so the
 * whole declared action list is checked before any of it runs. This is the place
 * where "least privilege starts at plan selection" can be enforced in this codebase.
 */
export function rolePlanGate(
  input: { botId: string; tools: string[] },
  policy: RolePolicy = getRolePolicy(),
): { mode: RoleMode; denied: RoleDecision[] } {
  return {
    mode: policy.mode,
    denied: input.tools
      .map((tool) => roleGate({ botId: input.botId, tool }, policy))
      .filter((decision) => decision.denied),
  };
}

export type RolePolicyIssue = {
  level: "error" | "warning";
  code:
    | "unreadable"
    | "default-allow"
    | "no-bots"
    | "unknown-role"
    | "empty-role"
    | "duplicate-rule"
    | "allow-deny-conflict";
  message: string;
  role?: string;
  bot?: string;
  tool?: string;
};

/**
 * Check the written policy against a catalogue of tool names. This proves the
 * ceiling is well formed; it does not prove every runtime path honours it, which
 * is what the gate's integration test is for. An error means the file cannot be
 * trusted in enforce mode. A warning is worth reading but changes no decision.
 */
export function validateRolePolicy(
  policy: RolePolicy,
  knownTools: readonly string[],
): RolePolicyIssue[] {
  const issues: RolePolicyIssue[] = [];
  if (policy.error) {
    issues.push({
      level: "error",
      code: "unreadable",
      message: `roles file is unreadable: ${policy.error}`,
    });
  }
  if (policy.default !== "deny") {
    issues.push({
      level: policy.mode === "off" ? "warning" : "error",
      code: "default-allow",
      message:
        "default must be deny: with default allow an unmapped bot gets every tool the runtime offers",
    });
  }
  const botIds = Object.keys(policy.bots);
  if (botIds.length === 0) {
    issues.push({
      level: "warning",
      code: "no-bots",
      message: "no bot is mapped to a role, so every bot is treated as unmapped",
    });
  }
  for (const [botId, role] of Object.entries(policy.bots)) {
    if (!policy.roles[role]) {
      issues.push({
        level: "error",
        code: "unknown-role",
        bot: botId,
        role,
        message: `bot ${botId} names role ${role}, which is not defined`,
      });
    }
  }
  for (const [role, def] of Object.entries(policy.roles)) {
    if (def.allow.length === 0) {
      issues.push({
        level: "warning",
        code: "empty-role",
        role,
        message: `role ${role} allows no tool, so every call is refused`,
      });
    }
    for (const [kind, rules] of [
      ["allow", def.allow],
      ["deny", def.deny],
    ] as const) {
      const seen = new Set<string>();
      for (const rule of rules) {
        if (seen.has(rule)) {
          issues.push({
            level: "warning",
            code: "duplicate-rule",
            role,
            message: `role ${role} lists the ${kind} rule ${rule} twice`,
          });
        }
        seen.add(rule);
      }
    }
    for (const tool of knownTools) {
      const allowed = def.allow.some((rule) => matchesTool(rule, tool));
      const denied = def.deny.some((rule) => matchesTool(rule, tool));
      // `allow: ["*"]` with a deny list is the intended "everything except" shape: deny wins,
      // and the allow is not misleading. Only a concrete allow that the deny also matches is.
      if (allowed && denied && !def.allow.includes("*")) {
        issues.push({
          level: "error",
          code: "allow-deny-conflict",
          role,
          tool,
          message: `role ${role} both allows and denies ${tool}; deny wins, so the allow is misleading`,
        });
      }
    }
  }
  return issues;
}
