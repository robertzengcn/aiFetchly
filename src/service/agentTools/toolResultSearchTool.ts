/**
 * Handler for `tool_result_search` (technical design §8.3).
 *
 * Searches a preserved output for a LITERAL substring. The envelope reports
 * `scan_complete` honestly: `true` means every byte of the captured
 * representation was examined, and `false` with a `next_cursor` means the scan
 * stopped early. "No matches" is only a real answer when `scan_complete` is
 * true, and even then it is only an answer about the CAPTURED bytes - a
 * producer that truncated upstream leaves `source_completeness: "partial"`,
 * which is reported separately so absence is never overclaimed.
 */
import { TOOL_RESULT_DEFAULTS } from "@/config/toolResultConfig";
import { toolResultSearchInputSchema } from "@/schemas/toolResult";
import { getToolResultContext } from "@/service/agentTools/toolResultContext";
import {
  TOOL_RESULT_DENIAL_RECOVERY,
  TOOL_RESULT_SEARCH_ARGUMENT_RECOVERY,
  toolResultBudgetExhaustedResult,
  toolResultReadFailure,
} from "@/service/agentTools/toolResultDenialRecovery";
import { countTextTokens } from "@/service/ToolResultTextUtil";
import { fitWrappedRetrievalResult } from "@/service/toolResult/retrievalInlineBound";
import { toolResultMetrics } from "@/service/toolResult/ToolResultMetrics";
import type { SkillExecutionContext } from "@/entityTypes/skillTypes";

const SEARCH_MAX_MATCHES = TOOL_RESULT_DEFAULTS.searchMaxMatches;

/**
 * Models often ask for more matches than one page allows (30, 50). The schema
 * rejects those with INVALID_OUTPUT_ARGUMENTS. Cap the count first so the
 * search runs and returns next_cursor for the rest.
 */
export function clampToolResultSearchArgs(
  args: Record<string, unknown>
): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(args, "max_matches")) {
    return args;
  }
  const raw = args.max_matches;
  if (raw === undefined || raw === null) {
    const next: Record<string, unknown> = { ...args };
    delete next.max_matches;
    return next;
  }
  let value: number | null = null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    value = Math.trunc(raw);
  } else if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) {
    value = Number.parseInt(raw.trim(), 10);
  }
  if (value === null) return args;
  return {
    ...args,
    max_matches: Math.min(SEARCH_MAX_MATCHES, Math.max(1, value)),
  };
}

export async function handleToolResultSearch(
  args: Record<string, unknown>,
  context: SkillExecutionContext
): Promise<{ success: boolean; result: Record<string, unknown> }> {
  const parsed = toolResultSearchInputSchema.safeParse(
    clampToolResultSearchArgs(args)
  );
  if (!parsed.success) {
    return {
      success: false,
      result: {
        error: "INVALID_OUTPUT_ARGUMENTS",
        recovery: TOOL_RESULT_SEARCH_ARGUMENT_RECOVERY,
      },
    };
  }

  const trusted = getToolResultContext(context);
  if (!trusted) {
    return {
      success: false,
      result: {
        error: "OUTPUT_NOT_AVAILABLE",
        recovery: TOOL_RESULT_DENIAL_RECOVERY,
      },
    };
  }

  // Resolve and authorize BEFORE charging the allowance.
  //
  // Order matters: a call for an unknown or unauthorized `output_id` performs no
  // retrieval work, so it must not consume any of the turn's allowance. This
  // matches `tool_result_read`, which also resolves first. Charging first (as
  // this handler used to) meant a model naming a bad id repeatedly burned calls
  // it never used.
  const target = await trusted.resolveTarget(parsed.data.output_id);
  if (!target.ok) {
    // A bare `{ error }` stub invites the model to retry and to fabricate
    // further ids. Pair every denial with a recovery instruction so the model
    // re-uses an existing receipt's output_id verbatim instead of inventing
    // one (same class as the `check_tool_job_status` fix 6a25f7b56).
    return {
      success: false,
      result: { error: target.code, recovery: TOOL_RESULT_DENIAL_RECOVERY },
    };
  }

  // Charge the shared per-turn allowance BEFORE doing the work, so concurrent
  // or repeated retrievals cannot each slip past the cap.
  const work = await trusted.reserveWork();
  if (!work.ok) {
    toolResultMetrics.record("retrieval.budget_exhausted");
    return {
      success: false,
      result: toolResultBudgetExhaustedResult({
        outputId: target.target.outputId,
        cursor: parsed.data.cursor,
      }),
    };
  }

  let settled = false;
  try {
    // Search p95 is an NFR target; measure the scan itself (resolution already
    // happened above). `detail: "model"` distinguishes this from the UI IPC
    // search path that serves the renderer (T17).
    const searchStartedAt = performance.now();
    const outcome = await trusted.retrieval.search({
      target: target.target,
      query: parsed.data.query,
      cursor: parsed.data.cursor,
      maxMatches: parsed.data.max_matches,
      // UCS-08: model retrieval tools refuse viewer-only raw captures.
      caller: "model_tool",
    });
    toolResultMetrics.recordLatency(
      "retrieval.latency_ms",
      performance.now() - searchStartedAt,
      "model"
    );

    if (!outcome.ok) {
      // Release the reservation before returning. With settlement now RELEASING
      // `reservedCalls`, an unsettled reservation permanently consumes one of the
      // turn's retrieval calls.
      await trusted.settleWork(0);
      settled = true;
      return { success: false, result: toolResultReadFailure(outcome.code) };
    }

    const page = outcome.page;
    const fitted = fitWrappedRetrievalResult({
      success: true,
      output_id: page.outputId,
      revision: target.target.revision,
      query: parsed.data.query,
      // Cursor before the match list so a tail truncation cannot drop it.
      next_cursor: page.nextCursor,
      scan_complete: page.scanComplete,
      source_completeness: page.sourceCompleteness,
      matches: page.matches.map((m) => ({
        start_byte: m.startByte,
        end_byte: m.endByte,
        excerpt: m.excerpt,
        read_cursor: m.readCursor,
        match_count_in_window: m.matchCountInWindow,
      })),
    });
    const envelope =
      fitted !== null && typeof fitted === "object"
        ? (fitted as Record<string, unknown>)
        : {
            success: false,
            error: "RETRIEVAL_PAGE_TOO_LARGE",
            analysis_complete: false,
            output_id: page.outputId,
          };
    await trusted.settleWork(countTextTokens(JSON.stringify(envelope)));
    settled = true;
    toolResultMetrics.record("retrieval.search");
    return { success: true, result: envelope };
  } finally {
    if (!settled) {
      await trusted.settleWork(0).catch(() => undefined);
    }
  }
}
