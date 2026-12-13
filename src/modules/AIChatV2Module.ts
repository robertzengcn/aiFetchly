import { BaseModule } from "@/modules/baseModule";
import { log } from "@/modules/Logger";
import { AIChatModule } from "@/modules/AIChatModule";
import { AIChatSessionMemoryModule } from "@/modules/AIChatSessionMemoryModule";
import { AIChatCompactModule } from "@/modules/AIChatCompactModule";
import { AIArtifactModule } from "@/modules/AIArtifactModule";
import { PluginFileArtifactModule } from "@/modules/PluginFileArtifactModule";
import { AIChatMessageEntity } from "@/entity/AIChatMessage.entity";
import { MessageType } from "@/entityTypes/commonType";
import { Token } from "@/modules/token";
import { USER_AI_AUTO_PLAN } from "@/config/usersetting";
import { buildAutoPlanPromptSection } from "@/service/ChatModePromptSection";
import { AIChatArchiveAppendCoupler } from "@/service/AIChatArchiveAppendCoupler";
import { AIChatArchiveStateModel } from "@/model/AIChatArchiveState.model";
import { AIChatCompactionModule } from "@/modules/AIChatCompactionModule";
import { ToolResultModule } from "@/modules/ToolResultModule";
import { AIChatTaintModule } from "@/modules/AIChatTaintModule";
import { RecoverableHistoryError } from "@/entityTypes/aiChatArchiveTypes";
import type {
  ChatV2ConversationSummary,
  ChatV2MessageMetadata,
} from "@/entityTypes/aiChatV2Types";
import type {
  AIChatPlanQuestionView,
  AIChatPlanStateView,
} from "@/entityTypes/aiChatPlanTypes";

const V2_CONVERSATION_PREFIX = "v2-";
const V2_DEFAULT_SYSTEM_PROMPT =
  "You are aiFetchly's built-in helpful assistant.";

function uuid(): string {
  // Crypto.randomUUID is available in Electron (Node 16+ / Chromium).
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Defensively parse the JSON `metadata` column into a record. Returns null for
 * absent/corrupt/non-object payloads instead of throwing.
 */
function parseMetadataRecord(
  raw: string | undefined
): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export class AIChatV2Module extends BaseModule {
  private chatModule: AIChatModule;
  private sessionMemoryModule: AIChatSessionMemoryModule;
  private compactModule: AIChatCompactModule;
  private archiveCoupler: AIChatArchiveAppendCoupler;

  constructor() {
    super();
    this.chatModule = new AIChatModule();
    this.sessionMemoryModule = new AIChatSessionMemoryModule();
    this.compactModule = new AIChatCompactModule();
    this.archiveCoupler = new AIChatArchiveAppendCoupler();
  }

  /**
   * Archive index coupling after a v2 message is appended (technical-design
   * §5.1 line 149). Awaited so post-turn compaction sees a live archive row
   * (including a re-archive after clear) before it claims a run. The coupler
   * is flag-gated and never throws; the index backfill itself stays
   * fire-and-forget inside coupleAppend. Must run AFTER the source row is
   * committed so the backfill read sees it.
   */
  private async coupleArchiveAppend(conversationId: string): Promise<void> {
    try {
      await this.archiveCoupler.coupleAppend(conversationId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[ai-chat-v2] archive append coupling failed: ${msg}`);
    }
  }

  /** Create (or reuse) a v2 conversation id. */
  createConversationIfNeeded(existingId?: string): string {
    if (existingId && existingId.startsWith(V2_CONVERSATION_PREFIX)) {
      return existingId;
    }
    return `${V2_CONVERSATION_PREFIX}${uuid()}`;
  }

  async saveUserMessage(params: {
    conversationId: string;
    content: string;
    messageId?: string;
    timestamp?: Date;
    metadata?: ChatV2MessageMetadata;
    turnId?: string;
  }): Promise<AIChatMessageEntity> {
    const saved = await this.chatModule.saveMessage({
      messageId: params.messageId ?? `user-${uuid()}`,
      conversationId: params.conversationId,
      role: "user",
      content: params.content,
      timestamp: params.timestamp,
      metadata: {
        source: "chat-v2",
        ...(params.metadata ?? {}),
        ...(params.turnId ? { turnId: params.turnId } : {}),
      } as ChatV2MessageMetadata,
      messageType: MessageType.MESSAGE,
    });
    await this.coupleArchiveAppend(params.conversationId);
    return saved;
  }

  /**
   * Idempotent user-message insert for scheduled-loop turns. Requires an
   * explicit messageId (the stable scheduled id); reuses an existing row
   * without mutation on retry (technical-design §14.2).
   */
  async saveUserMessageIfAbsent(params: {
    conversationId: string;
    content: string;
    messageId: string;
    timestamp?: Date;
    metadata?: ChatV2MessageMetadata;
    turnId?: string;
  }): Promise<AIChatMessageEntity> {
    const saved = await this.chatModule.saveMessageIfAbsent({
      messageId: params.messageId,
      conversationId: params.conversationId,
      role: "user",
      content: params.content,
      timestamp: params.timestamp,
      metadata: {
        source: "chat-v2",
        ...(params.metadata ?? {}),
        ...(params.turnId ? { turnId: params.turnId } : {}),
      } as ChatV2MessageMetadata,
      messageType: MessageType.MESSAGE,
    });
    await this.coupleArchiveAppend(params.conversationId);
    return saved;
  }

  /**
   * r3 G01: stamp durable turn identity onto an ALREADY-persisted user row
   * (queue promotion happens before the engine assigns the turn). Merges
   * turnId/sourceProviderVersion into the row's JSON metadata without
   * touching content — a failed stamp only degrades association to role
   * order, never the message itself.
   */
  async stampUserMessageTurnIdentity(
    messageId: string,
    turnId: string,
    sourceProviderVersion: number
  ): Promise<void> {
    if (!messageId) return;
    await this.ensureConnection();
    await this.chatModule.stampUserMessageTurnIdentity(
      messageId,
      turnId,
      sourceProviderVersion
    );
  }

  async saveAssistantMessage(params: {
    conversationId: string;
    content: string;
    messageId?: string;
    model?: string;
    tokensUsed?: number;
    metadata?: ChatV2MessageMetadata;
    timestamp?: Date;
    turnId?: string;
  }): Promise<AIChatMessageEntity> {
    const meta: ChatV2MessageMetadata = {
      source: "chat-v2",
      ...(params.metadata ?? {}),
      ...(params.turnId ? { turnId: params.turnId } : {}),
    };
    const saved = await this.chatModule.saveMessage({
      messageId: params.messageId ?? `assistant-${uuid()}`,
      conversationId: params.conversationId,
      role: "assistant",
      content: params.content,
      model: params.model,
      tokensUsed: params.tokensUsed,
      timestamp: params.timestamp,
      metadata: meta,
      messageType: MessageType.MESSAGE,
    });
    await this.coupleArchiveAppend(params.conversationId);
    return saved;
  }

  async saveToolCallMessage(params: {
    conversationId: string;
    assistantMessageId: string;
    toolCallId: string;
    toolName: string;
    toolArguments: Record<string, unknown>;
    timestamp?: Date;
    model?: string;
    tokensUsed?: number;
    turnId?: string;
  }): Promise<AIChatMessageEntity> {
    const metadata: ChatV2MessageMetadata = {
      source: "chat-v2",
      toolCallId: params.toolCallId,
      toolName: params.toolName,
      toolArguments: params.toolArguments,
      ...(params.turnId ? { turnId: params.turnId } : {}),
    };
    const saved = await this.chatModule.saveMessage({
      messageId: `tool-call-${params.toolCallId}`,
      conversationId: params.conversationId,
      role: "assistant",
      content: "",
      timestamp: params.timestamp,
      model: params.model,
      tokensUsed: params.tokensUsed,
      metadata,
      messageType: MessageType.TOOL_CALL,
    });
    await this.coupleArchiveAppend(params.conversationId);
    return saved;
  }

  async saveToolResultMessage(params: {
    conversationId: string;
    assistantMessageId: string;
    toolCallId: string;
    toolName: string;
    content: string;
    toolResult: Record<string, unknown>;
    replacesPermissionPromptForToolId?: string;
    timestamp?: Date;
    turnId?: string;
  }): Promise<AIChatMessageEntity> {
    const toolResult = params.toolResult;
    // The caller may pass EITHER a legacy full result OR the bounded UI
    // projection of a saved result (technical design §10.1). Metadata must
    // never become a second copy of the payload, so a receipt is detected and
    // stored as descriptors only; the receipt text already lives in `content`.
    const isSavedResultReceipt =
      typeof toolResult.toolOutputRefs !== "undefined" ||
      typeof toolResult.toolOutputPreservation !== "undefined";
    const metadataToolResult = isSavedResultReceipt
      ? {
          operationStatus: toolResult.operationStatus,
          toolOutputRefs: toolResult.toolOutputRefs,
          toolOutputPreservation: toolResult.toolOutputPreservation,
          toolOutputPreview: toolResult.toolOutputPreview,
          previewComplete: toolResult.previewComplete,
          storageErrorCode: toolResult.storageErrorCode,
        }
      : toolResult;
    const metadata: ChatV2MessageMetadata = {
      source: "chat-v2",
      toolCallId: params.toolCallId,
      toolName: params.toolName,
      toolResult: metadataToolResult,
      toolResultStatus:
        toolResult.success === false
          ? ("error" as const)
          : ("success" as const),
      toolResultSummary:
        typeof toolResult.summary === "string"
          ? toolResult.summary
          : // Steering-skipped tools carry a stable reason code instead of
          // a summary — surface it so receipts explain the skip.
          typeof toolResult.reason === "string"
          ? toolResult.reason
          : undefined,
      success: toolResult.success !== false,
      executionTimeMs:
        typeof toolResult.executionTimeMs === "number"
          ? toolResult.executionTimeMs
          : undefined,
      summary:
        typeof toolResult.summary === "string" ? toolResult.summary : undefined,
      error:
        typeof toolResult.error === "string" ? toolResult.error : undefined,
      ...(params.turnId ? { turnId: params.turnId } : {}),
    };
    // UCS-21/08/14: hoist the untrusted-content trust markers to TOP-LEVEL
    // metadata so the renderer's tool-result card can render the injection
    // badge, the high-taint banner, the provenance approval card and the
    // "View page content" link without unwrapping toolResult.
    if (!isSavedResultReceipt) {
      if (toolResult.envelope && typeof toolResult.envelope === "object") {
        metadata.envelope =
          toolResult.envelope as ChatV2MessageMetadata["envelope"];
      }
      if (typeof toolResult.viewer_output_id === "string") {
        metadata.viewer_output_id = toolResult.viewer_output_id;
      }
      if (toolResult.oneShotOnly === true) {
        metadata.oneShotOnly = true;
      }
      if (
        toolResult.taintProvenance &&
        typeof toolResult.taintProvenance === "object"
      ) {
        metadata.taintProvenance =
          toolResult.taintProvenance as ChatV2MessageMetadata["taintProvenance"];
      }
    }
    const saved = await this.chatModule.saveMessage({
      messageId: `tool-result-${
        params.replacesPermissionPromptForToolId ?? params.toolCallId
      }`,
      conversationId: params.conversationId,
      role: "assistant",
      content: params.content,
      timestamp: params.timestamp,
      metadata,
      messageType: MessageType.TOOL_RESULT,
    });
    await this.coupleArchiveAppend(params.conversationId);
    return saved;
  }

  /** Delegate: merge patch keys into an existing message's metadata. */
  async mergeMessageMetadata(
    messageId: string,
    patch: Record<string, unknown>
  ): Promise<void> {
    await this.chatModule.mergeMessageMetadata(messageId, patch);
  }

  /**
   * Persist ONE durable plan-lifecycle display row (PRD §12.4: the plan
   * decision card, question flow and receipts are pure projections of the
   * transcript; streams alone would lose them on every renderer re-seed
   * because the workspace selection handshake replaces the live buffer with
   * the durable snapshot).
   *
   * The row carries the SAME metadata shape the workspace stream presenter
   * uses for live rows (`planEventType` / `planId` / `questionView` /
   * `planStateView`, plus `source: "chat-v2"`), so seeded history rows and
   * live rows classify identically in `selectPlanPresentation` and
   * `isAwaitingDecisionRow` — one contract, two producers.
   *
   * Idempotent by construction: the messageId is derived from the plan id +
   * version + event type, so a replayed transition (restart, retry, loop
   * re-emission) upserts the SAME row instead of duplicating it — matching
   * tools' single-receipt contract.
   */
  async savePlanEventMessage(params: {
    conversationId: string;
    /** Loop/IPC transition that produced the row. Raw plan_state carries no planEventType. */
    eventType:
      | "plan_state"
      | "ask_user_question"
      | "plan_submitted"
      | "plan_approved"
      | "plan_rejected"
      | "plan_changes_requested"
      | "plan_blocked_tool";
    /** Authoritative plan view persisted into the row's metadata. */
    planState: AIChatPlanStateView;
    /** ask_user_question rows additionally carry the pending question view. */
    question?: AIChatPlanQuestionView;
    timestamp?: Date;
  }): Promise<void> {
    const planId = params.planState?.planId;
    const conversationId = params.conversationId;
    if (!planId || !conversationId.startsWith(V2_CONVERSATION_PREFIX)) {
      return;
    }
    const version = params.planState.currentVersion ?? 0;
    const planEventType =
      params.eventType === "plan_state" ? undefined : params.eventType;
    const metadata: ChatV2MessageMetadata = {
      source: "chat-v2",
      ...(planEventType ? { planEventType } : {}),
      planId,
      ...(params.question ? { questionView: params.question } : {}),
      planStateView: params.planState,
    };
    const messageId = `plan-event-${planId}-v${version}-${params.eventType}`;
    await this.chatModule.saveMessage({
      messageId,
      conversationId,
      role: "assistant",
      content: "",
      timestamp: params.timestamp,
      metadata,
      messageType: MessageType.MESSAGE,
    });
    await this.coupleArchiveAppend(conversationId);
  }

  async getConversationMessages(
    conversationId: string,
    limit?: number,
    offset?: number
  ): Promise<AIChatMessageEntity[]> {
    return this.chatModule.getConversationMessages(
      conversationId,
      limit,
      offset
    );
  }

  /**
   * Resolve a v2 assistant message by composite (conversation, messageId).
   * Guards: conversation must be v2-scoped, role assistant, messageType
   * MESSAGE, and metadata must carry source "chat-v2". Returns null otherwise;
   * never touches the filesystem.
   */
  async getGeneratedImageSourceMessage(
    conversationId: string,
    messageId: string
  ): Promise<AIChatMessageEntity | null> {
    if (!conversationId.startsWith(V2_CONVERSATION_PREFIX)) {
      return null;
    }
    const message = await this.chatModule.getMessageByConversationAndMessageId(
      conversationId,
      messageId
    );
    if (!message || message.role !== "assistant") {
      return null;
    }
    if (message.messageType !== MessageType.MESSAGE) {
      return null;
    }
    const metadata = parseMetadataRecord(message.metadata);
    if (!metadata || metadata.source !== "chat-v2") {
      return null;
    }
    return message;
  }

  /** Bounded existence check after (timestamp, rowId) — no full load. */
  async hasMessagesAfter(
    conversationId: string,
    afterTimestamp: Date,
    afterRowId = 0
  ): Promise<boolean> {
    return this.chatModule.hasMessagesAfter(
      conversationId,
      afterTimestamp,
      afterRowId
    );
  }

  /** Bounded delta read after (timestamp, rowId), capped at `limit` rows. */
  async getMessagesAfter(
    conversationId: string,
    afterTimestamp: Date,
    afterRowId: number,
    limit: number
  ): Promise<AIChatMessageEntity[]> {
    return this.chatModule.getMessagesAfter(
      conversationId,
      afterTimestamp,
      afterRowId,
      limit
    );
  }

  /** Scoped boundary-row lookup — never crosses conversations. */
  async findBoundaryInConversation(
    conversationId: string,
    messageId: string
  ): Promise<AIChatMessageEntity | null> {
    return this.chatModule.findBoundaryInConversation(
      conversationId,
      messageId
    );
  }

  /** Bounded recent-message read (newest `limit`, chronological). */
  async getRecentMessages(
    conversationId: string,
    limit: number
  ): Promise<AIChatMessageEntity[]> {
    return this.chatModule.getRecentMessages(conversationId, limit);
  }

  async clearConversation(conversationId: string): Promise<number> {
    // Fence first (P1-4, §11.6/AC-13): tombstone + invalidate the compaction
    // epoch BEFORE deleting sources so an in-flight summarize cannot recreate
    // derived records after the messages are gone. Fencing is mandatory, not
    // best-effort (invariant 9): if the fence fails the clear aborts so a
    // failed fence + successful delete cannot reopen the resurrection window.
    // Tombstone gets one retry; invalidate aborts on first failure.
    try {
      try {
        await new AIChatArchiveStateModel(this.dbpath).tombstone(
          conversationId
        );
      } catch {
        await new AIChatArchiveStateModel(this.dbpath).tombstone(
          conversationId
        );
      }
    } catch (err) {
      console.error(
        "[ai-chat-v2] clearConversation: archive tombstone failed, aborting clear:",
        err
      );
      throw new RecoverableHistoryError(
        "COMPACTION_CONTEXT_REJECTED",
        `clear aborted: archive tombstone failed for ${conversationId}`
      );
    }
    try {
      await new AIChatCompactionModule().invalidateConversation(conversationId);
    } catch (err) {
      console.error(
        "[ai-chat-v2] clearConversation: compaction invalidate failed, aborting clear:",
        err
      );
      throw new RecoverableHistoryError(
        "COMPACTION_CONTEXT_REJECTED",
        `clear aborted: compaction invalidate failed for ${conversationId}`
      );
    }
    // Fence PRESERVED OUTPUTS too (AC-14/§11.6). Deleting the messages is not
    // enough: the output scope keeps its epoch, so every previously captured
    // artifact would stay authorized and readable after a clear. Invalidating
    // the scope rotates the epoch, marks the rows `deleting`, and revokes their
    // grants, so an in-flight writer cannot publish and a cleared conversation
    // cannot be retrieved.
    //
    // This runs BEFORE the messages are deleted, and like the fences above it
    // aborts the clear on failure: a failed fence plus a successful delete would
    // silently reopen the resurrection window.
    try {
      await new ToolResultModule().invalidateScope(
        "default",
        conversationId
      );
    } catch (err) {
      console.error(
        "[ai-chat-v2] clearConversation: tool output scope invalidate failed, aborting clear:",
        err
      );
      throw new RecoverableHistoryError(
        "COMPACTION_CONTEXT_REJECTED",
        `clear aborted: tool output scope invalidate failed for ${conversationId}`
      );
    }
    const deleted = await this.chatModule.clearConversation(conversationId);
    try {
      await this.sessionMemoryModule.deleteByConversation(conversationId);
    } catch (err) {
      log.error(
        "[ai-chat-v2] clearConversation: session memory clear failed:",
        err
      );
    }
    try {
      await this.compactModule.deleteByConversation(conversationId);
    } catch (err) {
      log.error("[ai-chat-v2] clearConversation: compact clear failed:", err);
    }
    try {
      await new AIArtifactModule().deleteByConversation(conversationId);
    } catch (err) {
      log.error("[ai-chat-v2] clearConversation: artifact clear failed:", err);
    }
    // B12: plugin-owned file artifacts are conversation-scoped too — the
    // confirmed deletion removes them (Module-mediated, best-effort).
    try {
      await new PluginFileArtifactModule().removeForConversation(
        conversationId
      );
    } catch (err) {
      log.error(
        "[ai-chat-v2] clearConversation: plugin artifact clear failed:",
        err
      );
    }
    // UCS-11: the taint ledger and its audit rows are deleted with the
    // conversation. Best-effort like the other conversation-scoped cleanups.
    try {
      await new AIChatTaintModule().deleteForConversation(conversationId);
    } catch (err) {
      log.error("[ai-chat-v2] clearConversation: taint ledger clear failed:", err);
    }
    return deleted;
  }

  async clearAllV2History(): Promise<number> {
    // Scope clear to v2-tagged rows by deleting each v2 conversation.
    const summaries = await this.getConversations();
    let total = 0;
    for (const s of summaries) {
      // Same fence as `clearConversation`: a bulk clear must invalidate the
      // preserved-output epoch too, or every captured artifact of every cleared
      // conversation stays readable.
      try {
        await new ToolResultModule().invalidateScope("default", s.conversationId);
      } catch (err) {
        console.error(
          "[ai-chat-v2] clearAllV2History: tool output scope invalidate failed:",
          err
        );
      }
      total += await this.chatModule.clearConversation(s.conversationId);
      // UCS-11/U14: the taint ledger + audit rows follow every bulk delete
      // too (single-conversation clear already handles its own).
      try {
        await new AIChatTaintModule().deleteForConversation(s.conversationId);
      } catch (err) {
        log.error(
          "[ai-chat-v2] clearAllV2History: taint ledger clear failed:",
          err
        );
      }
      // Remove generated artifacts scoped to this v2 conversation.
      try {
        await new AIArtifactModule().deleteByConversation(s.conversationId);
      } catch (err) {
        log.error(
          "[ai-chat-v2] clearAllV2History: artifact clear failed:",
          err
        );
      }
      // B12: plugin-owned file artifacts follow the conversation delete.
      try {
        await new PluginFileArtifactModule().removeForConversation(
          s.conversationId
        );
      } catch (err) {
        log.error(
          "[ai-chat-v2] clearAllV2History: plugin artifact clear failed:",
          err
        );
      }
    }
    try {
      await this.sessionMemoryModule.deleteAllV2();
    } catch (err) {
      log.error(
        "[ai-chat-v2] clearAllV2History: session memory clearAll failed:",
        err
      );
    }
    try {
      await this.compactModule.deleteAllV2();
    } catch (err) {
      log.error(
        "[ai-chat-v2] clearAllV2History: compact clearAll failed:",
        err
      );
    }
    return total;
  }

  /** List v2 conversations only (filtered by v2- prefix). */
  async getConversations(
    searchQuery?: string
  ): Promise<ChatV2ConversationSummary[]> {
    const all =
      searchQuery && searchQuery.trim().length > 0
        ? await this.chatModule.searchConversationsWithMetadata(
            searchQuery.trim()
          )
        : await this.chatModule.getConversationsWithMetadata();
    const summaries: ChatV2ConversationSummary[] = [];
    for (const conv of all) {
      // The v2- prefix is the authoritative identifier — only
      // createConversationIfNeeded() in this module generates it, so no
      // per-conversation metadata probe is needed (eliminates an N+1 query).
      if (!conv.conversationId.startsWith(V2_CONVERSATION_PREFIX)) {
        continue;
      }
      summaries.push({
        conversationId: conv.conversationId,
        title: conv.lastMessage.slice(0, 60) || "New conversation",
        lastMessage: conv.lastMessage,
        lastMessageTimestamp: conv.lastMessageTimestamp.toISOString(),
        messageCount: conv.messageCount,
        createdAt: conv.createdAt.toISOString(),
      });
    }
    summaries.sort((a, b) =>
      b.lastMessageTimestamp.localeCompare(a.lastMessageTimestamp)
    );
    return summaries;
  }

  /** Derive the default system prompt for new conversations. */
  getDefaultSystemPrompt(): string {
    const token = new Token();
    const autoPlanEnabled = token.getValue(USER_AI_AUTO_PLAN) !== "false";
    if (!autoPlanEnabled) {
      return V2_DEFAULT_SYSTEM_PROMPT;
    }
    const section = buildAutoPlanPromptSection();
    return `${V2_DEFAULT_SYSTEM_PROMPT}\n\n${section}`;
  }
}
