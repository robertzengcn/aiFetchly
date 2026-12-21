/**
 * Project-deletion fence (sidebar project actions TODO-05).
 *
 * Installed for EVERY member of a project BEFORE the busy preflight and
 * released when the deletion settles (success, denial or error). Run
 * admission — the durable queue submit, the single dispatch authority for
 * ordinary sends — refuses a fenced conversation, so a member that passed the
 * preflight cannot become active before its turn in the delete loop.
 *
 * Main-process only, in-memory by design: a restart interrupts any in-flight
 * deletion and the startup run reconciliation owns whatever was left behind.
 * Reference-counted so two overlapping deletions never unfence each other's
 * members early.
 */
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
}
