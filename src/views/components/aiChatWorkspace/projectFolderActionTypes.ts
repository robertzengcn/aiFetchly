/**
 * Sidebar project actions FR-06.6 / TODO-05: why a project deletion was
 * refused, as a stable renderer-side code shared by the delete dialog and the
 * orchestration composable.
 * - "busy"      a running turn blocked it (atomic denial)
 * - "queued"    a queued/pending turn blocked it (atomic denial)
 * - "unverifiable" the busy check could not be completed — retriable
 * - "changed"   the project's membership differs from what the user confirmed
 * - "failed"    any other error (incl. partial progress — see TODO-06)
 */
export type DeleteProjectErrorCode =
  | "busy"
  | "queued"
  | "unverifiable"
  | "changed"
  | "failed";
