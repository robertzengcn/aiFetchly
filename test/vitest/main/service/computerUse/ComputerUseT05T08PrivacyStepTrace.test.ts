// test/vitest/main/service/computerUse/ComputerUseT05T08PrivacyStepTrace.test.ts
//
// T05 / T08 (CU-PLAN-04–08, CU-PERM-08, CU-DEBUG-01–08):
// - Screenshots and image data URIs stay out of ordinary tool JSON and history.
// - Step-through mode is enforced by the supervisor: at most one action per
//   step, auto-pausing and revoking the generation afterward so the next step
//   requires explicit resume AND a fresh observation.
// - Trace retention is strictly opt-in, bounded by retention days and a byte
//   cap, redacted by default, and emits trace-manifest-v1 on reviewed export.
import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sanitizeHistoryText } from "@/service/computerUse/ComputerUseHistory";
import {
  executeComputerUseTool,
  type ComputerUseHostToolDeps,
} from "@/service/computerUse/ComputerUseHostTools";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import { hashActionRequest } from "@/service/computerUse/ComputerUseActionAuthorization";
import { createComputerUseTraceStore } from "@/service/computerUse/ComputerUseTraceStore";
import type {
  ComputerUseDesktopAdapter,
  ComputerUseObservation,
  ComputerUseSafetyController,
  ComputerUseStopController,
  ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";

const SESSION = "cus_00000000-0000-4000-8000-000000000001";
const WINDOW: ComputerUseWindowInfo = {
  windowId: "win-1",
  title: "Book1 - Excel",
  processName: "EXCEL.EXE",
  processId: 4321,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};
const STOP: ComputerUseStopController = {
  register: async () => "Ctrl+Alt+Shift+S",
  unregister: async () => undefined,
  triggerStop: () => undefined,
};
const SAFETY: ComputerUseSafetyController = {
  preStartCheck: async () => ({ allowed: true }),
  preDispatchCheck: async () => ({ allowed: true }),
};

const FAKE_DATA_URI = `data:image/png;base64,${"iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB".repeat(4)}`;

describe("T05: screenshots and image payloads stay out of tool JSON and history", () => {
  it("sanitizeHistoryText strips image data URIs from titles and verification reasons", () => {
    const cleaned = sanitizeHistoryText(`Excel preview ${FAKE_DATA_URI} done`, 200);
    expect(cleaned).not.toContain("data:image/");
    expect(cleaned).not.toContain("iVBORw0KGgo");
    expect(cleaned).toContain("[image-redacted]");
  });

  it("ordinary tool JSON from observe, verify, and act never leaks image data URIs", async () => {
    const obsWithEmbeddedImage: ComputerUseObservation = {
      metadata: {
        observationId: "obs-1",
        generation: 1,
        capturedAt: Date.now(),
        targetWindowId: "win-1",
        foregroundWindowId: "win-1",
        targetBounds: WINDOW.bounds,
        displayConfigurationKey: "disp-1",
        expiresAt: Date.now() + 10_000,
      },
      structuredText: `pane "Sheet1"\nimg "${FAKE_DATA_URI}"\ncell "B5" = 42`,
      elements: [{ elementId: "e1", role: "cell", name: "B5", bounds: { x: 10, y: 10, width: 60, height: 20 } }],
    };
    const deps: ComputerUseHostToolDeps = {
      capabilities: () => ({
        available: true,
        supportedActions: ["click"],
        grounder: { state: "not_installed", provider: "none" },
        plannerMode: "local_only",
        displaySupport: { multiMonitor: false, mixedDpi: false },
      }),
      startSession: async () => ({ sessionId: SESSION, state: "READY" }) as never,
      stopSession: async (id) => ({ sessionId: id, state: "STOPPED" }) as never,
      pauseSession: async (id) => ({ sessionId: id, state: "HANDOFF" }) as never,
      resumeSession: async (id) => ({ sessionId: id, state: "READY" }) as never,
      observe: async () => obsWithEmbeddedImage,
      currentObservation: () => obsWithEmbeddedImage,
      registerAccessibilityTarget: () => ({ handle: "tgt-1" }),
      dispatch: async () => ({
        actionId: "act-1",
        generation: 1,
        dispatchedAt: 1,
        outcome: "succeeded",
        verification: { verified: true },
      }),
      permissions: () => ({ capture: true, input: true, debug: false, remoteImage: false }),
    };

    const obsJson = JSON.stringify(await executeComputerUseTool("computer_observe", { session_id: SESSION }, deps));
    expect(obsJson).not.toContain("data:image/");
    expect(obsJson).not.toContain("iVBORw0KGgo");

    const verifyJson = JSON.stringify(
      await executeComputerUseTool("computer_verify", { session_id: SESSION, observation_id: "obs-1", expected_state: "B5" }, deps)
    );
    expect(verifyJson).not.toContain("data:image/");
    expect(verifyJson).not.toContain("iVBORw0KGgo");

    const actJson = JSON.stringify(
      await executeComputerUseTool(
        "computer_act",
        { session_id: SESSION, target_handle: "tgt-1", observation_id: "obs-1", action_id: "act-1", action: { kind: "scroll", direction: "up", amount: 1 } },
        deps
      )
    );
    expect(actJson).not.toContain("data:image/");
    expect(actJson).not.toContain("iVBORw0KGgo");
  });
});

describe("T08: supervisor-enforced step-through mode requires resume and fresh evidence after every step", () => {
  it("auto-pauses after one dispatched action, revokes handles, and requires resume + fresh observe for the next step", async () => {
    let obsSeq = 0;
    let dispatchCount = 0;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async (_w, ctx): Promise<ComputerUseObservation> => {
        obsSeq += 1;
        return {
          metadata: {
            observationId: `obs-${obsSeq}`,
            generation: ctx?.generation ?? 1,
            requestId: ctx?.requestId,
            capturedAt: Date.now(),
            targetWindowId: WINDOW.windowId,
            foregroundWindowId: WINDOW.windowId,
            targetBounds: WINDOW.bounds,
            displayConfigurationKey: "disp-1",
            expiresAt: Date.now() + 10_000,
          },
          structuredText: 'cell "B5" = 42',
          elements: [{ elementId: "e1", role: "cell", name: "B5", bounds: { x: 100, y: 100, width: 60, height: 20 } }],
        };
      },
      dispatchInput: async () => {
        dispatchCount += 1;
        return { dispatchedAt: Date.now() };
      },
      verify: async () => true,
      dispose: async () => undefined,
    };

    const supervisor = new ComputerUseSupervisor({ adapter, stopController: STOP, safety: SAFETY });
    const session = await supervisor.startSession(
      { targetWindowId: WINDOW.windowId, plannerMode: "local_only", groundingModelRuntimeId: null, stepThrough: true },
      SESSION
    );
    expect(session.stepThrough).toBe(true);

    // Step 1: observe + dispatch succeeds, then supervisor automatically PAUSES and bumps generation!
    const obs1 = await supervisor.observe(SESSION);
    const t1 = supervisor.registerAccessibilityTarget(
      SESSION,
      obs1.metadata.observationId,
      { x: 130, y: 110 },
      { x: 100, y: 100, width: 60, height: 20 }
    );
    const req1 = { actionKind: "click" as const, targetHandle: t1.handle, observationId: obs1.metadata.observationId };
    supervisor.approveTask({ sessionId: SESSION, requestHash: hashActionRequest(req1) });
    const out1 = await supervisor.dispatch(SESSION, req1, "within_task");
    expect(out1.outcome).toBe("succeeded");
    expect(dispatchCount).toBe(1);

    const afterStep1 = supervisor.getSummary(SESSION);
    expect(afterStep1.state).toBe("PAUSED");
    expect(afterStep1.generation).toBeGreaterThan(session.generation);

    // Second action while paused is refused with zero adapter calls.
    const blocked = await supervisor.dispatch(SESSION, req1, "within_task");
    expect(["failed", "rejected"]).toContain(blocked.outcome);
    expect(dispatchCount).toBe(1);

    // Resume without fresh observe -> old observation/handle is still rejected.
    await supervisor.resumeSession(SESSION);
    const staleAfterResume = await supervisor.dispatch(SESSION, req1, "within_task");
    expect(staleAfterResume.errorCode).toBe("target_stale");
    expect(dispatchCount).toBe(1);

    // Fresh observe + fresh target -> Step 2 succeeds and auto-pauses again!
    const obs2 = await supervisor.observe(SESSION);
    const t2 = supervisor.registerAccessibilityTarget(
      SESSION,
      obs2.metadata.observationId,
      { x: 130, y: 110 },
      { x: 100, y: 100, width: 60, height: 20 }
    );
    const req2 = { actionKind: "click" as const, targetHandle: t2.handle, observationId: obs2.metadata.observationId };
    supervisor.approveTask({ sessionId: SESSION, requestHash: hashActionRequest(req2) });
    const out2 = await supervisor.dispatch(SESSION, req2, "within_task");
    expect(out2.outcome).toBe("succeeded");
    expect(dispatchCount).toBe(2);
    expect(supervisor.getSummary(SESSION).state).toBe("PAUSED");

    // Disabling step-through returns to continuous READY after a step.
    supervisor.setStepThrough(SESSION, false);
    await supervisor.resumeSession(SESSION);
    const obs3 = await supervisor.observe(SESSION);
    const t3 = supervisor.registerAccessibilityTarget(
      SESSION,
      obs3.metadata.observationId,
      { x: 130, y: 110 },
      { x: 100, y: 100, width: 60, height: 20 }
    );
    const req3 = { actionKind: "click" as const, targetHandle: t3.handle, observationId: obs3.metadata.observationId };
    supervisor.approveTask({ sessionId: SESSION, requestHash: hashActionRequest(req3) });
    const out3 = await supervisor.dispatch(SESSION, req3, "within_task");
    expect(out3.outcome).toBe("succeeded");
    expect(supervisor.getSummary(SESSION).state).toBe("READY");
    await supervisor.stopSession(SESSION);
  });
});

describe("T08: opt-in trace retention, cap, redaction, and reviewed export", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("refuses recording while opt-in is off, enforces retention/byte caps, and exports reviewed redacted manifests", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "cu-traces-"));
    dirs.push(dir);
    let clock = 10_000_000_000;
    let enabled = false;
    const store = createComputerUseTraceStore({
      tracesDir: dir,
      isEnabled: () => enabled,
      retentionDays: () => 7,
      maxTotalBytes: 2_000,
      now: () => clock,
    });

    // Opt-in is off -> nothing recorded.
    const skipped = await store.recordTrace({
      traceId: "tr-off",
      windowTitle: "Book1 - Excel",
      plannerMode: "local_only",
      steps: [{ stepId: "s1", action: "click" }],
    });
    expect(skipped).toBeNull();

    // Enable opt-in: records redacted trace-manifest-v1.
    enabled = true;
    const recorded = await store.recordTrace({
      traceId: "tr-1",
      windowTitle: `Leads C:\\Users\\robert\\leads.xlsx ${FAKE_DATA_URI}`,
      plannerMode: "local_only",
      steps: [{ stepId: "s1", action: "click", verification: "satisfied token=secret123" }],
    });
    expect(recorded).not.toBeNull();
    expect(recorded?.schemaVersion).toBe(1);
    expect(recorded?.redacted).toBe(true);
    expect(recorded?.target.consent).toBe(false);
    expect(recorded?.target.windowTitle).not.toContain("C:\\Users");
    expect(recorded?.target.windowTitle).not.toContain("data:image/");
    expect(recorded?.steps[0].verification).not.toContain("secret123");

    // Reviewed export requires explicit reviewedConsent=true.
    await expect(store.exportReviewedTrace({ traceId: "tr-1", reviewedConsent: false })).rejects.toMatchObject({
      code: "permission_denied",
    });
    const exported = await store.exportReviewedTrace({ traceId: "tr-1", reviewedConsent: true });
    expect(exported.schemaVersion).toBe(1);
    expect(exported.target.consent).toBe(true);
    expect(exported.redacted).toBe(true);

    // Retention age prunes expired traces.
    clock += 8 * 24 * 60 * 60 * 1_000;
    const pruned = await store.prune();
    expect(pruned.removedIds).toContain("tr-1");
    await expect(stat(path.join(dir, "tr-1.json"))).rejects.toThrow();

    // Byte cap evicts oldest traces first when total exceeds maxTotalBytes.
    for (let i = 1; i <= 5; i++) {
      clock += 1_000;
      await store.recordTrace({
        traceId: `tr-cap-${i}`,
        windowTitle: `Workbook ${i} ${"x".repeat(120)}`,
        plannerMode: "local_only",
        steps: [{ stepId: "s1", action: "click", verification: "y".repeat(250) }],
      });
    }
    const remaining = await store.listTraces();
    expect(remaining.length).toBeLessThan(5);
    expect(remaining.some((t) => t.traceId === "tr-cap-5")).toBe(true);
  });
});
