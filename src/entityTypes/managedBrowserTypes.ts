/**
 * Managed-browser shared domain types (technical design §6).
 *
 * Transport-independent contracts used by the main process, the
 * managed-browser worker, IPC schemas, and AI tool schemas.
 *
 * HARD RULES
 *  - No Electron, DB, or renderer imports — this file must be loadable from
 *    every process (main, utility worker, tests).
 *  - No cookie-bearing type may appear here: renderer/LLM-facing shapes
 *    (`SafeManagedBrowser*`) carry only ids, states, counts, and reason codes.
 *  - Cookie values live exclusively in `src/schemas/worker/managedBrowser.ts`
 *    (START_SESSION / REFRESHED_COOKIES) and never cross to renderer types.
 */

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------

/**
 * Authoritative worker-side session state (technical design §9).
 * The MAIN process remains the source of truth for renderer-visible state
 * because it also owns approval and worker-lifecycle knowledge.
 */
export type ManagedBrowserSessionState =
  | "starting"
  | "validating_fingerprint"
  | "applying_session"
  | "verifying_login"
  | "login_required"
  | "user_login_in_progress"
  | "verifying_manual_login"
  | "ready"
  | "running"
  | "awaiting_approval"
  | "challenge_detected"
  | "challenge_resolving"
  | "handoff"
  | "stopping"
  | "stopped"
  | "failed";

/** Host-enforced action risk classification (technical design §17.1). */
export type BrowserRiskClass =
  | "read"
  | "reversible_write"
  | "consequential_write"
  | "credential_or_security"
  | "local_data_delete"
  | "privileged_script";

/** Safe error codes returned to renderer/LLM (technical design §23). */
export type ManagedBrowserErrorCode =
  | "ai_disabled"
  | "managed_browser_disabled"
  | "account_not_found"
  | "account_in_use"
  | "global_session_limit"
  | "insufficient_memory"
  | "site_limit_reached"
  | "session_not_owned"
  | "proxy_confirmation_required"
  | "proxy_not_found"
  | "proxy_no_usable_proxy"
  | "proxy_switch_limit"
  | "session_cookie_missing"
  | "browser_dependency_missing"
  | "browser_incompatible"
  | "fingerprint_mismatch"
  | "proxy_unavailable"
  // N05/P-FR-04: structured proxy failure reasons (surfaced instead of a
  // generic internal_error; classification in BrowserActionExecutor).
  | "proxy_connect_failed"
  | "proxy_auth_failed"
  | "tunnel_failed"
  | "navigation_blocked"
  | "authentication_required"
  | "challenge_requires_handoff"
  | "challenge_provider_not_authorized"
  | "challenge_provider_unavailable"
  | "challenge_provider_timeout"
  | "challenge_resolution_failed"
  | "stale_page_reference"
  | "element_disabled"
  | "element_occluded"
  | "action_not_allowed"
  | "user_has_control"
  | "challenge_in_progress"
  | "approval_required"
  | "approval_expired"
  | "script_rejected"
  | "script_timeout"
  | "result_too_large"
  | "worker_protocol_violation"
  | "worker_start_timeout"
  | "worker_unresponsive"
  | "chrome_disconnected"
  | "worker_exited"
  | "cancelled"
  | "stop_timeout"
  | "stop_timeout_no_dispatch"
  | "cookie_refresh_failed"
  | "cookie_persistence_failed"
  | "cache_disabled"
  | "cache_incompatible"
  | "cache_scope_active"
  | "cache_clear_deferred"
  | "cache_path_invalid"
  | "cache_maintenance_failed"
  | "cache_limit_invalid"
  | "internal_error"
  | "stale_select_option"
  | "session_already_account_bound"
  | "proxy_switch_in_progress"
  | "proxy_switch_restore_failed";

/** Bounded reason codes for user handoff (technical design §18). */
export type ManagedBrowserHandoffReason =
  | "login_required"
  | "login_expired"
  | "captcha_sensitive_flow"
  | "mfa_prompt"
  | "passkey_prompt"
  | "password_field"
  | "recovery_flow"
  | "account_selection_ambiguous"
  | "browser_permission_prompt"
  | "destructive_action_unclear"
  | "repeated_action_failure"
  | "user_requested"
  | "challenge_unresolved" | "user_paused";

// ---------------------------------------------------------------------------
// Browser executable and fingerprint
// ---------------------------------------------------------------------------

/** Validated Chrome executable descriptor (technical design §10.1). */
export interface BrowserExecutableDescriptor {
  readonly path: string;
  readonly source: "managed" | "configured" | "system";
  readonly product: "chrome";
  readonly version: string;
  readonly majorVersion: number;
  readonly architecture: string;
}

/** Launch + page identity settings (technical design §11.1). */
export interface BrowserLaunchPolicy {
  readonly headless: false;
  readonly locale: string | null;
  readonly timezoneId: string | null;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly windowSize: { readonly width: number; readonly height: number };
  readonly userAgentOverride: string | null;
  readonly enabledStealthEvasions: readonly string[];
  readonly extraArgs: readonly string[];
}

/** Evidence collected from the local self-test page (technical design §11.2). */
export interface FingerprintSelfTestEvidence {
  readonly browserVersion: string;
  readonly browserMajor: number;
  readonly userAgent: string;
  readonly userAgentMajor: number | null;
  readonly platform: string;
  readonly language: string;
  readonly languages: readonly string[];
  readonly timezone: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly screen: { readonly width: number; readonly height: number };
  readonly webdriver: boolean | null;
}

/** Non-secret result of validating fingerprint evidence. */
export interface FingerprintValidationResult {
  readonly result: "pass" | "fail";
  readonly reasonCodes: readonly string[];
}

/** Bounded process identity for orphan cleanup (technical design §8.5). */
export interface ManagedBrowserProcessIdentity {
  readonly sessionId: string;
  readonly sessionNonce: string;
  readonly workerPid: number;
  readonly browserPid: number;
  readonly executableSha256: string;
  readonly executableVersion: string;
  readonly launchedAtEpochMs: number;
}

// ---------------------------------------------------------------------------
// Worker configuration payloads (main-derived; never renderer-visible)
// ---------------------------------------------------------------------------

/** Proxy contract fixed for the session lifetime (technical design §12.1). */
export type WorkerProxyConfig =
  | { readonly mode: "direct" }
  | {
      readonly mode: "http" | "https";
      readonly host: string;
      readonly port: number;
      readonly username?: string;
      readonly password?: string;
    };

/** Storage paths derived and validated by the main process (§13.4). */
export interface WorkerBrowserStoragePolicy {
  readonly temporaryProfilePath: string;
  readonly persistentCache:
    | { readonly enabled: false; readonly reasonCode: string }
    | {
        readonly enabled: true;
        readonly cachePath: string;
        readonly scopeToken: string;
        readonly namespace: string;
      };
}

/** Platform facts sent to the worker (from PlatformSessionManifest). */
export interface WorkerPlatformDefinition {
  readonly platformId: number;
  readonly platformName: string;
  readonly loginUrl: string;
  readonly verificationUrl: string;
  readonly allowedDomainSuffixes: readonly string[];
}

// ---------------------------------------------------------------------------
// Safe renderer/LLM status shapes
// ---------------------------------------------------------------------------

/** Renderer-safe session status. No cookies, paths, or secrets. */
export interface SafeManagedBrowserStatus {
  readonly sessionId: string;
  /** Zero denotes an ephemeral public session with no account. */
  readonly accountId: number;
  readonly platformId: number;
  /** Safe display labels (never emails when a name exists, §8.4). */
  readonly accountLabel: string;
  readonly platformLabel: string;
  readonly state: ManagedBrowserSessionState;
  readonly currentOrigin: string | null;
  readonly ownerConversationId: string | null;
  /**
   * B11/M-FR-07: the ROOT (parent) conversation of a sub-agent-owned
   * session — the parent may drive/read the session and take over after
   * the task ends. Null for directly-owned sessions.
   */
  readonly rootConversationId: string | null;
  /**
   * N05/P-FR-03: the proxy ROW the session launched through (an opaque
   * id — never credentials). Null for direct sessions.
   */
  readonly effectiveProxyId: number | null;
  /** P-FR-09: session-card proxy labels — host:port and country, no creds. */
  readonly proxyHostLabel: string | null;
  readonly proxyCountry: string | null;
  readonly pageTitle: string | null;
  readonly pageRevision: number;
  readonly authenticated: boolean | null;
  readonly handoffReason: ManagedBrowserHandoffReason | null;
  /** Whether a proxy is active for this session — NEVER credentials. */
  readonly proxyActive: boolean;
  /** Handoff window deadline (epoch ms) — null outside handoff states. */
  readonly handoffExpiresAtEpochMs: number | null;
  readonly lastErrorCode: ManagedBrowserErrorCode | null;
}

// ---------------------------------------------------------------------------
// AI Chat notices
// ---------------------------------------------------------------------------

export type BrowserChatNoticeType =
  | "login_required"
  | "sensitive_field_visible"
  | "login_verifying"
  | "login_verified"
  | "login_verification_failed"
  | "session_persistence_failed"
  | "challenge_detected"
  | "challenge_provider_started"
  | "challenge_resolved"
  | "challenge_failed"
  | "challenge_manual_action_required"
  | "task_resuming"
  | "browser_crashed"
  | "cache_clear_deferred"
  | "cache_clear_completed"
  | "cache_clear_failed"
  | "browser_state_blocked";

/** Renderer-safe chat notice. The renderer localizes `messageKey`. */
export interface SafeBrowserChatNotice {
  readonly eventId: string;
  readonly sessionId: string;
  /**
   * W06/M-FR-08: the conversation the notice is PUBLISHED ON — the ROOT
   * (parent) conversation for sub-agent-owned sessions, so a challenge
   * or login notice surfaces in the chat the user actually sees. Null
   * only for legacy sinks.
   */
  readonly conversationId?: string | null;
  readonly type: BrowserChatNoticeType;
  readonly messageKey: string;
  readonly severity: "info" | "warning" | "success" | "error";
  readonly requiresUserAction: boolean;
  readonly createdAt: string;
  /** W06/M-FR-08: the owning batch task's label ("Browser task 2/3"). */
  readonly taskLabel?: string | null;
}

// ---------------------------------------------------------------------------
// Settings and cache
// ---------------------------------------------------------------------------

/** Effective, validated browser/cache preferences (technical design §7.4). */
export interface EffectiveManagedBrowserSettings {
  readonly browserEnabled: boolean;
  readonly cacheEnabled: boolean;
  readonly cacheMaxBytes: number;
  readonly clearCacheOnExit: boolean;
  readonly disabledReasonCode: string | null;
  /** PRD M-FR-06: setting-backed concurrent-session cap (1..5). */
  readonly maxConcurrentSessions: number;
  /** PRD M-FR-06: per-registrable-domain session cap. */
  readonly maxSessionsPerSite: number;
  /** T25/T29: per-feature kill switches (all default ON). */
  readonly signInEnabled: boolean;
  readonly siteUpsertEnabled: boolean;
  readonly proxySwitchEnabled: boolean;
  readonly parallelAgentsEnabled: boolean;
  readonly browserDecisionEnabled: boolean;
  /** Persistent opt-in to auto-approve consequential browser actions (login/security handoffs remain enforced). */
  readonly alwaysAllowActions?: boolean;
  /**
   * N01/design §5.3: the versioned browser DECISION route settings
   * (additive). `mode` is `follow_chat` by default; `native_profile` is
   * ONLY used when an explicit profile with a usable credential is
   * configured — native support is never inferred.
   */
  readonly decisionRoute: {
    readonly version: 1;
    readonly mode: "follow_chat" | "native_profile";
    /** Optional real model id at the user's chat endpoint. */
    readonly chatDecisionModel: string | null;
    /**
     * R04/M-FR-12: the sub-agent model for batch lanes (a custom provider
     * must own this model); null runs the definition's default model.
     */
    readonly batchSubAgentModel: string | null;
    readonly nativeProfile: {
      readonly displayName: string;
      readonly baseUrl: string;
      readonly model: string;
      /** Which stored credential the user explicitly selected. */
      readonly apiKeyRef: "chat" | "none";
    } | null;
    readonly requestTimeoutMs: number | null;
    /**
     * R01/D-FR-18: the chat endpoint's OUTPUT capabilities as probed by
     * the settings connection test — null until probed (conservative
     * legacy behavior). Reported separately from native decisions.
     */
    readonly chatCapabilities: {
      readonly structuredJsonSchema: boolean;
      readonly forcedToolDecision: boolean;
      /**
       * B04/D-AC-08: the provider epoch the flags were probed under —
       * flags from a different revision are never applied (conservative
       * legacy behavior until the endpoint is re-probed).
       */
      readonly providerRevision: string | null;
    } | null;
  };
}

/** Renderer-safe cache status (approximate sizes only, no paths/URLs). */
export interface SafeManagedBrowserCacheStatus {
  readonly scope: "account" | "all";
  readonly accountId?: number;
  readonly approximateBytes: number;
  readonly lastClearedAt: string | null;
  readonly active: boolean;
  readonly pendingClear: boolean;
}

export interface SafeManagedBrowserCacheClearResult {
  readonly state: "cleared" | "empty" | "deferred" | "cancelled" | "failed";
  readonly scope: "account" | "all";
  readonly approximateDeletedBytes: number;
  readonly savedLoginSessionPreserved: true;
  readonly reasonCode: string | null;
}

// ---------------------------------------------------------------------------
// Observation model (technical design §14.1)
// ---------------------------------------------------------------------------

export interface BrowserElementSummary {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly valueSummary?: string;
  readonly disabled: boolean;
  readonly checked?: boolean;
  readonly selected?: boolean;
  readonly hrefOrigin?: string;
  /** B04: the full normalized link URL — NAVIGATE provenance per URL.
   * Wire name matches the worker outbound schema (`href_full`). The
   * in-page collector still uses `hrefFull`; it is renamed at the
   * observation boundary so a link cannot fail strict parsing. */
  readonly href_full?: string;
  /** D-FR-13: focused/dialog control — the shortlist orders by it. */
  readonly priority?: boolean;
  /** F14: observed SELECT options (positional o_N ids + labels/values). */
  readonly option_ids?: string[];
  readonly option_labels?: string[];
  readonly option_values?: string[];
}

/** Safe page notice attached to an observation (code-driven, never page text). */
export interface BrowserNotice {
  readonly code:
    | "untrusted_content"
    | "dialog_open"
    | "download_blocked"
    | "popup_blocked"
    | "sensitive_field_visible"
    | "truncated";
}

export interface BrowserObservation {
  /** Opaque per-snapshot identity (PRD D-FR-15a). */
  observationId: string;
  readonly sessionId: string;
  readonly pageRevision: number;
  /** Sanitized URL: credentials stripped; query/fragment redacted. */
  readonly url: string;
  /**
   * R03: the TRUSTED policy URL — the exact filled credential is
   * redacted but the query/fragment is PRESERVED. Main-process internal
   * use only (policy decisions, exact reopen); never rendered.
   */
  readonly policyUrl?: string;
  readonly origin: string;
  readonly title: string;
  readonly language?: string;
  readonly state: "ready" | "loading" | "dialog" | "handoff";
  readonly elements: readonly BrowserElementSummary[];
  readonly visibleText: string;
  readonly notices: readonly BrowserNotice[];
  readonly truncated: boolean;
}

// ---------------------------------------------------------------------------
// Challenge detection (detection only — never provider data)
// ---------------------------------------------------------------------------

export type BrowserChallengeKind =
  | "captcha_image"
  | "captcha_invisible"
  | "robot_verification"
  | "otp"
  | "passkey"
  | "password"
  | "recovery"
  | "ambiguous";

export interface ChallengeDetectionResult {
  readonly kind: BrowserChallengeKind;
  readonly evidenceCodes: readonly string[];
}

// ---------------------------------------------------------------------------
// Authentication assessment (worker adapter output, §13.2)
// ---------------------------------------------------------------------------

export type AuthenticationAssessment =
  | {
      readonly state: "authenticated";
      readonly evidenceCodes: readonly string[];
    }
  | {
      readonly state: "unauthenticated";
      readonly evidenceCodes: readonly string[];
    }
  | { readonly state: "challenge"; readonly challenge: BrowserChallengeKind }
  | { readonly state: "unknown"; readonly reasonCode: string };

export type ManualLoginVerificationResult =
  | { readonly state: "verified"; readonly evidenceCodes: readonly string[] }
  | { readonly state: "not_verified"; readonly reasonCode: string }
  | {
      readonly state: "challenge";
      readonly challengeKind: BrowserChallengeKind;
    }
  | { readonly state: "wrong_account"; readonly reasonCode: string };
