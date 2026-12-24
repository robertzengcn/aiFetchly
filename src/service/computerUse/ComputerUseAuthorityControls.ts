/**
 * Session authority controls (audit D02/D03; CU-SESSION-04/08, CU-PERM-01;
 * design §§10.4–10.5.1).
 *
 * Stop, Pause and Take over are safety controls: they never depend on AI
 * entitlement (the IPC layer registers them on the plain authenticated path).
 * Authority still governs AUTOMATION, so when it is withdrawn during a
 * session the session is revoked — stopped, never auto-resumed when
 * authority returns. And the stop shortcut is read from the LATEST saved
 * setting at every session start, so a user who resolves a registration
 * conflict by changing the setting is not stuck with the old conflict until
 * restart; an active session keeps its working registration until it ends.
 *
 * Electron-free: the authority predicate, timers and hotkey service are
 * injected by the composition root.
 */
import type { ComputerUseStopController } from "@/entityTypes/computerUseTypes";
import type { ComputerUseStopHotkeyService } from "@/service/computerUse/ComputerUseStopHotkeyService";

export interface AutomationAuthorityWatchDeps {
  /** Whether automation is currently authorized (synchronous gate read). */
  readonly isAuthorized: () => boolean;
  readonly activeSessionIds: () => readonly string[];
  readonly stopSession: (sessionId: string) => Promise<unknown>;
  readonly onRevokeError?: (sessionId: string, error: unknown) => void;
  /** Poll interval; bounds the latency of a revocation. Default 15 s. */
  readonly intervalMs?: number;
  readonly timers?: {
    readonly setInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
    readonly clearInterval: (timer: ReturnType<typeof setInterval>) => void;
  };
}

export const AUTHORITY_WATCH_INTERVAL_MS = 15_000;

export interface AutomationAuthorityWatch {
  /** Begin polling. */
  start(): void;
  /** Stop polling (app quit). */
  stop(): void;
  /** Revoke active automation now when authority is absent; returns sessions stopped. */
  check(): Promise<number>;
}

export function createAutomationAuthorityWatch(deps: AutomationAuthorityWatchDeps): AutomationAuthorityWatch {
  const setIntervalImpl: (fn: () => void, ms: number) => ReturnType<typeof setInterval> =
    deps.timers?.setInterval ?? ((fn, ms) : NodeJS.Timer => setInterval(fn, ms));
  const clearIntervalImpl: (timer: ReturnType<typeof setInterval>) => void =
    deps.timers?.clearInterval ?? ((timer) : void => clearInterval(timer));
  let timer: ReturnType<typeof setInterval> | null = null;
  /** Sessions whose revocation was already issued in this unauthorized stretch. */
  let revokedInStretch: Set<string> | null = null;

  const check = async (): Promise<number> => {
    if (deps.isAuthorized()) {
      revokedInStretch = null; // authority returned; nothing resumes automatically
      return 0;
    }
    revokedInStretch ??= new Set();
    let stopped = 0;
    for (const sessionId of deps.activeSessionIds()) {
      if (revokedInStretch.has(sessionId)) continue;
      revokedInStretch.add(sessionId);
      try {
        await deps.stopSession(sessionId);
        stopped++;
      } catch (error) {
        deps.onRevokeError?.(sessionId, error);
      }
    }
    return stopped;
  };

  return {
    start(): void {
      if (timer !== null) return;
      timer = setIntervalImpl(() => {
        void check();
      }, deps.intervalMs ?? AUTHORITY_WATCH_INTERVAL_MS);
      (timer as { unref?: () => void }).unref?.();
    },
    stop(): void {
      if (timer !== null) clearIntervalImpl(timer);
      timer = null;
    },
    check,
  };
}

/**
 * A stop controller whose accelerator is resolved from the current setting
 * at each registration. The supervisor registers without an accelerator; the
 * binding supplies the saved one, so a changed setting applies to the next
 * session. An invalid or taken shortcut still fails closed (null → the
 * session does not start) — there is no silent default.
 */
export function bindStopHotkeyToSetting(deps: {
  readonly service: ComputerUseStopHotkeyService;
  readonly getAccelerator: () => string;
}): ComputerUseStopController {
  return {
    register: (sessionId) => deps.service.register(sessionId, deps.getAccelerator()),
    unregister: (sessionId) => deps.service.unregister(sessionId),
    triggerStop: (sessionId) => deps.service.triggerStop(sessionId),
  };
}
