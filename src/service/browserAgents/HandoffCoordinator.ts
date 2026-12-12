/**
 * Blocking handoff coordinator for sub-agents and the runner (PRD C-FR-02;
 * technical design §18.2).
 *
 * Inside a sub-agent or runner, `browser_request_handoff` and detected
 * challenges BLOCK in the tool call instead of returning an error: the task
 * enters `waiting_for_user`, the existing handoff dialog appears in the
 * parent conversation, and the promise resolves when the user acts (or the
 * window lapses / the caller aborts). Waiting time never counts against
 * active budgets (C-FR-09) — the caller's active-time clock is excluded via
 * the task control service.
 */
import { getDefaultManagedBrowserModule } from "@/modules/ManagedBrowserModule";
import { getDefaultAgentTaskControlService } from "@/service/browserAgents/AgentTaskControlService";
import type { ManagedBrowserHandoffReason } from "@/entityTypes/managedBrowserTypes";
import type { ManagedBrowserSessionState } from "@/entityTypes/managedBrowserTypes";

export type HandoffResolution = "resolved" | "expired" | "cancelled";

export interface AwaitUserResolutionInput {
  readonly sessionId: string;
  /** F06: a schema-valid ManagedBrowserHandoffReason — no casts. */
  readonly reason: ManagedBrowserHandoffReason;
  readonly taskId: string;
  readonly signal?: AbortSignal;
  /**
   * F06: the enclosing tool job id — the parent poll's user-wait
   * exclusion only works when the blocking producer publishes waiting.
   */
  readonly jobId?: string | null;
  /** Poll cadence for the (existing) handoff window state. */
  readonly pollIntervalMs?: number;
}

/** F06: session states that mean the user is STILL in the window. */
const HANDOFF_WAITING_STATES: ReadonlySet<ManagedBrowserSessionState> = new Set(
  [
    // X4: login_required is NOT a resolution — the user dialog opened
    // but the session still needs the credential flow to complete.
    "handoff",
    "user_login_in_progress",
    "verifying_manual_login",
    "login_required",
  ]
);
/** F06: session states that mean the window can never resolve. */
const HANDOFF_DEAD_STATES: ReadonlySet<ManagedBrowserSessionState> = new Set(
  ["stopping", "stopped", "failed"]
);

export async function awaitUserResolution(
  input: AwaitUserResolutionInput
): Promise<HandoffResolution> {
  const browserModule = getDefaultManagedBrowserModule();
  const control = getDefaultAgentTaskControlService();
  const pollIntervalMs = input.pollIntervalMs ?? 1_000;
  const initialStatus = browserModule.getStatus(input.sessionId);
  const existingReason = initialStatus?.state === "handoff"
    ? initialStatus.handoffReason
    : null;
  const reason = existingReason ?? input.reason;

  const setUserWait = (waiting: boolean): void => {
    if (!input.jobId) {
      return;
    }
    void import("@/service/ToolJobRegistry").then(
      ({ getDefaultToolJobRegistry }) => {
        getDefaultToolJobRegistry().setUserWait(
          input.jobId as string,
          waiting,
          waiting ? reason : null
        );
      }
    );
  };

  // Sign-in and the worker can open the handoff before the agent waits.
  // Keep that window and its reason so the user can finish the same step.
  if (existingReason == null) {
    try {
      await browserModule.requestHandoff(input.sessionId, reason);
    } catch {
      control.endIntervention(input.taskId);
      return "expired";
    }
  }
  control.beginIntervention(input.taskId, reason);
  setUserWait(true);

  const pollHandoffWindow = async (): Promise<HandoffResolution> => {
    for (;;) {
      if (input.signal?.aborted) {
        return "cancelled";
      }
      const status = browserModule.getStatus(input.sessionId);
      if (!status || HANDOFF_DEAD_STATES.has(status.state)) {
        return "expired";
      }
      if (!HANDOFF_WAITING_STATES.has(status.state)) {
        return "resolved";
      }
      // G05/C-FR-09: the 60-minute pause cap must NOT shorten an extended
      // handoff window — the effective cap is the LATER of the two
      // expiries (the pause-cap clock vs the handoff window deadline).
      const windowExpiry = status.handoffExpiresAtEpochMs ?? null;
      if (
        windowExpiry === null ||
        Date.now() < windowExpiry - 1_000
      ) {
        control.enforcePauseCap(input.taskId, 60 * 60_000 + 60 * 60_000);
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  };

  let resolution: HandoffResolution = "expired";
  try {
    resolution = await pollHandoffWindow();
    return resolution;
  } finally {
    control.endIntervention(input.taskId);
    setUserWait(false);
    // B12/C-FR-02: the control gate is reopened ONLY on a USER RESOLUTION.
    // After `expired` the task maps to INTERRUPTED (partial results; no
    // automatic resume) — resuming would let the task continue past a
    // window the user never resolved. `cancelled` keeps the cancel state
    // the stop path already recorded.
    if (resolution === "resolved") {
      const record = control.get(input.taskId);
      if (record?.state === "waiting_for_user") {
        control.resume(input.taskId);
      }
    } else if (resolution === "expired") {
      const record = control.get(input.taskId);
      if (record?.state === "waiting_for_user") {
        control.setState(input.taskId, "interrupted", "handoff_expired");
      }
    }
  }
}
