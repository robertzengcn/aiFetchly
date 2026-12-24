/**
 * Live local-vision grounding fallback service (T06 / audit R06;
 * CU-VISION-02/07–16, CU-INST-16; design §§5.5–5.9).
 *
 * Bridges `computer_find` (when accessibility has no match), the grounding
 * worker (`ComputerUseGroundingClient`), and `ComputerUseSupervisor`:
 *  - requires an active session vision lease (leased model + native runtime);
 *  - loads the worker lazily through `buildGroundingLoadRequest` (ONE manifest
 *    path shared with the activation probe);
 *  - grounds the current observation's transient target image and registers
 *    only resolved targets via `supervisor.registerGroundingTarget` (ambiguous
 *    and absent outcomes fail closed without minting a handle);
 *  - unloads idle workers after `idleUnloadMs` and cancels in-flight runs on
 *    Stop/Pause/generation revocation;
 *  - forwards unexpected worker exits into the host lifecycle (`worker-failed`).
 *
 * Electron-free: the worker factory and runtime resolvers are injected.
 */
import { randomUUID } from "node:crypto";
import {
  ComputerUseError,
} from "@/entityTypes/computerUseTypes";
import type {
  LocalAiRuntimeId,
  ResolvedLocalAiRuntime,
} from "@/entityTypes/localAiRuntimeTypes";
import {
  ComputerUseGroundingClient,
  type GroundingWorkerFactory,
} from "@/service/computerUse/ComputerUseGroundingClient";
import { buildGroundingLoadRequest } from "@/service/computerUse/ComputerUseGroundingProbe";
import type { ComputerUseFindResult } from "@/service/computerUse/ComputerUseHostTools";
import type { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";

const DEFAULT_IDLE_UNLOAD_MS = 60_000;
const DEFAULT_MAX_PIXELS = 2_000_000;

export interface VisionFallbackServiceDeps {
  readonly supervisor: ComputerUseSupervisor;
  readonly workerFactory: GroundingWorkerFactory;
  readonly resolveModel: (runtimeId: LocalAiRuntimeId) => Promise<ResolvedLocalAiRuntime | null>;
  readonly resolveRuntime: () => Promise<ResolvedLocalAiRuntime | null>;
  readonly onWorkerFailed?: (reason: string) => void;
  readonly idleUnloadMs?: number;
  readonly replyTimeoutMs?: number;
  readonly maxPixels?: number;
}

export class ComputerUseVisionFallbackService {
  private readonly client: ComputerUseGroundingClient;
  private readonly idleUnloadMs: number;
  private readonly maxPixels: number;
  private loadedKey: string | null = null;
  private activeRequestKey: string | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: VisionFallbackServiceDeps) {
    this.idleUnloadMs = deps.idleUnloadMs ?? DEFAULT_IDLE_UNLOAD_MS;
    this.maxPixels = deps.maxPixels ?? DEFAULT_MAX_PIXELS;
    this.client = new ComputerUseGroundingClient(deps.workerFactory, {
      replyTimeoutMs: deps.replyTimeoutMs,
      onWorkerFailed: (reason): void => {
        this.loadedKey = null;
        this.clearIdleTimer();
        deps.onWorkerFailed?.(reason);
      },
    });
  }

  get isWorkerLoaded(): boolean {
    return this.client.isLoaded;
  }

  /**
   * Locate a described control on the session's CURRENT observation using the
   * leased grounding model + native runtime, registering a supervisor handle
   * only on a `resolved` outcome.
   */
  async findWithVision(
    sessionId: string,
    observationId: string,
    targetDescription: string
  ): Promise<ComputerUseFindResult | null> {
    const lease = this.deps.supervisor.getVisionLease(sessionId);
    if (!lease) return null;
    const obs = this.deps.supervisor.getCurrentObservation(sessionId);
    if (!obs || obs.metadata.observationId !== observationId) {
      throw new ComputerUseError("target_stale", "Observation is not current", "after_reobserve");
    }
    const image = obs.transientTargetImage;
    if (!image || image.bytes.byteLength === 0) return null;

    const [model, runtime] = await Promise.all([
      this.deps.resolveModel(lease.modelRuntimeId as LocalAiRuntimeId),
      this.deps.resolveRuntime(),
    ]);
    if (!model?.modelManifest || !runtime) {
      throw new ComputerUseError("model_not_ready", "Leased grounding model or runtime is unavailable");
    }
    if (
      model.runtimeVersion !== lease.modelVersion ||
      runtime.runtimeVersion !== lease.runtimeVersion
    ) {
      throw new ComputerUseError("model_not_ready", "Resolved vision versions disagree with the session lease");
    }

    const preferredProviders =
      runtime.manifest?.executionProviders && runtime.manifest.executionProviders.length > 0
        ? [...runtime.manifest.executionProviders]
        : ["cpu"];
    const loadRequest = buildGroundingLoadRequest(
      {
        runtimeRoot: runtime.runtimeRoot,
        runtimeVersion: runtime.runtimeVersion,
        modelRoot: model.runtimeRoot,
        modelVersion: model.runtimeVersion,
        manifest: model.modelManifest,
      },
      preferredProviders
    );
    if (!loadRequest) {
      throw new ComputerUseError("model_not_ready", "Grounding model calibration revision is not qualified");
    }

    const key = `${runtime.runtimeRoot}@${runtime.runtimeVersion}|${model.runtimeRoot}@${model.runtimeVersion}`;
    this.clearIdleTimer();
    if (!this.client.isLoaded || this.loadedKey !== key) {
      if (this.client.isLoaded) {
        await this.client.unload().catch(() => undefined);
      }
      await this.client.load(loadRequest);
      this.loadedKey = key;
    }

    const requestKey = `gnd_${randomUUID()}`;
    const bytes = new ArrayBuffer(image.bytes.byteLength);
    new Uint8Array(bytes).set(image.bytes);
    this.activeRequestKey = requestKey;
    try {
      const grounding = await this.client.ground({
        requestKey,
        generation: obs.metadata.generation,
        observationId,
        imageBytes: bytes,
        imageWidth: image.width,
        imageHeight: image.height,
        targetDescription,
        maxPixels: this.maxPixels,
      });
      // Supervisor validates generation, observation currency, absence/ambiguity,
      // and bounds, minting an opaque host target handle only on `resolved`.
      const registered = this.deps.supervisor.registerGroundingTarget(sessionId, grounding);
      return { targetHandle: registered.handle, source: "vision" };
    } finally {
      if (this.activeRequestKey === requestKey) {
        this.activeRequestKey = null;
      }
      this.armIdleUnload();
    }
  }

  /** Cancel any in-flight grounding and discard stale results for revoked generations. */
  cancelForGeneration(revokedGeneration: number): void {
    this.client.raiseGenerationFloor(revokedGeneration);
    if (this.activeRequestKey) {
      const key = this.activeRequestKey;
      this.activeRequestKey = null;
      this.client.cancel(key);
    }
  }

  /** Unload worker and clear timers cleanly. */
  async dispose(): Promise<void> {
    this.clearIdleTimer();
    this.loadedKey = null;
    this.activeRequestKey = null;
    await this.client.unload().catch(() => undefined);
  }

  private armIdleUnload(): void {
    this.clearIdleTimer();
    if (!this.client.isLoaded || this.idleUnloadMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.activeRequestKey !== null) return;
      this.loadedKey = null;
      void this.client.unload().catch(() => undefined);
    }, this.idleUnloadMs);
    if (typeof this.idleTimer === "object" && "unref" in this.idleTimer) {
      this.idleTimer.unref();
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}
