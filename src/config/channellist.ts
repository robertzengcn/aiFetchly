export const EXTRAMODULECHANNE_LIST = "extramodule:list";
export const EXTRAMODULECHANNE_INSTALL = "extramodule:install";
export const EXTRAMODULECHANNE_UNINSTALL = "extramodule:uninstall";
export const EXTRAMODULECHANNE_MESSAGE = "extramodule:message";
export const OPENDIRECTORY = "open:directory";
export const VIDEODOWNLOAD = "video:download";
export const VIDEODOWNLOAD_MESSAGE = "video:download:message";
export const VIDEODOWNLOAD_ITEM_MESSAGE = "video:download:message";
//export const SYSTEM_MESSAGE='system:message'
export const VIDEODOWNLOAD_LIST = "video:download:list";
export const VIDEODOWNLOAD_TASK_LIST = "video:download:task:list";
export const SOCIALPLATFORM_LIST = "socialplatform:list";
export const SEARCHSCRAPERAPI = "search:scraper";
export const LISTSESARCHRESUT = "list:searchresult";
export const SEARCHEVENT = "search:event";
export const TASKSEARCHRESULTLIST = "search:result:list";
export const SAVESEARCHERRORLOG = "search:save_error_log";
export const CHECKALLPROXY = "check:proxy";
export const CHECKALLPROXYMESSAGE = "check:proxy:message";
export const PROXYLIST = "proxy:list";
export const PROXYDETAIL = "proxy:detail";
export const PROXYSAVE = "proxy:save";
export const PROXYCHECK = "proxy:check";
export const PROXYIMPORT = "proxy:import";
export const PROXYDELETE = "proxy:delete";
export const REMOVEFAILUREPROXY = "remove:failureproxy";
export const REMOVEFAILUREPROXY_MESSAGE = "remove:failureproxy:message";
export const EMAILEXTRACTIONAPI = "email:extraction:api";
export const EMAILEXTRACTIONMESSAGE = "email:extraction:message";
export const LISTEMAILSEARCHTASK = "list:emailsearchtask";
export const EMAILSEARCHTASKRESULT = "email:search:task:result";
export const EMAILSEARCHTASK_ERROR_LOG_DOWNLOAD =
  "email:search:task:error:log:download";

// Email Extraction Task Edit Channels
export const GETEMAILSEARCHTASK = "email:search:task:get";
export const UPDATEEMAILSEARCHTASK = "email:search:task:update";
export const DELETEEMAILSEARCHTASK = "email:search:task:delete";
export const EMAILEXTRACTION_RESULT_EXPORT = "email:extraction:result:export";
export const EMAIL_SEARCH_TASK_KILL = "email:search:task:kill";
export const EMAIL_SEARCH_TASK_START = "email:search:task:start";

export const EMAILMARKETINGTEMPLIST = "email:marketing:template:list";
export const EMAILMARKETINGTEMPDETAIL = "email:marketing:template:detail";
export const EMAILMARKETINGTEMPUPDATE = "email:marketing:template:update";
export const EMAILMARKETINGTEMPREMOVE = "email:marketing:template:remove";
export const EMAILMARKETINGTEMPPREVIEW = "email:marketing:template:preview";
export const EMAILMARKETINGFILTERLIST = "email:marketing:filter:list";
export const EMAILMARKETFILTERDETAIL = "email:marketing:filter:detail";
export const EMAILMARKETFILTERUPDATE = "email:marketing:filter:update";
export const EMAILFILTERDELETE = "email:filter:delete";
//email service
export const EMAILSERVICEUPDATE = "email:service:update";
export const EMAILSERVICEDETAIL = "email:service:detail";
export const EMAILSERVICELIST = "email:service:list";
export const EMAILSERVICEDELETE = "email:service:delete";
export const EMAILSERVICEEXPORT = "email:service:export";
export const EMAILSERVICEIMPORT = "email:service:import";
export const EMAILSERVICETAGLIST = "email:service:tag:list";
export const EMAILSERVICETAGCREATE = "email:service:tag:create";
export const EMAILSERVICETAGUPDATE = "email:service:tag:update";
export const EMAILSERVICETAGDELETE = "email:service:tag:delete";

//email template
export const EMAILTEMPLATE_LIST = "email:template:list";
export const EMAILTEMPLATE_DETAIL = "email:template:detail";
export const EMAILTEMPLATE_CREATE = "email:template:create";
export const EMAILTEMPLATE_UPDATE = "email:template:update";
export const EMAILTEMPLATE_DELETE = "email:template:delete";
export const EMAILTEMPLATE_BY_TASK = "email:template:by:task";

//buck email send
export const BUCKEMAILSEND = "buck:email:send";
export const BUCKEMAILSENDMESSAGE = "buck:email:send:message";
export const BUCKEMAILTASKLIST = "buck:email:task:list";

export const SENDTESTEMAIL = "send:test:email";
export const RECEIVESENDTESTEMAILMESSAGE = "receive:send:test:email:message";
export const BUCKEMAILTASKSENDLOG = "buck:email:task:sendlog";
export const UNIFIED_EMAIL_SEND_LOG = "buck:email:sendlog:unified";
export const UNIFIED_EMAIL_SEND_LOG_DETAIL =
  "buck:email:sendlog:unified:detail";

// ======== Email receive + AI auto-reply ========
export const EMAIL_RECEIVE_SYNC = "email:receive:sync";
export const EMAIL_RECEIVE_CONNECTION_TEST = "email:receive:connection:test";
export const EMAIL_RECEIVE_MESSAGE_LIST = "email:receive:message:list";
export const EMAIL_RECEIVE_MESSAGE_DETAIL = "email:receive:message:detail";
export const EMAIL_REPLY_MARK_PROCESSED = "email:reply:mark:processed";
export const EMAIL_REPLY_IDENTITY_GET = "email:reply:identity:get";
export const EMAIL_REPLY_IDENTITY_UPDATE = "email:reply:identity:update";
export const EMAIL_REPLY_DRAFT_CREATE = "email:reply:draft:create";
export const EMAIL_REPLY_DRAFT_DETAIL = "email:reply:draft:detail";
export const EMAIL_REPLY_DRAFT_UPDATE = "email:reply:draft:update";
export const EMAIL_REPLY_SEND = "email:reply:send";
// Thread-aware reply reliability (Milestone 1): approval + send-safety.
export const EMAIL_REPLY_DRAFT_APPROVE = "email:reply:draft:approve";
// G02: explicit human-review resolution (renderer user gesture only — never
// exposed to AI tools).
export const EMAIL_REPLY_DRAFT_RESOLVE_REVIEW =
  "email:reply:draft:resolve-review";
export const EMAIL_REPLY_SEND_ATTEMPT_DETAIL =
  "email:reply:send:attempt:detail";
export const EMAIL_REPLY_DELIVERY_RECONCILE = "email:reply:delivery:reconcile";
export const EMAIL_REPLY_KNOWLEDGE_SCOPE_GET =
  "email:reply:knowledge:scope:get";
export const EMAIL_REPLY_KNOWLEDGE_SCOPE_UPDATE =
  "email:reply:knowledge:scope:update";
export const EMAIL_AUTO_REPLY_AUDIT_LIST = "email:autoreply:audit:list";
export const EMAIL_AUTO_REPLY_AUDIT_DETAIL = "email:autoreply:audit:detail";
export const EMAIL_REPLY_CHECK_REPLIED = "email:reply:check:replied";
// Email organization (forward / trash / restore) — Stage B channel surface.
// Manual mailbox controls are ordinary validated handlers (no AI gate);
// draft create/update are AI-gated because they serve AI-function requests.
export const EMAIL_ORG_CAPABILITIES = "email:organization:capabilities";
export const EMAIL_ORG_FOLDERS = "email:organization:folders";
export const EMAIL_FORWARD_DRAFT_CREATE = "email:forward:draft:create";
export const EMAIL_FORWARD_DRAFT_UPDATE = "email:forward:draft:update";
export const EMAIL_FORWARD_DRAFT_DETAIL = "email:forward:draft:detail";
export const EMAIL_FORWARD_DRAFT_DISCARD = "email:forward:draft:discard";
export const EMAIL_FORWARD_DRAFT_FOR_MESSAGE = "email:forward:draft:for-message";
export const EMAIL_ORG_AUTHORIZE = "email:organization:authorize";
export const EMAIL_ORG_SEND = "email:organization:forward:send";
export const EMAIL_ORG_TRASH = "email:organization:trash";
export const EMAIL_ORG_RESTORE = "email:organization:restore";
export const EMAIL_ORG_OPERATION_GET = "email:organization:operation:get";
export const EMAIL_ORG_OPERATION_CANCEL = "email:organization:operation:cancel";
export const EMAIL_ORG_OPERATION_RECONCILE = "email:organization:operation:reconcile";
export const EMAIL_ORG_SEARCH = "email:organization:search";
export const EMAIL_ORG_OPERATION_LIST = "email:organization:operation:list";
export const EMAIL_ORG_TRASH_SELECTION_START = "email:organization:trash:start";
export const EMAIL_ORG_DIAGNOSTICS = "email:organization:diagnostics";
export const EMAIL_ORG_SELECTION_PREPARE = "email:organization:selection:prepare";
export const SOCIALACCOUNTlIST = "socialaccount:list";
export const SOCIALACCOUNTDETAIL = "socialaccount:detail";
export const SOCIALACCOUNTSAVE = "socialaccount:save";
export const SOCIALACCOUNTDELETE = "socialaccount:delete";
export const SOCIAL_ACCOUNT_LOGIN = "socialaccount:login";
export const SOCIAL_ACCOUNT_LOGIN_MESSSAGE = "socialaccount:login:msg";
export const SOCIAL_ACCOUNT_LOGIN_UPLOADCOOKIES =
  "socialaccount:upload:cookies";
export const SOCIAL_ACCOUNT_CLEAN_COOKIES = "socialaccount:clean:cookies";
export const SOCIAL_ACCOUNT_SHOW_PLATFORMPAGE =
  "socialaccount:show:platformpage";
// Secure session metadata (renderer-safe: no cookie values).
export const SOCIAL_ACCOUNT_SESSION_METADATA = "socialaccount:session:metadata";
// Q-01/R02: per-account AI opt-in editing (read + toggle).
// R09/Q-01: the ONE-TIME existing-account opt-in prompt (list + submit).
export const SOCIAL_ACCOUNT_AI_OPTIN_PENDING =
  "social-account:ai-optin-pending";
export const SOCIAL_ACCOUNT_AI_OPTIN_SUBMIT =
  "social-account:ai-optin-submit";
export const SOCIAL_ACCOUNT_GET_AI_USE_ENABLED =
  "socialaccount:get-ai-use-enabled";
export const SOCIAL_ACCOUNT_SET_AI_USE_ENABLED =
  "socialaccount:set-ai-use-enabled";
// N08/S-FR-06: the SITE REGISTRY list for renderer selectors (names +
// ids only — no secrets).
export const BROWSER_SITE_LIST = "browser-site:list";
// Browser-profile import (feature-flagged; see src/config/featureFlags.ts).
export const SOCIAL_ACCOUNT_BROWSER_IMPORT_AVAILABILITY =
  "socialaccount:browser-import:availability";
export const SOCIAL_ACCOUNT_BROWSER_IMPORT_START =
  "socialaccount:browser-import:start-pairing";
export const SOCIAL_ACCOUNT_BROWSER_IMPORT_CANCEL =
  "socialaccount:browser-import:cancel";
// Main -> renderer import events (progress + terminal result).
export const SOCIAL_ACCOUNT_BROWSER_IMPORT_EVENT =
  "socialaccount:browser-import:event";
export const VIDEODOWNLOADTASK_RETRY = "video:downloadtask:retry";
export const VIDEODOWNLOADITEM_RETRY = "video:downloaditem:retry";
export const VIDEODOWNLOADITEM_EXPLORER = "video:downloaditem:explorer";
export const VIDEODOWNLOADITEM_DELETE = "video:downloaditem:delete";
export const VIDEODOWN_TASK_ERROR_LOG = "video:download:error:log";
export const VIDEODOWNLOAD_ERROR_LOG_DOWNLOAD =
  "video:download:error:log:download";
export const VIDEODOWN_TASK_ERROR_LOG_QUERY =
  "video:download:task:error:log:query";
export const VIDEO_CAPTION_GENERATE = "video:caption:generate";
export const VIDEO_CAPTION_GENERATE_MESSAGE = "video:caption:generate:message";
export const EXTRAMODULE_UPGRADE = "extramodule:upgrade";
export const EXTRAMODULE_UPGRAD_MESSAGE = "extramodule:upgrade:message";
export const VIDEOTASKDOWNLOAD_RETRY_MESSAGE =
  "videotask:download:retry:message";
export const VIDEODOWNLOAD_LOG_QUERY = "video:download:log:query";
export const VIDEODOWNLOAD_DETAIL_QUERY = "video:download:detail:query";
export const VIDEODOWNLOAD_OPEN_CAPTIONFILE = "video:download:open:captionfile";
export const SYSTEM_SETTING_LIST = "system_setting:list";
export const VIDEO_INFORMATION_TRANSLATE = "video:information:translate";
export const VIDEO_VOICE_TRANSLATE = "video:voice:translate";
export const SYSTEM_SETTING_UPDATE = "system_setting:update";
export const QUERY_USER_INFO = "user:info";
// Subscription entitlement reconciliation (PRD: subscription-entitlement-reconciliation).
// Manual / test / renderer-initiated pull — calls the service, never TypeORM.
export const USER_REFRESH_ENTITLEMENT = "user:refresh-entitlement";
// Renderer asks main to open the pricing page (records pricingOpenedAt + retry loop).
export const USER_OPEN_PRICING_PLAN = "user:open-pricing-plan";
// Main -> renderer broadcast of the new entitlement snapshot (only when changed).
export const USER_INFO_UPDATED = "user:info:updated";
export const OPENLOGINPAGE = "open:page";
export const GET_LOGIN_URL = "user:get_login_url";
export const CANCEL_DESKTOP_LOGIN = "user:cancel_desktop_login";
export const USER_LOGIN = "user:Login";
export const NATIVATECOMMAND = "navigate:command";
export const LOGIN_STATUS = "login:status";
export const CHECK_LOGIN_SUCCEEDED = "user:check_login_succeeded";
export const VIDEO_PUBLISH = "video:publish";
export const VIDEO_PUBLISH_RECORD_MESSAGE = "video:publish:record:message";
export const VIDEO_PUBLISH_RECORD_DELETE = "video:publish:record:delete";
export const VIDEO_PUBLISH_RECORD_LIST = "video:publish:record:list";
export const SYSTEM_MESSAGE = "system:message";
export const RETRYSEARCHTASK = "search:retry_task";
export const CHOOSEFILEDIALOG = "choose:file:dialog";

// Search Task Edit Channels
export const GET_SEARCH_TASK_DETAILS = "search:task:get_details";
export const UPDATE_SEARCH_TASK = "search:task:update";
export const SEARCH_TASK_UPDATE_EVENT = "search:task:update:event";
export const CREATE_SEARCH_TASK_ONLY = "search:task:create_only";
export const EXPORT_SEARCH_RESULTS = "search:result:export";
export const KILL_SEARCH_PROCESS = "search:kill_process";

// Schedule Management Channels
export const SCHEDULE_CREATE = "schedule:create";
export const SCHEDULE_UPDATE = "schedule:update";
export const SCHEDULE_DELETE = "schedule:delete";
export const SCHEDULE_ENABLE = "schedule:enable";
export const SCHEDULE_DISABLE = "schedule:disable";
export const SCHEDULE_PAUSE = "schedule:pause";
export const SCHEDULE_RESUME = "schedule:resume";
export const SCHEDULE_RUN_NOW = "schedule:run_now";
export const SCHEDULE_LIST = "schedule:list";
export const SCHEDULE_DETAIL = "schedule:detail";
export const SCHEDULE_BY_TASK_TYPE = "schedule:by_task_type";
export const SCHEDULE_SEARCH = "schedule:search";
export const SCHEDULE_EXPORT = "schedule:export";
export const SCHEDULE_IMPORT = "schedule:import";

// Execution Management Channels
export const EXECUTION_HISTORY = "schedule:execution:history";
export const EXECUTION_STATISTICS = "schedule:execution:statistics";
export const EXECUTION_RECENT = "schedule:execution:recent";

// Dependency Management Channels
export const DEPENDENCY_ADD = "schedule:dependency:add";
export const DEPENDENCY_REMOVE = "schedule:dependency:remove";
export const DEPENDENCY_GRAPH = "schedule:dependency:graph";
export const DEPENDENCY_VALIDATE = "schedule:dependency:validate";

// Scheduler Management Channels
export const SCHEDULER_STATUS = "scheduler:status";
export const SCHEDULER_START = "scheduler:start";
export const SCHEDULER_STOP = "scheduler:stop";
export const SCHEDULER_RELOAD = "scheduler:reload";

// Utility Channels
export const CRON_VALIDATE = "cron:validate";
export const CRON_NEXT_RUN_TIME = "cron:next_run_time";
export const USER_CHECK_LOGIN = "user:checklogin";
export const USER_SIGNOUT = "user:signout";

// App Information Channels
export const GET_APP_INFO = "app:info";

// About / App Update Channels (About aiFetchly page)
/** Renderer→Main: open the allowlisted official website via shell.openExternal. */
export const APP_OPEN_WEBSITE = "app:open:website";
/** Renderer→Main: fetch a snapshot of the current update status. */
export const APP_GET_UPDATE_STATUS = "app:update:status";
/** Renderer→Main: trigger a manual GitHub update check (cooldown + concurrency guarded). */
export const APP_CHECK_FOR_UPDATES = "app:check-for-updates";
/** Renderer→Main: quit and install a downloaded update (only when ready-to-restart). */
export const APP_INSTALL_UPDATE = "app:install-update";
/** Main→Renderer: pushed on every update status state transition. */
export const APP_UPDATE_STATUS_EVENT = "app:update:status:event";

// Platform Management Channels
export const PLATFORM_LIST = "platform:list";
export const PLATFORM_DETAIL = "platform:detail";
export const PLATFORM_CREATE = "platform:create";
export const PLATFORM_UPDATE = "platform:update";
export const PLATFORM_DELETE = "platform:delete";
export const PLATFORM_VALIDATE = "platform:validate";
export const PLATFORM_STATISTICS = "platform:statistics";
export const PLATFORM_TOGGLE = "platform:toggle";


// Language Preference Channels
export const LANGUAGE_PREFERENCE_GET = "language:preference:get";
export const LANGUAGE_PREFERENCE_UPDATE = "language:preference:update";

// Website Analysis Channels
export const ANALYZE_WEBSITE = "search:analyze-website";
export const ANALYZE_WEBSITE_PROGRESS = "search:analyze-website:progress";

// RAG (Retrieval-Augmented Generation) Channels
export const RAG_INITIALIZE = "rag:initialize";
export const RAG_QUERY = "rag:query";
export const RAG_UPLOAD_DOCUMENT = "rag:upload-document";
export const RAG_GET_STATS = "rag:get-stats";
export const RAG_TEST_PIPELINE = "rag:test-pipeline";
export const RAG_GET_DOCUMENTS = "rag:get-documents";
export const RAG_GET_DOCUMENT = "rag:get-document";
export const RAG_UPDATE_DOCUMENT = "rag:update-document";
export const RAG_DELETE_DOCUMENT = "rag:delete-document";
export const RAG_GET_DOCUMENT_STATS = "rag:get-document-stats";
export const RAG_SEARCH = "rag:search";
export const RAG_GET_SUGGESTIONS = "rag:get-suggestions";
export const RAG_GET_SEARCH_ANALYTICS = "rag:get-search-analytics";
export const RAG_UPDATE_EMBEDDING_MODEL = "rag:update-embedding-model";
export const RAG_GET_AVAILABLE_MODELS = "rag:get-available-models";
export const RAG_TEST_EMBEDDING_SERVICE = "rag:test-embedding-service";
export const RAG_CLEAR_CACHE = "rag:clear-cache";
export const RAG_CLEANUP = "rag:cleanup";
export const RAG_CHUNK_AND_EMBED_DOCUMENT = "rag:chunk-and-embed-document";
export const RAG_DOWNLOAD_DOCUMENT = "rag:download-document";
export const RAG_GET_DOCUMENT_ERROR_LOG = "rag:get-document-error-log";
export const RAG_CHECK_DOCUMENT_DUPLICATE = "rag:check-document-duplicate";
export const RAG_IMPORT_WEBSITE = "rag:import-website";
export const RAG_IMPORT_WEBSITE_PROGRESS = "rag:import-website:progress";

// File Dialog Channels
export const SHOW_OPEN_DIALOG = "show-open-dialog";
export const GET_FILE_STATS = "get-file-stats";
export const SAVE_TEMP_FILE = "save-temp-file";
export const SAVE_TEMP_FILE_PROGRESS = "save-temp-file:progress";
export const SAVE_TEMP_FILE_COMPLETE = "save-temp-file:complete";

// AI Chat Channels
export const AI_CHAT_MESSAGE = "ai-chat:message";
export const AI_CHAT_STREAM = "ai-chat:stream";
export const AI_CHAT_STREAM_STOP = "ai-chat:stream-stop";
export const AI_CHAT_STREAM_CHUNK = "ai-chat:stream-chunk";
export const AI_CHAT_STREAM_COMPLETE = "ai-chat:stream-complete";
/** Resume a skill/tool call after the user granted permission in the chat UI. */
export const AI_CHAT_RESUME_TOOL_AFTER_PERMISSION =
  "ai-chat:resume-tool-after-permission";
export const AI_CHAT_HISTORY = "ai-chat:history";
export const AI_CHAT_CLEAR = "ai-chat:clear";
export const AI_CHAT_CONVERSATIONS = "ai-chat:conversations";
/** Main->Renderer: file operation record emitted after AI chat file_write/file_edit */
export const AI_FILE_OPERATION = "ai-chat:file-operation";
/** Renderer->Main: open a file in the system default application */
export const AI_FILE_OPEN = "ai-chat:file-open";
export const AI_KEYWORDS_GENERATE = "ai-keywords:generate";

// ==================== AI Chat V2 Channels ====================
export const AI_CHAT_V2_MODELS = "ai-chat-v2:models";
export const AI_CHAT_V2_CONVERSATIONS = "ai-chat-v2:conversations";
export const AI_CHAT_V2_HISTORY = "ai-chat-v2:history";
export const AI_CHAT_V2_STREAM = "ai-chat-v2:stream";
export const AI_CHAT_V2_STREAM_STOP = "ai-chat-v2:stream-stop";
export const AI_CHAT_V2_STREAM_CHUNK = "ai-chat-v2:stream-chunk";
export const AI_CHAT_V2_STREAM_COMPLETE = "ai-chat-v2:stream-complete";
/** Main→Renderer: open AI Chat V2 and select a conversation (desktop notify click). */
export const AI_CHAT_V2_OPEN_FROM_NOTIFY = "ai-chat-v2:open-from-notify";
export const AI_CHAT_V2_CLEAR_CONVERSATION = "ai-chat-v2:clear-conversation";
export const AI_CHAT_V2_CLEAR_ALL = "ai-chat-v2:clear-all";
/** Resume a V2 skill/tool call after the user granted permission in the chat UI. */
export const AI_CHAT_V2_RESUME_TOOL_AFTER_PERMISSION =
  "ai-chat-v2:resume-tool-after-permission";
/** Deny a V2 scheduled-loop tool call paused for permission (deny-and-continue). */
export const AI_CHAT_V2_DENY_TOOL_PERMISSION =
  "ai-chat-v2:deny-tool-permission";
// Plan Mode channels
export const AI_CHAT_V2_PLAN_STATE = "ai-chat-v2:plan-state";
export const AI_CHAT_V2_ANSWER_QUESTION = "ai-chat-v2:answer-question";
export const AI_CHAT_V2_APPROVE_PLAN = "ai-chat-v2:approve-plan";
export const AI_CHAT_V2_REJECT_PLAN = "ai-chat-v2:reject-plan";
export const AI_CHAT_V2_REQUEST_PLAN_CHANGES =
  "ai-chat-v2:request-plan-changes";
export const AI_CHAT_V2_PLAN_VERSIONS = "ai-chat-v2:plan-versions";
/**
 * Renderer->Main (R12): reconcile persisted plan decision transitions
 * against deterministic pending continuation ids. Returns the one
 * recoverable continuation intent (commit-to-response crash gap) or null.
 */
export const AI_CHAT_V2_PLAN_CONTINUATION_RECOVER =
  "ai-chat-v2:plan-continuation-recover";
export const AI_CHAT_V2_GET_TOOL_APPROVAL_MODE =
  "ai-chat-v2:get-tool-approval-mode";
export const AI_CHAT_V2_SET_TOOL_APPROVAL_MODE =
  "ai-chat-v2:set-tool-approval-mode";
/** Main->renderer: read cached expanded pasted-text bodies for previews. */
export const AI_CHAT_V2_READ_PASTE_CACHE = "ai-chat-v2:read-paste-cache";
export const AI_CHAT_V2_AT_MENTION_SUGGEST = "ai-chat-v2:at-mention-suggest";
/**
 * Renderer->Main: save one generated image into the approved workspace
 * (explicit user intent — no model-facing permission flow). Handler enforces
 * the chat availability gate, authorizes the reference via
 * GeneratedImageReferenceService, and reuses the export_generated_artifacts
 * copy policy.
 */
export const AI_CHAT_V2_EXPORT_GENERATED_IMAGE =
  "ai-chat-v2:export-generated-image";
/**
 * Renderer->Main: fetch the full persisted detail for ONE tool call (request
 * arguments + result receipt) by toolCallId. Backs the click-the-tool-name
 * detail popup in the chat transcript; the transcript card itself only ever
 * shows a bounded summary/preview.
 */
export const AI_CHAT_V2_TOOL_CALL_DETAIL = "ai-chat-v2:tool-call-detail";

// AI Chat V2 pending-message queue & steering (message-queue PRD §12)
export const AI_CHAT_V2_PENDING_CREATE = "ai-chat-v2:pending-message-create";
export const AI_CHAT_V2_PENDING_LIST = "ai-chat-v2:pending-message-list";
export const AI_CHAT_V2_PENDING_STEER = "ai-chat-v2:pending-message-steer";
export const AI_CHAT_V2_PENDING_CANCEL = "ai-chat-v2:pending-message-cancel";
export const AI_CHAT_V2_PENDING_RESUME = "ai-chat-v2:pending-message-resume";
export const AI_CHAT_V2_PENDING_EVENT = "ai-chat-v2:pending-message-event";
export const AI_CHAT_V2_GOAL_CREATE = "ai-chat-v2:goal-create";
export const AI_CHAT_V2_GOAL_GET = "ai-chat-v2:goal-get";
export const AI_CHAT_V2_GOAL_LOOP_START = "ai-chat-v2:goal-loop-start";
export const AI_CHAT_V2_GOAL_LOOP_STOP = "ai-chat-v2:goal-loop-stop";
export const AI_CHAT_V2_GOAL_EVENT = "ai-chat-v2:goal-event";
// AI Chat V2 Scheduled Loop channels (renderer->main invoke + main->renderer broadcast).
// Handlers check USER_AI_ENABLED before parsing payloads (FR-17, technical-design §12.2).
export const AI_CHAT_V2_SCHEDULED_LOOP_CREATE =
  "ai-chat-v2:scheduled-loop-create";
export const AI_CHAT_V2_SCHEDULED_LOOP_GET = "ai-chat-v2:scheduled-loop-get";
export const AI_CHAT_V2_SCHEDULED_LOOP_PAUSE =
  "ai-chat-v2:scheduled-loop-pause";
export const AI_CHAT_V2_SCHEDULED_LOOP_RESUME =
  "ai-chat-v2:scheduled-loop-resume";
export const AI_CHAT_V2_SCHEDULED_LOOP_STOP = "ai-chat-v2:scheduled-loop-stop";
export const AI_CHAT_V2_SCHEDULED_LOOP_STOP_RUN =
  "ai-chat-v2:scheduled-loop-stop-run";
// Skill installation channels (natural-language-skill-installation design §15.1).
// PREPARE/APPROVE serve the AI-driven install flow and check USER_AI_ENABLED
// first; STATUS/CANCEL are plain lifecycle queries. SUBMIT_SECRET is a
// dedicated secure channel — the value never travels through chat or tool JSON.
export const SKILL_INSTALL_PREPARE = "skill-install:prepare";
export const SKILL_INSTALL_APPROVE = "skill-install:approve";
// Typed dependency-install approval (PRD §18): renderer-only, token-gated
// like APPROVE; installation runs through the catalog-validated system
// dependency module, never repository shell text.
export const SKILL_INSTALL_APPROVE_DEPENDENCY =
  "skill-install:approve-dependency";
export const SKILL_INSTALL_SUBMIT_SECRET = "skill-install:submit-secret";
export const SKILL_INSTALL_STATUS = "skill-install:status";
export const SKILL_INSTALL_CANCEL = "skill-install:cancel";
// Typed retry (FR-20/§10.1): re-run a failed install from the recorded
// canonical source, enforcing the three-same-cause stop rule.
export const SKILL_INSTALL_RETRY = "skill-install:retry";
// Management listing for the skill-management UI (PRD §22.3).
export const SKILL_INSTALL_LIST = "skill-install:list";
export const SKILL_INSTALL_PROGRESS = "skill-install:progress";
// Lifecycle management surface for the skill management UI (PRD §22.3).
export const SKILL_INSTALL_UPDATE = "skill-install:update";
export const SKILL_INSTALL_REPAIR = "skill-install:repair";
export const SKILL_INSTALL_DISABLE = "skill-install:disable";
export const SKILL_INSTALL_ENABLE = "skill-install:enable";
export const SKILL_INSTALL_UNINSTALL = "skill-install:uninstall";
/** Explicit /skill-name invocation (PRD §9.5) — same invocation service as use_skill. */
export const PROMPT_SKILL_INVOKE = "prompt-skill:invoke";
/** Renderer-only approval-token channel (review D1) — never a model tool. */
export const SKILL_INSTALL_APPROVAL_TOKEN = "skill-install:approval-token";
/** Execute one APPROVED plan command (renderer diagnostics view; TODO 5 / FR-16). */
export const SKILL_INSTALL_RUN_COMMAND = "skill-install:run-command";
/** Reveal-source action (audit R9 / PRD §22.3): open the activation
 *  location in the OS file manager. The path comes from the installation
 *  row in the main process — the renderer sends only the installation id. */
export const SKILL_INSTALL_REVEAL_SOURCE = "skill-install:reveal-source";
/** Main->renderer refresh hint after a scheduled turn persists (FR-11). */
export const AI_CHAT_V2_CONVERSATION_UPDATED =
  "ai-chat-v2:conversation-updated";
/** Main->renderer live scheduled-turn token stream (technical-design §13.2). */
export const AI_CHAT_V2_SCHEDULED_STREAM = "ai-chat-v2:scheduled-stream";
/** Main->renderer broadcast after an automatic full compact so the renderer
 * drops the context badge immediately (mirrors the manual compact flow). */
export const AI_CHAT_V2_AUTO_COMPACTED = "ai-chat-v2:auto-compacted";

// ==================== AiChatV2 Recoverable History Channels ====================
// Recoverable conversation history + incremental compaction (technical-design
// §13). History browsing is LOCAL-only (no AI calls, no AI-enable gate);
// compaction status/cancel mirror the AI-gated compact flow.
/** Renderer->Main: search archived history excerpts (local index scan, §13.1). */
export const AI_CHAT_V2_HISTORY_SEARCH = "ai-chat-v2:history-search";
/** Renderer->Main: read archived history source slices (§13.1). */
export const AI_CHAT_V2_HISTORY_READ = "ai-chat-v2:history-read";
/** Renderer->Main: paginated browse of archived history (local, §13.1). */
export const AI_CHAT_V2_HISTORY_BROWSE = "ai-chat-v2:history-browse";
/** Renderer->Main: resolve user-selected passages to exact excerpts (§13.1). */
export const AI_CHAT_V2_HISTORY_RESOLVE_SELECTIONS =
  "ai-chat-v2:history-resolve-selections";
/** Renderer->Main: read whether the recoverable-history UI stage is enabled (design §18, stage 3). */
export const AI_CHAT_V2_HISTORY_UI_ENABLED = "ai-chat-v2:history-ui-enabled";
/** Renderer->Main: read the active compaction run status (§13.1). */
export const AI_CHAT_V2_COMPACTION_STATUS = "ai-chat-v2:compaction-status";
/** Renderer->Main: cancel the active compaction run (§13.1). */
export const AI_CHAT_V2_COMPACTION_CANCEL = "ai-chat-v2:compaction-cancel";
/**
 * Renderer->Main: start (or resume) a bounded compaction run and return
 * immediately (§13.1 start/status/progress). The run continues in the main
 * process; the badge follows progress events + status — never one blocking
 * RPC for the whole batch. Resume is just another start call: fresh claims
 * resume from persisted checkpoints.
 */
export const AI_CHAT_V2_COMPACTION_START = "ai-chat-v2:compaction-start";
/** Main->renderer compaction run lifecycle/progress broadcast (§13.1). */
export const AI_CHAT_V2_COMPACTION_PROGRESS = "ai-chat-v2:compaction-progress";
/**
 * Renderer->Main: continue an incomplete task execution (PRD FR-21, AC-27).
 * Creates a successor execution sharing the parent's lineage ledger (spent
 * allowance carries forward) and re-enters the loop. AI-gated + flag-gated.
 */
export const AI_CHAT_V2_TASK_CONTINUE = "ai-chat-v2:task-continue";
/**
 * Renderer->Main: retry a failed/cancelled task execution (PRD FR-22, AC-28).
 * Disclosed new attempt: a NEW lineage ledger with fresh allowances, the
 * parent recorded for lineage. AI-gated + flag-gated.
 */
export const AI_CHAT_V2_TASK_RETRY = "ai-chat-v2:task-retry";
/**
 * Renderer->Main: read the latest task execution for a conversation (PRD
 * FR-13/14, AC-16/24/25/27/32). Used by history reload to restore the badge
 * from the stored execution row instead of clearing it. AI-gated. Returns
 * null for response-only answers (no enrolled execution → no badge).
 */
export const AI_CHAT_V2_TASK_STATE_GET = "ai-chat-v2:task-state-get";

// ==================== AI Task Completion Rollout Metrics ====================
// §17 rollout monitor (technical-design §17 "Monitor …"; PRD §12 measure
// list). Read-only aggregation over durable ai_task_execution /
// ai_task_execution_ledger / ai_task_operation rows — counters, enums, and
// durations only (never prompts/recipients/summaries). AI-gated: the
// rollout tables only fill for flag-enrolled runs, so the surface is
// meaningless without the subscription that enables the policy.
/** Renderer->Main: read the §17 rollout-metrics snapshot for a window. */
export const AI_TASK_ROLLOUT_METRICS_GET = "ai-task:rollout-metrics-get";

// ==================== AiChatV2 Local Voice Channels ====================
// Local sherpa-onnx STT/TTS for AiChatV2. See
// docs/prd/local-sherpa-onnx-voice-chat-technical-design.md §6.
// Handlers validate payloads (mime/size/text-length) before any worker call.
/** Renderer->Main: read voice runtime + model availability. */
export const AI_CHAT_V2_VOICE_STATUS = "ai-chat-v2:voice-status";
/** Renderer->Main: transcribe a recorded audio payload (push-to-talk STT). */
export const AI_CHAT_V2_VOICE_TRANSCRIBE = "ai-chat-v2:voice-transcribe";
/** Renderer->Main: synthesize speech (TTS) from sanitized assistant text. */
export const AI_CHAT_V2_VOICE_TTS = "ai-chat-v2:voice-tts";
/** Renderer->Main: best-effort cancel of active STT/TTS work. */
export const AI_CHAT_V2_VOICE_CANCEL = "ai-chat-v2:voice-cancel";
/** Renderer->Main: read voice settings view. */
export const AI_CHAT_V2_VOICE_GET_SETTINGS = "ai-chat-v2:voice-get-settings";
/** Renderer->Main: validate + persist voice settings view. */
export const AI_CHAT_V2_VOICE_SET_SETTINGS = "ai-chat-v2:voice-set-settings";
// Phase 5: model download channels
export const AI_CHAT_V2_VOICE_MODEL_LIST = "ai-chat-v2:voice-model-list";
export const AI_CHAT_V2_VOICE_MODEL_DOWNLOAD =
  "ai-chat-v2:voice-model-download";
export const AI_CHAT_V2_VOICE_MODEL_DOWNLOAD_PROGRESS =
  "ai-chat-v2:voice-model-download-progress";
export const AI_CHAT_V2_VOICE_MODEL_CANCEL_DOWNLOAD =
  "ai-chat-v2:voice-model-cancel-download";

// ==================== AI Chat Workspace Redesign Channels ====================
// Redesigned three-region chat workspace (docs/prd/ai-chat-workspace-ui-redesign-*.md).
// Invoke channels are request/response; event channels are main→renderer.
export const AI_CHAT_WORKSPACE_BOOTSTRAP = "ai-chat-workspace:bootstrap";
export const AI_CHAT_WORKSPACE_SELECT = "ai-chat-workspace:select";
export const AI_CHAT_WORKSPACE_UNSUBSCRIBE_DETAIL =
  "ai-chat-workspace:unsubscribe-detail";
export const AI_CHAT_WORKSPACE_START_RUN = "ai-chat-workspace:start-run";
export const AI_CHAT_WORKSPACE_CANCEL_RUN = "ai-chat-workspace:cancel-run";
export const AI_CHAT_WORKSPACE_HISTORY_PAGE = "ai-chat-workspace:history-page";
export const AI_CHAT_WORKSPACE_MARK_READ = "ai-chat-workspace:mark-read";
export const AI_CHAT_WORKSPACE_RENAME = "ai-chat-workspace:rename";
export const AI_CHAT_WORKSPACE_DELETE = "ai-chat-workspace:delete";
export const AI_CHAT_WORKSPACE_DUPLICATE = "ai-chat-workspace:duplicate";
export const AI_CHAT_WORKSPACE_EXPORT = "ai-chat-workspace:export";
export const AI_CHAT_WORKSPACE_ACTIVITY = "ai-chat-workspace:activity";
/**
 * Sidebar project actions (project-folder-actions PRD FR-04): open a project's
 * authoritative folder in the OS file manager. The renderer sends ONLY the
 * workspace key — main resolves the path from the database.
 */
export const AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER =
  "ai-chat-workspace:open-project-folder";
/**
 * Sidebar project actions (PRD FR-06): delete every AiFetchly conversation in
 * a project. Deletes database rows only — never files on disk.
 */
export const AI_CHAT_WORKSPACE_DELETE_PROJECT =
  "ai-chat-workspace:delete-project";
/** Main→Renderer: redacted sidebar projection updates (no content bodies). */
export const AI_CHAT_WORKSPACE_SUMMARY_EVENT =
  "ai-chat-workspace:summary-event";
/** Main→Renderer: revisioned title-only updates (chat-titles design §10.2). */
export const AI_CHAT_WORKSPACE_TITLE_UPDATED = "ai-chat-workspace:title-updated";
/** Main→Renderer: selected-conversation detailed run events. */
export const AI_CHAT_WORKSPACE_DETAIL_EVENT = "ai-chat-workspace:detail-event";
/** Rollout flag read/write (PRD §33): redesign on/off with rollback. */
export const AI_CHAT_WORKSPACE_GET_FLAG = "ai-chat-workspace:get-flag";
export const AI_CHAT_WORKSPACE_SET_FLAG = "ai-chat-workspace:set-flag";
/** Audit R2 G01: renderer→main bounded metrics push (diagnostics export). */
export const AI_CHAT_RENDERER_METRICS_PUSH =
  "ai-chat-renderer-metrics:push";
/** R8 §2: renderer-originated workspace action counts (bounded labels). */
export const AI_CHAT_WORKSPACE_ACTION_COUNT =
  "ai-chat-v2:workspace-action-count";

// AI Provider (Local/Custom) Settings Channels
export const AI_PROVIDER_SETTINGS_GET = "ai-provider:settings:get";
export const AI_PROVIDER_SETTINGS_SAVE = "ai-provider:settings:save";
export const AI_PROVIDER_MODELS_REFRESH = "ai-provider:models:refresh";
export const AI_PROVIDER_CONNECTION_TEST = "ai-provider:connection:test";
export const AI_PROVIDER_API_KEY_CLEAR = "ai-provider:api-key:clear";

// ==================== Slash Command + AiFetchly Config Channels ==============
// Phase 13 (Plan 03b) — see docs/prd/aifetchly-local-extensibility-technical-design.md §17.1.
//
// TRS-05 Strategy A: every invoke handler below uses registerValidatedHandler
// (NOT registerAiValidatedHandler). Built-in dispatch returns show_result
// (no AI call); prompt commands return submit_prompt and the renderer submits
// via AI_CHAT_V2_STREAM which already gates USER_AI_ENABLED FIRST (verified
// at ai-chat-v2-ipc.ts handleStream lines 385-393).
/** Renderer->Main: list renderer-safe slash commands (CMD-07 ranking). */
export const SLASH_COMMAND_LIST = "slash-command:list";
/** Renderer->Main: dispatch one composer submission (CMD-04). */
export const SLASH_COMMAND_DISPATCH = "slash-command:dispatch";
/** Renderer->Main: force a config rescan (DX-02 + success criterion 3). */
export const AIFETCHLY_CONFIG_RELOAD = "aifetchly-config:reload";
/** Renderer->Main: read config status counts (DX-02). */
export const AIFETCHLY_CONFIG_STATUS = "aifetchly-config:status";
/**
 * Main->Renderer EVENT (NOT an invoke handler): emitted via
 * win.webContents.send after a successful reload so the renderer refreshes
 * its command cache. Payload is JSON-stringified {source, summary}.
 *
 * Phase 14 (Plan 14-03 D-04): the payload is additively extended with
 * optional `workspaceId` + `diff` for workspace-originated changes. The
 * existing `{source: "user", summary}` shape is preserved; subscribers
 * that ignore the payload (Phase 13-04 AiChatV2 subscriber) keep working.
 */
export const AIFETCHLY_CONFIG_CHANGED = "aifetchly-config:changed";

// ==================== Workspace Watcher Channels (Phase 14 — Plan 03) =======
// Renderer->Main invoke handlers that drive the workspace-config watcher
// lifecycle. See docs/prd/aifetchly-local-extensibility-technical-design.md
// §10.1 (chat-open acquire flow), §10.4 (switch flow), §13 (trust prompt IPC).
//
// Trust boundary (CFG-02): the handlers NEVER trust a renderer-provided
// workspaceRoot — WorkspaceResolver.resolve(conversationId) is the sole
// source of truth for the watched path. The renderer may pass a workspaceId
// hint (the string returned by acquire), but main always re-resolves the
// root from the approved WorkspaceRecord before forwarding to the manager.
/** Renderer->Main: acquire a watch for the active workspace (chat-open). */
export const AIFETCHLY_WORKSPACE_WATCH_ACQUIRE =
  "aifetchly-workspace-watch:acquire";
/** Renderer->Main: release a watch consumer (chat-close / unmount). */
export const AIFETCHLY_WORKSPACE_WATCH_RELEASE =
  "aifetchly-workspace-watch:release";
/**
 * Renderer->Main: read the trusted workspace AGENTS.md content body for the
 * trust-prompt preview (TRS-07 — renderer never reads the file directly;
 * main returns the content string, never a path).
 */
export const AIFETCHLY_WORKSPACE_TRUST_PREVIEW =
  "aifetchly-workspace-trust:preview";
/** Renderer->Main: set workspace trust scope (TRS-03 prompt actions). */
export const AIFETCHLY_WORKSPACE_TRUST_SET = "aifetchly-workspace-trust:set";

// MCP Tool Management Channels
export const MCP_TOOL_LIST = "mcp:tool:list";
export const MCP_TOOL_ADD = "mcp:tool:add";
export const MCP_TOOL_UPDATE = "mcp:tool:update";
export const MCP_TOOL_DELETE = "mcp:tool:delete";
export const MCP_TOOL_DISCOVER = "mcp:tool:discover";
export const MCP_TOOL_TOGGLE_SERVER = "mcp:tool:toggle:server";
export const MCP_TOOL_TOGGLE_TOOL = "mcp:tool:toggle:tool";
export const MCP_TOOL_TEST_CONNECTION = "mcp:tool:test:connection";
export const MCP_TOOL_TRUST = "mcp:tool:trust";

// Skill Management Channels
export const SKILL_CHECK_PERMISSION = "skill:check-permission";
export const SKILL_GRANT_PERMISSION = "skill:grant-permission";
export const SKILL_DENY_PERMISSION = "skill:deny-permission";
export const SKILL_REVOKE_PERMISSION = "skill:revoke-permission";
export const SKILL_GET_PERMISSION_STATUS = "skill:get-permission-status";

// Skill Import & Management Channels
export const SKILL_IMPORT = "skill:import";
export const SKILL_LIST_INSTALLED = "skill:list-installed";
export const SKILL_TOGGLE = "skill:toggle";
export const SKILL_UNINSTALL = "skill:uninstall";

// System Dependency Channels
export const SYSTEM_DEPENDENCY_RESOLVE = "system-dependency:resolve";
export const SYSTEM_DEPENDENCY_INSTALL = "system-dependency:install";
export const SYSTEM_DEPENDENCY_GET_AUDIT_LOG =
  "system-dependency:get-audit-log";
/** Main→Renderer: ask user to approve a dependency install (includes resolution result). */
export const SYSTEM_DEPENDENCY_PROMPT = "system-dependency:prompt";
/** Renderer→Main: user responded to the dependency install prompt. */
export const SYSTEM_DEPENDENCY_PROMPT_RESPONSE =
  "system-dependency:prompt-response";

// Dashboard Channels
export const DASHBOARD_SUMMARY = "dashboard:summary";
export const DASHBOARD_TRENDS = "dashboard:trends";
export const DASHBOARD_SEARCH_ENGINES = "dashboard:search_engines";
export const DASHBOARD_EMAIL_STATUS = "dashboard:email_status";

// WebSocket Channels
export const WEBSOCKET_EVENT = "websocket:event";
export const WEBSOCKET_CONNECT = "websocket:connect";
export const WEBSOCKET_DISCONNECT = "websocket:disconnect";
export const WEBSOCKET_RECONNECT = "websocket:reconnect";
export const WEBSOCKET_STATUS = "websocket:status";
export const WEBSOCKET_SEND = "websocket:send";

// Contact Extraction Channels
export const START_CONTACT_EXTRACTION = "start-contact-extraction";
export const CONTACT_EXTRACTION_PROGRESS = "contact-extraction-progress";
export const GET_CONTACT_INFO = "get-contact-info";
export const RETRY_CONTACT_EXTRACTION = "retry-contact-extraction";

// AI Email Template Generation Channels
export const AI_EMAIL_TEMPLATE_GENERATE_STREAM =
  "ai-email-template:generate-stream";
export const AI_EMAIL_TEMPLATE_GENERATE_CHUNK =
  "ai-email-template:generate-chunk";
export const AI_EMAIL_TEMPLATE_GENERATE_COMPLETE =
  "ai-email-template:generate-complete";
export const AI_EMAIL_TEMPLATE_ERROR = "ai-email-template:error";
export const AI_EMAIL_TEMPLATE_STOP = "ai-email-template:stop";
export const AI_EMAIL_TEMPLATE_VALIDATE = "ai-email-template:validate";
export const AI_EMAIL_TEMPLATE_GENERATE = "ai-email-template:generate";

// Google Maps Scraper Channels
export const GOOGLE_MAPS_SEARCH_START = "google_maps:search_start";
export const GOOGLE_MAPS_SEARCH_CANCEL = "google_maps:search_cancel";
export const GOOGLE_MAPS_SEARCH_PROGRESS = "google_maps:search_progress";
export const GOOGLE_MAPS_SEARCH_RESULT = "google_maps:search_result";
export const GOOGLE_MAPS_HISTORY_LIST = "google_maps:history_list";
export const GOOGLE_MAPS_HISTORY_DETAIL = "google_maps:history_detail";
export const GOOGLE_MAPS_HISTORY_DELETE = "google_maps:history_delete";

// Yandex Maps Scraper Channels
export const YANDEX_MAPS_SEARCH_START = "yandex_maps:search_start";
export const YANDEX_MAPS_SEARCH_CANCEL = "yandex_maps:search_cancel";
export const YANDEX_MAPS_SEARCH_PROGRESS = "yandex_maps:search_progress";
export const YANDEX_MAPS_SEARCH_RESULT = "yandex_maps:search_result";
export const YANDEX_MAPS_HISTORY_LIST = "yandex_maps:history_list";
export const YANDEX_MAPS_HISTORY_DETAIL = "yandex_maps:history_detail";
export const YANDEX_MAPS_HISTORY_DELETE = "yandex_maps:history_delete";

// AI Message Task Channels
export const AI_MESSAGE_TASK_CREATE = "ai-message-task:create";
export const AI_MESSAGE_TASK_UPDATE = "ai-message-task:update";
export const AI_MESSAGE_TASK_DELETE = "ai-message-task:delete";
export const AI_MESSAGE_TASK_LIST = "ai-message-task:list";
export const AI_MESSAGE_TASK_DETAIL = "ai-message-task:detail";
export const AI_MESSAGE_TASK_RUN_LIST = "ai-message-task:run-list";
export const AI_MESSAGE_TASK_RUN_DETAIL = "ai-message-task:run-detail";
export const AI_MESSAGE_TASK_LIST_AVAILABLE_TOOLS =
  "ai-message-task:list-available-tools";

// ==================== Agent Runtime Channels ====================
export const AGENT_DEFINITION_LIST = "agent-runtime:definition-list";
export const AGENT_TASK_DETAIL = "agent-runtime:task-detail";
export const AGENT_TASK_TRANSCRIPT = "agent-runtime:task-transcript";
export const AGENT_TASK_LIST = "agent-runtime:task-list";
export const AGENT_TASK_CANCEL = "agent-runtime:task-cancel";
export const AGENT_RESUME_TOOL_AFTER_PERMISSION =
  "agent-runtime:resume-tool-after-permission";

// ==================== Agent Definition Management Channels ====================
// Management-only (CRUD/enablement). NOT AI execution channels — handlers use
// registerValidatedHandler, not registerAiValidatedHandler (design §15.5).
export const AGENT_MANAGEMENT_LIST = "agent-definition:list";
export const AGENT_MANAGEMENT_GET = "agent-definition:get";
export const AGENT_MANAGEMENT_CREATE = "agent-definition:create";
export const AGENT_MANAGEMENT_UPDATE = "agent-definition:update";
export const AGENT_MANAGEMENT_TOGGLE = "agent-definition:toggle";
export const AGENT_MANAGEMENT_DELETE = "agent-definition:delete";

// ==================== Managed Browser Channels (design §22) ====================
// Session channels are AI-facing (registerAiValidatedHandler — USER_AI_ENABLED
// is checked FIRST); settings/cache channels are management-only
// (registerValidatedHandler). Event channels are main → renderer pushes.
export const MANAGED_BROWSER_LIST_ELIGIBLE_ACCOUNTS =
  "managed-browser:list-eligible-accounts";
export const MANAGED_BROWSER_LIST_ACTIVE = "managed-browser:list-active";
export const MANAGED_BROWSER_START = "managed-browser:start";
export const MANAGED_BROWSER_STATUS = "managed-browser:status";
export const MANAGED_BROWSER_HANDOFF = "managed-browser:handoff";
export const MANAGED_BROWSER_VERIFY_MANUAL_LOGIN =
  "managed-browser:verify-manual-login";
export const MANAGED_BROWSER_RESUME = "managed-browser:resume";
export const MANAGED_BROWSER_STOP = "managed-browser:stop";
export const MANAGED_BROWSER_APPROVE = "managed-browser:approve";
// PRD A-FR-05/06: secure credential card. The request event carries the
// site domain from the MAIN process; the submit channel is renderer-only,
// Zod-validated, single-use, and never logged (A-FR-06).
export const MANAGED_BROWSER_CREDENTIAL_REQUEST =
  "managed-browser:credential-request";
export const MANAGED_BROWSER_LIST_PENDING_CREDENTIALS =
  "managed-browser:list-pending-credentials";
export const MANAGED_BROWSER_SUBMIT_LOGIN_CREDENTIAL =
  "managed-browser:submit-login-credential";
// B02/A-FR-03: account picker card. The request event lists the saved
// accounts the USER may choose; the submit channel is renderer-only and
// single-use like the credential card.
export const MANAGED_BROWSER_ACCOUNT_PICKER_REQUEST =
  "managed-browser:account-picker-request";
export const MANAGED_BROWSER_SUBMIT_ACCOUNT_PICKER =
  "managed-browser:submit-account-picker";
// B03/S-FR-04: extra-domain confirmation card. The proposal comes only
// from the session's redirect ledger; the submit carries the user's
// chosen domain subset (the token stays in the main process).
export const MANAGED_BROWSER_SITE_CONFIRM_REQUEST =
  "managed-browser:site-confirm-request";
export const MANAGED_BROWSER_SUBMIT_SITE_CONFIRM =
  "managed-browser:submit-site-confirm";
// M-FR-04/W08: batch confirmation card. The batch preview (tasks + sites)
// is shown BEFORE any session starts; the confirm grant is consumed by
// the start and expires with the batch.
export const MANAGED_BROWSER_BATCH_CONFIRM_REQUEST =
  "managed-browser:batch-confirm-request";
export const MANAGED_BROWSER_SUBMIT_BATCH_CONFIRM =
  "managed-browser:submit-batch-confirm";
// R07/M-FR-04: a pending confirmation card is retired WITHOUT a user
// decision (parent Stop or TTL expiry) — the card is told so it can
// remove itself immediately instead of lingering until its local TTL.
export const MANAGED_BROWSER_BATCH_CONFIRM_CANCELLED =
  "managed-browser:batch-confirm-cancelled";
// R01/D-FR-18: the settings connection probe — three separate probes
// (chat / verified JSON Schema / forced tool) reported independently.
export const MANAGED_BROWSER_PROBE_DECISION_CAPABILITIES =
  "managed-browser:probe-decision-capabilities";
// PRD C-FR-04: renderer-only task control (user actions; no model tool).
export const BROWSER_TASK_PAUSE = "browser-task:pause";
export const BROWSER_TASK_TAKE_CONTROL = "browser-task:take-control";
export const BROWSER_TASK_RESUME = "browser-task:resume";
export const BROWSER_TASK_STOP = "browser-task:stop";
export const BROWSER_BATCH_RETURN_NOW = "browser-task:batch-return-now";
export const BROWSER_TASK_FOCUS_WINDOW = "browser-task:focus-window";
export const MANAGED_BROWSER_CANCEL_ACTIVE = "managed-browser:cancel-active";
export const MANAGED_BROWSER_CAPTURE_SCREENSHOT =
  "managed-browser:capture-screenshot";
export const MANAGED_BROWSER_EXTEND_HANDOFF = "managed-browser:extend-handoff";
export const MANAGED_BROWSER_GET_EFFECTIVE_SETTINGS =
  "managed-browser:get-effective-settings";
export const MANAGED_BROWSER_GET_CACHE_STATUS =
  "managed-browser:get-cache-status";
export const MANAGED_BROWSER_ISSUE_CLEAR_CONFIRMATION =
  "managed-browser:issue-clear-confirmation";
export const MANAGED_BROWSER_CLEAR_CACHE = "managed-browser:clear-cache";
export const MANAGED_BROWSER_UPDATE_SETTINGS =
  "managed-browser:update-settings";
// Event channels (main → renderer)
export const MANAGED_BROWSER_STATUS_EVENT = "managed-browser:status-changed";
export const MANAGED_BROWSER_PROGRESS_EVENT = "managed-browser:progress";
export const MANAGED_BROWSER_APPROVAL_EVENT =
  "managed-browser:approval-required";
export const MANAGED_BROWSER_CHAT_NOTICE_EVENT = "managed-browser:chat-notice";
export const MANAGED_BROWSER_CACHE_PROGRESS_EVENT =
  "managed-browser:cache-progress";
/** F21: live browser-batch task state for the batch control card. */
export const MANAGED_BROWSER_BATCH_EVENT = "managed-browser:batch-event";

// ==================== Plugin Management Channels (Design §10) ====================
export const PLUGIN_IMPORT = "plugin:import";
export const PLUGIN_VALIDATE_PACKAGE = "plugin:validate-package";
export const PLUGIN_LIST = "plugin:list";
export const PLUGIN_GET = "plugin:get";
export const PLUGIN_TOGGLE = "plugin:toggle";
export const PLUGIN_UNINSTALL = "plugin:uninstall";
export const PLUGIN_RELOAD = "plugin:reload";
export const PLUGIN_EXPORT_DIAGNOSTICS = "plugin:export-diagnostics";
export const PLUGIN_TOGGLE_SKILL = "plugin:toggle-skill";
export const PLUGIN_TOGGLE_MCP_SERVER = "plugin:toggle-mcp-server";
export const PLUGIN_TOGGLE_MCP_TOOL = "plugin:toggle-mcp-tool";
export const PLUGIN_TEST_MCP_CONNECTION = "plugin:test-mcp-connection";
export const PLUGIN_DISCOVER_MCP_TOOLS = "plugin:discover-mcp-tools";
export const PLUGIN_INSTALL_FROM_SOURCE = "plugin:install-from-source";
// Git-free GitHub plugin installation (design §12.4): renderer-driven
// cancellation keyed by install operationId + main-process capability flags.
export const PLUGIN_CANCEL_INSTALL = "plugin:cancel-install";
export const PLUGIN_GET_INSTALL_CAPABILITIES =
  "plugin:get-install-capabilities";
export const PLUGIN_GET_MCP_OPTIONS = "plugin:get-mcp-options";
export const PLUGIN_SET_MCP_OPTION = "plugin:set-mcp-option";

// ==================== Plugin Marketplace Channels (Marketplace PRD §11.1) ====================
export const PLUGIN_MARKETPLACE_LIST = "plugin:marketplace:list";
export const PLUGIN_MARKETPLACE_GET = "plugin:marketplace:get";
export const PLUGIN_MARKETPLACE_ADD = "plugin:marketplace:add";
export const PLUGIN_MARKETPLACE_REFRESH = "plugin:marketplace:refresh";
export const PLUGIN_MARKETPLACE_REMOVE = "plugin:marketplace:remove";
export const PLUGIN_MARKETPLACE_AVAILABLE_PLUGINS =
  "plugin:marketplace:available-plugins";
export const PLUGIN_MARKETPLACE_GET_PLUGIN = "plugin:marketplace:get-plugin";
export const PLUGIN_MARKETPLACE_INSTALL_PLUGIN =
  "plugin:marketplace:install-plugin";

// ==================== Community Plugins Channels (Community Plugin Page PRD §7.3) ====================
// NON-AI-gated: Free (Community) users must be able to browse the catalog
// (precedent: plugin-ipc.ts — "plugin management is NOT an AI feature").
export const PLUGIN_COMMUNITY_LIST = "plugin:community:list";
export const PLUGIN_COMMUNITY_DETAIL = "plugin:community:detail";
export const PLUGIN_COMMUNITY_INSTALL = "plugin:community:install";
/** Renderer→Main: open the marketing plans page (Upgrade CTA) via shell.openExternal. */
export const PLUGIN_COMMUNITY_OPEN_PLANS = "plugin:community:open-plans";

// AI user memory (durable cross-session memory)
export const AI_USER_MEMORY_LIST = "ai:user-memory:list";
// AI Artifacts (read; creation happens through the Chat V2 stream tool)
export const AI_ARTIFACT_GET = "ai-artifact:get";
export const AI_ARTIFACT_LIST = "ai-artifact:list";

// Plugin file artifacts (host-owned store; design §13.4)
export const PLUGIN_ARTIFACT_LIST = "plugin-artifact:list";
export const PLUGIN_ARTIFACT_PREVIEW = "plugin-artifact:preview";
export const PLUGIN_ARTIFACT_EXPORT = "plugin-artifact:export";
export const PLUGIN_ARTIFACT_DELETE = "plugin-artifact:delete";
/** G03: execution journals (interrupted/salvaged runs) for a conversation. */
export const PLUGIN_ARTIFACT_LIST_JOURNAL = "plugin-artifact:list-journal";
export const AI_USER_MEMORY_CREATE = "ai:user-memory:create";
export const AI_USER_MEMORY_UPDATE = "ai:user-memory:update";
export const AI_USER_MEMORY_ARCHIVE = "ai:user-memory:archive";
export const AI_USER_MEMORY_DELETE = "ai:user-memory:delete";
export const AI_USER_MEMORY_RUN_AUTO_DREAM = "ai:user-memory:auto-dream:run";
export const AI_USER_MEMORY_AUTO_DREAM_STATUS =
  "ai:user-memory:auto-dream:status";

// Portable workspace memory (Markdown files under .aifetchly/memory/)
// Non-AI operations — available without an AI subscription (design §20.4).
export const AI_PORTABLE_WORKSPACE_MEMORY_STATUS =
  "ai:portable-workspace-memory:status";
export const AI_PORTABLE_WORKSPACE_MEMORY_LIST =
  "ai:portable-workspace-memory:list";
export const AI_PORTABLE_WORKSPACE_MEMORY_CREATE =
  "ai:portable-workspace-memory:create";
export const AI_PORTABLE_WORKSPACE_MEMORY_UPDATE =
  "ai:portable-workspace-memory:update";
export const AI_PORTABLE_WORKSPACE_MEMORY_ARCHIVE_PORTABLE =
  "ai:portable-workspace-memory:archive-portable";
export const AI_PORTABLE_WORKSPACE_MEMORY_DELETE_PORTABLE =
  "ai:portable-workspace-memory:delete-portable";
export const AI_PORTABLE_WORKSPACE_MEMORY_ENABLE_PREVIEW =
  "ai:portable-workspace-memory:enable:preview";
export const AI_PORTABLE_WORKSPACE_MEMORY_ENABLE =
  "ai:portable-workspace-memory:enable";
export const AI_PORTABLE_WORKSPACE_MEMORY_EXPORT_PREVIEW =
  "ai:portable-workspace-memory:export:preview";
export const AI_PORTABLE_WORKSPACE_MEMORY_EXPORT =
  "ai:portable-workspace-memory:export";
export const AI_PORTABLE_WORKSPACE_MEMORY_RESCAN =
  "ai:portable-workspace-memory:rescan";
export const AI_PORTABLE_WORKSPACE_MEMORY_DIAGNOSTICS_LIST =
  "ai:portable-workspace-memory:diagnostics:list";
export const AI_PORTABLE_WORKSPACE_MEMORY_CONFLICTS_LIST =
  "ai:portable-workspace-memory:conflicts:list";
export const AI_PORTABLE_WORKSPACE_MEMORY_CONFLICT_RESOLVE =
  "ai:portable-workspace-memory:conflict:resolve";
export const AI_PORTABLE_WORKSPACE_MEMORY_POLICY_UPDATE =
  "ai:portable-workspace-memory:policy:update";
export const AI_PORTABLE_WORKSPACE_MEMORY_PROMOTE =
  "ai:portable-workspace-memory:promote";
export const AI_PORTABLE_WORKSPACE_MEMORY_PRIVATIZE =
  "ai:portable-workspace-memory:privatize";
export const AI_PORTABLE_WORKSPACE_MEMORY_REVIEW_APPROVE =
  "ai:portable-workspace-memory:review:approve";
export const AI_PORTABLE_WORKSPACE_MEMORY_REVIEW_REJECT =
  "ai:portable-workspace-memory:review:reject";
export const AI_PORTABLE_WORKSPACE_MEMORY_REVIEW_LIST =
  "ai:portable-workspace-memory:review:list";
export const AI_PORTABLE_WORKSPACE_MEMORY_REVIEW_APPROVE_DELETION =
  "ai:portable-workspace-memory:review:approve-deletion";
export const AI_PORTABLE_WORKSPACE_MEMORY_REVIEW_REJECT_DELETION =
  "ai:portable-workspace-memory:review:reject-deletion";
export const AI_PORTABLE_WORKSPACE_MEMORY_REVEAL_FILE =
  "ai:portable-workspace-memory:reveal-file";
export const AI_PORTABLE_WORKSPACE_MEMORY_GIT_STATUS =
  "ai:portable-workspace-memory:git-status";
export const AI_PORTABLE_WORKSPACE_MEMORY_GET_STATE =
  "ai:portable-workspace-memory:get-state";
export const AI_PORTABLE_WORKSPACE_MEMORY_BRIDGE_PREVIEW =
  "ai:portable-workspace-memory:bridge:preview";
export const AI_PORTABLE_WORKSPACE_MEMORY_BRIDGE_APPLY =
  "ai:portable-workspace-memory:bridge:apply";
export const AI_PORTABLE_WORKSPACE_MEMORY_BRIDGE_REMOVE =
  "ai:portable-workspace-memory:bridge:remove";
export const AI_PORTABLE_WORKSPACE_MEMORY_IDENTITY_REGENERATE =
  "ai:portable-workspace-memory:identity:regenerate";
// Renderer push event (main → renderer): one summary per reconciliation.
export const AI_PORTABLE_WORKSPACE_MEMORY_CHANGED =
  "ai:portable-workspace-memory:changed";

// Workspace Management Channels
export const AI_WORKSPACE_SET = "ai-workspace:set";
export const AI_WORKSPACE_GET = "ai-workspace:get";
export const AI_WORKSPACE_APPROVE = "ai-workspace:approve";
export const AI_WORKSPACE_REVOKE = "ai-workspace:revoke";
export const AI_WORKSPACE_LIST = "ai-workspace:list";

// Workspace Memory (durable, workspace-scoped memory)
export const AI_WORKSPACE_MEMORY_LIST = "ai:workspace-memory:list";
export const AI_WORKSPACE_MEMORY_CREATE = "ai:workspace-memory:create";
export const AI_WORKSPACE_MEMORY_UPDATE = "ai:workspace-memory:update";
export const AI_WORKSPACE_MEMORY_ARCHIVE = "ai:workspace-memory:archive";
export const AI_WORKSPACE_MEMORY_DELETE = "ai:workspace-memory:delete";
export const AI_WORKSPACE_MEMORY_RUN_AUTO_DREAM =
  "ai:workspace-memory:auto-dream:run";
export const AI_WORKSPACE_MEMORY_AUTO_DREAM_STATUS =
  "ai:workspace-memory:auto-dream:status";

// Dialog Channels
export const DIALOG_PICK_FOLDER = "dialog:pick-folder";

// Local AI Runtime (downloadable first-party runtimes). These are local
// component-management channels (not hosted AI), so handlers use
// registerValidatedHandler, not the AI-enabled gate.
export const LOCAL_AI_RUNTIME_LIST = "local-ai-runtime:list";
export const LOCAL_AI_RUNTIME_STATUS = "local-ai-runtime:status";
export const LOCAL_AI_RUNTIME_PREPARE_INSTALL =
  "local-ai-runtime:prepare-install";
export const LOCAL_AI_RUNTIME_INSTALL = "local-ai-runtime:install";
export const LOCAL_AI_RUNTIME_CANCEL_INSTALL =
  "local-ai-runtime:cancel-install";
export const LOCAL_AI_RUNTIME_CHECK_UPDATE = "local-ai-runtime:check-update";
export const LOCAL_AI_RUNTIME_REPAIR = "local-ai-runtime:repair";
export const LOCAL_AI_RUNTIME_REMOVE = "local-ai-runtime:remove";
export const LOCAL_AI_RUNTIME_PROGRESS = "local-ai-runtime:progress";
// T07: install sets (native runtime + grounding models in one consented offer)
// and grouped component management.
export const LOCAL_AI_RUNTIME_PREPARE_INSTALL_SET =
  "local-ai-runtime:prepare-install-set";
export const LOCAL_AI_RUNTIME_INSTALL_SET = "local-ai-runtime:install-set";
export const LOCAL_AI_RUNTIME_LIST_GROUP = "local-ai-runtime:list-group";

/* Computer Use (computer-use design §7.9, §10) */
export const COMPUTER_USE_STATUS = "computer-use:status";
export const COMPUTER_USE_LIST_WINDOWS = "computer-use:list-windows";
export const COMPUTER_USE_SESSION_START = "computer-use:session-start";
export const COMPUTER_USE_SESSION_STOP = "computer-use:session-stop";
export const COMPUTER_USE_SESSION_PAUSE = "computer-use:session-pause";
export const COMPUTER_USE_SESSION_RESUME = "computer-use:session-resume";
export const COMPUTER_USE_SETTINGS_GET = "computer-use:settings-get";
export const COMPUTER_USE_SETTINGS_SET = "computer-use:settings-set";
export const COMPUTER_USE_VALIDATE_HOTKEY = "computer-use:validate-hotkey";
export const COMPUTER_USE_GROUNDING_READINESS = "computer-use:grounding-readiness";
// T02 (CU-INST-01/09): the managed backend installation is a component.
export const COMPUTER_USE_BACKEND_STATUS = "computer-use:backend-status";
export const COMPUTER_USE_BACKEND_UNINSTALL = "computer-use:backend-uninstall";
// T08 (CU-DEBUG-05–08): redacted, opt-in trace bundles (list / reviewed export / prune).
export const COMPUTER_USE_TRACES_LIST = "computer-use:traces-list";
export const COMPUTER_USE_TRACES_EXPORT = "computer-use:traces-export";
export const COMPUTER_USE_TRACES_PRUNE = "computer-use:traces-prune";

// Hooks system — Phase 4 management UI channels.
export const HOOKS_LIST = "hooks:list";
export const HOOKS_CREATE = "hooks:create";
export const HOOKS_UPDATE = "hooks:update";
export const HOOKS_DELETE = "hooks:delete";
export const HOOKS_SET_ENABLED = "hooks:setEnabled";
export const HOOKS_GET_GLOBAL_ENABLE = "hooks:getGlobalEnable";
export const HOOKS_SET_GLOBAL_ENABLE = "hooks:setGlobalEnable";
export const HOOKS_LIST_AUDIT = "hooks:listAudit";

// Diagnostics Channels
export const DIAGNOSTICS_RENDERER_ERROR = "diagnostics:renderer-error";
export const DIAGNOSTICS_EXPORT_REPORT = "diagnostics:export-report";
export const DIAGNOSTICS_UPLOAD_REPORT = "diagnostics:upload-report";
export const DIAGNOSTICS_OPEN_FOLDER = "diagnostics:open-folder";
export const DIAGNOSTICS_GET_STATUS = "diagnostics:get-status";
export const DIAGNOSTICS_SET_DEBUG = "diagnostics:set-debug";
export const DIAGNOSTICS_CLEAR_LOCAL = "diagnostics:clear-local";
export const DIAGNOSTICS_LIST_CRASHES = "diagnostics:list-crashes";

// ======== AI Content Reporting ========
// Safety/support reporting for AI-generated output (Microsoft Store Policy
// 11.16). NOT AI-gated — must remain available when USER_AI_ENABLED is false.
export const AI_CONTENT_REPORT_CREATE = "ai:content:report:create";

/** Capability discovery for content reporting (design §13). NOT AI-gated. */
export const AI_CONTENT_REPORT_CAPABILITIES = "ai:content:report:capabilities";

// ======== Intent-Aware Outbound Email Delivery (§17) ========
// Request/response (invoke) channels drive the review/approve/send lifecycle.
// BATCH_PROGRESS is a main→renderer event channel for live status updates.
// Draft generation is AI-gated; the review/approve/send/discard/status
// channels are plain (they operate on already-authorized state and must stay
// usable for inspection even when AI is disabled).
export const OUTBOUND_EMAIL_BATCH_GET = "outbound:email:batch:get";
export const OUTBOUND_EMAIL_DRAFT_UPDATE = "outbound:email:draft:update";
export const OUTBOUND_EMAIL_BATCH_APPROVE = "outbound:email:batch:approve";
export const OUTBOUND_EMAIL_BATCH_SEND = "outbound:email:batch:send";
export const OUTBOUND_EMAIL_BATCH_DISCARD = "outbound:email:batch:discard";
export const OUTBOUND_EMAIL_BATCH_STATUS = "outbound:email:batch:status";
export const OUTBOUND_EMAIL_BATCH_PROGRESS = "outbound:email:batch:progress";

// ======== Application lifecycle (exit & system tray) channels ========
// PRD: docs/prd/application-exit-and-system-tray-prd.md; design §10.
// Lifecycle IPC is NOT an AI feature — no AI entitlement check.
// CLOSE_CHOICE_* events are main↔renderer dialog plumbing; the lifecycle
// state channels let the renderer reflect shutdown progress and block new
// task actions while the main process is quitting.
export const APPLICATION_LIFECYCLE_GET_STATE =
  "application:lifecycle:get-state";
export const APPLICATION_CLOSE_CHOICE_REQUEST =
  "application:lifecycle:close-choice:request";
export const APPLICATION_CLOSE_CHOICE_ACK =
  "application:lifecycle:close-choice:ack";
export const APPLICATION_CLOSE_CHOICE_SUBMIT =
  "application:lifecycle:close-choice:submit";
export const APPLICATION_LIFECYCLE_STATE_CHANGED =
  "application:lifecycle:state-changed";

// ======== E2E test-support channels ========
// Registered ONLY under AIFETCHLY_E2E=1 (see src/main-process/e2e/E2ESeedIpc.ts).
// They exist because the sanitized E2E environment cannot run the production
// create path for these rows (e.g. email-service credential encryption requires
// the remote /api/user/secret-key backend, which does not exist in E2E), so the
// test harness needs a direct, gated seeding path. They never exist in a
// production or development run.
export const E2E_SEED_EMAIL_SERVICE = "e2e:seed-email-service";
export const E2E_SEED_RECEIVED_MESSAGE = "e2e:seed-received-message";
export const E2E_SEED_AUTO_REPLY_AUDIT = "e2e:seed-auto-reply-audit";
export const E2E_SEED_REPLY_DRAFT = "e2e:seed-reply-draft";
export const E2E_SEED_MESSAGE_LOCATION = "e2e:seed-message-location";

// ---------------------------------------------------------------------------
// Recoverable large tool results (AI Chat V2).
// The viewer is an AI-gated surface; saved data stays on disk regardless, so
// disabling AI stops access here without deleting anything.
// ---------------------------------------------------------------------------
export const AI_TOOL_RESULT_GET = "ai-tool-result:get";
export const AI_TOOL_RESULT_READ = "ai-tool-result:read";
export const AI_TOOL_RESULT_SEARCH = "ai-tool-result:search";
export const AI_TOOL_RESULT_EXPORT = "ai-tool-result:export";
