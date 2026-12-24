/**
 * Session lifecycle hooks (design §10.4–10.5; CU-SESSION-04/06; T03).
 *
 * Desktop and application events must reach every active session while the
 * user can still Stop it. Policy:
 *
 *   quit, display change, backend failure → STOP every session (the desktop
 *   geometry or the backend is no longer trustworthy; observations, grants
 *   and queued work die with the session);
 *   lock, suspend, focus change → PAUSE (automatic input stops; the user
 *   resumes explicitly and a fresh observation is required first);
 *   target closed → STOP the sessions bound to that window;
 *   resume, unlock → nothing automatic: resuming is always a user action.
 *
 * Each event is handled idempotently and failures are contained per session
 * (a hung stop never blocks the others). Electron-free: the composition
 * forwards OS/app events; the supervisor surface is injected.
 */
export type ComputerUseLifecycleEvent =
  | "quit"
  | "suspend"
  | "resume"
  | "lock"
  | "unlock"
  | "display-change"
  | "focus-change"
  | "human-input"
  | "target-closed"
  | "backend-failed"
  | "worker-failed"
  | "backend-uninstalled";

export interface ComputerUseLifecycleSession {
  readonly sessionId: string;
  readonly targetWindowId: string | null;
}

export interface ComputerUseLifecycleHooksDeps {
  readonly activeSessions: () => readonly ComputerUseLifecycleSession[];
  readonly stopSession: (sessionId: string) => Promise<unknown>;
  readonly pauseSession: (
    sessionId: string,
    reason: "user_request" | "focus_change" | "human_input"
  ) => Promise<unknown>;
  /** Audit R03: invalidate discovery/backend ownership on uninstall or withdrawal. */
  readonly onBackendInvalidated?: () => Promise<void> | void;
  readonly onError?: (sessionId: string, event: ComputerUseLifecycleEvent, error: unknown) => void;
}

export interface ComputerUseLifecycleHooks {
  /** Apply the policy for one event. Safe to call for events with no session. */
  handle(event: ComputerUseLifecycleEvent, detail?: { readonly windowId?: string }): Promise<void>;
}

const STOP_EVENTS: ReadonlySet<ComputerUseLifecycleEvent> = new Set([
  "quit",
  "display-change",
  "backend-failed",
  "worker-failed",
  "backend-uninstalled",
]);
const PAUSE_EVENTS: ReadonlySet<ComputerUseLifecycleEvent> = new Set([
  "lock",
  "suspend",
  "focus-change",
  "human-input",
]);
const NOOP_EVENTS: ReadonlySet<ComputerUseLifecycleEvent> = new Set(["resume", "unlock"]);

export function createSessionLifecycleHooks(deps: ComputerUseLifecycleHooksDeps): ComputerUseLifecycleHooks {
  const run = async (
    sessions: readonly ComputerUseLifecycleSession[],
    event: ComputerUseLifecycleEvent,
    action: (session: ComputerUseLifecycleSession) => Promise<unknown>
  ): Promise<void> => {
    await Promise.all(
      sessions.map(async (session) => {
        try {
          await action(session);
        } catch (error) {
          deps.onError?.(sessionId(session), event, error);
        }
      })
    );
  };
  const sessionId = (session: ComputerUseLifecycleSession): string => session.sessionId;

  return {
    async handle(event, detail = {}): Promise<void> {
      if (NOOP_EVENTS.has(event)) return;
      const sessions = deps.activeSessions();
      if (STOP_EVENTS.has(event)) {
        if (sessions.length > 0) {
          await run(sessions, event, (session) => deps.stopSession(session.sessionId));
        }
        if (event === "backend-uninstalled") {
          await deps.onBackendInvalidated?.();
        }
        return;
      }
      if (sessions.length === 0) return;
      if (PAUSE_EVENTS.has(event)) {
        const reason =
          event === "focus-change"
            ? "focus_change"
            : event === "human-input"
              ? "human_input"
              : "user_request";
        await run(sessions, event, (session) => deps.pauseSession(session.sessionId, reason));
        return;
      }
      // target-closed: only the sessions bound to that window.
      const bound = sessions.filter((session) => session.targetWindowId !== null && session.targetWindowId === detail.windowId);
      await run(bound, event, (session) => deps.stopSession(session.sessionId));
    },
  };
}

export interface TargetWindowWatcher {
  /** Probe active session windows once; stops sessions whose target disappeared. */
  checkNow(): Promise<void>;
  start(): void;
  stop(): void;
}

/**
 * T03/R03: watches active sessions' target windows and fires `target-closed`
 * when a bound target window disappears. Never polls while no session is
 * active, ignores transient enumeration errors, and prevents overlapping polls.
 */
export function createTargetWindowWatcher(deps: {
  readonly activeSessions: () => readonly ComputerUseLifecycleSession[];
  readonly listWindows: () => Promise<readonly { readonly windowId: string }[]>;
  readonly onTargetClosed: (windowId: string) => Promise<void> | void;
  readonly intervalMs?: number;
}): TargetWindowWatcher {
  const intervalMs = deps.intervalMs ?? 2_000;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;

  const checkNow = async (): Promise<void> => {
    if (inFlight) return;
    const active = deps.activeSessions().filter((s) => s.targetWindowId !== null);
    if (active.length === 0) return;
    inFlight = true;
    try {
      const present = new Set((await deps.listWindows()).map((w) => w.windowId));
      const closedWindowIds = new Set<string>();
      for (const session of active) {
        if (session.targetWindowId !== null && !present.has(session.targetWindowId)) {
          closedWindowIds.add(session.targetWindowId);
        }
      }
      for (const windowId of closedWindowIds) {
        await deps.onTargetClosed(windowId);
      }
    } catch {
      /* transient enumeration failure must not falsely kill live sessions */
    } finally {
      inFlight = false;
    }
  };

  return {
    checkNow,
    start(): void {
      if (timer !== null) return;
      timer = setInterval(() => {
        void checkNow();
      }, intervalMs);
      if (typeof timer === "object" && "unref" in timer) {
        timer.unref();
      }
    },
    stop(): void {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
