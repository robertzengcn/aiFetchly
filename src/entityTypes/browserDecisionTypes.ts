/**
 * Browser decision acceleration — shared domain types (technical design §8–§10).
 *
 * The runner uses these types across providers. The hosted adapter translates
 * the runner's broader action set to the AI server's decision contract v1.
 *
 * A decision is a PROPOSAL. The desktop owns execution authority (PRD D-01):
 * provider output can never become a selector, handle, coordinate, or script.
 */

/** Widened decision operation set (PRD D-FR-16). */
export type BrowserDecisionOperation =
  | "CLICK"
  | "FILL"
  | "SELECT"
  | "PRESS_KEY"
  | "NAVIGATE"
  | "GO_BACK"
  | "HOVER"
  | "SCROLL_UP"
  | "SCROLL_DOWN"
  | "WAIT"
  | "EXTRACT"
  | "SIGN_IN"
  | "DONE"
  | "ESCALATE";

/** Bounded key set for PRESS_KEY (PRD D-FR-16). */
export const BROWSER_DECISION_PRESS_KEYS = [
  "Enter",
  "Escape",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
] as const;
export type BrowserDecisionPressKey = (typeof BROWSER_DECISION_PRESS_KEYS)[number];

/** Operations that require a target candidate selected from the observation. */
export const TARGETED_BROWSER_DECISION_OPERATIONS: readonly BrowserDecisionOperation[] = [
  "CLICK",
  "FILL",
  "SELECT",
  "HOVER",
  "EXTRACT",
];

/** Operations offered to the decision model for a given observation. */
export interface BrowserDecisionCandidate {
  /** Request-scoped opaque candidate id (never a selector or handle). */
  readonly candidate_id: string;
  readonly role: string;
  readonly name: string;
  /** Operations the candidate supports on the observed page. */
  readonly allowed_operations: readonly BrowserDecisionOperation[];
  readonly disabled?: boolean;
  readonly checked?: boolean;
  readonly selected?: boolean;
  readonly expanded?: boolean;
  /** Native option ids for listbox/select controls (bounded). */
  readonly option_ids?: readonly string[];
  readonly option_labels?: readonly string[];
}

/** Sanitized decision request built from the current observation. */
export interface BrowserDecisionInput {
  readonly schema_version: 1;
  readonly request_id: string;
  readonly task_id: string;
  readonly step_id: string;
  readonly observation_id: string;
  readonly page_revision: number;
  readonly goal: string;
  readonly subgoal?: string | null;
  readonly constraints: readonly string[];
  /** P1/D-FR-24: the completion criteria ride to the model so DONE is
   * an informed decision, not a guess. */
  readonly completion_criteria?: readonly string[];
  readonly url: string;
  readonly title: string;
  readonly language_hint?: string | null;
  readonly captured_at?: string;
  readonly visible_text?: string;
  readonly observation_state?: "ready" | "loading" | "dialog" | "handoff";
  readonly candidates: readonly BrowserDecisionCandidate[];
  readonly recent_actions: readonly BrowserRecentAction[];
  /** Operations the caller permits for this decision round. */
  readonly allowed_operations: readonly BrowserDecisionOperation[];
  readonly deadline_ms: number;
}

/** One previously executed action, summarized for decision context. */
export interface BrowserRecentAction {
  readonly operation: BrowserDecisionOperation;
  readonly target_id?: string | null;
  readonly target_descriptor?: string | null;
  readonly outcome: "executed" | "failed" | "effect_unknown";
  readonly error_code?: string | null;
}

/**
 * Semantic statuses of the decision contract v1. Chat adapters normalize a
 * model's ESCALATE to `llm_required`; never to `decided`.
 */
export type BrowserDecisionStatus =
  | "decided"
  | "llm_required"
  | "invalid_input"
  | "input_budget_exceeded"
  | "provider_error";

/** Where an uncertainty figure came from. Chat decisions have none. */
export type BrowserDecisionUncertaintySource =
  | "native_distribution"
  | "unavailable";

export interface BrowserDecisionUncertainty {
  readonly source: BrowserDecisionUncertaintySource;
  /** Calibrated only when source is native_distribution; null otherwise. */
  readonly confidence: number | null;
  readonly calibration_version?: string | null;
}

/** A concrete proposed action produced by a decision. */
export interface BrowserProposedAction {
  readonly operation: BrowserDecisionOperation;
  /** candidate_id from the input; required for targeted operations. */
  readonly target_id: string | null;
  /** option_id required for SELECT; must be an observed option. */
  readonly option_id: string | null;
  /** Required for PRESS_KEY; must be in the bounded key set. */
  readonly key: BrowserDecisionPressKey | null;
  /** Required for NAVIGATE: observed link candidate or plan URL (same-site). */
  readonly url: string | null;
  /**
   * Text to type for FILL, validated and bounded (<=2000 chars) by the
   * adapters; the runner refuses an empty/missing text rather than typing
   * an uncontrolled value.
   */
  readonly text: string | null;
}

export interface BrowserDecisionDecided {
  readonly status: "decided";
  readonly action: BrowserProposedAction;
  readonly uncertainty: BrowserDecisionUncertainty;
  /** N01/D-AC-08: provider-reported token usage for THIS decision. */
  readonly usage_total_tokens?: number;
}

export interface BrowserDecisionLlmRequired {
  readonly status: "llm_required";
  readonly reason_code: string;
}

export interface BrowserDecisionInvalidInput {
  readonly status: "invalid_input";
  readonly reason_code: string;
}

export interface BrowserDecisionBudgetExceeded {
  readonly status: "input_budget_exceeded";
  readonly reason_code: string;
}

export interface BrowserDecisionProviderError {
  readonly status: "provider_error";
  readonly reason_code: string;
}

export type BrowserDecisionResult =
  | BrowserDecisionDecided
  | BrowserDecisionLlmRequired
  | BrowserDecisionInvalidInput
  | BrowserDecisionBudgetExceeded
  | BrowserDecisionProviderError;

/** The shared adapter interface every decision route implements. */
export interface BrowserDecisionClient {
  getCapabilities(signal: AbortSignal): Promise<BrowserDecisionCapabilities>;
  decide(
    input: BrowserDecisionInput,
    signal: AbortSignal
  ): Promise<BrowserDecisionResult>;
}

/** Advertised capabilities of a decision route (advisory only). */
export interface BrowserDecisionCapabilities {
  /**
   * N01/D-AC-11: whether the route actually ADVERTISED a decision
   * contract (e.g. the hosted decision-models endpoint exists). False
   * means honest unavailability — no runner run is started.
   */
  readonly advertised: boolean;
  /**
   * R01/D-FR-16: TRUE only when the route actually REPORTED its
   * operations list (an explicit empty then means "nothing offered").
   * A route that does not report operations (the user's own chat
   * endpoint, a failed probe) leaves the wide legacy fallback standing.
   */
  readonly operationsReported: boolean;
  readonly operations: readonly BrowserDecisionOperation[];
  readonly supportsStructuredJsonSchema: boolean;
  readonly supportsForcedToolDecision: boolean;
  readonly supportsJsonObject: boolean;
  readonly nativeDecision: boolean;
  readonly maxCandidates: number;
  readonly deadlineDefaultMs: number;
  readonly deadlineHardMs: number;
  readonly cacheable: boolean;
}

/** Correlation record kept with every decision attempt. */
export interface BrowserDecisionAttempt {
  readonly request_id: string;
  readonly task_id: string;
  readonly step_id: string;
  readonly observation_id: string;
  readonly page_revision: number;
  readonly route: BrowserDecisionRouteKind;
  readonly model: string | null;
  readonly started_at_epoch_ms: number;
  readonly duration_ms: number | null;
  readonly usage_tokens: number | null;
  readonly cost_known: boolean;
}
export type BrowserDecisionRouteKind = "hosted" | "native" | "chat";
