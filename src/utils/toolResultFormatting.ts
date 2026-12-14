/**
 * Pure formatting and summary-extraction helpers for AI tool results.
 *
 * Page-inspection tools such as `browser_evaluate_script` serialize returned
 * values once in the worker and can receive an inner JSON-encoded string from
 * the evaluated page script, producing double-escaped `resultSummary` strings
 * alongside model-targeted safety metadata (`contentNotice`). These helpers
 * decode encoded values safely and separate safety notices from error signals
 * for both backend DTO builders and renderer components.
 */

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function pickNonEmptyText(
  record: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  if (!record) return undefined;
  const raw = record[key];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function tryParseJsonStructure(raw: string): {
  parsed: boolean;
  value: unknown;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { parsed: false, value: raw };
  const lead = trimmed[0];
  if (lead !== '"' && lead !== "{" && lead !== "[") {
    return { parsed: false, value: raw };
  }
  try {
    return { parsed: true, value: JSON.parse(trimmed) as unknown };
  } catch {
    return { parsed: false, value: raw };
  }
}

/**
 * Unwrap up to two layers of JSON encoding from a string payload (for example
 * `'"{\\"ok\\":true}"'` -> `{ ok: true }`, or `'"[redacted]"'` -> `'[redacted]'`).
 * Non-JSON text passes through unchanged.
 */
export function unwrapJsonEncodedValue(value: unknown): unknown {
  let current: unknown = value;
  for (let depth = 0; depth < 2; depth += 1) {
    if (typeof current !== "string") break;
    const attempt = tryParseJsonStructure(current);
    if (!attempt.parsed) break;
    current = attempt.value;
  }
  return current;
}

/**
 * Normalize a summary or `resultSummary` value into a single clean string
 * without double-escaped JSON quotes. Returns `undefined` when empty/null.
 */
export function formatToolSummaryValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const unwrapped = unwrapJsonEncodedValue(value);
  if (unwrapped === null || unwrapped === undefined) return undefined;
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof unwrapped === "number" || typeof unwrapped === "boolean") {
    return String(unwrapped);
  }
  try {
    return JSON.stringify(unwrapped);
  } catch {
    return undefined;
  }
}

/** True when a notice marks external web data for prompt-injection defense. */
export function isUntrustedPageContentNotice(value: unknown): boolean {
  return (
    typeof value === "string" && value.includes("untrusted_page_content")
  );
}

/** Read a non-empty `contentNotice` from a tool result or its nested `result`. */
export function extractContentNotice(
  toolResult: Record<string, unknown> | null | undefined
): string | null {
  if (!toolResult) return null;
  const direct = pickNonEmptyText(toolResult, "contentNotice");
  if (direct) return direct;
  const nested = pickNonEmptyText(
    asPlainRecord(toolResult.result),
    "contentNotice"
  );
  return nested ?? null;
}

/**
 * Extract the best human-readable summary from a structured tool result,
 * preferring explicit `summary` / `reason` before unwrapping `resultSummary`.
 */
export function extractToolResultSummary(
  toolResult: Record<string, unknown> | undefined
): string | undefined {
  if (!toolResult) return undefined;
  const nested = asPlainRecord(toolResult.result);
  const directText =
    pickNonEmptyText(toolResult, "summary") ??
    pickNonEmptyText(nested, "summary") ??
    pickNonEmptyText(toolResult, "reason") ??
    pickNonEmptyText(nested, "reason");
  if (directText) return directText;

  return (
    formatToolSummaryValue(toolResult.resultSummary) ??
    formatToolSummaryValue(nested?.resultSummary)
  );
}

/**
 * Derive a clean summary from persisted `tool_result` row content.
 * Plain text passes through unchanged; JSON wrappers yield their decoded
 * summary or error instead of raw metadata like `contentNotice`.
 */
export function parseToolContentSummary(
  content: string | null | undefined
): string | undefined {
  if (typeof content !== "string") return undefined;
  const trimmed = content.trim();
  if (!trimmed) return undefined;
  if (trimmed[0] !== "{") return trimmed;

  const attempt = tryParseJsonStructure(trimmed);
  if (!attempt.parsed) return trimmed;
  const parsed = asPlainRecord(attempt.value);
  if (!parsed) return trimmed;

  const extracted = extractToolResultSummary(parsed);
  if (extracted) return extracted;

  const nested = asPlainRecord(parsed.result);
  const errorText =
    pickNonEmptyText(parsed, "error") ?? pickNonEmptyText(nested, "error");
  if (errorText) return errorText;

  if (
    "contentNotice" in parsed ||
    "resultSummary" in parsed ||
    (nested !== undefined &&
      ("contentNotice" in nested || "resultSummary" in nested))
  ) {
    return undefined;
  }
  return trimmed;
}

/** Resolve the best display summary across metadata and persisted row content. */
export function resolveToolDisplaySummary(
  metaToolResultSummary: unknown,
  metaSummary: unknown,
  metaToolResult: Record<string, unknown> | undefined,
  content: string | null | undefined
): string | undefined {
  return (
    formatToolSummaryValue(metaToolResultSummary) ??
    formatToolSummaryValue(metaSummary) ??
    extractToolResultSummary(metaToolResult) ??
    parseToolContentSummary(content)
  );
}

function transformRecordForDisplay(record: Record<string, unknown>): {
  changed: boolean;
  copy: Record<string, unknown>;
} {
  let changed = false;
  const copy: Record<string, unknown> = { ...record };

  if (typeof copy.resultSummary === "string") {
    const decoded = unwrapJsonEncodedValue(copy.resultSummary);
    if (decoded !== copy.resultSummary) {
      copy.resultSummary = decoded;
      changed = true;
    }
  }

  if (isUntrustedPageContentNotice(copy.contentNotice)) {
    delete copy.contentNotice;
    changed = true;
  }

  const nested = asPlainRecord(copy.result);
  if (nested) {
    const nestedResult = transformRecordForDisplay(nested);
    if (nestedResult.changed) {
      copy.result = nestedResult.copy;
      changed = true;
    }
  }

  return { changed, copy };
}

/**
 * Produce a display copy of `toolResult` with encoded `resultSummary` values
 * decoded into readable structures and prompt-only `untrusted_page_content`
 * directives removed so the UI can show them in a dedicated info banner.
 */
export function formatToolResultForDisplay(
  toolResult: Record<string, unknown>
): Record<string, unknown> {
  return transformRecordForDisplay(toolResult).copy;
}

/**
 * Pretty-format persisted JSON tool-result content when it carries encoded
 * `resultSummary` or `untrusted_page_content` directives; leave ordinary strings
 * and non-matching payloads byte-identical.
 */
export function formatToolContentForDisplay(content: string): string {
  const trimmed = content.trim();
  if (!trimmed || trimmed[0] !== "{") return content;

  const attempt = tryParseJsonStructure(trimmed);
  if (!attempt.parsed) return content;
  const parsed = asPlainRecord(attempt.value);
  if (!parsed) return content;

  const transformed = transformRecordForDisplay(parsed);
  if (!transformed.changed) return content;
  try {
    return JSON.stringify(transformed.copy, null, 2);
  } catch {
    return content;
  }
}
