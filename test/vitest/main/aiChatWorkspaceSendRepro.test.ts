import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow, WebContents } from "electron";
import type { ChatRunDetailEvent } from "@/entityTypes/aiChatWorkspaceTypes";
import type { AIChatPendingMessageEvent } from "@/entityTypes/aiChatV2Types";

const tmpDir = path.join(os.tmpdir(), "aifetchly-workspace-send-repro");
const ipcHandlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const webContentsSends: Array<{ channel: string; payload: unknown }> = [];

let serverBaseUrl = "http://127.0.0.1:0";
let nextChatResponder: (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string
) => void = (_req: http.IncomingMessage, res: http.ServerResponse): void => {
  res.writeHead(500);
  res.end("unconfigured");
};

const tokenValues = new Map<string, string>();

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>): void => {
      ipcHandlers.set(channel, fn);
    },
    on: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      ipcHandlers.set(channel, fn as never);
    },
  },
  app: {
    getPath: (): string => tmpDir,
    getName: (): string => "aiFetchly",
  },
  BrowserWindow: {
    getAllWindows: (): unknown[] => [],
  },
  safeStorage: {
    isEncryptionAvailable: (): boolean => false,
    encryptString: (s: string): Buffer => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer): string => b.toString("utf8"),
  },
}));

vi.mock("@/config/viteLoginUrl", () => ({
  normalizeViteLoginUrlString: (s: string): string => s,
  resolveViteLoginBase: (): { value: string; source: "process.env.VITE_LOGIN_URL" } => ({
    value: serverBaseUrl,
    source: "process.env.VITE_LOGIN_URL" as const,
  }),
}));

vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(key: string): string {
      return tokenValues.get(key) ?? "";
    }
    setValue(key: string, value: string): void {
      tokenValues.set(key, value);
    }
  },
}));

vi.mock("@/service/DesktopNotifyService", () => ({
  DesktopNotifyService: {
    getInstance: (): { show: ReturnType<typeof vi.fn> } => ({
      show: vi.fn().mockResolvedValue(false),
    }),
  },
}));

vi.mock("@/config/skillsRegistry", () => ({
  SkillRegistry: {
    getAllToolFunctions: vi.fn().mockResolvedValue([]),
    getSkill: vi.fn().mockReturnValue(undefined),
  },
}));

import { SqliteDb } from "@/config/SqliteDb";
import {
  AI_CHAT_V2_PENDING_EVENT,
  AI_CHAT_WORKSPACE_BOOTSTRAP,
  AI_CHAT_WORKSPACE_DETAIL_EVENT,
  AI_CHAT_WORKSPACE_SELECT,
  AI_CHAT_WORKSPACE_START_RUN,
  AI_CHAT_WORKSPACE_SUMMARY_EVENT,
} from "@/config/channellist";
import {
  TOKENNAME,
  REFRESHTOKEN,
  USER_AI_ENABLED,
  USERSDBPATH,
  USERID,
} from "@/config/usersetting";
import {
  registerAiChatWorkspaceIpcHandlers,
  resetAiChatWorkspaceCoordinatorForScopeChange,
} from "@/main-process/communication/ai-chat-workspace-ipc";
import {
  getQueryEngine,
  getQueueService,
  resetAiChatV2RuntimeForDatabaseSwitch,
} from "@/main-process/communication/ai-chat-v2-ipc";
import { AIChatV2EventBroadcaster } from "@/service/AIChatV2EventBroadcaster";

function cleanDbFiles(): void {
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  for (const f of fs.readdirSync(tmpDir)) {
    if (f.startsWith("scraper.db")) {
      try {
        fs.unlinkSync(path.join(tmpDir, f));
      } catch {
        // ignore locked leftovers
      }
    }
  }
}

async function waitFor(
  pred: () => boolean | Promise<boolean>,
  timeoutMs = 5000
): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

function makeFakeWebContents(): WebContents {
  return {
    id: 1,
    isDestroyed: () => false,
    once: () => undefined,
    send: (channel: string, payload: unknown) => {
      webContentsSends.push({ channel, payload });
    },
  } as unknown as WebContents;
}

function parseIpcPayload<T>(raw: unknown): T {
  if (typeof raw === "string") {
    return JSON.parse(raw) as T;
  }
  return raw as T;
}

function dumpSends(label: string): void {
  console.log(
    label,
    JSON.stringify(
      webContentsSends.map((x) => {
        const p = parseIpcPayload<Record<string, unknown>>(x.payload);
        return {
          ch: x.channel,
          evt: p?.eventType ?? p?.reason ?? p?.status,
          conv: p?.conversationId,
          runtime: p?.runtimeStatus,
          payload: p?.payload,
        };
      })
    )
  );
}

describe("Real IPC -> Queue -> Coordinator -> QueryEngine -> QueryLoop -> HTTP SSE pipeline", () => {
  let server: http.Server;

  beforeAll(async () => {
    cleanDbFiles();
    (SqliteDb as unknown as { instance: unknown }).instance = null;
    (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath = null;
    (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/apis/api/ai/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              object: "list",
              data: [
                { id: "DeepSeek-V4.1-Flash", object: "model" },
                { id: "glm-5.3-flash", object: "model" },
                { id: "auto", object: "model" },
              ],
              small_model: { available: false },
            })
          );
          return;
        }
        if (req.url === "/apis/api/ai/v1/chat/completions") {
          nextChatResponder(req, res, body);
          return;
        }
        res.writeHead(404);
        res.end("not found");
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("bad server address");
    serverBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    // The queue, engine, and coordinator are process singletons. This file
    // replaces the SQLite file at the same path, so the path check does not
    // drop them. Drop them before the file is deleted so the next case
    // claims and promotes on the new connection. (e2940934d keeps pending
    // claims on the live database connection, so per-test recreation is
    // safe and exercises the connection-switch path.)
    resetAiChatV2RuntimeForDatabaseSwitch();
    resetAiChatWorkspaceCoordinatorForScopeChange();
    AIChatV2EventBroadcaster.getInstance().clearWindows();

    cleanDbFiles();
    (SqliteDb as unknown as { instance: unknown }).instance = null;
    (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath = null;
    (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;

    tokenValues.clear();
    tokenValues.set(USERSDBPATH, tmpDir);
    tokenValues.set(USER_AI_ENABLED, "true");
    tokenValues.set(TOKENNAME, "jwt-token");
    tokenValues.set(REFRESHTOKEN, "refresh-token");
    tokenValues.set(USERID, "1");

    webContentsSends.length = 0;
    ipcHandlers.clear();

    SqliteDb.getInstance(tmpDir);
    await SqliteDb.ensureInitialized();

    registerAiChatWorkspaceIpcHandlers();
    AIChatV2EventBroadcaster.getInstance().register({
      isDestroyed: () => false,
      once: () => undefined,
      webContents: makeFakeWebContents(),
    } as unknown as BrowserWindow);

    const bootstrapHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_BOOTSTRAP);
    if (bootstrapHandler) {
      await bootstrapHandler({ sender: makeFakeWebContents() });
    }
  });

  afterEach(async () => {
    try {
      await getQueueService().clearAll();
    } catch {
      // ignore
    }
  });

  it("streams response and reaches complete when aifetchserver omits [DONE] and emits reasoning_content before content", async () => {
    nextChatResponder = (_req: http.IncomingMessage, res: http.ServerResponse): void => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.write(
        'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1796277639,"model":"auto","choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning_content":null,"reasoning_summary":null,"reasoning_delta":null,"tool_calls":null},"finish_reason":null}]}\n\n'
      );
      res.write(": ping - 2026-12-03 06:00:55+00:00\n\n");
      res.write(
        'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1796277639,"model":"glm-5.3-flash","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"Thinking..."},"finish_reason":null}]}\n\n'
      );
      res.write(
        'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1796277639,"model":"glm-5.3-flash","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\n'
      );
      res.write(
        'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1796277639,"model":"glm-5.3-flash","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n'
      );
      res.end();
    };

    const startHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_START_RUN);
    expect(startHandler).toBeDefined();

    const sender = makeFakeWebContents();
    const selectHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_SELECT)!;
    // Match createAndSelectWorkspaceChat -> loadSelection(id) -> selectConversation(id, 1) before startChatRun.
    await selectHandler({ sender }, { conversationId: "v2-send-repro-1", generation: 1 });

    const result = (await startHandler!(
      { sender },
      {
        conversationId: "v2-send-repro-1",
        clientRequestId: "cr-real-1",
        message: "Reply with OK",
      }
    )) as { status: boolean; data: { conversationId: string; status: string } };

    expect(result.status).toBe(true);

    try {
      await waitFor(
        () =>
          webContentsSends.some(
            (m) =>
              m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT &&
              parseIpcPayload<ChatRunDetailEvent>(m.payload).eventType ===
                "complete"
          ),
        2000
      );
    } finally {
      dumpSends("CASE1_SENDS");
    }

    const detailTypes = webContentsSends
      .filter((m) => m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT)
      .map((m) => parseIpcPayload<ChatRunDetailEvent>(m.payload).eventType);
    expect(detailTypes).toContain("start");
    expect(detailTypes).toContain("token");
    expect(detailTypes).toContain("complete");
  }, 15000);

  it("handles Bifrost glm-5.3-flash chunks where finish_reason is nested inside delta without [DONE]", async () => {
    nextChatResponder = (_req: http.IncomingMessage, res: http.ServerResponse): void => {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(
        'data: {"id":"chatcmpl-bifrost","object":"chat.completion.chunk","created":1796277360,"model":"glm-5.3-flash","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n'
      );
      res.write(
        'data: {"id":"10a38e13","object":"chat.completion.chunk","created":1796277365,"model":"GLM-5.3-Flash","choices":[{"index":0,"delta":{"role":"assistant","content":"OK"},"finish_reason":null}]}\n\n'
      );
      res.write(
        'data: {"id":"10a38e13","object":"chat.completion.chunk","created":1796277365,"model":"GLM-5.3-Flash","choices":[{"index":0,"delta":{"role":"assistant","finish_reason":"stop"}}]}\n\n'
      );
      res.write(
        'data: {"id":"10a38e13","object":"chat.completion.chunk","created":1796277365,"model":"GLM-5.3-Flash","choices":[{"index":0,"delta":{},"finish_reason":null}],"usage":{"prompt_tokens":146,"completion_tokens":3,"total_tokens":150}}\n\n'
      );
      res.end();
    };

    const startHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_START_RUN)!;
    const selectHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_SELECT)!;
    const sender = makeFakeWebContents();
    await selectHandler({ sender }, { conversationId: "v2-send-repro-bifrost", generation: 1 });

    const result = (await startHandler(
      { sender },
      {
        conversationId: "v2-send-repro-bifrost",
        clientRequestId: "cr-real-bifrost-1",
        message: "Reply with OK",
        model: "glm-5.3-flash",
      }
    )) as { status: boolean; data: { conversationId: string } };
    expect(result.status).toBe(true);

    await waitFor(
      () =>
        webContentsSends.some(
          (m) =>
            m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT &&
            parseIpcPayload<ChatRunDetailEvent>(m.payload).eventType === "complete"
        ),
      2000
    );

    const completeEvt = webContentsSends
      .filter((m) => m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT)
      .map((m) => parseIpcPayload<ChatRunDetailEvent>(m.payload))
      .find((e) => e.eventType === "complete");
    expect(completeEvt?.payload.finishReason).toBe("stop");
    expect(completeEvt?.payload.fullContent).toBe("OK");
  }, 15000);

  it("propagates aifetchserver finish_reason='error' chunk (HTTP 504 inside SSE) to renderer instead of hanging or staying empty", async () => {
    let postCount = 0;
    nextChatResponder = (_req: http.IncomingMessage, res: http.ServerResponse): void => {
      postCount += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(
        'data: {"id":"chatcmpl-err","object":"chat.completion.chunk","created":1796277639,"model":"DeepSeek-V4.1-Flash","choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning_content":null,"reasoning_summary":null,"reasoning_delta":null,"tool_calls":null},"finish_reason":null}]}\n\n'
      );
      res.write(
        'data: {"id":"chatcmpl-err","object":"chat.completion.chunk","created":1796277639,"model":"DeepSeek-V4.1-Flash","choices":[{"index":0,"delta":{},"finish_reason":"error"}],"error":{"message":"Upstream LLM error: OpenAI streaming API error: 504","type":"upstream_error"}}\n\n'
      );
      res.end();
    };

    const startHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_START_RUN)!;
    const selectHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_SELECT)!;
    const sender = makeFakeWebContents();
    await selectHandler({ sender }, { conversationId: "v2-send-repro-2", generation: 1 });

    const result = (await startHandler(
      { sender },
      {
        conversationId: "v2-send-repro-2",
        clientRequestId: "cr-real-err-1",
        message: "Test 504 chunk",
        model: "DeepSeek-V4.1-Flash",
      }
    )) as { status: boolean; data: { conversationId: string } };
    expect(result.status).toBe(true);

    try {
      await waitFor(
        () =>
          webContentsSends.some((m) => {
            if (m.channel !== AI_CHAT_WORKSPACE_DETAIL_EVENT) return false;
            const evt = parseIpcPayload<ChatRunDetailEvent>(m.payload);
            return evt.eventType === "error" || evt.eventType === "complete";
          }),
        8000
      );
    } finally {
      console.log("CASE2_POST_COUNT:", postCount);
      dumpSends("CASE2_SENDS");
    }

    const detailEvents = webContentsSends
      .filter((m) => m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT)
      .map((m) => parseIpcPayload<ChatRunDetailEvent>(m.payload));
    const errEvt = detailEvents.find((e) => e.eventType === "error");
    expect(errEvt).toBeDefined();
    expect(String(errEvt?.payload.errorMessage ?? errEvt?.payload.error ?? "")).toContain(
      "The AI service is busy or had a transient issue. Please try again in a moment."
    );
    const summaryEvents = webContentsSends
      .filter((m) => m.channel === AI_CHAT_WORKSPACE_SUMMARY_EVENT)
      .map((m) => parseIpcPayload<{ reason?: string; runtimeStatus?: string }>(m.payload));
    expect(summaryEvents.some((s) => s.reason === "run_failed" && s.runtimeStatus === "idle")).toBe(
      true
    );
  }, 15000);

  it("preserves non-retryable chunk.error (402 insufficient_quota) when choices is also present instead of retrying or dropping error", async () => {
    let postCount = 0;
    nextChatResponder = (_req: http.IncomingMessage, res: http.ServerResponse): void => {
      postCount += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(
        'data: {"id":"chatcmpl-quota","object":"chat.completion.chunk","created":1796277639,"model":"DeepSeek-V4.1-Flash","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n'
      );
      res.write(
        'data: {"id":"chatcmpl-quota","object":"chat.completion.chunk","created":1796277639,"model":"DeepSeek-V4.1-Flash","choices":[{"index":0,"delta":{},"finish_reason":"error"}],"error":{"message":"402 Payment Required: insufficient_quota","type":"insufficient_quota","code":"insufficient_quota"}}\n\n'
      );
      res.end();
    };

    const startHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_START_RUN)!;
    const selectHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_SELECT)!;
    const sender = makeFakeWebContents();
    await selectHandler({ sender }, { conversationId: "v2-send-repro-quota", generation: 1 });

    const result = (await startHandler(
      { sender },
      {
        conversationId: "v2-send-repro-quota",
        clientRequestId: "cr-real-quota-1",
        message: "Test 402 chunk error preservation",
        model: "DeepSeek-V4.1-Flash",
      }
    )) as { status: boolean; data: { conversationId: string } };
    expect(result.status).toBe(true);

    await waitFor(
      () =>
        webContentsSends.some(
          (m) =>
            m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT &&
            parseIpcPayload<ChatRunDetailEvent>(m.payload).eventType === "error"
        ),
      4000
    );

    // QueryLoop triggers at most 1 immediate entitlement-reconcile retry on quota errors,
    // never the 4-attempt transient backoff loop.
    expect(postCount).toBeLessThanOrEqual(2);
    const errEvt = webContentsSends
      .filter((m) => m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT)
      .map((m) => parseIpcPayload<ChatRunDetailEvent>(m.payload))
      .find((e) => e.eventType === "error");
    expect(errEvt).toBeDefined();
    expect(String(errEvt?.payload.errorMessage ?? "")).toBe(
      "QUOTA_EXHAUSTED"
    );
  }, 15000);

  it("emits terminal detail & summary error events if engine throws pre-start after queue promotes pending row to sent", async () => {
    const engine = getQueryEngine();
    vi.spyOn(engine, "submitPersistedUserMessage").mockRejectedValueOnce(
      new Error("Pre-start credential error")
    );

    const startHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_START_RUN)!;
    const selectHandler = ipcHandlers.get(AI_CHAT_WORKSPACE_SELECT)!;
    const sender = makeFakeWebContents();
    await selectHandler({ sender }, { conversationId: "v2-send-repro-3", generation: 1 });

    const result = (await startHandler(
      { sender },
      {
        conversationId: "v2-send-repro-3",
        clientRequestId: "cr-prestart-fail-1",
        message: "Fail before start",
      }
    )) as { status: boolean; data: { conversationId: string } };
    expect(result.status).toBe(true);

    await waitFor(
      () =>
        webContentsSends.some(
          (m) =>
            m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT &&
            parseIpcPayload<ChatRunDetailEvent>(m.payload).eventType === "error"
        ),
      2000
    );

    const pendingStatuses = webContentsSends
      .filter((m) => m.channel === AI_CHAT_V2_PENDING_EVENT)
      .map((m) => parseIpcPayload<AIChatPendingMessageEvent>(m.payload).status);
    expect(pendingStatuses).toContain("sent");

    const detailEvents = webContentsSends
      .filter((m) => m.channel === AI_CHAT_WORKSPACE_DETAIL_EVENT)
      .map((m) => parseIpcPayload<ChatRunDetailEvent>(m.payload));
    const errEvt = detailEvents.find((e) => e.eventType === "error");
    expect(errEvt).toBeDefined();
    expect(String(errEvt?.payload.errorMessage ?? "")).toContain(
      "An unexpected error occurred. Please try again."
    );
    const summaryEvents = webContentsSends
      .filter((m) => m.channel === AI_CHAT_WORKSPACE_SUMMARY_EVENT)
      .map((m) => parseIpcPayload<{ reason?: string; runtimeStatus?: string }>(m.payload));
    expect(summaryEvents.some((s) => s.reason === "run_failed" && s.runtimeStatus === "idle")).toBe(
      true
    );
  }, 15000);
});
