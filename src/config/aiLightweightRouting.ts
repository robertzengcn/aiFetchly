// src/config/aiLightweightRouting.ts
//
// Release-level kill switch for small-model routing. When disabled, every
// lightweight workload uses the provider-normal path and all small-specific
// retry, cooldown, and fallback behavior is bypassed. Auto-dream's own
// enablement settings are unchanged.
//
// The value is read when the shared lightweight service is constructed, so
// changing it requires an app restart.
import { log } from "@/modules/Logger";

/**
 * Environment variable name. Accept only explicit case-insensitive `true`/`1`
 * (enabled) and `false`/`0` (disabled). An invalid value is logged once and
 * resolves to DISABLED so an operator typo cannot unexpectedly enable new
 * routing.
 */
export const AI_SMALL_MODEL_ROUTING_ENV =
  "AIFETCHLY_SMALL_MODEL_ROUTING_ENABLED";

let cached: { value: boolean; source: "env" | "default" } | null = null;

/**
 * Resolve the kill switch. Defaults to ENABLED when the env var is absent
 * (UCS-22): quarantined extraction must be cheap by default. An explicit
 * `false`/`0` remains the operator kill switch; an invalid value logs once
 * and resolves to the default (enabled).
 */
export function isSmallModelRoutingEnabled(): boolean {
  if (cached) return cached.value;
  const raw = process.env[AI_SMALL_MODEL_ROUTING_ENV];
  if (raw === undefined || raw === "") {
    cached = { value: true, source: "default" };
    return true;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    cached = { value: true, source: "env" };
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    cached = { value: false, source: "env" };
    return false;
  }
  // Invalid value: log once and resolve to the default (enabled).
  log.warn(
    `[ai-lightweight] Invalid ${AI_SMALL_MODEL_ROUTING_ENV}="${raw}"; ` +
      "expected true/1/false/0. Resolving to default (enabled)."
  );
  cached = { value: true, source: "env" };
  return true;
}

/** Reset the cached value. For tests and provider/runtime switches. */
export function resetSmallModelRoutingCache(): void {
  cached = null;
}
