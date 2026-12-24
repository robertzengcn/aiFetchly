// T03 (design §§10.4–10.5; CU-SESSION-04/06): OS and application events reach
// every active session — quit/display change/backend failure stop, lock/
// suspend/focus change pause, target close stops only that window's sessions,
// resume/unlock never resume automatically. Failures are contained.
import { describe, it, expect, vi, type Mock } from "vitest";
import { createSessionLifecycleHooks, type ComputerUseLifecycleHooks } from "@/service/computerUse/ComputerUseLifecycleHooks";

function hooks(active: Array<{ sessionId: string; targetWindowId: string | null }>): { h: ComputerUseLifecycleHooks; stopSession: Mock<() => Promise<undefined>>; pauseSession: Mock<() => Promise<undefined>>; errors: string[]; } {
  const stopSession = vi.fn(async () => undefined);
  const pauseSession = vi.fn(async () => undefined);
  const errors: string[] = [];
  const h = createSessionLifecycleHooks({
    activeSessions: () => active,
    stopSession,
    pauseSession,
    onError: (sessionId, event) => errors.push(`${event}:${sessionId}`),
  });
  return { h, stopSession, pauseSession, errors };
}

const SESSIONS = [
  { sessionId: "cus_a", targetWindowId: "win-1" },
  { sessionId: "cus_b", targetWindowId: "win-2" },
];

describe("T03: createSessionLifecycleHooks", () => {
  it.each(["quit", "display-change", "backend-failed"] as const)("%s stops every active session", async (event) => {
    const env = hooks(SESSIONS);
    await env.h.handle(event);
    expect(env.stopSession).toHaveBeenCalledTimes(2);
    expect(env.pauseSession).not.toHaveBeenCalled();
  });

  it.each(["lock", "suspend"] as const)("%s pauses every session as a user action", async (event) => {
    const env = hooks(SESSIONS);
    await env.h.handle(event);
    expect(env.pauseSession).toHaveBeenCalledWith("cus_a", "user_request");
    expect(env.pauseSession).toHaveBeenCalledWith("cus_b", "user_request");
    expect(env.stopSession).not.toHaveBeenCalled();
  });

  it("a focus change pauses as focus_change (the target lost focus)", async () => {
    const env = hooks(SESSIONS);
    await env.h.handle("focus-change");
    expect(env.pauseSession).toHaveBeenCalledWith("cus_a", "focus_change");
  });

  it("resume and unlock never resume anything by themselves", async () => {
    const env = hooks(SESSIONS);
    await env.h.handle("resume");
    await env.h.handle("unlock");
    expect(env.stopSession).not.toHaveBeenCalled();
    expect(env.pauseSession).not.toHaveBeenCalled();
  });

  it("a closed target stops only the sessions bound to that window", async () => {
    const env = hooks(SESSIONS);
    await env.h.handle("target-closed", { windowId: "win-2" });
    expect(env.stopSession).toHaveBeenCalledTimes(1);
    expect(env.stopSession).toHaveBeenCalledWith("cus_b");
  });

  it("a closed target without a window id stops nothing", async () => {
    const env = hooks(SESSIONS);
    await env.h.handle("target-closed");
    expect(env.stopSession).not.toHaveBeenCalled();
  });

  it("a hung stop on one session neither blocks the others nor escapes", async () => {
    const stopSession = vi.fn(async (id: string) => {
      if (id === "cus_a") throw new Error("backend hung");
    });
    const errors: string[] = [];
    const h = createSessionLifecycleHooks({
      activeSessions: () => SESSIONS,
      stopSession,
      pauseSession: async () => undefined,
      onError: (sessionId, event) => errors.push(`${event}:${sessionId}`),
    });
    await h.handle("quit");
    expect(stopSession).toHaveBeenCalledTimes(2);
    expect(errors).toEqual(["quit:cus_a"]);
  });

  it("events with no active session are no-ops", async () => {
    const env = hooks([]);
    await env.h.handle("quit");
    expect(env.stopSession).not.toHaveBeenCalled();
  });
});
