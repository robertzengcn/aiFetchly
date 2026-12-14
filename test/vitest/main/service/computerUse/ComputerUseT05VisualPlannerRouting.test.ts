// test/vitest/main/service/computerUse/ComputerUseT05VisualPlannerRouting.test.ts
//
// T05 (CU-PLAN-01–08, CU-VISION-03, CU-PERM-02):
// - Bounded transient target-only images route ONLY through the sibling
//   `modelArtifacts` channel when visual planner is enabled, consent is current
//   for the live provider/model, AI is enabled, and the observation is not in
//   a sensitive/handoff state.
// - Ordinary tool JSON (`result`) NEVER carries `data:image/` or base64 bytes,
//   even when `modelArtifacts` carries a transient target image.
// - Revoking consent, changing provider, disabling AI, encountering a password
//   or handoff prompt, or exceeding the byte cap suppresses attachment immediately.
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  buildVisualPlannerImageArtifacts,
  MAX_VISUAL_PLANNER_IMAGE_BYTES,
} from "@/service/computerUse/ComputerUseSessionAuthority";
import {
  executeComputerUseToolForChat,
  type ComputerUseHostToolDeps,
} from "@/service/computerUse/ComputerUseHostTools";
import { VISUAL_PLANNER_POLICY_REVISION } from "@/service/computerUse/ComputerUsePlannerConsent";
import {
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerUseObservation,
} from "@/entityTypes/computerUseTypes";

const SESSION = "cus_00000000-0000-4000-8000-000000000001";
const TINY_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const TINY_PNG_SHA = createHash("sha256").update(TINY_PNG).digest("hex");
const TINY_PNG_B64 = TINY_PNG.toString("base64");

const PROVIDER = { provider: "openai", modelId: "gpt-4.1", supportsImageInput: true };
const CONSENTED_SETTINGS = {
  ...DEFAULT_COMPUTER_USE_SETTINGS,
  visualPlannerEnabled: true,
  visualPlannerConsent: {
    provider: "openai",
    modelId: "gpt-4.1",
    policyRevision: VISUAL_PLANNER_POLICY_REVISION,
    grantedAt: 1,
  },
};

function makeObservation(overrides: Partial<ComputerUseObservation> = {}): ComputerUseObservation {
  return {
    metadata: {
      observationId: "obs-1",
      generation: 1,
      capturedAt: Date.now(),
      targetWindowId: "win-1",
      foregroundWindowId: "win-1",
      targetBounds: { x: 0, y: 0, width: 1280, height: 720 },
      displayConfigurationKey: "disp-1",
      expiresAt: Date.now() + 10_000,
      plannerMode: "visual",
      plannerImageAttached: true,
    },
    structuredText: 'pane "Sheet1"\ncell "B5" = 42',
    elements: [{ elementId: "e1", role: "cell", name: "B5", bounds: { x: 10, y: 10, width: 60, height: 20 } }],
    transientTargetImage: {
      mimeType: "image/png",
      bytes: new Uint8Array(TINY_PNG),
      width: 1280,
      height: 720,
      sha256: TINY_PNG_SHA,
    },
    ...overrides,
  };
}

describe("T05: buildVisualPlannerImageArtifacts gate and suppression", () => {
  it("produces one transient ImageModelArtifact only when consent, provider, AI gate, bounds, and sensitivity all pass", () => {
    const out = buildVisualPlannerImageArtifacts({
      settings: CONSENTED_SETTINGS,
      provider: PROVIDER,
      aiEnabled: true,
      sessionPlannerMode: "visual",
      sessionState: "READY",
      observation: makeObservation(),
    });
    expect(out.decision).toEqual({ plannerMode: "visual", plannerImageAttached: true });
    expect(out.artifacts).toHaveLength(1);
    expect(out.artifacts[0]).toMatchObject({
      kind: "image",
      mimeType: "image/png",
      width: 1280,
      height: 720,
      sizeBytes: TINY_PNG.length,
      sha256: TINY_PNG_SHA,
      dataUrl: `data:image/png;base64,${TINY_PNG_B64}`,
    });
  });

  it("suppresses image artifacts immediately on off flag, stale provider, AI disabled, sensitive UI, handoff, or oversize payload", () => {
    const base = {
      settings: CONSENTED_SETTINGS,
      provider: PROVIDER,
      aiEnabled: true,
      sessionPlannerMode: "visual" as const,
      sessionState: "READY" as const,
      observation: makeObservation(),
    };

    expect(
      buildVisualPlannerImageArtifacts({
        ...base,
        settings: { ...CONSENTED_SETTINGS, visualPlannerEnabled: false },
      }).artifacts
    ).toEqual([]);

    expect(
      buildVisualPlannerImageArtifacts({
        ...base,
        provider: { provider: "anthropic", modelId: "claude-sonnet-5", supportsImageInput: true },
      }).artifacts
    ).toEqual([]);

    expect(
      buildVisualPlannerImageArtifacts({
        ...base,
        aiEnabled: false,
      }).artifacts
    ).toEqual([]);

    expect(
      buildVisualPlannerImageArtifacts({
        ...base,
        sessionState: "HANDOFF",
      }).artifacts
    ).toEqual([]);

    expect(
      buildVisualPlannerImageArtifacts({
        ...base,
        observation: makeObservation({
          elements: [{ elementId: "p1", role: "password", name: "Account Password", bounds: { x: 0, y: 0, width: 100, height: 20 } }],
        }),
      }).artifacts
    ).toEqual([]);

    // Oversized image fails closed (suppressed).
    const oversize = new Uint8Array(MAX_VISUAL_PLANNER_IMAGE_BYTES + 1);
    expect(
      buildVisualPlannerImageArtifacts({
        ...base,
        observation: makeObservation({
          transientTargetImage: {
            mimeType: "image/png",
            bytes: oversize,
            width: 1280,
            height: 720,
            sha256: "a".repeat(64),
          },
        }),
      }).artifacts
    ).toEqual([]);
  });
});

describe("T05: executeComputerUseToolForChat keeps screenshots out of ordinary tool JSON and routes them transiently", () => {
  it("routes approved target images ONLY via sibling modelArtifacts and leaves tool JSON clean", async () => {
    let visualEnabled = true;
    const obs = makeObservation();
    const deps: ComputerUseHostToolDeps = {
      capabilities: () => ({
        available: true,
        supportedActions: ["click"],
        grounder: { state: "not_installed", provider: "none" },
        plannerMode: visualEnabled ? "visual_planner" : "local_only",
        displaySupport: { multiMonitor: false, mixedDpi: false },
      }),
      startSession: async () => ({ sessionId: SESSION, state: "READY", plannerMode: "visual" }) as never,
      stopSession: async (id) => ({ sessionId: id, state: "STOPPED" }) as never,
      pauseSession: async (id) => ({ sessionId: id, state: "HANDOFF" }) as never,
      resumeSession: async (id) => ({ sessionId: id, state: "READY" }) as never,
      observe: async () => obs,
      currentObservation: () => obs,
      registerAccessibilityTarget: () => ({ handle: "tgt-1" }),
      dispatch: async () => ({ actionId: "act-1", generation: 1, dispatchedAt: 1, outcome: "succeeded", verification: { verified: true } }),
      permissions: () => ({ capture: true, input: true, debug: false, remoteImage: visualEnabled }),
      buildVisualArtifacts: (_sessionId, observation) =>
        buildVisualPlannerImageArtifacts({
          settings: { ...CONSENTED_SETTINGS, visualPlannerEnabled: visualEnabled },
          provider: PROVIDER,
          aiEnabled: true,
          sessionPlannerMode: visualEnabled ? "visual" : "local_only",
          sessionState: "READY",
          observation,
        }).artifacts,
    };

    const observed = await executeComputerUseToolForChat("computer_observe", { session_id: SESSION }, deps);
    expect(observed.success).toBe(true);
    expect(observed.modelArtifacts).toHaveLength(1);
    expect(observed.modelArtifacts?.[0].dataUrl).toContain(TINY_PNG_B64);
    // Ordinary tool JSON carries NO image bytes or data URLs!
    const serialized = JSON.stringify(observed.result);
    expect(serialized).not.toContain("data:image/");
    expect(serialized).not.toContain(TINY_PNG_B64);
    expect(serialized).not.toContain("transientTargetImage");
    expect(observed.result.plannerImageAttached).toBe(true);

    // Revoke visual planner -> next observation attaches ZERO modelArtifacts!
    visualEnabled = false;
    const afterRevoke = await executeComputerUseToolForChat("computer_observe", { session_id: SESSION }, deps);
    expect(afterRevoke.success).toBe(true);
    expect(afterRevoke.modelArtifacts).toBeUndefined();
    expect(afterRevoke.result.plannerImageAttached).toBe(false);
  });
});
