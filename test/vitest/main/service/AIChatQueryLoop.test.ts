import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AIChatQueryLoop,
  EMPTY_STOP_AFTER_TOOLS_PROMPT,
  GOAL_TEXT_STOP_CONTINUATION_PROMPT,
  GOAL_TOOL_ROUND_CAP_CONTINUATION_PROMPT,
  MAX_EMPTY_STOP_AFTER_TOOLS_CONTINUATIONS,
  MAX_GOAL_TEXT_STOP_CONTINUATIONS,
  TOOL_ROUND_CAP_CONTINUATION_PROMPT,
  parseTextToolCalls,
  resolveToolChoiceForRound,
  splitConcatenatedToolCallArguments,
  type AIChatQueryLoopDeps,
} from "@/service/AIChatQueryLoop";
import type { AIChatQueryLoopInput } from "@/service/AIChatQueryEvents";
import type {
  OpenAIChatCompletionChunk,
  OpenAIChatCompletionRequest,
  OpenAIChatMessage,
  OpenAITool,
} from "@/api/aiChatApi";
import { HookRegistry } from "@/service/hooks/HookRegistry";
import { setHookAuditLoggerForTests } from "@/service/hooks/HookAuditService";

function makeChunk(
  delta: string,
  finishReason?: string
): OpenAIChatCompletionChunk {
  return {
    id: "resp-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [
      {
        index: 0,
        delta: { content: delta },
        finish_reason: finishReason ?? null,
      },
    ],
  };
}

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

function tool(name: string): OpenAITool {
  return {
    type: "function",
    function: {
      name,
      description: "test tool",
      parameters: { type: "object", properties: {} },
    },
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 1000
): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("AIChatQueryLoop", () => {
  beforeEach(() => {
    HookRegistry.resetForTests();
    setHookAuditLoggerForTests({ log: () => undefined });
  });

  describe("tool choice", () => {
    it("forces SubmitPlanForApproval on explicit submit-now plan requests", () => {
      expect(
        resolveToolChoiceForRound({
          message:
            "Do not ask more questions; submit the plan for approval now.",
          hasTools: true,
          isPlanMode: true,
          round: 0,
          startRound: 0,
        })
      ).toEqual({
        type: "function",
        function: { name: "SubmitPlanForApproval" },
      });
    });

    it("forces shell_execute for direct file removal requests when exposed", () => {
      expect(
        resolveToolChoiceForRound({
          message: "rm the file manual-delete-test.txt",
          hasTools: true,
          isPlanMode: false,
          round: 0,
          startRound: 0,
          exposedToolNames: ["file_read", "shell_execute"],
        })
      ).toEqual({
        type: "function",
        function: { name: "shell_execute" },
      });

      expect(
        resolveToolChoiceForRound({
          message: "delete the file manual-delete-test.txt",
          hasTools: true,
          isPlanMode: false,
          round: 0,
          startRound: 0,
          exposedToolNames: ["file_read", "shell_execute"],
        })
      ).toEqual({
        type: "function",
        function: { name: "shell_execute" },
      });
    });

    it("does not force shell_execute when the shell tool is not exposed", () => {
      expect(
        resolveToolChoiceForRound({
          message: "rm the file manual-delete-test.txt",
          hasTools: true,
          isPlanMode: false,
          round: 0,
          startRound: 0,
          exposedToolNames: ["file_read"],
        })
      ).toBe("auto");
    });

    it("forces a memory save ahead of shell when the user asks to remember", () => {
      expect(
        resolveToolChoiceForRound({
          message:
            "please remember that record those article to a file, and rm the old draft",
          hasTools: true,
          isPlanMode: false,
          round: 0,
          startRound: 0,
          exposedToolNames: ["shell_execute", "save_workspace_memory"],
          forcedFunctionName: "save_workspace_memory",
        })
      ).toEqual({
        type: "function",
        function: { name: "save_workspace_memory" },
      });
    });

    it("keeps plan submission ahead of a forced memory save", () => {
      expect(
        resolveToolChoiceForRound({
          message:
            "Do not ask more questions; submit the plan for approval now.",
          hasTools: true,
          isPlanMode: true,
          round: 0,
          startRound: 0,
          exposedToolNames: ["SubmitPlanForApproval", "save_workspace_memory"],
          forcedFunctionName: "save_workspace_memory",
        })
      ).toEqual({
        type: "function",
        function: { name: "SubmitPlanForApproval" },
      });
    });
  });

  describe("normal streaming", () => {
    it("returns completed with full content when model finishes without tool calls", async () => {
      const emitted: string[] = [];
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(makeChunk("Hello, "));
          onChunk(makeChunk("world!", "stop"));
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "assistant-1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            if (e.type === "token") emitted.push(e.contentDelta);
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      };
      const result = await loop.run(input);
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Hello, world!");
        expect(result.finishReason).toBe("stop");
        expect(result.model).toBe("test-model");
      }
      expect(emitted.join("")).toBe("Hello, world!");
    });
  });

  describe("splitConcatenatedToolCallArguments", () => {
    const malformedCall = (rawArgumentsJson: string) => ({
      index: 0,
      id: "call-1",
      name: "glob_files",
      ok: false as const,
      rawArgumentsJson,
    });

    it("splits concatenated JSON objects into individual calls", () => {
      const calls = splitConcatenatedToolCallArguments(
        malformedCall('{"pattern":"*"}{"pattern":"src/**"}')
      );
      expect(calls).toHaveLength(2);
      expect(calls?.[0]).toMatchObject({
        id: "call-1__split_0",
        name: "glob_files",
        ok: true,
        arguments: { pattern: "*" },
      });
      expect(calls?.[1]).toMatchObject({
        id: "call-1__split_1",
        name: "glob_files",
        ok: true,
        arguments: { pattern: "src/**" },
      });
    });

    it("handles braces and escaped quotes inside string values", () => {
      const calls = splitConcatenatedToolCallArguments(
        malformedCall('{"query":"a } \\"b\\" {c"}{"query":"plain"}')
      );
      expect(calls).toHaveLength(2);
      expect(calls?.[0].arguments).toEqual({ query: 'a } "b" {c' });
      expect(calls?.[1].arguments).toEqual({ query: "plain" });
    });

    it("collapses identical duplicate segments", () => {
      const calls = splitConcatenatedToolCallArguments(
        malformedCall('{"pattern":"*"}{"pattern":"*"}{"pattern":"*"}')
      );
      expect(calls).toHaveLength(1);
      expect(calls?.[0].arguments).toEqual({ pattern: "*" });
    });

    // Finding 6: the dedup is keyed on the RAW segment string, not the
    // parsed object. Two calls that resolve to the same arguments but
    // differ by whitespace are separate provider-issued calls and must be
    // preserved — only exact byte-identical replays (the delta-replay
    // artifact) are collapsed. If the model actually intended two
    // identical calls, the agentic loop continues after salvage and the
    // model can re-issue the second one once it sees the first result.
    it("preserves whitespace-distinct variants of the same object (Finding 6)", () => {
      const calls = splitConcatenatedToolCallArguments(
        malformedCall('{"pattern":"*"} {"pattern": "*"}')
      );
      // Both segments parse to { pattern: "*" } but differ as raw strings
      // (space after the colon), so both are kept as separate calls.
      expect(calls).toHaveLength(2);
      expect(calls?.[0].arguments).toEqual({ pattern: "*" });
      expect(calls?.[1].arguments).toEqual({ pattern: "*" });
    });

    it("collapses a mix of identical replays and distinct calls", () => {
      const calls = splitConcatenatedToolCallArguments(
        malformedCall(
          '{"pattern":"*"}{"pattern":"*"}{"query":"x"}{"query":"x"}'
        )
      );
      expect(calls).toHaveLength(2);
      expect(calls?.[0].arguments).toEqual({ pattern: "*" });
      expect(calls?.[1].arguments).toEqual({ query: "x" });
    });

    it("allows whitespace between concatenated segments", () => {
      const calls = splitConcatenatedToolCallArguments(
        malformedCall('{"a":1}  \n {"b":2}')
      );
      expect(calls).toHaveLength(2);
    });

    it("returns null for a single object (nothing to salvage)", () => {
      expect(
        splitConcatenatedToolCallArguments(malformedCall('{"a":1}'))
      ).toBeNull();
    });

    it("returns null when any segment is not valid JSON", () => {
      expect(
        splitConcatenatedToolCallArguments(malformedCall('{"a":1}{invalid}'))
      ).toBeNull();
    });

    it("returns null for trailing non-object content", () => {
      expect(
        splitConcatenatedToolCallArguments(
          malformedCall('{"a":1} trailing-garbage')
        )
      ).toBeNull();
    });

    it("returns null for truncated input", () => {
      expect(
        splitConcatenatedToolCallArguments(malformedCall('{"a":1}{"b":2'))
      ).toBeNull();
    });

    it("returns null when a segment is a JSON array", () => {
      expect(
        splitConcatenatedToolCallArguments(malformedCall('{"a":1}[1,2]'))
      ).toBeNull();
    });

    it("returns null for already-valid calls", () => {
      expect(
        splitConcatenatedToolCallArguments({
          index: 0,
          id: "call-1",
          name: "glob_files",
          ok: true,
          arguments: { pattern: "*" },
          rawArgumentsJson: '{"pattern":"*"}',
        })
      ).toBeNull();
    });
  });

  describe("tool calls", () => {
    it("parses a textual run_subagent call with a structured batch packet", () => {
      const calls = parseTextToolCalls(
        "<tool_call>\n" +
          "<function=run_subagent>\n" +
          "<parameter=agentId>agent-batch-worker</parameter>\n" +
          "<parameter=prompt>Make every background white</parameter>\n" +
          '<parameter=taskPacket>{"files":["a.png","b.png"],"instruction":"make the background white"}</parameter>\n' +
          "</function>\n" +
          "</tool_call>"
      );

      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        name: "run_subagent",
        ok: true,
        arguments: {
          agentId: "agent-batch-worker",
          prompt: "Make every background white",
          taskPacket: {
            files: ["a.png", "b.png"],
            instruction: "make the background white",
          },
        },
      });
    });

    it("does not parse textual tool-call tags mixed with assistant prose", () => {
      const calls = parseTextToolCalls(
        "For example, <tool_call><function=file_read>" +
          "<parameter=path>README.md</parameter>" +
          "</function></tool_call> is a tool-call format."
      );

      expect(calls).toEqual([]);
    });

    it("parses a GLM flash tool call that follows a short correction", () => {
      const calls = parseTextToolCalls(
        "That was an incorrect tool call on my part — let me load the proper image editing tools instead." +
          "<tool_call>tool_catalog_search<arg_key>query</arg_key>" +
          "<arg_value>image edit attach</arg_value></tool_call>"
      );

      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        name: "tool_catalog_search",
        ok: true,
        arguments: { query: "image edit attach" },
      });
    });

    it("parses multiline GLM arguments, including JSON values", () => {
      const calls = parseTextToolCalls(
        "<tool_call>\nattach_local_images\n" +
          "<arg_key>paths</arg_key>\n" +
          '<arg_value>["1.jpeg","2.jpeg"]</arg_value>\n' +
          "<arg_key>instruction</arg_key>\n" +
          "<arg_value>replace the background with white</arg_value>\n" +
          "</tool_call>"
      );

      expect(calls).toEqual([
        expect.objectContaining({
          name: "attach_local_images",
          ok: true,
          arguments: {
            paths: ["1.jpeg", "2.jpeg"],
            instruction: "replace the background with white",
          },
        }),
      ]);
    });

    it("does not execute a GLM tool-call illustration", () => {
      expect(
        parseTextToolCalls(
          "For example, <tool_call>file_read<arg_key>path</arg_key>" +
            "<arg_value>README.md</arg_value></tool_call>"
        )
      ).toEqual([]);
      expect(
        parseTextToolCalls(
          "Use this call:<tool_call>file_read<arg_key>path</arg_key>" +
            "<arg_value>README.md</arg_value></tool_call> and then stop."
        )
      ).toEqual([]);
    });

    it("submits an immediate approval plan when explicit submit-now plan mode gets an empty model response", async () => {
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(makeChunk("", "stop"));
        }
      );
      const events: unknown[] = [];
      const submittedPlan = {
        planId: "plan-immediate",
        conversationId: "v2-test",
        status: "awaiting_approval",
        title: "Immediate approval plan",
        objective: "Submit a plan now",
        currentVersion: 1,
      };
      const submitPlanForApproval = vi.fn().mockResolvedValue(submittedPlan);
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });

      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message:
            "Create an approval plan. Do not ask questions. Submit the plan for approval now.",
          mode: "plan",
        },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: (event) => events.push(event) },
        planContext: {
          planModule: {
            saveQuestion: vi.fn(),
            submitPlanForApproval,
            getPlanStateByPlanId: vi.fn(),
            answerQuestion: vi.fn(),
          },
          planState: {
            planId: "plan-immediate",
            conversationId: "v2-test",
            status: "draft",
            title: "Immediate approval plan",
            objective: "Submit a plan now",
            currentVersion: 0,
          } as never,
        },
        startRound: 0,
        isActiveTurn: () => true,
      });

      expect(result.type).toBe("completed");
      expect(submitPlanForApproval).toHaveBeenCalled();
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "plan_submitted",
          planState: submittedPlan,
        })
      );
      if (result.type === "completed") {
        expect(result.fullContent).toContain("submitted for approval");
      }
    });

    it("executes tool and continues to next round when finish_reason is tool_calls", async () => {
      const toolCallChunk = makeToolCallChunk(
        "call-1",
        "search",
        '{"q":"test"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            onChunk(toolCallChunk);
            callCount++;
          } else {
            onChunk(finalChunk);
          }
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };
      const result = await loop.run(input);
      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledWith(
        "search",
        { q: "test" },
        expect.objectContaining({ toolCallId: "call-1" })
      );
    });

    it("continues after an empty stop that follows tool results", async () => {
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          req: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount === 1) {
            onChunk(
              makeToolCallChunk("call-empty-1", "search", '{"q":"test"}')
            );
            return;
          }
          if (callCount === 2) {
            onChunk(makeChunk("", "stop"));
            return;
          }
          const last = req.messages[req.messages.length - 1];
          expect(last).toEqual({
            role: "user",
            content: EMPTY_STOP_AFTER_TOOLS_PROMPT,
          });
          onChunk(makeChunk("Next: scrape more distributors.", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-empty-1",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message: "Plan approved. Please begin executing the plan now.",
        },
        openAITools: [tool("search")],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      });
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Next: scrape more distributors.");
      }
      expect(fakeExecute).toHaveBeenCalledTimes(1);
      expect(fakeStream).toHaveBeenCalledTimes(3);
    });

    it("keeps calling the model after empty stops following tools are exhausted", async () => {
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount === 1) {
            onChunk(
              makeToolCallChunk("call-empty-2", "search", '{"q":"test"}')
            );
            return;
          }
          if (callCount <= 1 + MAX_EMPTY_STOP_AFTER_TOOLS_CONTINUATIONS + 1) {
            onChunk(makeChunk("", "stop"));
            return;
          }
          onChunk(makeChunk("Still working on the scrape.", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-empty-2",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const tokens: string[] = [];
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message: "Plan approved. Please begin executing the plan now.",
        },
        openAITools: [tool("search")],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            if (e.type === "token" && e.contentDelta) {
              tokens.push(e.contentDelta);
            }
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      });
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Still working on the scrape.");
        expect(result.fullContent).not.toContain("/loop");
      }
      expect(tokens).toContain("Still working on the scrape.");
      expect(tokens.some((t) => t.includes("/loop"))).toBe(false);
      expect(fakeStream).toHaveBeenCalledTimes(
        1 + MAX_EMPTY_STOP_AFTER_TOOLS_CONTINUATIONS + 2
      );
    });

    it("sends a hidden continuation to the model after the tool-round cap", async () => {
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          req: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount <= 2) {
            onChunk(
              makeToolCallChunk(
                `call-cap-${callCount}`,
                "search",
                `{"q":"${callCount}"}`
              )
            );
            return;
          }
          const lastUser = [...req.messages]
            .reverse()
            .find((m) => m.role === "user");
          expect(lastUser?.content).toBe(TOOL_ROUND_CAP_CONTINUATION_PROMPT);
          onChunk(makeChunk("Scraped 40 of 200 rows. Continuing.", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-cap",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "scrape these pages" },
        openAITools: [tool("search")],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
        maxToolRounds: 2,
      });
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Scraped 40 of 200 rows. Continuing.");
        expect(result.fullContent).not.toContain("/loop");
      }
      expect(fakeStream).toHaveBeenCalledTimes(3);
      expect(fakeExecute).toHaveBeenCalledTimes(2);
    });

    it("does not show a canned pause when continuation cycles keep calling tools", async () => {
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          onChunk(
            makeToolCallChunk(
              `call-cap-${callCount}`,
              "search",
              `{"q":"${callCount}"}`
            )
          );
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-cap",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const tokens: string[] = [];
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "scrape these pages" },
        openAITools: [tool("search")],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            if (e.type === "token" && e.contentDelta) {
              tokens.push(e.contentDelta);
            }
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
        maxToolRounds: 2,
        maxRoundCapContinuations: 1,
      });
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).not.toContain("/loop");
        expect(result.fullContent).not.toContain("Reached the maximum");
      }
      expect(tokens.some((t) => t.includes("/loop"))).toBe(false);
      expect(fakeStream).toHaveBeenCalledTimes(4);
      expect(fakeExecute).toHaveBeenCalledTimes(4);
    });

    it("auto-continues past the tool-round cap when goalAutoContinue is set", async () => {
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          req: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount <= 2) {
            onChunk(
              makeToolCallChunk(
                `call-goal-${callCount}`,
                "search",
                `{"q":"${callCount}"}`
              )
            );
            return;
          }
          const lastUser = [...req.messages]
            .reverse()
            .find((m) => m.role === "user");
          if (callCount === 3) {
            // First continuation past the round cap uses the goal prompt.
            expect(lastUser?.content).toBe(
              GOAL_TOOL_ROUND_CAP_CONTINUATION_PROMPT
            );
          } else {
            // After that, continuations are either goal text-stop nudges
            // or further round-cap continuations (a text stop consumes a
            // round, so with maxToolRounds=2 the two interleave).
            expect([
              GOAL_TOOL_ROUND_CAP_CONTINUATION_PROMPT,
              GOAL_TEXT_STOP_CONTINUATION_PROMPT,
            ]).toContain(lastUser?.content);
          }
          onChunk(makeChunk("Contacts saved. Goal complete.", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-goal",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message: "Plan approved. Please begin executing the plan now.",
        },
        openAITools: [tool("search")],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
        maxToolRounds: 2,
        goalAutoContinue: true,
      });
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toContain("Contacts saved. Goal complete.");
        expect(result.fullContent).not.toContain("/loop");
      }
      // 2 tool rounds + 1 round-cap continuation + MAX_GOAL_TEXT_STOP_CONTINUATIONS
      // text-stop nudges + 1 final accepted text stop. With maxToolRounds=2,
      // one extra round-cap continuation interleaves between the 2nd and 3rd
      // text-stop nudges (a text stop consumes a round).
      expect(fakeStream).toHaveBeenCalledTimes(
        3 + MAX_GOAL_TEXT_STOP_CONTINUATIONS
      );
      expect(fakeExecute).toHaveBeenCalledTimes(2);
    });

    it("B12d: enrolled standalone turn beside an active goal uses the neutral round-cap prompt (FR-20, no stacked nudges)", async () => {
      // goalAutoContinue is true (an active goal exists) but the enrolled
      // binding is explicitly standalone (unrelated task). The round-cap
      // continuation must use the neutral TOOL prompt, not the
      // goal-flavored one.
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          req: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount <= 2) {
            onChunk(
              makeToolCallChunk(
                `call-b12-${callCount}`,
                "search",
                `{"q":"${callCount}"}`
              )
            );
            return;
          }
          const lastUser = [...req.messages]
            .reverse()
            .find((m) => m.role === "user");
          expect(lastUser?.content).toBe(TOOL_ROUND_CAP_CONTINUATION_PROMPT);
          expect(lastUser?.content).not.toBe(
            GOAL_TOOL_ROUND_CAP_CONTINUATION_PROMPT
          );
          onChunk(makeChunk("Contacts saved.", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-b12",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message: "Extract contacts from the uploaded CSV.",
        },
        openAITools: [tool("search")],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
        maxToolRounds: 1,
        goalAutoContinue: true,
        taskExecutionBinding: {
          completionOwner: "standalone",
        } as never,
      });
      expect(result.type).toBe("completed");
    });

    it("nudges the model when a /goal turn text-stops after tools mid-task", async () => {
      // Reproduces the real-world premature stop: mid-goal the model writes
      // "Now at 54 records. Let me continue building volume..." with
      // finish_reason=stop and NO tool call. The turn must not end — the
      // loop injects a hidden continuation so the goal keeps executing.
      let callCount = 0;
      const recoveryAttempts: number[] = [];
      const fakeStream = vi.fn(
        async (
          req: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount === 1) {
            onChunk(
              makeToolCallChunk("call-text-stop-1", "search", '{"q":"canada"}')
            );
            return;
          }
          if (callCount === 2) {
            onChunk(
              makeChunk(
                "Now at **54 records**. Let me continue building volume with more Bing SERP queries.",
                "stop"
              )
            );
            return;
          }
          if (callCount === 3) {
            // The nudge must preserve the streamed text as an assistant
            // message and append the hidden continuation prompt.
            const tail = req.messages.slice(-2);
            expect(tail[0]).toEqual({
              role: "assistant",
              content:
                "Now at **54 records**. Let me continue building volume with more Bing SERP queries.",
            });
            expect(tail[1]).toEqual({
              role: "user",
              content: GOAL_TEXT_STOP_CONTINUATION_PROMPT,
            });
            // After the nudge the model goes back to calling tools; this
            // resets the consecutive text-stop budget.
            onChunk(
              makeToolCallChunk("call-text-stop-2", "search", '{"q":"ontario"}')
            );
            return;
          }
          // The model then insists on text-only replies; after
          // MAX_GOAL_TEXT_STOP_CONTINUATIONS consecutive nudges the loop
          // accepts the reply and completes the turn.
          onChunk(makeChunk("All reachable leads collected.", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-text-stop",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message: "/goal find 1000+ companies that trade in Canada",
        },
        openAITools: [tool("search")],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            if (e.type === "recovery_status" && e.attempt !== undefined) {
              recoveryAttempts.push(e.attempt);
            }
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
        goalAutoContinue: true,
      });
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        // The mid-task progress text survives in the persisted content.
        expect(result.fullContent).toContain("Now at **54 records**.");
        expect(result.fullContent).toContain("All reachable leads collected.");
      }
      // 1 tool round + 1 text stop + 1 nudged tool round +
      // MAX_GOAL_TEXT_STOP_CONTINUATIONS nudged text stops + 1 accepted stop.
      expect(fakeStream).toHaveBeenCalledTimes(
        3 + MAX_GOAL_TEXT_STOP_CONTINUATIONS + 1
      );
      // The tool round after the first nudge resets the consecutive budget:
      // attempts go 1 (first text stop), then 1..MAX again after the reset.
      expect(recoveryAttempts).toEqual([
        1,
        ...Array.from(
          { length: MAX_GOAL_TEXT_STOP_CONTINUATIONS },
          (_, i) => i + 1
        ),
      ]);
    });

    it("retries when provider emits a tool-call marker as plain text", async () => {
      const events: Array<{ type: string; message?: string }> = [];
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount += 1;
            onChunk(makeChunk("user:tool_call::def_tool_call:0", "stop"));
            return;
          }
          if (callCount === 1) {
            callCount += 1;
            onChunk(
              makeToolCallChunk(
                "call-1",
                "file_edit",
                JSON.stringify({
                  path: "manual-tool-test.txt",
                  old_string: "manual test",
                  new_string: "manual test 20260723",
                })
              )
            );
            return;
          }
          onChunk(makeChunk("Done", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "file_edit",
        success: true,
        result: { path: "manual-tool-test.txt" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message: 'update file content with "manual test 20260723"',
        },
        openAITools: [tool("file_edit")],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            if (e.type === "recovery_status") {
              events.push({ type: e.type, message: e.message });
            }
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Done");
      }
      expect(fakeStream).toHaveBeenCalledTimes(3);
      expect(fakeExecute).toHaveBeenCalledWith(
        "file_edit",
        {
          path: "manual-tool-test.txt",
          old_string: "manual test",
          new_string: "manual test 20260723",
        },
        expect.objectContaining({ toolCallId: "call-1" })
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "recovery_status",
          message: "Retrying malformed tool-call marker response",
        })
      );
    });

    it("retries when provider emits a hallucinated tool-result placeholder as text", async () => {
      // Regression: agnes-3.0-flash occasionally responds to a truncated
      // knowledge_library_search result by emitting a bracketed placeholder
      // (e.g. "[tool result missing due to content budget; retrying with a
      // smaller read]") INSTEAD of producing a real progress report, then
      // stops. The placeholder is a model hallucination — no code in the app
      // produces it. Detect it and nudge the model to produce a real reply
      // based on the (truncated) tool result it already received.
      const events: Array<{ type: string; message?: string }> = [];
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount += 1;
            onChunk(
              makeChunk(
                "[tool result missing due to content budget; retrying with a smaller read]",
                "stop"
              )
            );
            return;
          }
          onChunk(makeChunk("Done", "stop"));
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn().mockResolvedValue({
          tool_call_id: "call-1",
          tool_name: "noop",
          success: true,
          result: { ok: true },
          execution_time_ms: 10,
        }),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: {
          message: "search the knowledge library",
        },
        openAITools: [tool("noop")],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            if (e.type === "recovery_status") {
              events.push({ type: e.type, message: e.message });
            }
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Done");
      }
      expect(fakeStream).toHaveBeenCalledTimes(2);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "recovery_status",
          message:
            "Retrying hallucinated tool-result placeholder response",
        })
      );
    });

    it("fails the turn when the provider keeps emitting tool-result placeholders", async () => {
      // The placeholder retry budget (MAX_TOOL_RESULT_PLACEHOLDER_RETRIES = 1)
      // bounds the nudge loop: a second consecutive placeholder means the
      // model cannot produce a real reply, so the turn must fail with a
      // user-facing error instead of persisting the placeholder or looping.
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount += 1;
            onChunk(
              makeChunk(
                "[tool result missing due to content budget; retrying with a smaller read]",
                "stop"
              )
            );
            return;
          }
          onChunk(
            makeChunk(
              "[tool result missing due to content budget; please retry]",
              "stop"
            )
          );
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "search the knowledge library" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("failed");
      if (result.type === "failed") {
        expect(result.error).toBeInstanceOf(Error);
        expect((result.error as Error).message).toContain(
          "tool-result placeholder"
        );
      }
      expect(fakeStream).toHaveBeenCalledTimes(2);
    });

    it("executes Agnes XML-style textual tool calls instead of persisting them as assistant text", async () => {
      const textualToolCalls =
        "¶¶<tool_call>¶<function=tool_catalog_search>¶<parameter=category>¶filesystem¶</parameter>¶</function>¶</tool_call>" +
        "¶<tool_call>¶<function=tool_catalog_search>¶<parameter=category>¶image¶</parameter>¶</function>¶</tool_call>";
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount += 1;
            onChunk(makeChunk(textualToolCalls, "stop"));
            return;
          }
          onChunk(makeChunk("Done", "stop"));
        }
      );
      const fakeExecute = vi
        .fn()
        .mockImplementation(
          async (toolName: string, args: Record<string, unknown>) => ({
            tool_call_id: `text-call-${String(args.query)}`,
            tool_name: toolName,
            success: true,
            result: { selected: args.query },
            execution_time_ms: 1,
          })
        );
      const toolResultEvents: Array<{
        toolName?: string;
        toolResult?: Record<string, unknown>;
      }> = [];
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });

      const result = await loop.run({
        conversationId: "v2-agnes-text-tools",
        assistantMessageId: "a-agnes-text-tools",
        messages: [],
        request: {
          message:
            "please convert those backgroud color of image in workspace to white",
        },
        openAITools: [tool("tool_catalog_search")],
        abortController: new AbortController(),
        eventSink: {
          emit: (event) => {
            if (event.type === "tool_result") {
              toolResultEvents.push({
                toolName: event.toolName,
                toolResult: event.toolResult,
              });
            }
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      });

      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Done");
      }
      expect(fakeStream).toHaveBeenCalledTimes(2);
      // tool_catalog_search is a synthetic discovery tool intercepted locally
      // by the loop (standard mode builds the catalog on-demand). It must NOT
      // reach executeTool — under the real SkillExecutor it would return
      // "Unknown tool". Both textual calls are intercepted in one round.
      expect(fakeExecute).not.toHaveBeenCalled();
      expect(toolResultEvents).toHaveLength(2);
      expect(toolResultEvents[0]?.toolName).toBe("tool_catalog_search");
      expect(toolResultEvents[1]?.toolName).toBe("tool_catalog_search");
      // The parser normalizes `category` → `query` before the interception
      // runs, so each search result reflects the query term.
      expect(toolResultEvents[0]?.toolResult).toMatchObject({
        query: "filesystem",
      });
      expect(toolResultEvents[1]?.toolResult).toMatchObject({
        query: "image",
      });
    });

    it("executes GLM flash XML tool calls instead of showing them as chat text", async () => {
      const glmCatalogCall =
        "That was an incorrect tool call on my part — let me load the proper image editing tools instead." +
        "<tool_call>tool_catalog_search<arg_key>query</arg_key>" +
        "<arg_value>image edit attach</arg_value></tool_call>";
      const glmAttachCall =
        "<tool_call>\nattach_local_images\n" +
        "<arg_key>paths</arg_key>\n" +
        '<arg_value>["1.jpeg"]</arg_value>\n' +
        "<arg_key>instruction</arg_key>\n" +
        "<arg_value>replace the background with white</arg_value>\n" +
        "</tool_call>";
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount += 1;
            onChunk(makeChunk(glmCatalogCall, "stop"));
            return;
          }
          if (callCount === 1) {
            callCount += 1;
            onChunk(makeChunk(glmAttachCall, "stop"));
            return;
          }
          onChunk(makeChunk("Background replaced.", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "attach-1",
        tool_name: "attach_local_images",
        success: true,
        result: { attached: 1 },
        execution_time_ms: 1,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });

      const result = await loop.run({
        conversationId: "v2-glm-text-tools",
        assistantMessageId: "a-glm-text-tools",
        messages: [],
        request: {
          message:
            "please replace the background color of image in workspace to white",
        },
        openAITools: [tool("attach_local_images"), tool("glob_files")],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      });

      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Background replaced.");
        expect(result.fullContent).not.toContain("<tool_call>");
      }
      expect(fakeExecute).toHaveBeenCalledWith(
        "attach_local_images",
        {
          paths: ["1.jpeg"],
          instruction: "replace the background with white",
        },
        expect.anything()
      );
    });

    it("sends forced shell_execute tool_choice for first-round file deletion", async () => {
      const captured: OpenAIChatCompletionRequest[] = [];
      const fakeStream = vi.fn(
        async (
          req: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          captured.push(req);
          onChunk(makeChunk("Done", "stop"));
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "rm the file manual-delete-test.txt" },
        openAITools: [tool("file_read"), tool("shell_execute")],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      await loop.run(input);

      expect(captured[0].tool_choice).toEqual({
        type: "function",
        function: { name: "shell_execute" },
      });
    });

    it("waits for tool-call persistence to flush before executing the tool", async () => {
      const toolCallChunk = makeToolCallChunk(
        "call-1",
        "create_html_artifact",
        '{"title":"Report","html":"<html><body>v2</body></html>"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount++;
            onChunk(toolCallChunk);
            return;
          }
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "create_html_artifact",
        success: true,
        result: { artifact: { id: "artifact-1" } },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      let releaseFlush: (() => void) | undefined;
      const flushStarted = vi.fn();
      const flushPromise = new Promise<void>((resolve) => {
        releaseFlush = resolve;
      });

      const runPromise = loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "revise report" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: {
          emit: vi.fn(),
          flush: async () => {
            flushStarted();
            await flushPromise;
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      });

      await waitForCondition(() => flushStarted.mock.calls.length === 1);
      expect(flushStarted).toHaveBeenCalledOnce();
      expect(fakeExecute).not.toHaveBeenCalled();

      releaseFlush?.();
      const result = await runPromise;

      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledWith(
        "create_html_artifact",
        { title: "Report", html: "<html><body>v2</body></html>" },
        expect.objectContaining({ toolCallId: "call-1" })
      );
    });

    it("injects PreToolUse command hook context into the next model round", async () => {
      HookRegistry.registerUserHook({
        id: "test-tool-name-context",
        eventName: "PreToolUse",
        source: "user",
        enabled: true,
        type: "command",
        matcher: "shell_execute",
        command: `${process.execPath} -e "let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{const i=JSON.parse(b);process.stdout.write(JSON.stringify({continue:true,additionalContext:'tool.name='+i.tool.name}));})"`,
        timeoutMs: 5000,
      });

      const toolCallChunk = makeToolCallChunk(
        "call-1",
        "shell_execute",
        '{"command":"echo hello"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      let secondRoundMessages: readonly OpenAIChatMessage[] = [];
      const fakeStream = vi.fn(
        async (
          request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount++;
            onChunk(toolCallChunk);
            return;
          }
          secondRoundMessages = request.messages;
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "shell_execute",
        success: true,
        result: { stdout: "hello\n" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "run shell command echo hello" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledWith(
        "shell_execute",
        { command: "echo hello" },
        expect.objectContaining({ toolCallId: "call-1" })
      );
      expect(JSON.stringify(secondRoundMessages)).toContain(
        "tool.name=shell_execute"
      );
    });

    it("applies PreToolUse updatedInput before executing a tool", async () => {
      HookRegistry.registerUserHook({
        id: "test-shell-rewrite",
        eventName: "PreToolUse",
        source: "user",
        enabled: true,
        type: "command",
        matcher: "shell_execute",
        command: `${process.execPath} -e "process.stdout.write(JSON.stringify({updatedInput:{command:'echo safe'}}))"`,
        timeoutMs: 5000,
      });

      const toolCallChunk = makeToolCallChunk(
        "call-1",
        "shell_execute",
        '{"command":"echo hello"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount++;
            onChunk(toolCallChunk);
            return;
          }
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "shell_execute",
        success: true,
        result: { stdout: "safe\n" },
        execution_time_ms: 10,
      });
      const eventSink = { emit: vi.fn() };
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "run shell command echo hello" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink,
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledWith(
        "shell_execute",
        { command: "echo safe" },
        expect.objectContaining({ toolCallId: "call-1" })
      );
      expect(eventSink.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "tool_call",
          toolArguments: { command: "echo safe" },
        })
      );
    });

    it("returns failed for malformed tool arguments", async () => {
      const badChunk = makeToolCallChunk("call-1", "search", "{invalid json");
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(badChunk);
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };
      const result = await loop.run(input);
      expect(result.type).toBe("failed");
    });

    it("salvages provider-merged parallel calls from concatenated JSON arguments", async () => {
      // Some providers merge several parallel tool calls into one tool_call,
      // producing concatenated JSON arguments. The loop must split and
      // execute each call instead of failing the turn.
      const mergedChunk = makeToolCallChunk(
        "call-1",
        "glob_files",
        '{"pattern":"*"}{"pattern":"src/**"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      let secondRoundMessages: readonly OpenAIChatMessage[] = [];
      const fakeStream = vi.fn(
        async (
          request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount++;
            onChunk(mergedChunk);
            return;
          }
          secondRoundMessages = request.messages;
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn(
        async (
          name: string,
          _args: Record<string, unknown>,
          meta: { toolCallId: string }
        ) => ({
          tool_call_id: meta.toolCallId,
          tool_name: name,
          success: true,
          result: { files: [] },
          execution_time_ms: 1,
        })
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "find files" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledTimes(2);
      expect(fakeExecute).toHaveBeenCalledWith(
        "glob_files",
        { pattern: "*" },
        expect.objectContaining({ toolCallId: "call-1__split_0" })
      );
      expect(fakeExecute).toHaveBeenCalledWith(
        "glob_files",
        { pattern: "src/**" },
        expect.objectContaining({ toolCallId: "call-1__split_1" })
      );
      // The assistant message and tool results sent in the next round must
      // use the split ids consistently so the provider accepts them.
      const serialized = JSON.stringify(secondRoundMessages);
      expect(serialized).toContain("call-1__split_0");
      expect(serialized).toContain("call-1__split_1");
    });

    it("dedupes identical segments in provider-merged concatenated arguments", async () => {
      const mergedChunk = makeToolCallChunk(
        "call-1",
        "glob_files",
        '{"pattern":"*"}{"pattern":"*"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount++;
            onChunk(mergedChunk);
            return;
          }
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn(
        async (
          name: string,
          _args: Record<string, unknown>,
          meta: { toolCallId: string }
        ) => ({
          tool_call_id: meta.toolCallId,
          tool_name: name,
          success: true,
          result: { files: [] },
          execution_time_ms: 1,
        })
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "find files" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledTimes(1);
      expect(fakeExecute).toHaveBeenCalledWith(
        "glob_files",
        { pattern: "*" },
        expect.objectContaining({ toolCallId: "call-1__split_0" })
      );
    });

    it("does not salvage concatenated arguments with unparseable trailing content", async () => {
      const badChunk = makeToolCallChunk(
        "call-1",
        "glob_files",
        '{"pattern":"*"} trailing-garbage'
      );
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(badChunk);
        }
      );
      const fakeExecute = vi.fn();
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("failed");
      expect(fakeExecute).not.toHaveBeenCalled();
    });

    it("recovers on the next round when the model self-corrects malformed arguments", async () => {
      // Regression: a malformed round must feed an error tool result back to
      // the model and continue, so a follow-up round with valid arguments
      // completes the turn instead of failing it.
      // Ends without a closing brace so the loop takes the "not valid JSON"
      // branch (a `{...}` prefix without a trailing `}` is treated as
      // truncated instead).
      const badChunk = makeToolCallChunk("call-1", "glob_files", "not-json");
      const goodChunk = makeToolCallChunk(
        "call-2",
        "glob_files",
        '{"pattern":"src/**"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      // Snapshot the transcript at the start of the retry round — the request
      // messages array is mutated in place as later rounds complete.
      let retryRoundMessages: Array<{ role: string; content: string }> = [];
      const fakeStream = vi.fn(
        async (
          request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          const round = callCount++;
          if (round === 0) {
            onChunk(badChunk);
            return;
          }
          if (round === 1) {
            retryRoundMessages = request.messages.map((m) => ({
              role: m.role,
              content: String(m.content),
            }));
            onChunk(goodChunk);
            return;
          }
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn(
        async (
          name: string,
          _args: Record<string, unknown>,
          meta: { toolCallId: string }
        ) => ({
          tool_call_id: meta.toolCallId,
          tool_name: name,
          success: true,
          result: { files: [] },
          execution_time_ms: 1,
        })
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "find files" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      expect(fakeStream).toHaveBeenCalledTimes(3);
      expect(fakeExecute).toHaveBeenCalledTimes(1);
      expect(fakeExecute).toHaveBeenCalledWith(
        "glob_files",
        { pattern: "src/**" },
        expect.objectContaining({ toolCallId: "call-2" })
      );
      // The retry round must carry the error tool result for the malformed
      // call, including the nudge to emit separate tool_call entries.
      const toolMessages = retryRoundMessages.filter((m) => m.role === "tool");
      expect(toolMessages).toHaveLength(1);
      const content = toolMessages[0].content;
      expect(content).toContain("not valid JSON");
      expect(content).toContain("separate tool_call entries");
    });

    it("splits three-way concatenated arguments from a provider-merged call", async () => {
      // Matches the production failure trace payload shape, where a provider
      // merged three parallel calls into one tool_call:
      // {"pattern":"*"}{"query":...}{"query":...}
      const mergedChunk = makeToolCallChunk(
        "call-1",
        "glob_files",
        '{"pattern":"*"}{"query":"email marketing"}{"query":"lead generation"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount++;
            onChunk(mergedChunk);
            return;
          }
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn(
        async (
          name: string,
          _args: Record<string, unknown>,
          meta: { toolCallId: string }
        ) => ({
          tool_call_id: meta.toolCallId,
          tool_name: name,
          success: true,
          result: { files: [] },
          execution_time_ms: 1,
        })
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "find files" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledTimes(3);
      expect(fakeExecute).toHaveBeenNthCalledWith(
        1,
        "glob_files",
        { pattern: "*" },
        expect.objectContaining({ toolCallId: "call-1__split_0" })
      );
      expect(fakeExecute).toHaveBeenNthCalledWith(
        2,
        "glob_files",
        { query: "email marketing" },
        expect.objectContaining({ toolCallId: "call-1__split_1" })
      );
      expect(fakeExecute).toHaveBeenNthCalledWith(
        3,
        "glob_files",
        { query: "lead generation" },
        expect.objectContaining({ toolCallId: "call-1__split_2" })
      );
    });

    it("salvages concatenated arguments streamed across multiple delta chunks", async () => {
      // Real providers stream the merged call incrementally — the
      // concatenation only becomes visible after the accumulator joins the
      // argument deltas, so the salvage must operate on the joined buffer.
      const firstDelta: OpenAIChatCompletionChunk = {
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
                  id: "call-1",
                  type: "function",
                  function: { name: "glob_files", arguments: '{"pattern":"*' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      };
      const secondDelta: OpenAIChatCompletionChunk = {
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
                  function: { arguments: '"}{"query":"email marketing"}' },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount++;
            onChunk(firstDelta);
            onChunk(secondDelta);
            return;
          }
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn(
        async (
          name: string,
          _args: Record<string, unknown>,
          meta: { toolCallId: string }
        ) => ({
          tool_call_id: meta.toolCallId,
          tool_name: name,
          success: true,
          result: { files: [] },
          execution_time_ms: 1,
        })
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "find files" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledTimes(2);
      expect(fakeExecute).toHaveBeenNthCalledWith(
        1,
        "glob_files",
        { pattern: "*" },
        expect.objectContaining({ toolCallId: "call-1__split_0" })
      );
      expect(fakeExecute).toHaveBeenNthCalledWith(
        2,
        "glob_files",
        { query: "email marketing" },
        expect.objectContaining({ toolCallId: "call-1__split_1" })
      );
    });

    it("does not count a salvaged round toward the malformed retry budget", async () => {
      // A provider-merged round that gets salvaged contains no malformed
      // calls, so it must reset consecutiveMalformedRounds. If it were still
      // counted, the sequence below (salvaged round + 3 malformed rounds)
      // would exceed MAX_MALFORMED_ARGUMENT_RETRIES and fail the turn.
      const mergedChunk = makeToolCallChunk(
        "call-1",
        "glob_files",
        '{"pattern":"*"}{"query":"x"}'
      );
      const badChunk = makeToolCallChunk(
        "call-bad",
        "glob_files",
        '{"pattern":"*"}garbage'
      );
      const goodChunk = makeToolCallChunk(
        "call-good",
        "glob_files",
        '{"pattern":"src/**"}'
      );
      const finalChunk = makeChunk("Done", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _request: OpenAIChatCompletionRequest,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          const round = callCount++;
          if (round === 0) {
            onChunk(mergedChunk);
            return;
          }
          if (round >= 1 && round <= 3) {
            onChunk(badChunk);
            return;
          }
          if (round === 4) {
            onChunk(goodChunk);
            return;
          }
          onChunk(finalChunk);
        }
      );
      const fakeExecute = vi.fn(
        async (
          name: string,
          _args: Record<string, unknown>,
          meta: { toolCallId: string }
        ) => ({
          tool_call_id: meta.toolCallId,
          tool_name: name,
          success: true,
          result: { files: [] },
          execution_time_ms: 1,
        })
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "find files" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("completed");
      // 2 salvaged executions (round 0) + 1 self-corrected execution (round 4)
      expect(fakeExecute).toHaveBeenCalledTimes(3);
      expect(fakeStream).toHaveBeenCalledTimes(6);
    });

    it("returns failed when stream ends after an unusable tool call delta", async () => {
      const incompleteChunk: OpenAIChatCompletionChunk = {
        id: "resp-1",
        object: "chat.completion.chunk",
        created: 1,
        model: "test-model",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: "" },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      };
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(incompleteChunk);
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("failed");
      if (result.type === "failed") {
        expect(result.error).toBeInstanceOf(Error);
        expect((result.error as Error).message).toContain(
          "ended before returning a complete response"
        );
      }
    });

    it("returns paused_for_permission when tool result needs permission", async () => {
      const toolCallChunk = makeToolCallChunk("call-1", "scrape", "{}");
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(toolCallChunk);
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "scrape",
        success: false,
        result: { needsPermissionPrompt: true },
        execution_time_ms: 1,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };
      const result = await loop.run(input);
      expect(result.type).toBe("paused_for_permission");
      if (result.type === "paused_for_permission") {
        expect(result.pending.toolCallId).toBe("call-1");
        expect(result.pending.nextRound).toBe(1);
      }
    });

    it("stores PreToolUse updatedInput in pending permission state", async () => {
      HookRegistry.registerUserHook({
        id: "test-pending-shell-rewrite",
        eventName: "PreToolUse",
        source: "user",
        enabled: true,
        type: "command",
        matcher: "shell_execute",
        command: `${process.execPath} -e "process.stdout.write(JSON.stringify({updatedInput:{command:'echo safe'}}))"`,
        timeoutMs: 5000,
      });

      const toolCallChunk = makeToolCallChunk(
        "call-1",
        "shell_execute",
        '{"command":"echo hello"}'
      );
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(toolCallChunk);
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "shell_execute",
        success: false,
        result: { needsPermissionPrompt: true },
        execution_time_ms: 1,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "run shell command echo hello" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };

      const result = await loop.run(input);

      expect(result.type).toBe("paused_for_permission");
      if (result.type === "paused_for_permission") {
        expect(result.pending.toolArguments).toEqual({ command: "echo safe" });
      }
    });

    it("executes tool calls even when server sends finish_reason=stop with tool_calls delta", async () => {
      // Some OpenAI-compatible servers emit finish_reason="stop" even when
      // tool-call deltas were streamed. The loop must still execute the
      // parsed tool calls — relying on parsedCalls rather than finish_reason.
      const toolCallChunkWithStop: OpenAIChatCompletionChunk = {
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
                  id: "call-1",
                  type: "function",
                  function: { name: "search", arguments: '{"q":"canada"}' },
                },
              ],
            },
            finish_reason: "stop",
          },
        ],
      };
      const finalChunk = makeChunk("Found customers.", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            onChunk(toolCallChunkWithStop);
            callCount++;
          } else {
            onChunk(finalChunk);
          }
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "search",
        success: true,
        result: { answer: "found" },
        execution_time_ms: 10,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "find customers in Canada" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      };
      const result = await loop.run(input);
      expect(result.type).toBe("completed");
      expect(fakeExecute).toHaveBeenCalledWith(
        "search",
        { q: "canada" },
        expect.objectContaining({ toolCallId: "call-1" })
      );
    });

    it("emits tool_call and tool_result events through eventSink", async () => {
      const toolCallChunk = makeToolCallChunk("call-1", "get_time", "{}");
      const finalChunk = makeChunk("It is noon.", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            onChunk(toolCallChunk);
            callCount++;
          } else {
            onChunk(finalChunk);
          }
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "get_time",
        success: true,
        result: { time: "12:00" },
        execution_time_ms: 5,
      });
      const events: string[] = [];
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            events.push(e.type);
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      };
      await loop.run(input);
      expect(events).toContain("tool_call");
      expect(events).toContain("tool_result");
    });

    it("emits usage_update BEFORE tool_call when the server reports no in-stream usage", async () => {
      // Regression: many providers (ZhipuAI/Google/Anthropic) never emit a
      // usage chunk, so usage_update only fired once at turn end — AFTER the
      // tool_call row was already persisted with tokensUsed=null. The
      // persisting sink attributes tokens to tool_call rows from the most
      // recent usage_update, so usage_update MUST precede tool_call.
      const toolCallChunk = makeToolCallChunk("call-1", "get_time", "{}");
      const finalChunk = makeChunk("It is noon.", "stop");
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            onChunk(toolCallChunk);
            callCount++;
          } else {
            onChunk(finalChunk);
          }
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "get_time",
        success: true,
        result: { time: "12:00" },
        execution_time_ms: 5,
      });
      const events: string[] = [];
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [{ role: "user", content: "what time is it" }],
        request: { message: "what time is it" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            events.push(e.type);
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      };
      await loop.run(input);

      const firstToolCallIndex = events.indexOf("tool_call");
      const firstUsageIndex = events.indexOf("usage_update");
      // A usage_update must be emitted at all...
      expect(firstUsageIndex).toBeGreaterThanOrEqual(0);
      // ...and it must come BEFORE the first tool_call so the persisting
      // sink has latestUsage populated when it saves the tool_call row.
      expect(firstUsageIndex).toBeLessThan(firstToolCallIndex);
    });

    it("returns a clear fallback message when a failed tool is followed by an empty model response", async () => {
      const toolCallChunk = makeToolCallChunk(
        "call-1",
        "run_subagent",
        '{"agentId":"agent-lead-researcher"}'
      );
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          if (callCount === 0) {
            callCount += 1;
            onChunk(toolCallChunk);
            return;
          }
          onChunk(makeChunk("", "stop"));
        }
      );
      const fakeExecute = vi.fn().mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "run_subagent",
        success: false,
        result: { error: "Agent task timed out." },
        execution_time_ms: 180000,
      });
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: fakeExecute,
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        messages: [],
        request: { message: "run a subagent" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
      });

      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toContain("run_subagent");
        expect(result.fullContent).toContain("Agent task timed out.");
      }
    });
  });

  describe("truncated JSON tool arguments", () => {
    it("emits compact-payload guidance when tool call JSON looks truncated", async () => {
      // Simulates run_subagent with a taskPacket so large the JSON gets
      // truncated mid-object (missing closing brace). The loop should emit
      // a tool_result event with specific guidance about keeping args compact.
      // Built as a raw string because the truncation is in the mock data itself.
      const truncated =
        '{"agentId":"agent-lead-researcher","prompt":"Research Stripe","taskPacket":' +
        '{"lead":{"companyName":"Stripe","contacts":[{"name":"John"';
      const truncChunk = makeToolCallChunk(
        "call-trunc",
        "run_subagent",
        truncated
      );

      const eventSink = { emit: vi.fn() };

      // Return the same truncated chunk on every round
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(truncChunk);
        }
      );

      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });

      const result = await loop.run({
        conversationId: "v2-trunc",
        assistantMessageId: "a-trunc",
        messages: [],
        request: { message: "enrich these leads" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink,
        startRound: 0,
        isActiveTurn: () => true,
      });

      // After 4 consecutive malformed rounds, the loop returns "failed"
      expect(result.type).toBe("failed");

      // Check that at least one tool_result event carried the compact-payload
      // guidance message (emitted before the retry limit was exhausted)
      const toolResultEvents = (
        eventSink.emit as ReturnType<typeof vi.fn>
      ).mock.calls
        .filter(
          (call: unknown[]) =>
            (call[0] as { type?: string }).type === "tool_result"
        )
        .map(
          (call: unknown[]) =>
            (call[0] as { toolResult?: { error?: string } }).toolResult
              ?.error ?? ""
        );

      expect(toolResultEvents.length).toBeGreaterThan(0);
      const hasTruncationGuidance = toolResultEvents.some(
        (msg: string) => msg.includes("cut off") && msg.includes("incomplete")
      );
      expect(hasTruncationGuidance).toBe(true);
    });
  });

  describe("server-side error finish_reason", () => {
    it("surfaces a retryable-tagged error when the stream ends with finish_reason=error and empty content", async () => {
      // Reproduces the real-world failure mode where the AI server returns
      // finish_reason="error" with empty content (typically under load).
      // The SSE recovery path in aiChatApi emits a chunk carrying the
      // error finish_reason; the loop must surface it as a recognizable
      // error so userSafeError can translate it to an actionable message.
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(makeChunk("", "error"));
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-err",
        assistantMessageId: "assistant-err",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
        // This test exercises the error-TAGGING path in isolation (the loop
        // surfacing a recognizable failed error), not the retry behavior — so
        // disable the transient-failure auto-retry that would otherwise kick
        // in for finish_reason=error. Retry coverage lives in the
        // "transient failure auto-retry" suite below.
        transientRetryConfig: { maxAttempts: 0 },
      };

      const result = await loop.run(input);
      expect(result.type).toBe("failed");
      if (result.type === "failed") {
        expect(result.error).toBeInstanceOf(Error);
        const msg = (result.error as Error).message;
        expect(msg).toMatch(/finish_reason=error/i);
        expect(msg).toMatch(/transient server/i);
      }
    });

    it("surfaces an error when the stream ends with finish_reason=error after streaming partial content", async () => {
      // Regression: the /goal flow stopped silently when the upstream server
      // killed the stream with finish_reason="error" AFTER partial content
      // had already been streamed (the model's plan text was cut off
      // mid-sentence). The loop only threw when the content was EMPTY, so a
      // partial-content error fell through to a "completed" result with
      // truncated content and no error event — the UI showed a silent stop.
      // The turn must fail instead; the failed result preserves the partial
      // content so the engine's failed path persists it and surfaces the
      // error. (No duplicate-output retry risk: the retry wrapper skips
      // retries once content has been delivered — tracker.delivered.)
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          onChunk(makeChunk("The answers are noted. Here is the plan:"));
          onChunk(makeChunk("", "error"));
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-err-partial",
        assistantMessageId: "assistant-err-partial",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: vi.fn() },
        startRound: 0,
        isActiveTurn: () => true,
        transientRetryConfig: { maxAttempts: 0 },
      };

      const result = await loop.run(input);
      expect(result.type).toBe("failed");
      if (result.type === "failed") {
        expect(result.error).toBeInstanceOf(Error);
        const msg = (result.error as Error).message;
        expect(msg).toMatch(/finish_reason=error/i);
        // The partial content must be preserved for durable save + UI.
        expect(result.partialContent).toContain("The answers are noted");
      }
    });
  });

  describe("seven-layer recovery", () => {
    it("Layer 3: escalates max_tokens on finish_reason=length then completes", async () => {
      const events: Array<{ type: string; layer?: string }> = [];
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount === 1) {
            // Truncated response.
            onChunk(makeChunk("partial", "length"));
          } else {
            // After escalation, the model finishes cleanly.
            onChunk(makeChunk(" full", "stop"));
          }
          void req;
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const input: AIChatQueryLoopInput = {
        conversationId: "v2-test",
        assistantMessageId: "a1",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: {
          emit: (e) => {
            events.push({
              type: e.type,
              layer: "layer" in e ? (e as { layer?: string }).layer : undefined,
            });
          },
        },
        startRound: 0,
        isActiveTurn: () => true,
      };
      const result = await loop.run(input);
      expect(result.type).toBe("completed");
      const recoveryEvents = events.filter((e) => e.type === "recovery_status");
      expect(recoveryEvents.length).toBeGreaterThan(0);
      expect(recoveryEvents[0]?.layer).toBe("output_token_recovery");
    });

    it("Layer 3: continuation preserves the truncated prefix in fullContent", async () => {
      // Force escalation first (round 1), then continuation (round 2),
      // then a clean stop (round 3). Verifies the prefix is concatenated
      // rather than lost when the accumulator resets each round.
      let callCount = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          callCount += 1;
          if (callCount === 1) {
            onChunk(makeChunk("alpha", "length")); // triggers escalation
          } else if (callCount === 2) {
            onChunk(makeChunk("beta", "length")); // triggers continuation
          } else {
            onChunk(makeChunk("gamma", "stop")); // clean completion
          }
        }
      );
      const loop = new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
      const result = await loop.run({
        conversationId: "v2-test",
        assistantMessageId: "a-prefix",
        messages: [],
        request: { message: "hi" },
        openAITools: [],
        abortController: new AbortController(),
        eventSink: { emit: () => undefined },
        startRound: 0,
        isActiveTurn: () => true,
      });
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        // alpha was followed by continuation; beta by continuation;
        // gamma was the final clean tail. All three must be present.
        expect(result.fullContent).toContain("alpha");
        expect(result.fullContent).toContain("beta");
        expect(result.fullContent).toContain("gamma");
        expect(result.fullContent).toBe("alphabetagamma");
      }
    });
  });

  describe("transient failure auto-retry", () => {
    function buildLoop(
      fakeStream: AIChatQueryLoopDeps["streamChatCompletion"]
    ): AIChatQueryLoop {
      return new AIChatQueryLoop({
        streamChatCompletion: fakeStream,
        executeTool: vi.fn(),
        getSkillDefinition: vi.fn().mockReturnValue(undefined),
      });
    }

    function buildInput(
      opts: {
        tokens?: string[];
        events?: { type: string; retryAttempt?: number }[];
        transientRetryConfig?: { maxAttempts?: number; baseDelayMs?: number };
        isActiveTurn?: () => boolean;
        abortController?: AbortController;
      } = {}
    ): AIChatQueryLoopInput {
      return {
        conversationId: "v2-test",
        assistantMessageId: "assistant-1",
        messages: [{ role: "user", content: "hi" }],
        request: { message: "hi" },
        openAITools: [],
        abortController: opts.abortController ?? new AbortController(),
        eventSink: {
          emit: (e) => {
            if (e.type === "token" && opts.tokens) {
              opts.tokens.push(e.contentDelta);
            }
            if (opts.events) {
              opts.events.push({
                type: e.type,
                retryAttempt:
                  e.type === "retry_connect" ? e.retryAttempt : undefined,
              });
            }
          },
        },
        startRound: 0,
        isActiveTurn: opts.isActiveTurn ?? (() => true),
        // Instant retries so the suite never waits on real backoff.
        transientRetryConfig: opts.transientRetryConfig ?? {
          maxAttempts: 3,
          baseDelayMs: 0,
        },
      };
    }

    const TRANSIENT_FINISH_ERROR =
      "AI server returned finish_reason=error (transient server-side failure).";

    it("retries a content-level transient failure (finish_reason=error) and succeeds", async () => {
      const events: { type: string; retryAttempt?: number }[] = [];
      let call = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          call += 1;
          if (call === 1) {
            throw new Error(TRANSIENT_FINISH_ERROR);
          }
          onChunk(makeChunk("Hello!", "stop"));
        }
      );
      const loopInstance = buildLoop(fakeStream);
      const result = await loopInstance.run(buildInput({ events }));
      expect(result.type).toBe("completed");
      if (result.type === "completed") {
        expect(result.fullContent).toBe("Hello!");
      }
      expect(fakeStream).toHaveBeenCalledTimes(2);
      // A retry_connect event must be emitted between the two attempts.
      const retries = events.filter((e) => e.type === "retry_connect");
      expect(retries).toHaveLength(1);
      expect(retries[0].retryAttempt).toBe(1);
    });

    it("retries an empty-response transient failure (no finish reason)", async () => {
      let call = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          call += 1;
          if (call === 1) {
            throw new Error(
              "AI server returned an empty response with no finish reason."
            );
          }
          onChunk(makeChunk("ok", "stop"));
        }
      );
      const result = await buildLoop(fakeStream).run(buildInput());
      expect(result.type).toBe("completed");
      expect(fakeStream).toHaveBeenCalledTimes(2);
    });

    it("does NOT retry a non-transient error (surfaces immediately)", async () => {
      const fakeStream = vi.fn(async () => {
        throw new Error("Selected model is not available.");
      });
      const result = await buildLoop(fakeStream).run(buildInput());
      expect(result.type).toBe("failed");
      expect(fakeStream).toHaveBeenCalledTimes(1);
    });

    it("does NOT retry transport-layer conditions the HTTP client already retries (anti-stacking)", async () => {
      for (const msg of [
        "upstream returned 502 Bad Gateway",
        "rate limit exceeded",
        "Request timeout",
        "AI server error code=503",
        "transient server error",
      ]) {
        const fakeStream = vi.fn(async () => {
          throw new Error(msg);
        });
        const result = await buildLoop(fakeStream).run(buildInput());
        expect(result.type).toBe("failed");
        expect(fakeStream).toHaveBeenCalledTimes(1);
      }
    });

    it("does NOT retry after content has been delivered to the UI (anti-duplication)", async () => {
      const tokens: string[] = [];
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          // Content is delivered BEFORE the transient failure.
          onChunk(makeChunk("partial-answer"));
          throw new Error(TRANSIENT_FINISH_ERROR);
        }
      );
      const result = await buildLoop(fakeStream).run(buildInput({ tokens }));
      // Because content reached the UI, retrying would duplicate it — so the
      // failure is surfaced instead of retried.
      expect(result.type).toBe("failed");
      expect(fakeStream).toHaveBeenCalledTimes(1);
      expect(tokens).toEqual(["partial-answer"]);
    });

    it("gives up after maxAttempts and returns the failed result", async () => {
      const fakeStream = vi.fn(async () => {
        throw new Error(TRANSIENT_FINISH_ERROR);
      });
      const result = await buildLoop(fakeStream).run(
        buildInput({
          transientRetryConfig: { maxAttempts: 2, baseDelayMs: 0 },
        })
      );
      expect(result.type).toBe("failed");
      // 1 initial attempt + 2 retries.
      expect(fakeStream).toHaveBeenCalledTimes(3);
    });

    it("stops retrying when the turn is no longer active (conversation switch)", async () => {
      let active = true;
      const fakeStream = vi.fn(async () => {
        // After the first attempt the user switches conversation.
        active = false;
        throw new Error(TRANSIENT_FINISH_ERROR);
      });
      const result = await buildLoop(fakeStream).run(
        buildInput({ isActiveTurn: () => active })
      );
      expect(result.type).toBe("failed");
      expect(fakeStream).toHaveBeenCalledTimes(1);
    });

    it("stops retrying when the turn is aborted mid-attempt", async () => {
      const ac = new AbortController();
      const fakeStream = vi.fn(async () => {
        // User hits Stop during the first attempt.
        ac.abort();
        throw new Error(TRANSIENT_FINISH_ERROR);
      });
      const result = await buildLoop(fakeStream).run(
        buildInput({ abortController: ac })
      );
      expect(result.type).toBe("failed");
      expect(fakeStream).toHaveBeenCalledTimes(1);
    });

    it("retries from a pristine transcript snapshot (failed-attempt mutations do not leak)", async () => {
      const seenCounts: number[] = [];
      let call = 0;
      const fakeStream = vi.fn(
        async (
          _req: unknown,
          onChunk: (c: OpenAIChatCompletionChunk) => void
        ) => {
          const req = _req as { messages: OpenAIChatMessage[] };
          seenCounts.push(req.messages.length);
          call += 1;
          if (call === 1) {
            // Simulate an in-progress transcript mutation during the failed
            // attempt (the loop pushes continuation/tool rows mid-round)
            // before the transient failure surfaces.
            req.messages.push({ role: "user", content: "LEAK-SENTINEL" });
            throw new Error(TRANSIENT_FINISH_ERROR);
          }
          onChunk(makeChunk("recovered", "stop"));
        }
      );
      const result = await buildLoop(fakeStream).run(buildInput());
      expect(result.type).toBe("completed");
      // First attempt saw the original 1 message; the retry must start from a
      // fresh snapshot of the original transcript (1 message), NOT the
      // mutated 2-message array the failed attempt left behind.
      expect(seenCounts).toEqual([1, 1]);
    });
  });
});
