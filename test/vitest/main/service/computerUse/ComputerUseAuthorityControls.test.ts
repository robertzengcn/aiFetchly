// Audit D02/D03 (CU-SESSION-04/08; design §§10.4–10.5.1): when AI authority is
// withdrawn during a session, active automation is revoked (stopped, never
// auto-resumed); and the stop shortcut is resolved from the LATEST saved
// setting at every session start instead of once at composition time.
import { describe, it, expect, vi, type Mock } from "vitest";
import {
  createAutomationAuthorityWatch,
  bindStopHotkeyToSetting,
  type AutomationAuthorityWatch,
} from "@/service/computerUse/ComputerUseAuthorityControls";
import { ComputerUseStopHotkeyService } from "@/service/computerUse/ComputerUseStopHotkeyService";

describe("D02: createAutomationAuthorityWatch", () => {
  function harness(options: { authorized: boolean; active: string[] }): { watch: AutomationAuthorityWatch; stopSession: Mock<() => Promise<undefined>>; fire: () => void | undefined; } {
    const stopSession = vi.fn(async () => undefined);
    let tick: (() => void) | null = null;
    const watch = createAutomationAuthorityWatch({
      isAuthorized: () => options.authorized,
      activeSessionIds: () => options.active,
      stopSession,
      intervalMs: 1_000,
      timers: {
        setInterval: (fn: () => void) => {
          tick = fn;
          return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>;
        },
        clearInterval: () => {
          tick = null;
        },
      },
    });
    return { watch, stopSession, fire: () => tick?.() };
  }

  it("stops every active session once when authority is withdrawn", async () => {
    const { watch, stopSession, fire } = harness({ authorized: false, active: ["cus_1", "cus_2"] });
    watch.start();
    await watch.check();
    expect(stopSession).toHaveBeenCalledTimes(2);
    // Repeated checks do not re-stop sessions that already stopped.
    fire();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopSession).toHaveBeenCalledTimes(2);
    watch.stop();
  });

  it("does nothing while authorized, and never resumes anything when authority returns", async () => {
    let authorized = true;
    const stopSession = vi.fn(async () => undefined);
    const watch = createAutomationAuthorityWatch({
      isAuthorized: () => authorized,
      activeSessionIds: () => ["cus_1"],
      stopSession,
      intervalMs: 1_000,
      timers: {
        setInterval: () => ({ unref: () => undefined }) as unknown as ReturnType<typeof setInterval>,
        clearInterval: () => undefined,
      },
    });
    watch.start();
    expect(await watch.check()).toBe(0);
    authorized = false;
    expect(await watch.check()).toBe(1);
    authorized = true;
    expect(await watch.check()).toBe(0);
    watch.stop();
  });

  it("a failing stop is contained: the watch keeps running and reports it", async () => {
    const reported: string[] = [];
    const watch = createAutomationAuthorityWatch({
      isAuthorized: () => false,
      activeSessionIds: () => ["cus_1"],
      stopSession: async () => {
        throw new Error("backend hung");
      },
      onRevokeError: (sessionId, error) =>
        reported.push(`${sessionId}: ${error instanceof Error ? error.message : String(error)}`),
      intervalMs: 1_000,
      timers: {
        setInterval: () => ({ unref: () => undefined }) as unknown as ReturnType<typeof setInterval>,
        clearInterval: () => undefined,
      },
    });
    expect(await watch.check()).toBe(0);
    expect(reported).toEqual(["cus_1: backend hung"]);
    watch.stop();
  });
});

describe("D03: bindStopHotkeyToSetting", () => {
  function registry(): { registered: Set<string>; register: (accelerator: string) => boolean; unregister: (accelerator: string) => void; unregisterAll: () => void; } {
    const registered = new Set<string>();
    return {
      registered,
      register: (accelerator: string): boolean => {
        if (registered.has(accelerator)) return false;
        registered.add(accelerator);
        return true;
      },
      unregister: (accelerator: string): void => {
        registered.delete(accelerator);
      },
      unregisterAll: () => registered.clear(),
    };
  }

  it("the reproduced defect: a shortcut saved after a conflict is used by the next session without a restart", async () : Promise<void> => {
    const reg = registry();
    const service = new ComputerUseStopHotkeyService({ registry: reg, onStop: (): void => undefined });
    let saved = "Ctrl+Alt+Shift+S";
    const controller = bindStopHotkeyToSetting({ service, getAccelerator: () => saved });

    // The preferred shortcut is taken by another app: the session must not start.
    reg.register("Ctrl+Alt+Shift+S");
    expect(await controller.register("cus_1")).toBeNull();

    // The user picks a free shortcut in settings and starts again.
    saved = "Ctrl+Alt+Shift+Q";
    expect(await controller.register("cus_1")).toBe("Ctrl+Alt+Shift+Q");
    await controller.unregister("cus_1");

    // An active session keeps its registration; a change applies at the next start.
    saved = "Ctrl+Alt+Shift+Y";
    expect(await controller.register("cus_2")).toBe("Ctrl+Alt+Shift+Y");
    await controller.unregister("cus_2");
  });

  it("an invalid saved accelerator fails closed instead of falling back to a default", async () : Promise<void> => {
    const reg = registry();
    const service = new ComputerUseStopHotkeyService({ registry: reg, onStop: (): void => undefined, defaultAccelerator: "Ctrl+Alt+Shift+S" });
    const controller = bindStopHotkeyToSetting({ service, getAccelerator: () => "Ctrl+S" });
    expect(await controller.register("cus_1")).toBeNull();
  });
});
