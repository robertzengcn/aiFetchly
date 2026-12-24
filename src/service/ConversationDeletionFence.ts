/** Main-process coordination between project deletion and conversation writers. */
const fenceCounts = new Map<string, number>();

/** Fence every given conversation; returns the function that releases them. */
export function fenceConversations(
  conversationIds: readonly string[]
): () => void {
  for (const conversationId of conversationIds) {
    fenceCounts.set(conversationId, (fenceCounts.get(conversationId) ?? 0) + 1);
  }
  const fenced = [...conversationIds];
  return (): void => {
    for (const conversationId of fenced) {
      const remaining = (fenceCounts.get(conversationId) ?? 0) - 1;
      if (remaining <= 0) {
        fenceCounts.delete(conversationId);
      } else {
        fenceCounts.set(conversationId, remaining);
      }
    }
  };
}

export function isConversationFenced(conversationId: string): boolean {
  return fenceCounts.has(conversationId);
}

/** Test-only: clear every fence. Never call from production. */
export function _resetConversationDeletionFenceForTesting(): void {
  fenceCounts.clear();
  writers.clear();
  deletingProjects.clear();
}

const writers = new Map<string, number>();
const deletingProjects = new Set<string>();

/** Reserve before the first await and hold through durable admission. */
export function reserveConversationWrite(conversationId: string): (() => void) | null {
  if (isConversationFenced(conversationId)) return null;
  writers.set(conversationId, (writers.get(conversationId) ?? 0) + 1);
  return (): void => {
    const remaining = (writers.get(conversationId) ?? 0) - 1;
    if (remaining > 0) writers.set(conversationId, remaining);
    else writers.delete(conversationId);
  };
}

export function tryFenceIdleConversations(ids: readonly string[]): (() => void) | null {
  if (ids.some((id) => isConversationFenced(id) || writers.has(id))) return null;
  return fenceConversations(ids);
}

export function tryLockProjectDeletion(workspaceKey: string): (() => void) | null {
  if (deletingProjects.has(workspaceKey)) return null;
  deletingProjects.add(workspaceKey);
  return (): void => { deletingProjects.delete(workspaceKey); };
}

export function isProjectBeingDeleted(workspaceKey: string): boolean {
  return deletingProjects.has(workspaceKey);
}
