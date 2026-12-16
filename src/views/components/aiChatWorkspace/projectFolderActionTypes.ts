/**
 * Sidebar project actions FR-06.6: why a project deletion was refused.
 * "busy" = a running/queued chat blocked it (atomic denial); "failed" = any
 * other error. Shared by the delete dialog and the orchestration composable.
 */
export type DeleteProjectErrorCode = "busy" | "failed";
