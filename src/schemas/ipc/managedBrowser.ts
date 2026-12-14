import { z } from "zod";
import { browserProxySelectionSchema } from "@/schemas/aiTools/browserProxy";
import { lazySchema } from "@/utils/lazySchema";
import { MANAGED_BROWSER_CACHE_DEFAULTS } from "@/config/managedBrowser";

/**
 * Managed-browser IPC input schemas (technical design §22.1).
 *
 * The renderer may send account ids, session ids, UI decisions, and
 * confirmation tokens — NEVER cookie values, cache filesystem paths, worker
 * handles, or proxy credentials. All objects are strict so unknown fields
 * (e.g. a smuggled `path`) are rejected at the boundary.
 *
 * Event payload schemas mirror the safe renderer types from
 * `src/entityTypes/managedBrowserTypes.ts`.
 */

/** Opaque session id used by most requests. */
const sessionIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^mb_[A-Za-z0-9_-]+$/, "sessionId must be an opaque mb_ token");

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

export const listEligibleAccountsInputSchema = lazySchema(() =>
  z.strictObject({})
);

export const managedBrowserStartInputSchema = lazySchema(() =>
  z.strictObject({
    accountId: z.number().int().positive().optional(),
    purpose: z.string().min(1).max(300),
    requestedStartUrl: z.string().url().max(2048).optional(),
    conversationId: z.string().min(1).max(96).optional(),
    // R10/P-FR-01/09: the RENDERER can choose the session's proxy route —
    // ids only (never host/port/credentials), the SAME wire shape the
    // model tool accepts.
    proxy: browserProxySelectionSchema().optional(),
  })
);

export const managedBrowserStatusInputSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
  })
);

export const managedBrowserHandoffInputSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
    reason: z.string().min(1).max(64).optional(),
  })
);

export const managedBrowserVerifyManualLoginInputSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
  })
);

export const managedBrowserResumeInputSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
  })
);

export const managedBrowserStopInputSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
    reason: z.enum(["user_stop", "cancelled", "shutdown"]),
  })
);

export const managedBrowserCaptureScreenshotInputSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
  })
);

export const managedBrowserCancelActiveInputSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
  })
);

export const managedBrowserApproveInputSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
    requestId: z.string().min(4).max(96),
    decision: z.enum(["approve", "always_allow", "deny"]),
    /** Digest binding (TODO-MSB-002): the approval authorizes exactly this. */
    programDigest: z.string().length(64).optional(),
    pageRevision: z.number().int().positive().optional(),
  })
);

export const managedBrowserExtendHandoffInputSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
    extendMinutes: z.number().int().min(1).max(30),
  })
);

export const managedBrowserGetEffectiveSettingsInputSchema = lazySchema(() =>
  z.strictObject({})
);

export const managedBrowserGetCacheStatusInputSchema = lazySchema(() =>
  z
    .strictObject({
      scope: z.enum(["account", "all"]),
      accountId: z.number().int().positive().optional(),
    })
    .refine(
      (v) => v.scope !== "account" || typeof v.accountId === "number",
      { message: "accountId is required for account scope" }
    )
);

/**
 * Clear-cache request (design §13.8). Accepts ONLY scope/account id/decision/
 * confirmationId — a caller-supplied `path` must fail validation.
 */
export const managedBrowserClearCacheInputSchema = lazySchema(() =>
  z.discriminatedUnion("scope", [
    z.strictObject({
      scope: z.literal("account"),
      accountId: z.number().int().positive(),
      activeSessionDecision: z.enum(["stop_and_clear", "defer", "cancel"]),
      confirmationId: z.string().min(8).max(96),
    }),
    z.strictObject({
      scope: z.literal("all"),
      activeSessionDecision: z.enum(["stop_and_clear", "skip_active", "cancel"]),
      confirmationId: z.string().min(8).max(96),
    }),
  ])
);

export const managedBrowserUpdateSettingsInputSchema = lazySchema(() =>
  z
    .strictObject({
      browserEnabled: z.boolean().optional(),
      cacheEnabled: z.boolean().optional(),
      cacheMaxSizeMb: z
        .number()
        .int()
        .min(MANAGED_BROWSER_CACHE_DEFAULTS.minMaxSizeMb)
        .max(MANAGED_BROWSER_CACHE_DEFAULTS.maxMaxSizeMb)
        .optional(),
      clearCacheOnExit: z.boolean().optional(),
      // M-FR-06: the concurrent-session cap rides the same patch.
      maxConcurrentSessions: z.number().int().min(1).max(5).optional(),
      signInEnabled: z.boolean().optional(),
      siteUpsertEnabled: z.boolean().optional(),
      proxySwitchEnabled: z.boolean().optional(),
      parallelAgentsEnabled: z.boolean().optional(),
      browserDecisionEnabled: z.boolean().optional(),
      alwaysAllowActions: z.boolean().optional(),
      // N01/design 5.3 + R01/D-FR-18: the decision-route patch (merged
      // into the versioned store; includes probed chat capabilities).
      decisionRoute: z
        .strictObject({
          mode: z.enum(["follow_chat", "native_profile"]).optional(),
          chatDecisionModel: z.string().max(200).nullable().optional(),
          batchSubAgentModel: z.string().max(200).nullable().optional(),
          nativeProfile: z
            .strictObject({
              displayName: z.string().min(1).max(100),
              baseUrl: z.string().url().max(500),
              model: z.string().min(1).max(200),
              apiKeyRef: z.enum(["chat", "none"]),
            })
            .nullable()
            .optional(),
          requestTimeoutMs: z.number().int().min(1).max(10_000).nullable().optional(),
          chatCapabilities: z
            .strictObject({
              structuredJsonSchema: z.boolean(),
              forcedToolDecision: z.boolean(),
            })
            .nullable()
            .optional(),
        })
        .optional(),
    })
    .refine((v) => Object.keys(v).length > 0, {
      message: "at least one preference is required",
    })
);

// ---------------------------------------------------------------------------
// Event payload schemas (main → renderer pushes)
// ---------------------------------------------------------------------------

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

const safeStatusSchema = z.strictObject({
  sessionId: sessionIdSchema,
  accountId: z.number().int().nonnegative(),
  platformId: z.number().int().nonnegative(),
  accountLabel: z.string().max(255),
  platformLabel: z.string().max(255),
  proxyActive: z.boolean(),
  state: sessionStateSchema,
  currentOrigin: z.string().max(512).nullable(),
  pageTitle: z.string().max(300).nullable(),
  pageRevision: z.number().int().positive(),
  authenticated: z.boolean().nullable(),
  handoffReason: z.string().max(64).nullable(),
  handoffExpiresAtEpochMs: z.number().int().nonnegative().nullable(),
  lastErrorCode: z.string().max(64).nullable(),
});

export const statusChangedEventSchema = lazySchema(() => safeStatusSchema);

export const browserProgressEventSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
    requestId: z.string().min(4).max(96),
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
    messageCode: z.string().min(1).max(64),
  })
);

export const approvalRequiredEventSchema = lazySchema(() =>
  z.strictObject({
    sessionId: sessionIdSchema,
    requestId: z.string().min(4).max(96),
    /** Digest of the exact program this approval would authorize. */
    programDigest: z.string().length(64).nullable(),
    pageRevision: z.number().int().positive().nullable(),
    riskClass: z.enum([
      "read",
      "reversible_write",
      "consequential_write",
      "credential_or_security",
      "local_data_delete",
      "privileged_script",
    ]),
    /** Localized preview fields — never cookies/hidden values. */
    messageKey: z.string().min(1).max(96),
    contentSummary: z.string().max(600).nullable(),
  })
);

export const chatNoticeEventSchema = lazySchema(() =>
  z.strictObject({
    eventId: z.string().min(8).max(96),
    sessionId: sessionIdSchema,
    type: z.string().min(1).max(64),
    messageKey: z.string().min(1).max(96),
    severity: z.enum(["info", "warning", "success", "error"]),
    requiresUserAction: z.boolean(),
    createdAt: z.string().min(8).max(40),
    messageArgs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  })
);

export const cacheProgressEventSchema = lazySchema(() =>
  z.strictObject({
    scope: z.enum(["account", "all"]),
    phase: z.enum(["scanning", "deleting", "done", "failed"]),
    approximateBytes: z.number().int().nonnegative(),
    reasonCode: z.string().max(64).nullable(),
  })
);

export type StatusChangedEvent = z.infer<
  ReturnType<typeof statusChangedEventSchema>
>;
export type BrowserProgressEvent = z.infer<
  ReturnType<typeof browserProgressEventSchema>
>;
export type ApprovalRequiredEvent = z.infer<
  ReturnType<typeof approvalRequiredEventSchema>
>;
export type ChatNoticeEvent = z.infer<
  ReturnType<typeof chatNoticeEventSchema>
>;
export type CacheProgressEvent = z.infer<
  ReturnType<typeof cacheProgressEventSchema>
>;
