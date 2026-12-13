/**
 * Conversation-level high-taint detection (U17). Derives from persisted
 * message metadata (envelope taint level / taint provenance preview), so
 * the notice works identically for live turns and restarted histories —
 * no extra ledger IPC needed in the renderer. Pure + shared by both
 * chat surfaces.
 */
export interface HighTaintMessageLike {
  readonly metadata?: {
    readonly envelope?: { readonly taint_level?: string };
    readonly taintProvenance?: { readonly taintLevel?: string };
  } | null;
}

/** True when any message marks this conversation with high taint. */
export function hasHighTaintConversation(
  messages: readonly HighTaintMessageLike[]
): boolean {
  return messages.some(
    (message) =>
      message.metadata?.envelope?.taint_level === "high" ||
      message.metadata?.taintProvenance?.taintLevel === "high"
  );
}
