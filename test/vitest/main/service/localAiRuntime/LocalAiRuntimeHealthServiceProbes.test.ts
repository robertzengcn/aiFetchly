// Audit D04 (CU-INST-06/09/12/16; design §7.7): the health service only
// copied voice and embedding probes, so an injected grounding-onnxruntime
// probe was silently ignored and the installer refused to activate a
// perfectly healthy runtime ("No health probe registered"). Every injected
// probe must be registered; voice/embedding keep their defaults.
import { describe, it, expect, vi } from "vitest";
import { LocalAiRuntimeHealthService } from "@/service/localAiRuntime/LocalAiRuntimeHealthService";
import type { ResolvedLocalAiRuntime } from "@/entityTypes/localAiRuntimeTypes";

function resolved(runtimeId: ResolvedLocalAiRuntime["runtimeId"]): ResolvedLocalAiRuntime {
  return {
    runtimeId,
    runtimeVersion: "1.2.0",
    runtimeRoot: "/rt",
    manifest: {
      schemaVersion: 1,
      runtimeId,
      runtimeVersion: "1.2.0",
      platform: "win32",
      arch: "x64",
      electronVersion: "43.5.1",
      nodeModuleAbi: "140",
      entryModule: "onnxruntime-node",
      requiredFiles: ["manifest.json"],
      dependencies: {},
      build: { commit: "c", workflowRunId: "w", builtAt: "2026-01-01T00:00:00Z" },
    },
  } as ResolvedLocalAiRuntime;
}

describe("D04: LocalAiRuntimeHealthService registers every injected probe", () => {
  it("the reproduced defect: an injected grounding runtime probe is called", async () => {
    const probe = vi.fn(async () => ({ ok: true, details: { exports: "InferenceSession" } }));
    const service = new LocalAiRuntimeHealthService({ "grounding-onnxruntime": probe });
    const result = await service.check({ runtime: resolved("grounding-onnxruntime"), mode: "runtime_only", timeoutMs: 1_000 });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.details).toEqual({ exports: "InferenceSession" });
  });

  it("a failing grounding probe surfaces as a typed health failure with its message", async () : Promise<void> => {
    const service = new LocalAiRuntimeHealthService({
      "grounding-onnxruntime": async (): Promise<{ ok: boolean; errorMessage: string }> => ({ ok: false, errorMessage: "Native load failed: missing dml provider" }),
    });
    const result = await service.check({ runtime: resolved("grounding-onnxruntime"), mode: "runtime_only", timeoutMs: 1_000 });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("runtime_health_check_failed");
    expect(result.errorMessage).toContain("missing dml provider");
  });

  it("an injected probe overrides the default for its runtime, and other defaults survive", async () => {
    const voice = vi.fn(async () => ({ ok: true }));
    const service = new LocalAiRuntimeHealthService({ "voice-sherpa": voice });
    await service.check({ runtime: resolved("voice-sherpa"), mode: "runtime_only", timeoutMs: 1_000 });
    expect(voice).toHaveBeenCalledTimes(1);
    // embedding keeps its default probe (no "not registered" error).
    const embedding = await service.check({ runtime: resolved("embedding-xenova"), mode: "runtime_only", timeoutMs: 1_000 });
    expect(embedding.errorMessage ?? "").not.toMatch(/No health probe registered/);
  });
});
