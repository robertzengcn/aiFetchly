/**
 * ToolLoadPolicyService — classifies each catalog entry as `always`,
 * `deferred`, or `contextual` using deterministic rules (FR-2, design §10).
 *
 * Policy is derived purely from tool name, detected source, and the runtime
 * context. It NEVER inspects tool arguments (arguments do not exist before
 * tool selection).
 *
 *   always      -> full schema sent every round
 *   deferred    -> discoverable via tool_catalog_search; schema hidden until
 *                  discovered
 *   contextual  -> exposed when forced by mode/context (plan mode, user mention)
 */

import type { OpenAITool } from "@/api/aiChatApi";
import { TOOL_CATALOG_SEARCH_TOOL_NAME } from "@/config/toolCatalogConfig";
import {
  TOOL_RESULT_READ_TOOL_NAME,
  TOOL_RESULT_SEARCH_TOOL_NAME,
} from "@/entityTypes/toolResultToolTypes";
import type {
  ToolCatalogRuntimeContext,
  ToolCatalogSource,
  ToolLoadPolicy,
} from "@/entityTypes/toolCatalogTypes";
import { isPlanToolName } from "@/service/PlanModeToolPolicy";
import { isEnterPlanModeToolName } from "@/service/EnterPlanModeTool";

/**
 * Built-in tools that are broadly useful for general assistance and small
 * enough to always include in the first payload (design §10). Everything else
 * built-in is specialized (scraping/marketing/email/scheduling) and deferred.
 */
const ALWAYS_LOADED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "file_read",
  "glob_files",
  "grep_files",
  "check_tool_job_status",
  "check_shell_status",
  "read_attachment_content",
  "knowledge_library_search",
  "run_subagent",
  // Universal prompt-skill invocation (design §10.4): one stable tool instead
  // of one documentation tool per skill; the schema is tiny and the model
  // must be able to invoke installed skills without a catalog search.
  "use_skill",
  "skill_resource_list",
  "skill_resource_read",
  // Durable user-memory family (design §10): "please remember X" must work on
  // the FIRST round of any conversation, and "what do you remember?" /
  // "forget that" are general-assistance questions. A contextual/deferred
  // memory tool would depend on an intent regex (phrasings vary infinitely)
  // or a discovery round-trip the model may skip — exactly the failure where
  // the model just acknowledges "I'll remember that" in chat and nothing is
  // persisted. All three schemas are tiny.
  "save_user_memory",
  "list_user_memories",
  "delete_user_memory",
  // Workspace-folder memory. The folder badge counts these rows, not user
  // memories. "please remember ..." in a workspace chat must be able to
  // write them on the first round, same reason as the user-memory family.
  "save_workspace_memory",
  "list_workspace_memories",
  "delete_workspace_memory",
  // Installer entry point (design §8.7): while the feature flag is enabled,
  // prepare is ALWAYS loaded — the model must never need tool_catalog_search
  // to discover it. Evaluated dynamically (not at module load) so runtime
  // flag changes and test setups are respected.
  "conversation_tool_history",
  // The preserved-output readers are ALWAYS in the core tool set, never behind
  // `tool_catalog_search`. They are the only way the model can reach an output
  // it was just told about: a receipt that names an `output_id` is unusable if
  // the reader sits behind a discovery tool, and the model then reports the data
  // as missing. Availability is still gated separately
  // (`isToolResultRetrievalAvailable`), so this widens WHEN they are exposed,
  // not WHETHER.
  TOOL_RESULT_READ_TOOL_NAME,
  TOOL_RESULT_SEARCH_TOOL_NAME,
]);
// The installer names live in their own set so the flag check stays dynamic.
const INSTALLER_ALWAYS_TOOLS: ReadonlySet<string> = new Set([
  "skill_install_prepare",
  "skill_install_status",
  "skill_install_cancel",
]);

/** Installer feature flag read at classify time (kill-switch pattern). */
function installerToolsAlwaysLoaded(): boolean {
  const raw = process.env.AIFETCHLY_SKILL_INSTALL_ENABLED;
  return raw === "true" || raw === "1";
}

const CONTEXTUAL_SHELL_TOOL_NAMES: ReadonlySet<string> = new Set([
  "shell_execute",
]);

const CONTEXTUAL_FILE_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "file_write",
  "export_generated_artifacts",
]);

const CONTEXTUAL_FILE_EDIT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "file_edit",
]);

const CONTEXTUAL_KNOWLEDGE_LIBRARY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "knowledge_library_list_documents",
  "knowledge_library_import_attachment",
  "knowledge_library_import_website",
  "knowledge_library_delete_document",
]);

const CONTEXTUAL_SCHEDULE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_schedules",
  "get_schedule_details",
  "list_schedule_executions",
  "create_schedule",
  "update_schedule",
  "delete_schedule",
  "pause_schedule",
  "resume_schedule",
  "run_schedule_now",
  "list_ai_message_tasks",
  "get_ai_message_task",
  "create_ai_message_task",
  "update_ai_message_task",
]);

const CONTEXTUAL_HTML_ARTIFACT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "create_html_artifact",
]);

const CONTEXTUAL_IMAGE_ATTACH_TOOL_NAMES: ReadonlySet<string> = new Set([
  "attach_local_images",
  "process_artifact_batch",
]);

/**
 * Inbound mailbox read tools. Promoted when the user asks to check inbox /
 * unread / new mail so the model does not claim email tools are missing
 * while they sit deferred behind tool_catalog_search.
 */
const CONTEXTUAL_EMAIL_INBOX_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_email_inboxes",
  "fetch_unread_emails",
  "get_email_message",
  "mark_email_processed",
]);

/**
 * Email organization tools (forward / trash / restore, design §7). Promoted
 * when the user asks to forward an email, move/delete it to Trash, or undo a
 * deletion, so the model uses the dedicated organization tools instead of
 * improvising with reply or marketing tools.
 */
const CONTEXTUAL_EMAIL_ORGANIZATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_email_folders",
  "create_email_forward_draft",
  "update_email_forward_draft",
  "send_email_forward",
  "move_email_to_trash",
  "restore_email",
  "get_email_operation",
  "cancel_email_operation",
  "search_emails",
  "prepare_email_selection",
]);

/**
 * Contact verification tool. Promoted when the user asks to verify, validate,
 * normalize, clean, check, or classify email/phone contacts (design §16.1).
 * Generic email questions ("how does email work?") must NOT promote it.
 */
const CONTEXTUAL_VERIFICATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "verify_contact_info",
]);
/**
 * Outbound marketing send tools. Promoted when the user asks to send new
 * emails to contacts/customers so the model uses `start_email_send_task`
 * instead of claiming it can only reply via `send_email_reply`, or treating
 * an empty IMAP inbox list as "no email services connected".
 */
const CONTEXTUAL_EMAIL_SEND_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_email_services",
  "list_email_templates",
  "start_email_send_task",
]);
const SHELL_INTENT_RE =
  /\b(shell|terminal|bash|powershell|cmd|command|execute|run|rm|unlink)\b|(?:\b(delete|remove)\b.*(?:\b(file|folder|directory|path)\b|[./~]|\.[A-Za-z0-9]{1,8}\b))/i;

/**
 * Intent for the workspace file *write* tool.
 *
 * The original alternation only matched create/write/save/generate verbs next
 * to "file(s)/document(s)" or a path-looking token, so it missed very common
 * "export / download / convert ... to a csv/spreadsheet/file" phrasings — e.g.
 * "export those data to a csv file" leaves `file_write` deferred, the model only
 * sees the always-loaded file_read/glob_files, and falls back to shell_execute
 * `echo >>` to build the CSV row by row (which then trips shell approval and
 * devolves into dozens of failed tool calls).
 *
 * Add a third branch: an export/download/convert/save/put/dump verb within ~40
 * chars of a *data-format* noun (csv|excel|spreadsheet|xlsx?|tsv|json|xml|pdf|
 * txt) OR the generic file/document nouns. The proximity cap and requiring a
 * concrete output noun stops matches like "export our brand guidelines as a
 * style guide", "save me a seat", or bare "convert between csv and json
 * formats" (which ask about formats, not to produce a file).
 */
const FILE_WRITE_INTENT_RE =
  /\b(?:export|download|convert|save|dump|output|store|put|write|make|create|generate|overwrite)\b[^.!?\n]{0,20}?\b(?:as|to|into|in(?:to)?)\b[^.!?\n]{0,15}?\b(?:csv|excel|spreadsheet|xlsx?|tsv|json|xml|pdf|txt|file|files|document|documents)\b|(?:\b(?:create|write|save|overwrite|generate|make)\b.*(?:\b(files?|documents?)\b|[./~]|\.[A-Za-z0-9]{1,8}\b))|(?:\b(files?|documents?)\b.*\b(create|write|save|overwrite|generate|make)\b)|\b(update|replace|change)\b.*\bfile\b.*\bcontent\b/i;

const FILE_EDIT_INTENT_RE =
  /\b(edit|modify|replace|patch|update|change|fix)\b.*(?:\b(file|document|path)\b|[./~]|\.[A-Za-z0-9]{1,8}\b)/i;

const KNOWLEDGE_LIBRARY_INTENT_RE =
  /\b(knowledge[- ]?library|knowledge base|rag|library documents?|documents? in (?:the )?library)\b/i;

/**
 * Website-import phrasing that should surface the import_website tool even when
 * the user does not say "knowledge library" verbatim. Matches phrases like
 * "import this webpage into knowledge", "save this url to the library",
 * "crawl the docs into knowledge", "remember this website".
 */
const WEBSITE_IMPORT_INTENT_RE =
  /\b(?:import|save|add|remember|crawl|scrape|index|store)\b[^.]{0,60}?\b(?:webpage|website|web page|url|docs?|documentation|faq|pricing|policy|policies|support page|page)\b[^.]{0,60}?\b(?:knowledge|library|rag|knowledge base)\b/i;

const SCHEDULE_INTENT_RE =
  /\b(schedule|scheduled|scheduler|cron|run .*\b(?:later|daily|weekly|monthly)|automation schedule)\b/i;

/**
 * Intent for the `create_html_artifact` tool.
 *
 * The model only sees this tool when it is promoted to "contextual", so the
 * regex must match the phrasings a user actually types. The original alternation
 * (compound nouns: "html artifact", "dashboard", "chart", …) misses very common
 * verb-near-html phrasings such as "show result in html", "display the data as
 * html", "render the table in html", or "make an html report". Without a match
 * the tool stays deferred, the model falls back to the always-loaded file tools,
 * and ends up pasting raw HTML into chat.
 *
 * Two added branches catch those phrasings while keeping generic HTML *knowledge*
 * questions deferred:
 *   - A render/display/show/generate verb within ~40 chars of "html"
 *     (the proximity cap stops long-distance false positives).
 *   - "html" immediately followed by a deliverable noun (report / file / page /
 *     view / dashboard / document / table).
 * Bare "html" with no nearby verb or noun does NOT match — so "what is HTML?",
 * "how do I center a div in html", or "why is my html broken" stay deferred.
 */
const HTML_ARTIFACT_INTENT_RE =
  /\b(?:show|display|render|present|view|generate|create|make|build|put|output|format)\b[^.!?\n]{0,40}?\bhtml\b|\bhtml\b[^.!?\n]{0,30}?\b(?:report|file|page|view|dashboard|document|table)\b|\b(?:html artifact|artifact|dashboard|chart|visual report|interactive report|formatted document|landing[- ]page preview|comparison table)\b/i;

/**
 * Natural-language local-image attach / analyze / edit intent.
 * Surfaces `attach_local_images` so the model does not fall back to
 * shell/Pillow for workspace image edits (PRD UC1).
 * `backgroun\w*` tolerates common typos such as "backgroud".
 * The last branch covers extension-named files ("edit the logo.png") which
 * the earlier noun branches miss: their `[^.]` gap cannot cross the dot of
 * the file extension.
 */
const IMAGE_ATTACH_INTENT_RE =
  /\b(attach|analyze|compare|edit|modify|update|change|fix|replace|remove)\b[^.]{0,100}?\b(images?|photos?|pictures?|jpe?g|png|webp|gif|background)\b|\b(images?|photos?|pictures?)\b[^.]{0,100}?\b(attach|analyze|compare|edit|background|white|transparent)\b|\b(make|change|set|update)\b[^.]{0,60}?\bbackgroun\w*\b|\b(attach|analyze|compare|edit|modify|update|change|fix|replace|remove)\b[^.!?\n]{0,60}?\.(?:png|jpe?g|jfif|webp|gif|bmp|tiff?)\b/i;

const IMAGE_EDIT_ACTION_RE =
  /\b(edit|modify|update|change|fix|replace|remove|make|set|convert|transform)\b|\bbackgroun\w*\b[^.]{0,60}?\b(white|transparent|color|colour)\b/i;

const IMAGE_BATCH_SCOPE_RE =
  /\b(all|every|each|those|these|multiple|several|batch|bulk)\b|\b(images|photos|pictures|backgrounds)\b/i;

/** True when the user asks for one edit across a plural image scope. */
export function hasBatchImageEditIntent(message: string): boolean {
  return (
    IMAGE_EDIT_ACTION_RE.test(message) && IMAGE_BATCH_SCOPE_RE.test(message)
  );
}

/**
 * Natural-language inbound mailbox check intent.
 * Surfaces list/fetch/read inbox tools so "check my email / inbox / mailbox"
 * does not leave those tools deferred. Tolerates common typos such as
 * "emaibox". Avoids outbound marketing phrasing (bulk send, templates).
 */
const EMAIL_INBOX_INTENT_RE =
  /\b(inbox|inboxes|mailbox|mailboxes|emaibox)\b|\b(unread|new|received|inbound)\s+emails?\b|\bcheck(?:ing)?\b[^.]{0,60}?\b(emails?|mails?|inbox|mailbox|emaibox)\b|\b(emails?|mails?)\b[^.]{0,60}?\b(inbox|mailbox|emaibox|unread)\b/i;

/**
 * Email organization intent (forward/trash/restore). Matches explicit
 * forward-to-recipient phrasing, trash/delete/move-to-trash mailbox verbs,
 * and undo/restore deletion requests. Deliberately does NOT match generic
 * "send an email" (outbound marketing) or inbox-check phrasing.
 */
const EMAIL_ORGANIZATION_INTENT_RE =
  /\bforward\b[^.!?\n]{0,80}?\b(email|emails|message|mail|invoice|attachment|it|this|that|them)\b|\b(email|emails|message|mail|invoice|it|this|that)\b[^.!?\n]{0,40}?\bforward\b|\bmove\b[^.!?\n]{0,40}?\btrash\b|\bto\s+(?:the\s+)?trash\b|\btrash\s+(?:it|this|that|the\s+(?:email|message|mail))\b|\bdelete\b[^.!?\n]{0,60}?\b(email|emails|message|mail|newsletter|it|this|that|them)\b|\b(undo|restore)\b[^.!?\n]{0,40}?\b(deletion|delete|trash|removed)\b/i;

/**
 * Contact verification intent (design §16.1).
 *
 * Branch 1: a verification action verb (verify|validate|check|clean|normalize|
 * classify) within ~40 chars of a contact noun. Generic questions like
 * "how does email work?" or "what is phone verification?" must NOT match.
 *
 * Branch 2: a gather/extract verb near a contact noun ("get their contact
 * method", "find emails and phones", "extract contact info"). Lead-research
 * requests must promote the tool so plan execution can call it; otherwise it
 * stays deferred after "Plan approved" and the model skips verification.
 */
const VERIFY_CONTACT_INTENT_RE =
  /\b(?:verify|validate|check|clean|normalize|normalise|classify)\b[^.!?\n]{0,40}?\b(?:emails?|e-mails?|mail address|phones?|telephone|mobile|contacts?)\b|\b(?:emails?|e-mails?|mail address|phones?|telephone|mobile|contacts?)\b[^.!?\n]{0,40}?\b(?:verify|validate|check|clean|normalize|normalise|classify)\b/i;

const GATHER_CONTACT_INTENT_RE =
  /\b(?:get|find|extract|collect|gather|scrape|discover)\b[^.!?\n]{0,80}?\b(?:emails?|e-mails?|phones?|telephone|mobile|contacts?|contact\s+(?:info|information|method|details|list))\b/i;

/**
 * Natural-language outbound / marketing send intent.
 * Surfaces SMTP senders + `start_email_send_task` so "write a marketing
 * email and send it to these customers" does not leave the send tool
 * deferred. Does NOT match inbound reply phrasing ("send a reply") or
 * inbox checks. `send_email_reply` stays deferred on these messages.
 */
const EMAIL_SEND_INTENT_RE =
  /\bmarketing\s+emails?\b|\bbulk\s+emails?\b|\bemail\s+campaign\b|\bcampaign\s+emails?\b|\boutreach\s+emails?\b|\bnewsletter\s+emails?\b|\bsend(?:ing)?\b[^.!?\n]{0,80}?\b(?:marketing|bulk|campaign|newsletter|outreach)\s+emails?\b|\bsend(?:ing)?\b[^.!?\n]{0,80}?\b(?:emails?|mails?)\b[^.!?\n]{0,80}?\b(?:customers?|contacts?|recipients?|companies|clients?|leads?)\b|\bsend\s+(?:it|them|these|those)\s+to\b[^.!?\n]{0,50}?\b(?:customers?|contacts?|recipients?|companies|clients?|leads?)\b|\b(?:write|draft|create)\b[^.!?\n]{0,50}?\bmarketing\s+emails?\b|\bsend\s+(?:the\s+|these\s+|those\s+)?(?:emails?|mails?)\b|\bemail\s+(?:these\s+|those\s+|the\s+)?(?:customers?|contacts?|recipients?)\b/i;
/**
 * Short follow-ups that should inherit intent from recent prior user messages
 * (e.g. "continue" after an image-edit request, or "yes, please send them"
 * after reviewing email drafts).
 */
const CONTINUATION_MESSAGE_RE =
  /^(?:continue|yes|y|ok|okay|sure|go\s*on|go\s*ahead|retry|try\s*again|please\s*continue|do\s*it|proceed|keep\s*going)(?:[,.]?\s+(?:please\s+)?(?:send|do)\s+(?:them|it|these|those)?)?\.?$|^(?:please\s+)?send\s+(?:them|it|these|those)(?:\s+now)?\.?$/i;

/**
 * Plan-approval / begin-execution turns are not short "continue" replies, but
 * they should still inherit contextual tool promotion from the original goal.
 * Without this, specialized tools stay deferred after "Plan approved. Please
 * begin executing the plan now."
 */
const PLAN_EXECUTION_MESSAGE_RE =
  /\bplan approved\b|\bbegin executing\b|\bexecute the plan\b|\bstart executing\b/i;

/** Source types that are always deferred by default. */
const DEFERRED_SOURCES: ReadonlySet<ToolCatalogSource> = new Set([
  "mcp",
  "plugin",
  "imported",
  "subagent",
]);

export interface ClassifyInput {
  readonly tool: OpenAITool;
  readonly source: ToolCatalogSource;
  readonly context: ToolCatalogRuntimeContext;
}

export class ToolLoadPolicyService {
  classify(input: ClassifyInput): ToolLoadPolicy {
    const name = input.tool.function.name;

    // 1. The discovery tool itself is always available when deferred mode is on.
    if (name === TOOL_CATALOG_SEARCH_TOOL_NAME) return "always";

    // 2. Plan-mode tools are mode-required.
    if (isPlanToolName(name)) {
      return input.context.isPlanMode ? "always" : "contextual";
    }
    if (isEnterPlanModeToolName(name)) return "contextual";

    // 3. Explicit always-loaded core helpers.
    if (ALWAYS_LOADED_TOOL_NAMES.has(name)) return "always";
    // 3b. Installer tools are always-loaded while the feature flag is on.
    if (
      installerToolsAlwaysLoaded() &&
      INSTALLER_ALWAYS_TOOLS.has(name)
    ) {
      return "always";
    }

    // 4. Explicitly blocked tools are never auto-exposed.
    if (input.context.blockedToolNames?.has(name)) return "deferred";

    // 5. Source-based deferral.
    if (DEFERRED_SOURCES.has(input.source)) return "deferred";

    // 6. Contextual promotion: user explicitly named this tool.
    if (
      this.messageMatchesIntent(input.context, (msg) =>
        this.isMentionedInMessage(name, msg)
      )
    ) {
      return "contextual";
    }

    // 7. Contextual promotion: shell execution is high-impact, so do not send
    // it for ordinary chat. Expose it when the user's current message clearly
    // asks for shell-like work such as `rm`, terminal/command execution, or
    // deleting a file. Existing shell permission prompts remain authoritative.
    if (
      CONTEXTUAL_SHELL_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasShellIntent(msg)
      )
    ) {
      return "contextual";
    }

    // 8. Contextual promotion: workspace write/edit tools are hidden for
    // ordinary chat, but should be present when the user plainly asks to
    // create or modify files. Confirmation still gates the actual mutation.
    if (
      CONTEXTUAL_FILE_WRITE_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasFileWriteIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      CONTEXTUAL_FILE_EDIT_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasFileEditIntent(msg)
      )
    ) {
      return "contextual";
    }

    // 9. Contextual promotion for built-in capabilities that are otherwise
    // hard to discover from natural wording because their exact function names
    // are not user-visible.
    if (
      CONTEXTUAL_KNOWLEDGE_LIBRARY_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasKnowledgeLibraryIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      CONTEXTUAL_SCHEDULE_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasScheduleIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      CONTEXTUAL_HTML_ARTIFACT_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasHtmlArtifactIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      name === "attach_local_images" &&
      this.messageMatchesIntent(input.context, (msg) =>
        hasBatchImageEditIntent(msg)
      )
    ) {
      return "deferred";
    }
    if (
      CONTEXTUAL_IMAGE_ATTACH_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasImageAttachIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      CONTEXTUAL_EMAIL_INBOX_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasEmailInboxIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      CONTEXTUAL_EMAIL_ORGANIZATION_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasEmailOrganizationIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      CONTEXTUAL_VERIFICATION_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasVerifyContactIntent(msg)
      )
    ) {
      return "contextual";
    }
    if (
      CONTEXTUAL_EMAIL_SEND_TOOL_NAMES.has(name) &&
      this.messageMatchesIntent(input.context, (msg) =>
        this.hasEmailSendIntent(msg)
      )
    ) {
      return "contextual";
    }

    // 10. Built-in default: specialized tools are deferred and discoverable.
    // Note: follow-up edits on AI-generated images are intentionally NOT
    // force-promoted here — selected generated images arrive attached to the
    // current user turn, so no export/attach tool is needed for them. The
    // workspace-file IMAGE_ATTACH_INTENT_RE path above still promotes
    // attach_local_images for real workspace image files.
    return "deferred";
  }

  /**
   * Intent texts to evaluate. Always includes the current user message. When
   * the current message is a short continuation ("continue", "yes", …), also
   * includes recent prior user messages so contextual tools stay promoted.
   */
  private intentMessages(context: ToolCatalogRuntimeContext): string[] {
    const current = context.currentUserMessage ?? "";
    const recent = context.recentUserMessages ?? [];
    if (
      (CONTINUATION_MESSAGE_RE.test(current.trim()) ||
        PLAN_EXECUTION_MESSAGE_RE.test(current)) &&
      recent.length > 0
    ) {
      return [current, ...recent];
    }
    return [current];
  }

  private messageMatchesIntent(
    context: ToolCatalogRuntimeContext,
    tester: (message: string) => boolean
  ): boolean {
    return this.intentMessages(context).some((msg) => tester(msg));
  }

  private isMentionedInMessage(name: string, message: string): boolean {
    if (!message || !name) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}\\b`, "i");
    return re.test(message);
  }

  private hasShellIntent(message: string): boolean {
    return SHELL_INTENT_RE.test(message);
  }

  private hasFileWriteIntent(message: string): boolean {
    return FILE_WRITE_INTENT_RE.test(message);
  }

  private hasFileEditIntent(message: string): boolean {
    return FILE_EDIT_INTENT_RE.test(message);
  }

  private hasKnowledgeLibraryIntent(message: string): boolean {
    return (
      KNOWLEDGE_LIBRARY_INTENT_RE.test(message) ||
      WEBSITE_IMPORT_INTENT_RE.test(message)
    );
  }

  private hasScheduleIntent(message: string): boolean {
    return SCHEDULE_INTENT_RE.test(message);
  }

  private hasHtmlArtifactIntent(message: string): boolean {
    return HTML_ARTIFACT_INTENT_RE.test(message);
  }

  private hasImageAttachIntent(message: string): boolean {
    return IMAGE_ATTACH_INTENT_RE.test(message);
  }

  private hasEmailInboxIntent(message: string): boolean {
    return EMAIL_INBOX_INTENT_RE.test(message);
  }

  private hasEmailOrganizationIntent(message: string): boolean {
    return EMAIL_ORGANIZATION_INTENT_RE.test(message);
  }
  private hasVerifyContactIntent(message: string): boolean {
    return (
      VERIFY_CONTACT_INTENT_RE.test(message) ||
      GATHER_CONTACT_INTENT_RE.test(message)
    );
  }

  private hasEmailSendIntent(message: string): boolean {
    return EMAIL_SEND_INTENT_RE.test(message);
  }
}
