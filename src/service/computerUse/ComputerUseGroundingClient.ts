/**
 * ComputerUseGroundingClient — the host side of the grounding worker
 * protocol (design §5.6; audit A09/A10).
 *
 * Owns the worker process: load with the leased runtime/model version
 * roots, forward ground requests (single in flight), discard stale-session
 * results, and kill the worker when a run cannot be stopped promptly —
 * model reload is the cost of a guaranteed stop.
 *
 * Audit A10: replies are correlated by worker instance + request key. A
 * late reply for a cancelled/finished request can never resolve or reject a
 * newer one, and callbacks from a superseded worker (after unload/reload)
 * are ignored. Reply timeouts and cancels arm a bounded watchdog that kills
 * the worker outright when the run cannot be confirmed stopped.
 *
 * Audit A09: Electron's `UtilityProcess.postMessage` accepts
 * `MessagePortMain[]` in its transfer list — NOT Web-Worker `Transferable`
 * ArrayBuffers. Image bytes are structured-clone copied (never transferred
 * zero-copy); they are still never logged or persisted.
 */
import {
  ComputerUseError,
  type ComputerUseSessionGeneration,
  type GroundingModelIdentity,
  type GroundingResult,
  type GroundingWorkerError,
  type GroundingWorkerErrorCode,
  type GroundingWorkerLoadRequest,
  type GroundingWorkerLoadResult,
  type GroundingWorkerOutboundMessage,
} from "@/entityTypes/computerUseTypes";
import {
  validateLoadedReply,
  validateResultReply,
  type LoadedBinding,
} from "@/childprocess/computer-use/grounding/GroundingReplyValidation";
import {
  GroundingAdapterError,
} from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

/** Structural seam over Electron's utilityProcess child. */
export interface GroundingWorkerProcess {
  postMessage(message: unknown): void;
  on(event: "message", listener: (message: unknown) => void): void;
  once(event: "exit", listener: (code: number) => void): void;
  kill(): void | boolean;
}

export type GroundingWorkerFactory = () => GroundingWorkerProcess;

export interface GroundingClientOptions {
  /** Milliseconds to wait for load/ground replies. Default 120 s. */
  readonly replyTimeoutMs?: number;
  /**
   * Grace period after a cancel for the worker to confirm the run stopped
   * before the watchdog kills it (PRD stop budget: ≤1 s).
   */
  readonly cancelWatchdogMs?: number;
  /** T03/R03: invoked when the active worker exits unexpectedly (not via unload/killNow). */
  readonly onWorkerFailed?: (reason: string) => void;
}

interface PendingGround {
  readonly requestKey: string;
  readonly workerId: number;
  /** Identity correlation (audit F08): replies must match ALL of these. */
  readonly generation: number;
  readonly observationId: string;
  resolve: (value: GroundingResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Watchdog armed by cancel(); kills the worker if the run won't stop. */
  watchdog: ReturnType<typeof setTimeout> | null;
  readonly promise: Promise<GroundingResult>;
}

interface PendingLoad {
  readonly workerId: number;
  resolve: (value: GroundingWorkerLoadResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  readonly promise: Promise<GroundingWorkerLoadResult>;
}

export interface GroundingRequestInput {
  readonly requestKey: string;
  readonly generation: ComputerUseSessionGeneration;
  readonly observationId: string;
  readonly imageBytes: ArrayBuffer;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly targetDescription: string;
  readonly crop?: { x: number; y: number; width: number; height: number };
  readonly maxPixels: number;
}

export class ComputerUseGroundingClient {
  private worker: GroundingWorkerProcess | null = null;
  /** Monotonic worker instance id: callbacks from older ids are ignored. */
  private workerId = 0;
  private loadReply: PendingLoad | null = null;
  private readonly groundReplies = new Map<string, PendingGround>();
  private unloadReply: {
    resolve: () => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private readonly replyTimeoutMs: number;
  private readonly cancelWatchdogMs: number;
  private readonly onWorkerFailed: ((reason: string) => void) | undefined;
  /** Results for generations below this are discarded silently (§5.6). */
  private minimumGeneration = 0;
  /**
   * Audit F09: after a cancel the worker may still be mid-native-run; the
   * client is quarantined until the watchdog kills that worker and the
   * caller loads a fresh one, so no second request can overlap the old run.
   */
  private cancelling = false;
  /** B09: the identity + provider the loaded worker promised; results must repeat it. */
  private loaded: LoadedBinding | null = null;

  constructor(
    private readonly forkWorker: GroundingWorkerFactory,
    options: GroundingClientOptions = {}
  ) {
    this.replyTimeoutMs = options.replyTimeoutMs ?? 120_000;
    this.cancelWatchdogMs = options.cancelWatchdogMs ?? 1_000;
    this.onWorkerFailed = options.onWorkerFailed;
  }

  /** Identity of the loaded model, or null before load / after teardown (B09). */
  get loadedIdentity(): GroundingModelIdentity | null {
    return this.loaded?.identity ?? null;
  }

  /** Raise the generation floor: late old-session results are discarded. */
  raiseGenerationFloor(generation: ComputerUseSessionGeneration): void {
    if (generation > this.minimumGeneration) {
      this.minimumGeneration = generation;
    }
  }

  /** True while a cancelled run's worker is being torn down (audit F09). */
  get isCancelling(): boolean {
    return this.cancelling;
  }

  /** Load an adapter in the worker with the leased version roots. */
  async load(
    request: GroundingWorkerLoadRequest
  ): Promise<GroundingWorkerLoadResult> {
    if (this.worker) {
      throw new ComputerUseError("model_not_ready", "worker already loaded");
    }
    const worker = this.forkWorker();
    const workerId = ++this.workerId;
    this.worker = worker;
    this.cancelling = false; // fresh worker (audit F09)
    worker.on("message", (raw) => this.handleMessage(raw, workerId));
    worker.once("exit", (code) => this.handleExit(workerId, code));

    const reply = this.awaitLoadReply(workerId);
    this.loadReply = reply;
    try {
      worker.postMessage({ type: "load", payload: request });
    } catch (error) {
      this.loadReply = null;
      clearTimeout(reply.timer);
      this.destroyWorker();
      throw normalizeSpawnError(error);
    }
    try {
      return await reply.promise;
    } catch (error) {
      this.loadReply = null;
      this.destroyWorker();
      throw error;
    }
  }

  /**
   * Ground one image. Single in flight; concurrent requests fail fast with
   * `model_not_ready` until the current one settles.
   */
  async ground(request: GroundingRequestInput): Promise<GroundingResult> {
    const worker = this.worker;
    if (!worker) {
      throw new ComputerUseError("model_not_ready", "worker is not loaded");
    }
    if (this.cancelling) {
      // Audit F09: the previous run may still hold the native engine.
      throw new ComputerUseError(
        "model_not_ready",
        "a cancelled run is still terminating; load a fresh worker first"
      );
    }
    if (this.groundReplies.size > 0) {
      // Queue depth 1 (design §5.6): one run at a time, regardless of key.
      throw new ComputerUseError(
        "model_not_ready",
        "another grounding request is in flight"
      );
    }
    const workerId = this.workerId;
    const reply = this.awaitGroundReply(
      request.requestKey,
      workerId,
      request.generation,
      request.observationId
    );
    this.groundReplies.set(request.requestKey, reply);
    // Structured-clone copy (Electron postMessage transfer lists accept
    // MessagePortMain only — audit A09).
    try {
      worker.postMessage({
        type: "ground",
        payload: { ...request, imageBytes: request.imageBytes },
      });
    } catch (error) {
      this.groundReplies.delete(request.requestKey);
      clearTimeout(reply.timer);
      throw normalizeSpawnError(error);
    }
    try {
      return await reply.promise;
    } finally {
      this.groundReplies.delete(request.requestKey);
    }
  }

  /**
   * Cancel an in-flight request: notify the worker, reject the pending
   * promise, and arm a bounded watchdog that kills the worker outright if
   * the run cannot be confirmed stopped (audit A10).
   */
  cancel(requestKey: string): void {
    const reply = this.groundReplies.get(requestKey);
    if (!reply) return;
    // B09: a closed port must not skip the rejection, quarantine or watchdog
    // below — the worker is killed by the watchdog either way.
    try {
      this.worker?.postMessage({ type: "cancel", requestKey });
    } catch {
      /* port already closed: the watchdog path below still terminates it */
    }
    this.groundReplies.delete(requestKey);
    clearTimeout(reply.timer);
    if (reply.watchdog) clearTimeout(reply.watchdog);
    reply.reject(new ComputerUseError("execution_uncertain", "grounding cancelled"));
    // Audit F09: quarantine the client — no new native run may start on a
    // worker whose previous run may still be executing. The watchdog kills
    // that worker; only an explicit load() of a fresh worker unquarantines.
    this.cancelling = true;
    const cancelledWorkerId = reply.workerId;
    reply.watchdog = setTimeout(() => {
      if (this.workerId === cancelledWorkerId) {
        this.killNow();
      }
    }, this.cancelWatchdogMs);
    reply.watchdog.unref?.();
  }

  /** Graceful unload: releases sessions/memory and exits the worker. */
  async unload(): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    const reply = this.awaitUnloadReply();
    this.unloadReply = reply;
    try {
      worker.postMessage({ type: "unload" });
    } catch (error) {
      this.unloadReply = null;
      clearTimeout(reply.timer);
      this.destroyWorker();
      throw normalizeSpawnError(error);
    }
    await reply.promise.catch(() => undefined);
    this.destroyWorker();
  }

  /**
   * Immediate stop path: kill the worker outright. Used by the supervisor
   * when a run cannot be terminated promptly (≤1 s PRD target).
   */
  killNow(): void {
    this.rejectPending(
      new ComputerUseError("execution_uncertain", "grounding worker killed")
    );
    this.destroyWorker();
  }

  get isLoaded(): boolean {
    return this.worker !== null;
  }

  private handleMessage(raw: unknown, workerId: number): void {
    // Audit A10: callbacks from a superseded worker never touch new state.
    if (workerId !== this.workerId) return;
    const message = parseOutboundMessage(raw);
    if (!message) return; // malformed payload: ignore, never poison pending
    switch (message.type) {
      case "loaded":
        this.handleLoaded(message.payload, workerId);
        return;
      case "result":
        this.handleResult(message.payload, workerId);
        return;
      case "error":
        this.handleWorkerError(message.payload, workerId);
        return;
      case "unloaded":
        this.handleUnloaded();
        return;
    }
  }

  private handleLoaded(payload: GroundingWorkerLoadResult, workerId: number): void {
    const reply = this.loadReply;
    this.loadReply = null;
    if (!reply || reply.workerId !== workerId) return;
    clearTimeout(reply.timer);
    // B09: the loaded reply must carry the full identity tuple bound to
    // the active provider; a bare provider string is not a loaded model.
    try {
      const validated = validateLoadedReply(payload);
      this.loaded = validated.binding;
      reply.resolve(validated.result);
    } catch (error) {
      reply.reject(
        new ComputerUseError("model_not_ready", `loaded reply invalid: ${error instanceof Error ? error.message : String(error)}`)
      );
    }
  }

  private handleResult(payload: GroundingResult, workerId: number): void {
    const reply = this.groundReplies.get(payload.requestKey);
    if (!reply || reply.workerId !== workerId) return; // late reply for a finished/cancelled request
    this.groundReplies.delete(payload.requestKey);
    clearTimeout(reply.timer);
    if (reply.watchdog) clearTimeout(reply.watchdog);
    // Audit F08: identity correlation — a result must match the pending
    // request's generation AND observation before it can resolve anything.
    if (payload.generation !== reply.generation || payload.observationId !== reply.observationId) {
      reply.reject(
        new ComputerUseError("unknown_error", "grounding result failed identity or shape validation: request generation/observation correlation")
      );
      return;
    }
    const validated = this.validateResultShape(payload);
    if (validated instanceof ComputerUseError) {
      reply.reject(validated);
      return;
    }
    // Stale-generation discard: a late old-session result never reaches
    // the planner or creates a target handle.
    if (validated.generation <= this.minimumGeneration) {
      reply.reject(new ComputerUseError("target_stale", "result generation is stale"));
      return;
    }
    reply.resolve(validated);
  }

  /** B09: full shape + loaded-identity binding; a valid absence with no candidates passes. */
  private validateResultShape(payload: GroundingResult): GroundingResult | ComputerUseError {
    try {
      return validateResultReply(payload, requireBinding(this.loaded));
    } catch (error) {
      if (error instanceof GroundingAdapterError && error.adapterError.code === "model_not_ready") {
        return new ComputerUseError("model_not_ready", error.adapterError.message);
      }
      return new ComputerUseError(
        "unknown_error",
        `grounding result failed shape validation: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private handleWorkerError(payload: GroundingWorkerError, workerId: number): void {
    if (payload.requestKey === "load") {
      const reply = this.loadReply;
      this.loadReply = null;
      if (reply && reply.workerId === workerId) {
        clearTimeout(reply.timer);
        reply.reject(new ComputerUseError("model_not_ready", payload.message));
      }
      return;
    }
    const reply = this.groundReplies.get(payload.requestKey);
    if (!reply || reply.workerId !== workerId) return;
    this.groundReplies.delete(payload.requestKey);
    clearTimeout(reply.timer);
    if (reply.watchdog) clearTimeout(reply.watchdog);
    reply.reject(new ComputerUseError(mapWorkerError(payload.code), payload.message));
  }

  private handleUnloaded(): void {
    const reply = this.unloadReply;
    this.unloadReply = null;
    if (reply) {
      clearTimeout(reply.timer);
      reply.resolve();
    }
  }

  private handleExit(workerId: number, code: number): void {
    if (workerId !== this.workerId) return; // an OLD worker's exit
    const unexpected = this.worker !== null && this.unloadReply === null;
    this.worker = null;
    this.loaded = null;
    this.rejectPending(
      new ComputerUseError("backend_unavailable", "grounding worker exited")
    );
    if (unexpected) {
      this.onWorkerFailed?.(`grounding worker exited unexpectedly (code ${code})`);
    }
  }

  private rejectPending(error: Error): void {
    if (this.loadReply) {
      clearTimeout(this.loadReply.timer);
      this.loadReply.reject(error);
    }
    this.loadReply = null;
    for (const reply of this.groundReplies.values()) {
      clearTimeout(reply.timer);
      if (reply.watchdog) clearTimeout(reply.watchdog);
      reply.reject(error);
    }
    this.groundReplies.clear();
    if (this.unloadReply) {
      clearTimeout(this.unloadReply.timer);
      this.unloadReply.resolve();
    }
    this.unloadReply = null;
  }

  private destroyWorker(): void {
    const worker = this.worker;
    this.worker = null;
    this.loaded = null;
    if (worker) {
      try {
        worker.kill();
      } catch {
        /* already dead */
      }
    }
  }

  private awaitLoadReply(workerId: number): PendingLoad {
    let resolve!: (value: GroundingWorkerLoadResult) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<GroundingWorkerLoadResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const timer = setTimeout(() => {
      reject(new ComputerUseError("execution_uncertain", "grounding worker reply timed out"));
    }, this.replyTimeoutMs);
    timer.unref?.();
    return { workerId, resolve, reject, timer, promise };
  }

  private awaitGroundReply(
    requestKey: string,
    workerId: number,
    generation: number,
    observationId: string
  ): PendingGround {
    let resolve!: (value: GroundingResult) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<GroundingResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const timer = setTimeout(() => {
      // Timeout means the run is unaccounted for: kill the worker (audit A10).
      this.killNow();
      reject(new ComputerUseError("execution_uncertain", "grounding worker reply timed out"));
    }, this.replyTimeoutMs);
    timer.unref?.();
    return {
      requestKey,
      workerId,
      generation,
      observationId,
      resolve,
      reject,
      timer,
      watchdog: null,
      promise,
    };
  }

  private awaitUnloadReply(): {
    resolve: () => void;
    timer: ReturnType<typeof setTimeout>;
    promise: Promise<void>;
  } {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
      resolve = res;
    });
    const timer = setTimeout(resolve, this.replyTimeoutMs);
    timer.unref?.();
    return { resolve, timer, promise };
  }
}

/** Runtime shape validation of a worker reply (audit A10). Deep validation happens in the handler (B09). */
function parseOutboundMessage(raw: unknown): GroundingWorkerOutboundMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.type === "loaded" && typeof record.payload === "object" && record.payload !== null) {
    return raw as GroundingWorkerOutboundMessage;
  }
  if (record.type === "unloaded") return raw as GroundingWorkerOutboundMessage;
  if (record.type === "result") {
    const payload = record.payload as Record<string, unknown> | null;
    if (
      typeof payload === "object" &&
      payload !== null &&
      typeof payload.requestKey === "string" &&
      typeof payload.observationId === "string" &&
      typeof payload.generation === "number" &&
      Array.isArray(payload.candidates) &&
      typeof payload.transform === "object" &&
      payload.transform !== null
    ) {
      return raw as GroundingWorkerOutboundMessage;
    }
    return null;
  }
  if (record.type === "error") {
    const payload = record.payload as Record<string, unknown> | null;
    if (
      typeof payload === "object" &&
      payload !== null &&
      typeof payload.requestKey === "string" &&
      typeof payload.message === "string"
    ) {
      return raw as GroundingWorkerOutboundMessage;
    }
    return null;
  }
  return null;
}

/** A result can only arrive after a validated load; otherwise the worker is not ready (B09). */
function requireBinding(loaded: LoadedBinding | null): LoadedBinding {
  if (!loaded) {
    throw new GroundingAdapterError({
      code: "model_not_ready",
      message: "grounding result arrived before a validated loaded reply",
    });
  }
  return loaded;
}

function normalizeSpawnError(error: unknown): ComputerUseError {
  return new ComputerUseError(
    "backend_unavailable",
    `grounding worker post failed: ${
      error instanceof Error ? error.message : String(error)
    }`
  );
}

function mapWorkerError(
  code: GroundingWorkerErrorCode
): import("@/entityTypes/computerUseTypes").ComputerUseErrorCode {
  switch (code) {
    case "model_not_ready":
      return "model_not_ready";
    case "backend_unavailable":
      return "backend_unavailable";
    case "cancelled":
    case "timeout":
      return "execution_uncertain";
    case "memory":
      return "model_not_ready";
    case "request_invalid":
      return "coordinates_invalid";
    case "output_invalid":
    case "adapter_not_found":
    default:
      return "unknown_error";
  }
}
