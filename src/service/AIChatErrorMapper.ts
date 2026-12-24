// src/service/AIChatErrorMapper.ts

import { AIProviderError } from "./aiProvider/AIProviderError";
import { isAIChatRecoverableError } from "./AIChatRecoveryTypes";
import { log } from "@/modules/Logger";
// Import the renderer-safe sentinel constants into local scope for use in the
// functions below, and re-export them so existing main-process importers keep
// working unchanged. The constants live in the pure, Node-free
// AIChatErrorSentinels module so the renderer can import them without pulling
// `@/modules/Logger` (and thus `node:module.createRequire`) into the browser
// bundle. See AIChatErrorSentinels.ts for the rationale.
import {
  QUOTA_EXHAUSTED_SENTINEL,
  AUTH_EXPIRED_SENTINEL,
  IMAGE_EDIT_UNAVAILABLE_SENTINEL,
  IMAGE_EDIT_PROVIDER_FAILED_SENTINEL,
  CONTEXT_WINDOW_EXCEEDED_SENTINEL,
  type ImageEditErrorCode,
} from "./AIChatErrorSentinels";
export {
  QUOTA_EXHAUSTED_SENTINEL,
  AUTH_EXPIRED_SENTINEL,
  IMAGE_EDIT_UNAVAILABLE_SENTINEL,
  IMAGE_EDIT_PROVIDER_FAILED_SENTINEL,
  CONTEXT_WINDOW_EXCEEDED_SENTINEL,
} from "./AIChatErrorSentinels";
export type { ImageEditErrorCode } from "./AIChatErrorSentinels";
import { UnresolvedPastedTextError } from "./pastedText/UnresolvedPastedTextError";
import { RecoverableHistoryError } from "@/entityTypes/aiChatArchiveTypes";

/**
 * Sentinel returned by {@link userSafeError} when the AI server reports
 * HTTP 402 / "Payment Required" — i.e. the user's subscription token quota
 * is exhausted. The renderer detects this and shows a translated, actionable
 * recharge prompt instead of the raw sentinel.
 *
 * Re-exported from {@link ./AIChatErrorSentinels} — see that module.
 */

/**
 * Pattern for HTTP 402 / payment-required / quota-exhausted errors. A hosted
 * AI call returning 402 means the user's subscription token quota is exhausted
 * OR the plan is no longer active. Used to decide whether to lazy-reconcile
 * entitlement once before surfacing the error (PRD FR-6.3).
 */
const QUOTA_ERROR_PATTERN =
  /\b402\b|Payment Required|insufficient_quota|quota_exceeded|insufficient balance/i;

/**
 * True when the error represents a hosted 402 / payment-required / quota
 * exhaustion. Detects both classified {@link AIChatRecoverableError} reasons
 * (`"quota"`) and raw error messages that carry the HTTP status / quota
 * string. Local-provider {@link AIProviderError}s are excluded — a local
 * API key quota is not a hosted-entitlement problem.
 */
export function isQuotaError(err: unknown): boolean {
  if (err instanceof AIProviderError) {
    return false;
  }
  if (isAIChatRecoverableError(err) && err.reason === "quota") {
    return true;
  }
  if (err instanceof Error) {
    return QUOTA_ERROR_PATTERN.test(err.message || "");
  }
  if (typeof err === "string") {
    return QUOTA_ERROR_PATTERN.test(err);
  }
  return false;
}

/**
 * Broad pattern for transient, retryable server-side failures: empty
 * responses, finish_reason=error, rate limits, timeouts, 502s, HTTP 5xx
 * envelopes (including Cloudflare 520 origin failures), AI-server 5xx
 * codes, and the SQLite "database connection is not open" hiccup. These
 * recover on a fresh attempt after a short backoff. Drives the user-facing
 * message only — the query loop's auto-retry decision uses the narrower
 * {@link isContentLevelTransientError} to avoid stacking on top of the
 * streaming HTTP client's own retry layer.
 */
const TRANSIENT_ERROR_PATTERN =
  /finish_reason=error|empty response|no finish reason|transient server|rate limit|timeout|\b502\b|HTTP\s+5\d{2}|AI server error|openai streaming api error|database connection is not open/i;

/**
 * Returns true when the error represents a transient, retryable AI-server
 * failure (overload, rate limit, timeout, empty/error response, 5xx). Aborts
 * and non-Error values are never retryable. Used by {@link userSafeError} to
 * pick the user-facing message. NOTE: do NOT use this to decide the query
 * loop's auto-retry — use {@link isContentLevelTransientError} instead, so
 * transport-layer conditions (502/429/timeout) are not retried at two layers.
 */
/**
 * True when the error indicates the conversation exceeded the model's
 * context window. This is NOT a transient error — retrying with the same
 * oversized input will always fail. Used to:
 *   - exclude it from {@link isTransientRetryableError}
 *   - trigger an emergency auto-compact on failed turns so the next turn
 *     has a smaller context.
 */
export function isContextWindowExceededError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const lowerMsg = (err.message || "").toLowerCase();
  return (
    lowerMsg.includes("context_window_exceeded") ||
    lowerMsg.includes("context window") ||
    lowerMsg.includes("context length") ||
    lowerMsg.includes("contextwindowexceeded") ||
    lowerMsg.includes("longer than the model")
  );
}

export function isTransientRetryableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError") return false;
  // Context window exceeded is NOT transient — retrying with the same
  // oversized input will always fail. Exclude it before the pattern check
  // so the user gets the actionable "conversation too long" message instead
  // of "service is busy, try again".
  if (isContextWindowExceededError(err)) {
    return false;
  }
  if (isAIChatRecoverableError(err)) {
    return (
      err.reason === "server_error" ||
      err.reason === "overload" ||
      err.reason === "rate_limit" ||
      err.reason === "timeout"
    );
  }
  return TRANSIENT_ERROR_PATTERN.test(err.message || "");
}

/**
 * Narrower pattern for transient failures that originate from the STREAM
 * CONTENT (the HTTP request itself succeeded with 200 OK, but the model's
 * response was empty or signalled finish_reason=error). These are NOT seen
 * by the HTTP transport's own retry layer, so the query loop is the only
 * layer that can recover them.
 *
 * Deliberately excludes rate-limit / timeout / 502 signals: those are
 * transport-layer conditions already retried by the streaming HTTP client
 * (see aiChatApi.isRetryableStreamStatus). Having the query loop retry them
 * too would stack the two layers (up to ~16 requests for one user message).
 */
const STREAM_CONTENT_TRANSIENT_PATTERN =
  /finish_reason=error|empty response|no finish reason/i;

/**
 * Returns true when the error is a transient failure of the model's streamed
 * content (empty response, finish_reason=error) — i.e. a content-level
 * transient that the HTTP transport did NOT already retry. Used by
 * {@link AIChatQueryLoop} to decide whether to auto-retry a failed round
 * without stacking on top of the transport-layer retries.
 */
export function isContentLevelTransientError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError") return false;
  return isTransientStreamContentError(err);
}

/**
 * Sentinel returned by {@link userSafeError} when the hosted AI server reports
 * HTTP 401/403 (session/access token expired or rejected). The main process
 * signs the user out and navigates to login; the renderer maps this sentinel
 * to a short translated message if the UI is still visible briefly.
 *
 * Re-exported from {@link ./AIChatErrorSentinels} — see that module.
 */

const AUTH_EXPIRED_MESSAGE_PATTERN =
  /401|403|Authentication failed|Please login again|RefreshTokenInvalidError|refresh token rejected|invalid or expired refresh token|refresh token not found|refresh token has expired|refresh token is invalid|failed to refresh (access )?token|token refresh failed|Forbidden/i;

/**
 * Server/stream patterns that indicate an AI backend or upstream LLM provider
 * failure, NOT a client session auth expiration. Under no circumstances should
 * an AI server envelope error or upstream provider 401 trigger an app sign-out.
 */
const AI_SERVER_OR_PROVIDER_ERROR_PATTERN =
  /ai server error|openai streaming api error|tool_loop_failed/i;

/**
 * True when the failure means the hosted app session is no longer valid
 * (marketing server 401/403, refresh-token rejection, or classified auth recovery
 * error). Local provider API-key failures ({@link AIProviderError}) and AI server
 * stream/provider envelope errors are excluded — those should never force an app
 * re-login or clear local user credentials.
 */
export function isAuthExpiredError(err: unknown): boolean {
  if (err instanceof AIProviderError) {
    return false;
  }
  if (isAIChatRecoverableError(err)) {
    if (err.reason !== "auth") {
      return false;
    }
    if (AI_SERVER_OR_PROVIDER_ERROR_PATTERN.test(err.message || "")) {
      return false;
    }
    return true;
  }
  if (err instanceof Error) {
    if (err.name === "RefreshTokenInvalidError") {
      return true;
    }
    if (AI_SERVER_OR_PROVIDER_ERROR_PATTERN.test(err.message || "")) {
      return false;
    }
    return AUTH_EXPIRED_MESSAGE_PATTERN.test(err.message || "");
  }
  if (typeof err === "string") {
    if (AI_SERVER_OR_PROVIDER_ERROR_PATTERN.test(err)) {
      return false;
    }
    return AUTH_EXPIRED_MESSAGE_PATTERN.test(err);
  }
  return false;
}

/**
 * Build a single-line diagnostic for an unknown error: the top-level error's
 * name, message, code, and stack, plus its `cause` chain. Errors that slip
 * through user-safe mapping (e.g. undici's bare "terminated") are logged with
 * this detail so the origin is traceable in the app logs.
 */
export function describeErrorDetail(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  let depth = 0;
  while (current !== undefined && current !== null && depth < 6) {
    const label = depth === 0 ? "error" : `cause[${depth - 1}]`;
    if (current instanceof Error) {
      parts.push(
        `${label}: name=${current.name} message=${JSON.stringify(
          current.message
        )}`
      );
      const code = (current as { code?: unknown }).code;
      if (code !== undefined) {
        parts.push(`${label}.code=${JSON.stringify(code)}`);
      }
      if (depth === 0 && current.stack) {
        parts.push(`${label}.stack=${current.stack}`);
      }
    } else {
      parts.push(`${label}: ${String(current)}`);
    }
    current = (current as { cause?: unknown }).cause;
    depth += 1;
  }
  return parts.join(" | ");
}

/**
 * Server/transport phrasings meaning "no edit-capable (image-to-image) model
 * is configured" — the edit request cannot succeed until model configuration
 * changes, so it must be distinguishable from transient failures.
 */
const IMAGE_EDIT_UNAVAILABLE_PATTERN =
  /image_edit_unavailable|no image[- ]to[- ]image|edit[- ]capable model|image edit model (is )?(not |un)configured|edit model unavailable|image editing (is )?not (configured|available|enabled)/i;

/**
 * Server/transport phrasings meaning the provider rejected or failed the
 * image edit operation itself (distinct from invalid local references).
 */
const IMAGE_EDIT_PROVIDER_FAILED_PATTERN =
  /image_edit_provider_failed|image (generation|edit(ting)?) failed|failed to (edit|generate) (the )?image|edit_image failed|image edit (was )?rejected/i;

/**
 * Classify a chat image-edit failure from server/transport error text.
 * Returns the stable code used for renderer localization and telemetry, or
 * null when the error is not image-edit-specific. Quota and auth failures
 * are never classified as image-edit failures regardless of wording.
 */
export function imageEditErrorCode(err: unknown): ImageEditErrorCode | null {
  const message =
    err instanceof Error
      ? err.message || ""
      : typeof err === "string"
      ? err
      : "";
  if (message.length === 0) return null;
  if (
    /402|Payment Required|insufficient_quota|quota_exceeded|insufficient balance/i.test(
      message
    ) ||
    /401|403|unauthorized|forbidden|auth(session)? expired|token expired|api[- ]?key|invalid key|permission denied/i.test(
      message
    )
  ) {
    return null;
  }
  if (IMAGE_EDIT_UNAVAILABLE_PATTERN.test(message)) {
    return "image_edit_unavailable";
  }
  if (IMAGE_EDIT_PROVIDER_FAILED_PATTERN.test(message)) {
    return "image_edit_provider_failed";
  }
  // Provider rejection of an image operation: both words present, e.g.
  // "provider error while editing the attached image".
  if (/provider/i.test(message) && /\bimage\b/i.test(message)) {
    return "image_edit_provider_failed";
  }
  return null;
}

/**
 * Map unknown errors to user-safe messages.
 * Raw server bodies, stack traces, and sensitive request details
 * are logged but never surfaced to the renderer.
 *
 * B15: durable-queue errors (validation, limits, preparation, queue/steering
 * gates) keep a stable `[CODE]` prefix so the renderer can map them to
 * six-language UI copy centrally. Codes are bounded and carry no prompts,
 * file content/paths, tokens, or payloads.
 */
export const PENDING_ERROR_CODES: ReadonlySet<string> = new Set([
  "QUEUE_LIMIT_REACHED",
  "CONVERSATION_DELETE_IN_PROGRESS",
  "CONTENT_TOO_LONG",
  "EMPTY_MESSAGE",
  "PENDING_NOT_FOUND",
  "PENDING_NOT_CLAIMABLE",
  "CONVERSATION_MISMATCH",
  "IDEMPOTENCY_CONFLICT",
  "ATTACHMENTS_NOT_STEERABLE",
  "PREPARATION_FAILED",
  "AI_FEATURE_DISABLED",
  "QUEUE_DISABLED",
  "INVALID_REQUEST",
  "STEERING_DISABLED",
  "TURN_NOT_STEERABLE",
  "STEERING_COMMIT_RACE",
  "RUN_ENVELOPE_FAILED",
  "DISPATCH_PROMOTE_FAILED",
  "RUN_TERMINAL_PERSIST_FAILED",
]);

/**
 * Stable bounded code for queue/preparation/terminal errors, or null.
 * Reads the typed `code` property (module/queue errors) so user guidance
 * survives userSafeError instead of collapsing to generic unexpected-error
 * text. Never reflects message bodies — codes only.
 */
export function pendingErrorCode(err: unknown): string | null {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && PENDING_ERROR_CODES.has(code)) {
      return code;
    }
  }
  if (typeof err === "object" && err !== null) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && PENDING_ERROR_CODES.has(code)) {
      return code;
    }
  }
  return null;
}

export function userSafeError(err: unknown): string {
  if (err instanceof Error) {
    // B15: typed queue/preparation/terminal errors keep their stable code
    // prefix (bounded, localizable downstream). Module messages are already
    // user-safe guidance (limits, recovery actions) — surface them verbatim
    // instead of the generic unexpected-error fallback below.
    const pendingCode = pendingErrorCode(err);
    if (pendingCode) {
      return `[${pendingCode}] ${err.message || pendingCode}`;
    }
    if (err.name === "AbortError") {
      return "Generation stopped.";
    }
    // Image-edit failures keep actionable, distinguishable messages instead
    // of the provider direct-surface and generic fallbacks below. Must run
    // BEFORE the AIProviderError branch: the server reports edit-model
    // gaps and provider rejections through provider error messages too.
    const imageEditCode = imageEditErrorCode(err);
    if (imageEditCode === "image_edit_unavailable") {
      return IMAGE_EDIT_UNAVAILABLE_SENTINEL;
    }
    if (imageEditCode === "image_edit_provider_failed") {
      return IMAGE_EDIT_PROVIDER_FAILED_SENTINEL;
    }
    // AIProviderError messages are crafted to be user-safe (auth, network,
    // model-unavailable, etc.). Surface them directly instead of letting the
    // status-number regexes below — which my provider messages don't contain —
    // clobber them with a generic "unexpected error".
    if (err instanceof AIProviderError) {
      return err.message || "AI provider error.";
    }
    // Recoverable-history errors carry pre-written, user-safe messages
    // (e.g. "selected passages exceed …; remove or narrow a selection and
    // resend") — surface them directly so the guidance reaches the UI.
    if (err instanceof RecoverableHistoryError) {
      return err.message || err.code;
    }
    if (err instanceof UnresolvedPastedTextError) {
      return err.message;
    }
    const msg = err.message || "Unknown error";
    if (
      /402|Payment Required|insufficient_quota|quota_exceeded|insufficient balance/i.test(
        msg
      )
    ) {
      return QUOTA_EXHAUSTED_SENTINEL;
    }
    if (isAuthExpiredError(err)) {
      return AUTH_EXPIRED_SENTINEL;
    }
    if (/404/.test(msg)) {
      return "Selected model is not available.";
    }
    if (/503/.test(msg)) {
      return "No chat model is configured on the AI server.";
    }
    // HTTP 413: the request body exceeded the AI server's max size. Images
    // are downscaled client-side before upload, so this is now rare — but
    // surface a clear, actionable message instead of "unexpected error"
    // if a tight server limit or a large non-image payload still trips it.
    if (/413|Request Entity Too Large|Payload Too Large/i.test(msg)) {
      return "The attachment is too large for the AI server. Please try a smaller image or file.";
    }
    // Context window exceeded: the conversation history (including tool
    // call/result pairs) grew beyond the model's context length. This is
    // NOT a transient error — retrying with the same input will always
    // fail. Emit the stable sentinel (R8 P2-8 / FR-REC-004) so renderers
    // map it to the localized actionable copy (start a new conversation or
    // clear history) instead of carrying a prose string across locales.
    if (
      /context_window_exceeded|context window|context length|contextwindowexceeded|longer than the model/i.test(
        msg
      )
    ) {
      return CONTEXT_WINDOW_EXCEEDED_SENTINEL;
    }
    if (/Failed to fetch|NetworkError|ECONNREFUSED|fetch failed/i.test(msg)) {
      return "Could not connect to the AI server.";
    }
    // Transient server-side issues: empty responses, finish_reason=error,
    // rate limits, timeouts, and 502s. These are recoverable by retrying
    // after a short wait, so surface a clear, actionable message instead of
    // the generic "unexpected error" fallback.
    if (isTransientRetryableError(err)) {
      return "The AI service is busy or had a transient issue. Please try again in a moment.";
    }
    log.error(
      `[ai-chat-v2] unmapped error: ${msg} — ${describeErrorDetail(err)}`
    );
    return "An unexpected error occurred. Please try again.";
  }
  if (typeof err === "string" && isAuthExpiredError(err)) {
    return AUTH_EXPIRED_SENTINEL;
  }
  return "Unknown error";
}

/** Excludes permanent quota, auth, context-length, payload, and model errors from stream retry. */
function isTransientStreamContentError(err: Error): boolean {
  if (isContextWindowExceededError(err) || isAuthExpiredError(err)) {
    return false;
  }
  const msg = err.message || "";
  if (
    /402|Payment Required|insufficient_quota|quota_exceeded|insufficient balance|413|Request Entity Too Large|Payload Too Large|\b404\b|\b503\b/i.test(
      msg
    )
  ) {
    return false;
  }
  return STREAM_CONTENT_TRANSIENT_PATTERN.test(msg);
}
