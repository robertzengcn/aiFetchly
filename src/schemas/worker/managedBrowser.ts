import { z } from "zod";
import { lazySchema } from "@/utils/lazySchema";
import { normalizedCookieSchema, normalizedCookieArraySchema } from "@/schemas/accountCookies";
import {
  MANAGED_BROWSER_ACTION_LIMITS,
  MANAGED_BROWSER_MESSAGE_LIMITS,
  MANAGED_BROWSER_OBSERVATION_BUDGETS,
  MANAGED_BROWSER_PROTOCOL_VERSION,
} from "@/config/managedBrowser";

/**
 * Managed-browser worker protocol (technical design §8).
 *
 * TWO schemas: inbound (main → worker) and outbound (worker → main), both
 * strict discriminated unions validated with `safeParse` at the receiving
 * boundary (convention from `schemas/worker/_shared.ts`). Malformed messages
 * are DROPPED and counted; three drops stop the session with
 * `worker_protocol_violation`.
 *
 * SECRET RULES
 *  - `START_SESSION.cookies` and `REFRESHED_COOKIES.cookies` are the ONLY
 *    cookie-bearing messages. Validation errors for these messages must never
 *    be echoed raw to the renderer/LLM (their input could contain cookie
 *    values).
 *  - Proxy credentials appear only inside START_SESSION.proxy.
 *
 * Every message carries protocolVersion, sessionId, requestId, and a
 * monotonic sequence (FR-RUNTIME-003). For spontaneous worker events the
 * requestId is a worker-generated `evt-…` identifier.
 */

// ---------------------------------------------------------------------------
// Shared field schemas
// ---------------------------------------------------------------------------

const protocolVersionSchema = z.literal(MANAGED_BROWSER_PROTOCOL_VERSION);

const sessionIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^mb_[A-Za-z0-9_-]+$/, "sessionId must be an opaque mb_ token");

const requestIdSchema = z.string().min(4).max(96);

const sequenceSchema = z.number().int().nonnegative();

const messageBase = {
  protocolVersion: protocolVersionSchema,
  sessionId: sessionIdSchema,
  requestId: requestIdSchema,
  sequence: sequenceSchema,
} as const;

const executableDescriptorSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  source: z.enum(["managed", "configured", "system"]),
  product: z.literal("chrome"),
  version: z.string().min(1).max(32),
  majorVersion: z.number().int().positive(),
  architecture: z.string().min(1).max(32),
});

const launchPolicySchema = z.strictObject({
  headless: z.literal(false),
  locale: z.string().min(2).max(35).nullable(),
  timezoneId: z.string().min(3).max(64).nullable(),
  viewport: z.strictObject({
    width: z.number().int().positive().max(16384),
    height: z.number().int().positive().max(16384),
  }),
  windowSize: z.strictObject({
    width: z.number().int().positive().max(16384),
    height: z.number().int().positive().max(16384),
  }),
  userAgentOverride: z.string().min(1).max(512).nullable(),
  enabledStealthEvasions: z.array(z.string().min(1).max(64)).max(32),
  extraArgs: z.array(z.string().min(1).max(256)).max(64),
});

const storagePolicySchema = z.strictObject({
  temporaryProfilePath: z.string().min(1).max(1024),
  persistentCache: z.discriminatedUnion("enabled", [
    z.strictObject({
      enabled: z.literal(false),
      reasonCode: z.string().min(1).max(64),
    }),
    z.strictObject({
      enabled: z.literal(true),
      cachePath: z.string().min(1).max(1024),
      scopeToken: z.string().min(8).max(128),
      namespace: z.string().min(3).max(128),
    }),
  ]),
});

const platformDefinitionSchema = z.strictObject({
  platformId: z.number().int().nonnegative(),
  platformName: z.string().min(1).max(64),
  loginUrl: z.string().url().max(2048),
  verificationUrl: z.string().url().max(2048),
  allowedDomainSuffixes: z.array(z.string().min(3).max(253)).max(32),
}).refine((platform) => platform.platformId === 0 || platform.allowedDomainSuffixes.length > 0, {
  message: "Account platforms require allowed domains",
});

const proxyConfigSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("direct") }),
  z.strictObject({
    mode: z.enum(["http", "https"]),
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    username: z.string().min(1).max(256).optional(),
    // SECRET: same no-log rule as cookies. Never echoed in errors/logs.
    password: z.string().min(1).max(256).optional(),
  }),
]);

export const handoffReasonSchema = z.enum([
  "login_required",
  "login_expired",
  "captcha_sensitive_flow",
  "mfa_prompt",
  "user_paused",
  "passkey_prompt",
  "password_field",
  "recovery_flow",
  "account_selection_ambiguous",
  "browser_permission_prompt",
  "destructive_action_unclear",
  "repeated_action_failure",
  "user_requested",
  "challenge_unresolved",
]);

const sessionStateSchema = z.enum([
  "starting",
  "validating_fingerprint",
  "applying_session",
  "verifying_login",
  "login_required",
  "user_login_in_progress",
  "verifying_manual_login",
  "ready",
  "running",
  "awaiting_approval",
  "challenge_detected",
  "challenge_resolving",
  "handoff",
  "stopping",
  "stopped",
  "failed",
]);

const errorCodeSchema = z.enum([
  "ai_disabled",
  "managed_browser_disabled",
  "account_not_found",
  "account_in_use",
  "global_session_limit",
  "session_cookie_missing",
  "browser_dependency_missing",
  "browser_incompatible",
  "fingerprint_mismatch",
  "proxy_unavailable",
  "proxy_connect_failed",
  "proxy_auth_failed",
  "tunnel_failed",
  "navigation_blocked",
  "authentication_required",
  "challenge_requires_handoff",
  "challenge_provider_not_authorized",
  "challenge_provider_unavailable",
  "challenge_provider_timeout",
  "challenge_resolution_failed",
  "stale_page_reference",
  "element_disabled",
  "element_occluded",
  "action_not_allowed",
  "user_has_control",
  "challenge_in_progress",
  "approval_required",
  "approval_expired",
  "script_rejected",
  "script_timeout",
  "result_too_large",
  "worker_protocol_violation",
  "worker_start_timeout",
  "worker_unresponsive",
  "chrome_disconnected",
  "worker_exited",
  "cancelled",
  "stop_timeout",
  "stop_timeout_no_dispatch",
  "cookie_refresh_failed",
  "cookie_persistence_failed",
  "cache_disabled",
  "cache_incompatible",
  "cache_scope_active",
  "cache_clear_deferred",
  "cache_path_invalid",
  "cache_maintenance_failed",
  "cache_limit_invalid",
  "insufficient_memory",
  "site_limit_reached",
  "session_not_owned",
  "proxy_confirmation_required",
  "proxy_not_found",
  "proxy_no_usable_proxy",
  "proxy_switch_limit",
  "internal_error",
  "session_already_account_bound",
  "proxy_switch_in_progress",
  "proxy_switch_restore_failed",
  // B07: a SELECT resolution that fails against the live options BEFORE
  // any input is dispatched — proven no-effect (runner reobserves).
  "stale_select_option",
]);

const challengeKindSchema = z.enum([
  "captcha_image",
  "captcha_invisible",
  "robot_verification",
  "otp",
  "passkey",
  "password",
  "recovery",
  "ambiguous",
]);

export const authenticationAssessmentSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("authenticated"),
    evidenceCodes: z.array(z.string().min(1).max(64)).max(16),
  }),
  z.strictObject({
    state: z.literal("unauthenticated"),
    evidenceCodes: z.array(z.string().min(1).max(64)).max(16),
  }),
  z.strictObject({
    state: z.literal("challenge"),
    challenge: challengeKindSchema,
  }),
  z.strictObject({
    state: z.literal("unknown"),
    reasonCode: z.string().min(1).max(64),
  }),
]);

const processIdentitySchema = z.strictObject({
  sessionId: sessionIdSchema,
  sessionNonce: z.string().min(8).max(64),
  workerPid: z.number().int().positive(),
  browserPid: z.number().int().positive(),
  executableSha256: z.string().length(64),
  executableVersion: z.string().min(1).max(32),
  launchedAtEpochMs: z.number().int().positive(),
});

// ---------------------------------------------------------------------------
// Structured action program (design §15.1 — P0 action set)
// ---------------------------------------------------------------------------

const elementRefSchema = z
  .string()
  .min(3)
  .max(32)
  .regex(/^e_[A-Za-z0-9]+$/, "element ref must be an opaque e_ token");

/** Recursive action tree node (P0 leaf actions + bounded if/repeat). */
export interface BrowserActionIf {
  type: "if";
  condition:
    | "element"
    | "navigation"
    | "url"
    | "text"
    | "networkidle";
  ref?: string;
  url?: string;
  text?: string;
  then: BrowserAction[];
  else?: BrowserAction[];
}

export interface BrowserActionRepeat {
  type: "repeat";
  condition:
    | "element"
    | "navigation"
    | "url"
    | "text"
    | "networkidle";
  ref?: string;
  url?: string;
  text?: string;
  maxIterations: number;
  body: BrowserAction[];
}

/** Leaf actions (P0 flat set) — the schema-validated wire shapes. */
export type BrowserLeafAction = z.infer<typeof leafBrowserActionSchema>;

export type BrowserAction = BrowserLeafAction | BrowserActionIf | BrowserActionRepeat;

export type BrowserActionProgram = {
  actions: BrowserAction[];
  intent?: string;
};

/** Shared semantic condition (wait_for / if / repeat). */
const semanticConditionSchema = z.enum([
  "element",
  "navigation",
  "url",
  "text",
  "networkidle",
]);

export const leafBrowserActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("navigate"),
    url: z.string().url().max(2048),
  }),
  z.strictObject({
    type: z.literal("click"),
    ref: elementRefSchema,
    pageRevision: z.number().int().positive(),
    /**
     * Main-process-attested target fingerprint (resolved from the latest
     * observation, NEVER model-authored). The worker revalidates the LIVE
     * element against it immediately before execution — a mismatch stops
     * the program as stale_page_reference (GAP-01/03).
     */
    expectedRole: z.string().min(1).max(48).optional(),
    expectedName: z.string().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal("fill"),
    ref: elementRefSchema,
    pageRevision: z.number().int().positive(),
    /**
     * Main-process-attested target fingerprint (resolved from the latest
     * observation, NEVER model-authored). The worker revalidates the LIVE
     * element against it immediately before execution — a mismatch stops
     * the program as stale_page_reference (GAP-01/03).
     */
    expectedRole: z.string().min(1).max(48).optional(),
    expectedName: z.string().max(200).optional(),
    value: z.string().max(4096),
  }),
  z.strictObject({
    type: z.literal("select"),
    ref: elementRefSchema,
    pageRevision: z.number().int().positive(),
    /**
     * Main-process-attested target fingerprint (resolved from the latest
     * observation, NEVER model-authored). The worker revalidates the LIVE
     * element against it immediately before execution — a mismatch stops
     * the program as stale_page_reference (GAP-01/03).
     */
    expectedRole: z.string().min(1).max(48).optional(),
    expectedName: z.string().max(200).optional(),
    values: z.array(z.string().max(512)).min(1).max(32),
    // N09/D-FR-17: the OBSERVED values bound at decision time — the
    // worker verifies the live option value still matches before
    // selecting (options reordering/changing after the observation
    // fails the step instead of silently choosing another option).
    expected_values: z.array(z.string().max(512)).min(1).max(32).optional(),
  }),
  z.strictObject({
    type: z.literal("press_key"),
    key: z.string().min(1).max(32),
  }),
  z.strictObject({
    type: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(10000),
  }),
  z.strictObject({
    type: z.literal("wait_for"),
    condition: semanticConditionSchema,
    ref: elementRefSchema.optional(),
    url: z.string().max(2048).optional(),
    text: z.string().max(256).optional(),
    timeoutMs: z
      .number()
      .int()
      .min(100)
      .max(MANAGED_BROWSER_ACTION_LIMITS.programWallTimeMs),
  }),
  z.strictObject({
    type: z.literal("extract"),
    refs: z
      .array(elementRefSchema)
      .min(1)
      .max(MANAGED_BROWSER_ACTION_LIMITS.maxExtractedItems),
  }),
  z.strictObject({
    type: z.literal("hover"),
    ref: elementRefSchema,
    pageRevision: z.number().int().positive(),
    expectedRole: z.string().min(1).max(48).optional(),
    expectedName: z.string().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal("clear"),
    ref: elementRefSchema,
    pageRevision: z.number().int().positive(),
    expectedRole: z.string().min(1).max(48).optional(),
    expectedName: z.string().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal("go_back"),
  }),
  z.strictObject({
    type: z.literal("go_forward"),
  }),
  z.strictObject({
    type: z.literal("reload"),
  }),
  z.strictObject({
    type: z.literal("screenshot"),
  }),
  z.strictObject({
    type: z.literal("stop"),
  }),
  z.strictObject({
    type: z.literal("request_handoff"),
    reason: z.string().max(64).optional(),
  }),
]);

const compositeBrowserActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("if"),
    condition: semanticConditionSchema,
    ref: elementRefSchema.optional(),
    url: z.string().max(2048).optional(),
    text: z.string().max(256).optional(),
    /** Nested program (bounded by maxNestedDepth). */
    then: z.array(z.lazy(() => browserActionSchema)).min(1).max(10),
    else: z.array(z.lazy(() => browserActionSchema)).min(1).max(10).optional(),
  }),
  z.strictObject({
    type: z.literal("repeat"),
    condition: semanticConditionSchema,
    ref: elementRefSchema.optional(),
    url: z.string().max(2048).optional(),
    text: z.string().max(256).optional(),
    /** Loop while the condition HOLDS (checked before each iteration). */
    maxIterations: z
      .number()
      .int()
      .min(1)
      .max(MANAGED_BROWSER_ACTION_LIMITS.hardMaxRepeatIterations),
    body: z.array(z.lazy(() => browserActionSchema)).min(1).max(10),
  }),
]);

/**
 * Recursive validated action tree (leaves + bounded composites). The union
 * is assembled from both groups' option lists; the cast is the standard zod
 * pattern for merging discriminated unions (v3 has no built-in merge).
 */
export const browserActionSchema = (
  z.discriminatedUnion as unknown as (
    key: string,
    options: readonly z.ZodTypeAny[]
  ) => z.ZodTypeAny
)("type", [
  ...(
    leafBrowserActionSchema as unknown as { options: readonly z.ZodTypeAny[] }
  ).options,
  ...(
    compositeBrowserActionSchema as unknown as {
      options: readonly z.ZodTypeAny[];
    }
  ).options,
]) as unknown as z.ZodType<BrowserAction>;

export const browserActionProgramSchema = z.strictObject({
  actions: z
    .array(browserActionSchema)
    .min(1)
    .max(MANAGED_BROWSER_ACTION_LIMITS.maxActionsPerProgram),
  /** Optional human-readable intent for audit (bounded, sanitized). */
  intent: z.string().max(300).optional(),
});



// ---------------------------------------------------------------------------
// Inbound union (main → worker)
// ---------------------------------------------------------------------------

const startSessionMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("START_SESSION"),
  executable: executableDescriptorSchema,
  launchPolicy: launchPolicySchema,
  storagePolicy: storagePolicySchema,
  platform: platformDefinitionSchema,
  proxy: proxyConfigSchema.nullable(),
  /**
   * R05/M-FR-13: concurrent-window layout — the position offset (and the
   * AI title marker flag) computed by the module from the live session
   * count, so two headed windows never stack on the same origin.
   */
  windowLayout: z
    .strictObject({
      position: z.object({ x: z.number().int(), y: z.number().int() }),
      aiWindowTitle: z.boolean(),
    })
    .optional(),
  /** SECRET payload: allowlisted, domain-filtered cookies. */
  cookies: z.array(normalizedCookieSchema).max(3000),
});

const bindPlatformMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("BIND_PLATFORM"),
  /**
   * F11: after a public→account bind the session adopts the account's
   * platform definition — the worker re-targets its adapter and cookie
   * capture policy instead of staying platformId=0 (public), where
   * captureAndSendRefreshedCookies is a no-op.
   */
  platform: platformDefinitionSchema,
  /** Whether to immediately capture+send refreshed cookies. */
  captureCookies: z.boolean(),
});

const setCookiesMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("SET_COOKIES"),
  cookies: normalizedCookieArraySchema.max(500),
});

const observeMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("OBSERVE"),
});

const runActionsMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("RUN_ACTIONS"),
  program: browserActionProgramSchema,
});

const captureScreenshotMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("CAPTURE_SCREENSHOT"),
});

const beginHandoffMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("BEGIN_HANDOFF"),
  reason: handoffReasonSchema,
});

const resumeHandoffMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("RESUME_HANDOFF"),
});

const dismissFalseChallengeMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("DISMISS_FALSE_CHALLENGE"),
  challengeKind: challengeKindSchema.nullable().optional(),
});

// C04/M-FR-13: retitle the OS window marker WITHOUT mutating page content
// beyond the document.title label — "ai" names the AI controller, "user"
// marks a takeover (the [AI] marker no longer sticks after takeover).
const retitleWindowMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("RETITLE_WINDOW"),
  prefix: z.enum(["ai", "user"]),
});

const verifyManualLoginMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("VERIFY_MANUAL_LOGIN"),
});

const cancelRequestMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("CANCEL_REQUEST"),
  targetRequestId: requestIdSchema.nullable(),
});

/**
 * PRD D-FR-15a: pin/unpin an observation epoch so its element refs stay
 * resolvable across pending approvals, decisions, and handoffs.
 */
/**
 * T24/C-FR-05: user Pause — aborts the in-flight program between actions
 * with executed results preserved; the session moves to user control.
 */
const pauseRequestMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("PAUSE_REQUEST"),
});

const pinObservationMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("PIN_OBSERVATION"),
  observationId: z.string().min(1).max(64),
  pinned: z.boolean(),
});

/**
 * R01/C-FR-10: EXPLICIT user-requested window focus ("Open browser" on
 * the session card) — the ONLY sanctioned bringToFront path. Launches
 * never steal focus; this command exists precisely because the user
 * asked for it.
 */
const focusWindowMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("FOCUS_WINDOW"),
});

const stopSessionMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("STOP_SESSION"),
  reason: z.enum(["user_stop", "cancelled", "shutdown", "error"]),
});

/**
 * PRD A-FR-16..21: privileged login-form fill. The password travels
 * ONLY inside this single request and is wiped after use; results carry
 * outcome stamps, never values.
 */
const loginRecipeStepSchema = z.strictObject({
  usernameField: z.string().max(128).nullable(),
  passwordField: z.string().max(128).nullable(),
  submitVia: z.enum(["form", "enter"]),
});

const loginRecipeSchema = z.strictObject({
  version: z.literal(1),
  formAction: z.string().max(2048).nullable(),
  steps: z.array(loginRecipeStepSchema).min(1).max(3),
});

export type WorkerLoginRecipe = z.infer<typeof loginRecipeSchema>;

const fillLoginFormMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("FILL_LOGIN_FORM"),
  mode: z.enum(["login", "register"]),
  allowedDomainSuffixes: z.array(z.string().min(1).max(253)).max(16),
  recipe: loginRecipeSchema.nullable(),
  username: z.string().min(1).max(256),
  password: z.string().min(1).max(1024),
  /** R-REG-01: the card's companion email (never logged; wiped after use). */
  email: z.string().max(256).optional(),
  /** Skip DOM site-verification block after visual screenshot confirmation found no challenge. */
  skipSiteVerificationCheck: z.boolean().optional(),
});

const evaluateScriptMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("EVALUATE_SCRIPT"),
  /** Exact page-context source. Runs as PAGE JavaScript ONLY — never Node. */
  source: z.string().min(1).max(20_000),
  /** Bounded execution window. */
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(MANAGED_BROWSER_ACTION_LIMITS.programWallTimeMs),
});

export const managedBrowserInboundSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
  setCookiesMessageSchema,
    startSessionMessageSchema,
    bindPlatformMessageSchema,
    observeMessageSchema,
    runActionsMessageSchema,
    captureScreenshotMessageSchema,
    beginHandoffMessageSchema,
    resumeHandoffMessageSchema,
    dismissFalseChallengeMessageSchema,
    retitleWindowMessageSchema,
    verifyManualLoginMessageSchema,
    cancelRequestMessageSchema,
    pauseRequestMessageSchema,
    focusWindowMessageSchema,
    pinObservationMessageSchema,
    fillLoginFormMessageSchema,
    stopSessionMessageSchema,
    evaluateScriptMessageSchema,
  ])
);

export type ManagedBrowserInboundMessage = z.infer<
  ReturnType<typeof managedBrowserInboundSchema>
>;

// ---------------------------------------------------------------------------
// Observation result payload (design §14.1)
// ---------------------------------------------------------------------------

const elementSummarySchema = z.strictObject({
  ref: elementRefSchema,
  role: z.string().min(1).max(48),
  name: z
    .string()
    .max(MANAGED_BROWSER_OBSERVATION_BUDGETS.maxAccessibleNameChars),
  valueSummary: z
    .string()
    .max(MANAGED_BROWSER_OBSERVATION_BUDGETS.maxValueSummaryChars)
    .optional(),
  disabled: z.boolean(),
  checked: z.boolean().optional(),
  selected: z.boolean().optional(),
  hrefOrigin: z.string().max(512).optional(),
  // B04: full normalized link URL for per-URL NAVIGATE provenance.
  href_full: z.string().max(2048).optional(),
  // D-FR-13: focused/dialog control — the candidate shortlist orders by it.
  priority: z.boolean().optional(),
  // F14: observed SELECT options — ids are positional (o_N), labels
  // and values are the sanitized page-authored strings.
  option_ids: z.array(z.string().max(8)).max(20).optional(),
  option_labels: z.array(z.string().max(200)).max(20).optional(),
  // B05: the bound MUST match the collector (512) and the select action's
  // expected_values (512) — a tighter limit here silently drops the whole
  // observation when one option value exceeds it.
  option_values: z.array(z.string().max(512)).max(20).optional(),
});

const observationSchema = z.strictObject({
  sessionId: sessionIdSchema,
  /** Opaque per-snapshot identity (PRD D-FR-15a/27); stable per epoch. */
  observationId: z.string().min(1).max(64),
  pageRevision: z.number().int().positive(),
  url: z.string().max(2048),
  // R03: the trusted policy URL (credential redacted, query preserved) —
  // main-process internal use only.
  policyUrl: z.string().max(2048).optional(),
  origin: z.string().max(512),
  title: z.string().max(300),
  language: z.string().max(32).optional(),
  state: z.enum(["ready", "loading", "dialog", "handoff"]),
  elements: z
    .array(elementSummarySchema)
    .max(MANAGED_BROWSER_OBSERVATION_BUDGETS.maxInteractiveElements),
  visibleText: z
    .string()
    .max(MANAGED_BROWSER_OBSERVATION_BUDGETS.maxVisibleTextChars),
  notices: z
    .array(
      z.strictObject({
        code: z.enum([
          "untrusted_content",
          "dialog_open",
          "download_blocked",
          "popup_blocked",
          "sensitive_field_visible",
          "truncated",
        ]),
      })
    )
    .max(16),
  truncated: z.boolean(),
});

// ---------------------------------------------------------------------------
// Outbound union (worker → main)
// ---------------------------------------------------------------------------

const workerReadyMessageSchema = z.strictObject({
  protocolVersion: protocolVersionSchema,
  type: z.literal("WORKER_READY"),
  sessionId: sessionIdSchema,
  requestId: requestIdSchema,
  sequence: sequenceSchema,
  workerPid: z.number().int().positive(),
});

const workerHeartbeatMessageSchema = z.strictObject({
  protocolVersion: protocolVersionSchema,
  type: z.literal("WORKER_HEARTBEAT"),
  sessionId: sessionIdSchema,
  requestId: requestIdSchema,
  sequence: sequenceSchema,
  state: sessionStateSchema,
  lagBucket: z.enum(["low", "medium", "high"]),
  ts: z.number().int().nonnegative(),
});

const sessionStateChangedMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("SESSION_STATE_CHANGED"),
  state: sessionStateSchema,
  reasonCode: z.string().min(1).max(64).nullable(),
});

const sessionReadyMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("SESSION_READY"),
  fingerprintResult: z.enum(["pass", "fail"]),
  fingerprintReasonCodes: z.array(z.string().min(1).max(64)).max(16),
  appliedCookieCount: z.number().int().nonnegative(),
  rejectedCookieCount: z.number().int().nonnegative(),
  assessment: authenticationAssessmentSchema,
  identity: processIdentitySchema,
});

const loginRequiredMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("LOGIN_REQUIRED"),
  reasonCode: z.string().min(1).max(64),
});

const observationResultMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("OBSERVATION_RESULT"),
  observation: observationSchema,
});

const actionProgressMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("ACTION_PROGRESS"),
  phase: z.enum([
    "starting",
    "observing",
    "acting",
    "waiting",
    "handoff",
    "stopping",
  ]),
  completedSteps: z.number().int().nonnegative(),
  totalSteps: z.number().int().positive().nullable(),
  // E15/D-FR-26: input dispatched by the in-flight program?
  inputDispatched: z.boolean().optional(),
  messageCode: z.string().min(1).max(64),
});

// F07: the executor's stop codes ride on ACTION_RESULT so the main
// process can finalize honestly without losing the step evidence.
const actionStopCodeSchema = z.enum([
  "completed",
  "cancelled",
  "consecutive_failures",
  "limit_exceeded",
  "stale_page_reference",
  "navigation_blocked",
  "handoff_required",
  "unknown_effect",
]);

const actionResultMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("ACTION_RESULT"),
  effect: z.enum(["known", "unknown"]),
  pageRevision: z.number().int().positive(),
  results: z
    .array(
      z.strictObject({
        actionIndex: z.number().int().nonnegative(),
        type: z.string().min(1).max(32),
        success: z.boolean(),
        errorCode: errorCodeSchema.nullable(),
        elementFound: z.boolean().nullable(),
        urlAfter: z.string().max(2048).nullable(),
      })
    )
    .max(MANAGED_BROWSER_ACTION_LIMITS.maxActionsPerProgram),
  stopCode: actionStopCodeSchema.nullable(),
  // F07: EXTRACT payloads reach the runner's completion criteria.
  extracted: z.array(z.unknown()).max(20).optional(),
  observation: observationSchema.nullable(),
});

const screenshotResultMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("SCREENSHOT_RESULT"),
  mimeType: z.enum(["image/jpeg", "image/png"]),
  // 8 MiB binary ≈ 11 M base64 chars; keep a safe ceiling (design §8.1).
  base64: z.string().max(12_000_000),
});

const handoffRequiredMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("HANDOFF_REQUIRED"),
  reason: handoffReasonSchema,
  challenge: z
    .strictObject({
      challengeId: z.string().min(8).max(64),
      kind: challengeKindSchema,
      evidenceCodes: z.array(z.string().min(1).max(64)).max(16),
    })
    .nullable(),
});

const challengeDetectedMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("CHALLENGE_DETECTED"),
  challengeId: z.string().min(8).max(64),
  origin: z.string().max(512),
  kind: challengeKindSchema,
  flowClassification: z.enum([
    "login",
    "security",
    "payment",
    "content_action",
    "read_navigation",
    "unknown",
  ]),
  evidenceCodes: z.array(z.string().min(1).max(64)).max(16),
  providerInputAvailable: z.boolean(),
  /** PRIVATE provider input (TODO-MSB-013): the challenge site key,
   * extracted by the worker. Consumed ONLY by the main-process provider
   * call — never renderer, prompts, logs, or audit. */
  siteKey: z.string().min(8).max(128).nullable().optional(),
});

const refreshedCookiesMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("REFRESHED_COOKIES"),
  /** SECRET payload: the only other cookie-bearing message. */
  cookies: z.array(normalizedCookieSchema).max(3000),
});

const sessionStoppedMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("SESSION_STOPPED"),
  terminalState: z.enum(["completed", "cancelled", "failed"]),
  reasonCode: z.string().min(1).max(64).nullable(),
});

/** A-FR-08/09: outcome of the privileged login fill. No values, ever. */
const loginFormResultMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("LOGIN_FORM_RESULT"),
  outcome: z.enum(["success", "wrong_credential", "challenge", "unknown"]),
  reasonCode: z.string().max(64).nullable(),
  /** Stamps of the fields the filler touched ([credential] masking). */
  filledFieldStamps: z.array(z.string().max(128)).max(16),
  /** T21: learned-recipe payload on success (no values, fingerprints only). */
  recipe: z
    .strictObject({
      formAction: z.string().max(2048).nullable(),
      usernameField: z.string().max(128),
      passwordField: z.string().max(128),
    })
    .nullable(),
});

const evaluateScriptResultMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("EVALUATE_SCRIPT_RESULT"),
  ok: z.boolean(),
  /** Redacted, budgeted JSON summary of the script result. */
  resultSummary: z.string().max(4_096).nullable(),
  resultBytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

const workerErrorMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("WORKER_ERROR"),
  code: errorCodeSchema,
  message: z.string().max(300),
});

const cacheOpenedMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("CACHE_OPENED"),
  scopeToken: z.string().min(8).max(128),
  namespace: z.string().min(3).max(128),
});

const cacheReleasedMessageSchema = z.strictObject({
  ...messageBase,
  type: z.literal("CACHE_RELEASED"),
  scopeToken: z.string().min(8).max(128),
  namespace: z.string().min(3).max(128),
});

export const managedBrowserOutboundSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    workerReadyMessageSchema,
    workerHeartbeatMessageSchema,
    sessionStateChangedMessageSchema,
    sessionReadyMessageSchema,
    loginRequiredMessageSchema,
    observationResultMessageSchema,
    actionProgressMessageSchema,
    actionResultMessageSchema,
    screenshotResultMessageSchema,
    handoffRequiredMessageSchema,
    challengeDetectedMessageSchema,
    loginFormResultMessageSchema,
    refreshedCookiesMessageSchema,
    sessionStoppedMessageSchema,
    evaluateScriptResultMessageSchema,
    workerErrorMessageSchema,
    cacheOpenedMessageSchema,
    cacheReleasedMessageSchema,
  ])
);

export type ManagedBrowserOutboundMessage = z.infer<
  ReturnType<typeof managedBrowserOutboundSchema>
>;

// ---------------------------------------------------------------------------
// Size-limit helpers (design §8.1)
// ---------------------------------------------------------------------------

/** Serialized byte size of a message payload (approximation for ASCII-safe JSON). */
export function serializedMessageBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/**
 * Whether a serialized payload fits its bound. Screenshot responses use the
 * dedicated 8 MiB limit; everything else the general 2 MiB limit.
 */
export function isWithinWorkerMessageLimit(
  value: unknown,
  kind: "general" | "screenshot" = "general"
): boolean {
  const limit =
    kind === "screenshot"
      ? MANAGED_BROWSER_MESSAGE_LIMITS.maxScreenshotBytes
      : MANAGED_BROWSER_MESSAGE_LIMITS.maxMessageBytes;
  return serializedMessageBytes(value) <= limit;
}
