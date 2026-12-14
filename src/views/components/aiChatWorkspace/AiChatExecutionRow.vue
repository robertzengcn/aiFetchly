<template>
  <!-- One evolving row per tool-call identity (FR-042): status changes in
       place; no separate generic result card is appended. -->
  <div
    class="execution-row"
    :class="`status-${execution.status}`"
    :data-testid="`workspace-execution-row-${execution.status}`"
  >
    <WorkspaceStatusIndicator :visual="rowVisual" />
    <span class="row-main">
      <!-- Primary label: human-readable action (FR-045). When the row is
           bound to a persisted tool-call id, the label itself is clickable
           to open the full detail popup — same look, not styled as a link.
           -->
      <button
        v-if="execution.toolCallId"
        type="button"
        class="row-label row-label-clickable"
        data-testid="workspace-execution-tool-label"
        :title="t('aiChatV2.toolDetail.open_title') || 'View full request parameters and result'"
        @click="emit('open-tool-detail', execution.toolCallId)"
      >
        {{ actionLabel }}
      </button>
      <span v-else class="row-label">{{ actionLabel }}</span>
      <!-- Raw tool name: secondary monospace metadata for experts (plain text). -->
      <span v-if="rawNameShown" class="row-tool-name">{{ execution.toolName }}</span>
      <!-- Stage A §3.3 (FR-006): required-persistence failure — the localized
           reason replaces the tool summary; the tool is never re-run. -->
      <span
        v-if="persistFailureLabel"
        class="row-persist-failure"
        :data-testid="'workspace-execution-persist-failure'"
      >{{ persistFailureLabel }}</span>
      <SemanticToolResult
        v-else-if="terminal && !execution.hasSpecializedCard"
        :output-kind="execution.outputKind"
        :summary="execution.summary"
        :is-error="execution.isError"
        :artifact-id="execution.artifactId"
        :images="execution.images"
        @reopen-artifact="$emit('reopen-artifact', $event)"
        @use-image="
          (index: number) =>
            $emit(
              'use-generated-image',
              execution.sourceMessageId
                ? {
                    messageId: execution.sourceMessageId,
                    imageIndex: index,
                  }
                : null
            )
        "
      />
    </span>
    <span class="row-meta">
      <span v-if="progressLabel" class="row-progress">{{ progressLabel }}</span>
      <span v-if="execution.durationMs !== undefined" class="row-duration">
        {{ (execution.durationMs / 1000).toFixed(1) }}s
      </span>
    </span>
    <!-- Activity holds the safe technical detail (FR-046). -->
    <AiChatExecutionDetail v-if="withDetails" :execution="execution" />
  </div>
</template>

<!--
  R8 P3 (PRD §13.3): when the row's result renders its own specialized
  transcript surface (skill install / outbound batch / image batch card),
  the generic SemanticToolResult body above is suppressed — the status,
  action label, meta, and Activity detail still identify the execution, so
  the same result never renders twice.
-->

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { ToolExecutionStatus, ToolExecutionView } from "./toolExecutionProjection";
import {
  actionLabelFor,
  actionLabelKeyFor,
  UNKNOWN_TOOL_LABEL_KEY,
} from "./toolExecutionProjection";
import { translateWithFallback } from "@/views/utils/workspaceErrorLocalization";
import WorkspaceStatusIndicator from "./WorkspaceStatusIndicator.vue";
import SemanticToolResult from "./SemanticToolResult.vue";
import AiChatExecutionDetail from "./AiChatExecutionDetail.vue";
import { conversationStatusVisual, type ConversationStatusVisual } from "./workspaceStatusUtil";

const emit = defineEmits<{
  (e: 'reopen-artifact', artifactId: string): void;
  /**
   * D8: the images semantic row's Use-as-reference action, resolved to the
   * owning message + tile index reference (null when the row has no source
   * message identity — the parent ignores it).
   */
  (
    e: 'use-generated-image',
    reference: { messageId: string; imageIndex: number } | null
  ): void;
  /**
   * Click the row's action label ("Running browser_get_status") → open the
   * full persisted detail popup for the call (request parameters + result).
   * Forwarded to the transcript, which owns the single shared dialog
   * instance. The label keeps its normal styling — no link affordance.
   */
  (e: 'open-tool-detail', toolCallId: string): void;
}>();
void emit;

const props = defineProps<{
  execution: ToolExecutionView;
  /** Render the expandable Details disclosure (Activity context). */
  withDetails?: boolean;
}>();

const { t } = useI18n();

const TERMINAL: ToolExecutionStatus[] = [
  "completed",
  "failed",
  "cancelled",
  "interrupted",
];

const terminal = computed(() => TERMINAL.includes(props.execution.status));

const actionLabel = computed(() => {
  const known = actionLabelFor(props.execution.toolName);
  if (known) {
    const labelKey = actionLabelKeyFor(props.execution.toolName);
    return labelKey
      ? translateWithFallback((key) => t(key), labelKey, known)
      : known;
  }
  if (props.execution.isLegacyUnpaired) {
    return (
      t("workspaceChat.execution.legacyReceipt") || "Previous tool activity"
    );
  }
  return (
    t(UNKNOWN_TOOL_LABEL_KEY, { tool: props.execution.toolName }) ||
    `Running ${props.execution.toolName}`
  );
});

const rawNameShown = computed(
  () => Boolean(props.execution.toolName) && !props.execution.isLegacyUnpaired
);

/** Stage A §3.3 (FR-006): localized required-persistence failure reason. */
const persistFailureLabel = computed(() => {
  if (props.execution.persistFailure === "tool_call_persist_failed") {
    return (
      t("workspaceChat.execution.toolPersistFailure.toolCallNotSaved") ||
      "Tool not run: it could not be saved."
    );
  }
  if (props.execution.persistFailure === "tool_result_persist_failed") {
    return (
      t("workspaceChat.execution.toolPersistFailure.toolResultNotSaved") ||
      "Tool ran but its result could not be saved."
    );
  }
  return "";
});

const progressLabel = computed(() => {
  if (typeof props.execution.progress === "number") {
    return `${Math.round(props.execution.progress * 100)}%`;
  }
  if (
    typeof props.execution.partialCount === "number" &&
    typeof props.execution.expectedCount === "number"
  ) {
    return `${props.execution.partialCount}/${props.execution.expectedCount}`;
  }
  return "";
});

const rowVisual = computed<ConversationStatusVisual>(() => {
  const map: Partial<Record<ToolExecutionStatus, ConversationStatusVisual>> = {
    completed: {
      icon: "mdi-check-circle-outline",
      spinning: false,
      labelKey: "workspaceChat.status.completed",
      fallback: "Completed",
    },
    failed: {
      icon: "mdi-close-circle-outline",
      spinning: false,
      labelKey: "workspaceChat.status.failed",
      fallback: "Failed",
    },
    cancelled: {
      icon: "mdi-stop-circle-outline",
      spinning: false,
      labelKey: "workspaceChat.status.cancelled",
      fallback: "Cancelled",
    },
    interrupted: {
      icon: "mdi-restore",
      spinning: false,
      labelKey: "workspaceChat.status.interrupted",
      fallback: "Interrupted",
    },
  };
  const specific = map[props.execution.status];
  if (specific) return specific;
  return conversationStatusVisual({
    runtimeStatus:
      props.execution.status === "awaiting_permission"
        ? "awaiting_permission"
        : props.execution.status === "awaiting_user"
          ? "awaiting_user"
          : "running",
    attention: "none",
    unread: false,
  });
});
</script>

<style scoped>
.execution-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 2px;
  font-size: 12.5px;
  border-radius: 6px;
}

.row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.row-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-tool-name {
  font-family: "JetBrains Mono", "Fira Code", Consolas, monospace;
  font-size: 10.5px;
  color: rgba(var(--v-theme-on-surface), 0.5);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-label-clickable {
  /* Clickable action label ("Running browser_get_status"): opens the full
     persisted detail popup. Deliberately NOT link-styled — the label keeps
     its normal color and text decoration; only the pointer cursor and the
     focus outline signal interactivity. */
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  max-width: 100%;
}

.row-label-clickable:focus-visible {
  outline: 1px solid rgb(var(--v-theme-primary));
  outline-offset: 1px;
  border-radius: 2px;
}

.row-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  flex-shrink: 0;
  font-size: 11px;
  color: rgba(var(--v-theme-on-surface), 0.55);
}

.status-failed .row-label,
.status-failed .row-tool-name,
.status-failed .row-persist-failure {
  color: rgb(var(--v-theme-error));
}

.row-persist-failure {
  font-size: 11px;
  line-height: 1.35;
}
</style>
