// T01/T02: the supervisor's desktop adapter is whatever qualified backend the
// resolver returns; without one every desktop-facing call fails closed with
// backend_unavailable while teardown still completes. Grounding readiness is
// DERIVED from measured runtime/model statuses — never a constant.
import { describe, it, expect } from "vitest";
import {
  createBackendResolvingAdapter,
  deriveGroundingReadiness,
  excludeOwnWindows,
} from "@/service/computerUse/ComputerUseBackendResolution";
import {
  ComputerUseError,
  type ComputerUseDesktopAdapter,
  type ComputerUseObservation,
  type ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";
import type { LocalAiRuntimeStatus } from "@/entityTypes/localAiRuntimeTypes";

function status(runtimeId: string, state: LocalAiRuntimeStatus["state"]): LocalAiRuntimeStatus {
  return { runtimeId: runtimeId as LocalAiRuntimeStatus["runtimeId"], state, platform: "win32", arch: "x64" };
}

describe("T01: createBackendResolvingAdapter", () => {
  it("fails closed on every desktop-facing call while no backend resolves", async () => {
    const adapter = createBackendResolvingAdapter(async () => null);
    for (const call of [
      () : Promise<ComputerUseWindowInfo[]> => adapter.listWindows(),
      () : Promise<ComputerUseObservation> => adapter.observe("win-1"),
      () : Promise<{ readonly dispatchedAt: number; }> => adapter.dispatchInput({ actionKind: "click", targetHandle: "t", observationId: "o" }, { sessionId: "s", generation: 1, actionId: "a" }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "backend_unavailable" });
    }
    // Teardown hooks are no-ops so Stop always completes.
    await adapter.releaseHeldInput?.();
    await adapter.dispose?.();
    expect(await adapter.verify?.({ actionKind: "click", targetHandle: "t", observationId: "o" }, 1)).toBe(false);
  });

  it("a throwing resolver is backend_unavailable, never a crash", async () => {
    const adapter = createBackendResolvingAdapter(async () => {
      throw new Error("launch profile missing");
    });
    await expect(adapter.listWindows()).rejects.toBeInstanceOf(ComputerUseError);
  });

  it("delegates to the resolved backend and passes the B02 correlation context", async () => {
    const seen: unknown[] = [];
    const backend: ComputerUseDesktopAdapter = {
      listWindows: async () => [{ windowId: "w", title: "t", processName: "p", processId: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }],
      observe: async (_id, context) => {
        seen.push(context);
        return { metadata: { observationId: "o", generation: context?.generation ?? 1, capturedAt: 0, targetWindowId: "w", foregroundWindowId: null, targetBounds: { x: 0, y: 0, width: 1, height: 1 }, displayConfigurationKey: "d", expiresAt: 1 }, structuredText: "", elements: [] };
      },
      dispatchInput: async () => ({ dispatchedAt: 42 }),
    };
    const adapter = createBackendResolvingAdapter(async () => backend);
    expect((await adapter.listWindows())[0].windowId).toBe("w");
    await adapter.observe("w", { sessionId: "cus_1", generation: 3, requestId: "r" });
    expect(seen[0]).toEqual({ sessionId: "cus_1", generation: 3, requestId: "r" });
    expect(await adapter.dispatchInput({ actionKind: "click", targetHandle: "t", observationId: "o" }, { sessionId: "s", generation: 1, actionId: "a" })).toEqual({ dispatchedAt: 42 });
  });
});

describe("D01: one backend instance per binding", () => {
  function backend(name: string): { name: string; disposed: number; released: number; listWindows: () => Promise<{ windowId: string; title: string; processName: string; processId: number; bounds: { x: number; y: number; width: number; height: number; }; }[]>; observe: () => Promise<ComputerUseObservation>; dispatchInput: () => Promise<{ dispatchedAt: number; }>; releaseHeldInput: (this: { released: number; }) => Promise<void>; dispose: (this: { disposed: number; }) => Promise<void>; } {
    return {
      name,
      disposed: 0,
      released: 0,
      listWindows: async () => [{ windowId: name, title: name, processName: "", processId: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }],
      observe: async (): Promise<ComputerUseObservation> => {
        throw new Error("not used");
      },
      dispatchInput: async () => ({ dispatchedAt: 1 }),
      releaseHeldInput: async function (this: { released: number }): Promise<void> {
        this.released++;
      },
      dispose: async function (this: { disposed: number }): Promise<void> {
        this.disposed++;
      },
    };
  }

  it("the reproduced defect: a resolver that changes between operations never swaps the backend", async () => {
    const first = backend("first");
    const second = backend("second");
    let current = first;
    const adapter = createBackendResolvingAdapter(async () => current);
    expect((await adapter.listWindows())[0].windowId).toBe("first");
    // An update or revocation changes what the resolver would return now.
    current = second;
    await adapter.dispatchInput({ actionKind: "click", targetHandle: "t", observationId: "o" }, { sessionId: "s", generation: 1, actionId: "a" });
    await adapter.releaseHeldInput?.();
    await adapter.dispose?.();
    // Teardown ran on the bound instance; the replacement was never touched.
    expect(first).toMatchObject({ disposed: 1, released: 1 });
    expect(second).toMatchObject({ disposed: 0, released: 0 });
  });

  it("dispose ends the binding: the next session resolves again", async () => {
    const first = backend("first");
    const second = backend("second");
    let current = first;
    let resolutions = 0;
    const adapter = createBackendResolvingAdapter(async () => {
      resolutions++;
      return current;
    });
    await adapter.listWindows();
    await adapter.listWindows();
    expect(resolutions).toBe(1);
    await adapter.dispose?.();
    current = second;
    expect((await adapter.listWindows())[0].windowId).toBe("second");
    expect(resolutions).toBe(2);
    expect(first.disposed).toBe(1);
  });

  it("a failed resolution stays failed until teardown, then a later session may resolve", async () => {
    let available: ReturnType<typeof backend> | null = null;
    let resolutions = 0;
    const adapter = createBackendResolvingAdapter(async () => {
      resolutions++;
      return available;
    });
    await expect(adapter.listWindows()).rejects.toMatchObject({ code: "backend_unavailable" });
    await expect(adapter.listWindows()).rejects.toMatchObject({ code: "backend_unavailable" });
    expect(resolutions).toBe(1);
    await adapter.dispose?.();
    available = backend("late");
    expect((await adapter.listWindows())[0].windowId).toBe("late");
  });

  it("teardown before anything resolved touches no backend", async () => {
    let resolutions = 0;
    const adapter = createBackendResolvingAdapter(async () => {
      resolutions++;
      return null;
    });
    await adapter.releaseHeldInput?.();
    await adapter.dispose?.();
    expect(resolutions).toBe(0);
  });
});

describe("T01: deriveGroundingReadiness", () => {
  const ready = status("grounding-onnxruntime", "ready");
  const modelReady = status("grounding-model-gui-actor-2b-int4", "ready");

  it.each([
    ["non-Windows targets are unsupported", { platform: "darwin" as NodeJS.Platform, runtime: ready, model: modelReady, selectedModelId: "m" }, "unsupported_target"],
    ["no runtime status", { platform: "win32", runtime: null, model: modelReady, selectedModelId: "m" }, "runtime_required"],
    ["runtime not installed", { platform: "win32", runtime: status("grounding-onnxruntime", "not_installed"), model: modelReady, selectedModelId: "m" }, "runtime_required"],
    ["runtime installing", { platform: "win32", runtime: status("grounding-onnxruntime", "installing"), model: modelReady, selectedModelId: "m" }, "installing"],
    ["runtime corrupted", { platform: "win32", runtime: status("grounding-onnxruntime", "corrupted"), model: modelReady, selectedModelId: "m" }, "repair_required"],
    ["runtime incompatible", { platform: "win32", runtime: status("grounding-onnxruntime", "incompatible"), model: modelReady, selectedModelId: "m" }, "unsupported_target"],
    ["no model selected", { platform: "win32", runtime: ready, model: modelReady, selectedModelId: null }, "model_required"],
    ["model not installed", { platform: "win32", runtime: ready, model: status("grounding-model-gui-actor-2b-int4", "not_installed"), selectedModelId: "m" }, "model_required"],
    ["model installing", { platform: "win32", runtime: ready, model: status("grounding-model-gui-actor-2b-int4", "downloading"), selectedModelId: "m" }, "installing"],
    ["model incompatible", { platform: "win32", runtime: ready, model: status("grounding-model-gui-actor-2b-int4", "incompatible"), selectedModelId: "m" }, "model_incompatible"],
    ["everything ready", { platform: "win32", runtime: ready, model: modelReady, selectedModelId: "m" }, "ready"],
    ["ready stack with a runtime update", { platform: "win32", runtime: status("grounding-onnxruntime", "update_available"), model: modelReady, selectedModelId: "m" }, "update_available"],
    ["update available but model missing", { platform: "win32", runtime: status("grounding-onnxruntime", "update_available"), model: null, selectedModelId: "m" }, "model_required"],
  ])("%s → %s", (_label, input, expected) => {
    expect(deriveGroundingReadiness(input as never)).toBe(expected);
  });
});

describe("T01: excludeOwnWindows", () => {
  it("never offers an AiFetchly window as a target", () => {
    const windows = [
      { windowId: "a", title: "Excel", processName: "EXCEL", processId: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } },
      { windowId: "b", title: "AiFetchly", processName: "aifetchly", processId: 2, bounds: { x: 0, y: 0, width: 1, height: 1 } },
    ];
    expect(excludeOwnWindows(windows, new Set([process.pid, 2])).map((w) => w.windowId)).toEqual(["a"]);
  });
});
