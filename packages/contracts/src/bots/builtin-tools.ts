import * as z from "zod";

/** Fleet management tools. Only list_fleet is read-only. */
export const FLEET_TOOL_NAMES = [
  "list_fleet",
  "create_group",
  "update_group",
  "organize_bot",
  "set_child_instructions",
  "set_child_bot_model",
  "create_child_routine",
] as const;

export const FLEET_WRITE_TOOL_NAMES = FLEET_TOOL_NAMES.filter(
  (name): name is Exclude<(typeof FLEET_TOOL_NAMES)[number], "list_fleet"> => name !== "list_fleet",
);

/** What a feedback report is about, and how long its description may be. */
export const FEEDBACK_KINDS = ["bug", "feedback"] as const;
export const FEEDBACK_DESCRIPTION_MAX_LENGTH = 2_000;

/** Built-in tool names a bot may disable. Kept aligned with the adapter tool list. */
export const BUILTIN_TOOL_NAMES = [
  "computer_observe",
  "computer_act",
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  "list_files",
  "read_file",
  "write_file",
  "attach_file",
  "shell",
  "user_computer_list",
  "user_computer_shell",
  "user_computer_observe",
  "user_computer_act",
  "open_path",
  "launch_app",
  "request_takeover",
  "ask_user",
  "connect_app",
  "message_user",
  "request_secret",
  "generate_secret",
  "list_secrets",
  "secret_request",
  "forget_secret",
  "render_plot",
  "show_products",
  "save_page",
  "generate_image",
  "generate_video",
  "add_mcp_server",
  "remove_mcp_server",
  "remember",
  "delete_shared_memory",
  "web_search",
  "web_fetch",
  "service_call",
  "cloud_agent_launch",
  "cloud_agent_status",
  "cloud_agent_reply",
  "cloud_agent_cancel",
  "request_purchase",
  "purchase_status",
  "paid_request",
  "search_history",
  "read_history",
  "read_meeting_transcript",
  "list_calendars",
  "list_calendar_events",
  "create_calendar_event",
  "list_reminders",
  "create_reminder",
  "complete_reminder",
  "phone_app_usage",
  "read_email",
  "delete_email",
  "claim_email_address",
  "send_email",
  "save_memory",
  "recall_memory",
  "forget_memory",
  "reflect_memory",
  "task_catalog",
  "scratchpad_list",
  "scratchpad_add",
  "scratchpad_update",
  "scratchpad_complete",
  "scratchpad_remove",
  "board_tickets",
  "ticket_get",
  "ticket_create",
  "ticket_update",
  "ticket_comment",
  "review_work",
  "schedule_create",
  "schedule_list",
  "schedule_update",
  "schedule_cancel",
  "end_call",
  "call_user",
  "skill_read",
  "skill_create",
  "skill_update",
  "skill_delete",
  "run_subagent",
  "request_hire",
  "approve_hire",
  "create_team",
  "assign_bot_to_team",
  "set_bot_tools",
  "allow_site",
  "request_to_chief",
  "report_to_chief",
  "request_to_lead",
  "assign_work",
  "list_chief_requests",
  "list_team_requests",
  "resolve_chief_request",
  "resolve_team_request",
  "close_request",
  "lab_decide",
  "system_state",
  "escalate_to_owner",
  "record_path_attempt",
  "request_permission",
  "decide_permission",
  "grant_action",
  "set_team_charter",
  "read_team_charter",
  "record_owner_observation",
  "propose_playbook",
  "start_improvement_experiment",
  "verify_claim",
  "conclude_experiment",
  "list_learning_state",
  "preference_decision",
  "agenda_add",
  "agenda_list",
  "agenda_update",
  "set_computer_access",
  "list_bot_capabilities",
  // 0040: the steward of hardware and keys measures and records; it grants nothing.
  "list_model_keys",
  "model_health_report",
  "privileges_matrix",
  "create_space",
  "spawn_bot",
  "update_bot",
  "export_team",
  "import_team",
  ...FLEET_TOOL_NAMES,
  "archive_bot",
  "message_bot",
  "handoff_to_bot",
  "post_to_group",
  "update_preferences",
  "read_dossier",
  "save_dossier_item",
  "open_search_campaign",
  "next_search_wave",
  "record_lead_result",
  "search_campaign_status",
  "feedback",
  "connect_agent",
  "respond_agent_connection",
  "message_agent",
] as const;

export const BuiltinToolNameSchema = z.enum(BUILTIN_TOOL_NAMES);
export type BuiltinToolName = z.infer<typeof BuiltinToolNameSchema>;

const builtinToolNameSet: ReadonlySet<string> = new Set(BUILTIN_TOOL_NAMES);
const RETIRED_SERVICE_SEARCH = "service_search";

export function isBuiltinToolName(name: string): name is BuiltinToolName {
  return builtinToolNameSet.has(name);
}

export function disabledBuiltinToolSet(names: readonly string[] | undefined): Set<string> {
  const disabled = new Set<string>();
  if (!names) return disabled;
  for (const raw of names) {
    const name = raw.trim();
    // Keep the old paid discovery opt-out through the remaining paid tool's setting.
    if (name === RETIRED_SERVICE_SEARCH) disabled.add("service_call");
    else if (isBuiltinToolName(name)) disabled.add(name);
  }
  return disabled;
}

export const DisabledBuiltinToolsSchema = z
  .array(z.string().trim().min(1).max(64))
  .max(BUILTIN_TOOL_NAMES.length + 1)
  .superRefine((names, ctx) => {
    names.forEach((name, index) => {
      if (name !== RETIRED_SERVICE_SEARCH && !isBuiltinToolName(name)) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown built-in tool: ${name}`,
          path: [index],
        });
      }
    });
  })
  .transform((names) => [...disabledBuiltinToolSet(names)]);
