/**
 * Type definitions for workspace-aware file tools.
 *
 * Covers workspace records, approval state lifecycle,
 * and trimmed summaries for the renderer process.
 */

// ---------------------------------------------------------------------------
// Workspace approval state
// ---------------------------------------------------------------------------

/**
 * Approval lifecycle for a workspace.
 *  - pending: created but not yet acknowledged in the UI
 *  - approved: the user confirmed access or the app created a fresh chat folder
 *  - revoked: user removed access; tools must refuse further use
 */
export type WorkspaceApprovalState = "pending" | "approved" | "revoked";

// ---------------------------------------------------------------------------
// Workspace record
// ---------------------------------------------------------------------------

export interface WorkspaceRecord {
  readonly id: number;
  readonly conversationId: string;
  readonly rootPath: string;
  readonly label: string | null;
  readonly approvalState: WorkspaceApprovalState;
  /** Stable grouping key (WorkspaceKeyService). Null while unresolved. */
  readonly workspaceKey: string | null;
  readonly createdAt: string;
  readonly approvedAt: string | null;
  readonly revokedAt: string | null;
}

// ---------------------------------------------------------------------------
// Workspace summary
// ---------------------------------------------------------------------------

/** Trimmed view returned to the renderer. */
export interface WorkspaceSummary {
  readonly id: number;
  readonly conversationId: string;
  readonly rootPath: string;
  readonly label: string | null;
  readonly approvalState: WorkspaceApprovalState;
}
