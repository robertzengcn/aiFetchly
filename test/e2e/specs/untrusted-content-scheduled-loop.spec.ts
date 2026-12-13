/**
 * Untrusted-content-safety scheduled-loop opt-in — live IPC + renderer E2E
 * (UCS-15/16; design §16.3 release gate slice).
 *
 * Drives the REAL renderer → preload → IPC → module chain against the
 * source-built E2E main bundle:
 *   1. Creating a loop whose tools include an untrusted source
 *      (read_url_content) AND a sink (send_email_reply) WITHOUT the typed
 *      opt-in persists NO opt-in record.
 *   2. Creating the same loop WITH a validated typed opt-in persists the
 *      record (version 1, binding hash) — computed main-process-side.
 *   3. Updating the loop's prompt clears the opt-in and reports
 *      optInCleared — the user must confirm again (UCS-16).
 *   4. A malformed opt-in phrase is rejected at the module boundary.
 *   5. RENDERER flow: typing `/loop ...` in the real composer, ticking the
 *      sink + typing ALLOW in the real approval dialog, and confirming
 *      persists the opt-in — this case fails if the renderer drops the
 *      consent payload on its way to IPC (the U02 regression class).
 *
 * The full run-with-taint flow (permission card → provenance block →
 * circuit breaker) is covered by the unit-level gate tests
 * (UntrustedActionGateService / ScheduledToolGate / breaker helpers) and
 * the adversarial fixture harness; it needs a real schedule tick
 * infrastructure that the source-built E2E bundle does not expose.
 *
 * Each test launches its own isolated app/root (the fixture contract —
 * createTemporaryRoot requires workerIndex + testId) and tears down in
 * `finally` (closeApp → fake server stop → root.remove()).
 *
 * Relative imports only — the E2E test layer is deliberately decoupled from
 * `src/` (design §9.3).
 */

import { test, expect } from "@playwright/test";
import {
  createTemporaryRoot,
  writeStateManifest,
} from "../fixtures/temporaryState";
import type { E2ETestRoot } from "../fixtures/types";
import { RENDERER_ORIGIN } from "../fixtures/types";
import { launchAiFetchly, type LaunchedApp } from "../fixtures/electronApp";
import { closeApp } from "../support/processCleanup";
import {
  startFakeOpenAiServer,
  type FakeOpenAiController,
} from "../fixtures/fakeOpenAiServer";

const LOOP_CREATE_CHANNEL = "ai-chat-v2:scheduled-loop-create";
const LOOP_GET_CHANNEL = "ai-chat-v2:scheduled-loop-get";
const TASK_UPDATE_CHANNEL = "ai-message-task:update";
const TASK_DETAIL_CHANNEL = "ai-message-task:detail";

type InvokeEnvelope = { status: boolean; msg: string; data: unknown };

async function invokeChannel(
  app: LaunchedApp,
  channel: string,
  payload: unknown
): Promise<InvokeEnvelope> {
  return app.mainWindow.evaluate(
    async ([ch, body]) => {
      const api = (
        window as unknown as {
          api: {
            invoke: (
              channel: string,
              data?: unknown
            ) => Promise<InvokeEnvelope | undefined>;
          };
        }
      ).api;
      const resp = await api.invoke(
        ch,
        typeof body === "string" ? body : JSON.stringify(body)
      );
      return resp ?? { status: false, msg: "no response", data: null };
    },
    [channel, payload] as const
  );
}

interface LaunchedTestApp {
  app: LaunchedApp;
  root: E2ETestRoot;
  fakeAi: FakeOpenAiController;
  cleanup: () => Promise<void>;
}

/** Launch one isolated app for one test (fixture contract: root args required). */
async function launchTestApp(): Promise<LaunchedTestApp> {
  const fakeAi = await startFakeOpenAiServer();
  const root = createTemporaryRoot({
    testId: test.info().titlePath.join(" "),
    workerIndex: test.info().workerIndex,
  });
  let app: LaunchedApp | null = null;
  try {
    writeStateManifest(root, {
      authState: "authenticated",
      aiState: "local-enabled",
      fakeAiBaseUrl: fakeAi.providerBaseUrl,
      workspacePath: root.workspacePath,
    });
    app = await launchAiFetchly({
      testRoot: root,
      fakeAiBaseUrl: fakeAi.providerBaseUrl,
    });
  } catch (err) {
    if (app) await closeApp(app).catch(() => undefined);
    await fakeAi.stop().catch(() => undefined);
    root.remove();
    throw err;
  }
  const launched = app;
  return {
    app: launched,
    root,
    fakeAi,
    cleanup: async () => {
      await closeApp(launched).catch(() => undefined);
      await fakeAi.stop().catch(() => undefined);
      root.remove();
    },
  };
}

interface LoopPayload {
  prompt: string;
  rawCommand: string;
  intervalMs: number;
  maxRuns: number;
  maxLifetimeMs: number;
  allowedTools: string[];
  autoApproveTools: boolean;
  untrustedSinkOptIn?: {
    confirmedPhrase: string;
    sinkTools: string[];
  } | null;
}

async function createLoop(
  app: LaunchedApp,
  payload: LoopPayload
): Promise<InvokeEnvelope> {
  return invokeChannel(app, LOOP_CREATE_CHANNEL, payload);
}

interface TaskDetail {
  id?: number;
  untrusted_sink_opt_in_json?: string | null;
}

async function taskDetail(
  app: LaunchedApp,
  taskId: number
): Promise<TaskDetail | null> {
  const resp = await invokeChannel(app, TASK_DETAIL_CHANNEL, { id: taskId });
  if (!resp.status) return null;
  const data = resp.data as { task?: TaskDetail; detail?: TaskDetail } | null;
  return data?.task ?? data?.detail ?? (data as unknown as TaskDetail) ?? null;
}

function createdTaskId(resp: InvokeEnvelope): number {
  const data = resp.data as { taskId?: number; loop?: { taskId?: number } };
  const taskId = data.taskId ?? data.loop?.taskId;
  expect(taskId, "loop create should return a taskId").toBeDefined();
  return taskId as number;
}

function expectOptInRecord(detail: TaskDetail | null): void {
  expect(detail?.untrusted_sink_opt_in_json).toBeTruthy();
  const record = JSON.parse(
    (detail?.untrusted_sink_opt_in_json ?? "{}") as string
  ) as { version: number; bindingHash: string; sinkTools: string[] };
  expect(record.version).toBe(1);
  expect(record.bindingHash).toMatch(/^[0-9a-f]{64}$/);
  expect(record.sinkTools).toEqual(["send_email_reply"]);
}

// ---------------------------------------------------------------------------
// Renderer helpers (mirrors toolResultLifecycle.spec.ts patterns)
// ---------------------------------------------------------------------------

function composer(app: LaunchedApp): import("@playwright/test").Locator {
  return app.mainWindow
    .getByTestId("ai-chat-composer")
    .locator("textarea")
    .first();
}

async function openChat(app: LaunchedApp): Promise<void> {
  await app.mainWindow.goto(`${RENDERER_ORIGIN}/#/aiworkspace`);
  await expect(
    app.mainWindow.getByTestId("chat-center-surface")
  ).toBeVisible({ timeout: 20_000 });
  await expect(composer(app)).toBeVisible({ timeout: 30_000 });
}

async function sendMessage(app: LaunchedApp, text: string): Promise<void> {
  const box = composer(app);
  await expect(box).toBeVisible({ timeout: 15_000 });
  await box.fill(text);
  const send = app.mainWindow.getByTestId("ai-chat-send");
  await expect(send).toBeEnabled({ timeout: 15_000 });
  await send.click();
}

async function firstConversationId(app: LaunchedApp): Promise<string | null> {
  const resp = await invokeChannel(app, "ai-chat-v2:conversations", {});
  if (!resp.status) return null;
  const data = resp.data as
    | ReadonlyArray<{ conversationId: string }>
    | undefined;
  return data?.[0]?.conversationId ?? null;
}

/** Approve an isolated workspace for the first conversation via real IPC. */
async function approveWorkspace(
  app: LaunchedApp,
  rootPath: string
): Promise<string> {
  await expect(app.mainWindow.getByTestId("ai-chat-send")).toBeVisible({
    timeout: 30_000,
  });
  const err = await app.mainWindow.evaluate(async (rootPathInner: string) => {
    const api = (
      window as unknown as {
        api: {
          invoke: (
            c: string,
            d?: unknown
          ) => Promise<
            { status: boolean; data: unknown; msg?: string } | undefined
          >;
        };
      }
    ).api;
    const convResp = await api.invoke(
      "ai-chat-v2:conversations",
      JSON.stringify({})
    );
    const convs = (convResp?.data ?? []) as Array<{ conversationId: string }>;
    if (!convs.length) return "no conversation";
    const setResp = await api.invoke(
      "ai-workspace:set",
      JSON.stringify({
        conversationId: convs[0].conversationId,
        rootPath: rootPathInner,
        label: "e2e",
      })
    );
    const id = (setResp?.data as { id?: unknown } | undefined)?.id;
    if (typeof id !== "number")
      return `no workspace id (${setResp?.msg ?? "?"})`;
    await api.invoke("ai-workspace:approve", JSON.stringify({ id }));
    return undefined;
  }, rootPath);
  expect(err, `workspace setup failed: ${err ?? ""}`).toBeUndefined();
  const conversationId = await firstConversationId(app);
  expect(conversationId).toBeTruthy();
  return conversationId as string;
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

test.describe("scheduled-loop untrusted opt-in", () => {
  test("loop without opt-in persists no opt-in record", async () => {
    test.setTimeout(180_000);
    const { app, cleanup } = await launchTestApp();
    try {
      const created = await createLoop(app, {
        prompt: "check new leads on https://example.com and reply",
        rawCommand: "/loop check leads",
        intervalMs: 3_600_000,
        maxRuns: 5,
        maxLifetimeMs: 86_400_000,
        allowedTools: ["read_url_content", "send_email_reply"],
        autoApproveTools: true,
      });
      expect(created.status).toBe(true);
      const taskId = createdTaskId(created);
      const detail = await taskDetail(app, taskId);
      expect(detail?.untrusted_sink_opt_in_json ?? null).toBeNull();

      // The loop view resolves for the created conversation.
      const data = created.data as { conversationId?: string };
      expect(data.conversationId).toBeTruthy();
      const loopResp = await invokeChannel(app, LOOP_GET_CHANNEL, {
        conversationId: data.conversationId,
      });
      expect(loopResp.status).toBe(true);
      const loop = loopResp.data as { taskId?: number } | null;
      expect(loop?.taskId).toBe(taskId);
    } finally {
      await cleanup();
    }
  });

  test("loop with typed opt-in persists a versioned binding record", async () => {
    test.setTimeout(180_000);
    const { app, cleanup } = await launchTestApp();
    try {
      const created = await createLoop(app, {
        prompt: "watch the inbox and reply to inbound mail",
        rawCommand: "/loop inbox watch",
        intervalMs: 3_600_000,
        maxRuns: 5,
        maxLifetimeMs: 86_400_000,
        allowedTools: ["read_url_content", "send_email_reply"],
        autoApproveTools: true,
        untrustedSinkOptIn: {
          confirmedPhrase: "ALLOW",
          sinkTools: ["send_email_reply"],
        },
      });
      expect(created.status).toBe(true);
      const detail = await taskDetail(app, createdTaskId(created));
      expectOptInRecord(detail);
    } finally {
      await cleanup();
    }
  });

  test("editing the loop prompt clears the opt-in and reports optInCleared", async () => {
    test.setTimeout(180_000);
    const { app, cleanup } = await launchTestApp();
    try {
      const created = await createLoop(app, {
        prompt: "watch the inbox and reply to inbound mail",
        rawCommand: "/loop inbox watch 2",
        intervalMs: 3_600_000,
        maxRuns: 5,
        maxLifetimeMs: 86_400_000,
        allowedTools: ["read_url_content", "send_email_reply"],
        autoApproveTools: true,
        untrustedSinkOptIn: {
          confirmedPhrase: "ALLOW",
          sinkTools: ["send_email_reply"],
        },
      });
      expect(created.status).toBe(true);
      const taskId = createdTaskId(created);
      const updated = await invokeChannel(app, TASK_UPDATE_CHANNEL, {
        id: taskId,
        message: "changed prompt text",
      });
      expect(updated.status).toBe(true);
      const updateData = updated.data as { optInCleared?: boolean } | null;
      expect(updateData?.optInCleared).toBe(true);
      const detail = await taskDetail(app, taskId);
      expect(detail?.untrusted_sink_opt_in_json ?? null).toBeNull();
    } finally {
      await cleanup();
    }
  });

  test("a near-miss opt-in phrase is rejected", async () => {
    test.setTimeout(180_000);
    const { app, cleanup } = await launchTestApp();
    try {
      const created = await createLoop(app, {
        prompt: "watch the inbox and reply to inbound mail",
        rawCommand: "/loop inbox watch 3",
        intervalMs: 3_600_000,
        maxRuns: 5,
        maxLifetimeMs: 86_400_000,
        allowedTools: ["read_url_content", "send_email_reply"],
        autoApproveTools: true,
        untrustedSinkOptIn: {
          confirmedPhrase: "allowed",
          sinkTools: ["send_email_reply"],
        },
      });
      expect(created.status).toBe(false);
    } finally {
      await cleanup();
    }
  });

  test("renderer /loop dialog consent reaches IPC and persists the opt-in", async () => {
    test.setTimeout(300_000);
    const { app, root, fakeAi, cleanup } = await launchTestApp();
    try {
      await fakeAi.setScenario("stream-text");
      await openChat(app);
      await sendMessage(app, `e2e-prep-${Date.now()}`);
      const conversationId = await approveWorkspace(app, root.workspacePath);

      // Stage a loop through the real composer; the approval dialog opens.
      await sendMessage(
        app,
        "/loop 1h check https://example.com/leads and reply to new leads"
      );
      const confirmBtn = app.mainWindow.getByTestId(
        "scheduled-loop-approval-confirm"
      );
      await expect(confirmBtn).toBeVisible({ timeout: 30_000 });

      // Select the sink FIRST (selection changes reset staged consent),
      // then tick the opt-in sink and type the confirmation phrase.
      await app.mainWindow
        .getByTestId("high-impact-check-send_email_reply")
        .click();
      await expect(
        app.mainWindow.getByTestId("scheduled-loop-untrusted-section")
      ).toBeVisible({ timeout: 15_000 });
      // check() on the inner input drives Vuetify's toggle handler; poll
      // until the control registers the interaction (dirty class), then type
      // the phrase. Order matters: selection changes reset staged consent.
      const sinkInput = app.mainWindow
        .getByTestId("untrusted-sink-check-send_email_reply")
        .locator("input")
        .first();
      await sinkInput.check();
      await expect
        .poll(
          async () =>
            app.mainWindow.evaluate(() => {
              const root = document.querySelector(
                '[data-testid="untrusted-sink-check-send_email_reply"]'
              );
              return (
                root
                  ?.querySelector(".v-selection-control")
                  ?.className.includes("--dirty") ?? false
              );
            }),
          { timeout: 5_000 }
        )
        .toBe(true);
      const phraseInput = app.mainWindow
        .getByTestId("scheduled-loop-untrusted-confirm-input")
        .locator("input")
        .first();
      await phraseInput.pressSequentially("ALLOW");
      expect(await phraseInput.inputValue()).toBe("ALLOW");
      // A live phrase error would void the consent payload at confirm time
      // (the dialog treats a non-matching phrase as NO opt-in). The field
      // label legitimately contains the same words, so assert on the
      // rendered error message element specifically.
      const phraseError = app.mainWindow
        .getByTestId("scheduled-loop-untrusted-section")
        .locator(".v-messages__message");
      await expect
        .poll(async () => phraseError.count(), { timeout: 5_000 })
        .toBe(0);
      await confirmBtn.click();

      // The creation result renders in the transcript (the workspace shell
      // does not surface the legacy header chip, so the transcript + IPC
      // assertions below are the observable contract).
      await expect(
        app.mainWindow.getByTestId("workspace-transcript")
      ).toContainText("Scheduled every 1 hour", { timeout: 15_000 });

      // ...and the typed consent persisted main-process-side.
      const loopResp = await invokeChannel(app, LOOP_GET_CHANNEL, {
        conversationId,
      });
      expect(loopResp.status).toBe(true);
      const loop = loopResp.data as { taskId?: number } | null;
      expect(loop?.taskId).toBeDefined();
      const detail = await taskDetail(app, loop?.taskId as number);
      expect(detail, "task detail for the created loop should exist").toBeTruthy();
      expectOptInRecord(detail);
    } finally {
      await cleanup();
    }
  });
});
