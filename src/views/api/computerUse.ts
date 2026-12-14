// src/views/api/computerUse.ts
import { windowInvoke } from "@/views/utils/apirequest";
import {
  COMPUTER_USE_STATUS,
  COMPUTER_USE_LIST_WINDOWS,
  COMPUTER_USE_SESSION_START,
  COMPUTER_USE_SESSION_STOP,
  COMPUTER_USE_SESSION_PAUSE,
  COMPUTER_USE_SESSION_RESUME,
  COMPUTER_USE_SETTINGS_GET,
  COMPUTER_USE_SETTINGS_SET,
  COMPUTER_USE_VALIDATE_HOTKEY,
  COMPUTER_USE_GROUNDING_READINESS,
  COMPUTER_USE_BACKEND_STATUS,
  COMPUTER_USE_BACKEND_UNINSTALL,
  COMPUTER_USE_TRACES_LIST,
  COMPUTER_USE_TRACES_EXPORT,
  COMPUTER_USE_TRACES_PRUNE,
} from "@/config/channellist";
import type { TraceManifestV1 } from "@/service/computerUse/ComputerUseTraceStore";
import type {
  ComputerUseSessionSummary,
  ComputerUseSettings,
  ComputerUseWindowInfo,
  GroundingReadiness,
} from "@/entityTypes/computerUseTypes";

/** What the managed Windows backend installation looks like right now. */
export interface ComputerUseBackendStatus {
  readonly state: "not_installed" | "corrupted" | "installed";
  readonly backendVersion?: string;
  readonly lockDigest?: string;
  readonly runtimeRoot?: string;
  /** `verified` when the installed bytes still match the installation record. */
  readonly identity?: "verified" | "mismatch";
  readonly detail?: string;
}

export async function getComputerUseStatus(): Promise<{
  sessions: ComputerUseSessionSummary[];
  settings: ComputerUseSettings;
}> {
  return (await windowInvoke(COMPUTER_USE_STATUS, {})) as {
    sessions: ComputerUseSessionSummary[];
    settings: ComputerUseSettings;
  };
}

export async function listComputerUseWindows(): Promise<ComputerUseWindowInfo[]> {
  const resp = await windowInvoke(COMPUTER_USE_LIST_WINDOWS, {});
  return (resp as ComputerUseWindowInfo[]) ?? [];
}

export async function startComputerUseSession(
  targetWindowId: string,
): Promise<ComputerUseSessionSummary> {
  return (await windowInvoke(COMPUTER_USE_SESSION_START, {
    targetWindowId,
  })) as ComputerUseSessionSummary;
}

export async function stopComputerUseSession(
  sessionId: string,
): Promise<ComputerUseSessionSummary> {
  return (await windowInvoke(COMPUTER_USE_SESSION_STOP, {
    sessionId,
  })) as ComputerUseSessionSummary;
}

export async function pauseComputerUseSession(
  sessionId: string,
  reason?: "user_request" | "human_input" | "focus_change" | "handoff",
): Promise<ComputerUseSessionSummary> {
  return (await windowInvoke(COMPUTER_USE_SESSION_PAUSE, {
    sessionId,
    ...(reason ? { reason } : {}),
  })) as ComputerUseSessionSummary;
}

export async function resumeComputerUseSession(
  sessionId: string,
): Promise<ComputerUseSessionSummary> {
  return (await windowInvoke(COMPUTER_USE_SESSION_RESUME, {
    sessionId,
  })) as ComputerUseSessionSummary;
}

export async function getComputerUseSettings(): Promise<ComputerUseSettings> {
  return (await windowInvoke(COMPUTER_USE_SETTINGS_GET, {})) as ComputerUseSettings;
}

export async function saveComputerUseSettings(
  patch: Partial<ComputerUseSettings>,
): Promise<ComputerUseSettings> {
  return (await windowInvoke(COMPUTER_USE_SETTINGS_SET, patch)) as ComputerUseSettings;
}

export async function validateComputerUseHotkey(
  accelerator: string,
): Promise<{ valid: boolean }> {
  return (await windowInvoke(COMPUTER_USE_VALIDATE_HOTKEY, {
    accelerator,
  })) as { valid: boolean };
}

export async function getComputerUseGroundingReadiness(): Promise<GroundingReadiness> {
  return (await windowInvoke(COMPUTER_USE_GROUNDING_READINESS, {})) as GroundingReadiness;
}

// T02 (CU-INST-01/09): the backend installation is a managed component. Both
// calls are local component-management controls, not AI features.
export async function getComputerUseBackendStatus(): Promise<ComputerUseBackendStatus> {
  return (await windowInvoke(COMPUTER_USE_BACKEND_STATUS, {})) as ComputerUseBackendStatus;
}

/** Revoke the installed backend: sessions stop, the process is disposed and the bytes are removed. */
export async function uninstallComputerUseBackend(): Promise<{ removed: boolean; backendVersion?: string }> {
  return (await windowInvoke(COMPUTER_USE_BACKEND_UNINSTALL, {})) as { removed: boolean; backendVersion?: string };
}

// T08 (CU-DEBUG-05–08): redacted, opt-in trace bundles. Export requires the
// user's explicit reviewed consent; the main process refuses it otherwise.
export async function listComputerUseTraces(): Promise<TraceManifestV1[]> {
  const resp = await windowInvoke(COMPUTER_USE_TRACES_LIST, {});
  return (resp as TraceManifestV1[]) ?? [];
}

export async function exportComputerUseReviewedTrace(input: {
  readonly traceId: string;
  readonly reviewedConsent: boolean;
}): Promise<TraceManifestV1> {
  return (await windowInvoke(COMPUTER_USE_TRACES_EXPORT, input)) as TraceManifestV1;
}

export async function pruneComputerUseTraces(): Promise<{
  readonly removedIds: readonly string[];
  readonly retainedBytes: number;
}> {
  return (await windowInvoke(COMPUTER_USE_TRACES_PRUNE, {})) as {
    readonly removedIds: readonly string[];
    readonly retainedBytes: number;
  };
}
