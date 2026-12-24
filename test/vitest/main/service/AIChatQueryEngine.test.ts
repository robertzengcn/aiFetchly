// test/vitest/main/service/AIChatQueryEngine.test.ts
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AIChatQueryEngine } from "@/service/AIChatQueryEngine";
import { AIChatPendingMessagePreparationService } from "@/service/AIChatPendingMessagePreparationService";
import type { AIChatQueryLoop } from "@/service/AIChatQueryLoop";
import type { OpenAIChatImage, OpenAIChatMessage } from "@/api/aiChatApi";
import type { AIChatContextAssembler } from "@/service/AIChatContextAssembler";
import type { AIChatCompactAgentService } from "@/service/AIChatCompactAgentService";
import type { SessionMemoryUpdateInput } from "@/service/AIChatCompactAgentService";
import type {
  AIChatQueryEvent,
  AIChatQueryLoopInput,
  AIChatQueryLoopResult,
} from "@/service/AIChatQueryEvents";
import type { AIChatPlanStateView } from "@/entityTypes/aiChatPlanTypes";
import { RecoverableHistoryError } from "@/entityTypes/aiChatArchiveTypes";
import { HookRegistry } from "@/service/hooks/HookRegistry";
import { SkillExecutor } from "@/service/SkillExecutor";
import { GeneratedImageReferenceError } from "@/entityTypes/generatedImageReferenceTypes";
import {
  buildGeneratedImageProtocolUrl,
  parseGeneratedImageProtocolIdentity,
  sanitizeGeneratedImagePathPart,
} from "@/service/AIChatGeneratedImageProtocol";
import type {
  PreparedGeneratedImageArtifact,
  ResolveGeneratedImagesResult,
} from "@/entityTypes/generatedImageReferenceTypes";
import type { AIChatQueryEngineDeps } from "@/service/AIChatQueryEngine";

// --- Mock AIChatV2Module -----------------------------------------------
const mockSaveUserMessage = vi.fn().mockResolvedValue({ messageId: "user-1" });
const mockGetConversationMessages = vi.fn().mockResolvedValue([]);
const mockGetRecentMessages = vi.fn().mockResolvedValue([]);
const mockSaveAssistantMessage = vi.fn().mockResolvedValue({});
const mockSaveToolCallMessage = vi.fn().mockResolvedValue({});
const mockSaveToolResultMessage = vi.fn().mockResolvedValue({});
const mockCreateConversationIfNeeded = vi.fn().mockReturnValue("v2-test-conv");
const mockGetDefaultSystemPrompt = vi.fn().mockReturnValue("You are helpful.");

vi.mock("@/modules/AIChatV2Module", () => ({
  AIChatV2Module: vi.fn().mockImplementation(function () {
    return {
      saveUserMessage: mockSaveUserMessage,
stampUserMessageTurnIdentity: vi.fn().mockResolvedValue(undefined),
      getConversationMessages: mockGetConversationMessages,
      getRecentMessages: mockGetRecentMessages,
      saveAssistantMessage: mockSaveAssistantMessage,
      saveToolCallMessage: mockSaveToolCallMessage,
      saveToolResultMessage: mockSaveToolResultMessage,
      createConversationIfNeeded: mockCreateConversationIfNeeded,
      getDefaultSystemPrompt: mockGetDefaultSystemPrompt,
    };
  }),
}));

// --- Mock AIChatAttachmentModule (attachment byte persistence) ----------
const mockSaveUploadedFiles = vi.fn().mockResolvedValue(undefined);
vi.mock("@/modules/AIChatAttachmentModule", () => ({
  AIChatAttachmentModule: vi.fn().mockImplementation(function () {
    return {
      saveUploadedFiles: mockSaveUploadedFiles,
    };
  }),
}));

const mockStageAttachmentMarkdown = vi.fn();
vi.mock("@/service/DocumentService", () => ({
  DocumentService: class {
    convertUploadedAttachmentToMarkdown = vi.fn().mockResolvedValue("# Report");
    stageAttachmentMarkdown = mockStageAttachmentMarkdown;
  },
}));

// --- Mock AIChatPlanModule ---------------------------------------------
const mockGetPlanState = vi.fn().mockResolvedValue(null);
const mockEnsurePlanForConversation = vi.fn().mockResolvedValue(null);
const mockApprovePlan = vi.fn();

vi.mock("@/modules/AIChatPlanModule", () => ({
  AIChatPlanModule: vi.fn().mockImplementation(function () {
    return {
      getPlanState: mockGetPlanState,
      ensurePlanForConversation: mockEnsurePlanForConversation,
      approvePlan: mockApprovePlan,
    };
  }),
}));

const mockGetActiveGoal = vi.fn().mockResolvedValue(null);
vi.mock("@/modules/AIChatGoalModule", () => ({
  AIChatGoalModule: vi.fn().mockImplementation(function () {
    return {
      getActiveGoal: mockGetActiveGoal,
    };
  }),
}));

// --- Mock compact modules (used by default AIChatContextAssembler) -----
vi.mock("@/modules/AIChatSessionMemoryModule", () => ({
  AIChatSessionMemoryModule: vi.fn().mockImplementation(function () {
    return {
      getByConversation: vi.fn().mockResolvedValue(null),
    };
  }),
}));
vi.mock("@/modules/AIChatCompactModule", () => ({
  AIChatCompactModule: vi.fn().mockImplementation(function () {
    return {
      getActiveSummary: vi.fn().mockResolvedValue(null),
    };
  }),
}));

vi.mock("@/modules/AgentDefinitionModule", () => ({
  AgentDefinitionModule: vi.fn().mockImplementation(function () {
    return {
      listActiveForRuntime: vi.fn().mockResolvedValue([]),
    };
  }),
}));

// --- Mock AiChatApi ----------------------------------------------------
vi.mock("@/api/aiChatApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/aiChatApi")>();
  return {
    ...actual,
    AiChatApi: vi.fn().mockImplementation(function () {
      return {};
    }),
  };
});

vi.mock("@/service/DesktopNotifyService", () => ({
  DesktopNotifyService: {
    getInstance: () => ({
      show: vi.fn().mockResolvedValue(false),
    }),
  },
}));

// --- Mock SkillRegistry ------------------------------------------------
vi.mock("@/config/skillsRegistry", () => ({
  SkillRegistry: {
    getAllToolFunctions: vi.fn().mockResolvedValue([]),
    getSkill: vi.fn().mockReturnValue(undefined),
  },
}));

// --- Mock SkillExecutor ------------------------------------------------
vi.mock("@/service/SkillExecutor", () => ({
  SkillExecutor: { execute: vi.fn() },
}));

// --- Mock Token --------------------------------------------------------
vi.mock("@/modules/token", () => ({
  Token: vi.fn().mockImplementation(function () {
    return {
      // Return "false" for the completion-policy flag key
      // (AI_TASK_COMPLETION_POLICY_V1_FLAG in @/config/featureFlags, kept
      // inline here because importing featureFlags inside this factory would
      // cycle back through this mocked Token module). This file pins LEGACY
      // engine behavior, so it runs flag-OFF: the policy enrollment seam
      // never fires and goalAutoContinue keeps its legacy goal-lookup
      // semantics. Other keys keep the pre-existing "true" default so the
      // AI-enable gates in mocked handlers stay open.
      getValue: vi.fn().mockImplementation((key: string) =>
        key === "ai_task_completion_policy_v1_enabled" ? "false" : "true"
      ),
    };
  }),
}));

// --- Mock usersetting --------------------------------------------------
vi.mock("@/config/usersetting", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/usersetting")>();
  return { ...actual };
});

/**
 * Create an engine backed by a fake loop whose `run()` returns the given
 * result.  The fakeRun callback can also inspect the loop input.
 */
function createEngineWithFakeLoop(
  fakeRun: (input: AIChatQueryLoopInput) => Promise<AIChatQueryLoopResult>,
  deps?: ConstructorParameters<typeof AIChatQueryEngine>[1]
): AIChatQueryEngine {
  const fakeLoop = {
    run: fakeRun,
  } as unknown as AIChatQueryLoop;
  return new AIChatQueryEngine(fakeLoop, deps);
}

/** Collect event types emitted into a sink. */
function makeEventCollector(): {
  sink: { emit: (e: AIChatQueryEvent) => void };
  events: AIChatQueryEvent[];
} {
  const events: AIChatQueryEvent[] = [];
  return {
    sink: { emit: (e: AIChatQueryEvent) => events.push(e) },
    events,
  };
}

describe("AIChatQueryEngine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPlanState.mockResolvedValue(null);
    mockEnsurePlanForConversation.mockResolvedValue(null);
    mockApprovePlan.mockReset();
    mockGetActiveGoal.mockResolvedValue(null);
    HookRegistry.unregisterSource("plugin:test-hooks");
  });

  describe("submitMessage", () => {
    it("saves user message before calling the loop", async () => {
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "",
        finishReason: "stop",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink, events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hello" },
        eventSink: sink,
      });

      // User message saved with the correct content.
      expect(mockSaveUserMessage).toHaveBeenCalledWith(
        expect.objectContaining({ content: "hello" })
      );
      // Loop was called.
      expect(fakeRun).toHaveBeenCalledOnce();
      // Events include start and complete.
      expect(events.map((e) => e.type)).toContain("start");
      expect(events.map((e) => e.type)).toContain("complete");
    });

    it("provides copy-ready attachment arguments for immediate and queued messages", async () => {
      const fileName = "PUBLICATION-REPORT.pdf";
      const refId = "1710000000000-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      mockStageAttachmentMarkdown.mockResolvedValue({
        refId,
        fileName,
        filePath: "C:\\staged\\report.pdf",
      });
      const request = {
        message: `Summarize ${fileName}`,
        uploadedFiles: [
          {
            kind: "document" as const,
            fileName,
            mimeType: "application/pdf",
            sizeBytes: 4,
            contentBase64: "dGVzdA==",
          },
        ],
      };
      const fakeRun = vi
        .fn<(input: AIChatQueryLoopInput) => Promise<AIChatQueryLoopResult>>()
        .mockResolvedValue({
          type: "completed",
          conversationId: "v2-test-conv",
          assistantMessageId: "assistant-test",
          fullContent: "",
          finishReason: "stop",
        });
      const engine = createEngineWithFakeLoop(fakeRun);

      await engine.submitMessage({
        request,
        eventSink: makeEventCollector().sink,
      });
      const queued = await new AIChatPendingMessagePreparationService().prepare({
        conversationId: "v2-test-conv",
        request,
      });

      const userMessage = fakeRun.mock.calls[0][0].messages.find(
        ({ role }) => role === "user"
      );
      expect(userMessage?.content).toBe(queued.modelContent);
      expect(queued.modelContent).toContain(
        `- file_name: "${fileName}"\n  read_attachment_content arguments: {"attachment_ref":"${refId}"}`
      );
      expect(queued.displayContent).toContain(`attachment_ref="${refId}"`);
      expect(queued.displayContent).not.toContain(
        "read_attachment_content arguments:"
      );
      expect(mockSaveUserMessage).toHaveBeenCalledWith(
        expect.objectContaining({ content: queued.displayContent })
      );
    });

    it("emits start event before loop runs", async () => {
      const callOrder: string[] = [];
      const fakeRun = vi
        .fn()
        .mockImplementation(async (input: AIChatQueryLoopInput) => {
          callOrder.push("loop-run");
          input.eventSink.emit({
            type: "token",
            conversationId: input.conversationId,
            messageId: input.assistantMessageId,
            contentDelta: "hi",
          });
          return {
            type: "completed" as const,
            conversationId: input.conversationId,
            assistantMessageId: input.assistantMessageId,
            fullContent: "hi",
            finishReason: "stop",
          };
        });

      const engine = createEngineWithFakeLoop(fakeRun);
      const { events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hello" },
        eventSink: {
          emit: (e) => {
            events.push(e);
            if (e.type === "start") callOrder.push("start-emitted");
          },
        },
      });

      // start event should have been emitted before the loop was called.
      const startIndex = callOrder.indexOf("start-emitted");
      const loopIndex = callOrder.indexOf("loop-run");
      expect(startIndex).toBeLessThan(loopIndex);
    });

    it("emits complete event when loop returns completed", async () => {
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "Hello!",
        finishReason: "stop",
        model: "gpt-4",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink, events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hello" },
        eventSink: sink,
      });

      const completeEvent = events.find((e) => e.type === "complete");
      expect(completeEvent).toBeDefined();
      if (completeEvent && completeEvent.type === "complete") {
        expect(completeEvent.fullContent).toBe("Hello!");
        expect(completeEvent.model).toBe("gpt-4");
      }
    });

    it("persists and emits generated images from a completed loop result", async () => {
      const image: OpenAIChatImage = {
        type: "image" as const,
        delivery: "provider_url",
        url: "https://example.com/generated.png",
        mime_type: "image/png",
        download_required: true,
      };
      const localImage: OpenAIChatImage = {
        ...image,
        delivery: "local_file",
        url: "aifetchly-generated-image://local/user%40example.com/v2-test-conv/assistant-test/image-1.png",
        original_url: image.url,
        local_path:
          "/tmp/test/userdata/ai-chat-generated-images/user@example.com/v2-test-conv/assistant-test/image-1.png",
        file_name: "image-1.png",
        download_required: false,
      };
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "Image ready",
        finishReason: "stop",
        model: "gpt-4",
        images: [image],
      });
      const generatedImageStorage = {
        storeImages: vi.fn().mockResolvedValue([localImage]),
      };
      const engine = createEngineWithFakeLoop(fakeRun, {
        generatedImageStorage,
      });
      const { sink, events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "generate an image" },
        eventSink: sink,
      });

      expect(generatedImageStorage.storeImages).toHaveBeenCalledWith({
        conversationId: "v2-test-conv",
        messageId: "assistant-test",
        images: [image],
      });
      expect(mockSaveAssistantMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          content: "Image ready",
          metadata: expect.objectContaining({
            generatedImages: [localImage],
          }),
        })
      );
      const completeEvent = events.find((e) => e.type === "complete");
      expect(completeEvent).toBeDefined();
      if (completeEvent?.type === "complete") {
        expect(completeEvent.images).toEqual([localImage]);
      }
    });

    it("persists image attachment preview data URL in user message metadata", async () => {
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "It's a cat",
        finishReason: "stop",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: {
          message: "what is this?",
          uploadedFiles: [
            {
              fileName: "cat.png",
              mimeType: "image/png",
              sizeBytes: 4,
              contentBase64: "QkFTRTY0",
              kind: "image",
            },
          ],
        },
        eventSink: sink,
      });

      // The user message must carry a renderable preview (the same data URL
      // sent to the model) so the chat bubble can show the image the user
      // attached — both during the live turn and after a history reload.
      expect(mockSaveUserMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            attachments: [
              expect.objectContaining({
                fileName: "cat.png",
                kind: "image",
                previewDataUrl: "data:image/png;base64,QkFTRTY0",
              }),
            ],
          }),
        })
      );
    });

    it("forwards promptTokens from the loop result to the compact agent", async () => {
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "Hello!",
        finishReason: "stop",
        promptTokens: 99_999,
      });
      const enqueueSpy = vi.fn().mockResolvedValue(undefined) as (
        input: SessionMemoryUpdateInput
      ) => Promise<void>;
      const compactAgent = {
        enqueueSessionMemoryUpdate: enqueueSpy,
      } as unknown as AIChatCompactAgentService;
      const engine = createEngineWithFakeLoop(fakeRun, { compactAgent });
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hello" },
        eventSink: sink,
      });

      expect(enqueueSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: "v2-test-conv",
          promptTokens: 99_999,
        })
      );
    });

    it("saves assistant message when loop completes with content", async () => {
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "response text",
        finishReason: "stop",
        model: "gpt-4",
        responseId: "resp-123",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hello" },
        eventSink: sink,
      });

      expect(mockSaveAssistantMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          content: "response text",
          model: "gpt-4",
        })
      );
    });

    it("persists tool call and tool result events for history reload", async () => {
      const fakeRun = vi
        .fn()
        .mockImplementation(async (input: AIChatQueryLoopInput) => {
          input.eventSink.emit({
            type: "tool_call",
            conversationId: input.conversationId,
            messageId: input.assistantMessageId,
            toolCallId: "call-1",
            toolName: "get_time",
            toolArguments: { timezone: "UTC" },
          });
          input.eventSink.emit({
            type: "tool_result",
            conversationId: input.conversationId,
            messageId: input.assistantMessageId,
            toolCallId: "call-1",
            toolName: "get_time",
            fullContent: '{"success":true}',
            toolResult: { success: true, summary: "12:00 UTC" },
          });
          return {
            type: "completed" as const,
            conversationId: input.conversationId,
            assistantMessageId: input.assistantMessageId,
            fullContent: "It is noon.",
            finishReason: "stop",
          };
        });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "what time is it?" },
        eventSink: sink,
      });

      expect(mockSaveToolCallMessage).toHaveBeenCalledWith({
        conversationId: "v2-test-conv",
        assistantMessageId: expect.stringMatching(/^assistant-/),
        toolCallId: "call-1",
        toolName: "get_time",
        toolArguments: { timezone: "UTC" },
        turnId: expect.any(String),
        model: undefined,
        tokensUsed: undefined,
      });
      expect(mockSaveToolResultMessage).toHaveBeenCalledWith({
        conversationId: "v2-test-conv",
        assistantMessageId: expect.stringMatching(/^assistant-/),
        toolCallId: "call-1",
        toolName: "get_time",
        content: '{"success":true}',
        toolResult: { success: true, summary: "12:00 UTC" },
        replacesPermissionPromptForToolId: undefined,
        turnId: expect.any(String),
      });
    });

    it("attributes the latest usage_update tokens to tool_call rows", async () => {
      // The real loop (after the per-round usage fix) emits usage_update
      // BEFORE tool_call. The persisting sink must carry that usage through
      // to saveToolCallMessage so tool_call rows get a non-null tokensUsed.
      const fakeRun = vi
        .fn()
        .mockImplementation(async (input: AIChatQueryLoopInput) => {
          input.eventSink.emit({
            type: "usage_update",
            conversationId: input.conversationId,
            messageId: input.assistantMessageId,
            model: "gpt-4",
            promptTokens: 100,
            completionTokens: 20,
            totalTokens: 120,
          });
          input.eventSink.emit({
            type: "tool_call",
            conversationId: input.conversationId,
            messageId: input.assistantMessageId,
            toolCallId: "call-1",
            toolName: "get_time",
            toolArguments: {},
          });
          return {
            type: "completed" as const,
            conversationId: input.conversationId,
            assistantMessageId: input.assistantMessageId,
            fullContent: "done",
            finishReason: "stop",
            model: "gpt-4",
            totalTokens: 120,
            promptTokens: 100,
            completionTokens: 20,
          };
        });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "what time is it?" },
        eventSink: sink,
      });

      expect(mockSaveToolCallMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          toolCallId: "call-1",
          model: "gpt-4",
          tokensUsed: 120,
        })
      );
    });

    it("emits error event when loop returns failed", async () => {
      const fakeRun = vi.fn().mockResolvedValue({
        type: "failed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        error: new Error("stream broke"),
        partialContent: "",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink, events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hello" },
        eventSink: sink,
      });

      const errorEvent = events.find((e) => e.type === "error");
      expect(errorEvent).toBeDefined();
      if (errorEvent && errorEvent.type === "error") {
        expect(errorEvent.errorMessage).toBeDefined();
      }
    });

    it("attaches stable image-edit errorCode on failed image-edit turns", async () => {
      const fakeRun = vi.fn().mockResolvedValue({
        type: "failed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        error: new Error("image edit model unavailable on the provider"),
        partialContent: "",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink, events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "add a dog beside the lion" },
        eventSink: sink,
      });

      const errorEvent = events.find((e) => e.type === "error");
      expect(errorEvent).toBeDefined();
      if (errorEvent && errorEvent.type === "error") {
        expect(errorEvent.errorCode).toBe("image_edit_unavailable");
        expect(errorEvent.errorMessage).toBe("IMAGE_EDIT_UNAVAILABLE");
      }
    });

    it("emits error when pre-stream setup throws", async () => {
      mockCreateConversationIfNeeded.mockImplementationOnce(() => {
        throw new Error("DB locked");
      });
      const fakeRun = vi.fn();
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink, events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hello" },
        eventSink: sink,
      });

      // Loop should not have been called.
      expect(fakeRun).not.toHaveBeenCalled();
      // Error event should have been emitted.
      const errorEvent = events.find((e) => e.type === "error");
      expect(errorEvent).toBeDefined();
    });

    it("treats typed approval as approval before running plan tools", async () => {
      const awaitingPlan: AIChatPlanStateView = {
        planId: "plan-1",
        conversationId: "v2-test-conv",
        status: "awaiting_approval",
        title: "Campaign plan",
        objective: "Create campaign files",
        currentVersion: 2,
      };
      const approvedPlan: AIChatPlanStateView = {
        ...awaitingPlan,
        status: "approved",
        approvedAt: new Date().toISOString(),
      };
      mockGetPlanState.mockResolvedValue(awaitingPlan);
      mockApprovePlan.mockResolvedValue(approvedPlan);
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "ok",
        finishReason: "stop",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: {
          conversationId: "v2-test-conv",
          mode: "plan",
          message: "Plan approved. Please begin executing the plan now.",
        },
        eventSink: sink,
      });

      expect(mockApprovePlan).toHaveBeenCalledWith({
        conversationId: "v2-test-conv",
        planId: "plan-1",
        version: 2,
      });
      expect(fakeRun).toHaveBeenCalledOnce();
      const loopInput = fakeRun.mock.calls[0][0] as AIChatQueryLoopInput;
      expect(loopInput.planContext?.planState.status).toBe("approved");
    });

    it("does not advertise EnterPlanMode while an approved plan executes in chat mode", async () => {
      // Regression: after approval the plan lifecycle has ended for planning
      // purposes (isActivePlanState → false), so execution rounds run in chat
      // mode — but the engine still advertised ENTER_PLAN_MODE_TOOL because
      // autoPlanEnabled only checked `!isPlanMode`. The model could then call
      // a tool that handleEnterPlanMode is guaranteed to reject with
      // "Plan is already approved; cannot re-enter Plan Mode." wasting a round
      // and confusing the model mid-execution.
      const approvedPlan: AIChatPlanStateView = {
        planId: "plan-1",
        conversationId: "v2-test-conv",
        status: "approved",
        title: "Campaign plan",
        objective: "Create campaign files",
        currentVersion: 2,
        approvedAt: new Date().toISOString(),
      };
      mockGetPlanState.mockResolvedValue(approvedPlan);
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "ok",
        finishReason: "stop",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      // Chat mode — the post-approval execution round the renderer kicks off
      // via onSend("Plan approved. Please begin executing the plan now.").
      await engine.submitMessage({
        request: {
          conversationId: "v2-test-conv",
          mode: "chat",
          message: "Please begin executing the plan now.",
        },
        eventSink: sink,
      });

      expect(fakeRun).toHaveBeenCalledOnce();
      const loopInput = fakeRun.mock.calls[0][0] as AIChatQueryLoopInput;
      const toolNames = loopInput.openAITools.map(
        (t) => t.function.name as string
      );
      expect(toolNames).not.toContain("EnterPlanMode");
      // The approved-plan context must still be absent (plain chat round)…
      expect(loopInput.planContext).toBeUndefined();
      // …and autoPlan stays off so the loop would reject any stray call.
      expect(loopInput.autoPlan).toBeUndefined();
    });

    it("sets goalAutoContinue in chat mode when a conversation goal is active", async () => {
      mockGetActiveGoal.mockResolvedValue({
        goalId: "goal-1",
        conversationId: "v2-test-conv",
        status: "draft",
        objective: "Collect 1000 distributors",
      });
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "ok",
        finishReason: "stop",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: {
          conversationId: "v2-test-conv",
          mode: "chat",
          message: "Plan approved. Please begin executing the plan now.",
        },
        eventSink: sink,
      });

      expect(fakeRun).toHaveBeenCalledOnce();
      const loopInput = fakeRun.mock.calls[0][0] as AIChatQueryLoopInput;
      expect(loopInput.goalAutoContinue).toBe(true);
    });

    it("does not set goalAutoContinue in plan mode even with an active goal", async () => {
      mockGetActiveGoal.mockResolvedValue({
        goalId: "goal-1",
        conversationId: "v2-test-conv",
        status: "draft",
        objective: "Collect 1000 distributors",
      });
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "ok",
        finishReason: "stop",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: {
          conversationId: "v2-test-conv",
          mode: "plan",
          message: "Plan how to accomplish this goal",
        },
        eventSink: sink,
      });

      expect(fakeRun).toHaveBeenCalledOnce();
      const loopInput = fakeRun.mock.calls[0][0] as AIChatQueryLoopInput;
      expect(loopInput.goalAutoContinue).toBe(false);
    });

    it("advertises EnterPlanMode in plain chat mode with no approved plan", async () => {
      // Companion guard: ordinary chat (no plan at all) must still advertise
      // EnterPlanMode when auto-plan is enabled, so the fix above does not
      // overcorrect and kill model-initiated plan entry entirely.
      mockGetPlanState.mockResolvedValue(null);
      const fakeRun = vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "ok",
        finishReason: "stop",
      });
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      await engine.submitMessage({
        request: {
          conversationId: "v2-test-conv",
          mode: "chat",
          message: "hello",
        },
        eventSink: sink,
      });

      expect(fakeRun).toHaveBeenCalledOnce();
      const loopInput = fakeRun.mock.calls[0][0] as AIChatQueryLoopInput;
      const toolNames = loopInput.openAITools.map(
        (t) => t.function.name as string
      );
      expect(toolNames).toContain("EnterPlanMode");
      expect(loopInput.autoPlan).toBeDefined();
    });
  });

  describe("stopActiveTurn", () => {
    it("does not throw when no active turn exists", () => {
      const fakeRun = vi.fn();
      const engine = createEngineWithFakeLoop(fakeRun);
      expect(() => engine.stopActiveTurn()).not.toThrow();
    });

    it("emits cancelled for pending permission turn", async () => {
      // The fake loop returns paused_for_permission using the same eventSink
      // it received in the input, so stopActiveTurn emits to the same sink.
      const fakeRun = vi
        .fn()
        .mockImplementation(async (input: AIChatQueryLoopInput) => ({
          type: "paused_for_permission" as const,
          pending: {
            conversationId: input.conversationId,
            assistantMessageId: input.assistantMessageId,
            conversationMessages: [],
            abortController: input.abortController,
            request: input.request,
            openAITools: input.openAITools,
            nextRound: 1,
            toolCallId: "call-1",
            toolName: "scrape",
            toolArguments: {},
            eventSink: input.eventSink,
          },
        }));
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink, events } = makeEventCollector();

      await engine.submitMessage({
        request: { message: "hi" },
        eventSink: sink,
      });

      expect(engine.getConversationRuntimeStatus("v2-test-conv")).toBe(
        "awaiting_permission"
      );

      // After pause, stop the turn. The engine emits cancelled through
      // the pending turn's eventSink (same sink passed to submitMessage).
      engine.stopActiveTurn();

      expect(engine.getConversationRuntimeStatus("v2-test-conv")).toBe("idle");

      const cancelled = events.find((e) => e.type === "cancelled");
      expect(cancelled).toBeDefined();
    });
  });

  describe("getConversationRuntimeStatus", () => {
    it("reports idle when no turn exists in the current process", () => {
      const engine = createEngineWithFakeLoop(vi.fn());

      expect(engine.getConversationRuntimeStatus("v2-old-conversation")).toBe(
        "idle"
      );
    });

    it("reports running only while the engine owns the active turn", async () => {
      let finishLoop: ((result: AIChatQueryLoopResult) => void) | undefined;
      const fakeRun = vi.fn(
        () =>
          new Promise<AIChatQueryLoopResult>((resolve) => {
            finishLoop = resolve;
          })
      );
      const engine = createEngineWithFakeLoop(fakeRun);
      const { sink } = makeEventCollector();

      const submission = engine.submitMessage({
        request: {
          conversationId: "v2-test-conv",
          message: "hello",
        },
        eventSink: sink,
      });
      await vi.waitFor(() => expect(fakeRun).toHaveBeenCalledOnce());

      expect(engine.getConversationRuntimeStatus("v2-test-conv")).toBe(
        "running"
      );

      finishLoop?.({
        type: "completed",
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "done",
        finishReason: "stop",
      });
      await submission;

      expect(engine.getConversationRuntimeStatus("v2-test-conv")).toBe("idle");
    });
  });

  describe("resumeToolAfterPermission", () => {
    it("returns ok:false when no pending permission exists", async () => {
      const fakeRun = vi.fn();
      const engine = createEngineWithFakeLoop(fakeRun);
      const result = await engine.resumeToolAfterPermission({
        toolId: "call-1",
        conversationId: "v2-test",
      });
      expect(result.ok).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("appends the image handoff when the resumed tool returns modelArtifacts", async () => {
      let capturedMessages: OpenAIChatMessage[] | undefined;
      const fakeRun = vi.fn(async (input: AIChatQueryLoopInput) => {
        capturedMessages = input.messages;
        return {
          type: "completed" as const,
          conversationId: "v2-test",
          assistantMessageId: "a-1",
          fullContent: "",
          finishReason: "stop",
        } as AIChatQueryLoopResult;
      });
      const engine = createEngineWithFakeLoop(fakeRun);

      // Inject the pending-permission turn the loop would have stored. The
      // engine now keeps these in a per-conversation Map (pendingPermissions)
      // rather than a single singleton.
      (
        engine as unknown as {
          pendingPermissions: Map<string, unknown>;
        }
      ).pendingPermissions.set("v2-test", {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        conversationMessages: [
          { role: "user", content: "edit the image" },
        ] as OpenAIChatMessage[],
        abortController: new AbortController(),
        request: { message: "edit the image" },
        openAITools: [],
        nextRound: 1,
        toolCallId: "call-1",
        toolName: "attach_local_images",
        toolArguments: { paths: ["a.png"] },
        planContext: undefined,
        eventSink: { emit: vi.fn() },
        toolCatalogState: undefined,
      });

      vi.mocked(SkillExecutor.execute).mockResolvedValue({
        tool_call_id: "call-1",
        tool_name: "attach_local_images",
        success: true,
        result: { success: true, attached_count: 1, summary: "ok" },
        execution_time_ms: 5,
        modelArtifacts: [
          {
            kind: "image",
            fileName: "a.png",
            relativePath: "a.png",
            mimeType: "image/png",
            sizeBytes: 100,
            width: 64,
            height: 64,
            sha256: "abc",
            detail: "auto",
            dataUrl: "data:image/png;base64,SECRET",
          },
        ],
      });

      const result = await engine.resumeToolAfterPermission({
        toolId: "call-1",
        conversationId: "v2-test",
      });
      expect(result.ok).toBe(true);
      // The continuation is owner-observed and gated by the required-save
      // barrier (TODO-02); wait for the resumed loop to run.
      await vi.waitFor(() => {
        expect(capturedMessages).toBeDefined();
      }, { timeout: 3000 });

      const serialized = JSON.stringify(capturedMessages ?? []);
      // The model-only handoff carrying the prepared image reaches the loop.
      expect(serialized).toContain("[AIFETCHLY_IMAGE_HANDOFF_V1]");
      expect(serialized).toContain("data:image/png;base64,SECRET");
      // The metadata-only role:tool message is present too.
      expect(serialized).toContain('"role":"tool"');
    });
    it("seeds the resumed loop with the approved tool's outputImages (batch harvest)", async () => {
      let capturedSeed: readonly unknown[] | undefined;
      const fakeRun = vi.fn(async (input: AIChatQueryLoopInput) => {
        capturedSeed = input.seededToolImages;
        return {
          type: "completed" as const,
          conversationId: "v2-test",
          assistantMessageId: "a-1",
          fullContent: "",
          finishReason: "stop",
        } as AIChatQueryLoopResult;
      });
      const engine = createEngineWithFakeLoop(fakeRun);

      (
        engine as unknown as {
          pendingPermissions: Map<string, unknown>;
        }
      ).pendingPermissions.set("v2-test", {
        conversationId: "v2-test",
        assistantMessageId: "a-1",
        conversationMessages: [
          { role: "user", content: "warm them all" },
        ] as OpenAIChatMessage[],
        abortController: new AbortController(),
        request: { message: "warm them all" },
        openAITools: [],
        nextRound: 1,
        toolCallId: "call-batch",
        toolName: "process_artifact_batch",
        toolArguments: { instruction: "warm" },
        planContext: undefined,
        eventSink: { emit: vi.fn() },
        toolCatalogState: undefined,
      });

      // The async batch tool resolves as a bare SkillExecutionResult whose
      // payload carries slimmed outputImages (the shape pollAsyncJobToCompletion
      // wraps under a second `result` envelope in the in-loop path).
      vi.mocked(SkillExecutor.execute).mockResolvedValue({
        success: true,
        result: {
          status: "partial",
          outputImages: [
            {
              url: "aifetchly-generated-image://local/u/agent-v2-x/agent-assistant-agt-1/image-1.png",
              file_name: "image-1.png",
              mime_type: "image/png",
              delivery: "local_file",
            },
          ],
        },
      } as never);

      const result = await engine.resumeToolAfterPermission({
        toolId: "call-batch",
        conversationId: "v2-test",
      });
      expect(result.ok).toBe(true);
      // The continuation is owner-observed and gated by the required-save
      // barrier (TODO-02); wait for the resumed loop to run.
      await vi.waitFor(() => {
        expect(capturedSeed).toBeDefined();
      }, { timeout: 3000 });

      // Without seeding, images produced by the directly-executed approved
      // tool would never reach the resumed turn's result.images (and so never
      // persist or render) — the live-E2E regression this guards against.
      expect(capturedSeed?.length).toBe(1);
      const seeded = capturedSeed?.[0] as { url?: string };
      expect(seeded?.url).toContain("agent-v2-x");
    });

    it("preserves outbound intent context when continuing after draft approval", async () => {
      let resumedInput: AIChatQueryLoopInput | undefined;
      const fakeRun = vi.fn(async (input: AIChatQueryLoopInput) => {
        resumedInput = input;
        return {
          type: "completed" as const,
          conversationId: "v2-outbound",
          assistantMessageId: "assistant-outbound",
          fullContent: "done",
          finishReason: "stop",
        } as AIChatQueryLoopResult;
      });
      const engine = createEngineWithFakeLoop(fakeRun);

      (
        engine as unknown as {
          pendingPermissions: Map<string, unknown>;
        }
      ).pendingPermissions.set("v2-outbound", {
        conversationId: "v2-outbound",
        assistantMessageId: "assistant-outbound",
        conversationMessages: [
          { role: "user", content: "yes, send it" },
        ] as OpenAIChatMessage[],
        abortController: new AbortController(),
        request: { message: "yes, send it" },
        openAITools: [],
        nextRound: 2,
        toolCallId: "draft-call",
        toolName: "draft_outbound_email_batch",
        toolArguments: { service_ids: [1] },
        sourceUserMessageId: "user-confirmation-message",
        intentDecisionId: 42,
        planContext: undefined,
        eventSink: { emit: vi.fn() },
        toolCatalogState: undefined,
      });

      vi.mocked(SkillExecutor.execute).mockResolvedValue({
        tool_call_id: "draft-call",
        tool_name: "draft_outbound_email_batch",
        success: true,
        result: { success: true, batchId: 4, batchHash: "a".repeat(64) },
        execution_time_ms: 5,
      });

      const result = await engine.resumeToolAfterPermission({
        toolId: "draft-call",
        conversationId: "v2-outbound",
      });

      expect(result.ok).toBe(true);
      // The continuation is owner-observed and gated by the required-save
      // barrier (TODO-02); wait for the resumed loop to run.
      await vi.waitFor(() => {
        expect(resumedInput).toBeDefined();
      }, { timeout: 3000 });
      expect(resumedInput?.sourceUserMessageId).toBe(
        "user-confirmation-message"
      );
      expect(resumedInput?.intentDecisionId).toBe(42);
    });
  });
});

describe("AIChatQueryEngine context assembly", () => {
  it("delegates message building to the context assembler", async () => {
    const captured: OpenAIChatMessage[][] = [];
    const fakeAssembler = {
      assemble: vi.fn(async (input: unknown) => {
        const msgs: OpenAIChatMessage[] = [
          { role: "system", content: "custom-sysp" },
          {
            role: "user",
            content: (input as { currentUserMessage: string })
              .currentUserMessage,
          },
        ];
        captured.push(msgs);
        return {
          messages: msgs,
          tokenEstimate: 10,
          usedSessionMemory: false,
          usedFullCompact: false,
          compactTriggered: false,
          warnings: [],
        };
      }),
    };
    const engine = new AIChatQueryEngine(
      {
        run: vi.fn().mockResolvedValue({
          type: "completed",
          conversationId: "v2-test-conv",
          assistantMessageId: "assistant-1",
          fullContent: "ok",
          finishReason: "stop",
          model: "m",
        }),
      } as unknown as AIChatQueryLoop,
      {
        contextAssembler: fakeAssembler as unknown as AIChatContextAssembler,
      }
    );
    const { sink } = makeEventCollector();
    await engine.submitMessage({
      request: { message: "hi" },
      eventSink: sink,
    });

    expect(fakeAssembler.assemble).toHaveBeenCalledTimes(1);
    expect(captured[0]).toEqual([
      { role: "system", content: "custom-sysp" },
      { role: "user", content: "hi" },
    ]);
  });

  it("injects SessionStart hook system messages into the loop context", async () => {
    HookRegistry.replaceSource("plugin:test-hooks", [
      {
        id: "plugin:test-hooks:0",
        eventName: "SessionStart",
        type: "callback",
        source: "plugin",
        enabled: true,
        callback: () => ({ systemMessage: "agent-skills loaded" }),
      },
    ]);
    const fakeRun = vi.fn().mockResolvedValue({
      type: "completed",
      conversationId: "v2-test-conv",
      assistantMessageId: "assistant-1",
      fullContent: "ok",
      finishReason: "stop",
      model: "m",
    });
    const engine = new AIChatQueryEngine(
      { run: fakeRun } as unknown as AIChatQueryLoop,
      {
        contextAssembler: {
          assemble: vi.fn().mockResolvedValue({
            messages: [
              { role: "system", content: "base" },
              { role: "user", content: "hi" },
            ],
            tokenEstimate: 0,
            usedSessionMemory: false,
            usedFullCompact: false,
            compactTriggered: false,
            warnings: [],
          }),
        } as unknown as AIChatContextAssembler,
      }
    );

    try {
      const { sink } = makeEventCollector();
      await engine.submitMessage({
        request: { message: "hi" },
        eventSink: sink,
      });

      expect(fakeRun).toHaveBeenCalledTimes(1);
      const loopInput = fakeRun.mock.calls[0][0] as AIChatQueryLoopInput;
      expect(loopInput.messages).toContainEqual({
        role: "system",
        content: "agent-skills loaded",
      });
    } finally {
      HookRegistry.unregisterSource("plugin:test-hooks");
    }
  });
});

describe("AIChatQueryEngine compact integration", () => {
  it("enqueues session memory update after a completed turn", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const fakeAgent = { enqueueSessionMemoryUpdate: enqueue };
    const engine = new AIChatQueryEngine(
      {
        run: vi.fn().mockResolvedValue({
          type: "completed",
          conversationId: "v2-test-conv",
          assistantMessageId: "assistant-1",
          fullContent: "ok",
          finishReason: "stop",
        }),
      } as unknown as AIChatQueryLoop,
      {
        contextAssembler: {
          assemble: vi.fn().mockResolvedValue({
            messages: [{ role: "system", content: "x" }],
            tokenEstimate: 0,
            usedSessionMemory: false,
            usedFullCompact: false,
            compactTriggered: false,
            warnings: [],
          }),
        } as unknown as AIChatContextAssembler,
        compactAgent: fakeAgent as unknown as AIChatCompactAgentService,
      }
    );
    const { sink } = makeEventCollector();
    await engine.submitMessage({
      request: { message: "hi" },
      eventSink: sink,
    });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0]).toEqual({
      conversationId: "v2-test-conv",
      reason: "assistant_turn_completed",
    });
  });

  it("does not enqueue after a cancelled turn", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const fakeAgent = { enqueueSessionMemoryUpdate: enqueue };
    const engine = new AIChatQueryEngine(
      {
        run: vi.fn().mockResolvedValue({
          type: "cancelled",
          conversationId: "v2-test-conv",
          assistantMessageId: "assistant-1",
          partialContent: "",
        }),
      } as unknown as AIChatQueryLoop,
      {
        contextAssembler: {
          assemble: vi.fn().mockResolvedValue({
            messages: [{ role: "system", content: "x" }],
            tokenEstimate: 0,
            usedSessionMemory: false,
            usedFullCompact: false,
            compactTriggered: false,
            warnings: [],
          }),
        } as unknown as AIChatContextAssembler,
        compactAgent: fakeAgent as unknown as AIChatCompactAgentService,
      }
    );
    const { sink } = makeEventCollector();
    await engine.submitMessage({
      request: { message: "hi" },
      eventSink: sink,
    });

    expect(enqueue).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Generated-image reference resolution (query-engine integration)
// ---------------------------------------------------------------------------

const GEN_ARTIFACT_DATA_URL = "data:image/png;base64,R0VOX0dFTkVSQVRFRA==";
const GEN_REFERENCE = {
  messageId: "assistant-gen-1",
  imageIndex: 0,
} as const;

function makeGenArtifact(
  index: number,
  dataUrl: string = GEN_ARTIFACT_DATA_URL
): PreparedGeneratedImageArtifact {
  return {
    reference: { messageId: "assistant-gen-1", imageIndex: index },
    fileName: `gen-${index}.png`,
    mimeType: "image/png",
    width: 64,
    height: 64,
    preparedSizeBytes: 128,
    dataUrl,
    detail: "auto",
  };
}

/** Fake resolver dep returning a successful result for the given artifacts. */
function makeResolverOk(
  artifacts: PreparedGeneratedImageArtifact[],
  overrides?: Partial<ResolveGeneratedImagesResult>
): Pick<AIChatQueryEngineDeps, "generatedImageReferenceResolver"> {
  return {
    generatedImageReferenceResolver: {
      resolveGeneratedImages: vi.fn(
        async (): Promise<ResolveGeneratedImagesResult> => ({
          artifacts,
          metadata: artifacts.map((a) => ({
            messageId: a.reference.messageId,
            imageIndex: a.reference.imageIndex,
            fileName: a.fileName,
            protocolUrl:
              "aifetchly-generated-image://local/user%40example.com/v2-test-conv/assistant-gen-1/" +
              a.fileName,
          })),
          totalPreparedBytes: artifacts.reduce(
            (sum, a) => sum + a.preparedSizeBytes,
            0
          ),
          totalDataUrlChars: artifacts.reduce(
            (sum, a) => sum + a.dataUrl.length,
            0
          ),
          ...overrides,
        })
      ),
    },
  };
}

function uploadedImageFile(name: string): {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
  kind: "image";
} {
  return {
    fileName: name,
    mimeType: "image/png",
    sizeBytes: 4,
    contentBase64: "QUFB",
    kind: "image",
  };
}

describe("AIChatQueryEngine generated-image references", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPlanState.mockResolvedValue(null);
  });

  function makeFakeAssembler(): {
    assembler: AIChatContextAssembler;
    assembleMock: ReturnType<typeof vi.fn>;
  } {
    const assembleMock = vi.fn().mockResolvedValue({
      messages: [{ role: "user", content: "captured" }],
      tokenEstimate: 0,
      usedSessionMemory: false,
      usedFullCompact: false,
      compactTriggered: false,
      warnings: [],
    });
    return {
      assembler: {
        assemble: assembleMock,
      } as unknown as AIChatContextAssembler,
      assembleMock,
    };
  }

  it("resolves generated-image references before persisting the user message", async () => {
    const order: string[] = [];
    mockSaveUserMessage.mockImplementationOnce(async () => {
      order.push("saveUserMessage");
      return { messageId: "user-1" };
    });
    const artifact = makeGenArtifact(0);
    const resolver = {
      generatedImageReferenceResolver: {
        resolveGeneratedImages: vi.fn(
          async (): Promise<ResolveGeneratedImagesResult> => {
            order.push("resolve");
            return {
              artifacts: [artifact],
              metadata: [
                {
                  messageId: artifact.reference.messageId,
                  imageIndex: artifact.reference.imageIndex,
                  fileName: artifact.fileName,
                },
              ],
              totalPreparedBytes: artifact.preparedSizeBytes,
              totalDataUrlChars: artifact.dataUrl.length,
            };
          }
        ),
      },
    };
    const fakeRun = vi.fn().mockResolvedValue({
      type: "completed" as const,
      conversationId: "v2-test-conv",
      assistantMessageId: "assistant-test",
      fullContent: "done",
      finishReason: "stop",
    });
    const engine = createEngineWithFakeLoop(fakeRun, resolver);
    const { sink } = makeEventCollector();

    await engine.submitMessage({
      request: {
        conversationId: "v2-test-conv",
        message: "make it blue",
        generatedImageReferences: [GEN_REFERENCE],
      },
      eventSink: sink,
    });

    expect(order).toEqual(["resolve", "saveUserMessage"]);
    expect(fakeRun).toHaveBeenCalledOnce();
  });

  it("passes exact multimodal parts to the assembler with dataUrls in memory only", async () => {
    const { assembler, assembleMock } = makeFakeAssembler();
    const artifact = makeGenArtifact(0);
    const engine = createEngineWithFakeLoop(
      vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "done",
        finishReason: "stop",
      }),
      { contextAssembler: assembler, ...makeResolverOk([artifact]) }
    );
    const { sink } = makeEventCollector();

    await engine.submitMessage({
      request: {
        conversationId: "v2-test-conv",
        message: "make it blue",
        uploadedFiles: [uploadedImageFile("cat.png")],
        generatedImageReferences: [GEN_REFERENCE],
      },
      eventSink: sink,
    });

    const assembleInput = assembleMock.mock.calls[0][0] as {
      currentUserContentParts?: unknown;
    };
    expect(assembleInput.currentUserContentParts).toEqual([
      { type: "text", text: "make it blue" },
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64,QUFB", detail: "auto" },
      },
      {
        type: "image_url",
        image_url: { url: GEN_ARTIFACT_DATA_URL, detail: "auto" },
      },
    ]);
  });

  it("persists reference display metadata and never persists base64 payloads", async () => {
    const engine = createEngineWithFakeLoop(
      vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "done",
        finishReason: "stop",
      }),
      makeResolverOk([makeGenArtifact(0)])
    );
    const { sink } = makeEventCollector();

    await engine.submitMessage({
      request: {
        conversationId: "v2-test-conv",
        message: "make it blue",
        generatedImageReferences: [GEN_REFERENCE],
      },
      eventSink: sink,
    });

    expect(mockSaveUserMessage).toHaveBeenCalledTimes(1);
    const savedArg = mockSaveUserMessage.mock.calls[0][0] as {
      metadata?: {
        generatedImageReferences?: Array<Record<string, unknown>>;
      };
    };
    expect(savedArg.metadata?.generatedImageReferences).toEqual([
      expect.objectContaining({
        messageId: "assistant-gen-1",
        imageIndex: 0,
        fileName: "gen-0.png",
      }),
    ]);
    const serialized = JSON.stringify(savedArg);
    expect(serialized).not.toContain("base64");
    expect(serialized).not.toContain(GEN_ARTIFACT_DATA_URL);
  });

  it("emits errorCode chunk and skips persistence + loop when resolution fails", async () => {
    const fakeRun = vi.fn();
    const failingResolver = {
      generatedImageReferenceResolver: {
        resolveGeneratedImages: vi.fn(async () => {
          throw new GeneratedImageReferenceError("generated_image_missing");
        }),
      },
    };
    const engine = createEngineWithFakeLoop(fakeRun, failingResolver);
    const { sink, events } = makeEventCollector();

    await engine.submitMessage({
      request: {
        conversationId: "v2-test-conv",
        message: "edit this",
        generatedImageReferences: [GEN_REFERENCE],
      },
      eventSink: sink,
    });

    const errorEvent = events.find((e) => e.type === "error");
    expect(errorEvent).toBeDefined();
    if (errorEvent && errorEvent.type === "error") {
      expect(errorEvent.errorCode).toBe("generated_image_missing");
      expect(errorEvent.errorMessage.length).toBeGreaterThan(0);
      expect(errorEvent.conversationId).toBe("v2-test-conv");
    }
    expect(mockSaveUserMessage).not.toHaveBeenCalled();
    expect(fakeRun).not.toHaveBeenCalled();
  });

  it("rejects when combined uploaded + referenced images exceed the limit", async () => {
    const fakeRun = vi.fn();
    const engine = createEngineWithFakeLoop(
      fakeRun,
      makeResolverOk([makeGenArtifact(0)])
    );
    const { sink, events } = makeEventCollector();

    await engine.submitMessage({
      request: {
        conversationId: "v2-test-conv",
        message: "combine all of these",
        uploadedFiles: [
          uploadedImageFile("a.png"),
          uploadedImageFile("b.png"),
          uploadedImageFile("c.png"),
        ],
        generatedImageReferences: [{ messageId: "m", imageIndex: 0 }],
      },
      eventSink: sink,
    });

    const errorEvent = events.find((e) => e.type === "error");
    expect(errorEvent).toBeDefined();
    if (errorEvent && errorEvent.type === "error") {
      expect(errorEvent.errorCode).toBe("generated_image_reference_limit");
    }
    expect(mockSaveUserMessage).not.toHaveBeenCalled();
    expect(fakeRun).not.toHaveBeenCalled();
  });

  it("rejects with generated_image_too_large over the payload budget", async () => {
    const fakeRun = vi.fn();
    const engine = createEngineWithFakeLoop(
      fakeRun,
      makeResolverOk([], { totalDataUrlChars: 6_000_001 })
    );
    const { sink, events } = makeEventCollector();

    await engine.submitMessage({
      request: {
        conversationId: "v2-test-conv",
        message: "use it",
        generatedImageReferences: [GEN_REFERENCE],
      },
      eventSink: sink,
    });

    const errorEvent = events.find((e) => e.type === "error");
    expect(errorEvent).toBeDefined();
    if (errorEvent && errorEvent.type === "error") {
      expect(errorEvent.errorCode).toBe("generated_image_too_large");
    }
    expect(mockSaveUserMessage).not.toHaveBeenCalled();
    expect(fakeRun).not.toHaveBeenCalled();
  });

  it("substitutes a neutral instruction for blank text", async () => {
    const { assembler, assembleMock } = makeFakeAssembler();
    const engine = createEngineWithFakeLoop(
      vi.fn().mockResolvedValue({
        type: "completed" as const,
        conversationId: "v2-test-conv",
        assistantMessageId: "assistant-test",
        fullContent: "done",
        finishReason: "stop",
      }),
      { contextAssembler: assembler, ...makeResolverOk([makeGenArtifact(0)]) }
    );
    const { sink } = makeEventCollector();

    await engine.submitMessage({
      request: {
        conversationId: "v2-test-conv",
        message: "",
        generatedImageReferences: [GEN_REFERENCE],
      },
      eventSink: sink,
    });

    const assembleInput = assembleMock.mock.calls[0][0] as {
      currentUserContentParts?: Array<{ type: string; text?: string }>;
    };
    expect(assembleInput.currentUserContentParts?.[0]).toEqual({
      type: "text",
      text: "Describe the selected image.",
    });
  });

  it("requests without references skip resolution entirely (regression)", async () => {
    const resolverDeps = makeResolverOk([]);
    const resolveSpy =
      resolverDeps.generatedImageReferenceResolver!.resolveGeneratedImages;
    const fakeRun = vi.fn().mockResolvedValue({
      type: "completed" as const,
      conversationId: "v2-test-conv",
      assistantMessageId: "assistant-test",
      fullContent: "ok",
      finishReason: "stop",
    });
    const engine = createEngineWithFakeLoop(fakeRun, resolverDeps);
    const { sink, events } = makeEventCollector();

    await engine.submitMessage({
      request: { conversationId: "v2-test-conv", message: "hello" },
      eventSink: sink,
    });

    expect(resolveSpy).not.toHaveBeenCalled();
    expect(mockSaveUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: "hello" })
    );
    const savedArg = mockSaveUserMessage.mock.calls[0][0] as {
      metadata?: { generatedImageReferences?: unknown };
    };
    expect(savedArg.metadata?.generatedImageReferences).toBeUndefined();
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(fakeRun).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Generated-image re-homing (batch sub-agent outputs -> parent identity)
// ---------------------------------------------------------------------------

describe("AIChatQueryEngine generated-image rehoming", () => {
  const EMAIL = "user@example.com";
  const PARENT_CONV = "v2-test-conv";
  const PARENT_MSG = "assistant-test";
  const AGENT_CONV = "agent-v2-x";
  const AGENT_MSG = "agent-assistant-y";

  const tempDirs: string[] = [];
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPlanState.mockResolvedValue(null);
    mockEnsurePlanForConversation.mockResolvedValue(null);
    mockApprovePlan.mockReset();
  });
  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ai-chat-rehome-"));
    tempDirs.push(dir);
    return dir;
  }
  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  function userRoot(root: string): string {
    return path.join(root, "ai-chat-generated-images", EMAIL);
  }

  async function seedImage(
    root: string,
    conversationId: string,
    messageId: string,
    bytes: Buffer
  ): Promise<string> {
    const dir = path.join(
      userRoot(root),
      sanitizeGeneratedImagePathPart(conversationId),
      sanitizeGeneratedImagePathPart(messageId)
    );
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, "image-1.png");
    await fs.writeFile(filePath, bytes);
    return filePath;
  }

  /**
   * A generatedImageStorage fake whose rehomeImages performs REAL copies on
   * disk (mirroring the production service contract) so the engine test
   * exercises actual file movement, not just mock plumbing.
   */
  function makeRealCopyStorage(userDataRoot: string): {
    storeImages(input: {
      images: OpenAIChatImage[];
    }): Promise<OpenAIChatImage[]>;
    rehomeImages(input: {
      images: OpenAIChatImage[];
      targetConversationId: string;
      targetMessageId: string;
    }): Promise<OpenAIChatImage[]>;
  } {
    return {
      storeImages: async (input) => input.images,
      rehomeImages: async (input) => {
        const targetConv = sanitizeGeneratedImagePathPart(
          input.targetConversationId
        );
        const targetMsg = sanitizeGeneratedImagePathPart(input.targetMessageId);
        const out: OpenAIChatImage[] = [];
        for (let index = 0; index < input.images.length; index += 1) {
          const image = input.images[index];
          const identity = image.url
            ? parseGeneratedImageProtocolIdentity(image.url, userDataRoot)
            : null;
          if (
            !identity ||
            (identity.conversationPathPart === targetConv &&
              identity.messagePathPart === targetMsg)
          ) {
            out.push(image);
            continue;
          }
          const dir = path.join(userRoot(userDataRoot), targetConv, targetMsg);
          await fs.mkdir(dir, { recursive: true });
          const fileName = `image-${index + 1}.png`;
          const destPath = path.join(dir, fileName);
          await fs.copyFile(identity.candidatePath, destPath);
          out.push({
            ...image,
            delivery: "local_file",
            url: buildGeneratedImageProtocolUrl({
              userEmail: EMAIL,
              conversationId: targetConv,
              messageId: targetMsg,
              fileName,
            }),
            local_path: destPath,
            file_name: fileName,
          });
        }
        return out;
      },
    };
  }

  it("persists mixed parent-native + agent-owned images ALL under the parent identity, order preserved", async () => {
    const root = await makeTempDir();
    const nativeBytes = Buffer.from([1, 1, 1, 1]);
    const agentBytes = Buffer.from([2, 2, 2, 2]);
    const nativePath = await seedImage(
      root,
      PARENT_CONV,
      PARENT_MSG,
      nativeBytes
    );
    const agentPath = await seedImage(root, AGENT_CONV, AGENT_MSG, agentBytes);

    const nativeDescriptor: OpenAIChatImage = {
      type: "image",
      delivery: "local_file",
      url: buildGeneratedImageProtocolUrl({
        userEmail: EMAIL,
        conversationId: PARENT_CONV,
        messageId: PARENT_MSG,
        fileName: "image-1.png",
      }),
      local_path: nativePath,
      file_name: "image-1.png",
      mime_type: "image/png",
    };
    const agentDescriptor: OpenAIChatImage = {
      type: "image",
      delivery: "local_file",
      url: buildGeneratedImageProtocolUrl({
        userEmail: EMAIL,
        conversationId: AGENT_CONV,
        messageId: AGENT_MSG,
        fileName: "image-1.png",
      }),
      local_path: agentPath,
      file_name: "image-1.png",
      mime_type: "image/png",
    };

    const fakeRun = vi.fn().mockResolvedValue({
      type: "completed" as const,
      conversationId: PARENT_CONV,
      assistantMessageId: PARENT_MSG,
      fullContent: "batch done",
      finishReason: "stop",
      model: "gpt-image",
      images: [nativeDescriptor, agentDescriptor],
    });
    const engine = createEngineWithFakeLoop(fakeRun, {
      generatedImageStorage: makeRealCopyStorage(root),
    });
    const { sink, events } = makeEventCollector();

    await engine.submitMessage({
      request: { message: "run the batch" },
      eventSink: sink,
    });

    // Both saved descriptors carry parent segments.
    expect(mockSaveAssistantMessage).toHaveBeenCalledTimes(1);
    const savedArg = mockSaveAssistantMessage.mock.calls[0][0] as {
      metadata?: { generatedImages?: OpenAIChatImage[] };
    };
    const savedImages = savedArg.metadata?.generatedImages ?? [];
    expect(savedImages).toHaveLength(2);

    for (const image of savedImages) {
      const identity = parseGeneratedImageProtocolIdentity(
        image.url ?? "",
        root
      );
      if (!identity) {
        throw new Error(
          `expected parseable protocol URL: ${String(image.url)}`
        );
      }
      expect(identity.conversationPathPart).toBe(PARENT_CONV);
      expect(identity.messagePathPart).toBe(PARENT_MSG);
    }

    // Order preserved: [0] is the untouched parent-native descriptor...
    expect(savedImages[0].local_path).toBe(nativePath);
    expect(savedImages[0].file_name).toBe("image-1.png");
    // ...and [1] is the re-homed agent output backed by a real copied file.
    expect(savedImages[1].local_path).toBe(
      path.join(userRoot(root), PARENT_CONV, PARENT_MSG, "image-2.png")
    );
    await expect(fs.readFile(savedImages[1].local_path ?? "")).resolves.toEqual(
      agentBytes
    );

    // The complete event carries the same re-homed descriptors.
    const completeEvent = events.find((e) => e.type === "complete");
    if (completeEvent?.type === "complete") {
      expect(completeEvent.images).toEqual(savedImages);
    } else {
      throw new Error("expected a complete event");
    }
  });
});

describe("AIChatQueryEngine reactive compaction sentinel", () => {
  // Finding 4: the fallback compaction path (no coordinator) must not pass
  // Number.MAX_SAFE_INTEGER as promptTokens. That sentinel poisons
  // lastPromptTokens with 9e15, skewing the next turn's session-memory gate.
  // The engine now resolves the model's real context window as a finite
  // sentinel that still meets the 0.8 * contextWindow threshold.

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPlanState.mockResolvedValue(null);
    mockEnsurePlanForConversation.mockResolvedValue(null);
    mockGetActiveGoal.mockResolvedValue(null);
    HookRegistry.unregisterSource("plugin:test-hooks");
  });

  it("passes a finite prompt-token sentinel (not MAX_SAFE_INTEGER) on reactive overflow", async () => {
    const enqueueAutoCompact = vi.fn().mockResolvedValue(true);
    const fakeAgent = {
      enqueueAutoCompact,
    } as unknown as AIChatCompactAgentService;
    const fakeRun = vi.fn().mockResolvedValue({
      type: "failed" as const,
      conversationId: "v2-reactive",
      assistantMessageId: "assistant-reactive",
      error: new RecoverableHistoryError(
        "CONTEXT_REQUIRED_CONTENT_TOO_LARGE",
        "context too large"
      ),
      partialContent: "",
      model: "gpt-4o-mini",
    });
    const engine = createEngineWithFakeLoop(fakeRun, {
      compactAgent: fakeAgent,
    });
    const { sink } = makeEventCollector();

    await engine.submitMessage({
      request: { message: "hi" },
      eventSink: sink,
    });

    // requestReactiveCompaction is fire-and-forget: the sentinel resolves
    // (model catalog lookup) then enqueues. Wait for the async chain to flush.
    await vi.waitFor(
      () => expect(enqueueAutoCompact).toHaveBeenCalledTimes(1),
      { timeout: 3000 }
    );
    const input = enqueueAutoCompact.mock
      .calls[0][0] as SessionMemoryUpdateInput;
    // The sentinel must be a finite positive number, never the 9e15 poison.
    expect(input.promptTokens).not.toBe(Number.MAX_SAFE_INTEGER);
    expect(typeof input.promptTokens).toBe("number");
    expect(Number.isFinite(input.promptTokens)).toBe(true);
    expect(input.promptTokens).toBeGreaterThan(0);
    // It must still clear the threshold gate (>= the resolved context window,
    // which is >= 0.8 * window). The recovery default (128k) is the floor.
    expect(input.promptTokens).toBeGreaterThanOrEqual(128_000);

    // Even when partialContent is empty (""), the failed assistant response
    // must be persisted with finishReason="error" and error metadata so loading
    // the conversation from chat history surfaces the failure.
    expect(mockSaveAssistantMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "v2-reactive",
        messageId: "assistant-reactive",
        content: "",
        metadata: expect.objectContaining({
          finishReason: "error",
          error: expect.stringContaining("context too large"),
        }),
      })
    );
  });
});
