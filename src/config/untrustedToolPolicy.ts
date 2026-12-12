/**
 * Single source of truth for untrusted-content tool taxonomy
 * (technical design §9). Shared by interactive approval
 * (AIChatToolApprovalPolicyService), scheduled policy
 * (ScheduledAiToolPolicy / AIChatQueryEngineFactory) and the
 * UntrustedActionGateService.
 */
import type { UntrustedSourceKind } from "@/entityTypes/untrustedContentTypes";

/**
 * Tools whose output contains third-party content (PRD §5). All `mcp_*`
 * tools are untrusted sources by prefix (§9.1).
 */
export const UNTRUSTED_SOURCE_TOOLS: ReadonlySet<string> = new Set([
  "read_url_content",
  "analyze_website",
  "analyze_website_batch",
  "analyze_websites",
  "scrape_urls_from_search_engine",
  "extract_contact_info",
  "extract_emails_from_urls",
  "search_maps_businesses",
  "get_email_message",
  "fetch_unread_emails",
  "search_emails",
  "get_email_search_task_emails",
  "read_attachment_content",
  "knowledge_library_search",
  "browser_observe",
  "browser_get_status",
  "tool_result_read",
  "tool_result_search",
] as const);

/**
 * Escalation tools alter the agent's capabilities, persistence or execution
 * environment. NEVER auto-approved after taint — even with Full access or
 * scheduled-loop opt-in (UCS-12, UCS-17b).
 */
export const ESCALATION_TOOLS: ReadonlySet<string> = new Set([
  "shell_execute",
  "run_skill_script",
  "skill_resource_execute",
  "skill_install_prepare",
  "skill_install_approve",
  "skill_install_update",
  "skill_repair_environment",
  "use_skill",
  "create_schedule",
  "update_schedule",
  "delete_schedule",
  "pause_schedule",
  "resume_schedule",
  "run_schedule_now",
  "create_ai_message_task",
  "update_ai_message_task",
  "proxy_create",
  "proxy_update",
  "proxy_delete",
  "proxy_import",
  "proxy_remove_failed",
] as const);

/**
 * All sink tools (side effects or external communication). Superset of
 * ESCALATION_TOOLS (§9.2).
 */
export const SINK_TOOLS: ReadonlySet<string> = new Set([
  ...ESCALATION_TOOLS,
  // Outbound & mailbox mutation
  "send_email_reply",
  "start_email_send_task",
  "send_email_forward",
  "draft_outbound_email_batch",
  "create_email_reply_draft",
  "create_email_forward_draft",
  "update_email_forward_draft",
  "mark_email_processed",
  "move_email_to_trash",
  "restore_email",
  "cancel_email_operation",
  // Filesystem & workspace mutations
  "file_write",
  "file_edit",
  "attach_local_images",
  "knowledge_library_import_attachment",
  "knowledge_library_import_website",
  "knowledge_library_delete_document",
  // Browser actions & rendered artifacts
  "browser_run_actions",
  "browser_navigate",
  "create_html_artifact",
] as const);

/** Default envelope source kind per untrusted tool (tool_result_* is contextual). */
export const UNTRUSTED_SOURCE_KIND_BY_TOOL: Readonly<
  Record<string, UntrustedSourceKind>
> = {
  read_url_content: "web_page",
  analyze_website: "web_page",
  analyze_website_batch: "web_page",
  analyze_websites: "web_page",
  scrape_urls_from_search_engine: "search_results",
  extract_contact_info: "web_contacts",
  extract_emails_from_urls: "web_contacts",
  search_maps_businesses: "web_contacts",
  get_email_message: "email_message",
  fetch_unread_emails: "email_message",
  search_emails: "email_message",
  get_email_search_task_emails: "email_message",
  read_attachment_content: "attachment",
  knowledge_library_search: "knowledge_document",
  browser_observe: "browser_observation",
  browser_get_status: "browser_observation",
};

/** Localized typed opt-in confirmation phrases (PRD §8). */
export const OPT_IN_CONFIRMATION_PHRASES: readonly string[] = [
  "ALLOW",
  "允许",
  "PERMITIR",
  "AUTORISER",
  "ERLAUBEN",
  "許可",
];

export const DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN = 20;
export const DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN = 20;
export const MAX_NEW_HOSTS_PER_TURN = 5;
/** §11.1 hardening: total read_url_content fetches within one turn after taint. */
export const MAX_FETCHES_PER_TURN = 20;

export const CIRCUIT_BREAKER_THRESHOLD = 3;
export const CIRCUIT_BREAKER_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isUntrustedSourceTool(toolName: string): boolean {
  return UNTRUSTED_SOURCE_TOOLS.has(toolName) || toolName.startsWith("mcp_");
}

export function isSinkTool(toolName: string): boolean {
  return SINK_TOOLS.has(toolName);
}

export function isEscalationTool(toolName: string): boolean {
  return ESCALATION_TOOLS.has(toolName);
}

/**
 * Default taint level an untrusted tool contributes (§9.1). `read_url_content`
 * is low in extract/contacts modes and high in raw mode. Fail closed to high
 * for MCP output.
 */
export function resolveDefaultTaintForTool(
  toolName: string,
  args?: Record<string, unknown>,
): "low" | "high" {
  if (toolName === "read_url_content") {
    const mode =
      typeof args?.mode === "string" && args.mode.length > 0
        ? args.mode
        : "extract";
    return mode === "raw" ? "high" : "low";
  }
  if (toolName.startsWith("mcp_")) {
    return "high";
  }
  switch (toolName) {
    case "extract_contact_info":
    case "extract_emails_from_urls":
    case "search_maps_businesses":
      return "low";
    default:
      if (UNTRUSTED_SOURCE_TOOLS.has(toolName)) {
        return "high";
      }
      return "low";
  }
}
