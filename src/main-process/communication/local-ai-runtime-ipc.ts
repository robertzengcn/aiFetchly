// src/main-process/communication/local-ai-runtime-ipc.ts
import { app, type BrowserWindow } from "electron";
import os from "node:os";
import { z } from "zod";
import {
  LOCAL_AI_RUNTIME_LIST,
  LOCAL_AI_RUNTIME_STATUS,
  LOCAL_AI_RUNTIME_PREPARE_INSTALL,
  LOCAL_AI_RUNTIME_INSTALL,
  LOCAL_AI_RUNTIME_CANCEL_INSTALL,
  LOCAL_AI_RUNTIME_CHECK_UPDATE,
  LOCAL_AI_RUNTIME_REPAIR,
  LOCAL_AI_RUNTIME_REMOVE,
  LOCAL_AI_RUNTIME_PREPARE_INSTALL_SET,
  LOCAL_AI_RUNTIME_INSTALL_SET,
  LOCAL_AI_RUNTIME_LIST_GROUP,
  LOCAL_AI_RUNTIME_PROGRESS,
} from "@/config/channellist";
import { LOCAL_AI_RUNTIME_RELEASE } from "@/config/localAiRuntimeRelease";
import { lazySchema } from "@/utils/lazySchema";
import { registerValidatedHandler } from "@/main-process/communication/_shared/registerValidatedHandler";
import {
  runtimeStatusInputSchema,
  runtimePrepareInstallInputSchema,
  runtimeInstallInputSchema,
  runtimeCancelInputSchema,
  runtimePrepareInstallSetInputSchema,
  runtimeInstallSetInputSchema,
  runtimeListGroupInputSchema,
  runtimeCheckUpdateInputSchema,
  runtimeRemoveInputSchema,
} from "@/schemas/ipc/localAiRuntime";
import { LocalAiRuntimeModule } from "@/modules/LocalAiRuntimeModule";
import type { LocalAiRuntimeCatalogV2, LocalAiRuntimeId } from "@/entityTypes/localAiRuntimeTypes";
import { LocalAiRuntimePathService } from "@/service/localAiRuntime/LocalAiRuntimePathService";
import { LocalAiRuntimeStateStore } from "@/service/localAiRuntime/LocalAiRuntimeStateStore";
import { LocalAiRuntimeCatalogService } from "@/service/localAiRuntime/LocalAiRuntimeCatalogService";
import { LocalAiRuntimeCompatibilityService } from "@/service/localAiRuntime/LocalAiRuntimeCompatibilityService";
import { LocalAiRuntimeDownloadService } from "@/service/localAiRuntime/LocalAiRuntimeDownloadService";
import { LocalAiRuntimeResolver } from "@/service/localAiRuntime/LocalAiRuntimeResolver";
import { LocalAiRuntimeOperationCoordinator } from "@/service/localAiRuntime/LocalAiRuntimeOperationCoordinator";
import { LocalAiRuntimeHealthService } from "@/service/localAiRuntime/LocalAiRuntimeHealthService";
import { LocalAiRuntimeFileSetDownloadService } from "@/service/localAiRuntime/LocalAiRuntimeFileSetDownloadService";
import { probeGroundingModel } from "@/service/computerUse/ComputerUseGroundingProbe";
import { createGroundingWorkerProcessFactory } from "@/main-process/communication/computer-use-grounding-worker";
import { DisposableVoiceRuntimeProbe } from "@/service/localAiRuntime/DisposableVoiceRuntimeProbe";
import { RUNTIME_CATALOG_CACHE_TTL_MS } from "@/service/localAiRuntime/localAiRuntimeConstants";
import { SherpaVoiceWorkerClient } from "@/service/aiChatVoice/SherpaVoiceWorkerClient";
import { LocalEmbeddingWorkerClient } from "@/service/embedding/LocalEmbeddingWorkerClient";
import type { LocalAiRuntimeModule as ModuleType } from "@/modules/LocalAiRuntimeModule";

const noInputSchema = lazySchema(() => z.unknown());

/**
 * Dispose the idle worker client for a runtime whose version just changed
 * (design §22.2). Shipping a new runtime version (install/upgrade/repair)
 * must not leave a running worker pinned to the old version root; the next
 * fork re-resolves through LocalAiRuntimeResolver and picks up the new path.
 * Extracted so it can be unit-tested without constructing the full module.
 */
export function disposeIdleWorkersForRuntime(
  runtimeId: LocalAiRuntimeId
): Promise<void> {
  if (runtimeId === "embedding-xenova") {
    LocalEmbeddingWorkerClient.getInstance().dispose();
  } else if (runtimeId === "voice-sherpa") {
    SherpaVoiceWorkerClient.getInstance().dispose();
  }
  return Promise.resolve();
}

/**
 * Resolve the runtime catalog source (design §11.1 / FR-5):
 *   1. AIFETCHLY_RUNTIME_CATALOG_URL build config
 *   2. GitHub Release catalog for the public distribution
 *
 * Runtime archives and the catalog are published together as GitHub Release
 * assets by local-ai-runtime-release.yml. The catalog contains immutable URLs
 * for the platform-specific archives.
 */
export function resolveCatalogSource(): {
  catalogUrl: string;
  catalogV2Url: string;
  allowedHosts: string[];
} {
  const explicit = process.env.AIFETCHLY_RUNTIME_CATALOG_URL?.trim();
  const explicitV2 = process.env.AIFETCHLY_RUNTIME_CATALOG_V2_URL?.trim();
  const repository =
    process.env.AIFETCHLY_RUNTIME_RELEASE_REPOSITORY?.trim() ||
    "robertzengcn/aiFetchly";
  const releaseTag =
    process.env.AIFETCHLY_RUNTIME_RELEASE_TAG?.trim() ||
    LOCAL_AI_RUNTIME_RELEASE.releaseTag;
  const releaseBase = `https://github.com/${repository}/releases/download/${encodeURIComponent(
    releaseTag
  )}`;
  const catalogUrl = explicit || `${releaseBase}/local-ai-runtimes.json`;
  // T07 / D09: the v2 document (native ONNX runtime + grounding models) is
  // published beside the v1 catalog — design §7.10 names it
  // `local-ai-runtimes.v2.json` — unless configured explicitly. A sibling of
  // an explicitly configured v1 URL is derived through the URL pathname so a
  // query string never leaks into the filename.
  const catalogV2Url =
    explicitV2 ||
    (explicit
      ? siblingCatalogUrl(explicit, "local-ai-runtimes.v2.json")
      : `${releaseBase}/local-ai-runtimes.v2.json`);
  // GitHub redirects release assets to objects.githubusercontent.com. Downloads
  // remain HTTPS-validated by LocalAiRuntimeDownloadService.
  const allowedHosts = [catalogUrl, catalogV2Url].flatMap((url) => {
    try {
      return [new URL(url).host];
    } catch {
      // The catalog service reports malformed configured URLs clearly.
      return [];
    }
  });
  return { catalogUrl, catalogV2Url, allowedHosts: [...new Set(allowedHosts)] };
}

/** `https://h/dir/catalog.json?x=1` → `https://h/dir/<sibling>?x=1`. */
export function siblingCatalogUrl(source: string, siblingFileName: string): string {
  const parsed = new URL(source);
  const segments = parsed.pathname.split("/");
  segments[segments.length - 1] = siblingFileName;
  parsed.pathname = segments.join("/");
  return parsed.toString();
}

export function createLocalAiRuntimeModule(
  getWindow: () => BrowserWindow | null
): ModuleType {
  const paths = new LocalAiRuntimePathService(app.getPath("userData"));
  const state = new LocalAiRuntimeStateStore(paths);
  const { catalogUrl, catalogV2Url, allowedHosts } = resolveCatalogSource();
  const catalog = new LocalAiRuntimeCatalogService(
    { catalogUrl, catalogV2Url, allowedHosts, cacheTtlMs: RUNTIME_CATALOG_CACHE_TTL_MS },
    state
  );
  const compatibility = new LocalAiRuntimeCompatibilityService();
  // Downloads use the catalog entries' URLs (e.g. GitHub release hosts), which
  // differ from the catalog host. The validated catalog IS the trust root, so
  // allowlisting the catalog host for downloads would wrongly reject every
  // archive. HTTPS-per-hop + no-credentials is still enforced by the downloader.
  const download = new LocalAiRuntimeDownloadService({
    enforceHttps: true,
    allowedHosts: [],
  });
  // The project narrows Electron's `app` type; read the version defensively.
  const appInfo = app as {
    getName(): string;
    getPath(p: string): string;
    getVersion?(): string;
  };
  const target = {
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron ?? "",
    nodeModuleAbi: String(process.versions.modules ?? ""),
    appVersion: appInfo.getVersion?.() ?? "0.0.0",
  };
  const resolver = new LocalAiRuntimeResolver(paths, state, target);
  const coordinator = new LocalAiRuntimeOperationCoordinator();
  // Voice probe runs in a disposable utility process so the native addon is
  // never loaded (and file-locked) in THIS main process — otherwise the
  // staging -> versionRoot rename fails with EPERM on Windows. The embedding
  // probe stays the default in-process check (it only stat()s the worker entry,
  // no native dlopen). See DisposableVoiceRuntimeProbe + design §19.
  const voiceProbe = new DisposableVoiceRuntimeProbe();
  const health = new LocalAiRuntimeHealthService({
    "voice-sherpa": (runtime, mode, signal) =>
      voiceProbe.run(runtime, mode, signal),
    // Audit D04: the native ONNX runtime is probed the same way — the
    // disposable worker requires onnxruntime-node and checks InferenceSession,
    // so a package that cannot load its native binding never activates.
    "grounding-onnxruntime": (runtime, mode, signal) =>
      voiceProbe.run(runtime, mode, signal),
  });
  const runtimeModule = new LocalAiRuntimeModule({
    paths,
    state,
    catalog,
    compatibility,
    download,
    resolver,
    coordinator,
    health,
    target,
    publishProgress: (progress): void => {
      const win = getWindow();
      const safeWin = win as {
        isDestroyed(): boolean;
        webContents: { send(channel: string, data: unknown): void };
      } | null;
      if (safeWin && !safeWin.isDestroyed()) {
        safeWin.webContents.send(LOCAL_AI_RUNTIME_PROGRESS, progress);
      }
    },
    // Dispose idle embedding/voice workers so the next fork picks up the new
    // runtime version after install/upgrade (design §22.2).
    disposeIdleWorker: disposeIdleWorkersForRuntime,
    // T07: the v2 catalog (native ONNX runtime + grounding models) and the
    // resumable file-set downloader make install sets reachable in production;
    // the v1 embedding/voice path above is unchanged.
    getCatalogV2: async (): Promise<LocalAiRuntimeCatalogV2> => catalog.getCatalogV2(),
    fileSetDownload: new LocalAiRuntimeFileSetDownloadService(paths, {
      enforceHttps: true,
    }),
    totalMemoryBytes: (): number => os.totalmem(),
    // Audit B07: a grounding model is probed in a fresh worker (against the
    // resolved ONNX runtime root) before it becomes active.
    // Audit D05: the module hands the VALIDATED candidate manifest to the
    // probe — the version directory still holds the producer manifest.json
    // at this point, so reading it back with the installed-record schema
    // found nothing and the probe bailed out before forking the worker.
    probeModel: async ({ runtimeVersion, versionRoot, manifest }): Promise<boolean> => {
      const runtime = await resolver.resolve("grounding-onnxruntime");
      if (!runtime) return false;
      // Audit D06: the probe also grounds the packaged health fixture.
      return probeGroundingModel(createGroundingWorkerProcessFactory(), {
        runtimeRoot: runtime.runtimeRoot,
        runtimeVersion: runtime.runtimeVersion,
        modelRoot: versionRoot,
        modelVersion: runtimeVersion,
        manifest,
      });
    },
  });
  // Audit B07: complete or clear deferred activations a restart interrupted.
  void runtimeModule
    .reconcilePendingActivations()
    .catch((error: unknown) =>
      console.warn(
        "[local-ai-runtime] pending activation reconcile failed:",
        error instanceof Error ? error.message : String(error)
      )
    );

  // Composition (design §13.1): wire downloaded-runtime resolution into the
  // voice + embedding worker client singletons so inference loads from the
  // active runtime. Voice uses the runtime root (scoped sherpa createRequire);
  // embedding forks the runtime's worker.js entry point. Both fall back to the
  // bundled packages when no runtime is installed (FR-17). Guarded so a failure
  // to obtain a singleton (e.g. in a non-main process context) never blocks the
  // runtime manager itself.
  installWorkerRuntimeResolvers(runtimeModule);

  return runtimeModule;
}

/**
 * Install the LocalAiRuntimeModule-backed resolvers on the voice + embedding
 * worker client singletons. Idempotent and best-effort.
 */
function installWorkerRuntimeResolvers(runtimeModule: ModuleType): void {
  // Voice: resolve the active voice-sherpa runtime root.
  try {
    SherpaVoiceWorkerClient.getInstance().setRuntimeRootResolver(async () => {
      const resolved = await runtimeModule.resolveForUse("voice-sherpa");
      return resolved?.runtimeRoot ?? null;
    });
  } catch (error) {
    console.warn(
      "[local-ai-runtime] Could not install voice runtime resolver:",
      error instanceof Error ? error.message : String(error)
    );
  }

  // Embedding: resolve the active embedding-xenova worker entry path.
  try {
    LocalEmbeddingWorkerClient.getInstance().setWorkerPathResolver(async () => {
      const resolved = await runtimeModule.resolveForUse("embedding-xenova");
      return resolved?.entryPath ?? null;
    });
  } catch (error) {
    console.warn(
      "[local-ai-runtime] Could not install embedding runtime resolver:",
      error instanceof Error ? error.message : String(error)
    );
  }
}

/**
 * Register local AI runtime IPC handlers. These are component-management
 * operations, not hosted AI requests, so they use registerValidatedHandler
 * (design §20.3) — no AI-enabled gate. A module factory may be injected for
 * tests; the default builds the production composition.
 */
export function registerLocalAiRuntimeIpcHandlers(
  getWindow: () => BrowserWindow | null,
  moduleFactory?: (getWindow: () => BrowserWindow | null) => ModuleType
): void {
  const module = moduleFactory
    ? moduleFactory(getWindow)
    : createLocalAiRuntimeModule(getWindow);

  registerValidatedHandler(LOCAL_AI_RUNTIME_LIST, noInputSchema, async () => {
    return module.listStatuses();
  });

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_STATUS,
    runtimeStatusInputSchema,
    async (input) => {
      return module.getStatus(input.runtimeId);
    }
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_PREPARE_INSTALL,
    runtimePrepareInstallInputSchema,
    async (input) => module.prepareInstall(input.runtimeId)
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_INSTALL,
    runtimeInstallInputSchema,
    async (input) => {
      return module.install(input);
    }
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_CANCEL_INSTALL,
    runtimeCancelInputSchema,
    async (input) => {
      // Covers install sets too: each set entry holds an operation lease.
      return { cancelled: module.cancelInstall(input.operationId) };
    }
  );

  // ---- T07: install sets and grouped component management ----
  registerValidatedHandler(
    LOCAL_AI_RUNTIME_PREPARE_INSTALL_SET,
    runtimePrepareInstallSetInputSchema,
    async (input) => module.prepareInstallSet(input.runtimeIds)
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_INSTALL_SET,
    runtimeInstallSetInputSchema,
    async (input) => module.installSet(input)
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_LIST_GROUP,
    runtimeListGroupInputSchema,
    async (input) => module.listStatuses(input.groupId)
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_CHECK_UPDATE,
    runtimeCheckUpdateInputSchema,
    async (input) => {
      return module.checkForUpdate(input.runtimeId);
    }
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_REPAIR,
    runtimeStatusInputSchema,
    async (input) => {
      return module.repair(input.runtimeId);
    }
  );

  registerValidatedHandler(
    LOCAL_AI_RUNTIME_REMOVE,
    runtimeRemoveInputSchema,
    async (input) => {
      await module.remove({
        runtimeId: input.runtimeId,
        removeModels: input.removeModels ?? false,
      });
      return { removed: true };
    }
  );
}
