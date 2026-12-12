/**
 * In-memory registry of pending one-shot-only permission prompts created by
 * the untrusted-action gate (technical design §10.3). While a conversation
 * has an active one-shot pending for a tool, `SKILL_GRANT_PERMISSION` with
 * `persistent: true` is rejected so a modified/buggy renderer call cannot
 * silently persist an always-allow grant.
 */
const PENDING_TTL_MS = 5 * 60 * 1000;

interface OneShotPending {
  readonly toolName: string;
  readonly expiresAt: number;
}

const pending = new Map<string, OneShotPending>();

function key(conversationId: string, toolName: string): string {
  return `${conversationId}::${toolName}`;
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
  markOneShotPending(conversationId: string, toolName: string): void {
    pending.set(key(conversationId, toolName), {
      toolName,
      expiresAt: Date.now() + PENDING_TTL_MS,
    });
  },
  clearOneShotPending(conversationId: string, toolName: string): void {
    pending.delete(key(conversationId, toolName));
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
  hasActiveForConversation(conversationId: string, toolName: string): boolean {
    sweepExpired();
    const entry = pending.get(key(conversationId, toolName));
    return entry !== undefined;
  },
} as const;
