import { describe, expect, it } from "vitest";

import {
  browserActionProgramSchema,
  isWithinWorkerMessageLimit,
  managedBrowserInboundSchema,
  managedBrowserOutboundSchema,
  serializedMessageBytes,
} from "@/schemas/worker/managedBrowser";
import {
  managedBrowserClearCacheInputSchema,
  managedBrowserGetCacheStatusInputSchema,
} from "@/schemas/ipc/managedBrowser";
import {
  browserNavigateToolSchema,
  browserRunActionsToolSchema,
  browserStartSessionToolSchema,
} from "@/schemas/aiTools/managedBrowser";
import { MANAGED_BROWSER_ACTION_LIMITS } from "@/config/managedBrowser";

const base = {
  // F01: the wire contract is protocol v2.
  protocolVersion: 2,
  sessionId: "mb_7f2abc123def",
  requestId: "req-0001",
  sequence: 0,
} as const;

const executable = {
  path: "/opt/chrome/chrome",
  source: "system",
  product: "chrome",
  version: "136.0.7103.94",
  majorVersion: 136,
  architecture: "x64",
} as const;

const launchPolicy = {
  headless: false,
  locale: null,
  timezoneId: null,
  viewport: { width: 1365, height: 768 },
  windowSize: { width: 1400, height: 900 },
  userAgentOverride: null,
  enabledStealthEvasions: ["chrome.runtime"],
  extraArgs: [],
} as const;

const storagePolicy = {
  temporaryProfilePath: "/tmp/aifetchly-managed-browser/mb_x/profile",
  persistentCache: { enabled: false, reasonCode: "cache_disabled_setting" },
} as const;

const platform = {
  platformId: 2,
  platformName: "youtube",
  loginUrl: "https://www.youtube.com",
  verificationUrl: "https://www.youtube.com/",
  allowedDomainSuffixes: ["youtube.com", "google.com", "accounts.google.com"],
} as const;

const cookie = {
  domain: "youtube.com",
  path: "/",
  name: "SID",
  value: "synthetic-secret-value",
  secure: true,
  httpOnly: true,
  expirationDate: 4102444800,
  sameSite: "no_restriction",
} as const;

const identity = {
  sessionId: "mb_7f2abc123def",
  sessionNonce: "nonce_12345678",
  workerPid: 4321,
  browserPid: 8765,
  executableSha256: "a".repeat(64),
  executableVersion: "136.0.7103.94",
  launchedAtEpochMs: 1770000000000,
};

const validStartSession = {
  ...base,
  type: "START_SESSION",
  executable,
  launchPolicy,
  storagePolicy,
  platform,
  proxy: { mode: "direct" },
  cookies: [cookie],
};

describe("worker inbound schema", () => {
  it("accepts a well-formed START_SESSION", () => {
    const result = managedBrowserInboundSchema().safeParse(validStartSession);
    expect(result.success).toBe(true);
  });

  it("rejects unknown fields (strict) even inside START_SESSION", () => {
    const result = managedBrowserInboundSchema().safeParse({
      ...validStartSession,
      accountDisplayName: "attacker@x.com",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a cookie that misses required normalized fields", () => {
    const result = managedBrowserInboundSchema().safeParse({
      ...validStartSession,
      cookies: [{ domain: "youtube.com", name: "SID" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a wrong protocol version", () => {
    const result = managedBrowserInboundSchema().safeParse({
      ...validStartSession,
      protocolVersion: 1, // v1 is the retired contract
    });
    expect(result.success).toBe(false);
  });

  it("rejects a proxy with credentials in a malformed shape", () => {
    const result = managedBrowserInboundSchema().safeParse({
      ...validStartSession,
      proxy: { mode: "socks5", host: "p.example", port: 1080 },
    });
    expect(result.success).toBe(false);
  });

  it("rejects a session id without the mb_ prefix", () => {
    const result = managedBrowserInboundSchema().safeParse({
      ...validStartSession,
      sessionId: "8f2abc123def",
    });
    expect(result.success).toBe(false);
  });

  it("rejects RUN_ACTIONS with an over-limit program", () => {
    const actions = Array.from({ length: 26 }, (_, i) => ({
      type: "press_key",
      key: `k${i}`,
    }));
    const result = managedBrowserInboundSchema().safeParse({
      ...base,
      type: "RUN_ACTIONS",
      program: { actions },
    });
    expect(result.success).toBe(false);
  });
});

describe("browser action program schema", () => {
  it("accepts the P0 action set and enforces the per-program cap", () => {
    const ok = browserActionProgramSchema.safeParse({
      actions: [
        { type: "navigate", url: "https://www.youtube.com/feed/history" },
        { type: "wait_for", condition: "navigation", timeoutMs: 5000 },
        { type: "extract", refs: ["e_abc123"] },
      ],
    });
    expect(ok.success).toBe(true);

    const tooMany = browserActionProgramSchema.safeParse({
      actions: Array.from(
        { length: MANAGED_BROWSER_ACTION_LIMITS.maxActionsPerProgram + 1 },
        () => ({ type: "press_key", key: "a" })
      ),
    });
    expect(tooMany.success).toBe(false);
  });

  it("requires a page revision with reference-using actions", () => {
    const missing = browserActionProgramSchema.safeParse({
      actions: [{ type: "click", ref: "e_abc123" }],
    });
    expect(missing.success).toBe(false);

    const present = browserActionProgramSchema.safeParse({
      actions: [{ type: "click", ref: "e_abc123", pageRevision: 3 }],
    });
    expect(present.success).toBe(true);
  });

  it("rejects CSS-selector-looking refs", () => {
    const result = browserActionProgramSchema.safeParse({
      actions: [{ type: "click", ref: "div#login", pageRevision: 1 }],
    });
    expect(result.success).toBe(false);
  });
});

describe("worker outbound schema", () => {
  it("accepts WORKER_READY without a prior session sequence dependency", () => {
    const result = managedBrowserOutboundSchema().safeParse({
      protocolVersion: 2,
      type: "WORKER_READY",
      sessionId: "mb_7f2abc123def",
      requestId: "evt-boot",
      sequence: 0,
      workerPid: 4321,
    });
    expect(result.success).toBe(true);
  });

  it("accepts SESSION_READY with identity and assessment", () => {
    const result = managedBrowserOutboundSchema().safeParse({
      ...base,
      type: "SESSION_READY",
      fingerprintResult: "pass",
      fingerprintReasonCodes: [],
      appliedCookieCount: 1,
      rejectedCookieCount: 0,
      assessment: { state: "authenticated", evidenceCodes: ["avatar_visible"] },
      identity,
    });
    expect(result.success).toBe(true);
  });

  it("accepts REFRESHED_COOKIES as the second cookie-bearing message", () => {
    const result = managedBrowserOutboundSchema().safeParse({
      ...base,
      type: "REFRESHED_COOKIES",
      cookies: [cookie],
    });
    expect(result.success).toBe(true);
  });

  it("rejects a heartbeat with an invalid lag bucket", () => {
    const result = managedBrowserOutboundSchema().safeParse({
      protocolVersion: 2,
      type: "WORKER_HEARTBEAT",
      sessionId: "mb_7f2abc123def",
      requestId: "evt-hb",
      sequence: 5,
      state: "running",
      lagBucket: "enormous",
      ts: 1770000000000,
    });
    expect(result.success).toBe(false);
  });

  it("rejects a WORKER_ERROR leaking a long stack trace as message", () => {
    const result = managedBrowserOutboundSchema().safeParse({
      ...base,
      type: "WORKER_ERROR",
      code: "internal_error",
      message: "x".repeat(301),
    });
    expect(result.success).toBe(false);
  });
});

describe("B04/B05 observation element provenance and option bounds", () => {
  const observationMessage = (element: Record<string, unknown>): unknown => ({
    protocolVersion: 2,
    type: "OBSERVATION_RESULT",
    sessionId: "mb_7f2abc123def",
    requestId: "evt-obs",
    sequence: 3,
    observation: {
      sessionId: "mb_7f2abc123def",
      observationId: "obs_1",
      pageRevision: 2,
      url: "https://www.example.test/login",
      origin: "https://www.example.test",
      title: "Example",
      state: "ready",
      elements: [element],
      visibleText: "hello",
      notices: [{ code: "untrusted_content" }],
      truncated: false,
    },
  });

  it("B05: an option value between 201 and 512 characters parses (pipeline parity)", () => {
    // The collector bounds option values at 512 and the select action's
    // expected_values allow 512 — the wire bound MUST match, or one long
    // option value silently drops the whole observation.
    const longValue = "v".repeat(300);
    const result = managedBrowserOutboundSchema().safeParse(
      observationMessage({
        ref: "e_0",
        role: "combobox",
        name: "country",
        disabled: false,
        option_ids: ["o_0"],
        option_labels: ["Very long label"],
        option_values: [longValue],
        href_full: "https://www.example.test/login",
      })
    );
    expect(result.success).toBe(true);
  });

  it("B05: an option value over the 512 bound is still rejected", () => {
    const result = managedBrowserOutboundSchema().safeParse(
      observationMessage({
        ref: "e_0",
        role: "combobox",
        name: "country",
        disabled: false,
        option_values: ["v".repeat(513)],
      })
    );
    expect(result.success).toBe(false);
  });

  it("B04: the full link URL rides the element summary", () => {
    const result = managedBrowserOutboundSchema().safeParse(
      observationMessage({
        ref: "e_1",
        role: "link",
        name: "Inbox",
        disabled: false,
        hrefOrigin: "https://mail.example.test",
        href_full: "https://mail.example.test/inbox?folder=3#top",
      })
    );
    expect(result.success).toBe(true);
    if (result.success) {
      const element = (result.data as {
        observation: { elements: Array<{ href_full?: string }> };
      }).observation.elements[0]!;
      expect(element.href_full).toBe("https://mail.example.test/inbox?folder=3#top");
    }
  });

  it("accepts optional page language up to 32 chars and rejects oversized language", () => {
    const baseObs = (
      observationMessage({
        ref: "e_1",
        role: "link",
        name: "Home",
        disabled: false,
      }) as { observation: Record<string, unknown> }
    ).observation;
    const valid = managedBrowserOutboundSchema().safeParse({
      ...base,
      type: "ACTION_RESULT",
      effect: "known",
      pageRevision: 2,
      results: [],
      stopCode: "completed",
      observation: {
        ...baseObs,
        language: "en-US",
      },
    });
    expect(valid.success).toBe(true);

    const tooLong = managedBrowserOutboundSchema().safeParse({
      ...base,
      type: "ACTION_RESULT",
      effect: "known",
      pageRevision: 2,
      results: [],
      stopCode: "completed",
      observation: {
        ...baseObs,
        language: "x".repeat(33),
      },
    });
    expect(tooLong.success).toBe(false);
  });
});

describe("message size limits", () => {
  it("measures serialized bytes", () => {
    expect(serializedMessageBytes({ a: "aaa" })).toBeGreaterThan(0);
    expect(serializedMessageBytes(undefined)).toBeGreaterThanOrEqual(0);
  });

  it("bounds general messages to 2 MiB and screenshots to 8 MiB", () => {
    const small = { data: "x".repeat(1024) };
    expect(isWithinWorkerMessageLimit(small, "general")).toBe(true);

    const overGeneral = { data: "x".repeat(3 * 1024 * 1024) };
    expect(isWithinWorkerMessageLimit(overGeneral, "general")).toBe(false);
    expect(isWithinWorkerMessageLimit(overGeneral, "screenshot")).toBe(true);
  });
});

describe("IPC clear-cache schema rejects caller paths", () => {
  it("accepts a valid account-scoped clear request", () => {
    const result = managedBrowserClearCacheInputSchema().safeParse({
      scope: "account",
      accountId: 42,
      activeSessionDecision: "defer",
      confirmationId: "confirm-1234",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a smuggled filesystem path", () => {
    const result = managedBrowserClearCacheInputSchema().safeParse({
      scope: "account",
      accountId: 42,
      activeSessionDecision: "defer",
      confirmationId: "confirm-1234",
      path: "/home/user/.cache",
    });
    expect(result.success).toBe(false);
  });

  it("rejects an all-scope request carrying an accountId form", () => {
    const result = managedBrowserClearCacheInputSchema().safeParse({
      scope: "all",
      accountId: 42,
      activeSessionDecision: "skip_active",
      confirmationId: "confirm-1234",
    });
    expect(result.success).toBe(false);
  });

  it("requires accountId for account-scope cache status", () => {
    expect(
      managedBrowserGetCacheStatusInputSchema().safeParse({ scope: "account" })
        .success
    ).toBe(false);
    expect(
      managedBrowserGetCacheStatusInputSchema().safeParse({
        scope: "account",
        accountId: 7,
      }).success
    ).toBe(true);
  });
});

describe("AI tool schemas", () => {
  it("start session takes an account id and purpose only", () => {
    expect(
      browserStartSessionToolSchema().safeParse({
        account_id: 9,
        purpose: "Reply to unanswered YouTube comments",
      }).success
    ).toBe(true);
    expect(
      browserStartSessionToolSchema().safeParse({
        account_id: 9,
        purpose: "x",
        cookies: [{ name: "SID" }],
      }).success
    ).toBe(false);
  });

  it("navigate requires a URL and session", () => {
    expect(
      browserNavigateToolSchema().safeParse({
        session_id: "mb_7f2abc123def",
        url: "https://www.youtube.com/",
      }).success
    ).toBe(true);
    expect(
      browserNavigateToolSchema().safeParse({
        session_id: "mb_7f2abc123def",
        url: "file:///etc/passwd",
      }).success
    ).toBe(false);
  });

  it("FOCUS_WINDOW replies match the outbound schema", () => {
    const focused = managedBrowserOutboundSchema().safeParse({
      ...base,
      type: "SESSION_STATE_CHANGED",
      state: "ready",
      reasonCode: "window_focused",
    });
    expect(focused.success).toBe(true);
    const hidden = managedBrowserOutboundSchema().safeParse({
      ...base,
      sequence: 1,
      type: "WORKER_ERROR",
      code: "action_not_allowed",
      message: "window not focusable (headless or closed)",
    });
    expect(hidden.success).toBe(true);
    // The previous replies omitted reasonCode and used errorCode, so the
    // parent dropped them and "Open browser" never completed.
    expect(
      managedBrowserOutboundSchema().safeParse({
        ...base,
        type: "SESSION_STATE_CHANGED",
        state: "ready",
      }).success
    ).toBe(false);
    expect(
      managedBrowserOutboundSchema().safeParse({
        ...base,
        type: "WORKER_ERROR",
        errorCode: "focus_unavailable",
        message: "window not focusable (headless or closed)",
      }).success
    ).toBe(false);
  });

  it("run actions requires the producing page revision", () => {
    const result = browserRunActionsToolSchema().safeParse({
      session_id: "mb_7f2abc123def",
      page_revision: 4,
      program: {
        actions: [{ type: "fill", ref: "e_abc123", pageRevision: 4, value: "hi" }],
      },
    });
    expect(result.success).toBe(true);
  });

  it("run actions defaults omitted per-action pageRevision from top-level page_revision", () => {
    const parsed = browserRunActionsToolSchema().safeParse({
      session_id: "mb_fec35d7e07704e0e",
      page_revision: 7,
      program: {
        actions: [
          { type: "fill", ref: "e_h6083y", value: "test" },
          { type: "click", ref: "e_btn1" },
          { type: "hover", ref: "e_hov1" },
          { type: "clear", ref: "e_clr1" },
          { type: "select", ref: "e_sel1", values: ["o_0"] },
          { type: "scroll", direction: "down", amount: 200 },
          {
            type: "if",
            condition: "element",
            ref: "e_btn1",
            then: [{ type: "click", ref: "e_then1" }],
            else: [{ type: "fill", ref: "e_else1", value: "fallback" }],
          },
          {
            type: "repeat",
            condition: "text",
            text: "more",
            maxIterations: 2,
            body: [{ type: "click", ref: "e_body1" }],
          },
        ],
        intent: "probe whether action execution layer works at all",
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.program.actions[0]).toMatchObject({
      type: "fill",
      ref: "e_h6083y",
      pageRevision: 7,
      value: "test",
    });
    expect(parsed.data.program.actions[1]).toMatchObject({
      type: "click",
      ref: "e_btn1",
      pageRevision: 7,
    });
    expect(parsed.data.program.actions[2]).toMatchObject({
      type: "hover",
      pageRevision: 7,
    });
    expect(parsed.data.program.actions[3]).toMatchObject({
      type: "clear",
      pageRevision: 7,
    });
    expect(parsed.data.program.actions[4]).toMatchObject({
      type: "select",
      pageRevision: 7,
    });
    expect(parsed.data.program.actions[5]).toEqual({
      type: "scroll",
      direction: "down",
      amount: 200,
    });
    expect(parsed.data.program.actions[6]).toMatchObject({
      type: "if",
      then: [{ type: "click", ref: "e_then1", pageRevision: 7 }],
      else: [{ type: "fill", ref: "e_else1", value: "fallback", pageRevision: 7 }],
    });
    expect(parsed.data.program.actions[7]).toMatchObject({
      type: "repeat",
      maxIterations: 2,
      body: [{ type: "click", ref: "e_body1", pageRevision: 7 }],
    });
  });

  it("run actions normalizes snake_case action timing/revision keys and rejects invalid/missing values", () => {
    const snake = browserRunActionsToolSchema().safeParse({
      session_id: "mb_7f2abc123def",
      page_revision: 5,
      program: {
        actions: [
          { type: "fill", ref: "e_abc123", page_revision: 5, value: "hi" },
          { type: "wait_for", condition: "networkidle", timeout_ms: 1500 },
          {
            type: "repeat",
            condition: "text",
            text: "load",
            max_iterations: 3,
            body: [{ type: "click", ref: "e_more" }],
          },
        ],
      },
    });
    expect(snake.success).toBe(true);
    if (snake.success) {
      expect(snake.data.program.actions[0]).toMatchObject({ pageRevision: 5 });
      expect(snake.data.program.actions[1]).toMatchObject({ timeoutMs: 1500 });
      expect(snake.data.program.actions[2]).toMatchObject({
        maxIterations: 3,
        body: [{ type: "click", ref: "e_more", pageRevision: 5 }],
      });
    }

    // Preserves explicit action pageRevision when provided
    const explicit = browserRunActionsToolSchema().safeParse({
      session_id: "mb_7f2abc123def",
      page_revision: 5,
      program: {
        actions: [{ type: "click", ref: "e_abc123", pageRevision: 3 }],
      },
    });
    expect(explicit.success).toBe(true);
    if (explicit.success) {
      expect(explicit.data.program.actions[0]).toMatchObject({ pageRevision: 3 });
    }

    // Missing top-level page_revision still fails
    const missingTop = browserRunActionsToolSchema().safeParse({
      session_id: "mb_7f2abc123def",
      program: {
        actions: [{ type: "fill", ref: "e_abc123", value: "hi" }],
      },
    });
    expect(missingTop.success).toBe(false);

    // Invalid snake_case page_revision inside action still fails
    const invalidSnake = browserRunActionsToolSchema().safeParse({
      session_id: "mb_7f2abc123def",
      page_revision: 5,
      program: {
        actions: [{ type: "fill", ref: "e_abc123", page_revision: 0, value: "hi" }],
      },
    });
    expect(invalidSnake.success).toBe(false);

    // Unknown top-level or action keys still fail strict validation
    const unknownKey = browserRunActionsToolSchema().safeParse({
      session_id: "mb_7f2abc123def",
      page_revision: 5,
      program: {
        actions: [{ type: "fill", ref: "e_abc123", value: "hi", unknownField: 1 }],
      },
    });
    expect(unknownKey.success).toBe(false);

    const unknownTopKey = browserRunActionsToolSchema().safeParse({
      session_id: "mb_7f2abc123def",
      page_revision: 5,
      extra_field: "bad",
      program: {
        actions: [{ type: "click", ref: "e_abc123" }],
      },
    });
    expect(unknownTopKey.success).toBe(false);
  });

  it("accepts top-level intent and folds it into program.intent", () => {
    const parsed = browserRunActionsToolSchema().safeParse({
      intent:
        'Verify whether direct page actions execute after the bug fix — click the "Start your blog, free" link',
      page_revision: 7,
      program: {
        actions: [
          { type: "click", ref: "e_znzgkk" },
          { type: "wait_for", condition: "navigation", timeoutMs: 15000 },
        ],
      },
      session_id: "mb_9ea1de25a3454c8a",
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect("intent" in parsed.data).toBe(false);
    expect(parsed.data.program.intent).toBe(
      'Verify whether direct page actions execute after the bug fix — click the "Start your blog, free" link'
    );
    expect(parsed.data.program.actions[0]).toMatchObject({
      type: "click",
      ref: "e_znzgkk",
      pageRevision: 7,
    });
    expect(parsed.data.program.actions[1]).toEqual({
      type: "wait_for",
      condition: "navigation",
      timeoutMs: 15000,
    });
  });

  it("normalizes top-level actions/pageRevision, select expectedValues, wait_for defaults, and enforces strict bounds", () => {
    const wrapped = browserRunActionsToolSchema().safeParse({
      session_id: "mb_9ea1de25a3454c8a",
      pageRevision: 7,
      intent: "submit choice and wait",
      actions: [
        { type: "select", ref: "e_sel1", values: ["o_0"], expectedValues: ["en"] },
        { type: "wait_for", condition: "element", ref: "e_done", pageRevision: 7 },
      ],
    });
    expect(wrapped.success).toBe(true);
    if (wrapped.success) {
      expect(wrapped.data.page_revision).toBe(7);
      expect(wrapped.data.program.intent).toBe("submit choice and wait");
      expect(wrapped.data.program.actions[0]).toMatchObject({
        type: "select",
        ref: "e_sel1",
        pageRevision: 7,
        values: ["o_0"],
        expected_values: ["en"],
      });
      expect(wrapped.data.program.actions[1]).toEqual({
        type: "wait_for",
        condition: "element",
        ref: "e_done",
        timeoutMs: 10_000,
      });
    }

    // Explicit program.intent takes precedence over top-level intent
    const bothIntents = browserRunActionsToolSchema().safeParse({
      session_id: "mb_9ea1de25a3454c8a",
      page_revision: 7,
      intent: "outer intent",
      program: {
        intent: "inner intent",
        actions: [{ type: "scroll", direction: "down", amount: 100 }],
      },
    });
    expect(bothIntents.success).toBe(true);
    if (bothIntents.success) {
      expect(bothIntents.data.program.intent).toBe("inner intent");
    }

    // Oversized or non-string top-level intent still fails
    expect(
      browserRunActionsToolSchema().safeParse({
        session_id: "mb_9ea1de25a3454c8a",
        page_revision: 7,
        intent: "x".repeat(301),
        program: { actions: [{ type: "scroll", direction: "down", amount: 100 }] },
      }).success
    ).toBe(false);
    expect(
      browserRunActionsToolSchema().safeParse({
        session_id: "mb_9ea1de25a3454c8a",
        page_revision: 7,
        intent: 42,
        program: { actions: [{ type: "scroll", direction: "down", amount: 100 }] },
      }).success
    ).toBe(false);

    // Passing both top-level actions and program fails strict validation
    expect(
      browserRunActionsToolSchema().safeParse({
        session_id: "mb_9ea1de25a3454c8a",
        page_revision: 7,
        actions: [{ type: "scroll", direction: "down", amount: 100 }],
        program: { actions: [{ type: "scroll", direction: "up", amount: 100 }] },
      }).success
    ).toBe(false);

    // Invalid wait_for timeoutMs still fails
    expect(
      browserRunActionsToolSchema().safeParse({
        session_id: "mb_9ea1de25a3454c8a",
        page_revision: 7,
        program: {
          actions: [{ type: "wait_for", condition: "navigation", timeoutMs: 0 }],
        },
      }).success
    ).toBe(false);
  });
});
