/**
 * Pure helpers for the scheduled-loop untrusted-content safety digest and
 * circuit breaker (technical design §12.4, UCS-17c/UCS-18).
 *
 * The runner owns persistence and notification; these helpers isolate the
 * window/threshold/decision rules so they can be unit tested without a
 * database or Electron. The 24-hour window is anchored to the most recent
 * EXPLICIT USER RESUME so historical flags cannot immediately re-trip a loop
 * the user just reviewed and resumed.
 */

/** Stable terminal reason stored when the breaker pauses a schedule. */
export const UNTRUSTED_CIRCUIT_BREAKER_REASON =
  "UNTRUSTED_INJECTION_CIRCUIT_BREAKER";

export interface BreakerWindowInput {
  /** Current wall-clock time in epoch milliseconds. */
  readonly nowMs: number;
  /** Lookback window in milliseconds (24h in production). */
  readonly windowMs: number;
  /**
   * Persistent manual-resume baseline. When newer than the plain window
   * start, the count begins here instead — only an explicit user resume
   * resets the breaker window.
   */
  readonly resetAt?: Date | string | number | null;
}

/**
 * Resolve the inclusive start instant for the flagged-run count. The result is
 * `max(now - windowMs, resetAt)` using the later of the two.
 */
export function resolveBreakerWindowStart(input: BreakerWindowInput): Date {
  const windowStartMs = input.nowMs - input.windowMs;
  const resetMs = toEpochMs(input.resetAt);
  if (resetMs !== null && resetMs > windowStartMs) {
    return new Date(resetMs);
  }
  return new Date(windowStartMs);
}

/** The breaker trips once the count reaches the configured threshold. */
export function shouldTripCircuitBreaker(
  flaggedRuns: number,
  threshold: number
): boolean {
  return flaggedRuns >= threshold;
}

/** A digest is persisted whenever the run produced anything worth auditing. */
export function hasPersistableSafetyDigest(
  sourcesRead: number,
  hadSignal: boolean
): boolean {
  return sourcesRead > 0 || hadSignal;
}

/** Whether a schedule terminal reason is the untrusted-content breaker. */
export function isCircuitBreakerPauseReason(
  reason: string | null | undefined
): boolean {
  return reason === UNTRUSTED_CIRCUIT_BREAKER_REASON;
}

function toEpochMs(
  value: Date | string | number | null | undefined
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
