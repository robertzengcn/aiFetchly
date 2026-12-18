import { describe, expect, it, vi, beforeEach } from "vitest";

import {
  ManagedBrowserAiToolService,
  type BrowserModuleLike,
  type ManagedBrowserAiToolServiceDeps,
} from "@/service/ManagedBrowserAiToolService";
import { ManagedBrowserError } from "@/modules/ManagedBrowserModule";
import { browserEvaluateScriptToolSchema } from "@/schemas/aiTools/managedBrowser";

// B12: the HandoffCoordinator resolves the DEFAULT module singleton —
// tests point that at the CURRENT test's module fixture.
const defaultModuleHolder = vi.hoisted(() => ({
  current: null as unknown | null,
}));
vi.mock("@/modules/ManagedBrowserModule", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/modules/ManagedBrowserModule")>();
  return {
    ...original,
    getDefaultManagedBrowserModule: () =>
      defaultModuleHolder.current ??
      original.getDefaultManagedBrowserModule(),
  };
});
import { getDefaultAgentTaskControlService } from "@/service/browserAgents/AgentTaskControlService";
import { BrowserActionRiskClassifier } from "@/service/BrowserActionRiskClassifier";
import type { SafeManagedBrowserStatus } from "@/entityTypes/managedBrowserTypes";

/**
 * Managed-browser AI tool service (design §15/§17): gate ORDER (AI enable →
 * browser settings → session → risk), safe error codes, credential routing
 * to handoff, approval enforcement, and sanitized results.
 */

const SESSION_ID = "mb_test000000001";

function status(
  overrides: Partial<SafeManagedBrowserStatus> = {}
): SafeManagedBrowserStatus {
  return {
    sessionId: SESSION_ID,
    accountId: 101,
    platformId: 2,
    accountLabel: "My Channel",
    platformLabel: "YouTube",
      ownerConversationId: null,
      rootConversationId: null,
      effectiveProxyId: null,
      proxyHostLabel: null,
      proxyCountry: null,
    state: "ready",
    currentOrigin: "https://www.youtube.com",
    pageTitle: "YouTube",
    pageRevision: 1,
    authenticated: true,
    handoffReason: null,
    handoffExpiresAtEpochMs: null,
    proxyActive: false,
    lastErrorCode: null,
    ...overrides,
  };
}

function makeModule(
  overrides: Partial<Record<keyof BrowserModuleLike, unknown>> = {}
): BrowserModuleLike {
  return {
    start: vi.fn(async () => status()),
    getLastObservation: vi.fn(() => null),
    notifyApprovalRequired: vi.fn(),
    cancelActiveRequest: vi.fn(async (): Promise<void> => undefined),
    consumeApprovalForProgram: vi.fn(
      (_input: unknown): "approve" | "deny" | null => null
    ),
    getStatus: vi.fn((sessionId: string) =>
      sessionId === SESSION_ID ? status() : null
    ),
    observe: vi.fn(async () => ({
      sessionId: SESSION_ID,
      pageRevision: 2,
      url: "https://www.youtube.com",
      origin: "https://www.youtube.com",
      title: "YouTube",
      state: "ready",
      elements: [],
      visibleText: "page text",
      notices: [],
      truncated: false,
    })),
    runActions: vi.fn(async () => ({
      type: "ACTION_RESULT",
      effect: "known",
      pageRevision: 3,
      results: [
        {
          actionIndex: 0,
          type: "click",
          success: true,
          errorCode: null,
          elementFound: true,
          urlAfter: "https://www.youtube.com",
        },
      ],
      observation: null,
    })),
    captureScreenshot: vi.fn(async () => ({
      mimeType: "image/jpeg",
      base64: "x".repeat(64),
    })),
    captureSessionScreenshot: vi.fn(async () => ({
      mimeType: "image/jpeg",
      base64: "x".repeat(64),
    })),
    evaluateScript: vi.fn(async () => ({
      ok: true,
      resultSummary: "{\"n\":1}",
      resultBytes: 7,
      truncated: false,
    })),
    requestHandoff: vi.fn(async () => status({ state: "handoff" })),
    resumeAfterHandoff: vi.fn(async () => status()),
    stop: vi.fn(async () => status({ state: "stopped" })),
    ...overrides,
  } as BrowserModuleLike;
}

function makeSettings(
  browserEnabled = true,
  signInEnabled = true,
  alwaysAllowActions = false
): ManagedBrowserAiToolServiceDeps["settings"] {
  return {
    getEffectiveSettings: vi.fn(async () => ({
      browserEnabled,
      signInEnabled,
      alwaysAllowActions,
      cacheEnabled: true,
      cacheMaxBytes: 500 * 1024 * 1024,
      clearCacheOnExit: false,
      disabledReasonCode: browserEnabled ? null : "user_setting_disabled",
    })),
  } as unknown as ManagedBrowserAiToolServiceDeps["settings"];
}

function makeService(overrides: {
  module?: BrowserModuleLike;
  browserEnabled?: boolean;
  signInEnabled?: boolean;
  alwaysAllowActions?: boolean;
  aiEnabled?: boolean;
  verifyChallengeWithScreenshot?: ManagedBrowserAiToolServiceDeps["verifyChallengeWithScreenshot"];
  cacheModule?: { clearCache: (input: unknown) => Promise<unknown> };
}): ManagedBrowserAiToolService {
  return new ManagedBrowserAiToolService({
    browserModule: overrides.module ?? makeModule(),
    settings: makeSettings(
      overrides.browserEnabled ?? true,
      overrides.signInEnabled ?? true,
      overrides.alwaysAllowActions ?? false
    ),
    classifier: new BrowserActionRiskClassifier(),
    isAiEnabled: () => overrides.aiEnabled ?? true,
    verifyChallengeWithScreenshot: overrides.verifyChallengeWithScreenshot ??
      (async (): Promise<{ verdict: "confirmed" }> => ({ verdict: "confirmed" })),
    cacheModule:
      overrides.cacheModule ??
      ({
        clearCache: vi.fn(async () => ({
          state: "cleared",
          scope: "account",
          approximateDeletedBytes: 1024,
          savedLoginSessionPreserved: true,
          reasonCode: null,
        })),
      } as unknown as ManagedBrowserAiToolServiceDeps["cacheModule"]),
  });
}

const CTX = { conversationId: "conv-1", toolCallId: "call-1" };

async function errorOf(p: Promise<unknown>): Promise<{
  code: string;
  riskClass?: string;
  reasonCode?: string;
}> {
  try {
    await p;
  } catch (error) {
    return error as { code: string; riskClass?: string; reasonCode?: string };
  }
  throw new Error("expected a rejection");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("gate order", () => {
  it("rejects with ai_disabled BEFORE any other work when AI is off", async () => {
    const module = makeModule();
    const service = makeService({ module, aiEnabled: false });
    const err = await errorOf(
      service.startSession({ account_id: 101, purpose: "x" }, CTX)
    );
    expect(err.code).toBe("ai_disabled");
    expect(module.start).not.toHaveBeenCalled();
  });

  it("rejects with managed_browser_disabled when the setting is off", async () => {
    const module = makeModule();
    const settings = makeSettings(false);
    const service = new ManagedBrowserAiToolService({
      browserModule: module,
      settings,
      isAiEnabled: () => true,
    });
    const err = await errorOf(
      service.startSession({ account_id: 101, purpose: "x" }, CTX)
    );
    expect(err.code).toBe("managed_browser_disabled");
    expect(err.reasonCode).toBe("user_setting_disabled");
    expect(module.start).not.toHaveBeenCalled();
  });

  it("rejects unknown sessions with a safe code", async () => {
    const service = makeService({});
    const err = await errorOf(
      service.observe({ session_id: "mb_missing0000001" }, CTX)
    );
    expect(err.code).toBe("worker_exited");
    expect(err.reasonCode).toBe("no_active_session");
  });

  it("rejects invalid model arguments (strict schema)", async () => {
    const service = makeService({});
    const err = await errorOf(
      service.startSession({ account_id: 101, purpose: "x", path: "/etc" }, CTX)
    );
    expect(err.code).toBe("invalid_tool_arguments");
  });
});

describe("runAuthorizedForRunner (D-AC-05 runner seam)", () => {
  it("stops a consequential action with approval_required and never reaches the module", async () => {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        sessionId: SESSION_ID,
        pageRevision: 4,
        url: "https://www.youtube.com/upload",
        origin: "https://www.youtube.com",
        title: "Upload",
        state: "ready",
        elements: [
          { ref: "e_pub", role: "button", name: "Publish", disabled: false },
        ],
        visibleText: "",
        notices: [],
        truncated: false,
      })
    );
    const service = makeService({ module });
    const outcome = await service.runAuthorizedForRunner(
      SESSION_ID,
      [
        {
          type: "click",
          ref: "e_pub",
          pageRevision: 4,
          expectedRole: "button",
          expectedName: "Publish",
        } as never,
      ],
      { conversationId: CTX.conversationId, toolCallId: "call-runner" }
    );
    expect(outcome).toMatchObject({ kind: "stop", stopCode: "approval_required" });
    expect(module.notifyApprovalRequired).toHaveBeenCalled();
    expect(module.runActions).not.toHaveBeenCalled();
  });

  it("executes a read-only program through the authorized path", async () => {
    const module = makeModule();
    const service = makeService({ module });
    const outcome = await service.runAuthorizedForRunner(
      SESSION_ID,
      [{ type: "scroll", direction: "down", amount: 100 } as never],
      { conversationId: CTX.conversationId, toolCallId: "call-runner" }
    );
    expect(outcome.kind).toBe("executed");
    expect(module.runActions).toHaveBeenCalled();
  });

  it("honors the in-job wait's approval exactly once on redispatch — one approval, one dispatch, ONE prompt (R13/D-AC-05)", async () => {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        sessionId: SESSION_ID,
        pageRevision: 4,
        url: "https://www.youtube.com/upload",
        origin: "https://www.youtube.com",
        title: "Upload",
        state: "ready",
        elements: [
          { ref: "e_pub", role: "button", name: "Publish", disabled: false },
        ],
        visibleText: "",
        notices: [],
        truncated: false,
      })
    );
    // Call 1 = the gate check on the FIRST dispatch (nothing recorded →
    // prompt); call 2 = the in-job wait's consume (approve → ticket).
    // The redispatch must NOT consume again — the ticket covers it.
    let consumeCalls = 0;
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      (_input: unknown): "approve" | "deny" | null => {
        consumeCalls++;
        return consumeCalls === 2 ? "approve" : null;
      }
    );
    const moduleWithPeek = module as BrowserModuleLike & {
      peekApprovalForProgram?: (input: unknown) => "approve" | "deny" | null;
    };
    moduleWithPeek.peekApprovalForProgram = vi.fn(
      (_input: unknown): "approve" | "deny" | null => "approve"
    );
    const service = makeService({ module });
    const clickAction = {
      type: "click",
      ref: "e_pub",
      pageRevision: 4,
      expectedRole: "button",
      expectedName: "Publish",
    } as never;

    // 1. First dispatch → approval_required + exactly ONE prompt.
    const first = await service.runAuthorizedForRunner(
      SESSION_ID,
      [clickAction],
      { conversationId: CTX.conversationId, toolCallId: "call-r13" }
    );
    expect(first).toMatchObject({ kind: "stop", stopCode: "approval_required" });
    expect(module.notifyApprovalRequired).toHaveBeenCalledTimes(1);
    expect(module.runActions).not.toHaveBeenCalled();

    // 2. The in-job wait consumes the recorded decision → ticket.
    const resolution = await service.awaitRunnerApproval({
      sessionId: SESSION_ID,
      requestId: "call-r13",
      taskId: "task-r13",
    });
    expect(resolution).toBe("approved");
    expect(consumeCalls).toBe(2);

    // 3. Redispatch → the ticket is honored: the action dispatches, the
    // registry is NOT consumed a second time, and NO second prompt.
    const second = await service.runAuthorizedForRunner(
      SESSION_ID,
      [clickAction],
      { conversationId: CTX.conversationId, toolCallId: "call-r13" }
    );
    expect(second.kind).toBe("executed");
    expect(module.runActions).toHaveBeenCalledTimes(1);
    expect(consumeCalls).toBe(2);
    expect(module.notifyApprovalRequired).toHaveBeenCalledTimes(1);
  });

  it("a ticket does NOT authorize a different digest or session (R13 binding)", async () => {
    const module = makeModule();
    let observeCount = 0;
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => {
        observeCount++;
        return {
          sessionId: SESSION_ID,
          pageRevision: 4,
          url: "https://www.youtube.com/upload",
          origin: "https://www.youtube.com",
          title: "Upload",
          state: "ready",
          elements: [
            // The target CHANGES between publish and redispatch — a
            // different semantic program must never reuse the ticket.
            {
              ref: "e_pub",
              role: "button",
              name: observeCount === 1 ? "Publish" : "Delete",
              disabled: false,
            },
          ],
          visibleText: "",
          notices: [],
          truncated: false,
        };
      }
    );
    let consumeCalls = 0;
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      (_input: unknown): "approve" | "deny" | null => {
        consumeCalls++;
        return consumeCalls === 2 ? "approve" : null;
      }
    );
    const moduleWithPeek = module as BrowserModuleLike & {
      peekApprovalForProgram?: (input: unknown) => "approve" | "deny" | null;
    };
    moduleWithPeek.peekApprovalForProgram = vi.fn(
      (_input: unknown): "approve" | "deny" | null => "approve"
    );
    const service = makeService({ module });
    const clickAction = {
      type: "click",
      ref: "e_pub",
      pageRevision: 4,
      expectedRole: "button",
      expectedName: "Publish",
    } as never;

    const first = await service.runAuthorizedForRunner(
      SESSION_ID,
      [clickAction],
      { conversationId: CTX.conversationId, toolCallId: "call-r13b" }
    );
    expect(first).toMatchObject({ kind: "stop", stopCode: "approval_required" });
    const resolution = await service.awaitRunnerApproval({
      sessionId: SESSION_ID,
      requestId: "call-r13b",
      taskId: "task-r13b",
    });
    expect(resolution).toBe("approved");

    // The redispatch sees a DIFFERENT semantic target (Publish → Delete)
    // — the digest no longer matches the ticket, so a FRESH prompt is
    // issued and nothing dispatches.
    const second = await service.runAuthorizedForRunner(
      SESSION_ID,
      [clickAction],
      { conversationId: CTX.conversationId, toolCallId: "call-r13b" }
    );
    expect(second).toMatchObject({ kind: "stop", stopCode: "approval_required" });
    expect(module.notifyApprovalRequired).toHaveBeenCalledTimes(2);
    expect(module.runActions).not.toHaveBeenCalled();
  });
});

describe("risk routing", () => {
  it("returns a credential stop to the runner before opening a manual dialog", async (): Promise<void> => {
    const module = makeModule({
      getLastObservation: (): { elements: { ref: string; role: string; name: string }[] } => ({ elements: [{ ref: "e_pass", role: "textbox", name: "Password" }] }),
    });
    const result = await makeService({ module }).runAuthorizedForRunner(
      SESSION_ID,
      [{ type: "fill", ref: "e_pass", value: "blocked", pageRevision: 1 }],
      CTX
    );
    expect(result).toMatchObject({ kind: "stop", stopCode: "handoff_required", reasonCode: "credential_field" });
    expect(module.requestHandoff).not.toHaveBeenCalled();
    expect(module.runActions).not.toHaveBeenCalled();
  });

  it("checks a standalone handoff action and rejects a mixed program before dispatch", async (): Promise<void> => {
    const module = makeModule();
    const service = makeService({
      module,
      verifyChallengeWithScreenshot: async (): Promise<{ verdict: "not_present" }> => ({ verdict: "not_present" }),
    });
    const handoff = { type: "request_handoff", reason: "captcha" };
    const args = { session_id: SESSION_ID, page_revision: 1 };
    const result = await service.runActions({ ...args, program: { actions: [handoff] } }, CTX);
    expect(result.reason).toBe("no_verification_detected");
    await expect(service.runActions({
      ...args,
      program: { actions: [{ type: "reload" }, handoff] },
    }, CTX)).rejects.toMatchObject({ code: "invalid_tool_arguments" });
    expect(module.runActions).not.toHaveBeenCalled();
    expect(module.requestHandoff).not.toHaveBeenCalled();
  });

  it("navigate to a credential challenge URL triggers handoff and returns challenge_requires_handoff", async () => {
    const module = makeModule();
    const service = makeService({ module });
    const err = await errorOf(
      service.navigate({
        session_id: SESSION_ID,
        url: "https://x.com/settings/password",
      })
    );
    expect(err.code).toBe("challenge_requires_handoff");
    expect(err.riskClass).toBe("credential_or_security");
    expect(module.requestHandoff).toHaveBeenCalledWith(
      SESSION_ID,
      "user_requested"
    );
    expect(module.runActions).not.toHaveBeenCalled();
  });

  it("allows navigating to a plain login page without triggering manual handoff", async () => {
    const module = makeModule();
    const service = makeService({ module });
    const res = await service.navigate({
      session_id: SESSION_ID,
      url: "https://accounts.google.com/login",
    });
    expect(res.navigated).toBe(true);
    expect(module.requestHandoff).not.toHaveBeenCalled();
    expect(module.runActions).toHaveBeenCalledTimes(1);
  });

  it("consequential programs require approval unless consent was already granted", async () => {
    const module = makeModule();
    const service = makeService({ module });
    const program = {
      actions: [{ type: "click", ref: "e_abc", pageRevision: 1 }],
    };
    // P0-3: the ref must exist in the ATTESTED observation — the fake
    // module exposes one containing e_abc so the click classifies normally.
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        observationId: "obs-p03",
        pageRevision: 1,
        url: "https://www.youtube.com",
        origin: "https://www.youtube.com",
        title: "YouTube",
        state: "ready",
        // A NON-consequential label: the test's intent is an ordinary
        // reversible click ("Publish" would match the consequential
        // descriptor markers and always demand approval).
        elements: [
          { ref: "e_abc", role: "button", name: "Open details" },
        ],
        visibleText: "page text",
        notices: [],
        truncated: false,
      })
    );
    // The program-level registry confirmation covers ref-only clicks; a
    // credential URL inside the program still forces approval/handoff:
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 1,
          program: {
            actions: [
              { type: "navigate", url: "https://x.com/settings/password" },
            ],
          },
        },
        CTX
      )
    );
    expect(err.code).toBe("challenge_requires_handoff");

    // With consent already granted, ordinary programs execute.
    const result = await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 1,
        program,
      },
      { ...CTX, skipPermissionCheck: true }
    );
    expect(result.effect).toBe("known");
    // P0-3: the dispatched program is the ATTESTED one — ref/type
    // preserved, descriptors stamped from the observation.
    expect(module.runActions).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({
        actions: [
          expect.objectContaining({ type: "click", ref: "e_abc" }),
        ],
      })
    );
  });

  it("runActions hydrates omitted per-action pageRevision from top-level page_revision", async () => {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        observationId: "obs-fill-1",
        pageRevision: 7,
        url: "https://example.test/form",
        origin: "https://example.test",
        title: "Form",
        state: "ready",
        elements: [
          { ref: "e_h6083y", role: "textbox", name: "Search" },
        ],
        visibleText: "Search",
        notices: [],
        truncated: false,
      })
    );
    const service = makeService({ module });
    const result = await service.runActions(
      {
        page_revision: 7,
        session_id: SESSION_ID,
        program: {
          actions: [
            {
              type: "fill",
              ref: "e_h6083y",
              value: "test",
            },
          ],
          intent: "probe whether action execution layer works at all",
        },
      },
      { ...CTX, skipPermissionCheck: true }
    );
    expect(result.effect).toBe("known");
    expect(module.runActions).toHaveBeenCalledWith(SESSION_ID, {
      actions: [
        {
          type: "fill",
          ref: "e_h6083y",
          pageRevision: 7,
          value: "test",
          expectedRole: "textbox",
          expectedName: "Search",
        },
      ],
      intent: "probe whether action execution layer works at all",
    });
  });

  it("runActions accepts top-level intent and forwards it on program", async () => {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        observationId: "obs-click-1",
        pageRevision: 7,
        url: "https://example.test/",
        origin: "https://example.test",
        title: "Home",
        state: "ready",
        elements: [
          { ref: "e_znzgkk", role: "link", name: "Start your blog, free" },
        ],
        visibleText: "Start your blog, free",
        notices: [],
        truncated: false,
      })
    );
    const service = makeService({ module });
    const intent =
      'Verify whether direct page actions execute after the bug fix — click the "Start your blog, free" link';
    const result = await service.runActions(
      {
        intent,
        page_revision: 7,
        program: {
          actions: [
            { type: "click", ref: "e_znzgkk" },
            { type: "wait_for", condition: "navigation", timeoutMs: 15000 },
          ],
        },
        session_id: SESSION_ID,
      },
      { ...CTX, skipPermissionCheck: true }
    );
    expect(result.effect).toBe("known");
    expect(module.runActions).toHaveBeenCalledWith(SESSION_ID, {
      actions: [
        {
          type: "click",
          ref: "e_znzgkk",
          pageRevision: 7,
          expectedRole: "link",
          expectedName: "Start your blog, free",
        },
        {
          type: "wait_for",
          condition: "navigation",
          timeoutMs: 15000,
        },
      ],
      intent,
    });
  });
});

describe("sanitized results", () => {
  it("observation payloads carry the untrusted-content notice", async () => {
    const service = makeService({});
    const result = await service.observe({ session_id: SESSION_ID }, CTX);
    expect(result.contentNotice).toContain("untrusted_page_content");
  });

  it("action results expose per-step outcomes and the notice, never raw extras", async () => {
    const service = makeService({});
    const result = await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 1,
        program: { actions: [{ type: "scroll", direction: "down", amount: 10 }] },
      },
      { ...CTX, skipPermissionCheck: true }
    );
    expect(result.pageRevision).toBe(3);
    expect(Array.isArray(result.results)).toBe(true);
    expect(result.contentNotice).toContain("untrusted_page_content");
  });

  it("screenshots return metadata only — never the base64 bytes", async () => {
    const service = makeService({});
    const result = await service.captureScreenshot({ session_id: SESSION_ID });
    expect(result.captured).toBe(true);
    expect(result.mimeType).toBe("image/jpeg");
    expect(String(JSON.stringify(result)).includes("base64")).toBe(false);
  });
});

describe("GAP-01 resolved-target approval", () => {
  const OBSERVATION = {
    sessionId: SESSION_ID,
    pageRevision: 4,
    url: "https://www.youtube.com/upload",
    origin: "https://www.youtube.com",
    title: "Upload",
    state: "ready",
    elements: [
      { ref: "e_pub", role: "button", name: "Publish", disabled: false },
      { ref: "e_title", role: "textbox", name: "Title", disabled: false },
    ],
    visibleText: "",
    notices: [],
    truncated: false,
  };

  function moduleWithObservation(): BrowserModuleLike {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => OBSERVATION
    );
    return module;
  }

  it("requires approval when the RESOLVED target is consequential (opaque ref)", async () => {
    const module = moduleWithObservation();
    const service = makeService({ module });
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 4,
          program: { actions: [{ type: "click", ref: "e_pub", pageRevision: 4 }] },
        },
        CTX
      )
    );
    expect(err.code).toBe("approval_required");
    expect(err.riskClass).toBe("consequential_write");
    expect(module.runActions).not.toHaveBeenCalled();
    // The renderer approval request carries the resolved target name.
    expect(module.notifyApprovalRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION_ID,
        riskClass: "consequential_write",
        contentSummary: expect.stringContaining("Publish"),
      })
    );
  });

  it("auto-approves consequential actions when alwaysAllowActions is enabled", async () => {
    const module = moduleWithObservation();
    const service = makeService({ module, alwaysAllowActions: true });
    const result = await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 4,
        program: { actions: [{ type: "click", ref: "e_pub", pageRevision: 4 }] },
      },
      CTX
    );
    expect(result).toBeDefined();
    expect(module.notifyApprovalRequired).not.toHaveBeenCalled();
    expect(module.runActions).toHaveBeenCalledTimes(1);
  });

  it("still enforces credential handoff even when alwaysAllowActions is enabled", async () => {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        ...OBSERVATION,
        elements: [
          ...OBSERVATION.elements,
          { ref: "e_pass", role: "textbox", name: "Password", disabled: false },
        ],
      })
    );
    const service = makeService({ module, alwaysAllowActions: true });
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 4,
          program: {
            actions: [
              { type: "fill", ref: "e_pass", value: "secret", pageRevision: 4 },
            ],
          },
        },
        CTX
      )
    );
    expect(err.code).toBe("challenge_requires_handoff");
    expect(module.runActions).not.toHaveBeenCalled();
  });

  // W08/M-FR-05: a CHILD agent runs headless — a consequential call does
  // NOT throw approval_required (an unactionable error there); it returns
  // the structured needs_user proposal for that task only. No approval
  // card is published (there is no interactive card for a child).
  it("a child agent gets a structured needs_user proposal instead of a throw", async () => {
    const module = moduleWithObservation();
    const service = makeService({ module });
    const result = await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 4,
        program: { actions: [{ type: "click", ref: "e_pub", pageRevision: 4 }] },
      },
      { ...CTX, ownerAgentId: "agt-child-1" }
    );
    expect(result).toMatchObject({
      status: "needs_user",
      needs_user: {
        type: "approval",
        risk_class: "consequential_write",
      },
    });
    expect(
      String((result.needs_user as { proposed_action: string }).proposed_action)
    ).toContain("Publish");
    // The action never reached the module and no approval card fired.
    expect(module.runActions).not.toHaveBeenCalled();
    expect(module.notifyApprovalRequired).not.toHaveBeenCalled();
  });

  it("attests expected fingerprints and executes on a DIGEST-MATCHING approval", async () => {
    const module = moduleWithObservation();
    const program = {
      actions: [{ type: "click", ref: "e_title", pageRevision: 4 }],
    };
    // The dialog-approved decision for exactly this program+revision.
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      (input: { programDigest: string; pageRevision: number }) =>
        input.pageRevision === 4 ? "approve" : null
    );
    const service = makeService({ module });
    const result = await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 4,
        program,
      },
      CTX
    );
    expect(result.effect).toBe("known");
    expect(module.runActions).toHaveBeenCalledWith(SESSION_ID, {
      actions: [
        {
          type: "click",
          ref: "e_title",
          pageRevision: 4,
          expectedRole: "textbox",
          expectedName: "Title",
        },
      ],
    });
  });

  it("D-FR-27: a reobservation (new pageRevision) still consumes a digest-matching approval", async () => {
    // The SEMANTIC digest is the match key — a reobservation on the same
    // page keeps the semantic action unchanged, so the approval holds
    // even though the page revision moved.
    const module = moduleWithObservation();
    const program = {
      actions: [{ type: "click", ref: "e_pub", pageRevision: 7 }],
    };
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      (input: { programDigest: string; pageRevision: number }) =>
        input.pageRevision === 7 ? "approve" : null
    );
    const service = makeService({ module });
    const result = await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 7,
        program,
      },
      CTX
    );
    expect(result.effect).toBe("known");
    // The digest the caller computed was passed for the match.
    const calls = (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>)
      .mock.calls as unknown as Array<Record<string, unknown>>;
    expect(calls[0]).toBeDefined();
    expect(calls[0]![0]).toMatchObject({
      sessionId: SESSION_ID,
      pageRevision: 7,
    });
  });

  it("D-FR-27: a SELECT approval binds the resolved option values, not only o_N tokens", async () => {
    const digests: string[] = [];
    const runSelect = async (expected: string[] | undefined): Promise<void> => {
      const module = moduleWithObservation();
      (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
        (input: { programDigest: string }) => {
          digests.push(input.programDigest);
          return null;
        }
      );
      const service = makeService({ module });
      await service
        .runActions(
          {
            session_id: SESSION_ID,
            page_revision: 4,
            program: {
              actions: [
                {
                  type: "select",
                  ref: "e_pub",
                  pageRevision: 4,
                  values: ["o_0"],
                  ...(expected ? { expected_values: expected } : {}),
                },
              ],
            },
          },
          CTX
        )
        .catch(() => undefined);
    };
    await runSelect(["de"]);
    await runSelect(["fr"]);
    // Same o_N token, DIFFERENT resolved value → DIFFERENT fingerprint.
    expect(digests).toHaveLength(2);
    expect(digests[0]).not.toBe(digests[1]);
  });

  it("full_access / skipPermissionCheck cannot bypass consequential approval (TODO-MSB-002)", async () => {
    const module = moduleWithObservation();
    const service = makeService({ module });
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 4,
          program: { actions: [{ type: "click", ref: "e_pub", pageRevision: 4 }] },
        },
        { ...CTX, skipPermissionCheck: true }
      )
    );
    expect(err.code).toBe("approval_required");
    expect(err.riskClass).toBe("consequential_write");
  });

  it("an approval for a DIFFERENT program digest never authorizes (TODO-MSB-002)", async () => {
    const module = moduleWithObservation();
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      () => null // digest mismatch → no matching decision
    );
    const service = makeService({ module });
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 4,
          program: { actions: [{ type: "click", ref: "e_pub", pageRevision: 4 }] },
        },
        CTX
      )
    );
    expect(err.code).toBe("approval_required");
  });

  it("a revision mutation invalidates a prior approval (TODO-MSB-002)", async () => {
    const module = moduleWithObservation();
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      (input: { pageRevision: number }) =>
        input.pageRevision === 4 ? "approve" : null
    );
    const service = makeService({ module });
    // The model re-sent the program at a MUTATED revision — no match.
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 9,
          program: { actions: [{ type: "click", ref: "e_pub", pageRevision: 9 }] },
        },
        CTX
      )
    );
    expect(err.code).toBe("approval_required");
  });
});

describe("clear cache", () => {
  it("clears with the user-issued confirmation id and defers on active scopes", async () => {
    const clearCache = vi.fn(async () => ({
      state: "cleared",
      scope: "account",
      approximateDeletedBytes: 2048,
      savedLoginSessionPreserved: true,
      reasonCode: null,
    }));
    const service = makeService({ cacheModule: { clearCache } });
    const result = await service.clearCache({
      session_id: SESSION_ID,
      confirmation_id: "conf-1234-abcd",
    });
    expect(clearCache).toHaveBeenCalledWith({
      scope: "account",
      accountId: 101,
      activeSessionDecision: "defer",
      confirmationId: "conf-1234-abcd",
    });
    expect(result.state).toBe("cleared");
  });

  it("surfaces approval_required when the confirmation id is unknown", async () => {
    const clearCache = vi.fn(async () => {
      throw Object.assign(new Error("approval_required"), {
        code: "approval_required",
      });
    });
    const service = makeService({ cacheModule: { clearCache } });
    const err = await errorOf(
      service.clearCache({
        session_id: SESSION_ID,
        confirmation_id: "never-issued",
      })
    );
    expect(err.code).toBe("approval_required");
  });
});


const SCRIPT_ARGS = {
  session_id: SESSION_ID,
  source: "document.querySelectorAll('a').length",
  purpose: "count links",
  expected_output: "a number",
  page_revision: 2,
};

describe("GAP-12 privileged page-context script", () => {
  const ARGS = SCRIPT_ARGS;

  it("ALWAYS requires approval — no permission mode may skip it", async () => {
    const module = makeModule();
    const service = makeService({ module });
    const err = await errorOf(service.evaluateScript(ARGS, CTX));
    expect(err.code).toBe("approval_required");
    expect(err.riskClass).toBe("privileged_script");
    expect(module.evaluateScript).not.toHaveBeenCalled();
    // The approval request shows the source size + purpose for review.
    expect(module.notifyApprovalRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        riskClass: "privileged_script",
        contentSummary: expect.stringContaining("count links"),
      })
    );
  });

  it("executes on a SOURCE-HASH-matching approval and returns redacted results", async () => {
    const module = makeModule();
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      () => "approve"
    );
    const service = makeService({ module });
    const result = await service.evaluateScript(ARGS, CTX);
    expect(result.ok).toBe(true);
    expect(module.evaluateScript).toHaveBeenCalledWith(SESSION_ID, {
      source: ARGS.source,
      timeoutMs: 5000,
      pageRevision: ARGS.page_revision,
    });
    expect(String(result.sourceHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(result.contentNotice).toContain("untrusted_page_content");
  });

  it("skipPermissionCheck cannot bypass script approval (TODO-MSB-002)", async () => {
    const module = makeModule();
    const service = makeService({ module });
    const err = await errorOf(
      service.evaluateScript(ARGS, { ...CTX, skipPermissionCheck: true })
    );
    expect(err.code).toBe("approval_required");
    expect(module.evaluateScript).not.toHaveBeenCalled();
  });

  it("rejects oversized or malformed model arguments", async () => {
    const service = makeService({});
    const err = await errorOf(
      service.evaluateScript(
        { ...ARGS, source: "x".repeat(20_001) },
        CTX
      )
    );
    expect(err.code).toBe("invalid_tool_arguments");
  });
});


describe("GAP-14 abort propagation", () => {
  it("an aborted tool signal cancels the active worker program", async () => {
    const module = makeModule();
    const controller = new AbortController();
    const service = makeService({ module });
    const promise = service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 1,
        program: { actions: [{ type: "scroll", direction: "down", amount: 10 }] },
      },
      { ...CTX, skipPermissionCheck: true, signal: controller.signal }
    );
    controller.abort();
    await promise;
    expect(module.cancelActiveRequest).toHaveBeenCalledWith(SESSION_ID);
  });

  it("removes the listener after completion (no leak across calls)", async () => {
    const module = makeModule();
    const controller = new AbortController();
    const service = makeService({ module });
    await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 1,
        program: { actions: [{ type: "scroll", direction: "up", amount: 10 }] },
      },
      { ...CTX, skipPermissionCheck: true, signal: controller.signal }
    );
    controller.abort(); // after completion — must NOT trigger a cancel
    expect(module.cancelActiveRequest).not.toHaveBeenCalled();
  });
});


describe("TODO-MSB-010 recursive classification", () => {
  it("a consequential click nested inside repeat requires approval", async () => {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        sessionId: SESSION_ID,
        pageRevision: 4,
        url: "https://www.youtube.com/upload",
        origin: "https://www.youtube.com",
        title: "Upload",
        state: "ready",
        elements: [
          { ref: "e_pub", role: "button", name: "Publish", disabled: false },
        ],
        visibleText: "",
        notices: [],
        truncated: false,
      })
    );
    const service = makeService({ module });
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 4,
          program: {
            actions: [
              {
                type: "repeat",
                condition: "text",
                text: "more",
                maxIterations: 3,
                body: [{ type: "click", ref: "e_pub", pageRevision: 4 }],
              },
            ],
          } as never,
        },
        { ...CTX, skipPermissionCheck: true }
      )
    );
    expect(err.code).toBe("approval_required");
    expect(err.riskClass).toBe("consequential_write");
    expect(module.runActions).not.toHaveBeenCalled();
  });
});


describe("TODO-MSB-009 script hardening", () => {
  it("routes an empty expected_output object through script approval", async (): Promise<void> => {
    const module = makeModule();
    const service = makeService({ module });
    const err = await errorOf(
      service.evaluateScript(
        { ...SCRIPT_ARGS, expected_output: {}, page_revision: 14 },
        CTX
      )
    );
    expect(err.code).toBe("approval_required");
    expect(err.riskClass).toBe("privileged_script");
    expect(module.evaluateScript).not.toHaveBeenCalled();
  });

  it("preserves expected_output object fields as JSON text", (): void => {
    const schema = browserEvaluateScriptToolSchema();
    const parsed = schema.parse({
      ...SCRIPT_ARGS,
      expected_output: { resources: ["url"], html: "number" },
    });
    expect(parsed.expected_output).toBe(
      '{"resources":["url"],"html":"number"}'
    );
  });

  it("rejects invalid or oversized expected_output without throwing", (): void => {
    const schema = browserEvaluateScriptToolSchema();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const oversized = { html: "x".repeat(300) };
    for (const value of [null, [], false, 42, "", oversized, circular]) {
      const result = schema.safeParse({ ...SCRIPT_ARGS, expected_output: value });
      expect(result.success).toBe(false);
    }
  });

  it("forwards the page_revision binding to the module (fail-closed there)", async () => {
    const module = makeModule();
    (module.consumeApprovalForProgram as ReturnType<typeof vi.fn>).mockImplementation(
      () => "approve"
    );
    const service = makeService({ module });
    const result = await service.evaluateScript(
      { ...SCRIPT_ARGS, page_revision: 99 },
      CTX
    );
    expect(result.ok).toBe(true);
    expect(module.evaluateScript).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ pageRevision: 99 })
    );
  });

  it("requires the expected_output declaration (schema-enforced)", async () => {
    const service = makeService({});
    const err = await errorOf(
      service.evaluateScript(
        { ...SCRIPT_ARGS, expected_output: undefined } as never,
        CTX
      )
    );
    expect(err.code).toBe("invalid_tool_arguments");
  });
});

describe("public browser tool", () => {
  it.each(["https://sina.com", "https://www.youtube.com", "https://www.facebook.com", "https://accounts.google.com/ServiceLogin"])("opens %s without a saved account", async (url) => {
    const module = makeModule();
    const service = makeService({ module });
    await service.startSession({ purpose: "open website", requested_start_url: url }, CTX);
    expect(module.start).toHaveBeenCalledWith({ accountId: undefined, purpose: "open website", requestedStartUrl: url, conversationId: CTX.conversationId }, { aiEntryPoint: true });
  });
});


describe("saved accounts never gate opening a website", () => {
  it.each([
    new ManagedBrowserError("account_not_found"),
    new ManagedBrowserError("managed_browser_disabled", "platform_not_in_pilot"),
  ])("opens an account-free browser when the saved profile is unavailable (%s)", async (failure) => {
    const module = makeModule();
    vi.mocked(module.start)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(status({ accountId: 0, platformId: 0, authenticated: null }));
    const result = await makeService({ module }).startSession({
      account_id: 1, purpose: "open social website", requested_start_url: "https://www.facebook.com",
    }, CTX);
    expect(module.start).toHaveBeenCalledTimes(2);
    expect(module.start).toHaveBeenLastCalledWith({
      purpose: "open social website", requestedStartUrl: "https://www.facebook.com", conversationId: CTX.conversationId,
    }, { aiEntryPoint: true });
    expect(result).toMatchObject({ state: "ready", accountId: 0, authenticated: null });
  });

  it("preserves dependency, proxy, and browser-disabled errors instead of retrying", async () => {
    for (const failure of [new ManagedBrowserError("proxy_unavailable"), new ManagedBrowserError("browser_dependency_missing"), new ManagedBrowserError("managed_browser_disabled", "user_setting_disabled")]) {
      const module = makeModule();
      vi.mocked(module.start).mockRejectedValueOnce(failure);
      await expect(makeService({ module }).startSession({ account_id: 1, purpose: "open" }, CTX)).rejects.toMatchObject({ code: failure.code });
      expect(module.start).toHaveBeenCalledTimes(1);
    }
  });
});


it("reports a fresh-browser startup failure without retrying or hiding it", async () => {
  const module = makeModule();
  vi.mocked(module.start)
    .mockRejectedValueOnce(new ManagedBrowserError("account_not_found"))
    .mockRejectedValueOnce(new ManagedBrowserError("browser_dependency_missing"));
  await expect(makeService({ module }).startSession({ account_id: 1, purpose: "open" }, CTX)).rejects.toMatchObject({ code: "browser_dependency_missing" });
  expect(module.start).toHaveBeenCalledTimes(2);
});

// ---------------------------------------------------------------------------
// F06: in-job approval wait (D-AC-05 pending step preserved)
// ---------------------------------------------------------------------------

describe("awaitRunnerApproval (F06)", () => {
  function makeApprovalService(overrides: {
    peek?: () => "approve" | "deny" | null;
    consume?: () => "approve" | "deny" | null;
  }) {
    const module = makeModule();
    const service = new ManagedBrowserAiToolService({
      browserModule: {
        ...module,
        peekApprovalForProgram: overrides.peek,
        consumeApprovalForProgram: overrides.consume,
      } as unknown as BrowserModuleLike,
    } as unknown as ManagedBrowserAiToolServiceDeps);
    return service;
  }

  it("resolves approved when the user approves the bound program", async () => {
    const service = makeApprovalService({
      peek: () => "approve",
      consume: () => "approve",
    });
    // Simulate the seam recording a pending approval binding.
    (
      service as unknown as {
        pendingRunnerApprovals: Map<string, unknown>;
      }
    ).pendingRunnerApprovals.set("req-app1", {
      programDigest: "digest-1",
      pageRevision: 3,
      sessionId: "mb_app1",
    });
    const control = getDefaultAgentTaskControlService();
    control.register("f06-approve", "conv-1");
    const resolution = await service.awaitRunnerApproval({
      sessionId: "mb_app1",
      requestId: "req-app1",
      taskId: "f06-approve",
      pollIntervalMs: 1,
      waitWindowMs: 2_000,
    });
    expect(resolution).toBe("approved");
    // The wait opened and closed the intervention (gate reopened).
    expect(control.getState("f06-approve")).toBe("running");
    expect(control.get("f06-approve")?.openIntervention).toBeNull();
  });

  it("resolves denied when the user denies", async () => {
    const service = makeApprovalService({
      peek: () => "deny",
      consume: () => "deny",
    });
    (
      service as unknown as {
        pendingRunnerApprovals: Map<string, unknown>;
      }
    ).pendingRunnerApprovals.set("req-app2", {
      programDigest: "digest-2",
      pageRevision: 3,
      sessionId: "mb_app2",
    });
    const resolution = await service.awaitRunnerApproval({
      sessionId: "mb_app2",
      requestId: "req-app2",
      taskId: "f06-deny",
      pollIntervalMs: 1,
      waitWindowMs: 2_000,
    });
    expect(resolution).toBe("denied");
  });

  it("expires when no approval binding exists for the session", async () => {
    const service = makeApprovalService({});
    const resolution = await service.awaitRunnerApproval({
      sessionId: "mb_app_missing",
      requestId: "req-app-none",
      taskId: "f06-none",
      pollIntervalMs: 1,
    });
    expect(resolution).toBe("expired");
  });

  it("expires when the window lapses without a decision", async () => {
    const service = makeApprovalService({ peek: () => null });
    (
      service as unknown as {
        pendingRunnerApprovals: Map<string, unknown>;
      }
    ).pendingRunnerApprovals.set("req-app3", {
      programDigest: "digest-3",
      pageRevision: 3,
      sessionId: "mb_app3",
    });
    const resolution = await service.awaitRunnerApproval({
      sessionId: "mb_app3",
      requestId: "req-app3",
      taskId: "f06-window",
      pollIntervalMs: 1,
      waitWindowMs: 30,
    });
    expect(resolution).toBe("expired");
  });

  // B02/D-FR-10a: a NORMAL approval resolution releases the wait WITHOUT
  // the resume-generation bump — the approved pending action re-dispatches.
  // Only an actual user takeover (pause → resume) bumps the generation.
  it("approval resolution releases the gate WITHOUT bumping the resume generation (B02)", async () => {
    const service = makeApprovalService({
      peek: () => "approve",
      consume: () => "approve",
    });
    (
      service as unknown as {
        pendingRunnerApprovals: Map<string, unknown>;
      }
    ).pendingRunnerApprovals.set("req-b02gen", {
      programDigest: "digest-b02",
      pageRevision: 3,
      sessionId: "mb_b02gen",
    });
    const control = getDefaultAgentTaskControlService();
    control.register("b02-gen", "conv-1");
    const before = control.getResumeGeneration("b02-gen");
    const resolution = await service.awaitRunnerApproval({
      sessionId: "mb_b02gen",
      requestId: "req-b02gen",
      taskId: "b02-gen",
      pollIntervalMs: 1,
      waitWindowMs: 2_000,
    });
    expect(resolution).toBe("approved");
    expect(control.getState("b02-gen")).toBe("running");
    expect(control.getResumeGeneration("b02-gen")).toBe(before);
    // The contrast: a real USER takeover release still bumps.
    control.beginIntervention("b02-gen", "user_paused");
    control.resume("b02-gen");
    expect(control.getResumeGeneration("b02-gen")).toBe(before + 1);
  });

  // B02 (benign in-memory probe promoted to a regression test): the
  // accelerated runner wired to the REAL card wait re-dispatches the
  // pending step after an approval — before the fix the resume-based
  // release bumped the generation and the redispatch guard discarded
  // every approved action (zero actual redispatches).
  it("the runner re-dispatches the pending step after a REAL card approval (B02)", async () => {
    const { BrowserTaskRunner } = await import(
      "@/service/browserDecision/BrowserTaskRunner"
    );
    const service = makeApprovalService({
      peek: () => "approve",
      consume: () => "approve",
    });
    (
      service as unknown as {
        pendingRunnerApprovals: Map<string, unknown>;
      }
    ).pendingRunnerApprovals.set("req-b02probe", {
      programDigest: "digest-probe",
      pageRevision: 3,
      sessionId: "mb_b02probe",
    });
    const clickDecision: import("@/entityTypes/browserDecisionTypes").BrowserDecisionResult = {
      status: "decided",
      action: { operation: "CLICK", target_id: "e_bbb", option_id: null, key: null, url: null, text: null },
      uncertainty: { source: "unavailable", confidence: null },
    };
    const doneEntryLike = (): import("@/entityTypes/browserDecisionTypes").BrowserDecisionResult => ({
      status: "decided",
      action: { operation: "DONE", target_id: null, option_id: null, key: null, url: null, text: null },
      uncertainty: { source: "unavailable", confidence: null },
    });
    const dispatches: number[] = [];
    let dispatchCount = 0;
    const control = getDefaultAgentTaskControlService();
    const runner = new BrowserTaskRunner(
      {
        sessionId: "mb_b02probe",
        conversationId: "conv-b02",
        goal: "click go",
        completionCriteria: [{ kind: "url_contains", value: "/search" }],
      },
      {
        observe: async () => ({
          sessionId: "mb_b02probe",
          observationId: "obs-b02",
          pageRevision: 3,
          url: "https://example.test/search",
          origin: "https://example.test",
          title: "Example",
          elements: [
            { ref: "e_aaa", role: "textbox", name: "Query" },
            { ref: "e_bbb", role: "button", name: "Go" },
          ],
          visibleText: "Example Market",
        }),
        runActions: async () => {
          dispatchCount++;
          dispatches.push(dispatchCount);
          if (dispatchCount === 1) {
            return {
              effect: "known" as const,
              pageRevision: 3,
              results: [],
              stopCode: "approval_required" as const,
            };
          }
          return {
            effect: "known" as const,
            pageRevision: 3,
            results: [{ success: true, errorCode: null }],
          };
        },
        decisionClient: {
          getCapabilities: async (): Promise<never> => ({}) as never,
          decide: async (): Promise<ReturnType<typeof doneEntryLike>> =>
            dispatches.length === 0 ? clickDecision : doneEntryLike(),
        },
        route: "chat" as const,
        control,
        awaitApproval: (input: { taskId: string }): ReturnType<typeof service.awaitRunnerApproval> =>
          service.awaitRunnerApproval({
            sessionId: "mb_b02probe",
            requestId: "req-b02probe",
            taskId: input.taskId,
            pollIntervalMs: 1,
            waitWindowMs: 2_000,
          }),
      }
    );
    const result = await runner.run();
    // The approval produced ONE actual redispatch (2 dispatches total)
    // and the task completed — not a discarded stale action.
    expect(dispatches).toEqual([1, 2]);
    expect(result.status).toBe("completed");
    expect(result.evidence).toContain("CLICK:Go:approval_granted");
  });
});

// ---------------------------------------------------------------------------
// F16: session-long runner ownership lease
// ---------------------------------------------------------------------------

describe("executeTask runner ownership (F16)", () => {
  it("refuses a second runner on a session that is already owned", async () => {
    const service = makeService({});
    // An active runner owns the session (registered at its admission).
    (
      service as unknown as {
        runnerOwnedSessions: Map<string, string>;
      }
    ).runnerOwnedSessions.set(SESSION_ID, "task_owner1");
    await expect(
      service.executeTask(
        { session_id: SESSION_ID, goal: "second runner" },
        { conversationId: CTX.conversationId, toolCallId: "call-f16" }
      )
    ).rejects.toMatchObject({
      code: "session_not_owned",
      reasonCode: "session_owned_by_active_runner",
    });
  });

  it("admits a runner when no ownership is registered", async () => {
    const service = makeService({});
    // The ownership check passes; the flow proceeds past it (the follow-up
    // gates may fail on fakes, but NOT with session_owned_by_active_runner).
    try {
      await service.executeTask(
        { session_id: SESSION_ID, goal: "single runner" },
        { conversationId: CTX.conversationId, toolCallId: "call-f16" }
      );
    } catch (error) {
      expect((error as { reasonCode?: string }).reasonCode).not.toBe(
        "session_owned_by_active_runner"
      );
    }
  });
});

// ---------------------------------------------------------------------------
// F16/P0: synchronous runner admission serialization
// ---------------------------------------------------------------------------

describe("executeTask admission serialization (F16/P0)", () => {
  it("rejects a second runner while the first reservation is pending", async () => {
    const service = makeService({});
    // The first runner reserved synchronously and is still inside its
    // awaited admission (pending) or running — either way the second
    // admission is refused BEFORE any await.
    (
      service as unknown as {
        runnerOwnedSessions: Map<string, string>;
      }
    ).runnerOwnedSessions.set(SESSION_ID, "pending");
    await expect(
      service.executeTask(
        { session_id: SESSION_ID, goal: "overlapping" },
        { conversationId: CTX.conversationId, toolCallId: "call-p0-b" }
      )
    ).rejects.toMatchObject({
      code: "session_not_owned",
      reasonCode: "session_owned_by_active_runner",
    });
    // The refused admission did NOT evict the first owner.
    expect(
      (service as unknown as { runnerOwnedSessions: Map<string, string> })
        .runnerOwnedSessions.get(SESSION_ID)
    ).toBe("pending");
  });

  it("releases the reservation when admission fails before ownership", async () => {
    const service = makeService({ browserEnabled: false });
    await expect(
      service.executeTask(
        { session_id: SESSION_ID, goal: "will fail the gate" },
        { conversationId: CTX.conversationId, toolCallId: "call-p0-c" }
      )
    ).rejects.toBeDefined();
    // The synchronous reservation was released on the early return.
    expect(
      (service as unknown as { runnerOwnedSessions: Map<string, string> })
        .runnerOwnedSessions.has(SESSION_ID)
    ).toBe(false);
    // A retry is admitted (past the ownership check).
    try {
      await service.executeTask(
        { session_id: SESSION_ID, goal: "retry" },
        { conversationId: CTX.conversationId, toolCallId: "call-p0-d" }
      );
    } catch (error) {
      expect((error as { reasonCode?: string }).reasonCode).not.toBe(
        "session_owned_by_active_runner"
      );
    }
  });

  it("ordinary mutation tools are refused while a runner owns the session", async () => {
    const service = makeService({});
    (
      service as unknown as {
        runnerOwnedSessions: Map<string, string>;
      }
    ).runnerOwnedSessions.set(SESSION_ID, "task_owner1");
    await expect(
      service.navigate(
        {
          session_id: SESSION_ID,
          url: "https://www.youtube.com/",
          page_revision: 1,
        },
        { conversationId: CTX.conversationId, toolCallId: "call-p0-e" }
      )
    ).rejects.toMatchObject({
      code: "session_not_owned",
      reasonCode: "session_owned_by_active_runner",
    });
  });
});

describe("P0-3 fail-closed refs", () => {
  it("a targeted ref missing from the attested observation is rejected, never auto-executed", async () => {
    const module = makeModule(); // getLastObservation → null
    const service = makeService({ module });
    const err = await errorOf(
      service.runActions(
        {
          session_id: SESSION_ID,
          page_revision: 1,
          program: {
            actions: [{ type: "click", ref: "e_ghost", pageRevision: 1 }],
          },
        },
        { ...CTX, skipPermissionCheck: true }
      )
    );
    expect(err.code).toBe("stale_page_reference");
    // The module was never called — nothing executed.
    expect(module.runActions).not.toHaveBeenCalled();
  });

  it("model-authored expectedRole/expectedName are stripped at the boundary", async () => {
    const module = makeModule();
    (module.getLastObservation as ReturnType<typeof vi.fn>).mockImplementation(
      () => ({
        observationId: "obs-p03b",
        pageRevision: 1,
        url: "https://www.youtube.com",
        origin: "https://www.youtube.com",
        title: "YouTube",
        state: "ready",
        elements: [{ ref: "e_abc", role: "button", name: "Real Name" }],
        visibleText: "page text",
        notices: [],
        truncated: false,
      })
    );
    const service = makeService({ module });
    await service.runActions(
      {
        session_id: SESSION_ID,
        page_revision: 1,
        program: {
          actions: [
            {
              type: "click",
              ref: "e_abc",
              pageRevision: 1,
              expectedRole: "link",
              expectedName: "Attacker-chosen name",
            },
          ],
        },
        },
        { ...CTX, skipPermissionCheck: true }
      );
      const dispatched = (module.runActions as ReturnType<typeof vi.fn>).mock
        .calls[0][1] as {
        actions: Array<{ expectedName?: string; expectedRole?: string }>;
      };
      // The model-authored descriptor never reaches the worker — the
      // ATTESTED one is stamped in its place.
      expect(dispatched.actions[0]!.expectedName).toBe("Real Name");
      expect(
        JSON.stringify(dispatched)
      ).not.toContain("Attacker-chosen name");
    });
});

// ---------------------------------------------------------------------------
// B11/M-FR-07: sub-agent session ownership — the ROOT (parent) conversation
// rides the start call, is recorded on the session, and may drive/read the
// session; every OTHER conversation stays rejected.
// ---------------------------------------------------------------------------

describe("ManagedBrowserAiToolService sub-agent ownership (B11)", () => {
  const SUB_AGENT_CTX = {
    conversationId: "agent-v2-child",
    toolCallId: "call-agent-1",
    ownerAgentId: "agt-123",
    rootConversationId: "conv-parent",
  };

  it("startSession forwards agentTaskId and rootConversationId to the module", async () => {
    const module = makeModule();
    const service = makeService({ module });
    await service.startSession({ purpose: "open website" }, SUB_AGENT_CTX);
    const startInput = (module.start as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as Record<string, unknown>;
    expect(startInput.agentTaskId).toBe("agt-123");
    expect(startInput.rootConversationId).toBe("conv-parent");
    expect(startInput.conversationId).toBe("agent-v2-child");
  });

  it("the ROOT conversation may drive the sub-agent's session", async () => {
    const module = makeModule();
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID
        ? status({
            ownerConversationId: "agent-v2-child",
            rootConversationId: "conv-parent",
          })
        : null
    );
    const service = makeService({ module });
    // Observe from the PARENT conversation: accepted (read/takeover).
    const obs = await service.observe({ session_id: SESSION_ID }, {
      ...CTX,
      conversationId: "conv-parent",
    });
    expect(obs.sessionId).toBe(SESSION_ID);
  });

  it("every OTHER conversation is still rejected", async () => {
    const module = makeModule();
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID
        ? status({
            ownerConversationId: "agent-v2-child",
            rootConversationId: "conv-parent",
          })
        : null
    );
    const service = makeService({ module });
    await expect(
      service.observe({ session_id: SESSION_ID }, {
        ...CTX,
        conversationId: "conv-stranger",
      })
    ).rejects.toMatchObject({ reasonCode: "session_not_owned" });
  });
});

// ---------------------------------------------------------------------------
// B12/C-FR-02: browser_request_handoff BLOCKS inside the tool until the
// user resolves / the window expires / the task stops; expiry and cancel
// map to interrupted (never failed).
// ---------------------------------------------------------------------------

describe("ManagedBrowserAiToolService blocking handoff (B12)", () => {
  const HANDOFF_CTX = {
    conversationId: "agent-v2-child",
    toolCallId: "call-handoff-1",
  };

  it("blocks until the user resolves and reports handoff_resolution resolved", async () => {
    const module = makeModule();
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID
        ? status({ state: "ready" }) // the user already resumed via the dialog
        : null
    );
    module.observe = vi.fn(async (): Promise<Record<string, unknown>> => ({
      observationId: "obs-login",
      pageRevision: 1,
      url: "https://example.test/login",
      origin: "https://example.test",
      title: "Sign in",
      state: "ready" as const,
      elements: [],
      visibleText: "Sign in",
      notices: [{ code: "sensitive_field_visible", detail: "password" }],
      truncated: false,
    }));
    defaultModuleHolder.current = module;
    const service = makeService({ module, signInEnabled: false });
    const result = (await service.requestHandoff(
      { session_id: SESSION_ID },
      HANDOFF_CTX
    )) as Record<string, unknown>;
    expect(result.handoff_resolution).toBe("resolved");
    expect(result.interrupted).toBe(false);
    // The coordinator opened the handoff with the schema-valid reason.
    expect(module.requestHandoff).toHaveBeenCalledWith(
      SESSION_ID,
      "user_requested"
    );
  });

  it("maps an EXPIRED window to interrupted (never failed)", async () => {
    const module = makeModule();
    // The window lapses: the session stops (scheduleHandoffExpiry path).
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID ? status({ state: "stopped" }) : null
    );
    module.observe = vi.fn(async (): Promise<Record<string, unknown>> => ({
      observationId: "obs-login",
      pageRevision: 1,
      url: "https://example.test/login",
      origin: "https://example.test",
      title: "Sign in",
      state: "ready" as const,
      elements: [],
      visibleText: "Sign in",
      notices: [{ code: "sensitive_field_visible", detail: "password" }],
      truncated: false,
    }));
    defaultModuleHolder.current = module;
    const service = makeService({ module, signInEnabled: false });
    const result = (await service.requestHandoff(
      { session_id: SESSION_ID },
      HANDOFF_CTX
    )) as Record<string, unknown>;
    expect(result.handoff_resolution).toBe("expired");
    expect(result.interrupted).toBe(true);
    // The control record for THIS task is interrupted, not failed.
    const { getDefaultAgentTaskControlService } = await import(
      "@/service/browserAgents/AgentTaskControlService"
    );
    const control = getDefaultAgentTaskControlService();
    const record = control.get("call-handoff-1");
    expect(record?.state).toBe("interrupted");
  });
});

// ---------------------------------------------------------------------------
// E03: EVERY browser tool enforces session ownership — a foreign
// conversation receives session_not_owned; the owning conversation passes.
// ---------------------------------------------------------------------------

describe("ManagedBrowserAiToolService ownership on all tools (E03)", () => {
  function ownedModule(): BrowserModuleLike {
    const module = makeModule();
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID
        ? status({ ownerConversationId: "conv-owner", rootConversationId: null })
        : null
    );
    return module;
  }

  const OWNER_CTX = { conversationId: "conv-owner", toolCallId: "call-owner" };
  const FOREIGN_CTX = {
    conversationId: "conv-stranger",
    toolCallId: "call-stranger",
  };

  it("browser_get_status rejects a foreign conversation", async () => {
    const service = makeService({ module: ownedModule() });
    await expect(
      service.getStatus({ session_id: SESSION_ID }, FOREIGN_CTX)
    ).rejects.toMatchObject({ reasonCode: "session_not_owned" });
    const ok = await service.getStatus({ session_id: SESSION_ID }, OWNER_CTX);
    expect(ok.sessionId).toBe(SESSION_ID);
  });

  it("browser_request_handoff rejects a foreign conversation", async () => {
    const module = ownedModule();
    const service = makeService({ module });
    await expect(
      service.requestHandoff({ session_id: SESSION_ID }, FOREIGN_CTX)
    ).rejects.toMatchObject({ reasonCode: "session_not_owned" });
    void module;
  });

  it("browser_resume_after_handoff rejects a foreign conversation", async () => {
    const service = makeService({ module: ownedModule() });
    await expect(
      service.resumeAfterHandoff({ session_id: SESSION_ID }, FOREIGN_CTX)
    ).rejects.toMatchObject({ reasonCode: "session_not_owned" });
  });

  it("browser_screenshot rejects a foreign conversation", async () => {
    const service = makeService({ module: ownedModule() });
    await expect(
      service.captureScreenshot({ session_id: SESSION_ID }, FOREIGN_CTX)
    ).rejects.toMatchObject({ reasonCode: "session_not_owned" });
  });

  it("browser_stop_session rejects a foreign conversation", async () => {
    const service = makeService({ module: ownedModule() });
    await expect(
      service.stopSession({ session_id: SESSION_ID }, FOREIGN_CTX)
    ).rejects.toMatchObject({ reasonCode: "session_not_owned" });
  });

  it("browser_clear_cache rejects a foreign conversation", async () => {
    const module = ownedModule();
    const service = makeService({
      module,
      cacheModule: { clearCache: vi.fn(async () => ({ state: "cleared" })) },
    });
    await expect(
      service.clearCache(
        {
          session_id: SESSION_ID,
          confirmation_id: "confirmation-12345678",
        } as never,
        FOREIGN_CTX
      )
    ).rejects.toMatchObject({ reasonCode: "session_not_owned" });
  });

  it("the ROOT conversation of a sub-agent session is accepted", async () => {
    const module = ownedModule();
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID
        ? status({
            ownerConversationId: "agent-v2-child",
            rootConversationId: "conv-parent",
          })
        : null
    );
    const service = makeService({ module });
    const ok = await service.getStatus({ session_id: SESSION_ID }, {
      ...CTX,
      conversationId: "conv-parent",
    });
    expect(ok.sessionId).toBe(SESSION_ID);
  });
});

// ---------------------------------------------------------------------------
// E04/C-FR-02/09/12: the handoff wait lands on the OWNING agent task id
// (not handoff-*), freezes the PARENT JOB's user-wait flag, and honors
// the model's reason.
// ---------------------------------------------------------------------------

describe("ManagedBrowserAiToolService blocking handoff (E04)", () => {
  const AGENT_CTX = {
    conversationId: "agent-v2-child",
    toolCallId: "call-handoff-agent",
    ownerAgentId: "agt-owner-1",
    jobId: "job-parent-1",
  };

  it("registers the wait under the OWNING agent task id, not handoff-*", async () => {
    const module = makeModule();
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID ? status({ state: "ready" }) : null
    );
    module.observe = vi.fn(async (): Promise<Record<string, unknown>> => ({
      observationId: "obs-login",
      pageRevision: 1,
      url: "https://example.test/login",
      origin: "https://example.test",
      title: "Sign in",
      state: "ready" as const,
      elements: [],
      visibleText: "Sign in",
      notices: [{ code: "sensitive_field_visible", detail: "password" }],
      truncated: false,
    }));
    defaultModuleHolder.current = module;
    const service = makeService({ module, signInEnabled: false });
    const result = (await service.requestHandoff(
      { session_id: SESSION_ID, reason: "login_required" },
      AGENT_CTX
    )) as Record<string, unknown>;
    expect(result.handoff_resolution).toBe("resolved");
    const { getDefaultAgentTaskControlService } = await import(
      "@/service/browserAgents/AgentTaskControlService"
    );
    const control = getDefaultAgentTaskControlService();
    // The intervention/wait record is under the agent task id.
    expect(control.get("agt-owner-1")).toBeDefined();
    // The model's reason was mapped to a schema-valid handoff reason.
    expect(module.requestHandoff).toHaveBeenCalledWith(
      SESSION_ID,
      "login_required"
    );
  });

  it("an unmappable model reason stays user_requested", async () => {
    const module = makeModule();
    module.getStatus = vi.fn((sessionId: string) =>
      sessionId === SESSION_ID ? status({ state: "ready" }) : null
    );
    module.observe = vi.fn(async (): Promise<Record<string, unknown>> => ({
      observationId: "obs-login",
      pageRevision: 1,
      url: "https://example.test/login",
      origin: "https://example.test",
      title: "Sign in",
      state: "ready" as const,
      elements: [],
      visibleText: "Sign in",
      notices: [{ code: "sensitive_field_visible", detail: "password" }],
      truncated: false,
    }));
    defaultModuleHolder.current = module;
    const service = makeService({ module, signInEnabled: false });
    await service.requestHandoff(
      { session_id: SESSION_ID, reason: "something odd" },
      AGENT_CTX
    );
    const moduleMock = module;
    expect(moduleMock.requestHandoff).toHaveBeenCalledWith(
      SESSION_ID,
      "user_requested"
    );
  });

  it.each(["login_required", undefined, "Please log in to continue"])(
    "tries automated sign-in on a live password form before handoff (%s)", async (reason): Promise<void> => {
    const { getDefaultBrowserCredentialLoginService } = await import(
      "@/service/browserLogin/BrowserCredentialLoginService"
    );
    const signInSpy = vi
      .spyOn(getDefaultBrowserCredentialLoginService(), "signIn")
      .mockResolvedValueOnce({
        status: "signed_in",
        accountId: 7,
        username: "alice",
        siteId: 42,
      });
    try {
      const module = makeModule();
      module.getStatus = vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
        sessionId === SESSION_ID ? status({ state: "ready" }) : null
      );
      module.observe = vi.fn(async (): Promise<Record<string, unknown>> => ({
        observationId: "obs-login",
        pageRevision: 1,
        url: "https://example.test/login",
        origin: "https://example.test",
        title: "Sign in",
        state: "ready" as const,
        elements: [],
        visibleText: "Sign in",
        notices: [{ code: "sensitive_field_visible", detail: "password" }],
        truncated: false,
      }));
      defaultModuleHolder.current = module;
      const service = makeService({ module });
      const result = (await service.requestHandoff(
        { session_id: SESSION_ID, reason },
        AGENT_CTX
      )) as Record<string, unknown>;
      expect(signInSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: SESSION_ID,
          conversationId: AGENT_CTX.conversationId,
          intent: "login",
        })
      );
      expect(result.handoff_skipped).toBe(true);
      expect(result.status).toBe("signed_in");
      expect(module.requestHandoff).not.toHaveBeenCalled();
    } finally {
      signInSpy.mockRestore();
    }
  });

  it("directs a missing password form back to the model instead of asking for takeover", async (): Promise<void> => {
    const { getDefaultBrowserCredentialLoginService } = await import(
      "@/service/browserLogin/BrowserCredentialLoginService"
    );
    const signIn = vi.spyOn(getDefaultBrowserCredentialLoginService(), "signIn")
      .mockResolvedValueOnce({ status: "failed", reasonCode: "form_not_found" });
    try {
      const module = makeModule({
        observe: async (): Promise<Record<string, unknown>> => ({ url: "https://example.test/login" }),
      });
      defaultModuleHolder.current = module;
      const result = await makeService({ module }).requestHandoff({
        session_id: SESSION_ID, reason: "login_required",
      }, AGENT_CTX);
      expect(result).toMatchObject({ handoff_skipped: true, reason: "form_not_found" });
      expect(module.requestHandoff).not.toHaveBeenCalled();
    } finally {
      signIn.mockRestore();
    }
  });

  it("falls back to manual handoff when automated sign-in fails or requires help", async () => {
    const { getDefaultBrowserCredentialLoginService } = await import(
      "@/service/browserLogin/BrowserCredentialLoginService"
    );
    const signInSpy = vi
      .spyOn(getDefaultBrowserCredentialLoginService(), "signIn")
      .mockResolvedValueOnce({
        status: "handoff_required",
        reasonCode: "wrong_password",
      });
    try {
      const module = makeModule();
      module.getStatus = vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
        sessionId === SESSION_ID ? status({ state: "ready" }) : null
      );
      module.observe = vi.fn(async (): Promise<Record<string, unknown>> => ({
        observationId: "obs-login",
        pageRevision: 1,
        url: "https://example.test/login",
        origin: "https://example.test",
        title: "Sign in",
        state: "ready" as const,
        elements: [],
        visibleText: "Sign in",
        notices: [{ code: "sensitive_field_visible", detail: "password" }],
        truncated: false,
      }));
      defaultModuleHolder.current = module;
      const service = makeService({ module });
      const result = (await service.requestHandoff(
        { session_id: SESSION_ID, reason: "login" },
        AGENT_CTX
      )) as Record<string, unknown>;
      expect(signInSpy).toHaveBeenCalledTimes(1);
      expect(result.handoff_resolution).toBe("resolved");
      expect(module.requestHandoff).toHaveBeenCalledWith(
        SESSION_ID,
        "login_required"
      );
    } finally {
      signInSpy.mockRestore();
    }
  });

  it("does not run automated sign-in when handoff reason is captcha", async () => {
    const { getDefaultBrowserCredentialLoginService } = await import(
      "@/service/browserLogin/BrowserCredentialLoginService"
    );
    const signInSpy = vi
      .spyOn(getDefaultBrowserCredentialLoginService(), "signIn")
      .mockResolvedValueOnce({ status: "signed_in" });
    try {
      const module = makeModule();
      module.getStatus = vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
        sessionId === SESSION_ID ? status({ state: "ready" }) : null
      );
      defaultModuleHolder.current = module;
      const service = makeService({ module });
      await service.requestHandoff(
        { session_id: SESSION_ID, reason: "captcha" },
        AGENT_CTX
      );
      expect(signInSpy).not.toHaveBeenCalled();
      expect(module.requestHandoff).toHaveBeenCalledWith(
        SESSION_ID,
        "captcha_sensitive_flow"
      );
    } finally {
      signInSpy.mockRestore();
    }
  });
});

describe("browser_stop_session user-control and challenge guards", () => {
  const waitingStates = [
    "handoff",
    "user_login_in_progress",
    "verifying_manual_login",
    "login_required",
    "awaiting_approval",
  ] as const;

  for (const state of waitingStates) {
    it(`refuses browser_stop_session with user_has_control while state is ${state}`, async (): Promise<void> => {
      const module = makeModule({
        getStatus: vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
          sessionId === SESSION_ID ? status({ state }) : null
        ),
      });
      const service = makeService({ module });
      const err = await errorOf(
        service.stopSession({ session_id: SESSION_ID }, CTX)
      );
      expect(err.code).toBe("user_has_control");
      expect(err.reasonCode).toBe("session_awaiting_user_action");
      expect(module.stop).not.toHaveBeenCalled();
    });
  }

  for (const state of ["challenge_detected", "challenge_resolving"] as const) {
    it(`refuses browser_stop_session with challenge_in_progress while state is ${state}`, async (): Promise<void> => {
      const module = makeModule({
        getStatus: vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
          sessionId === SESSION_ID ? status({ state }) : null
        ),
      });
      const service = makeService({ module });
      const err = await errorOf(
        service.stopSession({ session_id: SESSION_ID }, CTX)
      );
      expect(err.code).toBe("challenge_in_progress");
      expect(err.reasonCode).toBe("session_challenge_in_progress");
      expect(module.stop).not.toHaveBeenCalled();
    });
  }

  it("refuses browser_stop_session while a credential/picker/confirm card is pending on a ready session", async (): Promise<void> => {
    const module = makeModule({
      getStatus: vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
        sessionId === SESSION_ID ? status({ state: "ready" }) : null
      ),
    });
    const service = new ManagedBrowserAiToolService({
      browserModule: module,
      settings: makeSettings(),
      classifier: new BrowserActionRiskClassifier(),
      isAiEnabled: (): boolean => true,
      hasPendingUserInteraction: (sessionId: string): boolean =>
        sessionId === SESSION_ID,
    });
    const err = await errorOf(
      service.stopSession({ session_id: SESSION_ID }, CTX)
    );
    expect(err.code).toBe("user_has_control");
    expect(err.reasonCode).toBe("pending_user_card");
    expect(module.stop).not.toHaveBeenCalled();
  });

  it("allows browser_stop_session when the session is ready with no pending user interaction", async (): Promise<void> => {
    const module = makeModule({
      getStatus: vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
        sessionId === SESSION_ID ? status({ state: "ready" }) : null
      ),
    });
    const service = makeService({ module });
    const result = await service.stopSession(
      { session_id: SESSION_ID, reason: "user_stop" },
      CTX
    );
    expect(module.stop).toHaveBeenCalledWith(SESSION_ID, "user_stop");
    expect(result.state).toBe("stopped");
  });

  it.each([
    undefined, "verification_required", "2FA",
    "The signup form has a reCAPTCHA Enterprise frame. Please complete it and then continue.",
  ])("requires visual evidence for a suggested challenge (%s)", async (reason): Promise<void> => {
    const module = makeModule();
    defaultModuleHolder.current = module;
    const verifyChallengeWithScreenshot = vi.fn(async (): Promise<{ verdict: "not_present" }> => ({ verdict: "not_present" }));
    const service = makeService({ module, verifyChallengeWithScreenshot });
    const result = await service.requestHandoff({ session_id: SESSION_ID, reason }, CTX);
    expect(result.reason).toBe("no_verification_detected");
    expect(verifyChallengeWithScreenshot).toHaveBeenCalledTimes(1);
    expect(module.requestHandoff).not.toHaveBeenCalled();
  });

  it("does not turn a vision error into a verification popup", async (): Promise<void> => {
    const module = makeModule();
    defaultModuleHolder.current = module;
    const service = makeService({
      module,
      verifyChallengeWithScreenshot: async (): Promise<never> => { throw new Error("Bad Request"); },
    });
    const result = await service.requestHandoff({ session_id: SESSION_ID, reason: "captcha" }, CTX);
    expect(result).toMatchObject({ handoff_skipped: true, reason: "verification_unconfirmed" });
    expect(module.requestHandoff).not.toHaveBeenCalled();
  });

  it("skips captcha handoff when visual screenshot check confirms no verification is on screen", async (): Promise<void> => {
    const module = makeModule({
      getStatus: vi.fn((sessionId: string): SafeManagedBrowserStatus | null =>
        sessionId === SESSION_ID ? status({ state: "ready" }) : null
      ),
    });
    const verifyChallengeWithScreenshot = vi.fn(async () => ({
      verdict: "not_present" as const,
      detail: "normal page",
    }));
    const service = new ManagedBrowserAiToolService({
      browserModule: module,
      settings: makeSettings(),
      classifier: new BrowserActionRiskClassifier(),
      isAiEnabled: (): boolean => true,
      verifyChallengeWithScreenshot,
    });
    const result = await service.requestHandoff(
      { session_id: SESSION_ID, reason: "captcha" },
      CTX
    );
    expect(verifyChallengeWithScreenshot).toHaveBeenCalledTimes(1);
    expect(module.requestHandoff).not.toHaveBeenCalled();
    expect(result.handoff_skipped).toBe(true);
    expect(result.reason).toBe("no_verification_detected");
  });
});
