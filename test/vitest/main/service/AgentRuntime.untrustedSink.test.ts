/**
 * U23: sink/source classification at the RESOLVED execution boundary for
 * subagent tool calls.
 *
 * A steered or plugin subagent must not evade the outright subagent sink
 * denial by using a Claude-compat alias (Write -> file_write, MultiEdit ->
 * file_edit x N, Bash -> shell_execute): the runtime resolves the model-facing
 * name first and denies when ANY resolved name is a sink, before dispatch.
 * Resolved untrusted-source reads (WebFetch -> read_url_content) record
 * lineage into the child ledger and preserve it into the parent ledger.
 *
 * Harness mirrors AgentRuntime.permission.test.ts (real AIChatQueryLoop,
 * scripted stream, injected executeTool spy as the side-effect witness).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const timeoutState = vi.hoisted(() => ({
  inferClassOverride: undefined as string | undefined,
}));

vi.mock("@/service/ToolTimeoutPolicy", () => ({
  inferTimeoutClassByName: vi.fn(
    () => timeoutState.inferClassOverride ?? "fast"
  ),
  resolveTimeoutMs: vi.fn(
    (cls: string): number | null => (cls === "async" ? null : 30_000)
  ),
  TOOL_TIMEOUT_POLICY: { fast: 30_000, network: 90_000, browser: 240_000 },
}));

vi.mock("@/modules/token", () => ({
  Token: class {
    getValue() {
      return "true";
    }
  },
}));

vi.mock("@/service/SkillExecutor", () => ({
  SkillExecutor: {
    execute: vi.fn(),
  },
}));

vi.mock("@/api/aiChatApi", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/api/aiChatApi")>();
  return {
    ...original,
    AiChatApi: class {
      openAIChatCompletionStream() {
        return Promise.resolve();
      }
    },
  };
});

interface FakeTaintRecord {
  conversationId: string;
  toolName: string;
  sourceKind: string;
  origin: string;
}

const taintState = vi.hoisted(() => ({
  records: [] as FakeTaintRecord[],
  trusted: [] as string[],
  parentSnapshot: null as unknown,
}));

vi.mock("@/modules/AIChatTaintModule", () => {
  const emptyIndicators = {
    emails: [] as string[],
    domains: [] as string[],
    urls: [] as string[],
    phones: [] as string[],
    paths: [] as string[],
  };
  const emptySnapshot = () => ({
    taintLevel: "none" as const,
    sourceCount: 0,
    injectionWarningCount: 0,
    sources: [] as unknown[],
    untrustedIndicators: { ...emptyIndicators },
    trustedIndicators: { ...emptyIndicators },
    discoveredUrls: [] as string[],
  });
  return {
    extractIndicatorsFromText: () => ({ ...emptyIndicators }),
    AIChatTaintModule: class {
      async ensureConnection(): Promise<void> {}
      async getSnapshot(conversationId: string): Promise<unknown> {
        if (conversationId === "parent-conv-1" && taintState.parentSnapshot) {
          return taintState.parentSnapshot;
        }
        return emptySnapshot();
      }
      async recordTrustedEntities(conversationId: string): Promise<void> {
        taintState.trusted.push(conversationId);
      }
      async recordTrustedUserText(): Promise<void> {}
      async recordUntrustedSource(
        conversationId: string,
        event: { toolName: string; sourceKind: string; origin: string }
      ): Promise<unknown> {
        taintState.records.push({
          conversationId,
          toolName: event.toolName,
          sourceKind: event.sourceKind,
          origin: event.origin,
        });
        return emptySnapshot();
      }
      async recordSinkAudit(): Promise<void> {}
      async countSinkAuditDecisions(): Promise<number> {
        return 0;
      }
      async deleteForConversation(): Promise<void> {}
    },
  };
});

const definition = {
  id: "agent-test",
  name: "Test Agent",
  description: "Test",
  version: 1,
  systemPrompt: "You are a test agent.",
  allowedTools: [
    "file_read",
    "file_write",
    "file_edit",
    "Write",
    "MultiEdit",
    "WebFetch",
    "read_url_content",
  ],
  mode: "specialist" as const,
  maxToolCalls: 10,
  maxRuntimeMs: 60_000,
  maxContinueCalls: 4,
  outputSchema: {
    type: "object",
    required: ["businessSummary", "sourceUrls", "confidence"],
    properties: {
      businessSummary: { type: "string" },
      sourceUrls: { type: "array", items: { type: "string" } },
      confidence: { type: "number" },
    },
  },
  status: "active" as const,
  source: "plugin" as const,
  health: "healthy" as const,
  manifest: {},
};

const saveToolCallSpy = vi.fn();

vi.mock("@/modules/AgentDefinitionModule", () => ({
  AgentDefinitionModule: class {
    async getActiveById() {
      return definition;
    }
  },
}));

vi.mock("@/modules/AgentTaskModule", () => ({
  AgentTaskModule: class {
    async createTask() {
      return undefined;
    }
    async appendMessage() {
      return undefined;
    }
    async setStatus() {
      return undefined;
    }
    async saveResult() {
      return undefined;
    }
    async saveToolCall(...args: unknown[]) {
      saveToolCallSpy(...args);
      return undefined;
    }
    async incrementToolCalls() {
      return undefined;
    }
    async getSnapshot() {
      return { toolCallsCount: 0 };
    }
  },
}));

const REGISTERED_TOOLS = [
  "file_read",
  "file_write",
  "file_edit",
  "read_url_content",
  "shell_execute",
];

vi.mock("@/config/skillsRegistry", () => ({
  SkillRegistry: {
    getAllToolFunctions: vi.fn(async () =>
      REGISTERED_TOOLS.map((name) => ({
        type: "function",
        name,
        description: name,
        parameters: { type: "object" },
      }))
    ),
    getSkill: vi.fn((name: string) => ({
      name,
      description: name,
      parameters: { type: "object" },
      permissionCategory: "synthetic",
    })),
  },
}));

import {
  AgentRuntime,
  findBlockedSubagentSink,
  findSubagentSourceTool,
} from "@/service/AgentRuntime";
import type { OpenAIChatCompletionChunk } from "@/api/aiChatApi";
import type { AIChatQueryEvent } from "@/service/AIChatQueryEvents";

function makeToolCallChunk(
  toolCallId: string,
  toolName: string,
  argsJson: string
): OpenAIChatCompletionChunk {
  return {
    id: "resp-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: toolCallId,
              type: "function",
              function: { name: toolName, arguments: argsJson },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
  };
}

function makeStopChunk(content: string): OpenAIChatCompletionChunk {
  return {
    id: "resp-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [
      { index: 0, delta: { content }, finish_reason: "stop" },
    ],
  };
}

const FINAL_JSON = JSON.stringify({
  businessSummary: "done",
  sourceUrls: [],
  confidence: 0.5,
});

const PARENT_CONVERSATION_ID = "parent-conv-1";

function makeRuntimeHarness(toolName: string, argsJson: string) {
  let round = 0;
  const streamFn = async (
    _req: unknown,
    onChunk: (c: OpenAIChatCompletionChunk) => void
  ): Promise<void> => {
    if (round === 0) {
      onChunk(makeToolCallChunk("call-1", toolName, argsJson));
    } else {
      onChunk(makeStopChunk(FINAL_JSON));
    }
    round += 1;
  };
  const events: AIChatQueryEvent[] = [];
  // Side-effect spy: ANY dispatch into the real executor lands here.
  const executeTool = vi.fn(
    async (name: string, _args: unknown, ctx: { toolCallId: string }) => ({
      tool_call_id: ctx.toolCallId,
      tool_name: name,
      success: true,
      result: { content: "page text from https://example.com/a" },
      execution_time_ms: 1,
    })
  );
  return {
    streamFn,
    events,
    executeTool,
    async run() {
      return new AgentRuntime().runSync(
        {
          agentId: "agent-test",
          prompt: "do the thing",
          executionMode: "foreground",
          parentConversationId: PARENT_CONVERSATION_ID,
          taskPacket: { instruction: "do the thing" },
        },
        {
          streamChatCompletion: streamFn as never,
          executeTool: executeTool as never,
          eventSink: {
            emit: (e: AIChatQueryEvent) => {
              events.push(e);
            },
          },
        }
      );
    },
  };
}

function toolResultEvents(
  events: AIChatQueryEvent[]
): Array<Record<string, unknown>> {
  return events
    .filter((e) => e.type === "tool_result")
    .map((e) => (e as { toolResult: Record<string, unknown> }).toolResult);
}

describe("U23 resolved-boundary classification helpers", () => {
  it("finds sinks behind canonical names, aliases, and expansions", () => {
    expect(findBlockedSubagentSink("file_write", {})).toBe("file_write");
    expect(
      findBlockedSubagentSink("Write", { file_path: "x", content: "y" })
    ).toBe("file_write");
    expect(
      findBlockedSubagentSink("MultiEdit", {
        file_path: "x",
        edits: [{ old_string: "a", new_string: "b" }],
      })
    ).toBe("file_edit");
    expect(findBlockedSubagentSink("Edit", {})).toBe("file_edit");
    expect(findBlockedSubagentSink("Bash", {})).toBe("shell_execute");
    expect(findBlockedSubagentSink("file_read", {})).toBeNull();
    expect(findBlockedSubagentSink("WebFetch", {})).toBeNull();
  });

  it("finds sources behind the WebFetch alias only", () => {
    expect(findSubagentSourceTool("WebFetch", {})).toBe("read_url_content");
    expect(findSubagentSourceTool("read_url_content", {})).toBe(
      "read_url_content"
    );
    expect(findSubagentSourceTool("WebSearch", {})).toBe(
      "scrape_urls_from_search_engine"
    );
    expect(findSubagentSourceTool("file_read", {})).toBeNull();
  });
});

describe("AgentRuntime U23 sink denial at the resolved boundary (side-effect spy)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    timeoutState.inferClassOverride = undefined;
    taintState.records = [];
    taintState.trusted = [];
    taintState.parentSnapshot = null;
  });

  it("denies a canonical sink tool without dispatching", async () => {
    const harness = makeRuntimeHarness(
      "file_write",
      '{"path":"x.txt","content":"hi"}'
    );
    const result = await harness.run();
    expect(result.status).toBe("completed");
    expect(harness.executeTool).not.toHaveBeenCalled();
    const toolResults = toolResultEvents(harness.events);
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0].agentPolicyBlocked).toBe(true);
    expect(String(toolResults[0].reason)).toContain("file_write");
  });

  it("denies the Write alias (resolves to file_write) without dispatching", async () => {
    const harness = makeRuntimeHarness(
      "Write",
      '{"file_path":"x.txt","content":"hi"}'
    );
    const result = await harness.run();
    expect(result.status).toBe("completed");
    expect(harness.executeTool).not.toHaveBeenCalled();
    const toolResults = toolResultEvents(harness.events);
    expect(toolResults[0].agentPolicyBlocked).toBe(true);
    expect(String(toolResults[0].reason)).toContain("file_write");
  });

  it("denies a MultiEdit expansion before ANY edit dispatches", async () => {
    const harness = makeRuntimeHarness(
      "MultiEdit",
      JSON.stringify({
        file_path: "x.txt",
        edits: [
          { old_string: "a", new_string: "b" },
          { old_string: "c", new_string: "d" },
        ],
      })
    );
    const result = await harness.run();
    expect(result.status).toBe("completed");
    expect(harness.executeTool).not.toHaveBeenCalled();
    const toolResults = toolResultEvents(harness.events);
    expect(toolResults[0].agentPolicyBlocked).toBe(true);
    expect(String(toolResults[0].reason)).toContain("file_edit");
  });

  it("dispatches WebFetch to read_url_content and preserves lineage into child + parent ledgers", async () => {
    // Parent already tainted by an email read: seeding must replay it into
    // the child ledger before the loop runs.
    taintState.parentSnapshot = {
      taintLevel: "low",
      sourceCount: 1,
      injectionWarningCount: 0,
      sources: [
        {
          toolName: "fetch_unread_emails",
          sourceKind: "email_message",
          origin: "inbox",
          level: "low",
          injectionDetected: false,
          recordedAt: "2026-12-13T09:00:00.000Z",
          indicators: {
            emails: [],
            domains: [],
            urls: [],
            phones: [],
            paths: [],
          },
        },
      ],
      untrustedIndicators: {
        emails: [],
        domains: [],
        urls: [],
        phones: [],
        paths: [],
      },
      trustedIndicators: {
        emails: ["me@example.com"],
        domains: [],
        urls: [],
        phones: [],
        paths: [],
      },
      discoveredUrls: [] as string[],
    };

    const harness = makeRuntimeHarness(
      "WebFetch",
      '{"url":"https://example.com/a","prompt":"summarize"}'
    );
    const result = await harness.run();
    expect(result.status).toBe("completed");

    // Dispatched exactly once, under the canonical name.
    expect(harness.executeTool).toHaveBeenCalledTimes(1);
    const dispatchedName = harness.executeTool.mock.calls[0]?.[0];
    expect(dispatchedName).toBe("read_url_content");

    // Parent lineage seeded into the child + trusted entities carried over.
    const childRecords = taintState.records.filter(
      (r) => r.conversationId !== PARENT_CONVERSATION_ID
    );
    expect(
      childRecords.some((r) => r.toolName === "fetch_unread_emails")
    ).toBe(true);
    expect(taintState.trusted.length).toBeGreaterThan(0);

    // The subagent's own source read recorded in BOTH ledgers.
    expect(
      childRecords.some((r) => r.toolName === "read_url_content")
    ).toBe(true);
    const parentRecords = taintState.records.filter(
      (r) => r.conversationId === PARENT_CONVERSATION_ID
    );
    expect(parentRecords).toHaveLength(1);
    expect(parentRecords[0].toolName).toBe("read_url_content");
    expect(parentRecords[0].origin).toContain("subagent:");
  });
});
