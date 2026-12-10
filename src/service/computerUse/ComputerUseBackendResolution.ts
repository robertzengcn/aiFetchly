/**
 * Desktop backend resolution and grounding readiness (T01/T02; design §§4,
 * 7.8, 14.3).
 *
 * The supervisor talks to ONE desktop adapter. In production that adapter is
 * whatever qualified backend the installed-artifact resolver returns — a
 * private stdio session over the pinned plugin backend — or nothing. The
 * resolving adapter below fails closed with `backend_unavailable` on every
 * desktop-facing call while nothing is installed, so the real supervisor,
 * IPC and safety controls are wired even before a backend ships (T02), and
 * session teardown still completes (release/dispose are no-ops without a
 * backend).
 *
 * `deriveGroundingReadiness` turns the local runtime module's measured
 * statuses into the readiness the UI and the planner consume — never a
 * constant.
 *
 * Electron-free.
 */
import {
  ComputerUseError,
  type ComputerUseDesktopAdapter,
  type ComputerUseObserveContext,
  type ComputerUseActionRequest,
  type ComputerUseWindowInfo,
  type GroundingReadiness,
} from "@/entityTypes/computerUseTypes";
import type {
  LocalAiRuntimeState,
  LocalAiRuntimeStatus,
} from "@/entityTypes/localAiRuntimeTypes";

/** Resolves the installed, qualified backend for this target, or null. */
export type DesktopBackendResolver = () => Promise<ComputerUseDesktopAdapter | null>;

function backendUnavailable(): ComputerUseError {
  return new ComputerUseError(
    "backend_unavailable",
    "No qualified desktop backend is installed for this target"
  );
}

/**
 * One desktop adapter for the supervisor, bound to ONE backend instance per
 * binding (audit D01): the first desktop-facing call resolves the backend
 * and every later operation — including verification, held-input release and
 * teardown — uses that same instance, even when the installation changes or
 * is revoked underneath the session. `dispose()` ends the binding (it
 * disposes the bound instance), so the next session resolves afresh. A
 * resolution that found nothing stays "nothing" until teardown, so a missing
 * backend is never re-probed on every call; release/dispose before anything
 * resolved touch no backend.
 */
export function createBackendResolvingAdapter(
  resolve: DesktopBackendResolver
): ComputerUseDesktopAdapter {
  let binding: Promise<ComputerUseDesktopAdapter | null> | null = null;
  const bound = (): Promise<ComputerUseDesktopAdapter | null> => {
    if (!binding) binding = resolve().catch(() => null);
    return binding;
  };
  const backend = async (): Promise<ComputerUseDesktopAdapter> => {
    const adapter = await bound();
    if (!adapter) throw backendUnavailable();
    return adapter;
  };
  return {
    listWindows: async () => (await backend()).listWindows(),
    observe: async (targetWindowId: string, context?: ComputerUseObserveContext) =>
      (await backend()).observe(targetWindowId, context),
    dispatchInput: async (
      action: ComputerUseActionRequest,
      context: { readonly sessionId: string; readonly generation: number; readonly actionId: string }
    ) => (await backend()).dispatchInput(action, context),
    verify: async (action, generation): Promise<boolean> => {
      const adapter = binding ? await binding : null;
      return adapter?.verify ? adapter.verify(action, generation) : false;
    },
    releaseHeldInput: async (): Promise<void> => {
      // Only an instance this binding owns is touched.
      const adapter = binding ? await binding : null;
      await adapter?.releaseHeldInput?.();
    },
    dispose: async (): Promise<void> => {
      const adapter = binding ? await binding : null;
      binding = null;
      await adapter?.dispose?.();
    },
  };
}

export interface BackendOwnershipManager {
  /** Session-scoped adapter bound to one backend instance for the session lifetime. */
  readonly sessionAdapter: ComputerUseDesktopAdapter;
  /**
   * Independent window discovery (audit R03): when a session already owns a
   * backend, reuses it so at most one process tree exists at a time; otherwise
   * resolves a short-lived discovery instance, lists windows, and disposes it
   * immediately in `finally`. Never permanently caches a missing backend.
   */
  discoverWindows(): Promise<ComputerUseWindowInfo[]>;
  /** Invalidate any cached/unbound state on backend install or withdrawal. */
  invalidate(): Promise<void>;
}

/**
 * Coordinates bounded window discovery and single-process session ownership
 * (audit R03): guarantees at most one owned backend process tree exists at any
 * time, never caches a missing discovery result, and disposes temporary
 * discovery backends as soon as listing completes.
 */
export function createBackendOwnershipManager(
  resolve: DesktopBackendResolver
): BackendOwnershipManager {
  let sessionBinding: Promise<ComputerUseDesktopAdapter | null> | null = null;
  let inFlightDiscovery: Promise<ComputerUseWindowInfo[]> | null = null;

  const ensureSessionBackend = async (): Promise<ComputerUseDesktopAdapter> => {
    // Wait for any transient discovery process to finish and dispose before
    // spawning a session-owned backend so two trees never overlap.
    if (inFlightDiscovery) {
      await inFlightDiscovery.catch(() => undefined);
    }
    if (!sessionBinding) {
      sessionBinding = resolve().catch(() => null);
    }
    const adapter = await sessionBinding;
    if (!adapter) {
      sessionBinding = null;
      throw backendUnavailable();
    }
    return adapter;
  };

  const sessionAdapter: ComputerUseDesktopAdapter = {
    listWindows: async () => (await ensureSessionBackend()).listWindows(),
    observe: async (targetWindowId: string, context?: ComputerUseObserveContext) =>
      (await ensureSessionBackend()).observe(targetWindowId, context),
    dispatchInput: async (
      action: ComputerUseActionRequest,
      context: Parameters<ComputerUseDesktopAdapter["dispatchInput"]>[1]
    ) => (await ensureSessionBackend()).dispatchInput(action, context),
    verify: async (action, generation): Promise<boolean> => {
      const adapter = sessionBinding ? await sessionBinding : null;
      return adapter?.verify ? adapter.verify(action, generation) : false;
    },
    releaseHeldInput: async (): Promise<void> => {
      const adapter = sessionBinding ? await sessionBinding : null;
      await adapter?.releaseHeldInput?.();
    },
    dispose: async (): Promise<void> => {
      const current = sessionBinding;
      sessionBinding = null;
      const adapter = current ? await current : null;
      await adapter?.dispose?.();
    },
  };

  const discoverWindows = async (): Promise<ComputerUseWindowInfo[]> => {
    // Reuse the active session's backend if one is already owned (one process tree).
    if (sessionBinding) {
      const active = await sessionBinding;
      if (active) {
        return active.listWindows();
      }
      sessionBinding = null;
    }
    // Share a single in-flight unbound discovery so concurrent UI refreshes
    // never spawn parallel backend processes.
    if (inFlightDiscovery) {
      return inFlightDiscovery;
    }
    const run = (async (): Promise<ComputerUseWindowInfo[]> => {
      const temp = await resolve().catch(() => null);
      if (!temp) {
        throw backendUnavailable();
      }
      try {
        return await temp.listWindows();
      } finally {
        await temp.dispose?.().catch(() => undefined);
      }
    })();
    inFlightDiscovery = run;
    try {
      return await run;
    } finally {
      if (inFlightDiscovery === run) {
        inFlightDiscovery = null;
      }
    }
  };

  const invalidate = async (): Promise<void> => {
    if (inFlightDiscovery) {
      await inFlightDiscovery.catch(() => undefined);
      inFlightDiscovery = null;
    }
    if (sessionBinding) {
      const current = sessionBinding;
      sessionBinding = null;
      const adapter = await current.catch(() => null);
      await adapter?.dispose?.().catch(() => undefined);
    }
  };

  return {
    sessionAdapter,
    discoverWindows,
    invalidate,
  };
}

export interface GroundingReadinessInput {
  readonly platform: NodeJS.Platform;
  readonly runtime: LocalAiRuntimeStatus | null;
  readonly model: LocalAiRuntimeStatus | null;
  readonly selectedModelId: string | null;
}

function runtimeStateToReadiness(state: LocalAiRuntimeState): GroundingReadiness | null {
  switch (state) {
    case "ready":
    case "update_available":
      return null; // installed; readiness now depends on the model
    case "downloading":
    case "verifying":
    case "installing":
    case "checking":
      return "installing";
    case "not_installed":
    case "download_required":
      return "runtime_required";
    case "incompatible":
      return "unsupported_target";
    case "corrupted":
      return "repair_required";
    case "error":
    default:
      return "runtime_required";
  }
}

function modelStateToReadiness(state: LocalAiRuntimeState): GroundingReadiness {
  switch (state) {
    case "ready":
      return "ready";
    case "update_available":
      return "update_available";
    case "downloading":
    case "verifying":
    case "installing":
    case "checking":
      return "installing";
    case "not_installed":
    case "download_required":
    case "error":
      return "model_required";
    case "incompatible":
      return "model_incompatible";
    case "corrupted":
      return "repair_required";
    default:
      return "model_required";
  }
}

/** Measured readiness for the selected grounding model on this target. */
export function deriveGroundingReadiness(input: GroundingReadinessInput): GroundingReadiness {
  // Grounding is Windows-only in this release (PRD §5.2 platform matrix).
  if (input.platform !== "win32") return "unsupported_target";
  if (!input.runtime) return "runtime_required";
  const runtimeReadiness = runtimeStateToReadiness(input.runtime.state);
  if (runtimeReadiness !== null) return runtimeReadiness;
  const runtimeUpdateAvailable = input.runtime.state === "update_available";
  if (!input.selectedModelId || !input.model) return "model_required";
  const modelReadiness = modelStateToReadiness(input.model.state);
  // An update is only worth reporting once the installed stack is usable.
  if (modelReadiness === "ready" && runtimeUpdateAvailable) return "update_available";
  return modelReadiness;
}

/** The windows the host itself owns — never valid targets (CU-SESSION-10). */
export function excludeOwnWindows(
  windows: readonly ComputerUseWindowInfo[],
  ownProcessIds: ReadonlySet<number>
): ComputerUseWindowInfo[] {
  return windows.filter((window) => !ownProcessIds.has(window.processId));
}

