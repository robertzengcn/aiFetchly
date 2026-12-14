/**
 * Computer Use history recorder (T08; CU-SESSION-07, CU-VISION-06; design §13).
 *
 * Persists SANITIZED session and action summaries. What is deliberately never
 * written: target handles, grants, native window handles, observation bytes,
 * typed text, key chords, points, credentials and internal paths. Dispatch,
 * verification and uncertainty are recorded separately so an `uncertain`
 * outcome is never mistaken for a clean success or a clean cancel.
 *
 * Restart recovery only REPORTS: sessions that were live when the process
 * went away are marked INTERRUPTED and listed for the UI. Nothing is ever
 * replayed. Electron-free and database-free; the store is injected.
 *
 * Audit R08 — bound to the active profile and session generation:
 *  - the store lives in the ACTIVE profile database (USERSDBPATH), never the
 *    application-level userData directory, which would replace the live
 *    SQLite singleton;
 *  - a session's later writes stay bound to the profile it started under and
 *    are dropped (reported) after a profile switch instead of landing in
 *    another user's database;
 *  - lifecycle updates are serialized per session and monotonic in
 *    generation; a terminal status can never be lost to an in-flight write,
 *    a stale continuation or a duplicate Stop;
 *  - the restart sweep only interrupts sessions left by a PREVIOUS process.
 */
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import type {
  ComputerUseActionOutcome,
  ComputerUseActionRequest,
  ComputerUseSessionSummary,
} from "@/entityTypes/computerUseTypes";
import type { ComputerUseVisionLease } from "@/service/computerUse/ComputerUseSupervisor";
import {
  ComputerUseHistoryModel,
  type ComputerUseActionRecord as PersistedAction,
  type ComputerUseSessionRecord,
} from "@/model/ComputerUseHistory.model";

export interface ComputerUseHistoryStore {
  upsertSession(record: ComputerUseSessionRecord): Promise<void>;
  insertAction(record: PersistedAction): Promise<void>;
  listUnresolvedSessions(): Promise<ComputerUseSessionRecord[]>;
  /**
   * Audit R08: one session row whatever its state (terminal included), so a
   * terminal status can be detected before an update would overwrite it.
   * Optional for stores that predate it; null when the row does not exist.
   */
  findSession?(sessionId: string): Promise<ComputerUseSessionRecord | null>;
}

/** Terminal session states: final for the session, never left by an update. */
const TERMINAL_SESSION_STATES: ReadonlySet<string> = new Set(["STOPPED", "FAILED", "INTERRUPTED"]);

/**
 * Audit R08: where history is stored. The active profile database path
 * (USERSDBPATH) wins; with none, the model's documented test fallback applies
 * (empty path). The application-level userData directory is NEVER used: a
 * model constructed on it would replace the live SQLite singleton.
 */
export function resolveComputerUseHistoryDbPath(input: {
  readonly activeDbPath: string | null | undefined;
  readonly userDataPath: string;
}): string {
  void input.userDataPath;
  const active = typeof input.activeDbPath === "string" ? input.activeDbPath.trim() : "";
  return active.length > 0 ? active : "";
}

/**
 * Construct the concrete history store for the active profile database.
 * Kept in the service layer so IPC composition never imports a Model directly
 * (architecture rule aifetchly/no-ipc-db-imports).
 */
export function createComputerUseHistoryStore(input: {
  readonly activeDbPath: string | null | undefined;
  readonly userDataPath: string;
}): ComputerUseHistoryModel {
  return new ComputerUseHistoryModel(resolveComputerUseHistoryDbPath(input));
}

/** Bounds for persisted free text (untrusted window titles, verification reasons). */
export const HISTORY_TITLE_MAX_CHARS = 200;
export const HISTORY_REASON_MAX_CHARS = 200;

/**
 * Filesystem paths and credential-like material never belong in history.
 * Audit R08: the forms below cover the common credential and identifier
 * shapes (bearer/JWT tokens, vendor key ids, URL credentials, long digit runs
 * such as card/ID numbers and e-mail addresses), not only a selected few.
 */
const DATA_IMAGE_URI_PATTERN = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi;
const PATH_PATTERN = /[A-Za-z]:\\[^\s]*|\/(?:Users|home|etc|private|tmp|var)\/[^\s]*/g;
const SECRET_PATTERN = /(password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*\S+/gi;
const URL_CREDENTIAL_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const BEARER_PATTERN = /\bbearer\s+[a-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{4,}\.[a-z0-9_-]{4,}\b/gi;
const VENDOR_KEY_PATTERN = /\b(?:sk-(?:proj-)?[a-z0-9_-]{16,}|akia[0-9a-z]{16}|gh[pousr]_[a-z0-9]{20,}|xox[baprs]-[a-z0-9-]{10,})\b/gi;
const EMAIL_PATTERN = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi;
/** 12+ digits (optionally space/dash grouped): card and national-ID numbers, not dates. */
const LONG_DIGIT_RUN_PATTERN = /\b(?:\d[ -]?){12,}\b/g;
// eslint-disable-next-line no-control-regex -- control characters are exactly what must never reach history
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]+/g;

/** Bound and redact untrusted text before it reaches the database. */
export function sanitizeHistoryText(value: string, maxChars: number): string {
  return value
    .replace(DATA_IMAGE_URI_PATTERN, "[image-redacted]")
    .replace(PATH_PATTERN, "[path]")
    .replace(URL_CREDENTIAL_PATTERN, "$1[redacted]@")
    // Specific token shapes first, so a generic `authorization: <value>`
    // rule cannot swallow only the scheme and leave the token behind.
    .replace(BEARER_PATTERN, "[redacted]")
    .replace(JWT_PATTERN, "[redacted]")
    .replace(VENDOR_KEY_PATTERN, "[redacted]")
    .replace(SECRET_PATTERN, "[redacted]")
    .replace(EMAIL_PATTERN, "[email]")
    .replace(LONG_DIGIT_RUN_PATTERN, "[redacted]")
    .replace(CONTROL_PATTERN, " ")
    .trim()
    .slice(0, maxChars);
}
function outcomeState(outcome: ComputerUseActionOutcome["outcome"]): string {
  switch (outcome) {
    case "succeeded":
      return "dispatched";
    case "uncertain":
      return "uncertain";
    case "failed":
    case "rejected":
    case "cancelled":
      return "not_dispatched";
    default:
      return "not_dispatched";
  }
}

function verificationState(outcome: ComputerUseActionOutcome): string {
  if (outcome.outcome === "succeeded") return "satisfied";
  if (outcome.verification?.verified === false) return "unsatisfied";
  return "unknown";
}

/** A session summary as persisted: identity and lifecycle only. */
export function toSessionRecord(
  summary: ComputerUseSessionSummary,
  lease?: ComputerUseVisionLease | null
): ComputerUseSessionRecord {
  return {
    sessionId: summary.sessionId,
    targetWindowId: summary.targetWindow?.windowId ?? "",
    targetWindowTitle: summary.targetWindow ? sanitizeHistoryText(summary.targetWindow.title, HISTORY_TITLE_MAX_CHARS) : null,
    targetProcessId: summary.targetWindow?.processId ?? null,
    plannerMode: summary.plannerMode,
    groundingModelRuntimeId: summary.groundingModelRuntimeId ?? null,
    state: summary.state,
    generation: summary.generation,
    startedAtMs: summary.startedAt,
    stoppedAtMs: summary.state === "STOPPED" || summary.state === "FAILED" ? (summary.updatedAt ?? null) : null,
    stopReason: null,
    modelVersion: lease?.modelVersion ?? null,
    runtimeVersion: lease?.runtimeVersion ?? null,
  };
}

/**
 * An action outcome as persisted. The request contributes ONLY its kind —
 * handles, points, text and chords are dropped by construction.
 */
export function toActionRecord(
  sessionId: string,
  outcome: ComputerUseActionOutcome,
  request: Pick<ComputerUseActionRequest, "actionKind">,
  actionClass: string
): PersistedAction {
  return {
    actionId: outcome.actionId,
    sessionId,
    generation: outcome.generation,
    actionKind: request.actionKind,
    actionClass,
    outcome: outcomeState(outcome.outcome),
    verification: verificationState(outcome),
    dispatchedAtMs: outcome.dispatchedAt > 0 ? outcome.dispatchedAt : null,
    errorCode: outcome.errorCode ?? null,
    verificationReason: outcome.verification?.verified === false
      ? sanitizeHistoryText(outcome.verification.reason, HISTORY_REASON_MAX_CHARS)
      : null,
  };
}

export interface ComputerUseHistory {
  sessionStarted(summary: ComputerUseSessionSummary, lease?: ComputerUseVisionLease | null): Promise<void>;
  sessionChanged(summary: ComputerUseSessionSummary, stopReason?: string): Promise<void>;
  actionCompleted(sessionId: string, outcome: ComputerUseActionOutcome, request: Pick<ComputerUseActionRequest, "actionKind">, actionClass: string): Promise<void>;
  /** Sessions that were live when the process went away, now marked INTERRUPTED. Never replays. */
  reconcileAfterRestart(): Promise<ComputerUseSessionRecord[]>;
}

/**
 * History never blocks or breaks a session: every write is best-effort and a
 * failure is reported through `onError` (logged), never thrown to the caller.
 *
 * Audit R08: every write of one session runs on that session's own chain, so
 * lifecycle updates apply in call order and a terminal status is final.
 */
export function createComputerUseHistory(deps: {
  readonly store: ComputerUseHistoryStore;
  readonly leaseOf?: (sessionId: string) => ComputerUseVisionLease | null;
  readonly onError?: (operation: string, error: unknown) => void;
  readonly now?: () => number;
  /** Identity of the active profile (USERSDBPATH); a session is bound at start. */
  readonly activeProfileId?: () => string | null | undefined;
}): ComputerUseHistory {
  const now = deps.now ?? ((): number => Date.now());
  /** Sessions created by THIS process are never interrupted by the sweep. */
  const ownedSessionIds = new Set<string>();
  /** Sessions started after this instant belong to this process (R08). */
  const bootWatermarkMs = now();
  /** Profile a session was started under; later writes must still target it. */
  const profileBySession = new Map<string, string>();
  /** Terminal status already persisted: final for the session. */
  const terminalBySession = new Map<string, { readonly generation: number }>();
  const chains = new Map<string, Promise<void>>();

  const run = async (operation: string, write: () => Promise<void>): Promise<void> => {
    try {
      await write();
    } catch (error) {
      deps.onError?.(operation, error);
    }
  };
  const serialize = (sessionId: string, task: () => Promise<void>): Promise<void> => {
    const previous = chains.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    chains.set(sessionId, next.catch(() => undefined));
    return next;
  };
  const profileId = (): string | null => deps.activeProfileId?.() ?? null;
  /** False when the session belongs to a profile that is no longer active. */
  const stillOnOwnProfile = (sessionId: string, operation: string): boolean => {
    const bound = profileBySession.get(sessionId);
    if (bound === undefined) return true;
    const active = profileId();
    if (active === null || active === bound) return true;
    deps.onError?.("profile_changed", new ComputerUseError("session_invalid", `${operation} for ${sessionId} dropped: the session's profile is no longer active`));
    return false;
  };
  const existingRow = async (sessionId: string): Promise<ComputerUseSessionRecord | null> => {
    if (deps.store.findSession) {
      return deps.store.findSession(sessionId);
    }
    return (await deps.store.listUnresolvedSessions()).find((row) => row.sessionId === sessionId) ?? null;
  };

  return {
    sessionStarted: (summary, lease) =>
      run("sessionStarted", () =>
        serialize(summary.sessionId, async () => {
          ownedSessionIds.add(summary.sessionId);
          const active = profileId();
          if (active !== null) profileBySession.set(summary.sessionId, active);
          // A brand-new start under the same id is a new lifecycle.
          terminalBySession.delete(summary.sessionId);
          await deps.store.upsertSession(
            toSessionRecord(summary, lease ?? deps.leaseOf?.(summary.sessionId))
          );
        })
      ),
    sessionChanged: (summary, stopReason) =>
      run("sessionChanged", () =>
        serialize(summary.sessionId, async () => {
          if (!stillOnOwnProfile(summary.sessionId, "sessionChanged")) return;
          const existing = await existingRow(summary.sessionId);
          const knownTerminal =
            terminalBySession.get(summary.sessionId) ??
            (existing && TERMINAL_SESSION_STATES.has(existing.state) ? existing : null);
          if (knownTerminal !== null && knownTerminal !== undefined) {
            // Audit R08: a terminal status is final — a session id is never
            // reused for a new lifecycle, so a non-terminal continuation, a
            // stale generation and a duplicate Stop all leave the row alone.
            return;
          }
          if (existing !== null && summary.generation < existing.generation) {
            return; // stale continuation from before a resume/pause
          }
          const lease = deps.leaseOf?.(summary.sessionId) ?? null;
          const record = toSessionRecord(summary, lease);
          const base = existing ?? record;
          const firstTerminal = TERMINAL_SESSION_STATES.has(summary.state);
          await deps.store.upsertSession({
            ...base,
            state: summary.state,
            generation: summary.generation,
            plannerMode: summary.plannerMode,
            groundingModelRuntimeId: summary.groundingModelRuntimeId ?? base.groundingModelRuntimeId,
            stoppedAtMs: firstTerminal ? record.stoppedAtMs : base.stoppedAtMs,
            stopReason: stopReason ?? base.stopReason ?? null,
            // Version identity from the lease is kept through later changes.
            modelVersion: lease?.modelVersion ?? base.modelVersion ?? null,
            runtimeVersion: lease?.runtimeVersion ?? base.runtimeVersion ?? null,
          });
          if (firstTerminal) {
            terminalBySession.set(summary.sessionId, { generation: summary.generation });
          }
        })
      ),
    actionCompleted: (sessionId, outcome, request, actionClass) =>
      run("actionCompleted", () =>
        serialize(sessionId, async () => {
          if (!stillOnOwnProfile(sessionId, "actionCompleted")) return;
          await deps.store.insertAction(toActionRecord(sessionId, outcome, request, actionClass));
        })
      ),
    reconcileAfterRestart: async (): Promise<ComputerUseSessionRecord[]> => {
      const unresolved = await deps.store.listUnresolvedSessions();
      const interrupted: ComputerUseSessionRecord[] = [];
      for (const record of unresolved) {
        // Audit R08: a session this process started — or one that began after
        // this process booted — is live, not orphaned by a previous exit.
        if (ownedSessionIds.has(record.sessionId) || record.startedAtMs > bootWatermarkMs) {
          continue;
        }
        await serialize(record.sessionId, async () => {
          await deps.store.upsertSession({
            ...record,
            state: "INTERRUPTED",
            stoppedAtMs: now(),
            stopReason: "app_restart",
          });
          terminalBySession.set(record.sessionId, { generation: record.generation });
        });
        interrupted.push(record);
      }
      return interrupted;
    },
  };
}

/** Typed guard for stores that refuse authority-bearing fields. */
export function assertSanitizedAction(record: PersistedAction): void {
  const forbidden = /targetHandle|point|text|chord|modifiers|grant|observation/i;
  for (const key of Object.keys(record)) {
    if (forbidden.test(key)) {
      throw new ComputerUseError("unknown_error", `history action record carries a forbidden field '${key}'`);
    }
  }
}
