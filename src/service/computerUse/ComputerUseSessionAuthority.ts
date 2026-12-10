/**
 * Host-owned Computer Use session authority & per-attachment consent gate
 * (audit R04; CU-SESSION-01/04–06, CU-PLAN-01–08, CU-PERM-01–07).
 *
 * Centralizes three security invariants shared across renderer IPC and public
 * model tools:
 *  1. Trusted user window selection: a model-visible `computer_start_session`
 *     cannot target an arbitrary window unless the host recorded an explicit
 *     user selection for that window (and conversation, if bound).
 *  2. Conversation ownership: once bound to a conversation, another
 *     conversation cannot observe, locate, act, verify, or resume that session.
 *  3. User handoff confirmation & per-attachment image suppression: resuming
 *     from handoff requires an explicit host-recorded user decision, and every
 *     observation's remote image attachment is gated live through
 *     `evaluateImageAttachment` plus sensitive-state suppression.
 */
import {
  ComputerUseError,
  type ComputerUseObservation,
  type ComputerUsePlannerMode,
  type ComputerUseSessionState,
  type ComputerUseSettings,
} from "@/entityTypes/computerUseTypes";
import {
  VISUAL_PLANNER_POLICY_REVISION,
  evaluateImageAttachment,
  type PlannerProviderInfo,
} from "@/service/computerUse/ComputerUsePlannerConsent";

const SENSITIVE_PATTERN =
  /\b(password|passcode|pin\s*code|one[- ]time|otp|2fa|mfa|verification\s*code|security\s*code|sign\s*in|log\s*in|authenticate|credential|protected\s*view|enable\s*editing|user\s*account\s*control)\b/i;

interface WindowSelectionRecord {
  readonly windowId: string;
  readonly conversationId: string | null;
  readonly recordedAt: number;
}

export interface ComputerUseSessionAuthority {
  /** Record that the user explicitly selected `windowId` in the host UI. */
  recordUserWindowSelection(windowId: string, conversationId?: string): void;
  /** Verify and consume a trusted user window selection before starting. */
  assertWindowSelected(windowId: string, conversationId?: string): void;
  /** Bind a newly started session to its owning conversation (if any). */
  bindSessionOwner(sessionId: string, conversationId?: string): void;
  /** Verify the caller belongs to the session's owning conversation. */
  assertSessionOwner(sessionId: string, conversationId?: string): void;
  /** Record that the user explicitly confirmed handoff resolution. */
  confirmHandoffResolved(sessionId: string): void;
  /** Verify and consume explicit user handoff confirmation before resume. */
  assertHandoffConfirmed(sessionId: string): void;
  /** Clear session ownership and handoff confirmation on stop. */
  clearSession(sessionId: string): void;
}

export function createComputerUseSessionAuthority(
  now: () => number = () => Date.now()
): ComputerUseSessionAuthority {
  const selections = new Map<string, WindowSelectionRecord>();
  const owners = new Map<string, string | null>();
  const handoffConfirmed = new Set<string>();

  return {
    recordUserWindowSelection(windowId: string, conversationId?: string): void {
      selections.set(windowId, {
        windowId,
        conversationId: conversationId ?? null,
        recordedAt: now(),
      });
    },

    assertWindowSelected(windowId: string, conversationId?: string): void {
      const record = selections.get(windowId);
      if (!record) {
        throw new ComputerUseError(
          "permission_denied",
          "Target window requires an explicit user selection before starting a session",
          "after_user_action"
        );
      }
      if (
        record.conversationId !== null &&
        conversationId !== undefined &&
        record.conversationId !== conversationId
      ) {
        throw new ComputerUseError(
          "permission_denied",
          "Target window selection belongs to another conversation",
          "after_user_action"
        );
      }
      selections.delete(windowId);
    },

    bindSessionOwner(sessionId: string, conversationId?: string): void {
      owners.set(sessionId, conversationId ?? null);
      handoffConfirmed.delete(sessionId);
    },

    assertSessionOwner(sessionId: string, conversationId?: string): void {
      if (!owners.has(sessionId)) return;
      const owner = owners.get(sessionId);
      if (owner !== null && conversationId !== owner) {
        throw new ComputerUseError(
          "permission_denied",
          "Computer Use session belongs to another conversation"
        );
      }
    },

    confirmHandoffResolved(sessionId: string): void {
      handoffConfirmed.add(sessionId);
    },

    assertHandoffConfirmed(sessionId: string): void {
      if (!handoffConfirmed.has(sessionId)) {
        throw new ComputerUseError(
          "permission_denied",
          "Resuming after handoff requires explicit user confirmation",
          "after_user_action"
        );
      }
      handoffConfirmed.delete(sessionId);
    },

    clearSession(sessionId: string): void {
      owners.delete(sessionId);
      handoffConfirmed.delete(sessionId);
    },
  };
}

/** Detect sensitive states where remote visual planner images must be suppressed. */
export function detectSensitiveObservationState(
  observation: ComputerUseObservation,
  sessionState: ComputerUseSessionState
): string | null {
  if (sessionState === "HANDOFF") {
    return "session is in handoff";
  }
  for (const el of observation.elements) {
    if (el.role.toLowerCase().includes("password")) {
      return "password control visible";
    }
    if (SENSITIVE_PATTERN.test(el.name)) {
      return `sensitive control visible (${el.role})`;
    }
  }
  if (SENSITIVE_PATTERN.test(observation.structuredText)) {
    return "sensitive prompt detected in observed text";
  }
  return null;
}

export interface ObservationAttachmentDecision {
  readonly plannerMode: ComputerUsePlannerMode;
  readonly plannerImageAttached: boolean;
  readonly suppressedReason?: string;
}

/**
 * Per-attachment gate (CU-PLAN-04/06, audit R04): combines live AI gate,
 * current provider consent, session mode, and sensitive-state suppression into
 * the exact mode/attachment truth recorded on every observation.
 */
export function evaluateObservationAttachment(input: {
  readonly settings: ComputerUseSettings;
  readonly provider: PlannerProviderInfo | null;
  readonly aiEnabled: boolean;
  readonly sessionPlannerMode: ComputerUsePlannerMode;
  readonly sessionState: ComputerUseSessionState;
  readonly observation: ComputerUseObservation;
}): ObservationAttachmentDecision {
  if (!input.aiEnabled) {
    return {
      plannerMode: "local_only",
      plannerImageAttached: false,
      suppressedReason: "AI is disabled",
    };
  }
  if (input.sessionPlannerMode !== "visual" || !input.settings.visualPlannerEnabled) {
    return {
      plannerMode: "local_only",
      plannerImageAttached: false,
    };
  }
  const sensitiveReason = detectSensitiveObservationState(
    input.observation,
    input.sessionState
  );
  const verdict = evaluateImageAttachment({
    settings: input.settings,
    provider: input.provider,
    policyRevision: VISUAL_PLANNER_POLICY_REVISION,
    suppressed: sensitiveReason !== null,
  });
  if (!verdict.ok) {
    // If consent/provider became stale, effective mode drops to local_only;
    // if suppressed only for a sensitive state, mode stays visual with no image attached.
    return {
      plannerMode: sensitiveReason !== null ? "visual" : "local_only",
      plannerImageAttached: false,
      suppressedReason: sensitiveReason ?? verdict.reason,
    };
  }
  return {
    plannerMode: "visual",
    plannerImageAttached: true,
  };
}
