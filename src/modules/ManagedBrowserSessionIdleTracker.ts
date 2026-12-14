/**
 * Per-session idle auto-close timer for ManagedBrowserModule.
 *
 * Prevents forgotten browser sessions (when the LLM finishes with a website
 * without calling browser_stop_session) from holding Chrome processes, RAM,
 * and account leases indefinitely. Timers are unref'd so they never block
 * process exit.
 */
export class ManagedBrowserSessionIdleTracker {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly idleTimeoutMs: number) {}

  public schedule(sessionId: string, onIdle: () => void): void {
    this.clear(sessionId);
    if (this.idleTimeoutMs <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(sessionId);
      onIdle();
    }, this.idleTimeoutMs);
    timer.unref?.();
    this.timers.set(sessionId, timer);
  }

  public clear(sessionId: string): void {
    const existing = this.timers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(sessionId);
    }
  }

  public clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}

type IdleSessionBlocker = (sessionId: string) => boolean;

const idleSessionBlockers = new Set<IdleSessionBlocker>();

/**
 * Register a process-wide predicate that defers idle auto-close while a
 * session has an active card wait, approval gate, or runner turn.
 */
export function registerIdleSessionBlocker(
  blocker: IdleSessionBlocker
): () => void {
  idleSessionBlockers.add(blocker);
  return (): void => {
    idleSessionBlockers.delete(blocker);
  };
}

/** True when any registered lifecycle coordinator says the session is busy. */
export function isSessionIdleBlockedByRegistry(sessionId: string): boolean {
  for (const blocker of idleSessionBlockers) {
    if (blocker(sessionId)) {
      return true;
    }
  }
  return false;
}
