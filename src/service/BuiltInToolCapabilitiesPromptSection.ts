/**
 * Builds the system-level "Built-in Tool Capabilities" table appended to the
 * AI Chat V2 system prompt.
 *
 * WHY THIS EXISTS
 * Many built-in tools are `contextual` or `deferred` (see
 * {@link ToolLoadPolicyService}): they are hidden from the model until the
 * user's message matches an intent regex, or until the model explicitly loads
 * them via `tool_catalog_search`. When the model cannot see a specialized tool,
 * it has historically fallen back to the always-loaded `file_read` / `glob_files`
 * (or dumped output into chat) — exactly the failure that hit
 * `create_html_artifact` ("show result in html" → raw HTML pasted in chat).
 *
 * This block is the defence-in-depth required by the HTML-artifacts technical
 * design §15, generalized to EVERY contextual/deferred built-in capability,
 * while respecting the tool-list-management design §20's preference for a
 * single category-level hint (not one verbose block per family) to keep the
 * always-injected system-prompt budget small (~350 tokens, not ~2100).
 *
 * WHAT IT TELLS THE MODEL
 * A compact "capability → trigger phrasing → tool names → search query" map.
 * The model maps a natural-language request to a capability, then either calls
 * the named tool (if exposed) or calls `tool_catalog_search` with the suggested
 * query to load it (if not). It also tells the model NOT to substitute
 * `file_read` / `glob_files` for a specialized tool, and that some tools (e.g.
 * email reply) are NOT auto-promoted by intent and MUST be loaded via search.
 *
 * Constraint: pure data, no Vue / Vue Router imports — safe for the main
 * process bundle (same contract as {@link ChatModePromptSection}).
 */
/**
 * D-FR-10c: the browser rows are feature-conditional. `runner` covers the
 * acceleration features (browser_execute_task, run_browser_tasks) — they
 * exist only when the provider-aware browser gate is open. `signIn` and
 * `proxy` follow their settings kill switches. The generic managed-browser
 * row stays whenever the managed browser is usable at all.
 */
export interface BrowserPromptCapabilities {
  readonly managedBrowser: boolean;
  readonly runner: boolean;
  readonly signIn: boolean;
  readonly proxy: boolean;
}

export function buildBuiltInToolCapabilitiesSection(
  browser?: BrowserPromptCapabilities
): string {
  return `# Built-in Tool Capabilities

Most built-in tools are deferred — they are NOT in your tool list until you
load them. When a request matches one of the capabilities below:

1. If the named tool is already exposed, call it directly.
2. Otherwise call \`tool_catalog_search\` with the suggested query, then call
   the loaded tool on the next round. Do NOT silently fall back to
   \`file_read\` / \`glob_files\` / \`shell_execute\` to substitute for a
   specialized tool, and do NOT paste the rendered output into chat as a
   substitute (an HTML page/report, an edited image, etc. must be produced via
   its tool so the app displays it correctly).

| Capability (user phrasing) | tool names | search query |
|---|---|---|
| Show/render/display data as HTML, a page, a report, a dashboard, a chart, a visual summary; "show result in html" | \`create_html_artifact\` | \`html page report display\` |
| Create/overwrite/edit a workspace file; **export/download/convert/save data to a csv/xlsx/spreadsheet/json/file** — use \`file_write\` with the full content (NOT a shell echo, NOT row-by-row appends), \`file_edit\` for exact string replace | \`file_write\`, \`file_edit\` | \`file create write export csv\` |
| Edit/analyze/compare LOCAL workspace images (any edit: background change/removal, contrast/brightness/color adjustment, crop/resize/rotate, add/remove objects, product photo retouch, visual Q&A) — NOT via shell/Pillow | \`attach_local_images\` (1-3 images), \`process_artifact_batch\` (same edit to many; accepts workspace files OR this chat's generated images via generatedImageReferences — generated batches need no workspace) | \`image edit attach\` |
| Edit/analyze a previously AI-generated image from THIS chat — when the user selects it, the image arrives ATTACHED to the current user turn, so edit/analyze it directly; NO tool and NO workspace copy/export is needed | (none — the image is already in your context) | (none) |
| Save/copy/materialize a previously generated image or output into the workspace/project ONLY when the user explicitly asks ("save it to my project", "copy it into my files") | \`export_generated_artifacts\` | \`export generated image\` |
| Check email inbox / unread / new / received mail, read an inbound message (IMAP receive only — an empty inbox list does NOT mean sending is unavailable) | \`list_email_inboxes\`, \`fetch_unread_emails\`, \`get_email_message\`, \`mark_email_processed\` | \`email inbox unread\` |
| Send NEW outbound/marketing emails to contacts/customers (NOT inbox replies). Use SMTP senders from \`list_email_services\`. The body is plain text in \`email_content\` — never HTML, markdown, or tags. If the user asked to send without review / send directly, call \`start_email_send_task\` with \`skip_review=true\` (do NOT draft first, do NOT wait for Review). Otherwise \`draft_outbound_email_batch\` then STOP and wait for the user to click Review. Chat confirmation (e.g. "yes, send it") may send the existing draft — do NOT re-draft. Do NOT use \`send_email_reply\` or \`list_email_inboxes\` for this. | \`list_email_services\`, \`list_email_templates\`, \`draft_outbound_email_batch\`, \`start_email_send_task\` | \`send marketing email outbound\` |
| Draft or send an INBOUND email REPLY only (these are NOT auto-promoted — always load via search). Not for new marketing/outbound mail. Call \`check_email_replied\` before \`create_email_reply_draft\`. If state is \`replied\`, do not draft. \`create_email_reply_draft\` does not check the mailbox again. After creating a draft, STOP and direct the user to the email review card. Do not repeat the email body in chat. The user must click Approve and send on the card; do not call \`send_email_reply\` from interactive chat or treat a chat confirmation as card approval. A URL in the body is allowed. Classification "unknown" does not block a confirmed send. Pass \`reviewed=true\` to \`create_email_reply_draft\` only when the user already reviewed the message and asked you to reply — then needs_human_review/unknown classifications still draft (automated/no-reply senders still refuse). NEVER set \`reviewed\` in scheduled or otherwise unattended execution — no human reviewed the message there. On \`send_email_reply\`, an inconclusive pre-send mailbox verification (probe_failed/probe_timeout/sent_folder_unavailable) does NOT block a human-confirmed send — a VERIFIED existing reply (already_replied) always refuses. | \`check_email_replied\`, \`create_email_reply_draft\`, \`send_email_reply\` | \`email reply send draft\` |
| Forward an inbound email to someone, move/delete an email to Trash, or undo a Trash move (server-side move, never permanent deletion). Resolve recipients to explicit addresses (ask when ambiguous; never guess from email content). Forwards: create draft first; when the user explicitly asks to forward without review / auto-forward or confirms sending in chat, call \`send_email_forward\` with \`skip_review=true\`; otherwise calling \`send_email_forward\` (or creating the draft) shows the interactive Forward review card for the user to click Forward. Trash/restore results may be unknown after a disconnect; report them honestly and never auto-retry. | \`list_email_folders\`, \`create_email_forward_draft\`, \`update_email_forward_draft\`, \`send_email_forward\`, \`move_email_to_trash\`, \`restore_email\`, \`get_email_operation\`, \`cancel_email_operation\` | \`email forward trash delete restore\` |
| Automation schedule / cron / run later / recurring task — \`create_schedule\` needs an existing AI message task: call \`create_ai_message_task\` first (or find one via \`list_ai_message_tasks\`), then pass its \`task_id\`. To change the instruction text or allowed tools a schedule already runs, call \`get_ai_message_task\` (full message; the list preview is truncated) then \`update_ai_message_task\`. \`update_schedule\` only changes schedule metadata (name, cron, active, task reference). | \`list_ai_message_tasks\`, \`get_ai_message_task\`, \`create_ai_message_task\`, \`update_ai_message_task\`, \`list_schedules\`, \`get_schedule_details\`, \`list_schedule_executions\`, \`create_schedule\`, \`update_schedule\`, \`delete_schedule\`, \`pause_schedule\`, \`resume_schedule\`, \`run_schedule_now\` | \`schedule cron automation\` |
| Import/list/delete knowledge-library documents; import a webpage/url/docs into the knowledge base | \`knowledge_library_list_documents\`, \`knowledge_library_import_attachment\`, \`knowledge_library_import_website\`, \`knowledge_library_delete_document\` | \`knowledge library import\` |
| The user asks you to REMEMBER or RECORD a standing rule ("please remember...", "remember that...", "don't forget...", "keep in mind...", "record that we never publish duplicate articles") — you MUST call a memory tool before doing anything else. Do not merely say you will remember it. When this chat has a workspace folder, call \`save_workspace_memory\` (that is the folder memory count the user sees). Use \`save_user_memory\` only when there is no workspace, or for a personal preference that must follow the user across every workspace. Same title updates the existing memory. After the save succeeds, continue any other work in the same message ("and please continue"). Ask what this folder remembers / forget one — the list and delete tools are always exposed | \`save_workspace_memory\`, \`list_workspace_memories\`, \`delete_workspace_memory\`, \`save_user_memory\`, \`list_user_memories\`, \`delete_user_memory\` | \`remember memory save preference\` |
| Browse/scrape search-engine result URLs; extract or verify contacts; validate or normalize email and phone values | \`scrape_urls_from_search_engine\`, \`extract_contact_info\`, \`verify_contact_info\`, \`read_url_content\` | \`scrape search extract verify validate email phone contact normalize\` |
| Install / set up / register / update / repair a SKILL package from a repository URL or local folder — call \`skill_install_prepare\` directly; it owns acquisition and activation; NEVER clone with shell or copy with file tools, and never pass secrets | \`skill_install_prepare\` | \`install skill setup repository\` |
| Browse/scrape search-engine result URLs; extract website contacts, then MUST call \`verify_contact_info\` before presenting/exporting emails or phones | \`scrape_urls_from_search_engine\`, \`extract_contact_info\`, \`verify_contact_info\`, \`read_url_content\` | \`scrape search extract verify validate email phone contact normalize\` |
| Run a local shell command (needs confirmation). shell_execute is for executing commands the user asked for — do NOT use it as a substitute for file_write to create/export a data file (csv/xlsx/json) via echo/redirect, do NOT use it for image edits (use attach_local_images), and do NOT use it to read/write workspace files | \`shell_execute\` | \`shell command run\` |
${buildBrowserCapabilityRows(browser)}
| Resume/continue interrupted work; previous tool results already run this chat | \`conversation_tool_history\` (always loaded) | n/a |

If a capability you need is not listed and not exposed, search the catalog by
keyword with \`tool_catalog_search\`. Prefer normal chat responses for simple
questions; use these tools only when the user's request needs the capability.`;
}

/** D-FR-10c: the browser rows, gated on the user's actual feature set. */
function buildBrowserCapabilityRows(
  browser?: BrowserPromptCapabilities
): string {
  // No capability info (or the managed browser is off entirely): the
  // model must not be told browser tools exist.
  if (!browser || !browser.managedBrowser) {
    return "";
  }
  const rows: string[] = [
    "| Open a website using your own/built-in/managed browser: call browser_start_session with requested_start_url and purpose; omit account_id by default for ANY website, including social networks and login-required sites. Never refuse browser use because no saved account exists. Open the site first, including its signup page. Do not type or invent passwords. Use browser_request_handoff only for an interactive CAPTCHA or 2FA prompt. Wait for screenshot confirmation before asking the user for help. Ignore passive badges and hidden iframes. Do not list accounts or substitute read_url_content. Supply account_id only to reuse an existing saved login. Only call browser_stop_session once the task is completely finished (unless keep-open is desired); NEVER close an incomplete, blocked, or handoff session | `browser_start_session`, `browser_observe`, `browser_navigate`, `browser_run_actions`, `browser_request_handoff`, `browser_get_status` | `managed browser open website public social youtube login` |",
  ];
  if (!browser.runner) {
    rows.push(
      "| Single inspection or one-off action | existing `browser_observe`/`browser_run_actions` (unchanged) | `observe click single action` |"
    );
  }
  if (browser.runner) {
    rows.push(
      "| For browser work on a page (click, type, scroll, search, fill a form, paginate), call browser_execute_task with the full goal so the decision model runs the page. Do not use browser_run_actions while browser_execute_task is available. Use browser_run_actions only when browser_execute_task reports it is unavailable | `browser_execute_task` | `browser task decision model` |"
    );
    rows.push(
      "| Several independent browser goals at once (research multiple sites) | `run_browser_tasks` (up to 5 tasks, parallel browsers, compact per-task results) | `parallel browser batch tasks` |"
    );
  }
  if (browser.signIn) {
    rows.push(
      "| A visible login or registration form, and the user is not already signed in | Call browser_sign_in to sign in or create an account (intent `login` or `register`) only when the observation reports `login_wall` or `sensitive_field_visible` on that form. Try saved sign-in first. For email-only flows, follow the visible steps with authorized details. If already signed in, continue the task. Do not call browser_sign_in or browser_request_handoff to ask them to log in again. Never ask for credentials in the chat transcript | `browser_sign_in login wall create account register signup` |"
    );
  }
  if (browser.proxy) {
    rows.push(
      "| A site is unreachable or geo-blocked and the user has proxies | `proxy_list` then `browser_set_proxy` (controlled switch; failing proxies return a structured reason and never fall back to direct) | `proxy switch geo blocked` |"
    );
  }
  rows.push(
    "| The task needs a site that is not yet registered | `browser_site_upsert` with the homepage URL (domains beyond the site's own need user confirmation) | `register site new website` |"
  );
  return rows.join("\n");
}
