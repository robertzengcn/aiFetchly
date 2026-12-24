import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";

/** Folder identity fields needed to derive a sidebar label. */
export interface WorkspaceGroupLabelSource {
  readonly displayName: string;
  readonly canonicalRootPath: string | null;
}

/**
 * Sidebar label for a project folder: the user's custom label, else the last
 * path segment of the canonical folder, else the generic workspace label.
 */
export function workspaceGroupDisplayName(
  group: WorkspaceGroupLabelSource,
  fallbackLabel: string
): string {
  if (group.displayName) return group.displayName;
  if (group.canonicalRootPath) {
    const parts = group.canonicalRootPath.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? group.canonicalRootPath;
  }
  return fallbackLabel;
}

/** Rows that need attention or are unread — the folder's badge count. */
export function workspaceGroupAttentionCount(group: {
  readonly conversations: readonly WorkspaceConversationSummary[];
}): number {
  return group.conversations.filter((c) => c.attention !== "none" || c.unread)
    .length;
}
