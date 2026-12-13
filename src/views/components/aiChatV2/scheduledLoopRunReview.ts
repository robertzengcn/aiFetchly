/**
 * Shared scheduled-loop run-review mapping/fetch (UCS-18).
 *
 * Both chat surfaces (AiChatV2 and the workspace center surface) render the
 * same review dialog over the same persisted run rows, so the row → view
 * mapping lives here once. Counts only — never content or tool output.
 */
import { listAiMessageTaskRuns } from "@/views/api/aiMessageTask";
import type { ScheduledLoopRunReviewItem } from "@/entityTypes/aiChatScheduledLoopTypes";

/** Map one persisted run row to the renderer-safe review item. */
export function toScheduledLoopRunReviewItem(
  raw: unknown
): ScheduledLoopRunReviewItem | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = Number(row.id);
  if (!Number.isFinite(id)) return null;
  const flagValue = row.had_untrusted_security_signal;
  const flagged =
    flagValue === true || flagValue === 1 || flagValue === "true";
  let sourcesRead = 0;
  let injectionWarnings = 0;
  let executed = 0;
  let blocked = 0;
  const digestRaw = row.safety_digest_json;
  if (typeof digestRaw === "string" && digestRaw.trim().length > 0) {
    try {
      const digest = JSON.parse(digestRaw) as Record<string, unknown>;
      sourcesRead = Number(digest.sourcesRead) || 0;
      injectionWarnings = Number(digest.injectionWarnings) || 0;
      const sinksExecuted = digest.sinksExecuted as
        | Record<string, unknown>
        | undefined;
      executed =
        (Number(sinksExecuted?.emailActions) || 0) +
        (Number(sinksExecuted?.fileWrites) || 0) +
        (Number(sinksExecuted?.other) || 0);
      blocked =
        (Array.isArray(digest.sinksBlocked) ? digest.sinksBlocked.length : 0) +
        (Array.isArray(digest.sinksPaused) ? digest.sinksPaused.length : 0);
    } catch {
      /* malformed digest: counts stay zero, flag still shown */
    }
  }
  const startedRaw = row.started_at;
  const startedAt =
    typeof startedRaw === "string"
      ? startedRaw
      : typeof startedRaw === "number"
        ? new Date(startedRaw).toISOString()
        : null;
  return {
    id,
    status: typeof row.status === "string" ? row.status : "unknown",
    startedAt,
    flagged,
    sourcesRead,
    injectionWarnings,
    executed,
    blocked,
  };
}

/** Load the recent-run review items for a loop task (failures yield []). */
export async function fetchScheduledLoopRunReviews(
  taskId: number
): Promise<ScheduledLoopRunReviewItem[]> {
  try {
    const result = await listAiMessageTaskRuns(taskId, 1, 20);
    return (result.items ?? [])
      .map(toScheduledLoopRunReviewItem)
      .filter(
        (item): item is ScheduledLoopRunReviewItem => item !== null
      );
  } catch {
    return [];
  }
}
