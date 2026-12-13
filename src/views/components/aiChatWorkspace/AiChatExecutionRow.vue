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
      <!-- Primary label: human-readable action (FR-045). -->
      <span class="row-label">{{ actionLabel }}</span>
      <!-- Raw tool name: secondary monospace metadata for experts. When the
           row is bound to a persisted tool-call id, it is a link that opens
           the full detail popup (unabridged request parameters + result,
           fetched from the main process). -->
      <button
        v-if="rawNameShown && execution.toolCallId"
        type="button"
        class="row-tool-name row-tool-name-link"
        data-testid="workspace-execution-tool-name"
        :title="t('aiChatV2.toolDetail.open_title') || 'View full request parameters and result'"
        @click="emit('open-tool-detail', execution.toolCallId)"
      >
        {{ execution.toolName }}
      </button>
      <span v-else-if="rawNameShown" class="row-tool-name">{{ execution.toolName }}</span>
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
import { actionLabelFor, UNKNOWN_TOOL_LABEL_KEY } from "./toolExecutionProjection";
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
   * Click the raw tool name → open the full persisted detail popup for the
   * call (request parameters + result). Forwarded to the transcript, which
   * owns the single shared dialog instance.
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
  if (known) return known;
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

.row-tool-name-link {
  /* Clickable tool name: opens the full persisted detail popup. Keeps the
     compact row look; signals interactivity through theme color + hover. */
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  font: inherit;
  font-family: "JetBrains Mono", "Fira Code", Consolas, monospace;
  font-size: 10.5px;
  color: rgb(var(--v-theme-primary));
  text-decoration: underline;
  text-underline-offset: 2px;
  text-align: left;
  max-width: 100%;
}

.row-tool-name-link:hover {
  opacity: 0.8;
}

.row-tool-name-link:focus-visible {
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
