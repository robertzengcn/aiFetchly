import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetConversationDeletionFenceForTesting,
  fenceConversations,
  isConversationFenced,
} from "@/service/ConversationDeletionFence";
import {
  AIChatTurnQueueError,
  AIChatTurnQueueService,
  type AIChatTurnQueueServiceDeps,
} from "@/service/AIChatTurnQueueService";
import { PENDING_ERROR_CODES, userSafeError } from "@/service/AIChatErrorMapper";

/**
 * Sidebar project actions TODO-05 — the project-deletion fence.
 *
 * The delete handler fences EVERY member before its busy preflight. Run
 * admission (the durable queue submit — the single dispatch authority for
 * ordinary sends) refuses a fenced conversation, so a member that passed the
 * preflight cannot become active before its turn in the delete loop.
 */

describe("ConversationDeletionFence", () => {
  beforeEach(() => {
    _resetConversationDeletionFenceForTesting();
  });

  afterEach(() => {
    _resetConversationDeletionFenceForTesting();
  });

  it("fences every member and releases exactly those on the returned function", () => {
    const release = fenceConversations(["v2-a", "v2-b"]);
    expect(isConversationFenced("v2-a")).toBe(true);
    expect(isConversationFenced("v2-b")).toBe(true);
    expect(isConversationFenced("v2-c")).toBe(false);

    release();
    expect(isConversationFenced("v2-a")).toBe(false);
    expect(isConversationFenced("v2-b")).toBe(false);
  });

  it("reference-counts overlapping fences so one release never unfences the other", () => {
    const releaseFirst = fenceConversations(["v2-a"]);
    const releaseSecond = fenceConversations(["v2-a"]);
    releaseFirst();
    expect(isConversationFenced("v2-a")).toBe(true);
    releaseSecond();
    expect(isConversationFenced("v2-a")).toBe(false);
  });

  it("survives a double release without fencing anything", () => {
    const release = fenceConversations(["v2-a"]);
    release();
    release();
    expect(isConversationFenced("v2-a")).toBe(false);
  });
});

describe("queue admission refuses a fenced conversation (TODO-05)", () => {
  beforeEach(() => {
    _resetConversationDeletionFenceForTesting();
  });

  afterEach(() => {
    _resetConversationDeletionFenceForTesting();
  });

  function makeService(): {
    service: AIChatTurnQueueService;
    createPendingMessage: ReturnType<typeof vi.fn>;
  } {
    const createPendingMessage = vi.fn();
    const deps = {
      isQueueEnabled: (): boolean => true,
      isAiEnabled: (): boolean => true,
      engine: { getConversationRuntimeStatus: (): string => "idle" },
      pendingModule: {
        listViews: async (): Promise<never[]> => [],
        createPendingMessage,
      },
    } as unknown as AIChatTurnQueueServiceDeps;
    return { service: new AIChatTurnQueueService(deps), createPendingMessage };
  }

  it("throws CONVERSATION_DELETE_IN_PROGRESS before any pending row is created", async () => {
    const { service, createPendingMessage } = makeService();
    const release = fenceConversations(["v2-a"]);
    try {
      await expect(
        service.submit({
          clientRequestId: "req-12345678",
          request: { conversationId: "v2-a", message: "hello" } as never,
        })
      ).rejects.toMatchObject({
        name: "AIChatTurnQueueError",
        code: "CONVERSATION_DELETE_IN_PROGRESS",
      });
      expect(createPendingMessage).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("admits the same conversation again once the deletion released it", async () => {
    const { service } = makeService();
    const release = fenceConversations(["v2-a"]);
    release();
    // The fence is gone: admission proceeds past it (the stub deps end the
    // journey with an unrelated failure, never the fence code).
    const failure = await service
      .submit({
        clientRequestId: "req-12345678",
        request: { conversationId: "v2-a", message: "hello" } as never,
      })
      .catch((err: unknown) => err as AIChatTurnQueueError);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as AIChatTurnQueueError).code).not.toBe(
      "CONVERSATION_DELETE_IN_PROGRESS"
    );
  });

  it("surfaces the refusal with a stable, bounded code the renderer can localize", () => {
    const err = new AIChatTurnQueueError(
      "CONVERSATION_DELETE_IN_PROGRESS",
      "This conversation is being deleted. Choose another conversation."
    );
    expect(PENDING_ERROR_CODES.has(err.code)).toBe(true);
    expect(userSafeError(err)).toBe(
      "[CONVERSATION_DELETE_IN_PROGRESS] This conversation is being deleted. Choose another conversation."
    );
  });
});
