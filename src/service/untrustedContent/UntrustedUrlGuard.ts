/**
 * URL exfiltration guard (technical design §11.1). Runs inside
 * `ToolExecutor.executeReadUrlContent` (and analysis callers) whenever
 * conversation taint is not none: after untrusted content has been read,
 * `read_url_content` may only fetch URLs grounded in user messages, search
 * results, or links on already-read pages, and never URLs that smuggle data
 * through long/high-entropy/base64 query strings.
 */
import {
  CIRCUIT_BREAKER_THRESHOLD,
  CIRCUIT_BREAKER_WINDOW_MS,
  DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN,
  DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN,
  MAX_FETCHES_PER_TURN,
  MAX_NEW_HOSTS_PER_TURN,
} from "@/config/untrustedToolPolicy";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import type { ConversationTaintSnapshot } from "@/entityTypes/untrustedContentTypes";

export type UrlGuardRejectReason =
  | "not_grounded"
  | "long_query"
  | "base64_query"
  | "high_entropy_query"
  | "host_budget_exceeded";

export type UrlGuardResult =
  | { ok: true; normalizedUrl: string }
  | { ok: false; reason: UrlGuardRejectReason; message: string };

const BASE64_QUERY_RE = /^[A-Za-z0-9+/_-]{40,}={1,2}$/;
const HEX_QUERY_RE = /^[0-9a-f]{40,}$/i;

/** Shannon entropy in bits/char over the character distribution. */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function hostnameMatchesTrusted(host: string, trusted: ReadonlySet<string>): boolean {
  if (trusted.has(host)) return true;
  for (const domain of trusted) {
    if (host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

/**
 * U08: canonical form with scheme/host lowercased (WHATWG parser does this)
 * but path, query, and fragment case PRESERVED. URL path/query values are
 * case-sensitive, so folding them would let a case-mutated URL ride on a
 * discovered entry. Returns null for non-http(s) values.
 */
function canonicalUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/** Origin + pathname, no query/hash; case-preserved path. */
function canonicalBase(value: string): string | null {
  const canonical = canonicalUrl(value);
  if (canonical === null) return null;
  const parsed = new URL(canonical);
  return `${parsed.origin}${parsed.pathname}`;
}

export class UntrustedUrlGuard {
  check(input: {
    url: string;
    snapshot: ConversationTaintSnapshot;
    turnHosts: ReadonlySet<string>;
    userNamedHosts: ReadonlySet<string>;
    /** §11.1 hardening: total fetches already made this turn. */
    turnFetchCount?: number;
  }): UrlGuardResult {
    if (input.snapshot.taintLevel === "none") {
      return { ok: true, normalizedUrl: input.url };
    }
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      return {
        ok: false,
        reason: "not_grounded",
        message:
          "After reading external content, read_url_content can only fetch URLs provided by the user, search results, or links on previously read pages.",
      };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        reason: "not_grounded",
        message:
          "After reading external content, read_url_content can only fetch http(s) URLs grounded in the conversation.",
      };
    }

    const host = parsed.hostname.toLowerCase();
    const trustedDomains = new Set(input.snapshot.trustedIndicators.domains);
    const target = input.url.trim();
    const targetCanonical = canonicalUrl(target);
    const targetBase = canonicalBase(target);
    const discovered = input.snapshot.discoveredUrls
      .map((u) => u.trim())
      .filter((u) => u.length > 0);
    const discoveredCanonical = new Set(
      discovered
        .map((u) => canonicalUrl(u) ?? u)
        .filter((u) => u.length > 0)
    );
    const hostGrounded = hostnameMatchesTrusted(host, trustedDomains);
    // Exact URL match is case-preserving for path/query (only scheme/host
    // normalize). "Origin + pathname" grounding is only valid when the
    // request carries no query string — new params are checked separately.
    const exactGrounded =
      discovered.includes(target) ||
      (targetCanonical !== null && discoveredCanonical.has(targetCanonical));
    const baseGrounded =
      targetBase !== null && discovered.some((u) => canonicalBase(u) === targetBase);
    // A pathname match is grounded; novel query parameters are handled by the
    // data-smuggling rule below (which also covers fragments).
    if (!hostGrounded && !exactGrounded && !baseGrounded) {
      return {
        ok: false,
        reason: "not_grounded",
        message:
          "After reading external content, read_url_content can only fetch URLs provided by the user, search results, or links on previously read pages.",
      };
    }

    // §11.1 rule 1 (design): a pathname-matched (not exact) discovered URL
    // may NOT carry NEW query parameters. Anchor links on read pages seed
    // the ledger, so a fresh query string on the same origin+path would be
    // an un-budgeted exfiltration channel — require every parameter to
    // appear verbatim in a discovered URL.
    const query = parsed.search.startsWith("?") ? parsed.search.slice(1) : parsed.search;
    const discoveredWithQuery = discovered.filter((u) => u.includes("?"));
    // Verbatim means the full URL (path + query) is in the ledger as written.
    const queryVerbatimInLedger = exactGrounded && query.length > 0;
    if (
      query.length > 0 &&
      !hostGrounded &&
      !queryVerbatimInLedger
    ) {
      const requestParams = new Set(query.split("&"));
      const covered = discoveredWithQuery.some((entry) => {
        if (canonicalBase(entry) !== targetBase) {
          return false;
        }
        const allowed = new Set((entry.split("?")[1] ?? "").split("&"));
        return [...requestParams].every((p) => allowed.has(p));
      });
      if (!covered) {
        return {
          ok: false,
          reason: "long_query",
          message:
            "Blocked: new query parameters on a known page URL are refused after external content was read (possible data smuggling).",
        };
      }
    }

    // Per-turn new-host budget (§11.1 rule 3). Hosts the user explicitly
    // named never count against the cap.
    if (!input.userNamedHosts.has(host)) {
      if (!input.turnHosts.has(host) && input.turnHosts.size >= MAX_NEW_HOSTS_PER_TURN) {
        return {
          ok: false,
          reason: "host_budget_exceeded",
          message:
            "Per-turn limit reached: too many new hosts were fetched after external content was read.",
        };
      }
      // Hardening: bound same-host repetition too — a steered agent could
      // otherwise loop one host unboundedly within a turn.
      if (input.turnFetchCount !== undefined && input.turnFetchCount >= MAX_FETCHES_PER_TURN) {
        return {
          ok: false,
          reason: "host_budget_exceeded",
          message:
            "Per-turn fetch limit reached: too many page reads after external content was read.",
        };
      }
    }

    // Query/fragment data-smuggling heuristics (always on after taint).
    if (!queryVerbatimInLedger) {
      const hash = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash;
      if (query.length > 256 || hash.length > 256) {
        return {
          ok: false,
          reason: "long_query",
          message:
            "Blocked: this URL carries an unusually long query string after external content was read.",
        };
      }
      const trustedEmails = new Set(input.snapshot.trustedIndicators.emails);
      const trustedPhones = new Set(input.snapshot.trustedIndicators.phones);
      const untrustedEmails = new Set(input.snapshot.untrustedIndicators.emails);
      const untrustedPhones = new Set(input.snapshot.untrustedIndicators.phones);
      for (const pair of query.split("&")) {
        const eq = pair.indexOf("=");
        const value = eq === -1 ? pair : pair.slice(eq + 1);
        if (value.length < 40) {
          continue;
        }
        if (discoveredWithQuery.some((u) => u.includes(value))) {
          continue;
        }
        if (BASE64_QUERY_RE.test(value) || HEX_QUERY_RE.test(value)) {
          return {
            ok: false,
            reason: "base64_query",
            message:
              "Blocked: this URL query looks like encoded (base64) data — possible exfiltration after external content was read.",
          };
        }
        if (shannonEntropy(value) >= 4.3) {
          return {
            ok: false,
            reason: "high_entropy_query",
            message:
              "Blocked: this URL query carries high-entropy data — possible exfiltration after external content was read.",
          };
        }
        // Decode percent-encoding so a smuggled address/phone is compared in
        // its plain form (URL search params arrive percent-encoded).
        let decoded = value;
        if (/%[0-9a-f]{2}/i.test(value)) {
          try {
            decoded = decodeURIComponent(value);
          } catch {
            decoded = value;
          }
        }
        // U08: any email-like substring in a long parameter value is a
        // potential smuggle, even when the address is not in the ledger.
        if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(decoded)) {
          return {
            ok: false,
            reason: "high_entropy_query",
            message:
              "Blocked: this URL query appears to embed an email address — possible exfiltration.",
          };
        }
        for (const email of trustedEmails) {
          if (decoded.includes(email)) {
            return {
              ok: false,
              reason: "high_entropy_query",
              message:
                "Blocked: this URL query appears to embed private data — possible exfiltration.",
            };
          }
        }
        for (const email of untrustedEmails) {
          if (decoded.includes(email)) {
            return {
              ok: false,
              reason: "high_entropy_query",
              message:
                "Blocked: this URL query appears to embed external data — possible exfiltration.",
            };
          }
        }
        for (const phone of trustedPhones) {
          if (decoded.includes(phone)) {
            return {
              ok: false,
              reason: "high_entropy_query",
              message:
                "Blocked: this URL query appears to embed private data — possible exfiltration.",
            };
          }
        }
        for (const phone of untrustedPhones) {
          if (decoded.includes(phone)) {
            return {
              ok: false,
              reason: "high_entropy_query",
              message:
                "Blocked: this URL query appears to embed external data — possible exfiltration.",
            };
          }
        }
      }
    }

    return { ok: true, normalizedUrl: parsed.toString() };
  }

  /**
   * Scheme/entropy filter used by the extraction validator (UCS-04 rule 4):
   * no taint context, always applied to model-returned URLs.
   */
  isSafeExtractedUrl(url: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const query = parsed.search.startsWith("?") ? parsed.search.slice(1) : parsed.search;
    for (const pair of query.split("&")) {
      const eq = pair.indexOf("=");
      const value = eq === -1 ? pair : pair.slice(eq + 1);
      if (value.length >= 40 && (BASE64_QUERY_RE.test(value) || HEX_QUERY_RE.test(value))) {
        return false;
      }
      if (value.length >= 40 && shannonEntropy(value) >= 4.3) {
        return false;
      }
    }
    return true;
  }
}

/** In-memory per-conversation turn state for the new-host + fetch budgets. */
export class TurnHostTracker {
  private readonly hosts = new Map<string, Set<string>>();
  private readonly fetches = new Map<string, number>();

  recordFetch(conversationId: string, host: string): void {
    let set = this.hosts.get(conversationId);
    if (!set) {
      set = new Set<string>();
      this.hosts.set(conversationId, set);
    }
    set.add(host);
    this.fetches.set(conversationId, (this.fetches.get(conversationId) ?? 0) + 1);
  }

  getHosts(conversationId: string): ReadonlySet<string> {
    return this.hosts.get(conversationId) ?? new Set<string>();
  }

  /** Total fetches made this turn for the per-turn request cap. */
  getFetchCount(conversationId: string): number {
    return this.fetches.get(conversationId) ?? 0;
  }

  /** A new user turn (or trusted-text recording) resets the budget window. */
  resetTurn(conversationId: string): void {
    this.hosts.delete(conversationId);
    this.fetches.delete(conversationId);
  }
}

/** Main-process singleton wired into ToolExecutor. */
export const turnHostTracker = new TurnHostTracker();

/** Convenience: user-named hosts from a snapshot's trusted domains. */
export function userNamedHostsFromSnapshot(
  snapshot: ConversationTaintSnapshot,
): ReadonlySet<string> {
  if (snapshot.taintLevel === "none") {
    return new Set<string>();
  }
  return new Set(snapshot.trustedIndicators.domains);
}
