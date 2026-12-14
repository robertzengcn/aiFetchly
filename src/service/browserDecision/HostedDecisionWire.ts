import { z } from "zod";
import type {
  BrowserDecisionInput,
  BrowserDecisionResult,
} from "@/entityTypes/browserDecisionTypes";

const operation = z.enum([
  "CLICK", "FILL", "SELECT", "SCROLL_UP", "SCROLL_DOWN", "WAIT", "DONE", "ESCALATE",
]);
type HostedOperation = z.infer<typeof operation>;
type TargetOperation = "CLICK" | "FILL" | "SELECT";

interface HostedCandidate {
  id: string;
  role: string;
  name: string;
  allowed_operations: TargetOperation[];
  disabled: boolean;
  checked?: boolean;
  selected?: boolean;
  expanded?: boolean;
  options: Array<{ id: string; label: string }>;
}

interface HostedDecisionRequest {
  schema_version: 1;
  request_id: string;
  task_id: string;
  step_id: number;
  workload: "browser_action";
  model: "auto";
  goal: string;
  subgoal: string;
  language_hint?: string;
  constraints: readonly string[];
  observation: {
    id: string;
    page_revision: number;
    captured_at: string;
    url: string;
    title: string;
    state: NonNullable<BrowserDecisionInput["observation_state"]>;
    text_excerpt: string;
    coverage: "partial";
    candidates: HostedCandidate[];
  };
  allowed_operations: HostedOperation[];
  recent_actions: Array<{
    operation: HostedOperation;
    target_id: string | null;
    outcome: "changed" | "failed" | "unknown";
  }>;
  routing: { allow_fallback: true; max_upstream_attempts: 2 };
  budget: { deadline_ms: number };
}

const targetOperations = new Set(["CLICK", "FILL", "SELECT"]);
const outcomes = { executed: "changed", failed: "failed", effect_unknown: "unknown" } as const;
const proposal = z.object({
  operation,
  target_id: z.string().nullable(),
  option_id: z.string().nullable(),
});
const confidence = z.number().min(0).max(1).nullable();
const response = z.object({
  status: z.enum(["decided", "needs_more_observation", "llm_required", "input_budget_exceeded", "unavailable"]),
  reason_code: z.string().min(1).max(64),
  decision: proposal.nullable(),
  uncertainty: z.object({
    source: z.string(),
    operation_confidence: confidence,
    target_confidence: confidence,
    policy_passed: z.boolean(),
  }).nullable().optional(),
  selection: z.object({ calibration_id: z.string().nullable() }).nullable().optional(),
});

function isOffered(
  action: z.infer<typeof proposal>,
  request: HostedDecisionRequest,
): boolean {
  if (!request.allowed_operations.includes(action.operation)) return false;
  if (action.operation !== "SELECT" && action.option_id !== null) return false;
  if (!targetOperations.has(action.operation)) return action.target_id === null;

  const target = request.observation.candidates.find(({ id }) => id === action.target_id);
  if (!target?.allowed_operations.some((op) => op === action.operation)) return false;
  return action.operation !== "SELECT" || target.options.some(({ id }) => id === action.option_id);
}

const nonDecisionStatus = {
  unavailable: "provider_error",
  input_budget_exceeded: "input_budget_exceeded",
  llm_required: "llm_required",
  needs_more_observation: "llm_required",
} as const;

const NON_LATIN_SCRIPT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x4e00, 0x9fff], // CJK
  [0x3040, 0x30ff], // Hiragana / Katakana
  [0xac00, 0xd7af], // Hangul
  [0x0400, 0x04ff], // Cyrillic
  [0x0600, 0x06ff], // Arabic
  [0x0900, 0x097f], // Devanagari
  [0x0370, 0x03ff], // Greek
  [0x0590, 0x05ff], // Hebrew
  [0x0e00, 0x0e7e], // Thai
];
const LATIN_LETTER_RE = /[A-Za-z]/;

function hasNonLatinScript(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    for (const [low, high] of NON_LATIN_SCRIPT_RANGES) {
      if (code >= low && code <= high) {
        return true;
      }
    }
  }
  return false;
}

function normalizeLanguageHint(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return undefined;
  const lower = cleaned.toLowerCase();
  if (lower === "pt-br") return "pt-BR";
  const primary = lower.split("-")[0];
  if (!primary || !/^[a-z]{2,3}$/.test(primary)) return undefined;
  return primary;
}

function resolveHostedLanguageHint(
  input: BrowserDecisionInput,
  stateExcerpt: string,
): string | undefined {
  const explicit = normalizeLanguageHint(input.language_hint);
  if (explicit) return explicit;
  const texts = [
    input.goal,
    input.subgoal ?? "",
    input.title,
    stateExcerpt,
    ...input.constraints,
    ...input.candidates.map((c) => c.name),
  ];
  for (const text of texts) {
    if (hasNonLatinScript(text)) {
      return undefined;
    }
  }
  for (const text of texts) {
    if (LATIN_LETTER_RE.test(text)) {
      return "en";
    }
  }
  return undefined;
}

export function hostedDecisionRequest(input: BrowserDecisionInput): HostedDecisionRequest {
  const allowedOperations = operation.options.filter((op) => input.allowed_operations.includes(op));
  let remainingOptions = 120;
  const candidates = input.candidates.flatMap((candidate) => {
    const options = (candidate.option_ids ?? []).slice(0, Math.min(remainingOptions, 50))
      .map((id, index) => ({ id, label: candidate.option_labels?.[index]?.trim() || id }));
    const operations = allowedOperations.filter((op): op is TargetOperation =>
      targetOperations.has(op) &&
      candidate.allowed_operations.includes(op) &&
      (op !== "SELECT" || options.length > 0),
    );
    if (!candidate.disabled && operations.length === 0) return [];
    remainingOptions -= options.length;
    return [{
      id: candidate.candidate_id,
      role: candidate.role,
      name: candidate.name.trim() || candidate.role,
      allowed_operations: candidate.disabled ? [] : operations,
      disabled: candidate.disabled ?? false,
      ...(candidate.checked !== undefined ? { checked: candidate.checked } : {}),
      ...(candidate.selected !== undefined ? { selected: candidate.selected } : {}),
      ...(candidate.expanded !== undefined ? { expanded: candidate.expanded } : {}),
      options,
    }];
  });
  const stateExcerpt = [
    input.visible_text ?? "",
    ...(input.completion_criteria ?? []),
  ].filter(Boolean).join("\n");
  const languageHint = resolveHostedLanguageHint(input, stateExcerpt);
  return {
    schema_version: input.schema_version,
    request_id: input.request_id,
    task_id: input.task_id,
    step_id: Number(/^step_(\d+)$/.exec(input.step_id)?.[1] ?? 0) + 1,
    workload: "browser_action",
    model: "auto",
    goal: input.goal,
    subgoal: input.subgoal?.trim() || input.goal.slice(0, 1000),
    ...(languageHint ? { language_hint: languageHint } : {}),
    constraints: input.constraints,
    observation: {
      id: input.observation_id,
      page_revision: input.page_revision,
      captured_at: input.captured_at ?? new Date().toISOString(),
      url: input.url,
      title: input.title.slice(0, 300),
      state: input.observation_state ?? "ready",
      text_excerpt: stateExcerpt.slice(0, 12_000),
      coverage: "partial",
      candidates,
    },
    allowed_operations: allowedOperations,
    recent_actions: input.recent_actions.flatMap((action) => {
      const op = operation.safeParse(action.operation);
      if (!op.success || (targetOperations.has(op.data) && !action.target_id)) return [];
      return [{
        operation: op.data,
        target_id: action.target_id ?? null,
        outcome: outcomes[action.outcome],
      }];
    }),
    routing: { allow_fallback: true, max_upstream_attempts: 2 },
    budget: { deadline_ms: Math.min(10_000, Math.max(100, input.deadline_ms)) },
  };
}

export function readHostedDecision(
  raw: unknown,
  request: HostedDecisionRequest,
): BrowserDecisionResult {
  const invalid = { status: "provider_error", reason_code: "invalid_hosted_decision" } as const;
  if (typeof raw !== "object" || raw === null) return invalid;
  const echo = raw as Record<string, unknown>;
  if (
    echo.schema_version !== request.schema_version ||
    echo.request_id !== request.request_id ||
    echo.task_id !== request.task_id ||
    echo.step_id !== request.step_id ||
    echo.observation_id !== request.observation.id ||
    echo.page_revision !== request.observation.page_revision
  ) return { status: "provider_error", reason_code: "correlation_mismatch" };

  const parsed = response.safeParse(raw);
  if (!parsed.success) return invalid;
  const result = parsed.data;
  if (result.status !== "decided") {
    if (result.decision !== null) return invalid;
    return { status: nonDecisionStatus[result.status], reason_code: result.reason_code };
  }
  const action = result.decision;
  if (!action || !isOffered(action, request)) return invalid;

  const measured = result.uncertainty;
  const calibrated = measured?.source === "native_distribution" && measured.policy_passed;
  return {
    status: "decided",
    action: { ...action, text: null, key: null, url: null },
    uncertainty: calibrated ? {
      source: "native_distribution",
      confidence: measured.target_confidence ?? measured.operation_confidence,
      calibration_version: result.selection?.calibration_id ?? null,
    } : { source: "unavailable", confidence: null },
  };
}
