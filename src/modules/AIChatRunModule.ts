import { reserveConversationWrite } from "@/service/ConversationDeletionFence";
import { BaseModule } from "@/modules/baseModule";
import { AIChatRunModel } from "@/model/AIChatRun.model";
import { AIChatRunEntity } from "@/entity/AIChatRun.entity";
import type { ChatRunOwner, ChatRunStatus } from "@/entityTypes/aiChatWorkspaceTypes";

/**
 * Run-transition and reconciliation business rules over the durable run
 * envelope (technical-design §9, §19.4). IPC handlers and services call this
 * module; they never touch repositories directly.
 */
export class AIChatRunModule extends BaseModule {
  private getModel(): AIChatRunModel {
    return new AIChatRunModel(this.dbpath);
  }

  async createRun(input: {
    conversationId: string;
    owner: ChatRunOwner;
    sourceId?: string | null;
    resourceClass?: "general" | "browser" | "cpu" | "artifact_batch";
  }): Promise<AIChatRunEntity> {
    const release = reserveConversationWrite(input.conversationId);
    if (!release) throw new Error("This conversation is being deleted.");
    try {
      await this.ensureConnection();
      return await this.getModel().createRun(input);
    } finally {
      release();
    }
  }

  async getByRunId(runId: string): Promise<AIChatRunEntity | null> {
    await this.ensureConnection();
    return this.getModel().getByRunId(runId);
  }

  /** T1 (AD-003): interactive run envelope lookup by pending source id. */
  async findBySourceId(
    owner: string,
    sourceId: string
  ): Promise<AIChatRunEntity | null> {
    await this.ensureConnection();
    return this.getModel().findBySourceId(owner, sourceId);
  }

  async listByConversation(
    conversationId: string,
    limit?: number
  ): Promise<AIChatRunEntity[]> {
    await this.ensureConnection();
    return this.getModel().listByConversation(conversationId, limit);
  }

  /**
   * Every NON-TERMINAL run envelope for the given conversations (status
   * predicate in SQL). The authoritative "is anything still writing" input
   * for delete protection — a bounded newest-N window can miss an active
   * envelope that sits behind terminal history (sidebar actions TODO-05).
   */
  async listActiveByConversationIds(
    conversationIds: string[]
  ): Promise<AIChatRunEntity[]> {
    await this.ensureConnection();
    return this.getModel().listActiveByConversationIds(conversationIds);
  }

  /** Transition rules per the §9.1 state machine. Throws on violations. */
  async transition(
    runId: string,
    next: ChatRunStatus,
    patch?: {
      assistantMessageId?: string;
      errorCode?: string | null;
      errorSummary?: string | null;
    }
  ): Promise<AIChatRunEntity> {
    await this.ensureConnection();
    const EXPECTED: Record<ChatRunStatus, readonly ChatRunStatus[]> = {
      // Stage A §3.5 (generator-streaming PRD design §9): a claimed resume
      // re-enters through queued before its new running segment.
      queued: ["queued", "awaiting_permission", "awaiting_user"],
      running: ["queued", "awaiting_permission", "awaiting_user"],
      awaiting_permission: ["queued", "running"],
      awaiting_user: ["queued", "running"],
      completed: ["queued", "running", "awaiting_permission", "awaiting_user"],
      failed: ["queued", "running", "awaiting_permission", "awaiting_user"],
      cancelled: ["queued", "running", "awaiting_permission", "awaiting_user"],
      interrupted: [
        "queued",
        "running",
        "awaiting_permission",
        "awaiting_user",
      ],
    };
    return this.getModel().transition(
      runId,
      next,
      EXPECTED[next],
      patch
    );
  }

  /**
   * Startup reconciliation (§19.4): every non-terminal run without an
   * explicitly supported durable resume protocol is marked `interrupted`.
   *
   * Runs queued after this process started are SKIPPED — they may be live
   * in-process work (e.g. a scheduled loop mid-execution whose owner adapter
   * holds a non-terminal envelope); marking them interrupted would block
   * their real terminal transition via terminal-immutability and permanently
   * misreport the outcome.
   */
  async reconcileInterruptedRuns(reason: string): Promise<number> {
    await this.ensureConnection();
    const model = this.getModel();
    const active = await model.listAllActive();
    // process.uptime() is seconds since process start.
    const processStartMs = Date.now() - process.uptime() * 1000;
    let count = 0;
    for (const run of active) {
      if (run.queuedAt && run.queuedAt.getTime() > processStartMs) {
        continue; // live in this process — not abandoned
      }
      const updated = await model.markInterrupted(run.runId, reason);
      if (updated && updated.status === "interrupted") count += 1;
    }
    return count;
  }
}
