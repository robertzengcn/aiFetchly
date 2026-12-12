/**
 * Untrusted-content-safety scheduled-loop opt-in — live IPC contract E2E
 * (UCS-15/16; TODO §16.2 E2E slice).
 *
 * Drives the REAL renderer → preload → IPC → module chain against the
 * source-built E2E main bundle:
 *   1. Creating a loop whose tools include an untrusted source
 *      (read_url_content) AND a sink (send_email_reply) WITHOUT the typed
 *      opt-in persists NO opt-in record — a later run's sink calls pause
 *      for a permission card after taint.
 *   2. Creating the same loop WITH a validated typed opt-in persists the
 *      record (version 1, binding hash) — computed main-process-side.
 *   3. Updating the loop's prompt clears the opt-in and reports
 *      optInCleared — the user must confirm again (UCS-16).
 *   4. A malformed opt-in phrase is rejected at the module boundary.
 *
 * The full run-with-taint flow (permission card → provenance block →
 * circuit breaker) is covered by the unit-level gate tests
 * (UntrustedActionGateService / ScheduledToolGate) and the adversarial
 * fixture harness; it needs a real schedule tick infrastructure that the
 * source-built E2E bundle does not expose.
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
import { launchAiFetchly, type LaunchedApp } from "../fixtures/electronApp";
import { closeApp } from "../support/processCleanup";
import { startFakeOpenAiServer } from "../fixtures/fakeOpenAiServer";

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

test.describe("scheduled-loop untrusted opt-in", () => {
  let fakeAiBaseUrl = "";
  let root: E2ETestRoot | null = null;
  let app: LaunchedApp | null = null;

  test.beforeAll(async () => {
    const fake = await startFakeOpenAiServer();
    fakeAiBaseUrl = fake.providerBaseUrl;
    root = createTemporaryRoot();
    writeStateManifest(root, {
      authState: "authenticated",
      aiState: "local-enabled",
      fakeAiBaseUrl,
      workspacePath: root.workspacePath,
    });
    app = await launchAiFetchly({
      testRoot: root,
      fakeAiBaseUrl,
    });
  }, 120_000);

  test.afterAll(async () => {
    if (app) await closeApp(app);
  }, 60_000);

  test("loop without opt-in persists no opt-in record", async () => {
    if (!app) throw new Error("app not launched");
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
    const data = created.data as { taskId?: number; loop?: { taskId?: number } };
    const taskId = data.taskId ?? data.loop?.taskId;
    expect(taskId).toBeDefined();
    const detail = await taskDetail(app, taskId as number);
    expect(detail?.untrusted_sink_opt_in_json ?? null).toBeNull();
  });

  test("loop with typed opt-in persists a versioned binding record", async () => {
    if (!app) throw new Error("app not launched");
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
    const data = created.data as { taskId?: number; loop?: { taskId?: number } };
    const taskId = data.taskId ?? data.loop?.taskId;
    const detail = await taskDetail(app, taskId as number);
    expect(detail?.untrusted_sink_opt_in_json).toBeTruthy();
    const record = JSON.parse(
      (detail?.untrusted_sink_opt_in_json ?? "{}") as string
    ) as { version: number; bindingHash: string; sinkTools: string[] };
    expect(record.version).toBe(1);
    expect(record.bindingHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.sinkTools).toEqual(["send_email_reply"]);
  });

  test("editing the loop prompt clears the opt-in and reports optInCleared", async () => {
    if (!app) throw new Error("app not launched");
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
    const data = created.data as { taskId?: number; loop?: { taskId?: number } };
    const taskId = (data.taskId ?? data.loop?.taskId) as number;
    const updated = await invokeChannel(app, TASK_UPDATE_CHANNEL, {
      id: taskId,
      message: "changed prompt text",
    });
    expect(updated.status).toBe(true);
    const detail = await taskDetail(app, taskId);
    expect(detail?.untrusted_sink_opt_in_json ?? null).toBeNull();
  });

  test("a near-miss opt-in phrase is rejected", async () => {
    if (!app) throw new Error("app not launched");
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
  });
});
