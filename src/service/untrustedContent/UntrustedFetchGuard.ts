/**
 * Shared pre-fetch provenance decision for designated fetch entry points
 * (technical design §11.1, UCS-19). Used by `ToolExecutor.executeReadUrlContent`
 * and `WebsiteAnalysisService` so every model-initiated navigation runs the
 * SAME post-taint check before `UrlGuard.validateWithDns` touches DNS.
 *
 * Fail-closed on a ledger read failure: if provenance cannot be verified the
 * navigation is refused. (Sink tools fail closed through their own gate; reads
 * must not silently skip the provenance check when the ledger is unreadable.)
 */
import { AIChatTaintModule } from "@/modules/AIChatTaintModule";
import {
  UntrustedUrlGuard,
  userNamedHostsFromSnapshot,
  turnHostTracker,
  type UrlGuardRejectReason,
} from "@/service/untrustedContent/UntrustedUrlGuard";

export interface FetchProvenanceDecision {
  readonly ok: boolean;
  readonly reason?: UrlGuardRejectReason;
  readonly message?: string;
  /** True when the decision was a fail-closed ledger read failure. */
  readonly ledgerUnavailable?: boolean;
  readonly normalizedUrl?: string;
}

const LEDGER_UNAVAILABLE_MESSAGE =
  "Blocked: URL provenance could not be verified because the conversation safety state is unavailable.";

/**
 * Evaluate the post-taint URL allowlist, query-smuggling heuristics, and
 * per-turn host budget for a model-requested navigation.
 *
 * Without a conversation id there is no taint context (background/queue
 * callers), so the check passes through — those paths never carry chat taint.
 */
export async function evaluateFetchProvenance(input: {
  url: string;
  conversationId?: string;
  /** U16: audit attribution for blocked navigations. */
  toolName?: string;
  toolCallId?: string;
}): Promise<FetchProvenanceDecision> {
  if (!input.conversationId) {
    return { ok: true, normalizedUrl: input.url };
  }

  let snapshot;
  try {
    snapshot = await new AIChatTaintModule().getSnapshot(input.conversationId);
  } catch {
    await auditUrlGuardBlock({
      conversationId: input.conversationId,
      toolName: input.toolName,
      toolCallId: input.toolCallId,
      reason: "ledger_unavailable",
      taintLevel: "high",
      sourceOrigins: [],
    });
    return {
      ok: false,
      reason: "not_grounded",
      ledgerUnavailable: true,
      message: LEDGER_UNAVAILABLE_MESSAGE,
    };
  }

  const decision = new UntrustedUrlGuard().check({
    url: input.url,
    snapshot,
    turnHosts: turnHostTracker.getHosts(input.conversationId),
    userNamedHosts: userNamedHostsFromSnapshot(snapshot),
    turnFetchCount: turnHostTracker.getFetchCount(input.conversationId),
  });
  if (!decision.ok) {
    await auditUrlGuardBlock({
      conversationId: input.conversationId,
      toolName: input.toolName,
      toolCallId: input.toolCallId,
      reason: decision.reason ?? "not_grounded",
      taintLevel: snapshot.taintLevel,
      sourceOrigins: [...new Set(snapshot.sources.map((s) => s.origin))],
    });
  }
  return decision.ok
    ? { ok: true, normalizedUrl: decision.normalizedUrl }
    : { ok: false, reason: decision.reason, message: decision.message };
}

/**
 * U16: URL-guard blocks join the same audit vocabulary as sink decisions
 * (blocked_provenance + url_guard flag). Hosts/flags only — never URLs
 * with queries or page content. Best-effort: never fails the fetch path.
 */
async function auditUrlGuardBlock(input: {
  conversationId: string;
  toolName?: string;
  toolCallId?: string;
  reason: string;
  taintLevel: "none" | "low" | "high";
  sourceOrigins: readonly string[];
}): Promise<void> {
  try {
    await new AIChatTaintModule().recordSinkAudit({
      conversationId: input.conversationId,
      taskRunId: null,
      toolCallId: input.toolCallId ?? null,
      toolName: input.toolName ?? "url_fetch",
      taintLevel: input.taintLevel,
      decision: "blocked_provenance",
      sourceOrigins: input.sourceOrigins,
      provenanceFlags: [`url_guard:${input.reason}`],
    });
  } catch {
    // Audit must never fail the fetch path.
  }
}

const REDIRECT_BLOCKED_MESSAGE =
  "Blocked: the page redirected to a different site that is not grounded in this conversation (possible redirect-based exfiltration).";

/**
 * U08 redirect policy: a redirect may not silently move a vetted navigation to
 * an unrelated site. The landing URL is acceptable when it is same-origin with
 * the requested URL (canonical/`http→https` redirects), on a trusted (user-
 * named) host, or itself present in the discovered-URL allowlist. Cross-site
 * redirects to an ungrounded host are refused after taint.
 */
export async function checkRedirectProvenance(input: {
  requestedUrl: string;
  finalUrl: string;
  conversationId?: string;
  /** U16: audit attribution for blocked redirects. */
  toolName?: string;
  toolCallId?: string;
}): Promise<FetchProvenanceDecision> {
  if (!input.conversationId) {
    return { ok: true, normalizedUrl: input.finalUrl };
  }
  let requested: URL;
  let final: URL;
  try {
    requested = new URL(input.requestedUrl);
    final = new URL(input.finalUrl);
  } catch {
    return { ok: true, normalizedUrl: input.finalUrl };
  }
  if (
    (final.protocol !== "http:" && final.protocol !== "https:") ||
    requested.hostname.toLowerCase() === final.hostname.toLowerCase()
  ) {
    return { ok: true, normalizedUrl: final.href };
  }

  let snapshot;
  try {
    snapshot = await new AIChatTaintModule().getSnapshot(input.conversationId);
  } catch {
    await auditUrlGuardBlock({
      conversationId: input.conversationId,
      toolName: input.toolName,
      toolCallId: input.toolCallId,
      reason: "redirect_ledger_unavailable",
      taintLevel: "high",
      sourceOrigins: [],
    });
    return {
      ok: false,
      reason: "not_grounded",
      ledgerUnavailable: true,
      message: LEDGER_UNAVAILABLE_MESSAGE,
    };
  }
  if (snapshot.taintLevel === "none") {
    return { ok: true, normalizedUrl: final.href };
  }
  const finalHost = final.hostname.toLowerCase();
  if (hostnameTrusted(finalHost, snapshot.trustedIndicators.domains)) {
    return { ok: true, normalizedUrl: final.href };
  }
  const grounded = snapshot.discoveredUrls.some((entry) => {
    try {
      return new URL(entry).href === final.href;
    } catch {
      return false;
    }
  });
  if (grounded) {
    return { ok: true, normalizedUrl: final.href };
  }
  await auditUrlGuardBlock({
    conversationId: input.conversationId,
    toolName: input.toolName,
    toolCallId: input.toolCallId,
    reason: "redirect_not_grounded",
    taintLevel: snapshot.taintLevel,
    sourceOrigins: [...new Set(snapshot.sources.map((s) => s.origin))],
  });
  return {
    ok: false,
    reason: "not_grounded",
    message: REDIRECT_BLOCKED_MESSAGE,
  };
}

function hostnameTrusted(host: string, trusted: readonly string[]): boolean {
  if (trusted.includes(host)) return true;
  return trusted.some((domain) => host.endsWith(`.${domain}`));
}
