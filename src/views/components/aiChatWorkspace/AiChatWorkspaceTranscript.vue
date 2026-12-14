<template>
  <!--
    Workspace transcript (FR-042..050, FR-052, FR-055, FR-056, FR-062):
    Projects the selected conversation's messages through the workspace
    execution-group and plan-presentation projections instead of rendering
    each message as a standalone legacy card. One evolving row per tool-call
    identity; plan decisions are lifecycle-specific; no generic Tool Call/
    Tool Result cards; no nested plan-document scroller; no duplicate
    plan-status surfaces.
  -->
  <!-- Wrapper is the positioning ancestor for the floating scroll-to-bottom
       button (sibling of the scroller, NOT a child — an absolute element
       inside an overflow:auto container scrolls away with the content). -->
  <div class="workspace-transcript__wrapper">
    <div
      ref="scroller"
      class="workspace-transcript"
      data-testid="workspace-transcript"
      @scroll="onScroll"
    >
      <template v-for="item in projectedItems" :key="item.key">
        <!-- User messages render normally. data-message-id anchors history
             navigation (FR-HIS-001 scroll-to-source). -->
        <AiChatV2Message
          v-if="item.kind === 'user-message'"
          :message="item.message"
          :show-reasoning="false"
          :data-message-id="item.message.id"
          @use-generated-image="(ref) => emit('use-generated-image', ref)"
          @edit-generated-image="(ref) => emit('edit-generated-image', ref)"
          @save-generated-image="(ref) => emit('save-generated-image', ref)"
          @save-all-generated-images="
            (refs) => emit('save-all-generated-images', refs)
          "
          @stop-batch="emit('stop-batch')"
          @retry-generated-image-batch="(p) => emit('retry-generated-image-batch', p)"
        />

        <!-- Assistant messages render normally (content + reasoning). -->
        <AiChatV2Message
          v-else-if="item.kind === 'assistant-message'"
          :message="item.message"
          :status="streamStatusForMessage(item.message)"
          :show-reasoning="showReasoning"
          :data-message-id="item.message.id"
          :reported="reportedMessageIds?.has(item.message.id) === true"
          @use-generated-image="(ref) => emit('use-generated-image', ref)"
          @edit-generated-image="(ref) => emit('edit-generated-image', ref)"
          @save-generated-image="(ref) => emit('save-generated-image', ref)"
          @save-all-generated-images="
            (refs) => emit('save-all-generated-images', refs)
          "
          @stop-batch="emit('stop-batch')"
          @retry-generated-image-batch="(p) => emit('retry-generated-image-batch', p)"
          @report="(d) => emit('report', d)"
        />

        <!-- Execution groups: one compact section per assistant response. -->
        <AiChatExecutionGroup
          v-else-if="item.kind === 'execution-group'"
          :group="item.group"
          @reopen-artifact="emit('reopen-artifact', $event)"
          @use-generated-image="(ref) => emit('use-generated-image', ref)"
          @open-tool-detail="openToolDetail"
        />

        <!-- Legacy unpaired tool rows: compact receipts. -->
        <AiChatExecutionRow
          v-else-if="item.kind === 'legacy-receipt'"
          :execution="item.execution"
        />

        <!-- Permission prompt (FR-047, design §15.5): interactive approval
             card for a gated tool parked mid-execution. -->
        <AiChatV2Message
          v-else-if="item.kind === 'permission-prompt'"
          :message="item.message"
          :show-reasoning="false"
          @grant-permission="
            (msg, payload) => emit('grant-permission', msg, payload)
          "
          @deny-permission="(msg) => emit('deny-permission', msg)"
          @stop-batch="emit('stop-batch')"
          @retry-generated-image-batch="(p) => emit('retry-generated-image-batch', p)"
        />

        <AiChatEmailReplyReviewCard
          v-else-if="item.kind === 'email-reply'"
          :draft-id="item.draftId"
        />

        <AiChatEmailForwardReviewCard
          v-else-if="item.kind === 'email-forward'"
          :draft-id="item.draftId"
          :revision-id="item.revisionId"
        />

        <!-- Outbound-email batch (§18): the review/approve/send card IS the
             authorization surface (AD-003) — interactive, never a collapsed
             execution receipt. -->
        <div
          v-else-if="item.kind === 'email-organization'"
          :key="item.key"
        >
          <EmailOrganizationOperationCard :operation-id="item.operationId" />
        </div>

        <!-- Outbound-email batch (§18): the review/approve/send card IS the
             authorization surface (AD-003) — interactive, never a collapsed
             execution receipt. -->
        <AiChatOutboundBatchReviewCard
          v-else-if="item.kind === 'outbound-batch'"
          :message="item.message"
        />

        <!-- Skill installation (FR-SKL-001): the shared install card with plan
             approval, dependencies, credentials, retry and cancel — mounted
             through AiChatV2Message so the exact SkillInstallCard branch
             (session identity + conversation binding) renders. -->
        <AiChatV2Message
          v-else-if="item.kind === 'skill-install'"
          :message="item.message"
          :show-reasoning="false"
          @stop-batch="emit('stop-batch')"
          @retry-generated-image-batch="(p) => emit('retry-generated-image-batch', p)"
        />

        <!-- Generated-image batch (T3/D2, FR-IMG-010..012): live progress,
             Stop (keeps completed outputs), and Retry-failed — mounted through
             AiChatV2Message so the exact batch-card branch renders with its
             events, never a collapsed execution receipt. -->
        <AiChatV2Message
          v-else-if="item.kind === 'batch-card'"
          :message="item.message"
          :show-reasoning="false"
          :status="streamStatusForMessage(item.message)"
          @grant-permission="
            (msg, payload) => emit('grant-permission', msg, payload)
          "
          @deny-permission="(msg) => emit('deny-permission', msg)"
          @stop-batch="emit('stop-batch')"
          @retry-generated-image-batch="(p) => emit('retry-generated-image-batch', p)"
        />

        <!-- Plan lifecycle surfaces: decision/receipt only, never the full doc. -->
        <AiChatPlanDecisionCard
          v-else-if="item.kind === 'plan-decision'"
          :plan="item.plan"
          :disabled="planDecisionInFlight"
          :error="planDecisionError"
          @approve="onPlanApprove"
          @request-changes="onPlanRequestChanges()"
          @review-full-plan="openActivity"
          @discard="emit('discard')"
        />
        <AiChatPlanReceipt
          v-else-if="item.kind === 'plan-receipt'"
          :plan="item.plan"
          @open-activity="openActivity"
        />

        <!-- Pinned plan question flow (FR-058: stays when inspector closed). -->
        <AiChatPlanQuestionFlow
          v-else-if="item.kind === 'plan-question'"
          :question="item.question"
          :submit-error="props.planSubmitError"
          @submit="onPlanAnswer"
        />
        <BrowserSignInHistoryCards
          v-if="signInAnchor(item) !== null"
          :conversation-id="signInAnchor(item)?.conversationId ?? ''"
          :after-message-id="signInAnchor(item)?.messageId ?? ''"
        />
      </template>
      <BrowserSignInHistoryCards
        trailing
        :conversation-id="transcriptConversationId"
      />
      <div
        v-if="isWorking"
        class="workspace-transcript__working"
        data-testid="workspace-transcript-working"
        role="status"
        :aria-label="t('aiChatV2.ai_working') || 'Working…'"
      >
        <v-progress-circular
          indeterminate
          size="14"
          width="2"
          color="primary"
          class="mr-2"
        />
        <span class="workspace-transcript__working-text">
          {{ t("aiChatV2.ai_working") || "Working…" }}
        </span>
      </div>
      <AiChatV2StreamStatus
        v-if="showTranscriptError"
        status="error"
        :error-message="errorMessage"
        data-testid="workspace-transcript-error"
      />
    </div>
    <v-btn
      v-if="showScrollButton"
      class="workspace-transcript__scroll-down"
      icon
      size="small"
      color="primary"
      data-testid="scroll-to-bottom"
      :title="t('aiChatV2.scroll_to_bottom') || 'Scroll to bottom'"
      :aria-label="t('aiChatV2.scroll_to_bottom') || 'Scroll to bottom'"
      @click="onScrollButtonClick"
    >
      <v-icon>mdi-chevron-down</v-icon>
    </v-btn>
    <!-- Shared tool-call detail popup: one instance for the whole
         transcript; opened by clicking a tool name in an execution row. -->
    <AiChatToolCallDetailDialog
      v-if="toolDetailCallId !== null"
      v-model="toolDetailOpen"
      :conversation-id="transcriptConversationId"
      :tool-call-id="toolDetailCallId"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type {
  ChatV2GeneratedImageReference,
  ChatV2MessageView,
} from "@/entityTypes/aiChatV2Types";
import AiChatV2Message from "@/views/components/aiChatV2/AiChatV2Message.vue";
import BrowserSignInHistoryCards from "@/views/components/aiChatV2/BrowserSignInHistoryCards.vue";
import AiChatV2StreamStatus from "@/views/components/aiChatV2/AiChatV2StreamStatus.vue";
import AiChatExecutionGroup from "@/views/components/aiChatWorkspace/AiChatExecutionGroup.vue";
import AiChatOutboundBatchReviewCard from "@/views/components/aiChatWorkspace/AiChatOutboundBatchReviewCard.vue";
import AiChatExecutionRow from "@/views/components/aiChatWorkspace/AiChatExecutionRow.vue";
import AiChatToolCallDetailDialog from "@/views/components/aiChatV2/AiChatToolCallDetailDialog.vue";
import AiChatPlanDecisionCard from "@/views/components/aiChatWorkspace/AiChatPlanDecisionCard.vue";
import AiChatPlanReceipt from "@/views/components/aiChatWorkspace/AiChatPlanReceipt.vue";
import AiChatPlanQuestionFlow from "@/views/components/aiChatWorkspace/AiChatPlanQuestionFlow.vue";
import {
  buildToolExecutionGroups,
  isBatchToolCard,
  isPlanModeUiToolName,
  isSkillInstallResult,
  type ToolExecutionGroupView,
  type ToolExecutionView,
} from "@/views/components/aiChatWorkspace/toolExecutionProjection";
import {
  selectPlanPresentation,
  isReceiptSurface,
  isPinnedSurface,
} from "@/views/components/aiChatWorkspace/planPresentationProjection";
import type {
  PlanPresentationView,
} from "@/views/components/aiChatWorkspace/planPresentationProjection";
import type { AIChatPlanQuestionView } from "@/entityTypes/aiChatPlanTypes";
import { MessageType } from "@/entityTypes/commonType";
import AiChatEmailReplyReviewCard from "./AiChatEmailReplyReviewCard.vue";
import { emailReplyDraftId } from "./emailReplyCardModel";
import AiChatEmailForwardReviewCard from "./AiChatEmailForwardReviewCard.vue";
import { emailForwardDraftRef } from "./emailForwardCardModel";
import { isOutboundBatchResultMessage } from "@/views/components/outboundEmail/outboundBatchCardModel";
import EmailOrganizationOperationCard from "@/views/components/emailOrganization/EmailOrganizationOperationCard.vue";
import type { ReportableOutputDescriptor } from "@/views/components/aiContentReport/reportableOutput";
import { localizeWorkspaceError } from "@/views/utils/workspaceErrorLocalization";
import { resolveToolDisplaySummary } from "@/utils/toolResultFormatting";

/** R12: extracts an organization operation id from a tool-result message. */
function organizationOperationIdFromMessage(message: ChatV2MessageView): string | null {
  if (message.messageType !== MessageType.TOOL_RESULT) return null;
  const toolName = String(message.metadata?.toolName || "");
  if (
    toolName !== "send_email_forward" &&
    toolName !== "move_email_to_trash" &&
    toolName !== "restore_email"
  ) {
    return null;
  }
  const payload = message.metadata?.toolResult as
    | { result?: { operationId?: unknown }; operationId?: unknown }
    | undefined;
  const operationId =
    payload?.result?.operationId ?? payload?.operationId ?? null;
  return typeof operationId === "string" && operationId.length >= 8
    ? operationId
    : null;
}


const props = defineProps<{
  messages: readonly ChatV2MessageView[];
  activeAssistantMessageId: string | null;
  streamStatus: "idle" | "streaming" | "cancelled" | "error";
  errorMessage?: string;
  /** Explicit remote working state (running turn, tool rounds, stream active). */
  isRemoteWorking?: boolean;
  showReasoning?: boolean;
  /** FR-059: submission error for the active plan-question flow. */
  planSubmitError?: string | null;
  /** FR-PLN-003: decision actions lock while their request is in flight. */
  planDecisionInFlight?: boolean;
  /** FR-PLN-005: safe retry error for a decision that did not take effect. */
  planDecisionError?: string | null;
  /**
   * FR-RPT-009: session-only reported output ids (parent-owned) so reportable
   * tiles stay visibly marked for the current renderer session.
   */
  reportedMessageIds?: ReadonlySet<string>;
}>();

const emit = defineEmits<{
  (e: "approve-plan"): void;
  (e: "request-plan-changes", feedback: string): void;
  (e: "submit-plan-answers", answers: unknown[]): void;
  (e: "open-activity"): void;
  /** FR-056: discard/reject from the decision card overflow. */
  (e: "discard"): void;
  /** FR-030: reopen a persisted artifact from the transcript. */
  (e: "reopen-artifact", artifactId: string): void;
  /** Permission card forwarded from AiChatV2Message (design §15.5). */
  (
    e: "grant-permission",
    message: ChatV2MessageView,
    payload: { persistent: boolean }
  ): void;
  (e: "deny-permission", message: ChatV2MessageView): void;
  /**
   * Generated-image reference actions forwarded from AiChatV2Message tiles
   * (Use as reference / Edit) so the composer tray can attach them.
   */
  (
    e: "use-generated-image",
    reference: ChatV2GeneratedImageReference
  ): void;
  (
    e: "edit-generated-image",
    reference: ChatV2GeneratedImageReference
  ): void;
  /** FR-RPT-001/002: per-output report action from a reportable tile. */
  (e: "report", descriptor: ReportableOutputDescriptor): void;
  /** FR-IMG-013: save one generated image to the trusted workspace. */
  (
    e: "save-generated-image",
    reference: ChatV2GeneratedImageReference
  ): void;
  /** Save every rendered image from one message in a single action. */
  (
    e: "save-all-generated-images",
    references: ChatV2GeneratedImageReference[]
  ): void;
  /** FR-IMG-012: stop a running generated-image batch. */
  (e: "stop-batch"): void;
  /** FR-IMG-011: retry only the eligible failed batch references. */
  (
    e: "retry-generated-image-batch",
    payload: {
      references: ChatV2GeneratedImageReference[];
      instruction: string;
    }
  ): void;
}>();

const isWorking = computed(
  () => props.isRemoteWorking ?? (props.streamStatus === "streaming")
);

type ProjectedItem =
  | { kind: "user-message"; key: string; message: ChatV2MessageView }
  | { kind: "assistant-message"; key: string; message: ChatV2MessageView }
  | { kind: "execution-group"; key: string; group: ToolExecutionGroupView }
  | { kind: "legacy-receipt"; key: string; execution: ToolExecutionView }
  | { kind: "plan-decision"; key: string; plan: PlanPresentationView }
  | { kind: "plan-receipt"; key: string; plan: PlanPresentationView }
  | { kind: "plan-question"; key: string; question: AIChatPlanQuestionView }
  | { kind: "permission-prompt"; key: string; message: ChatV2MessageView }
  | { kind: "email-reply"; key: string; draftId: number }
  | { kind: "email-forward"; key: string; draftId: number; revisionId?: number }
  | { kind: "outbound-batch"; key: string; message: ChatV2MessageView }
  | { kind: "email-organization"; key: string; operationId: string }
  | { kind: "skill-install"; key: string; message: ChatV2MessageView }
  | { kind: "batch-card"; key: string; message: ChatV2MessageView };

/**
 * Project the raw message list into the workspace transcript:
 * - User/assistant content messages render as before
 * - Tool calls+results are PAIRED into execution groups (FR-042..044)
 * - Unpaired legacy tool rows become compact receipts (FR-050)
 * - Plan metadata renders only as lifecycle-specific decision/receipt (FR-052)
 * - No generic Tool Call/Tool Result cards (FR-043)
 * - No nested plan-document scroller (FR-055)
 */
function isRenderableAssistantMessage(msg: ChatV2MessageView): boolean {
  if (
    msg.messageType !== ("message" as MessageType) ||
    msg.role !== "assistant" ||
    msg.metadata?.planEventType ||
    msg.metadata?.planStateView
  ) {
    return false;
  }
  const hasContent = Boolean(msg.content && msg.content.length > 0);
  const hasReasoning = Boolean(
    props.showReasoning &&
      msg.metadata?.reasoning?.content &&
      msg.metadata.reasoning.content.length > 0
  );
  const hasActionableMetadata = Boolean(
    msg.metadata?.error ||
      msg.metadata?.cancelled ||
      msg.metadata?.artifact ||
      msg.metadata?.toolResult ||
      msg.metadata?.toolCallId ||
      (Array.isArray(msg.metadata?.generatedImages) &&
        msg.metadata.generatedImages.length > 0) ||
      (Array.isArray(msg.metadata?.generatedImageReferences) &&
        msg.metadata.generatedImageReferences.length > 0) ||
      (Array.isArray(msg.metadata?.attachments) &&
        msg.metadata.attachments.length > 0) ||
      msg.metadata?.planStateView
  );
  return hasContent || hasReasoning || hasActionableMetadata;
}

const projectedItems = computed<ProjectedItem[]>(() => {
  const messages = props.messages;
  const result: ProjectedItem[] = [];

  // Build execution groups from all tool messages.
  const groups = buildToolExecutionGroups(messages);
  const groupByFirstMessageId = new Map<string, ToolExecutionGroupView>();
  const receiptKeys = new Set<string>();
  for (const group of groups) {
    // Find the message id of the first execution in this group to place it.
    const firstExec = group.executions[0];
    if (firstExec) {
      groupByFirstMessageId.set(firstExec.key, group);
    }
    for (const exec of group.executions) {
      receiptKeys.add(exec.key);
    }
  }

  const messageIndexById = new Map<string, number>();
  messages.forEach((m, idx) => {
    if (m.id && !messageIndexById.has(m.id)) {
      messageIndexById.set(m.id, idx);
    }
  });
  const emittedGroupKeys = new Set<string>();
  const deferredByAssistantId = new Map<string, ProjectedItem[]>();

  const toolCallIdsWithResults = new Set<string>();
  for (const m of messages) {
    if (
      m.messageType === ("tool_result" as MessageType) &&
      typeof m.metadata?.toolCallId === "string" &&
      m.metadata.toolCallId.trim().length > 0
    ) {
      toolCallIdsWithResults.add(m.metadata.toolCallId.trim());
    }
  }

  function projectInteractiveToolItem(
    targetMsg: ChatV2MessageView
  ): ProjectedItem | null {
    if (isPermissionPrompt(targetMsg)) {
      return {
        kind: "permission-prompt",
        key: `permission-${targetMsg.id}`,
        message: targetMsg,
      };
    }
    const replyId = emailReplyDraftId(targetMsg);
    if (replyId !== null) {
      return {
        kind: "email-reply",
        key: `email-reply-${targetMsg.id}`,
        draftId: replyId,
      };
    }
    // R12/T14: organization mutation results render the shared operation
    // card (progress, recipient outcomes, Undo/Restore) — for the anchor and
    // every tool message of the group sequence alike.
    const orgOperationId = organizationOperationIdFromMessage(targetMsg);
    if (orgOperationId !== null) {
      return {
        kind: "email-organization",
        key: `email-organization-${targetMsg.id}`,
        operationId: orgOperationId,
      };
    }
    const forwardDraft = emailForwardDraftRef(targetMsg);
    if (forwardDraft !== null) {
      return {
        kind: "email-forward",
        key: `email-forward-${targetMsg.id}`,
        draftId: forwardDraft.draftId,
        revisionId: forwardDraft.revisionId,
      };
    }
    if (isOutboundBatchResultMessage(targetMsg)) {
      return {
        kind: "outbound-batch",
        key: `outbound-batch-${targetMsg.id}`,
        message: targetMsg,
      };
    }
    if (isSkillInstallResult(targetMsg)) {
      return {
        kind: "skill-install",
        key: `skill-install-${targetMsg.id}`,
        message: targetMsg,
      };
    }
    if (isBatchToolCard(targetMsg)) {
      const toolCallId = targetMsg.metadata?.toolCallId?.trim();
      if (
        targetMsg.messageType === ("tool_call" as MessageType) &&
        toolCallId &&
        toolCallIdsWithResults.has(toolCallId)
      ) {
        return null;
      }
      return {
        kind: "batch-card",
        key: `batch-card-${targetMsg.id}`,
        message: targetMsg,
      };
    }
    return null;
  }

  // Walk messages in order; replace tool sequences with groups.
  let i = 0;
  // Whether any plan-bearing message exists (guards the surface selection).
  let sawPlanMessage = false;
  // Projected position of the LATEST plan-state row — the chronological
  // anchor where a resolved receipt returns to message history (PRD §12.4).
  let receiptAnchor = -1;
  while (i < messages.length) {
    const msg = messages[i];

    if (msg.messageType === ("tool_call" as MessageType) ||
        msg.messageType === ("tool_result" as MessageType)) {
      // Find the group that owns this tool sequence.
      const toolCallId = msg.metadata?.toolCallId;
      const group = groups.find((g) =>
        g.executions.some(
          (e) =>
            e.toolCallId === toolCallId ||
            e.key === `exec-${toolCallId}` ||
            e.key === `legacy-result-${msg.id}` ||
            e.key === `legacy-call-${msg.id}`
        )
      );
      if (group && group.executions.length > 0) {
        // One group per assistant response. Skip ahead past all tool messages
        // in this group, surfacing gated-tool permission prompts hidden among
        // them as interactive cards after the group (design §15.5).
        const batchItems: ProjectedItem[] = [];
        if (!emittedGroupKeys.has(group.key)) {
          emittedGroupKeys.add(group.key);
          batchItems.push({
            kind: "execution-group",
            key: group.key,
            group,
          });
        }
        while (
          i < messages.length &&
          (messages[i].messageType === ("tool_call" as MessageType) ||
            messages[i].messageType === ("tool_result" as MessageType))
        ) {
          const interactive = projectInteractiveToolItem(messages[i]);
          if (interactive) {
            batchItems.push(interactive);
          }
          i += 1;
        }
        const ownerIdx = group.assistantMessageId
          ? messageIndexById.get(group.assistantMessageId)
          : undefined;
        // When loaded from history, tool_call/tool_result rows are persisted
        // chronologically before the final assistant MESSAGE row. Defer the
        // group until after its owning assistant message so tool executions
        // consistently render below the AI response (matching live chat).
        if (
          ownerIdx !== undefined &&
          ownerIdx >= i &&
          isRenderableAssistantMessage(messages[ownerIdx])
        ) {
          const existing =
            deferredByAssistantId.get(group.assistantMessageId!) ?? [];
          existing.push(...batchItems);
          deferredByAssistantId.set(group.assistantMessageId!, existing);
        } else {
          result.push(...batchItems);
        }
      } else {
        const interactive = projectInteractiveToolItem(msg);
        if (interactive) {
          result.push(interactive);
          i += 1;
        } else if (
          msg.messageType === ("tool_call" as MessageType) &&
          isPlanModeUiToolName(msg.metadata?.toolName)
        ) {
          // Plan-mode UI tool calls (EnterPlanMode, AskUserQuestion,
          // SubmitPlanForApproval) have no execution receipt — their state
          // renders through the plan decision/receipt/question surfaces
          // (FR-052). A legacy receipt here would show a bogus completed row.
          i += 1;
          continue;
        } else {
          // Legacy unpaired receipt.
          result.push({
            kind: "legacy-receipt",
            key: `legacy-${msg.id}`,
            execution: {
              key: `legacy-${msg.id}`,
              assistantMessageId: null,
              toolCallId: msg.metadata?.toolCallId ?? null,
              toolName: msg.metadata?.toolName ?? "",
              status:
                msg.messageType === ("tool_result" as MessageType)
                  ? msg.metadata?.toolResultStatus === "error"
                    ? "failed"
                    : "completed"
                  : "completed",
              outputKind: "summary",
              isError: msg.metadata?.toolResultStatus === "error",
              isLegacyUnpaired: true,
              summary:
                resolveToolDisplaySummary(
                  msg.metadata?.toolResultSummary,
                  msg.metadata?.summary,
                  msg.metadata?.toolResult,
                  msg.content
                ) ?? msg.content,
            },
          });
          i += 1;
        }
      }
      continue;
    }

    // Plan metadata rows never render themselves; the single lifecycle
    // surface for the latest plan is placed after the walk below (FR-052).
    if (msg.metadata?.planEventType || msg.metadata?.planStateView) {
      sawPlanMessage = true;
      if (msg.metadata?.planStateView?.planId) {
        // The latest plan-state row anchors a resolved receipt in history.
        receiptAnchor = result.length;
      }
      i += 1;
      continue;
    }

    // Regular message.
    if (msg.role === "user") {
      result.push({ kind: "user-message", key: msg.id, message: msg });
    } else if (isRenderableAssistantMessage(msg)) {
      result.push({ kind: "assistant-message", key: msg.id, message: msg });
      const deferred = deferredByAssistantId.get(msg.id);
      if (deferred && deferred.length > 0) {
        result.push(...deferred);
        deferredByAssistantId.delete(msg.id);
      }
    }
    i += 1;
  }

  for (const leftover of deferredByAssistantId.values()) {
    result.push(...leftover);
  }

  // ONE lifecycle surface for the latest plan (FR-052), placed AFTER the
  // walk: plan events routinely occur mid-turn (EnterPlanMode publishes a
  // plan_state row before the research executions, and per R07/FR-025 the
  // run continues after plan_submitted), so the first plan row's position
  // is a stale anchor that buries the card between executed groups.
  // - Unresolved decisions (approval/question) pin at the very bottom of
  //   the transcript, immediately above the composer (PRD §12.4, FR-058).
  // - Resolved transitions return to history at the transition position.
  const plan = sawPlanMessage ? selectPlanPresentation(messages) : null;
  if (plan) {
    if (isPinnedSurface(plan.surface)) {
      if (plan.surface === "approval") {
        result.push({
          kind: "plan-decision",
          key: `plan-decision-${plan.planId}-${plan.version}`,
          plan,
        });
      } else if (plan.pendingQuestion) {
        result.push({
          kind: "plan-question",
          key: `plan-question-${plan.pendingQuestion.questionId}`,
          question: plan.pendingQuestion,
        });
      }
    } else if (isReceiptSurface(plan.surface)) {
      result.splice(receiptAnchor === -1 ? result.length : receiptAnchor, 0, {
        kind: "plan-receipt",
        key: `plan-receipt-${plan.planId}-${plan.version}`,
        plan,
      });
    }
    // Drafting/executing/completed-without-receipt: skip — the run strip
    // and Activity own those states (FR-062: no duplicate surfaces).
  }

  return result;
});

function streamStatusForMessage(
  message: ChatV2MessageView
): "idle" | "streaming" | "cancelled" | "error" | undefined {
  if (props.activeAssistantMessageId === message.id) {
    return props.streamStatus;
  }
  if (message.role === "assistant") {
    if (message.metadata?.error) return "error";
    if (message.metadata?.cancelled) return "cancelled";
  }
  return undefined;
}

/**
 * A gated tool result parked on the permission card (design §15.5).
 * (isSkillInstallResult / isBatchToolCard live in the shared projection
 * module so the specialized-card flag on execution rows cannot drift.)
 */
function isPermissionPrompt(message: ChatV2MessageView): boolean {
  return (
    message.messageType === ("tool_result" as MessageType) &&
    message.metadata?.toolResult?.needsPermissionPrompt === true
  );
}

function signInAnchor(
  item: ProjectedItem
): { conversationId: string; messageId: string } | null {
  if (!("message" in item)) {
    return null;
  }
  if (item.message.id.length === 0) {
    return null;
  }
  return { conversationId: item.message.conversationId, messageId: item.message.id };
}

const transcriptConversationId = computed((): string => {
  for (const message of props.messages) {
    if (message.conversationId.length > 0) {
      return message.conversationId;
    }
  }
  return "";
});

// ---------------------------------------------------------------------------
// Shared tool-call detail popup (click a tool name in an execution row).
// One dialog instance per transcript; the row only forwards the call id.
// ---------------------------------------------------------------------------
const toolDetailOpen = ref(false);
const toolDetailCallId = ref<string | null>(null);

function openToolDetail(toolCallId: string): void {
  if (!toolCallId) return;
  toolDetailCallId.value = toolCallId;
  toolDetailOpen.value = true;
}

function onPlanApprove(): void {
  emit("approve-plan");
}

function onPlanRequestChanges(): void {
  emit("request-plan-changes", "");
}

function onPlanAnswer(answers: unknown[]): void {
  emit("submit-plan-answers", answers);
}

function openActivity(): void {
  emit("open-activity");
}

// Scroll-to-bottom affordance (parity with AiChatV2Messages): the floating
// button appears when the transcript viewport is more than a few px away
// from the bottom — either because the user scrolled up or because new
// rows/streamed content grew the transcript below the viewport.
const { t } = useI18n();

/**
 * The transcript banner repeats a notice the assistant bubble already shows:
 * either as its text, or as the error line under a different reply. Keep the
 * banner only when nothing in the reply already carries that sentence.
 */
const showTranscriptError = computed((): boolean => {
  const notice = props.errorMessage?.trim() ?? "";
  if (props.streamStatus !== "error" || notice.length === 0) return false;
  return !props.messages.some((message) =>
    assistantBubbleShowsNotice(message, notice)
  );
});

function assistantBubbleShowsNotice(
  message: ChatV2MessageView,
  notice: string
): boolean {
  if (message.role !== "assistant") return false;
  if (
    message.messageType === "tool_call" ||
    message.messageType === "tool_result" ||
    message.metadata?.planEventType ||
    message.metadata?.planStateView
  ) {
    return false;
  }
  if ((message.content ?? "").trim() === notice) return true;
  const raw = message.metadata?.error;
  if (typeof raw !== "string" || raw.trim().length === 0) return false;
  if (raw.trim() === notice) return true;
  return localizeWorkspaceError(raw, (key) => t(key)).text.trim() === notice;
}

const scroller = ref<HTMLDivElement | null>(null);
let pinnedToBottom = true;
let scrollRafId: number | null = null;
const showScrollButton = ref(false);

/** True when the scroller viewport sits within a few px of the bottom. */
function isNearBottom(): boolean {
  const el = scroller.value;
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

function applyScrollToBottom(): void {
  const el = scroller.value;
  if (!el || !pinnedToBottom) return;
  el.scrollTop = el.scrollHeight;
  showScrollButton.value = false;
}

function onScroll(): void {
  const atBottom = isNearBottom();
  pinnedToBottom = atBottom;
  showScrollButton.value = !atBottom;
}

/** Jump to the latest row and re-pin auto-scroll (shared implementation). */
async function jumpToBottom(): Promise<void> {
  pinnedToBottom = true;
  await nextTick();
  applyScrollToBottom();
}

/** Auto-scroll to the bottom when pinned; otherwise keep the button in sync. */
async function scrollToBottomIfPinned(): Promise<void> {
  await nextTick();
  if (pinnedToBottom) {
    applyScrollToBottom();
  } else {
    showScrollButton.value = !isNearBottom();
  }
}

/** rAF-coalesced auto-scroll for high-frequency streamed token updates. */
async function scheduleScrollToBottomIfPinned(): Promise<void> {
  if (!pinnedToBottom) {
    await nextTick();
    showScrollButton.value = !isNearBottom();
    return;
  }
  if (scrollRafId !== null) return;
  await nextTick();
  if (!pinnedToBottom) {
    showScrollButton.value = !isNearBottom();
    return;
  }
  if (typeof requestAnimationFrame === "function") {
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      applyScrollToBottom();
    });
  } else {
    applyScrollToBottom();
  }
}

/** Button click: jump to the latest row and re-pin auto-scroll. */
async function onScrollButtonClick(): Promise<void> {
  await jumpToBottom();
}

onBeforeUnmount(() => {
  if (scrollRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(scrollRafId);
    scrollRafId = null;
  }
});

// Permission (skill-approval) card visibility (FR-047, design §15.5): the
// approval card parks a gated tool mid-execution and waits on the user's
// decision, so the moment one appears the transcript auto-scrolls to the
// bottom to bring it on screen. The scroll is forced — it applies even when
// the user had scrolled away — because the run stays blocked until the card
// is answered, and the user asked for it to be seen (approvers card lands at
// the very bottom of the transcript).
const EMPTY_KEY_SET: ReadonlySet<string> = new Set();

const permissionPromptKeys = computed(() => {
  return new Set(
    projectedItems.value
      .filter((item) => item.kind === "permission-prompt")
      .map((item) => item.key)
  );
});

watch(
  permissionPromptKeys,
  (next, prev) => {
    const before = prev ?? EMPTY_KEY_SET;
    for (const key of next) {
      if (!before.has(key)) {
        void jumpToBottom();
        return;
      }
    }
  },
  // immediate: a transcript that mounts with a parked approval card (loaded
  // history, restored session) jumps straight to the card as well.
  { immediate: true }
);

// Auto-scroll to bottom on conversation switch, new messages, and streamed
// content growth while pinned to the bottom. Sending a new user message
// always re-pins and scrolls to the bottom.
watch(transcriptConversationId, () => {
  void jumpToBottom();
});

watch(
  () => props.messages.length,
  (nextLen, prevLen) => {
    const last = props.messages[props.messages.length - 1];
    if (nextLen > (prevLen ?? 0) && last?.role === "user") {
      void jumpToBottom();
      return;
    }
    void scrollToBottomIfPinned();
  }
);

watch(
  () => isWorking.value,
  () => {
    void scrollToBottomIfPinned();
  }
);

watch(
  () => {
    const last = props.messages[props.messages.length - 1];
    return last ? `${last.id}:${last.content.length}` : "";
  },
  () => {
    void scheduleScrollToBottomIfPinned();
  }
);

onMounted(() => {
  void jumpToBottom();
});
</script>

<style scoped>
.workspace-transcript__wrapper {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}
.workspace-transcript {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px;
}
.workspace-transcript > :deep(*) {
  flex-shrink: 0;
}
.workspace-transcript__working {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  padding: 6px 12px;
  margin-top: 4px;
  background: rgba(var(--v-theme-on-surface), 0.05);
  border-radius: 16px;
  font-size: 13px;
  color: rgba(var(--v-theme-on-surface), 0.7);
}
.workspace-transcript__working-text {
  line-height: 1;
}
.workspace-transcript__scroll-down {
  position: absolute;
  bottom: 12px;
  right: 16px;
  z-index: 10;
}
</style>
