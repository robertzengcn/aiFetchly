import { describe, expect, it } from "vitest";
import {
  hasPersistableSafetyDigest,
  isCircuitBreakerPauseReason,
  resolveBreakerWindowStart,
  shouldTripCircuitBreaker,
  UNTRUSTED_CIRCUIT_BREAKER_REASON,
} from "@/service/untrustedContent/ScheduledSafetyCircuitBreaker";

const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const WINDOW_MS = 24 * 60 * 60 * 1000;

describe("ScheduledSafetyCircuitBreaker window", () => {
  it("uses now - 24h when there is no resume reset", () => {
    const start = resolveBreakerWindowStart({
      nowMs: NOW,
      windowMs: WINDOW_MS,
      resetAt: null,
    });
    expect(start.getTime()).toBe(NOW - WINDOW_MS);
  });

  it("starts at the resume baseline when it is newer than the window start", () => {
    const resetAt = new Date(NOW - 60 * 60 * 1000);
    const start = resolveBreakerWindowStart({
      nowMs: NOW,
      windowMs: WINDOW_MS,
      resetAt,
    });
    expect(start.getTime()).toBe(resetAt.getTime());
  });

  it("does not extend the window when the resume baseline is older than 24h ago", () => {
    const resetAt = new Date(NOW - 48 * 60 * 60 * 1000);
    const start = resolveBreakerWindowStart({
      nowMs: NOW,
      windowMs: WINDOW_MS,
      resetAt,
    });
    expect(start.getTime()).toBe(NOW - WINDOW_MS);
  });

  it("24h boundary: a reset exactly at the window start keeps the window start", () => {
    const resetAt = new Date(NOW - WINDOW_MS);
    const start = resolveBreakerWindowStart({
      nowMs: NOW,
      windowMs: WINDOW_MS,
      resetAt,
    });
    expect(start.getTime()).toBe(NOW - WINDOW_MS);
  });

  it("accepts ISO-string baselines and ignores unparseable ones", () => {
    const fromString = resolveBreakerWindowStart({
      nowMs: NOW,
      windowMs: WINDOW_MS,
      resetAt: "2026-12-13T11:00:00.000Z",
    });
    expect(fromString.toISOString()).toBe("2026-12-13T11:00:00.000Z");

    const fromGarbage = resolveBreakerWindowStart({
      nowMs: NOW,
      windowMs: WINDOW_MS,
      resetAt: "not-a-date",
    });
    expect(fromGarbage.getTime()).toBe(NOW - WINDOW_MS);
  });
});

describe("ScheduledSafetyCircuitBreaker threshold", () => {
  it("trips only at the configured threshold (mixed flagged/clean counts)", () => {
    expect(shouldTripCircuitBreaker(0, 3)).toBe(false);
    expect(shouldTripCircuitBreaker(2, 3)).toBe(false);
    expect(shouldTripCircuitBreaker(3, 3)).toBe(true);
    expect(shouldTripCircuitBreaker(5, 3)).toBe(true);
  });

  it("a fresh run after resume re-trips only with new flags since the baseline", () => {
    // User resumes at T; three flagged runs BEFORE T are outside the window,
    // one flagged run after T leaves the count at 1 (< threshold 3).
    const resumeAt = NOW - 2 * 60 * 60 * 1000;
    const start = resolveBreakerWindowStart({
      nowMs: NOW,
      windowMs: WINDOW_MS,
      resetAt: resumeAt,
    });
    const flaggedBeforeResume = NOW - 3 * 60 * 60 * 1000;
    const flaggedAfterResume = NOW - 30 * 60 * 1000;
    const countSince = (ts: number): number => (ts >= start.getTime() ? 1 : 0);
    const total =
      countSince(flaggedBeforeResume) * 2 + countSince(flaggedAfterResume);
    expect(total).toBe(1);
    expect(shouldTripCircuitBreaker(total, 3)).toBe(false);
    // Two more fresh flagged runs reach the threshold and trip again.
    expect(shouldTripCircuitBreaker(total + 2, 3)).toBe(true);
  });
});

describe("ScheduledSafetyCircuitBreaker digest persistence rules", () => {
  it("persists when sources were read or a security signal occurred", () => {
    expect(hasPersistableSafetyDigest(0, false)).toBe(false);
    expect(hasPersistableSafetyDigest(1, false)).toBe(true);
    expect(hasPersistableSafetyDigest(0, true)).toBe(true);
    expect(hasPersistableSafetyDigest(3, true)).toBe(true);
  });

  it("recognizes only the stable breaker reason code", () => {
    expect(UNTRUSTED_CIRCUIT_BREAKER_REASON).toBe(
      "UNTRUSTED_INJECTION_CIRCUIT_BREAKER"
    );
    expect(isCircuitBreakerPauseReason(UNTRUSTED_CIRCUIT_BREAKER_REASON)).toBe(
      true
    );
    expect(isCircuitBreakerPauseReason("REPEATED_RUN_FAILURE")).toBe(false);
    expect(isCircuitBreakerPauseReason(null)).toBe(false);
    expect(isCircuitBreakerPauseReason(undefined)).toBe(false);
  });
});
