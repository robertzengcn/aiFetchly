import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Capture registered handlers per channel.
const handlers = new Map<
  string,
  (event: unknown, raw: unknown) => Promise<unknown>
>();

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, h: (...args: unknown[]) => unknown) => {
      handlers.set(channel, h as never);
    },
  },
  app: { getPath: () => "/tmp/aifetchly", getVersion: () => "1.0.0" },
  BrowserWindow: class {},
}));

vi.mock("@/modules/Logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const tokenGetValue = vi.fn(() => "false");
vi.mock("@/modules/token", () => ({
  Token: class {
    constructor() {
      return { getValue: tokenGetValue };
    }
  },
}));

import {
  registerLocalAiRuntimeIpcHandlers,
  resolveCatalogSource,
  siblingCatalogUrl,
  createLocalAiRuntimeModule,
  disposeIdleWorkersForRuntime,
} from "@/main-process/communication/local-ai-runtime-ipc";
import { LOCAL_AI_RUNTIME_RELEASE } from "@/config/localAiRuntimeRelease";
import {
  LOCAL_AI_RUNTIME_STATUS,
  LOCAL_AI_RUNTIME_LIST,
  LOCAL_AI_RUNTIME_PREPARE_INSTALL,
  LOCAL_AI_RUNTIME_INSTALL,
  LOCAL_AI_RUNTIME_CANCEL_INSTALL,
  LOCAL_AI_RUNTIME_CHECK_UPDATE,
  LOCAL_AI_RUNTIME_REPAIR,
  LOCAL_AI_RUNTIME_REMOVE,
  LOCAL_AI_RUNTIME_PREPARE_INSTALL_SET,
  LOCAL_AI_RUNTIME_INSTALL_SET,
  LOCAL_AI_RUNTIME_LIST_GROUP,
} from "@/config/channellist";
import { LocalEmbeddingWorkerClient } from "@/service/embedding/LocalEmbeddingWorkerClient";
import { SherpaVoiceWorkerClient } from "@/service/aiChatVoice/SherpaVoiceWorkerClient";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyModule = any;

function makeStubModule(): AnyModule {
  return {
    listStatuses: vi.fn(async () => [
      {
        runtimeId: "voice-sherpa",
        state: "not_installed",
        platform: "linux",
        arch: "x64",
      },
    ]),
    getStatus: vi.fn(async (runtimeId: string) => ({
      runtimeId,
      state: "not_installed",
      platform: "linux",
      arch: "x64",
    })),
    prepareInstall: vi.fn(async (runtimeId: string) => ({
      operationId: "11111111-2222-4333-8444-555555555555",
      runtimeId,
      runtimeVersion: "1.0.0",
      archiveSizeBytes: 1,
      installedSizeBytes: 2,
      consentToken: "22222222-3333-4444-8555-666666666666",
      expiresAt: "2026-07-30T00:00:00Z",
    })),
    install: vi.fn(async (input: { operationId: string }) => ({
      operationId: input.operationId,
      runtimeId: "voice-sherpa",
      runtimeVersion: "1.0.0",
      activated: true,
    })),
    prepareInstallSet: vi.fn(async (runtimeIds: readonly string[]) => ({
      operationId: "44444444-4444-4555-8666-777777777777",
      entries: runtimeIds.map((runtimeId) => ({
        runtimeId,
        runtimeVersion: "1.2.0",
        identityHash: "a".repeat(64),
        downloadBytes: 10,
        installedBytes: 20,
      })),
      totalDownloadBytes: 10 * runtimeIds.length,
      totalInstalledBytes: 20 * runtimeIds.length,
      consentToken: "55555555-5555-4666-8777-888888888888",
      expiresAt: "2026-07-30T00:00:00Z",
    })),
    installSet: vi.fn(async (input: { operationId: string; consentToken: string }) => ({
      operationId: input.operationId,
      installed: [{ runtimeId: "grounding-onnxruntime", runtimeVersion: "1.2.0", activated: true }],
    })),
    cancelInstall: vi.fn(() => true),
    checkForUpdate: vi.fn(async () => null),
    repair: vi.fn(async (runtimeId: string) => ({
      operationId: "33333333-3333-4444-8555-666666666666",
      runtimeId,
      runtimeVersion: "1.0.0",
      activated: true,
    })),
    remove: vi.fn(async () => undefined),
  };
}

async function invoke(
  channel: string,
  raw: unknown
): Promise<{ status: boolean; msg: string; data: unknown }> {
  const h = handlers.get(channel);
  if (!h) throw new Error(`no handler for ${channel}`);
  return (await h({}, raw)) as { status: boolean; msg: string; data: unknown };
}

describe("local-ai-runtime catalog source", () => {
  const releaseBase = `https://github.com/robertzengcn/aiFetchly/releases/download/${LOCAL_AI_RUNTIME_RELEASE.releaseTag}`;

  afterEach(() => {
    delete process.env.AIFETCHLY_RUNTIME_CATALOG_URL;
    delete process.env.AIFETCHLY_RUNTIME_CATALOG_V2_URL;
    delete process.env.AIFETCHLY_RUNTIME_RELEASE_REPOSITORY;
    delete process.env.AIFETCHLY_RUNTIME_RELEASE_TAG;
  });

  it("defaults to the public GitHub release catalogs (v1 + the design's v2 sibling)", () => {
    expect(resolveCatalogSource()).toEqual({
      catalogUrl: `${releaseBase}/local-ai-runtimes.json`,
      catalogV2Url: `${releaseBase}/local-ai-runtimes.v2.json`,
      allowedHosts: ["github.com"],
    });
  });

  it("prefers an explicitly configured catalog URL and derives its v2 sibling", () => {
    process.env.AIFETCHLY_RUNTIME_CATALOG_URL =
      "https://downloads.example.test/catalog.json";
    expect(resolveCatalogSource()).toEqual({
      catalogUrl: "https://downloads.example.test/catalog.json",
      catalogV2Url: "https://downloads.example.test/local-ai-runtimes.v2.json",
      allowedHosts: ["downloads.example.test"],
    });
  });

  it("D09: a v2 override on another host is trusted for the v2 fetch", () => {
    process.env.AIFETCHLY_RUNTIME_CATALOG_URL =
      "https://downloads.example.test/catalog.json";
    process.env.AIFETCHLY_RUNTIME_CATALOG_V2_URL =
      "https://v2.example.test/local-ai-runtimes.v2.json";
    expect(resolveCatalogSource()).toEqual({
      catalogUrl: "https://downloads.example.test/catalog.json",
      catalogV2Url: "https://v2.example.test/local-ai-runtimes.v2.json",
      allowedHosts: ["downloads.example.test", "v2.example.test"],
    });
  });

  it("D09: a sibling of a query-string URL keeps the query and changes only the file", () => {
    expect(
      siblingCatalogUrl(
        "https://downloads.example.test/dir/catalog.json?token=abc",
        "local-ai-runtimes.v2.json"
      )
    ).toBe("https://downloads.example.test/dir/local-ai-runtimes.v2.json?token=abc");
    expect(siblingCatalogUrl("https://downloads.example.test/catalog", "catalog.v2.json")).toBe(
      "https://downloads.example.test/catalog.v2.json"
    );
  });

  it("D09: an explicit v1 URL without .json and a configured repository resolve both catalogs", () => {
    process.env.AIFETCHLY_RUNTIME_RELEASE_REPOSITORY = "owner/repo";
    process.env.AIFETCHLY_RUNTIME_RELEASE_TAG = "v9.9.9";
    const source = resolveCatalogSource();
    expect(source.catalogUrl).toBe(
      "https://github.com/owner/repo/releases/download/v9.9.9/local-ai-runtimes.json"
    );
    expect(source.catalogV2Url).toBe(
      "https://github.com/owner/repo/releases/download/v9.9.9/local-ai-runtimes.v2.json"
    );
    expect(source.allowedHosts).toEqual(["github.com"]);
  });
});

describe("local-ai-runtime IPC registration", () => {
  let stub: AnyModule;

  beforeEach(() => {
    handlers.clear();
    stub = makeStubModule();
    registerLocalAiRuntimeIpcHandlers(
      () => null,
      () => stub
    );
  });

  it("registers all component-management channels", () => {
    for (const channel of [
      LOCAL_AI_RUNTIME_LIST,
      LOCAL_AI_RUNTIME_STATUS,
      LOCAL_AI_RUNTIME_PREPARE_INSTALL,
      LOCAL_AI_RUNTIME_INSTALL,
      LOCAL_AI_RUNTIME_CANCEL_INSTALL,
      LOCAL_AI_RUNTIME_REPAIR,
      LOCAL_AI_RUNTIME_REMOVE,
    ]) {
      expect(handlers.has(channel)).toBe(true);
    }
  });

  it("T07: registers the install-set and grouped component channels", () => {
    for (const channel of [
      LOCAL_AI_RUNTIME_PREPARE_INSTALL_SET,
      LOCAL_AI_RUNTIME_INSTALL_SET,
      LOCAL_AI_RUNTIME_LIST_GROUP,
    ]) {
      expect(handlers.has(channel)).toBe(true);
    }
  });

  it("R07: grounding (v2 catalog) ids pass every per-runtime channel end to end", async () => {
    // Status, ordinary prepare/install, update check, repair and remove must
    // accept the v2 ids at the IPC boundary; a v1-only id schema used to make
    // every grounding operation unreachable from the renderer.
    const status = await invoke(LOCAL_AI_RUNTIME_STATUS, { runtimeId: "grounding-onnxruntime" });
    expect(status.status).toBe(true);
    expect(stub.getStatus).toHaveBeenCalledWith("grounding-onnxruntime");

    const prepared = await invoke(LOCAL_AI_RUNTIME_PREPARE_INSTALL, {
      runtimeId: "grounding-model-gui-actor-2b-int4",
    });
    expect(prepared.status).toBe(true);
    expect(stub.prepareInstall).toHaveBeenCalledWith("grounding-model-gui-actor-2b-int4");

    const installed = await invoke(LOCAL_AI_RUNTIME_INSTALL, {
      operationId: "11111111-2222-4333-8444-555555555555",
      runtimeId: "grounding-model-gui-actor-2b-int4",
      expectedRuntimeVersion: "0.9.0",
      consentToken: "22222222-3333-4444-8555-666666666666",
    });
    expect(installed.status).toBe(true);
    expect(stub.install).toHaveBeenCalledWith({
      operationId: "11111111-2222-4333-8444-555555555555",
      runtimeId: "grounding-model-gui-actor-2b-int4",
      expectedRuntimeVersion: "0.9.0",
      consentToken: "22222222-3333-4444-8555-666666666666",
    });

    const update = await invoke(LOCAL_AI_RUNTIME_CHECK_UPDATE, { runtimeId: "grounding-onnxruntime" });
    expect(update.status).toBe(true);
    const repaired = await invoke(LOCAL_AI_RUNTIME_REPAIR, { runtimeId: "grounding-onnxruntime" });
    expect(repaired.status).toBe(true);
    expect(stub.repair).toHaveBeenCalledWith("grounding-onnxruntime");
    const removed = await invoke(LOCAL_AI_RUNTIME_REMOVE, {
      runtimeId: "grounding-model-gui-actor-2b-fp16",
      removeModels: true,
    });
    expect(removed.status).toBe(true);
    expect(stub.remove).toHaveBeenCalledWith({ runtimeId: "grounding-model-gui-actor-2b-fp16", removeModels: true });
  });

  it("T07: prepare-install-set routes the runtime ids to the module and returns the offer", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_PREPARE_INSTALL_SET, {
      runtimeIds: ["grounding-onnxruntime", "grounding-model-gui-actor-2b-int4"],
    });
    expect(res.status).toBe(true);
    expect(stub.prepareInstallSet).toHaveBeenCalledWith(["grounding-onnxruntime", "grounding-model-gui-actor-2b-int4"]);
    const offer = res.data as { totalDownloadBytes: number; entries: unknown[] };
    expect(offer.entries).toHaveLength(2);
    expect(offer.totalDownloadBytes).toBe(20);
  });

  it("T07: prepare-install-set rejects an empty list, unknown ids and v1-only runtimes", async () => {
    for (const bad of [{ runtimeIds: [] }, { runtimeIds: ["evil"] }, { runtimeIds: ["voice-sherpa"] }]) {
      const res = await invoke(LOCAL_AI_RUNTIME_PREPARE_INSTALL_SET, bad);
      expect(res.status).toBe(false);
    }
    expect(stub.prepareInstallSet).not.toHaveBeenCalled();
  });

  it("T07: install-set routes operation id and consent token", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_INSTALL_SET, {
      operationId: "44444444-4444-4555-8666-777777777777",
      consentToken: "55555555-5555-4666-8777-888888888888",
    });
    expect(res.status).toBe(true);
    expect(stub.installSet).toHaveBeenCalledWith({
      operationId: "44444444-4444-4555-8666-777777777777",
      consentToken: "55555555-5555-4666-8777-888888888888",
    });
    expect((res.data as { installed: unknown[] }).installed).toHaveLength(1);
  });

  it("T07: install-set rejects malformed ids", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_INSTALL_SET, { operationId: "nope", consentToken: "55555555-5555-4666-8777-888888888888" });
    expect(res.status).toBe(false);
    expect(stub.installSet).not.toHaveBeenCalled();
  });

  it("T07: an install set is cancelled through the same operation cancel channel", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_CANCEL_INSTALL, { operationId: "44444444-4444-4555-8666-777777777777" });
    expect(res.status).toBe(true);
    expect(stub.cancelInstall).toHaveBeenCalledWith("44444444-4444-4555-8666-777777777777");
  });

  it("T07: list-group returns the grouped component statuses (local vision group)", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_LIST_GROUP, { groupId: "computer-use" });
    expect(res.status).toBe(true);
    expect(stub.listStatuses).toHaveBeenCalledWith("computer-use");
  });

  it("T07: list-group rejects an unknown group", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_LIST_GROUP, { groupId: "bogus" });
    expect(res.status).toBe(false);
    expect(stub.listStatuses).not.toHaveBeenCalledWith("bogus");
  });

  it("routes status to module.getStatus", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_STATUS, {
      runtimeId: "voice-sherpa",
    });
    expect(res.status).toBe(true);
    expect(stub.getStatus).toHaveBeenCalledWith("voice-sherpa");
    expect((res.data as { runtimeId: string }).runtimeId).toBe("voice-sherpa");
  });

  it("rejects invalid status input with status:false", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_STATUS, { runtimeId: "evil" });
    expect(res.status).toBe(false);
    expect(res.data).toBeNull();
    expect(stub.getStatus).not.toHaveBeenCalled();
  });

  // Pins zod v4's stricter RFC 9562 uuid validation at the IPC boundary:
  // the pre-migration fixture UUIDs (variant nibble "4") must be rejected.
  it("rejects non-RFC-9562 operationId/consentToken (zod v4 strict uuid)", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_INSTALL, {
      operationId: "11111111-2222-3333-4444-555555555555", // invalid variant nibble
      runtimeId: "voice-sherpa",
      expectedRuntimeVersion: "1.0.0",
      consentToken: "22222222-3333-4444-5555-666666666666",
    });
    expect(res.status).toBe(false);
    expect(stub.install).not.toHaveBeenCalled();
  });

  it("routes install with full consent payload", async () => {
    const payload = {
      operationId: "11111111-2222-4333-8444-555555555555",
      runtimeId: "voice-sherpa",
      expectedRuntimeVersion: "1.0.0",
      consentToken: "22222222-3333-4444-8555-666666666666",
    };
    const res = await invoke(LOCAL_AI_RUNTIME_INSTALL, payload);
    expect(res.status).toBe(true);
    expect(stub.install).toHaveBeenCalledWith(payload);
  });

  it("cancel wraps the boolean in { cancelled }", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_CANCEL_INSTALL, {
      operationId: "11111111-2222-4333-8444-555555555555",
    });
    expect(res.status).toBe(true);
    expect(res.data).toEqual({ cancelled: true });
  });

  it("remove wraps into { removed: true }", async () => {
    const res = await invoke(LOCAL_AI_RUNTIME_REMOVE, {
      runtimeId: "voice-sherpa",
      removeModels: false,
    });
    expect(res.status).toBe(true);
    expect(res.data).toEqual({ removed: true });
    expect(stub.remove).toHaveBeenCalledWith({
      runtimeId: "voice-sherpa",
      removeModels: false,
    });
  });

  it("calls the module factory eagerly at registration time (not lazily on first IPC call)", () => {
    handlers.clear();
    const factory = vi.fn(() => makeStubModule());
    registerLocalAiRuntimeIpcHandlers(() => null, factory);
    // Regression: the factory must be called immediately so
    // installWorkerRuntimeResolvers wires workerPathResolver before
    // any document upload IPC handler runs.
    expect(factory).toHaveBeenCalledTimes(1);
  });
});

describe("createLocalAiRuntimeModule disposeIdleWorker wiring", () => {
  afterEach(() => {
    LocalEmbeddingWorkerClient.resetInstance();
    SherpaVoiceWorkerClient.resetInstance();
    vi.restoreAllMocks();
  });

  it("disposeIdleWorkersForRuntime disposes embedding-xenova worker client", async () => {
    const disposeSpy = vi.spyOn(
      LocalEmbeddingWorkerClient.getInstance(),
      "dispose"
    );
    await disposeIdleWorkersForRuntime("embedding-xenova");
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it("disposeIdleWorkersForRuntime disposes voice-sherpa worker client", async () => {
    const disposeSpy = vi.spyOn(
      SherpaVoiceWorkerClient.getInstance(),
      "dispose"
    );
    await disposeIdleWorkersForRuntime("voice-sherpa");
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it("disposeIdleWorkersForRuntime is a no-op for unknown runtime ids", async () => {
    const disposeEmbedding = vi.spyOn(
      LocalEmbeddingWorkerClient.getInstance(),
      "dispose"
    );
    const disposeVoice = vi.spyOn(
      SherpaVoiceWorkerClient.getInstance(),
      "dispose"
    );
    await disposeIdleWorkersForRuntime(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      "unknown-runtime" as any
    );
    expect(disposeEmbedding).not.toHaveBeenCalled();
    expect(disposeVoice).not.toHaveBeenCalled();
  });

  it("createLocalAiRuntimeModule wires disposeIdleWorkersForRuntime without disposing at construction", async () => {
    LocalEmbeddingWorkerClient.resetInstance();
    const disposeSpy = vi.spyOn(
      LocalEmbeddingWorkerClient.getInstance(),
      "dispose"
    );
    const module = createLocalAiRuntimeModule(() => null);
    expect(module).toBeDefined();
    expect(disposeSpy).not.toHaveBeenCalled();
  });
});
