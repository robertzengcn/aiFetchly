<template>
  <!-- Plan approval card renders inline (no bubble wrapper) -->
  <div v-if="isPlanCard" class="v2-message v2-message--plan">
    <AiChatV2PlanApprovalCard
      :plan-state="message.metadata!.planStateView!"
      :disabled="disabled"
      @approve="emit('approve-plan')"
      @reject="(fb) => emit('reject-plan', fb)"
      @request-changes="(fb) => emit('request-plan-changes', fb)"
    />
  </div>
  <div
    v-else
    class="v2-message"
    :class="messageShellClass"
    :data-message-id="message.id"
    :data-message-type="message.messageType"
  >
    <div class="v2-message__bubble">
      <div class="v2-message__meta">
        <span class="v2-message__role">{{ roleLabel }}</span>
        <span v-if="messageTime" class="v2-message__time">
          {{ messageTime }}
        </span>
      </div>
      <template v-if="message.messageType === MessageType.TOOL_CALL">
        <div class="v2-message__tool-header">
          <v-icon size="small" color="purple" class="mr-1">mdi-toolbox</v-icon>
          <strong>{{ t("aiChatV2.tool_call_title") || "Tool Call" }}</strong>
          <button
            v-if="batchStopAvailable"
            type="button"
            class="v2-message__batch-stop"
            :aria-label="
              t('aiChatV2.generatedImageRefs.stopBatch') || 'Stop batch'
            "
            @click="emit('stop-batch')"
          >
            {{ t("aiChatV2.generatedImageRefs.stopBatch") || "Stop batch" }}
          </button>
          <span
            v-if="showToolRunningBadge"
            class="tool-progress-badge"
            data-testid="tool-running-badge"
            role="status"
            :aria-label="toolRunningLabel"
          >
            <v-icon size="small" color="primary" class="mdi-spin">
              mdi-loading
            </v-icon>
            <span class="text-caption">{{ toolRunningLabel }}</span>
            <span v-if="toolProgressHasCounts" class="text-caption">
              ({{ toolProgress?.partialCount }}/{{ toolProgress?.expectedCount }})
            </span>
          </span>
        </div>
        <div v-if="message.metadata?.toolName" class="v2-message__tool-field">
          <strong>{{ t("aiChatV2.tool_name") || "Tool" }}:</strong>
          <span>{{ message.metadata.toolName }}</span>
        </div>
        <v-progress-linear
          v-if="toolProgress && typeof toolProgress.progress === 'number'"
          :model-value="Math.round(toolProgress.progress * 100)"
          height="4"
          style="margin-top: 4px;"
        />
        <details v-if="message.metadata?.toolArguments" class="v2-message__details">
          <summary>{{ t("aiChatV2.tool_arguments") || "Arguments" }}</summary>
          <pre>{{ JSON.stringify(message.metadata.toolArguments, null, 2) }}</pre>
        </details>
      </template>
      <template v-else-if="message.messageType === MessageType.TOOL_RESULT">
        <SkillApprovalCard
          v-if="needsPermissionPrompt"
          :tool-name="String(message.metadata?.toolName || '')"
          :permission-category="String(toolResult.permissionCategory || '')"
          :shell-preview="shellPreview"
          :permission-preview="permissionPreview"
          :workspace-root="workspaceRoot"
          :one-shot-only="toolResult.oneShotOnly === true"
          :conversation-id="message.conversationId"
          :tool-call-id="message.metadata?.toolCallId"
          :taint-provenance="
            (toolResult.taintProvenance as import('@/entityTypes/untrustedContentTypes').TaintPermissionPreview | undefined) ??
            (message.metadata?.taintProvenance as import('@/entityTypes/untrustedContentTypes').TaintPermissionPreview | undefined)
          "
          @grant="(payload) => emit('grant-permission', message, payload)"
          @deny="emit('deny-permission', message)"
        />
        <template v-else>
          <div class="v2-message__tool-header">
            <v-icon
              size="small"
              :color="executionPending ? 'purple' : message.metadata?.success === false ? 'error' : 'success'"
              class="mr-1"
              :class="{ 'mdi-spin': executionPending }"
            >
              {{ executionPending ? 'mdi-loading' : message.metadata?.success === false ? 'mdi-alert-circle' : 'mdi-check-circle' }}
            </v-icon>
            <strong :class="{ 'v2-message__tool-running': executionPending }">
              {{ executionPending ? t("aiChatV2.tool_running") || "Running..." : t("aiChatV2.tool_result_title") || "Tool Result" }}
            </strong>
            <!-- UCS-21: injection warning badge — never blocks reading. -->
            <v-chip
              v-if="envelopeMeta?.injection_detected === true"
              size="x-small"
              color="warning"
              variant="tonal"
              class="ml-2"
              data-testid="untrusted-injection-badge"
            >
              {{
                t("untrustedContent.injectionBadge") ||
                "This page contained instructions aimed at AI. They were ignored."
              }}
            </v-chip>
            <button
              v-if="batchStopAvailable"
              type="button"
              class="v2-message__batch-stop"
              :aria-label="
                t('aiChatV2.generatedImageRefs.stopBatch') || 'Stop batch'
              "
              @click="emit('stop-batch')"
            >
              {{ t("aiChatV2.generatedImageRefs.stopBatch") || "Stop batch" }}
            </button>
          </div>
          <!-- U17: the per-message high-taint banner moved to a dismissible
               conversation-level notice in both shells; the per-message
               injection badge above stays as the point-of-read signal. -->
          <!-- Skill installation progress card (PRD §22.1): one stable card
               per installer tool result instead of raw tool JSON. -->
          <SkillInstallCard
            v-if="isSkillInstallResult"
            :snapshot="installSnapshot"
            :conversation-id="message.conversationId"
            @updated="(s: import('@/entityTypes/skillInstallationTypes').InstallSnapshot) => (localInstallSnapshot = s)"
          />
          <AiArtifactCard
            v-if="message.metadata?.artifact"
            :artifact="message.metadata.artifact"
            :disabled="disabled"
            @open="(id: string) => emit('open-artifact', id)"
            @copy-html="(id: string) => emit('copy-artifact-html', id)"
          />
          <!-- Host-registered plugin result artifacts (design §13.4): the
               tool card can preview, save, and delete them without any AI
               call; every action is ownership-verified in the main process. -->
          <PluginArtifactCard
            v-if="pluginArtifacts.length > 0 && !executionPending"
            :conversation-id="String(message.conversationId)"
            :artifacts="pluginArtifacts"
            :disabled="disabled"
            @deleted="onPluginArtifactDeleted"
          />
          <OutboundEmailBatchCard
            v-if="outboundBatch"
            :batch-id="outboundBatch.batchId"
            :mode="outboundBatch.mode"
            :recipient-count="outboundBatch.recipientCount"
            :batch-status="outboundBatch.batchStatus"
            :reason-code="outboundBatch.reasonCode"
            :sent-count="outboundBatch.sentCount"
            @review-requested="reviewOutboundBatchId = $event"
          />
          <OutboundEmailReviewDialog
            v-if="reviewOutboundBatchId !== null"
            v-model="reviewDialogOpen"
            :batch-id="reviewOutboundBatchId"
          />
          <div v-if="message.metadata?.toolName" class="v2-message__tool-field">
            <strong>{{ t("aiChatV2.tool_name") || "Tool" }}:</strong>
            <span>{{ message.metadata.toolName }}</span>
          </div>
          <div
            v-if="message.metadata?.error || attachLocalImagesErrorLabel"
            class="v2-message__tool-error"
          >
            {{ attachLocalImagesErrorLabel || message.metadata?.error }}
          </div>
          <div v-if="message.metadata?.summary" class="v2-message__content">
            {{ message.metadata.summary }}
          </div>
          <!-- UCS-08: open the viewer-only raw page capture (works with or
               without a preserved-output card). -->
          <div v-if="viewerOutputId" class="v2-message__tool-output-actions">
            <v-btn
              size="small"
              variant="text"
              data-testid="untrusted-view-raw"
              @click="onToggleRawViewer"
            >
              {{ t("untrustedContent.viewRaw") || "View page content" }}
            </v-btn>
            <AiChatToolResultViewer
              v-if="rawViewerOpen && viewerOutputId"
              :conversation-id="String(message.conversationId)"
              :output-id="viewerOutputId"
              @close="rawViewerOpen = false"
            />
          </div>
          <!--
            Preserved-output state (recoverable large tool results). A storage
            failure is shown as a preservation state, NEVER as "the tool
            failed": the command ran, only its output was not kept.
          -->
          <div
            v-if="preservedOutput"
            class="v2-message__tool-output"
            data-testid="tool-output-card"
          >
            <div class="v2-message__tool-output-state" data-testid="tool-output-state">
              {{ preservedOutput.stateLabel }}
            </div>
            <div class="v2-message__tool-output-meta" data-testid="tool-output-meta">
              {{ preservedOutput.sizeLabel }}
            </div>
            <!--
              The preview is explicitly labelled as a preview so a small sample
              is never read as a complete review of the output.
            -->
            <div
              v-if="preservedOutput.preview"
              class="v2-message__tool-output-preview"
              data-testid="tool-output-preview"
            >
              <div class="v2-message__tool-output-preview-label">
                {{
                  t("aiChatV2.toolOutput.preview_label") ||
                  "Preview only — not the whole result"
                }}
              </div>
              <pre>{{ preservedOutput.preview }}</pre>
            </div>
            <div class="v2-message__tool-output-actions">
              <v-btn
                size="small"
                variant="text"
                data-testid="tool-output-view"
                @click="onToggleViewer"
              >
                {{ t("aiChatV2.toolOutput.view") || "View full result" }}
              </v-btn>
              <v-btn
                size="small"
                variant="text"
                data-testid="tool-output-export"
                @click="onExportPreserved"
              >
                {{ t("aiChatV2.toolOutput.export") || "Export result" }}
              </v-btn>
            </div>
            <AiChatToolResultViewer
              v-if="viewerOpen && preservedOutput.outputId"
              :conversation-id="String(message.conversationId)"
              :output-id="preservedOutput.outputId"
              @close="viewerOpen = false"
            />
          </div>
          <div
            v-if="batchProgressView"
            class="v2-message__batch-progress"
          >
            <div class="v2-message__batch-summary">
              <span>{{
                t("aiChatV2.generatedImageRefs.progressSummary", {
                  completed: batchProgressView.completedCount,
                  requested: batchProgressView.requestedCount,
                  concurrency: batchProgressView.concurrency,
                }) ||
                `${batchProgressView.completedCount} of ${batchProgressView.requestedCount} completed`
              }}</span>
              <span class="v2-message__batch-status">{{
                batchProgressView.status
              }}</span>
            </div>
            <div
              v-if="batchRetryAvailable"
              class="v2-message__batch-actions"
            >
              <button
                type="button"
                class="v2-message__batch-retry"
                :aria-label="
                  t('aiChatV2.generatedImageRefs.retryFailed', {
                    count: batchProgressView.retryableReferences.length,
                  }) || 'Retry failed items'
                "
                :disabled="disabled"
                @click="emitRetryGeneratedImageBatch"
              >
                {{
                  t("aiChatV2.generatedImageRefs.retryFailed", {
                    count: batchProgressView.retryableReferences.length,
                  }) ||
                  `Retry failed items (${batchProgressView.retryableReferences.length})`
                }}
              </button>
            </div>
            <details
              v-if="batchProgressView.failures.length > 0"
              class="v2-message__details v2-message__batch-failures"
            >
              <summary
                :title="
                  t(
                    'aiChatV2.generatedImageRefs.errors.generated_image_batch_partial'
                  ) || ''
                "
              >
                <v-icon size="x-small" color="error">mdi-alert-circle-outline</v-icon>
                {{ batchProgressView.failures.length }}
              </summary>
              <div
                v-for="(failure, failureIndex) in batchProgressView.failures"
                :key="failureIndex"
                class="v2-message__batch-failure-row"
              >
                <span class="v2-message__batch-item-label">{{ failure.label }}</span>
                <span class="v2-message__batch-error">{{ failure.errorText }}</span>
              </div>
            </details>
          </div>
          <div
            v-if="attachLocalImagesAttachments.length > 0"
            class="v2-message__attachments"
          >
            <div
              v-for="(att, i) in attachLocalImagesAttachments"
              :key="i"
              class="v2-message__attachment-row"
            >
              <v-icon size="x-small" start>mdi-file-image</v-icon>
              <span class="v2-message__attachment-name">{{ att.file_name }}</span>
              <span class="v2-message__attachment-meta">
                {{ att.width }}×{{ att.height }} · {{ att.mime_type }} ·
                {{ formatBytes(att.prepared_size_bytes) }}
              </span>
            </div>
          </div>
          <details v-if="message.content" class="v2-message__details">
            <summary>{{ t("aiChatV2.tool_result_details") || "Details" }}</summary>
            <pre>{{ message.content }}</pre>
          </details>
        </template>
      </template>
      <template v-else>
        <div v-if="displayContent" class="v2-message__content">
          <template v-if="directionSegments.length > 1">
            <template
              v-for="(segment, index) in directionSegments"
              :key="`dir-seg-${index}`"
            >
              <span v-if="index > 0" class="v2-message__direction-marker">
                <v-icon size="x-small" class="mr-1"
                  >mdi-directions-fork</v-icon
                >{{
                  t("aiChatV2.queue.direction_updated") || "Direction updated"
                }}
              </span>
              <span>{{ segment }}</span>
            </template>
          </template>
          <template v-else>{{ displayContent }}</template>
        </div>
        <!-- UCS-18: compact per-run safety summary for scheduled loop turns.
             U17: expandable blocked/paused action details (which actions
             ran/blocked and why), from the persisted digest. -->
        <div
          v-if="safetyDigest"
          class="v2-message__safety-digest"
          data-testid="safety-digest-footer"
        >
          {{ safetyDigestLine }}
          <details
            v-if="safetyDigestDetails.length > 0"
            class="v2-message__safety-details"
            data-testid="safety-digest-details"
          >
            <summary>{{
              t("aiChatV2.scheduledLoop.safetyDetails") || "Action details"
            }}</summary>
            <div
              v-for="(entry, i) in safetyDigestDetails"
              :key="i"
              class="text-caption"
              data-testid="safety-digest-detail-row"
            >
              {{ entry }}
            </div>
          </details>
        </div>
        <!-- Collapsed by default: the summary row shows a one-line preview,
             the full reasoning text expands on click (native <details>
             toggle). Keeps workspace transcripts compact while the panel
             still follows the global "show reasoning" preference. -->
        <details
          v-if="hasReasoning"
          class="v2-message__reasoning"
          data-testid="reasoning"
        >
          <summary>
            <v-icon size="x-small">mdi-brain</v-icon>
            {{
              effectiveStatus === "streaming"
                ? t("aiChatV2.reasoning_streaming") || "Reasoning…"
                : t("aiChatV2.reasoning_title") || "Reasoning"
            }}
            <span
              v-if="reasoningPreview"
              class="v2-message__reasoning-preview"
              >{{ reasoningPreview }}</span
            >
            <v-icon size="x-small" class="v2-message__reasoning-chevron"
              >mdi-chevron-right</v-icon
            >
          </summary>
          <div class="v2-message__reasoning-content">{{ reasoningText }}</div>
        </details>
        <div v-if="generatedImages.length > 0" class="v2-message__images">
          <div
            v-if="generatedImages.length > 1"
            class="v2-message__images-toolbar"
          >
            <button
              type="button"
              class="v2-message__save-all-images-btn"
              data-testid="generated-image-save-all"
              :aria-label="saveAllImagesLabel"
              @click="emitSaveAllGeneratedImages"
            >
              <v-icon
                icon="mdi-content-save-all-outline"
                size="16"
                aria-hidden="true"
              />
              <span>{{ saveAllShortLabel }}</span>
              <v-tooltip
                activator="parent"
                location="top"
                :open-delay="250"
                :text="saveAllImagesLabel"
                content-class="v2-message__image-tip"
              />
            </button>
          </div>
          <div
            v-for="image in generatedImages"
            :key="image.key"
            class="v2-message__generated-image"
          >
            <span
              class="v2-message__generated-image-index"
              aria-hidden="true"
            >{{ image.imageIndex + 1 }}</span>
            <a
              v-if="image.externalHref"
              :href="image.externalHref"
              class="v2-message__image-link"
              target="_blank"
              rel="noreferrer"
              :title="t('aiChatV2.open_generated_image') || 'Open generated image'"
            >
              <img
                class="v2-message__image"
                :src="image.src"
                :alt="t('aiChatV2.generated_image_alt') || 'AI generated image'"
                loading="lazy"
              />
            </a>
            <button
              v-else
              type="button"
              class="v2-message__image-link v2-message__image-button"
              :disabled="!image.localPath"
              :title="t('aiChatV2.open_generated_image') || 'Open generated image'"
              @click="openGeneratedImageFile(image)"
            >
              <img
                class="v2-message__image"
                :src="image.src"
                :alt="t('aiChatV2.generated_image_alt') || 'AI generated image'"
                loading="lazy"
              />
            </button>
            <div class="v2-message__image-actions">
              <button
                type="button"
                class="v2-message__use-reference-btn v2-message__image-action-btn"
                :aria-label="useAsReferenceLabel"
                @click="emitUseGeneratedImage(image)"
              >
                <v-icon
                  icon="mdi-image-plus-outline"
                  size="16"
                  aria-hidden="true"
                />
                <v-tooltip
                  activator="parent"
                  location="top"
                  :open-delay="250"
                  :text="useAsReferenceLabel"
                  content-class="v2-message__image-tip"
                />
              </button>
              <button
                type="button"
                class="v2-message__save-image-btn v2-message__image-action-btn"
                :aria-label="saveImageLabel"
                @click="emitSaveGeneratedImage(image)"
              >
                <v-icon
                  icon="mdi-content-save-outline"
                  size="16"
                  aria-hidden="true"
                />
                <v-tooltip
                  activator="parent"
                  location="top"
                  :open-delay="250"
                  :text="saveImageLabel"
                  content-class="v2-message__image-tip"
                />
              </button>
            </div>
          </div>
        </div>
        <!-- User-sent attachments: render inline so the user sees what they
             attached, scrolling with the message history. -->
        <div
          v-if="imageAttachments.length > 0"
          class="v2-message__attachments v2-message__attachments--images"
        >
          <div
            v-for="att in imageAttachments"
            :key="att.key"
            class="v2-message__image-link"
            :title="t('aiChatV2.attachments.image_alt', { name: att.fileName }) || att.fileName"
          >
            <img
              class="v2-message__attachment-image"
              :src="att.previewDataUrl"
              :alt="t('aiChatV2.attachments.image_alt', { name: att.fileName }) || att.fileName"
              loading="lazy"
            />
          </div>
        </div>
        <div
          v-if="fileAttachments.length > 0"
          class="v2-message__attachments v2-message__attachments--docs"
        >
          <v-chip
            v-for="att in fileAttachments"
            :key="att.key"
            size="small"
            variant="tonal"
            class="v2-message__attachment-chip"
          >
            <v-icon start size="x-small">mdi-file-document-outline</v-icon>
            {{ att.fileName }}
          </v-chip>
        </div>
      </template>
      <AiChatV2StreamStatus
        v-if="
          message.role === 'assistant' &&
          message.messageType !== MessageType.TOOL_CALL &&
          message.messageType !== MessageType.TOOL_RESULT &&
          effectiveStatus !== 'idle'
        "
        :status="effectiveStatus"
        :error-message="effectiveErrorMessage"
      />
      <div
        v-if="message.role === 'user' && mentionChips.length > 0"
        class="v2-message__mentions"
      >
        <span
          v-for="(chip, index) in mentionChips"
          :key="`${chip.variant}-${index}`"
          class="v2-mention-chip"
          :class="{ 'v2-mention-chip--warning': chip.variant === 'warning' }"
        >
          <v-icon size="x-small">{{ chip.icon }}</v-icon>
          <span v-if="chip.label" class="v2-mention-chip__label">{{
            chip.label
          }}</span>
          <span
            v-if="chip.reason"
            class="v2-mention-chip__reason"
          >
            {{ chip.reason }}
          </span>
        </span>
      </div>

      <div
        v-if="message.role === 'user' && pastedChips.length > 0"
        class="v2-message__mentions"
      >
        <span
          v-for="(chip, index) in pastedChips"
          :key="`${chip.id}-${chip.kind}-${index}`"
          class="v2-mention-chip"
        >
          <v-icon size="x-small">{{ chip.icon }}</v-icon>
          <span v-if="chip.label" class="v2-mention-chip__label">{{
            chip.label
          }}</span>

          <details
            v-if="chip.hasPreview"
            class="v2-paste-details"
            @toggle="
              (e) =>
                onPasteDetailsToggle(
                  chip,
                  (e.target as HTMLDetailsElement).open
                )
            "
          >
            <summary>
              {{
                t("aiChatV2.pastedText.view_content") ||
                "View pasted content"
              }}
            </summary>
            <pre v-if="chip.inlineContent">{{ chip.inlineContent }}</pre>
            <pre
              v-else-if="
                chip.contentHash && pastePreviewContent(chip.contentHash)
              "
            >
              {{ pastePreviewContent(chip.contentHash) }}
            </pre>
            <div v-else>
              {{
                t("aiChatV2.pastedText.loading") || "Loading pasted content..."
              }}
            </div>
          </details>
        </span>
      </div>
      <div v-if="isReportableAssistant" class="v2-message__actions">
        <v-btn
          icon
          size="x-small"
          variant="text"
          data-testid="copy-message-btn"
          :disabled="copied"
          :aria-label="copyAriaLabel"
          :title="copied ? copiedLabel : copyLabel"
          class="v2-message__copy-btn"
          @click="onCopy"
        >
          <v-icon size="x-small">
            {{ copied ? "mdi-check" : "mdi-content-copy" }}
          </v-icon>
        </v-btn>
        <AIContentReportButton
          compact
          :descriptor="reportDescriptor!"
          :reported="reported"
          @report="emit('report', reportDescriptor!)"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type {
  ChatV2AttachmentMetadata,
  ChatV2GeneratedImage,
  ChatV2GeneratedImageReference,
  ChatV2MessageMetadata,
  ChatV2MessageView,
} from "@/entityTypes/aiChatV2Types";
import type { ChatV2AtMentionMetadata } from "@/entityTypes/aiChatAtMentionTypes";
import type { ChatV2PastedBlockMetadata } from "@/entityTypes/pastedTextTypes";
import { MessageType } from "@/entityTypes/commonType";
import SkillApprovalCard from "@/views/components/aiChat/SkillApprovalCard.vue";
import AiChatV2StreamStatus from "./AiChatV2StreamStatus.vue";
import AiChatV2PlanApprovalCard from "./AiChatV2PlanApprovalCard.vue";
import AiArtifactCard from "@/views/components/aiArtifacts/AiArtifactCard.vue";
import SkillInstallCard from "./SkillInstallCard.vue";
import type { InstallSnapshot } from "@/entityTypes/skillInstallationTypes";
import OutboundEmailBatchCard from "@/views/components/outboundEmail/OutboundEmailBatchCard.vue";
import OutboundEmailReviewDialog from "@/views/components/outboundEmail/OutboundEmailReviewDialog.vue";
import {
  deriveOutboundBatchCardModel,
  type OutboundBatchCardModel,
} from "@/views/components/outboundEmail/outboundBatchCardModel";
import AIContentReportButton from "@/views/components/aiContentReport/AIContentReportButton.vue";
import AiChatToolResultViewer from "./AiChatToolResultViewer.vue";
import PluginArtifactCard from "./PluginArtifactCard.vue";
import type { PluginArtifactView } from "@/views/api/pluginArtifact";
import { buildChatV2Descriptor } from "@/views/components/aiContentReport/reportableOutput";
import type { ReportableOutputDescriptor } from "@/views/components/aiContentReport/reportableOutput";
import { AI_FILE_OPEN } from "@/config/channellist";
import { readPasteCache } from "@/views/api/aiChatV2";
import {
  buildPastedContentsFromBlocks,
  expandPastedTextForDisplay,
} from "@/service/pastedText/PastedTextDisplay";
import { windowInvoke } from "@/views/utils/apirequest";
import { localizeWorkspaceError } from "@/views/utils/workspaceErrorLocalization";

type Status = "idle" | "streaming" | "cancelled" | "error";
type ShellPreview = {
  command: string;
  cwd?: string;
  shell: string;
  timeout_ms: number;
};

const GENERATED_IMAGE_PROTOCOL = "aifetchly-generated-image:";

const props = defineProps<{
  message: ChatV2MessageView;
  status?: Status;
  errorMessage?: string;
  disabled?: boolean;
  workspaceRoot?: string;
  /** Global "Show reasoning" preference — gates whether the panel renders. */
  showReasoning?: boolean;
  /** True when this output was reported this session (parent-owned). */
  reported?: boolean;
  /**
   * True while this tool call has no matching result and the turn is still
   * running. A long tool otherwise looks idle until the result arrives.
   */
  toolAwaitingResult?: boolean;
}>();
const emit = defineEmits<{
  (
    e: "grant-permission",
    message: ChatV2MessageView,
    payload: { persistent: boolean }
  ): void;
  (e: "deny-permission", message: ChatV2MessageView): void;
  (e: "approve-plan"): void;
  (e: "reject-plan", feedback: string): void;
  (e: "request-plan-changes", feedback: string): void;
  (e: "open-artifact", artifactId: string): void;
  (e: "copy-artifact-html", artifactId: string): void;
  (e: "report", descriptor: ReportableOutputDescriptor): void;
  (
    e: "use-generated-image",
    reference: ChatV2GeneratedImageReference
  ): void;
  (
    e: "edit-generated-image",
    reference: ChatV2GeneratedImageReference
  ): void;
  (
    e: "save-generated-image",
    reference: ChatV2GeneratedImageReference
  ): void;
  (
    e: "save-all-generated-images",
    references: ChatV2GeneratedImageReference[]
  ): void;
  (
    e: "retry-generated-image-batch",
    payload: {
      references: ChatV2GeneratedImageReference[];
      instruction: string;
    }
  ): void;
  (e: "stop-batch"): void;
}>();
const { t, te } = useI18n();

const isPlanCard = computed(
  () => props.message.metadata?.planStateView !== undefined
);

// Report AI output (PRD §8.1). Only completed assistant text/image messages
// are reportable — not tool calls, tool results, user/system messages,
// streaming, errors, or EMPTY placeholders (PRD FR-1.2). Requires non-empty
// text and/or generated images so the action never appears on an empty
// assistant bubble. The dialog is hosted by the list parent
// (AiChatV2Messages) so only one instance exists per chat.
const isReportableAssistant = computed(() => {
  if (props.message.role !== "assistant") return false;
  if (props.message.messageType === MessageType.TOOL_CALL) return false;
  if (props.message.messageType === MessageType.TOOL_RESULT) return false;
  if (effectiveStatus.value !== "idle") return false;
  const hasText =
    typeof props.message.content === "string" && props.message.content.trim().length > 0;
  const hasImages =
    Array.isArray(props.message.metadata?.generatedImages) &&
    (props.message.metadata?.generatedImages as unknown[]).length > 0;
  return hasText || hasImages;
});
const reportDescriptor = computed(() =>
  isReportableAssistant.value ? buildChatV2Descriptor(props.message) : null
);

// Copy assistant output (mirrors the V1 AiChatBox copy affordance). Shows
// alongside the report button on completed assistant text/image messages.
// Flips to a check icon for 2s on success so the user sees confirmation.
const copied = ref(false);
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
const copyLabel = computed(
  () => t("aiChatV2.copy_message") || "Copy message"
);
const copiedLabel = computed(() => t("aiChatV2.copied") || "Copied");
const copyAriaLabel = computed(
  () => t("aiChatV2.copy_message_aria") || "Copy this AI response"
);

function plainTextFromMessage(content: string): string {
  // The assistant content may carry inline HTML (e.g. markdown-rendered
  // artifacts). Strip tags so the clipboard receives readable plain text,
  // matching the V1 handleCopyMessage behavior.
  const temp = document.createElement("div");
  temp.innerHTML = content;
  return (temp.textContent || temp.innerText || "").trim();
}

async function onCopy(): Promise<void> {
  if (copied.value) return;
  const content = props.message.content ?? "";
  const text = plainTextFromMessage(content);
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Fallback for environments without the async clipboard API.
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand("copy");
    } finally {
      document.body.removeChild(textarea);
    }
  }
  copied.value = true;
  if (copyResetTimer) clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    copied.value = false;
    copyResetTimer = null;
  }, 2000);
}

// Clear the pending copy-reset timer when the message bubble unmounts so the
// callback never touches reactive state of a destroyed component.
onBeforeUnmount(() => {
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
});

const messageShellClass = computed((): string[] => {
  const classes = [`v2-message--${props.message.role}`];
  if (props.message.messageType === MessageType.TOOL_CALL) {
    classes.push("v2-message--tool-call");
  } else if (props.message.messageType === MessageType.TOOL_RESULT) {
    classes.push("v2-message--tool-result");
  }
  return classes;
});

const roleLabel = computed(() => {
  if (props.message.role === "user") {
    return te("common.user") ? t("common.user") : "You";
  }
  if (props.message.role === "assistant") return "AI";
  return props.message.role;
});

const persistedErrorText = computed<string | undefined>(() => {
  if (props.message.role !== "assistant") return undefined;
  if (
    props.message.messageType === MessageType.TOOL_CALL ||
    props.message.messageType === MessageType.TOOL_RESULT
  ) {
    return undefined;
  }
  const raw = props.message.metadata?.error;
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  return localizeWorkspaceError(raw, (key) => t(key)).text;
});

function sameNotice(
  left: string | undefined,
  right: string | undefined
): boolean {
  const a = left?.trim() ?? "";
  const b = right?.trim() ?? "";
  return a.length > 0 && a === b;
}

/**
 * The bubble body already is the error notice. A second status line under
 * the same reply repeats it (subscription denial sets content and
 * metadata.error to the same sentence, and the transcript also forces
 * status="error").
 */
const contentRepeatsErrorNotice = computed((): boolean => {
  const content = props.message.content;
  const raw =
    typeof props.message.metadata?.error === "string"
      ? props.message.metadata.error
      : undefined;
  return (
    sameNotice(content, raw) ||
    sameNotice(content, persistedErrorText.value) ||
    sameNotice(content, props.errorMessage)
  );
});

const effectiveStatus = computed<Status>(() => {
  if (
    contentRepeatsErrorNotice.value &&
    (!props.status || props.status === "idle" || props.status === "error")
  ) {
    return "idle";
  }
  if (props.status && props.status !== "idle") {
    return props.status;
  }
  if (persistedErrorText.value) {
    return "error";
  }
  if (
    props.message.role === "assistant" &&
    props.message.messageType !== MessageType.TOOL_CALL &&
    props.message.messageType !== MessageType.TOOL_RESULT &&
    props.message.metadata?.cancelled === true
  ) {
    return "cancelled";
  }
  return "idle";
});
const effectiveErrorMessage = computed<string | undefined>(
  () => props.errorMessage || persistedErrorText.value
);
const disabled = computed(() => props.disabled ?? false);

const messageTime = computed(() => {
  const parsed = Date.parse(props.message.timestamp);
  if (Number.isNaN(parsed)) return "";
  return new Date(parsed).toLocaleString();
});

interface RenderableGeneratedImage {
  key: string;
  src: string;
  /** Position in `metadata.generatedImages` — the opaque reference index. */
  imageIndex: number;
  /** Always `props.message.id` — the opaque reference message id. */
  messageId: string;
  externalHref?: string;
  localPath?: string;
}

const useAsReferenceLabel = computed(
  (): string =>
    t("aiChatV2.generatedImageRefs.useAsReference") || "Use as reference"
);
const saveImageLabel = computed(
  (): string =>
    t("aiChatV2.generatedImageRefs.saveToWorkspace") || "Save to workspace"
);
const saveAllShortLabel = computed(
  (): string => t("aiChatV2.generatedImageRefs.saveAll") || "Save all"
);
const saveAllImagesLabel = computed(
  (): string =>
    t("aiChatV2.generatedImageRefs.saveAllToWorkspace") ||
    "Save all images to workspace"
);

const generatedImages = computed<RenderableGeneratedImage[]>(() => {
  return (props.message.metadata?.generatedImages ?? [])
    .map((image, index) => {
      const src = resolveGeneratedImageSource(image);
      return src
        ? {
            key: `${src}-${index}`,
            src,
            imageIndex: index,
            messageId: props.message.id,
            ...(isExternalImageUrl(src) ? { externalHref: src } : {}),
            ...(image.local_path ? { localPath: image.local_path } : {}),
          }
        : null;
    })
    .filter((image): image is RenderableGeneratedImage => image !== null);
});

function emitUseGeneratedImage(image: RenderableGeneratedImage): void {
  emit("use-generated-image", {
    messageId: image.messageId,
    imageIndex: image.imageIndex,
  });
}

function emitSaveGeneratedImage(image: RenderableGeneratedImage): void {
  emit("save-generated-image", {
    messageId: image.messageId,
    imageIndex: image.imageIndex,
  });
}

function emitSaveAllGeneratedImages(): void {
  const references: ChatV2GeneratedImageReference[] = generatedImages.value.map(
    (image): ChatV2GeneratedImageReference => ({
      messageId: image.messageId,
      imageIndex: image.imageIndex,
    })
  );
  emit("save-all-generated-images", references);
}

interface RenderableAttachment {
  key: string;
  fileName: string;
  previewDataUrl?: string;
}

/**
 * Type guard for a user attachment that is safe to render as an inline
 * `<img src>`. Requires `kind === "image"` AND a `data:image/...` preview.
 * The scheme check is the last line of defense: `previewDataUrl` is persisted
 * metadata trusted by the renderer, so a non-image `data:` URL (e.g.
 * `data:text/html`) must never reach an `<img src>` / clickable surface — it
 * falls through to the chip rendering instead.
 */
function isRenderableImageAttachment(
  att: ChatV2AttachmentMetadata
): att is ChatV2AttachmentMetadata & { previewDataUrl: string } {
  return (
    att.kind === "image" &&
    typeof att.previewDataUrl === "string" &&
    att.previewDataUrl.startsWith("data:image/")
  );
}

/**
 * User-sent image attachments with an inline preview. Only user messages
 * carry `metadata.attachments`; rendering the preview here lets the user see
 * exactly which image they sent, scrolling with the message history.
 */
const imageAttachments = computed<RenderableAttachment[]>(() => {
  if (props.message.role !== "user") return [];
  return (props.message.metadata?.attachments ?? [])
    .filter(isRenderableImageAttachment)
    .map((att, index) => ({
      key: `${att.fileName}-${index}`,
      fileName: att.fileName,
      previewDataUrl: att.previewDataUrl,
    }));
});

/**
 * Non-image attachments (documents) and any image whose preview is missing or
 * not a safe `data:image/` URL. Rendered as file chips so the user still sees
 * what they attached — the exact complement of {@link imageAttachments}.
 */
const fileAttachments = computed<RenderableAttachment[]>(() => {
  if (props.message.role !== "user") return [];
  return (props.message.metadata?.attachments ?? [])
    .filter((att) => !isRenderableImageAttachment(att))
    .map((att, index) => ({
      key: `${att.fileName}-${index}`,
      fileName: att.fileName,
    }));
});

function resolveGeneratedImageSource(
  image: ChatV2GeneratedImage
): string | null {
  if (image.url && isAllowedImageUrl(image.url)) {
    return image.url;
  }
  if (image.b64_json) {
    const mimeType =
      image.mime_type && image.mime_type.startsWith("image/")
        ? image.mime_type
        : "image/png";
    return `data:${mimeType};base64,${image.b64_json}`;
  }
  return null;
}

function isAllowedImageUrl(url: string): boolean {
  if (url.startsWith("data:image/")) {
    return true;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" ||
      parsed.protocol === "http:" ||
      parsed.protocol === GENERATED_IMAGE_PROTOCOL
    );
  } catch {
    return false;
  }
}

function isExternalImageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function openGeneratedImageFile(image: RenderableGeneratedImage): void {
  if (!image.localPath) return;
  windowInvoke(AI_FILE_OPEN, { filePath: image.localPath }).catch(
    (openErr: unknown) => {
      console.error("[ai-chat-v2] Failed to open generated image:", openErr);
    }
  );
}

const toolResult = computed<Record<string, unknown>>(
  () => props.message.metadata?.toolResult ?? {}
);

// Skill installation card (PRD §22.1): installer tool results carry an
// InstallSnapshot. A local override shadows the persisted metadata after
// in-card actions (approve/secret/cancel) so the card reflects the latest
// state without rewriting history rows.
const localInstallSnapshot = ref<InstallSnapshot | null>(null);
const isSkillInstallResult = computed(
  () =>
    String(props.message.metadata?.toolName || "").startsWith(
      "skill_install_"
    ) && typeof toolResult.value.sessionId === "string"
);
const installSnapshot = computed<InstallSnapshot>(() => {
  if (localInstallSnapshot.value) return localInstallSnapshot.value;
  const raw = toolResult.value as unknown as Partial<InstallSnapshot>;
  return {
    sessionId: String(raw.sessionId ?? ""),
    installationId:
      raw.installationId === null || raw.installationId === undefined
        ? null
        : String(raw.installationId),
    state: (raw.state ?? "requested") as InstallSnapshot["state"],
    nextAction: (raw.nextAction ?? "resume") as InstallSnapshot["nextAction"],
    planRevision:
      raw.planRevision === null || raw.planRevision === undefined
        ? null
        : String(raw.planRevision),
    safeSummary: String(raw.safeSummary ?? ""),
    recoverable: raw.recoverable !== false,
    ...(raw.errorCode ? { errorCode: String(raw.errorCode) } : {}),
    // P1-4: the installer tool result carries the safePlan alongside the
    // snapshot — pass it through so a reopened historical card renders the
    // same structured plan as the live card (refreshSnapshot re-fetches
    // authoritative state on mount, but the persisted plan is the
    // reviewable copy of record).
    ...(raw.safePlan && typeof raw.safePlan === "object"
      ? { safePlan: raw.safePlan as InstallSnapshot["safePlan"] }
      : {}),
  };
});
// ---------------------------------------------------------------------------
// Preserved tool output (recoverable large tool results).
//
// The four states the design requires to stay DISTINCT are surfaced separately:
// what the operation did, what we managed to preserve, whether the producer
// itself truncated, and whether the preview is complete. A storage failure is
// reported as an unavailable output while the tool status stays successful,
// because "the command ran but its output was not saved" is a different fact
// from "the command failed".
// ---------------------------------------------------------------------------
const viewerOpen = ref(false);
// UCS-08: separate open state for the viewer-only raw page capture.
const rawViewerOpen = ref(false);

interface UntrustedEnvelopeMetaView {
  readonly content_trust: string;
  readonly source_origin?: string;
  readonly taint_level?: "low" | "high";
  readonly injection_detected?: boolean;
  readonly injection_category?: string;
}

/** Envelope metadata block recorded by the untrusted-source tools. */
const envelopeMeta = computed<UntrustedEnvelopeMetaView | null>(() => {
  const candidate = props.message.metadata?.envelope;
  if (!candidate || typeof candidate !== "object") return null;
  const trust = (candidate as Record<string, unknown>).content_trust;
  if (trust !== "untrusted_external") return null;
  return candidate as UntrustedEnvelopeMetaView;
});

/** Viewer-only raw page id captured during extract/contacts reads. */
const viewerOutputId = computed<string | null>(() => {
  const value = props.message.metadata?.viewer_output_id;
  return typeof value === "string" && value.startsWith("out_") ? value : null;
});

function onToggleRawViewer(): void {
  rawViewerOpen.value = !rawViewerOpen.value;
}

/** UCS-18: compact per-run safety summary on scheduled assistant messages. */
const safetyDigest = computed<Record<string, unknown> | null>(() => {
  const value = props.message.metadata?.safetyDigest;
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
});

const safetyDigestLine = computed<string>(() => {
  const digest = safetyDigest.value;
  if (!digest) return "";
  const executed =
    (Number(digest.sinksExecuted && (digest.sinksExecuted as Record<string, unknown>).emailActions) || 0) +
    (Number(digest.sinksExecuted && (digest.sinksExecuted as Record<string, unknown>).fileWrites) || 0) +
    (Number(digest.sinksExecuted && (digest.sinksExecuted as Record<string, unknown>).other) || 0);
  return (
    t("aiChatV2.scheduledLoop.safetySummary", {
      sources: Number(digest.sourcesRead) || 0,
      warnings: Number(digest.injectionWarnings) || 0,
      executed,
      blocked:
        Array.isArray(digest.sinksBlocked) || Array.isArray(digest.sinksPaused)
          ? (Array.isArray(digest.sinksBlocked) ? digest.sinksBlocked.length : 0) +
            (Array.isArray(digest.sinksPaused) ? digest.sinksPaused.length : 0)
          : 0,
    }) || "Safety summary"
  );
});

/** U17: human-readable blocked/paused action rows from the run digest. */
const safetyDigestDetails = computed<string[]>(() => {
  const digest = safetyDigest.value;
  if (!digest) return [];
  const rows: string[] = [];
  const collect = (
    entries: unknown,
    label: string
  ): void => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const tool = typeof record.toolName === "string" ? record.toolName : "";
      const reason =
        typeof record.reason === "string" ? record.reason : "";
      if (tool.length > 0) {
        rows.push(reason.length > 0 ? `${label}: ${tool} (${reason})` : `${label}: ${tool}`);
      }
    }
  };
  collect(digest.sinksBlocked, "Blocked");
  collect(digest.sinksPaused, "Paused");
  return rows;
});

interface PreservedOutputView {
  readonly outputId: string;
  readonly stateLabel: string;
  readonly sizeLabel: string;
  readonly preview: string;
}

const preservedOutput = computed<PreservedOutputView | null>(() => {
  const meta = props.message.metadata;
  if (!meta) return null;
  const outputs = Array.isArray(meta.toolOutputRefs)
    ? (meta.toolOutputRefs as Array<Record<string, unknown>>)
    : [];
  const preservation = String(meta.toolOutputPreservation ?? "");
  const hasOutput = outputs.length > 0;
  // Only surface the card when the result was actually externalized, or when
  // preservation was attempted and failed (which is worth telling the user).
  if (!hasOutput && preservation !== "unavailable" && preservation !== "partial") {
    return null;
  }

  const first = outputs[0] ?? {};
  const outputId = typeof first.outputId === "string" ? first.outputId : "";
  const capturedBytes =
    typeof first.capturedBytes === "number" ? first.capturedBytes : 0;
  // Only report the PRODUCER's truncation when an actual descriptor says so.
  // With no descriptor at all we know nothing about the producer, and claiming
  // "the tool stopped early" there would invent a fact.
  const sourceCompleteness =
    typeof first.sourceCompleteness === "string"
      ? first.sourceCompleteness
      : "complete";

  let stateLabel: string;
  if (!hasOutput) {
    stateLabel =
      t("aiChatV2.toolOutput.unavailable") ||
      "The full output could not be saved";
  } else if (preservation === "partial") {
    stateLabel =
      t("aiChatV2.toolOutput.partial") || "Part of the output was saved";
  } else {
    stateLabel = t("aiChatV2.toolOutput.saved") || "Full output saved";
  }
  if (hasOutput && sourceCompleteness !== "complete") {
    stateLabel +=
      " · " +
      (t("aiChatV2.toolOutput.source_incomplete") ||
        "The tool itself stopped early, so this output may be missing content");
  }

  const sizeLabel = hasOutput
    ? `${t("aiChatV2.toolOutput.size") || "Saved size"}: ${formatBytes(capturedBytes)}`
    : "";

  const preview =
    typeof meta.toolOutputPreview === "string" ? meta.toolOutputPreview : "";

  return { outputId, stateLabel, sizeLabel, preview };
});

// ---------------------------------------------------------------------------
// Host-registered plugin result artifacts (design §13.4).
//
// The payload carries opaque `pa_…` ids from the host artifact store, never
// filesystem paths. Preview/save/delete go through the plugin-artifact IPC,
// which re-verifies conversation ownership in the main process. Only ids
// shaped here are rendered; foreign shapes are dropped, never guessed.
// ---------------------------------------------------------------------------
const pluginArtifacts = computed<PluginArtifactView[]>(() => {
  const rawList = props.message.metadata?.pluginArtifacts;
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  const out: PluginArtifactView[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    // Foreign shapes are dropped at runtime: traffic may be stale or hand-
    // edited, so narrow through unknown instead of trusting the declared
    // ChatV2PluginArtifactMetadata interface.
    const rec = raw as unknown as Record<string, unknown>;
    if (typeof rec.id !== "string" || !rec.id.startsWith("pa_")) continue;
    if (rec.format !== "json" && rec.format !== "csv") continue;
    if (
      typeof rec.recordCount !== "number" ||
      !Number.isFinite(rec.recordCount)
    ) {
      continue;
    }
    out.push({
      id: rec.id,
      format: rec.format,
      recordCount: rec.recordCount,
      ...(typeof rec.sizeBytes === "number" ? { sizeBytes: rec.sizeBytes } : {}),
      ...(typeof rec.createdAt === "string" ? { createdAt: rec.createdAt } : {}),
      ...(typeof rec.expiresAt === "string" ? { expiresAt: rec.expiresAt } : {}),
    });
  }
  return out;
});

/**
 * Best-effort bookkeeping after a plugin artifact was deleted through the
 * card: drop the descriptor from this message's metadata lists. Card-local
 * row hiding remains the visible part; this keeps live-state messages
 * consistent where the message objects are reactive.
 */
function onPluginArtifactDeleted(artifactId: string): void {
  const meta = props.message.metadata as
    | (ChatV2MessageMetadata & Record<string, unknown>)
    | undefined;
  if (!meta) return;
  if (Array.isArray(meta.pluginArtifacts)) {
    const filtered = meta.pluginArtifacts.filter((a) => a.id !== artifactId);
    meta.pluginArtifacts = filtered.length > 0 ? filtered : undefined;
  }
}

/**
 * Open the paged viewer, honouring the `ui` rollout flag.
 *
 * The flag is resolved by the MAIN process and reported on the descriptor, not
 * read from the renderer: the renderer has no Token-store access and must not be
 * the thing enforcing a rollout gate. When the flag is off the button does
 * nothing rather than opening a viewer the operator disabled - and the old
 * bounded content plus export are unaffected.
 */
async function onToggleViewer(): Promise<void> {
  const target = preservedOutput.value;
  if (!target?.outputId) return;
  if (viewerOpen.value) {
    viewerOpen.value = false;
    return;
  }
  try {
    const { getToolOutput } = await import("@/views/api/aiToolResult");
    const descriptor = await getToolOutput(
      String(props.message.conversationId),
      target.outputId
    );
    // A missing descriptor means the output is gone or unauthorized; do not
    // open an empty viewer.
    if (!descriptor?.viewerEnabled) return;
    viewerOpen.value = true;
  } catch {
    // Descriptor lookup failed: leave the viewer closed rather than showing an
    // error state in a button that is only supposed to open a panel.
  }
}


async function onExportPreserved(): Promise<void> {
  const target = preservedOutput.value;
  if (!target?.outputId) return;
  const { exportToolOutput } = await import("@/views/api/aiToolResult");
  try {
    await exportToolOutput(String(props.message.conversationId), target.outputId);
  } catch {
    // Export failure is reported by the viewer's own error surface; the card
    // itself must not claim the export succeeded.
  }
}

// ---------------------------------------------------------------------------
// Outbound-email batch summary (§18). When the draft_outbound_email_batch tool
// succeeds, its returned batch_id surfaces a review card inline in the chat
// result so the user can review/approve/send or see the direct-send outcome.
// The derivation is shared with the chat-first workspace transcript.
// ---------------------------------------------------------------------------
const outboundBatch = computed<OutboundBatchCardModel | null>(() =>
  deriveOutboundBatchCardModel(props.message)
);

const reviewOutboundBatchId = ref<number | null>(null);
const reviewDialogOpen = ref<boolean>(true);

// When the review dialog closes, clear the batch id so the card can be
// re-opened (and so a stale dialog does not linger after the batch changes).
watch(reviewDialogOpen, (open) => {
  if (!open) {
    reviewOutboundBatchId.value = null;
  }
});

// Map attach_local_images result codes to localized messages. Codes are stable
// English identifiers (PRD FR12); the UI shows the localized text.
const ATTACH_LOCAL_IMAGES_ERROR_KEY: Record<string, string> = {
  workspace_required: "workspaceRequired",
  invalid_arguments: "invalidArguments",
  image_limit_reached: "imageLimitReached",
  path_outside_workspace: "pathOutsideWorkspace",
  path_not_found: "pathNotFound",
  path_is_directory: "pathIsDirectory",
  image_file_too_large: "imageFileTooLarge",
  unsupported_image_type: "unsupportedImageType",
  image_signature_mismatch: "imageSignatureMismatch",
  image_dimensions_too_large: "imageDimensionsTooLarge",
  image_payload_too_large: "imagePayloadTooLarge",
  image_processing_failed: "imageProcessingFailed",
  permission_denied: "permissionDenied",
  cancelled: "cancelled",
};
const attachLocalImagesErrorLabel = computed((): string => {
  if (String(props.message.metadata?.toolName || "") !== "attach_local_images") {
    return "";
  }
  const code = String(toolResult.value.code ?? "");
  if (!code) return "";
  const suffix = ATTACH_LOCAL_IMAGES_ERROR_KEY[code];
  if (!suffix) return "";
  return t(`aiChatV2.imageTool.errors.${suffix}`) || "";
});

interface ToolProgressView {
  phase: string;
  message?: string;
  progress: number | null;
  partialCount: number | null;
  expectedCount: number | null;
  updatedAt: number;
}

const toolProgress = computed<ToolProgressView | null>(() => {
  const meta = props.message.metadata as
    | { toolProgress?: ToolProgressView }
    | undefined;
  return meta?.toolProgress ?? null;
});

const showToolRunningBadge = computed(
  (): boolean =>
    props.toolAwaitingResult === true || toolProgress.value !== null
);

const toolRunningLabel = computed((): string => {
  const message = toolProgress.value?.message;
  if (typeof message === "string" && message.trim().length > 0) {
    return message;
  }
  return t("aiChatV2.tool_running") || "Running...";
});

const toolProgressHasCounts = computed((): boolean => {
  const progress = toolProgress.value;
  if (!progress) return false;
  return (
    typeof progress.partialCount === "number" &&
    typeof progress.expectedCount === "number"
  );
});

const needsPermissionPrompt = computed(
  () => toolResult.value.needsPermissionPrompt === true
);
const executionPending = computed(
  () => toolResult.value.executionPending === true
);

const reasoningText = computed(
  () => props.message.metadata?.reasoning?.content?.trim() ?? ""
);

/** Max characters of the collapsed-state one-line reasoning preview. */
const REASONING_PREVIEW_MAX_CHARS = 120;

/**
 * Collapsed-state preview: the full reasoning text takes too much vertical
 * space in the workspace transcript, so the summary shows only the first
 * non-empty line, hard-truncated. Expanding reveals the complete text
 * (not clipped by this length).
 */
const reasoningPreview = computed(() => {
  const firstLine =
    reasoningText.value
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  return firstLine.length > REASONING_PREVIEW_MAX_CHARS
    ? `${firstLine.slice(0, REASONING_PREVIEW_MAX_CHARS)}…`
    : firstLine;
});

/**
 * Display content with pasted-text references expanded (§13.3 preview):
 * inline blocks render directly; hashed blocks expand once their cached
 * body loads. The raw placeholder ([Pasted text #N ...]) never shows when
 * the body is available.
 */
const pastedBlocksFromMeta = computed<readonly ChatV2PastedBlockMetadata[]>(
  () => {
    if (props.message.role !== "user") return [];
    const meta = props.message.metadata as
      | { pastedBlocks?: ChatV2PastedBlockMetadata[] }
      | undefined;
    return meta?.pastedBlocks ?? [];
  }
);
const readyPasteByHash = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const [hash, state] of Object.entries(pastePreviewByHash.value)) {
    if (state.status === "ready") {
      out[hash] = state.content;
    }
  }
  return out;
});
const displayContent = computed((): string => {
  const raw = props.message.content ?? "";
  if (props.message.role !== "user") return raw;
  return expandPastedTextForDisplay(
    raw,
    buildPastedContentsFromBlocks(
      pastedBlocksFromMeta.value,
      readyPasteByHash.value
    )
  );
});

// Prefetch hashed paste bodies on mount so the bubble expands without a
// details toggle (the toggle path still refreshes on demand).
onMounted(() => {
  for (const chip of pastedChips.value) {
    if (!chip.contentHash || chip.inlineContent) continue;
    void onPasteDetailsToggle(chip, true);
  }
});
/**
 * Direction marker segments (FR-29/30): the persisted assistant row carries
 * metadata.directionTransitions[].contentOffset — split the visible content
 * there and insert a localized marker. Presentation-only: the marker text
 * never enters model context.
 */
const directionSegments = computed<string[]>(() => {
  const content = props.message.content ?? "";
  const transitions = props.message.metadata?.directionTransitions;
  if (!transitions || transitions.length === 0) return [content];
  const offsets = [...transitions]
    .map((transition) => transition.contentOffset)
    .filter((offset) => offset > 0 && offset < content.length)
    .sort((a, b) => a - b);
  if (offsets.length === 0) return [content];
  const segments: string[] = [];
  let previous = 0;
  for (const offset of offsets) {
    segments.push(content.slice(previous, offset));
    previous = offset;
  }
  segments.push(content.slice(previous));
  return segments;
});

const hasReasoning = computed(
  () =>
    props.message.role === "assistant" &&
    props.showReasoning === true &&
    reasoningText.value.length > 0
);

const shellPreview = computed<ShellPreview | undefined>(() => {
  const preview = toolResult.value.shellPreview;
  if (!preview || typeof preview !== "object") {
    return undefined;
  }
  const shellData = preview as Record<string, unknown>;
  if (
    typeof shellData.command !== "string" ||
    typeof shellData.shell !== "string" ||
    typeof shellData.timeout_ms !== "number"
  ) {
    return undefined;
  }
  return {
    command: shellData.command,
    cwd: typeof shellData.cwd === "string" ? shellData.cwd : undefined,
    shell: shellData.shell,
    timeout_ms: shellData.timeout_ms,
  };
});

// Metadata-only file-transfer preview for the approval card (attach_local_images).
const permissionPreview = computed(() => {
  const preview = toolResult.value.permissionPreview;
  if (!preview || typeof preview !== "object") return undefined;
  const data = preview as Record<string, unknown>;
  if (
    typeof data.titleKey !== "string" ||
    typeof data.descriptionKey !== "string" ||
    typeof data.destinationLabel !== "string" ||
    !Array.isArray(data.items)
  ) {
    return undefined;
  }
  return {
    kind: "file_transfer" as const,
    titleKey: data.titleKey,
    descriptionKey: data.descriptionKey,
    destinationLabel: data.destinationLabel,
    items: (data.items as readonly unknown[]).filter(
      (i): i is string => typeof i === "string"
    ),
  };
});

// Compact metadata-only rows for a successful attach_local_images result.
// Renders prepared-image metadata only — never bytes, data URLs, or previews
// from local paths (the user did not approve those for rendering).
interface AttachLocalImageRow {
  file_name: string;
  mime_type: string;
  width: number;
  height: number;
  prepared_size_bytes: number;
}
const attachLocalImagesAttachments = computed<AttachLocalImageRow[]>(() => {
  if (String(props.message.metadata?.toolName || "") !== "attach_local_images") {
    return [];
  }
  const attachments = toolResult.value.attachments;
  if (!Array.isArray(attachments)) return [];
  return attachments
    .map((a): AttachLocalImageRow | undefined => {
      if (!a || typeof a !== "object") return undefined;
      const r = a as Record<string, unknown>;
      if (
        typeof r.file_name !== "string" ||
        typeof r.mime_type !== "string" ||
        typeof r.width !== "number" ||
        typeof r.height !== "number" ||
        typeof r.prepared_size_bytes !== "number"
      ) {
        return undefined;
      }
      return {
        file_name: r.file_name,
        mime_type: r.mime_type,
        width: r.width,
        height: r.height,
        prepared_size_bytes: r.prepared_size_bytes,
      };
    })
    .filter((x): x is AttachLocalImageRow => x !== undefined);
});

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Batch progress card for process_artifact_batch results. Renders aggregate
// counters plus an expandable per-item failure list. Trust boundary: only
// counters, statuses, error strings and safe identity labels are read —
// outputImages/base64 bytes and absolute paths are never surfaced.
const BATCH_TOOL_NAME = "process_artifact_batch";
const GENERATED_IMAGE_ERROR_KEY_PREFIX = "generated_image_";
const BATCH_RESULT_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "partial",
  "failed",
  "cancelled",
]);

interface BatchFailureRowView {
  readonly label: string;
  readonly errorText: string;
}

interface BatchProgressView {
  readonly status: string;
  readonly requestedCount: number;
  readonly completedCount: number;
  readonly concurrency: number;
  readonly failures: readonly BatchFailureRowView[];
  /** Safe instruction echo (≤500 chars) for the Retry-failed action. */
  readonly instruction: string;
  /** Failed/cancelled generated-image references, in input order. */
  readonly retryableReferences: readonly ChatV2GeneratedImageReference[];
}

function asNonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

/** A record is batch-shaped when it carries a recognized aggregate status. */
function isBatchShapedRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  // Capture the status read so the Set-membership call sees the string the
  // typeof guard proved (re-reading the property loses the narrowing).
  const status = (value as Record<string, unknown>).status;
  return typeof status === "string" && BATCH_RESULT_STATUSES.has(status);
}

/**
 * Unwrap the serialized batch payload. The settled `process_artifact_batch`
 * result is externalized by design (SlimmedOutput: no inlined outputs in the
 * durable tool_result), so the batch record rides in the first
 * `toolOutputRefs[].toolOutputPreview` JSON string. Preview content is
 * already producer-sanitized, but unwrapping is still defensive: anything
 * that does not parse into a batch-shaped record is rejected.
 */
function deserializeBatchRecord(
  result: Record<string, unknown>
): Record<string, unknown> | null {
  // Route the guard through an `unknown` alias: narrowing Record<string,
  // unknown> by its own type predicate would leave the fall-through branch
  // typed `never` and break the property reads below.
  const input: unknown = result;
  if (isBatchShapedRecord(input)) return input;
  const candidates: readonly unknown[] = [
    ...(Array.isArray(result.toolOutputRefs) ? result.toolOutputRefs : []),
    ...(Array.isArray(result.outputRefs) ? result.outputRefs : []),
    typeof result.toolOutputPreview === "string"
      ? result.toolOutputPreview
      : null,
    typeof result.preview === "string" ? result.preview : null,
  ];
  for (const candidate of candidates) {
    let preview: string | null = null;
    if (typeof candidate === "string") {
      preview = candidate;
    } else if (
      candidate &&
      typeof candidate === "object" &&
      typeof (candidate as Record<string, unknown>).toolOutputPreview ===
        "string"
    ) {
      preview = (candidate as Record<string, unknown>)
        .toolOutputPreview as string;
    }
    if (!preview) continue;
    try {
      const parsed = JSON.parse(preview) as unknown;
      if (isBatchShapedRecord(parsed)) return parsed;
    } catch {
      // Not JSON — skip this preview rather than guessing at its content.
    }
  }
  return null;
}

/** Workspace-file items are identified by file name only — never the path. */
function pathBaseName(path: string): string {
  const segments = path.split(/[/\\]/).filter((segment) => segment.length > 0);
  const last = segments[segments.length - 1];
  return last && last.length > 0 ? last : path;
}

/**
 * Safe item label: workspace files show their base name; generated-image
 * references are opaque, so they fall back to the order position "#N".
 */
function batchItemLabel(input: unknown, orderPosition: number): string {
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    if (
      record.kind === "workspace_file" &&
      typeof record.path === "string" &&
      record.path.length > 0
    ) {
      return pathBaseName(record.path);
    }
  }
  return `#${orderPosition}`;
}

function translatedBatchError(errorCode: string): string {
  if (!errorCode.startsWith(GENERATED_IMAGE_ERROR_KEY_PREFIX)) return "";
  const key = `aiChatV2.generatedImageRefs.errors.${errorCode}`;
  return te(key) ? t(key) : "";
}

const batchProgressView = computed<BatchProgressView | null>(() => {
  if (String(props.message.metadata?.toolName || "") !== BATCH_TOOL_NAME) {
    return null;
  }
  const result = toolResult.value;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return null;
  }
  const unwrapped = deserializeBatchRecord(result);
  if (!unwrapped) {
    return null;
  }
  const record = unwrapped;
  const status =
    typeof record.status === "string" && BATCH_RESULT_STATUSES.has(record.status)
      ? record.status
      : null;
  const requestedCount = asNonNegativeInteger(record.requestedCount);
  const completedCount = asNonNegativeInteger(record.completedCount);
  const concurrency = asNonNegativeInteger(record.concurrency);
  if (
    status === null ||
    requestedCount === null ||
    completedCount === null ||
    concurrency === null
  ) {
    return null;
  }
  const items: readonly unknown[] = Array.isArray(record.items)
    ? record.items
    : [];
  const failures: BatchFailureRowView[] = [];
  const retryableReferences: ChatV2GeneratedImageReference[] = [];
  items.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const itemRecord = item as Record<string, unknown>;
    if (
      itemRecord.status !== "failed" &&
      itemRecord.status !== "cancelled"
    ) {
      return;
    }
    // Retry-failed only applies to generated-image inputs: opaque references
    // can be resubmitted via the trusted batch channel, while workspace files
    // keep their model-driven flow.
    const retryReference = retryableReferenceFromInput(itemRecord.input);
    if (retryReference) {
      retryableReferences.push(retryReference);
    }
    const errorCode =
      typeof itemRecord.errorCode === "string" ? itemRecord.errorCode : "";
    let errorText = translatedBatchError(errorCode);
    if (
      !errorText &&
      typeof itemRecord.error === "string" &&
      itemRecord.error.trim().length > 0
    ) {
      errorText = itemRecord.error.trim();
    }
    if (!errorText) {
      errorText = t(
        `aiChatV2.generatedImageRefs.errors.${
          itemRecord.status === "cancelled"
            ? "generated_image_batch_cancelled"
            : "generated_image_batch_partial"
        }`
      );
    }
    failures.push({
      label: batchItemLabel(itemRecord.input, index + 1),
      errorText,
    });
  });
  const instruction =
    typeof record.instruction === "string" ? record.instruction.trim() : "";
  return {
    status,
    requestedCount,
    completedCount,
    concurrency,
    failures,
    instruction,
    retryableReferences,
  };
});

/** Extract a valid opaque reference from a failed item input, or null. */
function retryableReferenceFromInput(
  input: unknown
): ChatV2GeneratedImageReference | null {
  if (!input || typeof input !== "object") return null;
  const inputRecord = input as Record<string, unknown>;
  if (inputRecord.kind !== "generated_image") return null;
  const reference = inputRecord.reference;
  if (!reference || typeof reference !== "object") return null;
  const refRecord = reference as Record<string, unknown>;
  if (
    typeof refRecord.messageId !== "string" ||
    refRecord.messageId.length === 0
  ) {
    return null;
  }
  if (
    typeof refRecord.imageIndex !== "number" ||
    !Number.isInteger(refRecord.imageIndex) ||
    refRecord.imageIndex < 0
  ) {
    return null;
  }
  return { messageId: refRecord.messageId, imageIndex: refRecord.imageIndex };
}

/** True for the batch tool_call card (async execution in flight, carries
 *  live toolProgress) OR a pending batch tool_result. */
const isBatchToolCard = computed(
  () =>
    (props.message.messageType === MessageType.TOOL_CALL ||
      props.message.messageType === MessageType.TOOL_RESULT) &&
    String(props.message.metadata?.toolName || "") === BATCH_TOOL_NAME &&
    !needsPermissionPrompt.value
);

/** Stop renders while the batch tool is still executing: either a tool_call
 *  card with live progress (the async-job phase), or a tool_result card that
 *  is still pending. NOTE: the card-level `disabled` prop mirrors isStreaming
 *  — exactly the state in which Stop must stay clickable — so it is
 *  deliberately NOT part of this condition. */
const batchStopAvailable = computed(
  () =>
    isBatchToolCard.value &&
    (executionPending.value || toolProgress.value !== null)
);

/** Retry renders only on a settled batch with retryable generated refs and a
 * usable instruction echo; successful items are never included. */
const batchRetryAvailable = computed(() => {
  const view = batchProgressView.value;
  return (
    view !== null &&
    !executionPending.value &&
    view.retryableReferences.length > 0 &&
    view.instruction.length > 0
  );
});

function emitRetryGeneratedImageBatch(): void {
  const view = batchProgressView.value;
  if (!view || view.retryableReferences.length === 0) return;
  emit("retry-generated-image-batch", {
    references: [...view.retryableReferences],
    instruction: view.instruction,
  });
}

interface MentionChip {
  variant: "resolved" | "warning";
  icon: string;
  label: string;
  reason?: string;
}

function mentionChipLabel(m: ChatV2AtMentionMetadata): string {
  let label = m.relativePath;
  if (m.kind === "directory" && !label.endsWith("/")) label += "/";
  if (m.lineStart) {
    label +=
      m.lineEnd && m.lineEnd !== m.lineStart
        ? ` L${m.lineStart}-${m.lineEnd}`
        : ` L${m.lineStart}`;
  }
  return label;
}

function mentionWarningReason(
  status: ChatV2AtMentionMetadata["status"]
): string | undefined {
  switch (status) {
    case "missing":
      return (
        t("aiChatV2.atMentions.fileNotFound") ||
        "File not found in this workspace."
      );
    case "rejected":
      return (
        t("aiChatV2.atMentions.outsideWorkspace") ||
        "Mention is outside the approved workspace."
      );
    case "invalid_line_range":
      return (
        t("aiChatV2.atMentions.invalidLineRange") ||
        "Line range must start before it ends."
      );
    case "binary":
      return t("aiChatV2.atMentions.binaryFile") || "Binary file";
    case "too_large":
      return t("aiChatV2.atMentions.tooLarge") || "File is too large to include.";
    case "workspace_required":
      return (
        t("aiChatV2.atMentions.noWorkspace") ||
        "Choose a workspace to mention files."
      );
    case "too_many_mentions":
      return (
        t("aiChatV2.atMentions.tooManyMentions") || "Too many mentions."
      );
    default:
      return "Could not be resolved.";
  }
}

const mentionChips = computed<MentionChip[]>(() => {
  if (props.message.role !== "user") return [];
  const meta = props.message.metadata as
    | { atMentions?: ChatV2AtMentionMetadata[] }
    | undefined;
  const mentions = meta?.atMentions;
  if (!mentions || mentions.length === 0) return [];
  return mentions.map(
    (m): MentionChip => {
      const label = mentionChipLabel(m);
      if (m.status === "resolved") {
        return {
          variant: "resolved",
          icon:
            m.kind === "directory"
              ? "mdi-folder-outline"
              : "mdi-file-document-outline",
          label,
        };
      }
      return {
        variant: "warning",
        icon: "mdi-alert-circle-outline",
        label,
        reason: mentionWarningReason(m.status),
      };
    }
  );
});

type PastePreviewState =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "missing" };

interface PastedChip {
  readonly id: number;
  readonly kind: ChatV2PastedBlockMetadata["kind"];
  readonly lineCount: number;
  readonly icon: string;
  readonly label: string;
  readonly inlineContent?: string;
  readonly contentHash?: string;
  readonly hasPreview: boolean;
}

const pastePreviewByHash = ref<Record<string, PastePreviewState>>({});

/** Narrow ready paste preview content for template use (union-safe). */
function pastePreviewContent(contentHash: string): string | null {
  const state = pastePreviewByHash.value[contentHash];
  return state?.status === "ready" ? state.content : null;
}

function pastedChipLabel(id: number, lineCount: number): string {
  return (
    t("aiChatV2.pastedText.chip_label", { id, lines: lineCount }) ||
    `Pasted text #${id} · ${lineCount} lines`
  );
}

function pastedTruncatedChipLabel(id: number, lineCount: number): string {
  return (
    t("aiChatV2.pastedText.truncated_chip_label", { id, lines: lineCount }) ||
    `Pasted text #${id} · ${lineCount} lines`
  );
}

async function onPasteDetailsToggle(
  chip: PastedChip,
  open: boolean
): Promise<void> {
  if (!open) return;
  if (chip.inlineContent) return; // inline previews are already present
  if (!chip.contentHash) return;

  // Already fetched (ready/loading/missing).
  if (pastePreviewByHash.value[chip.contentHash]) return;

  pastePreviewByHash.value[chip.contentHash] = { status: "loading" };
  try {
    const content = await readPasteCache(chip.contentHash);
    pastePreviewByHash.value[chip.contentHash] = content
      ? { status: "ready", content }
      : { status: "missing" };
  } catch (err) {
    console.error("[ai-chat-v2] readPasteCache failed:", err);
    pastePreviewByHash.value[chip.contentHash] = { status: "missing" };
  }
}

const pastedChips = computed<PastedChip[]>(() => {
  if (props.message.role !== "user") return [];
  const meta = props.message.metadata as
    | { pastedBlocks?: ChatV2PastedBlockMetadata[] }
    | undefined;
  const blocks = meta?.pastedBlocks;
  if (!blocks || blocks.length === 0) return [];

  return blocks.map((b): PastedChip => {
    const label =
      b.kind === "truncated"
        ? pastedTruncatedChipLabel(b.id, b.lineCount)
        : pastedChipLabel(b.id, b.lineCount);
    const icon = b.kind === "truncated" ? "mdi-alert-circle-outline" : "mdi-file-document-outline";
    const hasPreview =
      typeof b.inlineContent === "string" ||
      typeof b.contentHash === "string";
    return {
      id: b.id,
      kind: b.kind,
      lineCount: b.lineCount,
      icon,
      label,
      inlineContent: b.inlineContent,
      contentHash: b.contentHash,
      hasPreview,
    };
  });
});
</script>

<style scoped>
.v2-message {
  display: flex;
  margin: 8px 0;
  /* Poor-man's virtualization (no new dependency): the browser skips layout
     and paint for any message currently off-screen. With 1000+ messages this
     keeps initial render and memory bounded to what is visible instead of the
     whole history. `contain-intrinsic-size` supplies a placeholder height so
     the scrollbar is sized correctly before a message is scrolled into view;
     the browser corrects the real height the moment it renders the message.
     The streaming message (last child) is always on-screen, so this never
     delays token paint.
     Do not use the `auto` keyword here. It remembers the last laid-out size,
     and a row skipped before it has height is remembered as 0px. Those rows
     then take no space, never intersect the scrollport, and stay blank.
     Tool calls and results sit between the user prompt and the assistant
     reply, so they were the rows that disappeared. */
  content-visibility: auto;
  contain-intrinsic-size: 120px;
}
.v2-message--tool-call,
.v2-message--tool-result {
  content-visibility: visible;
  contain-intrinsic-size: none;
}
.v2-message--plan {
  justify-content: stretch;
}
.v2-message--user {
  justify-content: flex-end;
}
.v2-message--assistant,
.v2-message--system,
.v2-message--tool {
  justify-content: flex-start;
}
.v2-message__bubble {
  max-width: 80%;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.04);
  word-break: break-word;
}
.v2-message__report {
  margin-top: 4px;
  display: flex;
  align-items: center;
}
.v2-message--user .v2-message__bubble {
  background: rgba(25, 118, 210, 0.12);
}
.v2-message__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
  opacity: 0.6;
  margin-bottom: 4px;
}
.v2-message--user .v2-message__meta {
  justify-content: flex-end;
}
.v2-message__role {
  font-weight: 600;
}
.v2-message__time {
  white-space: nowrap;
}
.v2-message__content {
  white-space: pre-wrap;
  line-height: 1.45;
  font-size: var(--app-chat-font-size, 14px);
}
.v2-message__reasoning {
  margin-top: 8px;
  padding: 8px;
  border-left: 3px solid rgba(var(--v-theme-primary), 0.45);
  background: rgba(var(--v-theme-primary), 0.06);
  border-radius: 6px;
}
.v2-message__reasoning summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 4px;
  /* The custom chevron icon conveys the open state; hide the native marker. */
  list-style: none;
}
.v2-message__reasoning summary::-webkit-details-marker {
  display: none;
}
/* Collapsed-state preview: one muted, ellipsized line of reasoning. */
.v2-message__reasoning-preview {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
  color: rgba(var(--v-theme-on-surface), 0.6);
}
.v2-message__reasoning-chevron {
  flex-shrink: 0;
  transition: transform 0.15s ease;
}
.v2-message__reasoning[open] .v2-message__reasoning-chevron {
  transform: rotate(90deg);
}
.v2-message__reasoning-content {
  margin-top: 6px;
  white-space: pre-wrap;
  max-height: 220px;
  overflow: auto;
  font-size: var(--app-chat-font-size, 14px);
  line-height: 1.45;
}
.v2-message__images {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 8px;
  margin-top: 8px;
  max-width: min(520px, 100%);
}
.v2-message__image-link {
  display: block;
  overflow: hidden;
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.7);
}
.v2-message__image-button {
  /* Chromium shrink-wraps <button> even when display:block, so the inner
     width:100% image would resolve against the button's content width and
     render at its natural pixel size. Stretch the wrapper to the tile. */
  width: 100%;
  padding: 0;
  color: inherit;
  cursor: pointer;
  appearance: none;
}
.v2-message__image-button:disabled {
  cursor: default;
}
.v2-message__image {
  display: block;
  width: 100%;
  height: auto;
  max-height: 360px;
  object-fit: contain;
}
.v2-message__generated-image {
  position: relative;
}
.v2-message__generated-image-index {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 1;
  /* Decorative numbering only (aria-hidden): never intercept clicks that
     land on the action buttons underneath when a tile collapses. */
  pointer-events: none;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}
.v2-message__images-toolbar {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
}
.v2-message__image-actions {
  display: flex;
  gap: 4px;
  margin-top: 4px;
}
.v2-message__image-action-btn,
.v2-message__save-all-images-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.16);
  border-radius: 6px;
  background: rgba(var(--v-theme-surface), 0.72);
  color: rgba(var(--v-theme-on-surface), 0.78);
  cursor: pointer;
}
.v2-message__image-action-btn {
  width: 28px;
  height: 28px;
  padding: 0;
}
.v2-message__save-all-images-btn {
  gap: 4px;
  height: 26px;
  padding: 0 8px 0 6px;
  font-size: 12px;
  line-height: 1;
}
.v2-message__image-action-btn:hover,
.v2-message__image-action-btn:focus-visible,
.v2-message__save-all-images-btn:hover,
.v2-message__save-all-images-btn:focus-visible {
  background: rgba(var(--v-theme-primary), 0.12);
  border-color: rgba(var(--v-theme-primary), 0.4);
  color: rgb(var(--v-theme-primary));
  outline: none;
}
.v2-message__image-action-btn:focus-visible,
.v2-message__save-all-images-btn:focus-visible {
  box-shadow: 0 0 0 2px rgba(var(--v-theme-primary), 0.35);
}
/* User-sent attachment previews. Images use a smaller max-height than
   AI-generated images so multi-attachment user bubbles stay compact. */
.v2-message__attachments {
  margin-top: 8px;
}
.v2-message__attachments--images {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 200px));
  gap: 8px;
  max-width: min(440px, 100%);
}
.v2-message__attachments--docs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.v2-message__attachment-image {
  display: block;
  width: 100%;
  height: auto;
  max-height: 200px;
  object-fit: cover;
}
.v2-message__tool-header {
  display: flex;
  align-items: center;
  margin-bottom: 6px;
}
.tool-progress-badge {
  margin-left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.v2-message__tool-field {
  display: flex;
  gap: 6px;
  font-size: 13px;
  margin-bottom: 6px;
}
.v2-message__tool-error {
  color: rgb(var(--v-theme-error));
  margin-bottom: 6px;
  white-space: pre-wrap;
}
.v2-message__attachments {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 4px 0 6px;
}
.v2-message__attachment-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
}
.v2-message__attachment-name {
  font-weight: 600;
  word-break: break-all;
}
.v2-message__attachment-meta {
  color: rgba(var(--v-theme-on-surface), 0.6);
  white-space: nowrap;
}
.v2-message__details summary {
  cursor: pointer;
  font-size: 13px;
  margin-bottom: 4px;
}
.v2-message__details pre {
  margin: 0;
  white-space: pre-wrap;
  font-size: 12px;
}
.v2-message__batch-progress {
  margin-top: 6px;
}
.v2-message__batch-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.v2-message__batch-status {
  padding: 0 6px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.08);
  font-family: monospace;
  font-size: 11px;
}
.v2-message__batch-failures {
  margin-top: 4px;
}
.v2-message__batch-failures summary {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
}
.v2-message__batch-failure-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 3px;
  font-size: 12px;
}
.v2-message__batch-item-label {
  font-family: monospace;
  white-space: nowrap;
}
.v2-message__batch-error {
  color: rgb(var(--v-theme-error));
}
.v2-message__mentions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
.v2-mention-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 11px;
  background: rgba(25, 118, 210, 0.12);
  color: rgba(0, 0, 0, 0.7);
}
.v2-mention-chip--warning {
  background: rgba(var(--v-theme-error), 0.12);
}
.v2-mention-chip__label {
  font-family: monospace;
}
.v2-mention-chip__reason {
  opacity: 0.75;
  font-size: 10px;
}
</style>

<style>
/* Teleported overlay. Theme pairs a light surface-variant background with a
   near-white on-surface-variant, so the default tip is a grey box with no
   readable label. Pin contrast here. */
.v2-message__image-tip.v-overlay__content {
  background: rgb(var(--v-theme-on-surface)) !important;
  color: rgb(var(--v-theme-surface)) !important;
  font-size: 12px !important;
  line-height: 1.35 !important;
  opacity: 1 !important;
}
</style>
