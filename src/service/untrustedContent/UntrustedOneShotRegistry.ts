/**
 * In-memory registry of pending one-shot-only permission prompts created by
 * the untrusted-action gate (technical design §10.3, U15 exact binding).
 *
 * Entries are keyed by the EXACT pending tool call
 * (`conversationId::toolCallId`) when the call id is known, falling back to
 * `conversationId::tool:<toolName>` for legacy callers. While an entry is
 * live, `SKILL_GRANT_PERMISSION` with `persistent: true` for that pending
 * call is rejected so a modified/buggy renderer call cannot silently
 * persist an always-allow grant. Entries are cleared on every terminal
 * path (approval consumed, denial, discard) and otherwise expire via TTL
 * sweep — sized beyond the longest pending lifetime (1h scheduled
 * backstop) so protection cannot lapse while a prompt is still parked.
 */
const PENDING_TTL_MS = 2 * 60 * 60 * 1000;

interface OneShotPending {
  readonly conversationId: string;
  readonly toolName: string;
  readonly toolCallId?: string;
  readonly expiresAt: number;
}

const pending = new Map<string, OneShotPending>();

function keyFor(
  conversationId: string,
  toolName: string,
  toolCallId?: string
): string {
  return toolCallId
    ? `${conversationId}::${toolCallId}`
    : `${conversationId}::tool:${toolName}`;
}

function sweepExpired(): void {
  const now = Date.now();
  for (const [k, entry] of pending) {
    if (entry.expiresAt <= now) {
      pending.delete(k);
    }
  }
}

export const UntrustedOneShotRegistry = {
  markOneShotPending(
    conversationId: string,
    toolName: string,
    toolCallId?: string
  ): void {
    pending.set(keyFor(conversationId, toolName, toolCallId), {
      conversationId,
      toolName,
      ...(toolCallId ? { toolCallId } : {}),
      expiresAt: Date.now() + PENDING_TTL_MS,
    });
  },
  clearOneShotPending(
    conversationId: string,
    toolName: string,
    toolCallId?: string
  ): void {
    pending.delete(keyFor(conversationId, toolName, toolCallId));
    // A legacy per-tool entry for the same pending call must not linger.
    if (toolCallId) {
      pending.delete(keyFor(conversationId, toolName, undefined));
    }
  },
  /** Remove every pending entry owned by one conversation (discard paths). */
  clearForConversation(conversationId: string): void {
    for (const [k, entry] of pending) {
      if (entry.conversationId === conversationId) {
        pending.delete(k);
      }
    }
  },
  hasActive(toolName: string): boolean {
    sweepExpired();
    for (const entry of pending.values()) {
      if (entry.toolName === toolName) {
        return true;
      }
    }
    return false;
  },
  hasActiveForConversation(
    conversationId: string,
    toolName: string,
    toolCallId?: string
  ): boolean {
    sweepExpired();
    if (toolCallId) {
      return pending.has(keyFor(conversationId, toolName, toolCallId));
    }
    for (const entry of pending.values()) {
      if (
        entry.conversationId === conversationId &&
        entry.toolName === toolName
      ) {
        return true;
      }
    }
    return false;
  },
} as const;
