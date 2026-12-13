/**
 * Cross-cutting types for the untrusted-content-safety feature (PRD:
 * docs/prd/untrusted-content-safety-prd.md). Single home for every type
 * shared between the taint ledger, action gate, provenance engine,
 * quarantined reader, scheduled-loop opt-in and UI contracts.
 * Zero `any`: every structure is fully typed.
 */

export type ConversationTaintLevel = "none" | "low" | "high";

export const INJECTION_CATEGORIES = [
  "none",
  "instruction_override",
  "tool_request",
  "data_exfiltration",
  "contact_redirect",
  "other",
] as const;

export type InjectionCategory = (typeof INJECTION_CATEGORIES)[number];

export type UntrustedSourceKind =
  | "web_page"
  | "web_extract"
  | "web_contacts"
  | "search_results"
  | "email_message"
  | "attachment"
  | "knowledge_document"
  | "browser_observation"
  | "mcp_tool";

/** Fixed metadata block attached to every untrusted-source tool result (UCS-10). */
export interface UntrustedContentEnvelopeMeta {
  readonly content_trust: "untrusted_external";
  readonly source_kind: UntrustedSourceKind;
  /** Hostname, sender domain, or MCP server name. Never a full URL or page text. */
  readonly source_origin: string;
  readonly taint_level: "low" | "high";
  readonly injection_detected: boolean;
  readonly injection_category?: InjectionCategory;
  readonly notice: string;
}

/** One untrusted-source event, bounded to the 50 most recent per conversation. */
export interface TaintSourceRecord {
  readonly toolName: string;
  readonly sourceKind: UntrustedSourceKind;
  readonly origin: string;
  readonly level: "low" | "high";
  readonly injectionDetected: boolean;
  readonly injectionCategory?: InjectionCategory;
  readonly recordedAt: string;
  /** U04: capped indicators seen in THIS source, for finding attribution. */
  readonly indicators?: TaintIndicators;
}

/** Normalized indicators extracted from tool output or trusted text. */
export interface TaintIndicators {
  emails: string[];
  domains: string[];
  urls: string[];
  phones: string[];
  /** Absolute filesystem paths introduced by untrusted output (§10.1). */
  paths: string[];
}

export function emptyTaintIndicators(): TaintIndicators {
  return { emails: [], domains: [], urls: [], phones: [], paths: [] };
}

/** Immutable read model of `ai_chat_taint_ledger` for one conversation. */
export interface ConversationTaintSnapshot {
  readonly taintLevel: ConversationTaintLevel;
  readonly sourceCount: number;
  readonly injectionWarningCount: number;
  readonly sources: readonly TaintSourceRecord[];
  readonly untrustedIndicators: TaintIndicators;
  readonly trustedIndicators: TaintIndicators;
  readonly discoveredUrls: readonly string[];
}

/** Audit vocabulary for post-taint sink decisions (UCS-17d, UCS-24). */
export type TaintSinkDecisionKind =
  | "allowed_normal"
  | "allowed_opt_in"
  | "prompted_interactive"
  | "executed_after_prompt"
  | "denied_interactive"
  | "paused_scheduled"
  | "blocked_provenance"
  | "blocked_escalation"
  | "blocked_cap";

export interface ProvenanceFinding {
  /** Dotted path into the tool arguments, e.g. "recipients[0]". */
  readonly argPath: string;
  readonly kind: "email" | "url" | "domain" | "phone" | "path";
  readonly value: string;
  /** Matching untrusted hostnames that surfaced this value. */
  readonly sourceOrigins: readonly string[];
}

export interface ProvenanceCheckResult {
  readonly hasUntrustedOriginArgs: boolean;
  readonly findings: readonly ProvenanceFinding[];
}

/** Typed opt-in persisted on ai_message_task (UCS-16). Written only by UI flows. */
export interface UntrustedSinkOptInRecord {
  readonly version: 1;
  readonly confirmedAt: string;
  readonly confirmedPhrase: string;
  readonly sinkTools: readonly string[];
  readonly sourceTools: readonly string[];
  readonly bindingHash: string;
}

/** Per-run safety summary appended to scheduled run results (UCS-18). */
export interface SafetyDigest {
  readonly sourcesRead: number;
  readonly sourceOrigins: readonly string[];
  readonly injectionWarnings: number;
  readonly injectionCategories: readonly string[];
  readonly sinksExecuted: {
    readonly emailActions: number;
    readonly fileWrites: number;
    readonly other: number;
  };
  readonly sinksBlocked: readonly { toolName: string; reason: string }[];
  readonly sinksPaused: readonly { toolName: string; reason: string }[];
}

/** Approval-card payload for taint-escalated confirmations (UCS-14). */
export interface TaintPermissionPreview {
  readonly taintLevel: "low" | "high";
  readonly sourceCount: number;
  readonly sourceOrigins: readonly string[];
  readonly untrustedArgs: readonly {
    argPath: string;
    kind: string;
    value: string;
    sourceOrigins: readonly string[];
  }[];
  /**
   * U15: the COMPLETE sanitized argument set for this exact pending call
   * (bounded + secret-redacted). `untrusted` marks rows whose path has a
   * provenance finding, so every approval surface can show the whole
   * request with per-value highlights.
   */
  readonly argsPreview: readonly {
    argPath: string;
    value: string;
    untrusted?: boolean;
  }[];
  readonly reason: string;
}

/**
 * Structured extraction returned by the quarantined small-model reader.
 * Free text is capped and never contains verbatim page quotes (UCS-03/05).
 */
export interface WebExtractionResult {
  answer_found: boolean;
  answer: string;
  facts: string[];
  emails: string[];
  phones: string[];
  urls: string[];
  entities: {
    name: string;
    type: "company" | "person" | "product" | "location" | "other";
  }[];
  injection_detected: boolean;
  injection_category: InjectionCategory;
  confidence: "low" | "medium" | "high";
}

export interface WebExtractionValidationStats {
  droppedEmails: number;
  droppedPhones: number;
  droppedUrls: number;
  redactedFields: number;
  verbatimDrops: number;
}
