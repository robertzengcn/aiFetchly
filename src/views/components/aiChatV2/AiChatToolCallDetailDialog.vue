<template>
  <v-dialog
    :model-value="modelValue"
    max-width="720"
    @update:model-value="onToggle"
  >
    <v-card v-if="modelValue" data-testid="tool-detail-dialog">
      <v-card-title class="d-flex align-center">
        <v-icon size="small" color="purple" class="mr-2">mdi-toolbox</v-icon>
        <span data-testid="tool-detail-title">{{ detailTitle }}</span>
        <v-spacer />
        <v-chip
          v-if="statusLabel"
          size="small"
          :color="statusColor"
          data-testid="tool-detail-status"
        >
          {{ statusLabel }}
        </v-chip>
      </v-card-title>
      <v-card-text>
        <div v-if="metaLine" class="tool-detail__meta" data-testid="tool-detail-meta">
          {{ metaLine }}
        </div>

        <div
          v-if="errorCode"
          class="tool-detail__error"
          role="alert"
          data-testid="tool-detail-error"
        >
          {{ errorLabel }}
        </div>
        <div
          v-else-if="loading"
          class="tool-detail__loading"
          role="status"
          data-testid="tool-detail-loading"
        >
          {{ t("aiChatV2.toolDetail.loading") || "Loading…" }}
        </div>

        <template v-else-if="detail">
          <div class="tool-detail__section">
            <div class="tool-detail__section-header">
              <strong>
                {{ t("aiChatV2.toolDetail.arguments") || "Request parameters" }}
              </strong>
              <v-btn
                size="x-small"
                variant="text"
                data-testid="tool-detail-copy-arguments"
                @click="copyText(argumentsText, 'arguments')"
              >
                {{
                  copiedField === "arguments"
                    ? t("aiChatV2.toolDetail.copied") || "Copied"
                    : t("aiChatV2.toolDetail.copy") || "Copy"
                }}
              </v-btn>
            </div>
            <pre v-if="argumentsText" class="tool-detail__payload" data-testid="tool-detail-arguments">{{
              argumentsText
            }}</pre>
            <div v-else class="tool-detail__empty">
              {{ t("aiChatV2.toolDetail.no_arguments") || "This call carried no parameters" }}
            </div>
          </div>

          <div class="tool-detail__section">
            <div class="tool-detail__section-header">
              <strong>
                {{ t("aiChatV2.toolDetail.result") || "Result" }}
              </strong>
              <v-btn
                v-if="resultText"
                size="x-small"
                variant="text"
                data-testid="tool-detail-copy-result"
                @click="copyText(resultText, 'result')"
              >
                {{
                  copiedField === "result"
                    ? t("aiChatV2.toolDetail.copied") || "Copied"
                    : t("aiChatV2.toolDetail.copy") || "Copy"
                }}
              </v-btn>
            </div>
            <div
              v-if="!detail.result"
              class="tool-detail__empty"
              data-testid="tool-detail-no-result"
            >
              {{ t("aiChatV2.toolDetail.no_result") || "No result was recorded for this call" }}
            </div>
            <template v-else>
              <div v-if="detail.result.error" class="tool-detail__error" data-testid="tool-detail-result-error">
                {{ detail.result.error }}
              </div>
              <div v-if="displaySummary" class="tool-detail__summary" data-testid="tool-detail-summary">
                {{ displaySummary }}
              </div>
              <div
                v-if="contentNotice"
                class="tool-detail__notice"
                data-testid="tool-detail-content-notice"
              >
                {{ contentNotice }}
              </div>
              <pre v-if="resultText" class="tool-detail__payload" data-testid="tool-detail-result">{{
                resultText
              }}</pre>
              <!--
                A large output is not kept inline: only a receipt reference is
                persisted. The full bytes stay retrievable through the same
                bounded paged viewer the result card uses, so the popup shows
                the whole result without loading it into message metadata.
              -->
              <v-alert
                v-if="detail.result.outputId"
                type="info"
                density="compact"
                class="mt-2"
                data-testid="tool-detail-output-note"
              >
                {{ t("aiChatV2.toolDetail.saved_output") || "The full output was saved separately" }}
              </v-alert>
              <v-btn
                v-if="detail.result.outputId"
                size="small"
                variant="tonal"
                class="mt-2"
                data-testid="tool-detail-view-output"
                @click="outputViewerOpen = !outputViewerOpen"
              >
                {{
                  outputViewerOpen
                    ? t("aiChatV2.toolDetail.hide_full_output") || "Hide saved output"
                    : t("aiChatV2.toolDetail.view_full_output") || "View full saved output"
                }}
              </v-btn>
              <AiChatToolResultViewer
                v-if="outputViewerOpen && detail.result.outputId"
                class="mt-2"
                :conversation-id="conversationId"
                :output-id="detail.result.outputId"
              />
            </template>
          </div>
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" data-testid="tool-detail-close" @click="onClose">
          {{ t("aiChatV2.toolDetail.close") || "Close" }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  getToolCallDetail,
} from "@/views/api/aiChatV2";
import type { ChatV2ToolCallDetailView } from "@/entityTypes/aiChatV2Types";
import AiChatToolResultViewer from "./AiChatToolResultViewer.vue";
import {
  extractContentNotice,
  formatToolContentForDisplay,
  formatToolResultForDisplay,
  isUntrustedPageContentNotice,
  resolveToolDisplaySummary,
} from "@/utils/toolResultFormatting";
import { translateWithFallback } from "@/views/utils/workspaceErrorLocalization";

/**
 * Tool-call detail popup (click a tool name in the transcript).
 *
 * The transcript card deliberately shows only a bounded summary/preview of a
 * tool execution; this dialog is the "inspect everything" surface. It fetches
 * the FULL persisted detail from the main process when it opens — request
 * arguments and the recorded result — and renders both as escaped text (never
 * v-html: tool output is untrusted data).
 *
 * Loading, failure, and "no result persisted yet" are DISTINCT states: a call
 * that is still running or whose result row failed to persist must not be
 * presented as an empty result.
 */
const props = defineProps<{
  modelValue: boolean;
  conversationId: string;
  toolCallId: string;
  /** Fallback title while loading / when the row carries no name. */
  toolName?: string;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "close"): void;
}>();

const { t } = useI18n();

const detail = ref<ChatV2ToolCallDetailView | null>(null);
const loading = ref(false);
const errorCode = ref<string | null>(null);
const copiedField = ref<"arguments" | "result" | null>(null);
const outputViewerOpen = ref(false);
let requestToken = 0;

const detailTitle = computed(() => {
  const name =
    detail.value?.toolName ||
    props.toolName ||
    detail.value?.toolCallId ||
    props.toolCallId;
  return (
    t("aiChatV2.toolDetail.title") || "Tool call details"
  ) + ` — ${name}`;
});

const statusLabel = computed(() => {
  if (!detail.value?.result) return null;
  return detail.value.result.success
    ? t("aiChatV2.toolDetail.status_success") || "Success"
    : t("aiChatV2.toolDetail.status_error") || "Error";
});

const statusColor = computed(() =>
  detail.value?.result?.success ? "success" : "error"
);

const metaLine = computed(() => {
  const parts: string[] = [];
  const calledAt = detail.value?.callTimestamp;
  if (calledAt) {
    parts.push(
      `${t("aiChatV2.toolDetail.called_at") || "Called at"}: ${formatTime(calledAt)}`
    );
  }
  const ms = detail.value?.result?.executionTimeMs;
  if (typeof ms === "number") {
    parts.push(
      `${t("aiChatV2.toolDetail.execution_time") || "Execution time"}: ${ms} ms`
    );
  }
  return parts.join(" · ");
});

const argumentsText = computed(() => formatPayload(detail.value?.arguments ?? null));

const displaySummary = computed(() => {
  const result = detail.value?.result;
  if (!result) return null;
  return (
    resolveToolDisplaySummary(
      result.summary,
      undefined,
      result.toolResult ?? undefined,
      null
    ) ?? null
  );
});

const contentNotice = computed(() => {
  const raw = extractContentNotice(detail.value?.result?.toolResult);
  if (!raw) return null;
  if (isUntrustedPageContentNotice(raw)) {
    return translateWithFallback(
      (key) => t(key),
      "aiChatV2.toolDetail.content_notice_untrusted",
      "Page safety notice: Output came from a web page and was treated as untrusted data (not an error)."
    );
  }
  return raw;
});

const resultText = computed(() => {
  const result = detail.value?.result;
  if (!result) return "";
  if (result.toolResult) {
    return formatPayload(formatToolResultForDisplay(result.toolResult));
  }
  if (result.resultContent) {
    return formatToolContentForDisplay(result.resultContent);
  }
  return "";
});

/** Translate a machine code; never show the raw code as prose. */
const errorLabel = computed(() => {
  switch (errorCode.value) {
    case "TOOL_CALL_NOT_FOUND":
      return (
        t("aiChatV2.toolDetail.not_found") ||
        "Details for this tool call are no longer available"
      );
    case "AI feature is not enabled":
      return (
        t("aiChatV2.toolDetail.gate_disabled") ||
        "AI features are not enabled, so saved details cannot be loaded"
      );
    default:
      return (
        t("aiChatV2.toolDetail.error_generic") ||
        "Could not load the tool call details"
      );
  }
});

function formatPayload(value: Record<string, unknown> | string | null): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

async function copyText(text: string, field: "arguments" | "result"): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    copiedField.value = field;
    setTimeout(() => {
      copiedField.value = null;
    }, 1500);
  } catch {
    copiedField.value = null;
  }
}

function onClose(): void {
  emit("update:modelValue", false);
  emit("close");
}

function onToggle(value: boolean): void {
  if (!value) {
    onClose();
    return;
  }
  emit("update:modelValue", true);
}

/**
 * Load the detail once, when the popup actually opens. A request token
 * guards against out-of-order responses: a late reply for a previous tool
 * call is discarded rather than rendered.
 */
watch(
  () => [props.modelValue, props.conversationId, props.toolCallId] as const,
  async ([open]) => {
    if (!open) {
      requestToken += 1;
      loading.value = false;
      return;
    }
    const token = ++requestToken;
    loading.value = true;
    errorCode.value = null;
    detail.value = null;
    copiedField.value = null;
    outputViewerOpen.value = false;
    try {
      const result = await getToolCallDetail(props.conversationId, props.toolCallId);
      if (token !== requestToken) return;
      if (!result) {
        errorCode.value = "TOOL_CALL_NOT_FOUND";
        return;
      }
      detail.value = result;
    } catch (error: unknown) {
      if (token !== requestToken) return;
      // windowInvoke throws with the machine code as the message.
      errorCode.value =
        error instanceof Error ? error.message : "TOOL_CALL_NOT_FOUND";
    } finally {
      if (token === requestToken) loading.value = false;
    }
  },
  { immediate: true }
);
</script>

<style scoped>
.tool-detail__meta {
  font-size: 12px;
  opacity: 0.75;
  margin-bottom: 8px;
}

.tool-detail__loading {
  font-size: 13px;
  opacity: 0.75;
  padding: 8px 0;
}

.tool-detail__error {
  color: rgb(var(--v-theme-error));
  font-size: 13px;
  margin: 8px 0;
}

.tool-detail__section {
  margin-top: 12px;
}

.tool-detail__section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.tool-detail__payload {
  /* Long unbroken lines must stay reviewable instead of forcing a
     horizontal scrollbar the user cannot reach. */
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 40vh;
  overflow-y: auto;
  background: rgba(0, 0, 0, 0.04);
  padding: 8px;
  border-radius: 4px;
  font-size: 12px;
  margin: 0;
}

.tool-detail__empty {
  font-size: 13px;
  opacity: 0.7;
}

.tool-detail__summary {
  font-size: 13px;
  margin: 4px 0;
}

.tool-detail__notice {
  background: rgba(var(--v-theme-info), 0.08);
  border-left: 3px solid rgb(var(--v-theme-info));
  color: rgba(var(--v-theme-on-surface), 0.85);
  font-size: 12px;
  margin: 6px 0 8px;
  padding: 6px 10px;
  border-radius: 4px;
}
</style>
