<template>
  <div
    ref="composerRoot"
    class="v2-composer"
    :class="workspaceLayout ? 'v2-composer--workspace app-theme-scope' : undefined"
    :data-testid="workspaceLayout ? 'chat-composer-panel' : undefined"
  >
    <div v-if="$slots.workspace" class="v2-composer__workspace">
      <slot name="workspace" />
    </div>
    <div class="v2-composer__mention">
      <AiChatV2AtMentionSuggestions
        v-if="atMentionOpen"
        :suggestions="atMentionSuggestions"
        :highlighted-index="atMentionHighlightedIndex"
        :workspace-required="atMentionWorkspaceRequired"
        :aria-label="
          t('aiChatV2.atMentions.ariaLabel') || 'Mention workspace files'
        "
        @select="onAtMentionSelect"
        @highlight="(i: number) => (atMentionHighlightedIndex = i)"
        @request-workspace="emit('request-workspace')"
      />
    </div>
    <!-- Slash command suggestions dropdown -->
    <AiChatV2SlashSuggestions
      :commands="slashCommands"
      :highlighted-index="slashHighlightedIndex"
      :open="slashOpen"
      @select="onSlashSelect"
      @highlight="onSlashHighlight"
      @close="closeSlash"
    />

    <!-- File notice (error/warning inline) -->
    <v-slide-y-reverse-transition>
      <div v-if="fileNotice" class="v2-composer__notice">
        <v-icon size="x-small" color="warning" class="mr-1">mdi-alert-circle-outline</v-icon>
        {{ fileNotice }}
      </div>
    </v-slide-y-reverse-transition>

    <!-- Generated-image reference tray (conversation artifacts, ordered) -->
    <div v-if="selectedGeneratedImages.length > 0" class="v2-composer__generated-refs" data-testid="ai-chat-generated-ref-tray">
      <div class="v2-composer__generated-refs-title">
        <v-icon size="x-small" class="mr-1">mdi-image-multiple-outline</v-icon>
        {{ t("aiChatV2.generatedImageRefs.referenceTrayTitle") || "Reference images" }}
        <v-btn
          icon
          size="x-small"
          variant="text"
          data-testid="ai-chat-generated-ref-clear"
          :aria-label="t('aiChatV2.generatedImageRefs.clearAll') || 'Clear all'"
          :title="t('aiChatV2.generatedImageRefs.clearAll') || 'Clear all'"
          @click="onClearGeneratedImages"
        >
          <v-icon size="x-small">mdi-close-circle-outline</v-icon>
        </v-btn>
      </div>
      <div
        v-for="(item, idx) in selectedGeneratedImages"
        :key="`${item.reference.messageId}:${item.reference.imageIndex}`"
        class="v2-composer__generated-ref-chip"
        data-testid="ai-chat-generated-ref-chip"
      >
        <span class="v2-composer__generated-ref-badge">{{ idx + 1 }}</span>
        <img
          v-if="item.thumbUrl"
          :src="item.thumbUrl"
          :alt="item.fileName || t('aiChatV2.generatedImageRefs.referenceTrayTitle') || 'Reference image'"
          class="v2-composer__generated-ref-thumb"
        />
        <v-icon v-else size="small">mdi-image-outline</v-icon>
        <span v-if="item.fileName" class="v2-composer__generated-ref-name">{{ item.fileName }}</span>
        <v-btn
          icon
          size="x-small"
          variant="text"
          :disabled="idx === 0"
          :aria-label="t('aiChatV2.generatedImageRefs.moveUp') || 'Move up'"
          :title="t('aiChatV2.generatedImageRefs.moveUp') || 'Move up'"
          @click="onMoveGeneratedImage(idx, -1)"
        >
          <v-icon size="x-small">mdi-arrow-up</v-icon>
        </v-btn>
        <v-btn
          icon
          size="x-small"
          variant="text"
          :disabled="idx === selectedGeneratedImages.length - 1"
          :aria-label="t('aiChatV2.generatedImageRefs.moveDown') || 'Move down'"
          :title="t('aiChatV2.generatedImageRefs.moveDown') || 'Move down'"
          @click="onMoveGeneratedImage(idx, 1)"
        >
          <v-icon size="x-small">mdi-arrow-down</v-icon>
        </v-btn>
        <v-btn
          icon
          size="x-small"
          variant="text"
          :aria-label="t('aiChatV2.generatedImageRefs.remove') || 'Remove'"
          :title="t('aiChatV2.generatedImageRefs.remove') || 'Remove'"
          @click="emit('remove-generated-image', item.reference)"
        >
          <v-icon size="x-small">mdi-close</v-icon>
        </v-btn>
      </div>
      <div
        v-if="generatedRefLimitReached"
        class="v2-composer__notice"
        data-testid="ai-chat-generated-ref-limit"
      >
        <v-icon size="x-small" color="warning" class="mr-1">mdi-alert-circle-outline</v-icon>
        {{ t("aiChatV2.generatedImageRefs.limitReached") || "You can reference up to 3 images per request." }}
      </div>
    </div>

    <!-- Selected file chips -->
    <div v-if="selectedFiles.length > 0" class="v2-composer__files">
      <v-chip
        v-for="(file, idx) in selectedFiles"
        :key="`${file.name}-${idx}`"
        size="small"
        closable
        class="mr-1 mb-1"
        @click:close="removeFile(idx)"
      >
        <v-icon start size="x-small">
          {{ isImageFile(file) ? "mdi-image" : "mdi-file-document-outline" }}
        </v-icon>
        {{ file.name }}
        <span class="v2-composer__file-size">({{ formatBytes(file.size) }})</span>
      </v-chip>
    </div>

    <!-- Pasted-text chips (display collapsed refs) -->
    <div v-if="pastedChips.length > 0" class="v2-composer__files">
      <v-chip
        v-for="chip in pastedChips"
        :key="chip.id"
        size="small"
        closable
        class="mr-1 mb-1"
        @click:close="removePastedChip(chip.id)"
      >
        <v-icon start size="x-small">mdi-file-document-outline</v-icon>
        {{
          chip.kind === "truncated"
            ? pastedTruncatedChipLabel(chip.id, chip.lineCount)
            : pastedChipLabel(chip.id, chip.lineCount)
        }}
      </v-chip>
    </div>

    <v-textarea
      v-model="draft"
      :placeholder="t('aiChatV2.input_placeholder') || 'Send a message…'"
      :variant="workspaceLayout ? 'plain' : 'outlined'"
      auto-grow
      rows="2"
      :max-rows="workspaceLayout ? 12 : 6"
      hide-details
      density="comfortable"
      :disabled="isProcessing"
      data-testid="ai-chat-composer"
      :aria-label="t('aiChatV2.input_placeholder') || 'Send a message'"
      @keydown="onKeydown"
      @input="onTextareaInput"
      @keyup="onTextareaCursor"
      @click="onTextareaCursor"
      @paste="onPaste"
    >
      <template v-if="!workspaceLayout && voiceSupportedByBuild" #append-inner>
        <v-btn
          v-bind="micButton"
          class="v2-composer__voice-button v2-composer__voice-button--inline v2-composer__icon-target"
          @click.stop="onMicClick"
        />
      </template>
    </v-textarea>

    <!-- Explicit recording / transcribing status text (PRD §9.3 / TODO P1-1).
         The mic button also reflects state via icon/color/loading, but the PRD
         requires short inline status copy, not color alone. -->
    <v-slide-y-reverse-transition>
      <div
        v-if="isRecording || isTranscribing"
        class="v2-composer__voice-status"
        role="status"
        aria-live="polite"
      >
        <v-icon
          size="x-small"
          :color="isRecording ? 'error' : 'primary'"
          class="mr-1"
        >
          {{ isRecording ? "mdi-microphone" : "mdi-cloud-upload" }}
        </v-icon>
        {{
          isRecording
            ? t("aiChatV2.voice.recording") || "Recording..."
            : t("aiChatV2.voice.transcribing") || "Transcribing..."
        }}
        <span
          v-if="isRecording"
          class="v2-composer__voice-waveform"
          aria-hidden="true"
        >
          <span
            v-for="(level, index) in voiceLevels"
            :key="index"
            :style="{ transform: `scaleY(${0.15 + level * 0.85})` }"
          ></span>
        </span>
      </div>
    </v-slide-y-reverse-transition>

    <v-slide-y-reverse-transition>
      <!--
        FR-VOICE-005: recoverable settings-load failure keeps a visible
        settings path — never a silently absent capability.
      -->
      <div
        v-if="voiceSettingsUnavailable"
        class="v2-composer__notice v2-composer__notice--voice"
        role="status"
        aria-live="polite"
        data-testid="voice-settings-unavailable-notice"
      >
        <v-icon size="x-small" color="warning" class="mr-1">
          mdi-microphone-off
        </v-icon>
        <span class="v2-composer__notice-text">
          {{
            t("aiChatV2.voice.settings_load_failed") ||
            "Voice settings couldn't be loaded."
          }}
        </span>
        <v-btn
          size="x-small"
          variant="text"
          class="ml-1"
          :aria-label="t('aiChatV2.voice.open_model_settings') || 'Open settings'"
          data-testid="voice-settings-open-button"
          @click="$emit('open-voice-settings')"
        >
          {{ t("aiChatV2.voice.open_model_settings") || "Open settings" }}
        </v-btn>
      </div>
    </v-slide-y-reverse-transition>
    <v-slide-y-reverse-transition>
      <div v-if="showVoiceModelNotice" class="v2-composer__notice v2-composer__notice--voice">
        <v-icon size="x-small" color="warning" class="mr-1">mdi-alert-circle-outline</v-icon>
        <span class="v2-composer__notice-text">
          {{
            voiceModelInstallError ||
            voiceAvailabilityNotice
          }}
        </span>
        <v-btn
          v-if="!voiceRuntimeUnavailable"
          size="x-small"
          color="primary"
          variant="tonal"
          class="ml-2"
          :loading="voiceModelInstalling"
          :disabled="voiceModelInstalling"
          @click="$emit('install-voice-model')"
        >
          {{
            voiceModelInstalling
              ? t("aiChatV2.voice.installing_model") || "Installing..."
              : t("aiChatV2.voice.install_model") || "Install voice model"
          }}
        </v-btn>
        <v-btn
          size="x-small"
          variant="text"
          class="ml-1"
          :aria-label="t('aiChatV2.voice.open_model_settings') || 'Open settings'"
          @click="$emit('open-voice-settings')"
        >
          {{ t("aiChatV2.voice.open_model_settings") || "Open settings" }}
        </v-btn>
      </div>
    </v-slide-y-reverse-transition>
    <v-slide-y-reverse-transition>
      <div
        v-if="voicePlaybackError"
        class="v2-composer__notice v2-composer__notice--voice"
        role="status"
        aria-live="polite"
      >
        <v-icon size="x-small" color="warning" class="mr-1">mdi-volume-off</v-icon>
        <span class="v2-composer__notice-text">
          {{ voicePlaybackError }}
        </span>
        <v-btn
          size="x-small"
          variant="text"
          class="ml-1"
          :aria-label="t('aiChatV2.voice.open_model_settings') || 'Open settings'"
          @click="$emit('open-voice-settings')"
        >
          {{ t("aiChatV2.voice.open_model_settings") || "Open settings" }}
        </v-btn>
      </div>
    </v-slide-y-reverse-transition>
    <div class="v2-composer__bar">
      <!-- Settings for the next message precede its accessory actions. -->
      <div
        v-if="$slots.controls || $slots.prepend"
        class="v2-composer__prepend"
        data-testid="v2-composer-controls"
      >
        <slot name="controls">
          <slot name="prepend" />
        </slot>
      </div>
      <div class="v2-composer__actions">
        <v-btn
          v-if="!isProcessing"
          icon
          size="small"
          variant="text"
          class="v2-composer__icon-target v2-composer__accessory"
          data-testid="ai-chat-attach"
          :title="t('aiChatV2.attachments.add') || 'Attach file'"
          :aria-label="t('aiChatV2.attachments.add') || 'Attach file'"
          @click="triggerFilePicker"
        >
          <v-icon size="small">mdi-paperclip</v-icon>
        </v-btn>
        <div
          v-if="$slots['toolbar-actions']"
          class="v2-composer__toolbar-actions"
          data-testid="v2-composer-toolbar-actions"
        >
          <slot name="toolbar-actions" />
        </div>
        <!-- A supported microphone can still open setup when recording is unavailable. -->
        <v-btn
          v-if="workspaceLayout && voiceSupportedByBuild"
          v-bind="micButton"
          class="v2-composer__voice-button v2-composer__icon-target v2-composer__accessory"
          :class="{ 'v2-composer__accessory--recording': isRecording }"
          @click.stop="onMicClick"
        />
        <v-btn
          v-if="voiceSpeaking"
          icon
          size="small"
          variant="text"
          color="primary"
          class="v2-composer__stop-speaking v2-composer__icon-target v2-composer__accessory"
          :title="t('aiChatV2.voice.stop_speaking') || 'Stop speaking'"
          :aria-label="t('aiChatV2.voice.stop_speaking') || 'Stop speaking'"
          @click="$emit('stop-speaking')"
        >
          <v-icon size="small">mdi-volume-high</v-icon>
        </v-btn>
        <!-- PRD §7.1: Stop stays a separate adjacent action — the composer
             remains usable while the assistant streams, so sends queue. -->
        <v-btn
          v-if="isStreaming"
          color="error"
          icon="mdi-stop"
          size="small"
          :variant="workspaceLayout ? 'tonal' : undefined"
          class="v2-composer__icon-target v2-composer__stop"
          :title="t('aiChatV2.stop') || 'Stop'"
          :aria-label="t('aiChatV2.stop') || 'Stop'"
          data-testid="ai-chat-stop"
          @click="$emit('stop')"
        />
        <v-btn
          :color="workspaceLayout ? undefined : 'primary'"
          :icon="workspaceLayout ? 'mdi-arrow-up' : 'mdi-send'"
          size="small"
          :variant="workspaceLayout ? 'flat' : undefined"
          class="v2-composer__icon-target v2-composer__send"
          :disabled="hasNothingToSend || isProcessing"
          :loading="isProcessing"
          :title="t('aiChatV2.send') || 'Send'"
          :aria-label="t('aiChatV2.send') || 'Send'"
          data-testid="ai-chat-send"
          @click="onSend"
        />
      </div>
    </div>
    <!-- Hidden file input -->
    <input
      ref="fileInputRef"
      type="file"
      multiple
      accept=".pdf,.docx,.csv,.xlsx,.xls,.png,.jpg,.jpeg,.webp,.gif,image/*"
      style="display: none"
      @change="onFileSelected"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useComposerDraftStore } from "@/views/store/composerDrafts";
import AiChatV2SlashSuggestions from "./AiChatV2SlashSuggestions.vue";
import AiChatV2AtMentionSuggestions from "./AiChatV2AtMentionSuggestions.vue";
import { listSlashCommands, onAifetchlyConfigChanged } from "@/views/api/slashCommands";
import { listAtMentionSuggestions } from "@/views/api/aiChatAtMentions";
import type { SlashCommandView } from "@/entityTypes/slashCommandTypes";
import type { ChatV2AtMentionSuggestionView } from "@/entityTypes/aiChatAtMentionTypes";
import { BrowserVoiceRecorder } from "./voice/BrowserVoiceRecorder";
import { transcribeVoice } from "@/views/api/aiChatV2Voice";
import { recordWorkspaceActionCount } from "@/views/api/aiChatWorkspaceActions";
import { blobToWavBase64 } from "./voice/audioConversion";
import {
  classifyRecorderError,
  type VoiceRecorderErrorKind,
} from "./voice/voiceErrors";
import type { ChatV2PastedBlockKind } from "@/entityTypes/pastedTextTypes";
import type { ChatV2GeneratedImageReference } from "@/entityTypes/aiChatV2Types";
import type { GeneratedImageReferenceView } from "./generatedImageReferenceView";
import {
  PASTED_TEXT_COLLAPSE_MAX_CHARS,
  PASTED_TEXT_COLLAPSE_MAX_NEWLINES,
  PASTED_TEXT_TRUNCATE_HEAD_CHARS,
  PASTED_TEXT_TRUNCATE_MAX_CHARS,
  PASTED_TEXT_TRUNCATE_TAIL_CHARS,
} from "@/service/pastedText/PastedTextLimits";
import { cleanPastedText, countPastedNewlines } from "@/service/pastedText/PastedTextCleaner";
import { formatPastedTextRef } from "@/service/pastedText/PastedTextFormatter";
import { formatTruncatedTierDisplay } from "@/service/pastedText/PastedTextTruncator";
import { parsePastedTextRefs } from "@/service/pastedText/PastedTextParser";

const MAX_UPLOAD_FILES = 3;
const MAX_UPLOAD_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

const SUPPORTED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const SUPPORTED_DOC_EXTS = new Set([".pdf", ".docx", ".csv", ".xlsx", ".xls"]);

const props = defineProps<{
  isStreaming: boolean;
  workspaceLayout?: boolean;
  /**
   * Bound workspace id for this conversation (surface feeds it from
   * useConversationWorkspace). Rebinding a different directory on the SAME
   * conversation re-scopes the slash/@-mention catalogs (R8 P2, FR-WSP-006).
   */
  workspaceId?: number | null;
  isProcessing?: boolean;
  /**
   * Show a push-to-talk microphone button for local voice input. Off by
   * default; the parent enables it from voice settings (PRD §7.1).
   */
  voiceEnabled?: boolean;
  /**
   * When true, a successful transcript is sent immediately via the existing
   * `send` event (preserving selected files) instead of being appended to the
   * draft (PRD §7.4 auto-send).
   */
  voiceAutoSend?: boolean;
  voiceModelMissing?: boolean;
  voiceRuntimeUnavailable?: boolean;
  voiceModelInstalling?: boolean;
  voiceModelInstallError?: string | null;
  /**
   * Spoken-response synthesis/playback failure shown when enabled TTS stays
   * silent (for example, missing model or blocked browser audio).
   */
  voicePlaybackError?: string | null;
  /**
   * Maximum recording duration in milliseconds (PRD §7.2). Loaded from voice
   * settings by the parent; falls back to 60s when unset.
   */
  voiceMaxRecordingMs?: number;
  /**
   * Whether assistant speech is currently playing. When true, a stop-speaking
   * control is shown (PRD §9.2 / TODO P1-2).
   */
  voiceSpeaking?: boolean;
  /**
   * Whether the chat can currently accept a sent message (a model is
   * available and the chat isn't streaming). When false and auto-send is on,
   * a voice transcript is kept in the draft instead of being lost (PRD §7.13
   * / TODO P1-5). Undefined is treated as ready (backwards compatible).
   */
  voiceChatReady?: boolean;
  /**
   * FR-VOICE-005: voice settings failed to LOAD (recoverable). The policy
   * state is unknown rather than off, so the microphone must stay visible in
   * a disabled/setup state with a settings action instead of disappearing.
   */
  voiceSettingsUnavailable?: boolean;
  /**
   * Active conversation id, used to scope slash-command suggestions so a
   * workspace command only appears in chats using that workspace (FR-1).
   * null/undefined for a brand-new chat -> the main process returns only
   * non-workspace commands. We deliberately do NOT create a conversation id
   * just for suggestions (design §9.1).
   */
  conversationId?: string | null;
  /**
   * Durable per-conversation draft key (FR-COMP-011). When provided (the
   * chat-center shell), typed text, selected files, and pasted-text blocks
   * are mirrored into the app-scoped composerDrafts store so a center-route
   * round trip or conversation switch restores them. Without a key (legacy
   * dock) the composer keeps component-local state.
   */
  draftKey?: string | null;
  /**
   * Conversation-scoped generated-image references selected in the composer
   * tray. The parent owns this state; the composer only renders it and emits
   * mutation intents (design §12.4).
   */
  selectedGeneratedImages?: readonly GeneratedImageReferenceView[];
  /** Maximum generated-image references accepted by a direct request. */
  generatedImageReferenceLimit?: number;
  /**
   * Monotonic counter the parent bumps when an action (e.g. "edit this
   * generated image") should move focus back into the composer textarea.
   */
  generatedImageFocusSignal?: number;
}>();
const emit = defineEmits<{
  (
    e: "send",
    text: string,
    files: File[],
    options?: {
      fromVoice?: boolean;
      pastedContents?: Record<string, string>;
      onAccepted?: () => void;
    }
  ): void;
  (e: "stop"): void;
  (e: "request-workspace"): void;
  (e: "install-voice-model"): void;
  (e: "install-voice-runtime"): void;
  (e: "voice-recording-start"): void;
  (e: "stop-speaking"): void;
  (e: "open-voice-settings"): void;
  (e: "remove-generated-image", reference: ChatV2GeneratedImageReference): void;
  (e: "clear-generated-images"): void;
  (e: "reorder-generated-images", references: ChatV2GeneratedImageReference[]): void;
}>();
const { t } = useI18n();

const selectedGeneratedImages = computed<readonly GeneratedImageReferenceView[]>(
  () => props.selectedGeneratedImages ?? []
);
const generatedImageReferenceLimit = computed<number>(
  () => props.generatedImageReferenceLimit ?? 3
);
const generatedRefLimitReached = computed<boolean>(
  () => selectedGeneratedImages.value.length >= generatedImageReferenceLimit.value
);
const hasNothingToSend = computed<boolean>(
  () =>
    draft.value.trim().length === 0 &&
    selectedFiles.value.length === 0 &&
    selectedGeneratedImages.value.length === 0
);

function onClearGeneratedImages(): void {
  emit("clear-generated-images");
}

function onMoveGeneratedImage(fromIndex: number, direction: -1 | 1): void {
  const toIndex = fromIndex + direction;
  if (toIndex < 0 || toIndex >= selectedGeneratedImages.value.length) return;
  const references = selectedGeneratedImages.value.map((item) => item.reference);
  const [moved] = references.splice(fromIndex, 1);
  if (!moved) return;
  references.splice(toIndex, 0, moved);
  emit("reorder-generated-images", references);
}

const composerRoot = ref<HTMLElement | null>(null);

watch(
  () => props.generatedImageFocusSignal,
  (signal: number | undefined) => {
    if (!signal || signal <= 0) return;
    void nextTick(() => {
      // Vuetify builds that do not expose focus() on the component instance
      // still render a real textarea; the auto-grow sizer is a hidden
      // sibling with the same input class — always prefer the visible input.
      const resolveTarget = (): HTMLTextAreaElement | null => {
        const textarea = composerRoot.value?.querySelector(
          "textarea.v-field__input:not(.v-textarea__sizer), textarea:not(.v-textarea__sizer)"
        ) as HTMLTextAreaElement | null;
        if (textarea) return textarea;
        return null;
      };
      // Focus can land while the route-loading overlay still hides the
      // composer (v-show → focus() is a silent no-op on hidden elements), so
      // retry briefly until the element accepts focus.
      const attempt = (remaining: number): void => {
        const target = resolveTarget();
        if (target) {
          target.focus();
          if (document.activeElement === target) return;
        }
        if (remaining > 0) {
          window.setTimeout(() => attempt(remaining - 1), 50);
        }
      };
      attempt(8); // ~400ms covers the route-loading overlay window
    });
  }
);

const draft = ref("");
const selectedFiles = ref<File[]>([]);
// Display-only placeholder refs for collapsed/truncated pastes live inside
// `draft`, while the full paste bodies live in this send-time map.
const pastedContentsById = ref<Record<string, string>>({});
const pastedChips = ref<
  Array<{ id: number; lineCount: number; kind: ChatV2PastedBlockKind }>
>([]);
let nextPasteId = 1;

function resetPastedState(): void {
  pastedContentsById.value = {};
  pastedChips.value = [];
  nextPasteId = 1;
}

// --- Durable per-conversation draft (FR-COMP-011) --------------------------
// With a draftKey (chat-center shell) the draft survives route changes: the
// state above mirrors into the app-scoped store, which outlives the route-
// mounted component. The store is only touched when a key is provided so
// pinia-less legacy mounts are unaffected.
const draftStore = props.draftKey ? useComposerDraftStore() : null;

function loadDraftFromStore(): void {
  if (!draftStore || !props.draftKey) return;
  const saved = draftStore.getDraft(props.draftKey);
  draft.value = saved?.text ?? "";
  selectedFiles.value = saved ? [...saved.files] : [];
  pastedContentsById.value = saved ? { ...saved.pastedContents } : {};
  pastedChips.value = saved
    ? saved.pastedChips.map((chip) => ({ ...chip }))
    : [];
  nextPasteId = pastedChips.value.reduce(
    (max, chip) => Math.max(max, chip.id),
    0
  ) + 1;
}

if (draftStore) {
  loadDraftFromStore();
  watch(
    [draft, selectedFiles, pastedContentsById, pastedChips],
    () => {
      if (!props.draftKey) return;
      draftStore.updateComposerState(
        props.draftKey,
        draft.value,
        selectedFiles.value,
        pastedContentsById.value,
        pastedChips.value
      );
    },
    { deep: true }
  );
  // Conversation switch: restore the target conversation's draft (the echo
  // write-back below persists the restored values under the new key).
  watch(() => props.draftKey, () => loadDraftFromStore());
}

// --- Local voice input (push-to-talk; PRD §7.1/§7.2) ---
// The composer owns the recorder + transcribe call for the MVP: the transcript
// is appended to the draft for review (no auto-send). Auto-send + spoken
// responses move orchestration to AiChatV2.vue in later phases.
const voiceWaveformBars = 19;
const voiceLevels = ref<number[]>(Array(voiceWaveformBars).fill(0));
const voiceRecorder = new BrowserVoiceRecorder({
  onAudioLevel: (level) => {
    voiceLevels.value = [...voiceLevels.value.slice(1), level];
  },
  // Audit R2 N05: the max-duration cap stops the recording on its own —
  // hand the captured audio to the same release chain as an explicit Stop
  // instead of discarding it (FR-VOI-006). The guard re-enters only when a
  // recording is still flagged live (one completion per session).
  onAutoStop: (recording): void => {
    if (!isRecording.value) return;
    const voiceOwnerDraftKey = voiceSessionOwnerDraftKey;
    if (stillOwnsComposition(voiceOwnerDraftKey)) {
      voiceSessionOwnerFiles = [...selectedFiles.value];
    }
    const filesBeforeVoiceSend = voiceSessionOwnerFiles;
    isRecording.value = false;
    void processVoiceRecording(
      recording,
      voiceOwnerDraftKey,
      filesBeforeVoiceSend
    );
  },
});
const isRecording = ref(false);
const isTranscribing = ref(false);
const showVoiceModelNotice = ref(false);

/**
 * Audit R2 N01: a voice session is bound to the conversation that owned the
 * composition BEFORE microphone acquisition begins — the permission prompt,
 * active capture and the stop→convert→transcribe chain can each suspend
 * indefinitely, and the shared composer's `draftKey` tracks whatever
 * conversation is selected at that moment. `null` means no active session.
 * The Stop handler must never re-read `props.draftKey` as the owner: a
 * switch during recording must not make the newly selected conversation the
 * owner of another conversation's recording (FR-VOI-005/010, FR-LIF-002,
 * PRD §14 privacy).
 */
let voiceSessionOwnerDraftKey: string | null = null;
/** Attachment tray of the owning conversation at voice-session start (N01). */
let voiceSessionOwnerFiles: File[] = [];
const stillOwnsComposition = (owner: string | null): boolean =>
  (props.draftKey ?? null) === owner;
const voiceAvailabilityNotice = computed(() =>
  props.voiceRuntimeUnavailable
    ? t("aiChatV2.voice.runtime_unavailable") ||
      "Local voice runtime is unavailable."
    : t("aiChatV2.voice.model_missing") || "Voice model is not installed.",
);

/**
 * FR-COMP-009: this build supports microphone capture when the Chromium
 * embedding exposes getUserMedia. Permanently unsupported builds hide the
 * affordance entirely; everything else keeps it visible (PRD §14.2/14.4).
 */
const voiceSupportedByBuild =
  typeof navigator !== "undefined" &&
  navigator.mediaDevices?.getUserMedia !== undefined;

/**
 * FR-VOICE-003: the microphone distinguishes ready, recording, transcribing,
 * busy, and setup-required states. Busy covers an active run; setup covers a
 * recoverable settings-load failure; policy-disabled routes to settings.
 */
const micPolicyDisabled = computed(
  () => !props.voiceEnabled && !props.voiceSettingsUnavailable
);
const micBusy = computed(() => props.isStreaming || props.isProcessing);
const micDisabled = computed(
  () =>
    isTranscribing.value ||
    micBusy.value ||
    props.voiceSettingsUnavailable === true
);
const micTitle = computed(() => {
  if (isRecording.value) {
    return t("aiChatV2.voice.stop_recording") || "Stop recording";
  }
  if (isTranscribing.value) {
    return t("aiChatV2.voice.transcribing") || "Transcribing…";
  }
  if (props.voiceSettingsUnavailable === true) {
    return (
      t("aiChatV2.voice.settings_unavailable") ||
      "Voice input unavailable — open settings"
    );
  }
  if (micPolicyDisabled.value) {
    return (
      t("aiChatV2.voice.input_disabled") ||
      "Voice input is off — open settings"
    );
  }
  if (micBusy.value) {
    return (
      t("aiChatV2.voice.busy") ||
      "Voice input is unavailable during the current run"
    );
  }
  return t("aiChatV2.voice.start_recording") || "Start recording";
});
const micButton = computed<{
  icon: string;
  size: "small";
  variant: "text";
  color?: "error";
  disabled: boolean;
  loading: boolean;
  title: string;
  "aria-label": string;
  "data-testid": "ai-chat-microphone";
}>(() => ({
  icon: isRecording.value ? "mdi-stop" : "mdi-microphone",
  size: "small",
  variant: "text",
  color: isRecording.value ? "error" : undefined,
  disabled: micDisabled.value,
  loading: isTranscribing.value,
  title: micTitle.value,
  "aria-label": micTitle.value,
  "data-testid": "ai-chat-microphone",
}));

function appendTranscript(text: string): void {
  const clean = text.trim();
  if (clean.length === 0) return;
  draft.value =
    draft.value.trim().length === 0
      ? clean
      : `${draft.value.trim()} ${clean}`;
}

/**
 * Park a late-resolved voice transcript for its originating conversation
 * (audit 2026-10-20 B01). The chain resolved after the user switched
 * conversations; the transcript must never reach the newly selected one, so
 * it goes straight into the originating conversation's persisted draft.
 */
function parkVoiceTranscript(
  ownerKey: string | null,
  transcript: string
): void {
  const clean = transcript.trim();
  if (!draftStore || !ownerKey || clean.length === 0) return;
  const prev = draftStore.getDraft(ownerKey);
  const prevText = (prev?.text ?? "").trim();
  const text = prevText.length === 0 ? clean : `${prevText} ${clean}`;
  draftStore.updateComposerState(
    ownerKey,
    text,
    prev?.files ?? [],
    prev?.pastedContents ?? {},
    prev?.pastedChips ?? []
  );
}

/** Order-independent File[] identity (audit R2 N02 helpers). */
function sameFileList(a: readonly File[], b: readonly File[]): boolean {
  return (
    a.length === b.length && a.every((file, index) => file === b[index])
  );
}

/**
 * Audit R2 N02: a voice send accepted while the originating conversation is
 * NO longer selected must still consume the submitted content from that
 * conversation's persisted draft — the visible composer belongs to another
 * conversation now. Only the exact submitted delta is removed: stored text
 * and files are restored to their immediate pre-submission snapshots only
 * while they still match exactly; anything newer in the store survives.
 * A duplicate dispatch after a previous consumption matches nothing and is
 * a no-op, so acceptance never double-consumes and never touches the
 * currently selected conversation.
 */
function consumeVoiceSubmissionFromStore(
  ownerKey: string | null,
  preAppendText: string,
  submittedText: string,
  submittedFiles: readonly File[]
): void {
  if (!draftStore || !ownerKey) return;
  const stored = draftStore.getDraft(ownerKey);
  if (!stored) return;
  const restoredText = stored.text === submittedText ? preAppendText : stored.text;
  const restoredFiles = sameFileList(stored.files, submittedFiles)
    ? []
    : [...stored.files];
  if (restoredText === stored.text && restoredFiles.length === stored.files.length) {
    return;
  }
  draftStore.updateComposerState(
    ownerKey,
    restoredText,
    restoredFiles,
    stored.pastedContents,
    stored.pastedChips
  );
}

/**
 * Map a recorder error kind to a translated composer notice (TODO P2). Falls
 * back to English copy when the key is absent so the user always sees a clear
 * message rather than a raw exception string.
 */
const VOICE_ERROR_L10N: Record<VoiceRecorderErrorKind, { key: string; fallback: string }> = {
  permission_denied: {
    key: "aiChatV2.voice.permission_denied",
    fallback: "Microphone permission denied.",
  },
  no_microphone: {
    key: "aiChatV2.voice.no_microphone",
    fallback: "No microphone was found.",
  },
  unsupported_mime: {
    key: "aiChatV2.voice.unsupported_mime",
    fallback: "Audio recording is not supported in this browser.",
  },
  recording_failed: {
    key: "aiChatV2.voice.recording_failed",
    fallback: "Recording failed.",
  },
  conversion_failed: {
    key: "aiChatV2.voice.conversion_failed",
    fallback: "Could not convert the recording.",
  },
  unknown: {
    key: "aiChatV2.voice.recording_failed",
    fallback: "Recording failed.",
  },
};

function recorderErrorNotice(err: unknown): string {
  const kind = classifyRecorderError(err);
  const { key, fallback } = VOICE_ERROR_L10N[kind];
  const base = t(key) || fallback;
  if (kind === "permission_denied") {
    // Explicit retry guidance (FR-VOICE-003 / PRD §14.2): permission denial
    // is recoverable by the user.
    const hint =
      t("aiChatV2.voice.permission_retry_hint") ||
      "Allow microphone access, then try again.";
    return `${base} ${hint}`;
  }
  return base;
}

/**
 * Audit R2 N05: consume a finished recording (transcribe -> owner-gated
 * append / park / acceptance). Both the explicit Stop release and the
 * max-duration auto-stop share this chain so the auto-cap never throws the
 * user's speech away (FR-VOI-006) and both paths keep the N01/N02/N03
 * ownership semantics.
 */
async function processVoiceRecording(
  recording: Awaited<ReturnType<BrowserVoiceRecorder["stop"]>>,
  voiceOwnerDraftKey: string | null,
  filesBeforeVoiceSend: File[]
): Promise<void> {
  isTranscribing.value = true;
  // R8 §2: renderer-side voice actions count into the workspace action
  // counter (fire-and-forget, labels only).
  void recordWorkspaceActionCount("voice", "record_complete", "ok");
  try {
    // Decode/resample (WebM -> WAV). Distinct failure kind from the worker
    // transcription call below (TODO P2 error classification).
    let audioBase64: string;
    try {
      audioBase64 = await blobToWavBase64(recording.blob);
    } catch {
      // A stale chain (conversation switched, audit 2026-10-20 B01) shows
      // nothing in the newly selected conversation.
      if (stillOwnsComposition(voiceOwnerDraftKey)) {
        showNotice(
          t("aiChatV2.voice.conversion_failed") ||
            "Could not convert the recording."
        );
      }
      return;
    }
    // Transcribe via the worker IPC.
    let result: Awaited<ReturnType<typeof transcribeVoice>>;
    try {
      result = await transcribeVoice({
        audioBase64,
        mimeType: "audio/wav",
      });
    } catch {
      // Bounded public message only (PRD §14.5/§23): the worker's raw
      // exception can carry filesystem paths or provider details and is
      // never appended to renderer-visible text. Stale chains (audit
      // 2026-10-20 B01) stay silent in the switched conversation.
      void recordWorkspaceActionCount("voice", "transcribe", "error");
      if (stillOwnsComposition(voiceOwnerDraftKey)) {
        showNotice(
          t("aiChatV2.voice.transcription_failed") ||
            "Voice transcription failed."
        );
      }
      return;
    }
    const transcript = result.transcript.trim();
    // Ownership re-check (audit 2026-10-20 B01): if the conversation
    // switched while stop/convert/transcribe were pending, this result
    // belongs to the originating conversation, never to the newly
    // selected one.
    const resolvedInOwner = stillOwnsComposition(voiceOwnerDraftKey);
    if (transcript.length === 0) {
      if (resolvedInOwner) {
        showNotice(
          t("aiChatV2.voice.empty_transcript") || "No speech was detected."
        );
      }
    } else if (!resolvedInOwner) {
      // Park the transcript in the originating conversation's draft (no
      // auto-send, no append into the switched conversation); the user
      // finds it when they return.
      parkVoiceTranscript(voiceOwnerDraftKey, transcript);
    } else if (props.voiceAutoSend) {
      if (props.voiceChatReady === false) {
        // Chat can't accept the message right now (no model / unavailable).
        // Keep the transcript in the draft for the user and surface a
        // concise error instead of losing it (PRD §7.13 / TODO P1-5).
        appendTranscript(transcript);
        showNotice(
          t("aiChatV2.voice.chat_unavailable") ||
            "Chat is unavailable. Your transcript was kept in the composer."
        );
        return;
      }
      // Auto-send: route the transcript through the existing send path,
      // preserving the pre-voice attachments snapshot (PRD §7.4). Flag the
      // send as voice-originated so `after_voice_input` TTS speaks the
      // reply.
      // Audit R2 N03: the restore baseline is the draft text immediately
      // BEFORE the transcript insertion, never the pre-voice snapshot —
      // edits typed during conversion/transcription belong to the user.
      const preAppendDraftText = draft.value;
      appendTranscript(transcript);
      const submittedDraftText = draft.value;
      emit("send", transcript, filesBeforeVoiceSend, {
        fromVoice: true,
        onAccepted: () => {
          // Only the transcript and attachments belong to this voice
          // request (audit 2026-10-20 B02; R2 N02/N03): the restore never
          // targets the newly selected conversation, must not roll back
          // edits made outside the submitted delta, and when the owner is
          // no longer selected it still consumes the submitted delta from
          // the originating conversation's STORED draft.
          if (stillOwnsComposition(voiceOwnerDraftKey)) {
            if (draft.value === submittedDraftText) {
              draft.value = preAppendDraftText;
            }
            if (sameFileList(selectedFiles.value, filesBeforeVoiceSend)) {
              selectedFiles.value = [];
            }
          } else {
            consumeVoiceSubmissionFromStore(
              voiceOwnerDraftKey,
              preAppendDraftText,
              submittedDraftText,
              filesBeforeVoiceSend
            );
          }
        },
      });
    } else {
      appendTranscript(transcript);
    }
  } finally {
    isTranscribing.value = false;
  }
}

/** Release an in-flight recording through the shared transcription chain. */
async function releaseVoiceRecording(): Promise<void> {
  if (!isRecording.value) return;
  // Audit 2026-10-20 B01/R2: stop -> convert -> transcribe is a chain of
  // awaits. The owner was already bound at Start (N01) — the stop click
  // must not re-adopt whatever conversation is selected now. Snapshot the
  // files at the composition moment, but only while the owner is selected;
  // a session stopped in another conversation keeps the tray captured at
  // Start and never inherits the foreign tray.
  const voiceOwnerDraftKey = voiceSessionOwnerDraftKey;
  if (stillOwnsComposition(voiceOwnerDraftKey)) {
    voiceSessionOwnerFiles = [...selectedFiles.value];
  }
  const filesBeforeVoiceSend = voiceSessionOwnerFiles;
  isRecording.value = false;
  try {
    const recording = await voiceRecorder.stop();
    await processVoiceRecording(
      recording,
      voiceOwnerDraftKey,
      filesBeforeVoiceSend
    );
  } catch (err) {
    // voiceRecorder.stop() failure (rare) — classify into a clear kind.
    if (stillOwnsComposition(voiceOwnerDraftKey)) {
      showNotice(recorderErrorNotice(err));
    }
  }
}

async function onMicClick(): Promise<void> {
  if (isTranscribing.value) return;
  // Policy-disabled builds keep the affordance as a SETUP entry point: the
  // click routes to voice settings instead of silently doing nothing
  // (FR-VOICE-005 / PRD §14.4).
  if (micPolicyDisabled.value) {
    emit("open-voice-settings");
    return;
  }
  if (props.voiceRuntimeUnavailable) {
    emit("install-voice-runtime");
    return;
  }
  if (props.voiceModelMissing) {
    showVoiceModelNotice.value = true;
    return;
  }
  if (isRecording.value) {
    // Audit R2 N05: stop -> convert -> transcribe runs through the shared
    // release chain (also driven by the max-duration auto-stop).
    await releaseVoiceRecording();
    return;
  }
  // Start recording.
  // Audit R2 N01: bind the session to the currently composed conversation
  // BEFORE microphone acquisition starts — the permission prompt can suspend
  // indefinitely and the composer's draftKey tracks selection meanwhile. The
  // tray snapshot seeds with the current attachment set; a stop performed
  // while the owner is still selected re-adopts the live tray so files added
  // during recording ride along, and a stop in another conversation keeps
  // this owner-scoped snapshot instead of inheriting the foreign tray.
  voiceSessionOwnerDraftKey = props.draftKey ?? null;
  voiceSessionOwnerFiles = [...selectedFiles.value];
  try {
    voiceLevels.value = Array(voiceWaveformBars).fill(0);
    await voiceRecorder.start(props.voiceMaxRecordingMs ?? 60_000);
    isRecording.value = true;
    // R8 §2: recording-start action count (labels only).
    void recordWorkspaceActionCount("voice", "record_start", "ok");
    // Starting a new voice input stops any queued/current TTS playback
    // (PRD §7.5). The parent owns the SpeechResponseController.
    emit("voice-recording-start");
  } catch (err) {
    // A failed acquisition never owned the composition (audit R2 N01):
    // release the session so a later Stop cannot act on stale ownership.
    voiceSessionOwnerDraftKey = null;
    voiceSessionOwnerFiles = [];
    void recordWorkspaceActionCount("voice", "record_start", "error");
    // Distinguish permission denied / no microphone / unsupported type /
    // generic recording failure (TODO P2 error classification).
    showNotice(recorderErrorNotice(err));
  }
}

watch(
  () => props.voiceModelMissing,
  (missing) => {
    if (!missing) {
      showVoiceModelNotice.value = false;
    }
  }
);
const fileNotice = ref("");
const fileInputRef = ref<HTMLInputElement | null>(null);

// --- Slash command suggestions ---
const slashCommands = ref<readonly SlashCommandView[]>([]);
const slashOpen = ref(false);
const slashHighlightedIndex = ref(-1);
let slashDebounce: ReturnType<typeof setTimeout> | null = null;
let suppressSlashRefresh = false;
// Monotonic generation token: each refreshSlashSuggestions call increments it
// and captures its generation. After the IPC resolves, a stale callback (from a
// previous conversation or query) sees a mismatch and skips the state write —
// so switching chats mid-suggestion can never flash another workspace's command
// names/descriptions into the now-active chat (AC-1 — "never listable").
let slashGeneration = 0;

/**
 * When the draft starts with '/', fetch matching commands from the registry
 * (via IPC) and show the suggestion dropdown. Debounced so we don't spam IPC
 * on every keystroke.
 */
function refreshSlashSuggestions(): void {
  if (suppressSlashRefresh) {
    suppressSlashRefresh = false;
    return;
  }
  const text = draft.value;
  if (!text.startsWith("/")) {
    slashOpen.value = false;
    slashCommands.value = [];
    return;
  }
  const query = text.slice(1); // strip leading /
  // Once a whitespace follows the command token the user has finished
  // selecting a command and is now typing arguments (e.g. "/loop 5"). The
  // suggestion dropdown exists for command selection only, so close it and
  // cancel any in-flight debounced query — even though the draft still
  // starts with "/".
  if (/\s/.test(query)) {
    if (slashDebounce) {
      clearTimeout(slashDebounce);
      slashDebounce = null;
    }
    slashOpen.value = false;
    slashCommands.value = [];
    slashHighlightedIndex.value = -1;
    return;
  }
  if (slashDebounce) clearTimeout(slashDebounce);
  const generation = ++slashGeneration;
  slashDebounce = setTimeout(async () => {
    try {
      const resp = await listSlashCommands({
        conversationId: props.conversationId ?? undefined,
        query,
      });
      // A newer refresh (new keystroke or conversation switch) superseded this
      // one — drop the stale result instead of flashing it into the wrong chat.
      if (generation !== slashGeneration) return;
      const commands = resp?.commands ?? [];
      slashCommands.value = commands;
      slashOpen.value = commands.length > 0;
      slashHighlightedIndex.value = commands.length > 0 ? 0 : -1;
    } catch {
      if (generation !== slashGeneration) return;
      slashOpen.value = false;
      slashCommands.value = [];
    }
  }, 120);
}

// Watch the draft and trigger slash detection.
watch(draft, () => {
  refreshSlashSuggestions();
});

// Refresh suggestions when the active conversation changes (the scoped command
// set differs per workspace) — but only if the user is already typing a slash
// command, so we never open the dropdown unprompted.
watch(
  () => props.conversationId,
  () => {
    if (draft.value.startsWith("/")) {
      refreshSlashSuggestions();
    }
  }
);

// Live-refresh open suggestions when the AiFetchly config changes (PRD Problem
// 2): a plugin install/disable/uninstall, a skill toggle/uninstall, a manual
// reload, or a workspace command-file edit. We refresh only while the user is
// already looking at slash suggestions, so the dropdown never opens unprompted.
// The fetch is conversationId-scoped on the main side, so an event originating
// from another workspace cannot leak its commands into this chat (the slashGeneration
// guard also drops any result superseded by a newer keystroke/switch).
onBeforeUnmount(
  onAifetchlyConfigChanged(() => {
    if (slashOpen.value || draft.value.startsWith("/")) {
      refreshSlashSuggestions();
    }
  })
);

// R8 P2 (FR-WSP-006/007): rebinding a different directory on the SAME
// conversation changes the scoped command and workspace-file catalogs. The
// conversationId watch above does not fire for a rebind, so watch the bound
// workspace id too — refresh what the user has open, never open unprompted.
watch(
  () => props.workspaceId,
  (next, prev) => {
    if (next === prev) return;
    if (draft.value.startsWith("/")) {
      refreshSlashSuggestions();
    }
    const ta = textareaEl;
    if (atMentionOpen.value && ta) {
      refreshAtMention(draft.value, ta.selectionStart ?? draft.value.length);
    }
  }
);

// Audit R2 N06 (FR-LIF-002): a recording must not outlive its owner. When the
// composer unmounts (route change / selection rebuild), release the microphone
// and drop any in-flight capture — it can no longer be transcribed safely.
onBeforeUnmount(() => {
  voiceRecorder.dispose();
});

function closeSlash(): void {
  if (slashDebounce) {
    clearTimeout(slashDebounce);
    slashDebounce = null;
  }
  slashOpen.value = false;
  slashCommands.value = [];
  slashHighlightedIndex.value = -1;
}

function onSlashHighlight(idx: number): void {
  slashHighlightedIndex.value = idx;
}

/**
 * When the user selects a command from the dropdown (click or Enter), inject
 * the command name into the draft so the full text is e.g. "/review" and
 * the user can add arguments or press Enter to send.
 */
function onSlashSelect(idx: number): void {
  const cmd = slashCommands.value[idx];
  if (!cmd) return;
  suppressSlashRefresh = true;
  draft.value = `/${cmd.name} `;
  closeSlash();
}

let noticeTimer: ReturnType<typeof setTimeout> | null = null;
function showNotice(msg: string): void {
  fileNotice.value = msg;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { fileNotice.value = ""; }, 4000);
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith("image/")) return true;
  const name = file.name.toLowerCase();
  for (const ext of SUPPORTED_IMAGE_EXTS) {
    if (name.endsWith(ext)) return true;
  }
  return false;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function getFileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

function isSupportedFile(file: File): boolean {
  if (file.type.startsWith("image/")) return true;
  const ext = getFileExtension(file.name);
  return SUPPORTED_DOC_EXTS.has(ext) || SUPPORTED_IMAGE_EXTS.has(ext);
}

function triggerFilePicker(): void {
  fileInputRef.value?.click();
}

function onFileSelected(event: Event): void {
  const input = event.target as HTMLInputElement;
  if (!input.files || input.files.length === 0) return;

  const newFiles: File[] = [];
  for (const file of input.files) {
    if (!isSupportedFile(file)) {
      showNotice(t("aiChatV2.attachments.unsupported", { name: file.name }) || `${file.name} is not a supported file type.`);
      continue;
    }
    if (file.size > MAX_UPLOAD_FILE_BYTES) {
      showNotice(t("aiChatV2.attachments.too_large", { name: file.name, maxSize: formatBytes(MAX_UPLOAD_FILE_BYTES) }) || `${file.name} exceeds the ${formatBytes(MAX_UPLOAD_FILE_BYTES)} limit.`);
      continue;
    }
    newFiles.push(file);
  }

  const combined = [...selectedFiles.value, ...newFiles].slice(0, MAX_UPLOAD_FILES);
  selectedFiles.value = combined;

  // Reset input so the same files can be re-selected after removal.
  input.value = "";
}

function removeFile(idx: number): void {
  selectedFiles.value = selectedFiles.value.filter((_, i) => i !== idx);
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

function removePastedChip(pasteId: number): void {
  const fullText = pastedContentsById.value[String(pasteId)];

  // Best-effort draft removal (if placeholder text still exists).
  const refs = parsePastedTextRefs(draft.value);
  const ref = refs.find((r) => r.pasteId === pasteId);
  if (ref) {
    let removeStart = ref.start;
    let removeEnd = ref.end;

    if (ref.kind === "truncated" && typeof fullText === "string") {
      const head = fullText.slice(0, PASTED_TEXT_TRUNCATE_HEAD_CHARS);
      const tail =
        fullText.length <= PASTED_TEXT_TRUNCATE_TAIL_CHARS
          ? fullText
          : fullText.slice(-PASTED_TEXT_TRUNCATE_TAIL_CHARS);
      const expectedStart = ref.start - head.length;
      const expectedEnd = ref.end + tail.length;
      if (
        expectedStart >= 0 &&
        expectedEnd <= draft.value.length &&
        draft.value.slice(expectedStart, ref.start) === head &&
        draft.value.slice(ref.end, expectedEnd) === tail
      ) {
        removeStart = expectedStart;
        removeEnd = expectedEnd;
      }
    }

    draft.value =
      draft.value.slice(0, removeStart) + draft.value.slice(removeEnd);
  }

  delete pastedContentsById.value[String(pasteId)];
  pastedChips.value = pastedChips.value.filter((c) => c.id !== pasteId);
}

function onPaste(event: ClipboardEvent): void {
  // R8 P2 (FR-SUB-008 / design invariant 11): a busy conversation's
  // follow-up may carry pasted content — the pending queue sends it with
  // the queued turn. Paste was blocked for the whole busy period, so the
  // composer rejected the input the PRD requires it to accept. Only
  // attachment preprocessing (isProcessing, which mutates the staged
  // attachment state) still blocks paste.
  if (props.isProcessing) return;
  event.preventDefault();

  const target = event.target;
  if (!(target instanceof HTMLTextAreaElement)) return;
  textareaEl = target;

  const raw = event.clipboardData?.getData("text/plain") ?? "";
  const cleaned = cleanPastedText(raw);
  if (cleaned.length === 0) return;

  const value = target.value ?? draft.value;
  const start = target.selectionStart ?? value.length;
  const end = target.selectionEnd ?? start;

  const lineCount = countPastedNewlines(cleaned);
  const shouldTruncate = cleaned.length > PASTED_TEXT_TRUNCATE_MAX_CHARS;
  const shouldCollapse =
    cleaned.length > PASTED_TEXT_COLLAPSE_MAX_CHARS ||
    lineCount > PASTED_TEXT_COLLAPSE_MAX_NEWLINES;

  let insertText = cleaned;
  if (shouldTruncate || shouldCollapse) {
    const pasteId = nextPasteId++;
    pastedContentsById.value[String(pasteId)] = cleaned;

    if (shouldTruncate) {
      insertText = formatTruncatedTierDisplay(pasteId, cleaned).displayText;
      pastedChips.value = [
        ...pastedChips.value,
        { id: pasteId, lineCount, kind: "truncated" },
      ];
    } else {
      insertText = formatPastedTextRef(pasteId, lineCount);
      pastedChips.value = [
        ...pastedChips.value,
        { id: pasteId, lineCount, kind: "full" },
      ];
    }
  }

  draft.value = value.slice(0, start) + insertText + value.slice(end);
  const pos = start + insertText.length;
  void nextTick(() => {
    target.focus();
    target.setSelectionRange(pos, pos);
  });
}

// ---------------------------------------------------------------------------
// @-mention autocomplete state (renderer-side; all resolution is in main)
// ---------------------------------------------------------------------------
const atMentionSuggestions = ref<readonly ChatV2AtMentionSuggestionView[]>([]);
const atMentionOpen = ref(false);
const atMentionHighlightedIndex = ref(-1);
const atMentionWorkspaceRequired = ref(false);
const activeAtMentionRange = ref<{ start: number; end: number } | null>(null);
let atMentionDebounce: ReturnType<typeof setTimeout> | null = null;
let atMentionGeneration = 0;
let textareaEl: HTMLTextAreaElement | null = null;

const WHITESPACE_CHARS = new Set([" ", "\t", "\n", "\r", "\f", "\v"]);
function isWs(ch: string | undefined): boolean {
  return ch !== undefined && WHITESPACE_CHARS.has(ch);
}

interface ActiveAtMentionQuery {
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Find the active `@` mention query immediately before the cursor.
 * Mirrors the parser boundary rules: `@` must be at start-of-input or after
 * whitespace, and must not be `@@`. Returns null outside a mention.
 */
function findActiveAtMention(
  value: string,
  cursor: number
): ActiveAtMentionQuery | null {
  let i = cursor - 1;
  while (i >= 0) {
    const ch = value[i];
    if (isWs(ch)) break;
    if (ch === "@") {
      const before = i > 0 ? value[i - 1] : "";
      if (i === 0 || isWs(before)) {
        if (value[i + 1] === "@") return null; // ignore @@
        const query = value.slice(i + 1, cursor);
        return { query, start: i, end: cursor };
      }
      return null;
    }
    i--;
  }
  return null;
}

function captureTextarea(event: Event): HTMLTextAreaElement {
  const el = event.target as HTMLTextAreaElement;
  textareaEl = el;
  return el;
}

function closeAtMention(): void {
  atMentionGeneration += 1; // invalidate any in-flight debounced request
  if (atMentionDebounce) {
    clearTimeout(atMentionDebounce);
    atMentionDebounce = null;
  }
  atMentionOpen.value = false;
  atMentionSuggestions.value = [];
  atMentionHighlightedIndex.value = -1;
  atMentionWorkspaceRequired.value = false;
  activeAtMentionRange.value = null;
}

function refreshAtMention(value: string, cursor: number): void {
  const active = findActiveAtMention(value, cursor);
  activeAtMentionRange.value = active
    ? { start: active.start, end: active.end }
    : null;

  if (!active) {
    closeAtMention();
    return;
  }

  const generation = ++atMentionGeneration;
  if (atMentionDebounce) clearTimeout(atMentionDebounce);
  atMentionDebounce = setTimeout(async () => {
    if (generation !== atMentionGeneration) return; // stale
    let resp;
    try {
      resp = await listAtMentionSuggestions({
        conversationId: props.conversationId ?? undefined,
        query: active.query,
      });
    } catch {
      if (generation !== atMentionGeneration) return;
      closeAtMention();
      return;
    }
    if (generation !== atMentionGeneration) return; // stale (conversation switch)
    atMentionSuggestions.value = resp?.suggestions ?? [];
    atMentionWorkspaceRequired.value = resp?.workspaceRequired === true;
    atMentionOpen.value =
      atMentionWorkspaceRequired.value || atMentionSuggestions.value.length > 0;
    atMentionHighlightedIndex.value =
      atMentionSuggestions.value.length > 0 ? 0 : -1;
  }, 120);
}

function onTextareaInput(event: Event): void {
  const ta = captureTextarea(event);
  refreshAtMention(ta.value, ta.selectionStart ?? ta.value.length);
}

function onTextareaCursor(event: Event): void {
  const ta = captureTextarea(event);
  refreshAtMention(ta.value, ta.selectionStart ?? ta.value.length);
}

function moveHighlight(delta: number): void {
  const n = atMentionSuggestions.value.length;
  if (n === 0) return;
  const current =
    atMentionHighlightedIndex.value >= 0 ? atMentionHighlightedIndex.value : 0;
  atMentionHighlightedIndex.value = (current + delta + n) % n;
}

function onAtMentionSelect(index: number): void {
  const suggestion = atMentionSuggestions.value[index];
  const range = activeAtMentionRange.value;
  if (!suggestion || !range) return;

  const ta = textareaEl;
  const value = ta?.value ?? draft.value;
  const next = value.slice(0, range.start) + suggestion.insertText + value.slice(range.end);
  draft.value = next;
  const pos = range.start + suggestion.insertText.length;
  closeAtMention();
  void nextTick(() => {
    if (ta) {
      ta.focus();
      ta.setSelectionRange(pos, pos);
    }
  });
}

function syncAtMentionFromKeyboardEvent(event: KeyboardEvent): void {
  const target = event.target;
  if (!(target instanceof HTMLTextAreaElement)) return;
  textareaEl = target;
  const cursor = target.selectionStart ?? target.value.length;
  const active = findActiveAtMention(target.value, cursor);
  activeAtMentionRange.value = active
    ? { start: active.start, end: active.end }
    : null;
  if (!active) {
    closeAtMention();
  }
}

const onSend = (): void => {
  const text = draft.value.trim();
  // NOTE: sends while streaming are ALLOWED (message-queue PRD §7.1 — the
  // composer stays usable so follow-ups queue behind the running turn; Stop
  // is the separate adjacent action). Only an empty composer is a no-op.
  if (
    !text &&
    selectedFiles.value.length === 0 &&
    selectedGeneratedImages.value.length === 0
  ) {
    return;
  }
  // Audit 2026-10-20 B05: an attachment-only message (files, no text) never
  // reached a run — the store's empty-text guard silently returned false
  // after successful attachment normalisation, leaving the user with no
  // explanation. Reject it here with bounded localized copy; the files stay
  // selected for the user to add their message. Generated-image references
  // keep their separate fallback prompt supplied by the send path.
  if (!text && selectedFiles.value.length > 0) {
    showNotice(
      t("aiChatV2.attachments.text_required") ||
        "Add a message to send with your attachments."
    );
    return;
  }
  closeAtMention();
  const missingPasteIds = parsePastedTextRefs(text)
    .filter(
      (ref) =>
        !Object.prototype.hasOwnProperty.call(
          pastedContentsById.value,
          String(ref.pasteId)
        )
    )
    .map((ref) => ref.pasteId);
  if (missingPasteIds.length > 0) {
    showNotice(
      t("aiChatV2.pastedText.missing_contents") ||
        "Pasted text is no longer available. Please paste it again."
    );
    return;
  }
  const files = [...selectedFiles.value];
  const pastedContents =
    Object.keys(pastedContentsById.value).length > 0
      ? { ...pastedContentsById.value }
      : undefined;
  // Capture the ORIGINATING draft key: acceptance may return after the user
  // switched conversations — clearing then would wipe the OTHER conversation's
  // draft (and the stored draft for the wrong key). Clear the stored draft for
  // the originating key always; touch the visible composer only when it still
  // shows that same conversation (review: cross-conversation accept fix).
  const originatingDraftKey = props.draftKey ?? null;
  // Audit 2026-10-20 B03: snapshot the submitted composer content so a
  // durable acceptance clears exactly what this send consumed. Edits typed
  // while the receipt is pending — in the live composer or already
  // persisted under the originating key — are newer unsent content and must
  // survive a late acceptance.
  const submittedDraftValue = draft.value;
  const submittedFiles = files;
  const submittedPasted = pastedContents
    ? { ...pastedContents }
    : undefined;
  const submittedChipIds = pastedChips.value.map((chip) => chip.id);
  const pastedSectionMatches = (
    contents: Readonly<Record<string, string>>,
    chipIds: readonly number[]
  ): boolean =>
    (submittedPasted !== undefined
      ? Object.keys(submittedPasted).length === Object.keys(contents).length &&
        Object.keys(submittedPasted).every(
          (pasteId) => contents[pasteId] === submittedPasted[pasteId]
        )
      : Object.keys(contents).length === 0) &&
    submittedChipIds.length === chipIds.length &&
    submittedChipIds.every((chipId, index) => chipIds[index] === chipId);
  emit("send", text, files, {
    pastedContents,
    onAccepted: () => {
      const originatingStillSelected =
        (props.draftKey ?? null) === originatingDraftKey;
      const filesUnchanged =
        selectedFiles.value.length === submittedFiles.length &&
        submittedFiles.every(
          (file: File, index: number) => file === submittedFiles[index]
        );
      if (
        originatingStillSelected &&
        draft.value === submittedDraftValue &&
        filesUnchanged &&
        pastedSectionMatches(
          { ...pastedContentsById.value },
          pastedChips.value.map((chip) => chip.id)
        )
      ) {
        // The whole composer still belongs to this submission: consume it.
        draft.value = "";
        selectedFiles.value = [];
        resetPastedState();
      }
      // Persisted slice for the originating key: cleared only when the
      // stored content is still exactly the submitted snapshot, so newer
      // unsent drafts persisted under that key survive (B03), and a stale
      // duplicate dispatch after an earlier clear is a no-op.
      if (draftStore && originatingDraftKey !== null) {
        const stored = draftStore.getDraft(originatingDraftKey);
        if (
          stored !== null &&
          stored.text === submittedDraftValue &&
          stored.files.length === submittedFiles.length &&
          submittedFiles.every(
            (file: File, index: number) => file === stored.files[index]
          ) &&
          pastedSectionMatches(
            stored.pastedContents,
            stored.pastedChips.map((chip) => chip.id)
          )
        ) {
          draftStore.clearDraft(originatingDraftKey);
        }
      }
      closeSlash();
    },
  });
};

const onKeydown = (event: KeyboardEvent): void => {
  // IME composition guard (FR-COMP-004 / PRD §13.2): while an input method is
  // composing (Chinese/Japanese/Korean…), Enter confirms the composition —
  // it must neither send the message nor select a suggestion. Some Chromium
  // versions leave isComposing false on the final keydown and report the
  // legacy keyCode 229 instead, so both signals are honored.
  if (event.isComposing || event.keyCode === 229) {
    return;
  }

  if (atMentionOpen.value) {
    syncAtMentionFromKeyboardEvent(event);
  }

  // @-mention keyboard navigation (priority when the @-mention dropdown is open)
  if (atMentionOpen.value && atMentionSuggestions.value.length > 0) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeAtMention();
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      const idx =
        atMentionHighlightedIndex.value >= 0
          ? atMentionHighlightedIndex.value
          : 0;
      onAtMentionSelect(idx);
      return;
    }
  } else if (atMentionOpen.value && event.key === "Escape") {
    event.preventDefault();
    closeAtMention();
    return;
  }
  // Slash suggestion keyboard navigation
  if (slashOpen.value && slashCommands.value.length > 0) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      slashHighlightedIndex.value = Math.min(
        slashHighlightedIndex.value + 1,
        slashCommands.value.length - 1
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      slashHighlightedIndex.value = Math.max(slashHighlightedIndex.value - 1, 0);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (slashHighlightedIndex.value >= 0) {
        onSlashSelect(slashHighlightedIndex.value);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSlash();
      return;
    }
  }
  // Normal send (Enter without shift)
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    onSend();
  }
};

// Drop stale suggestions on conversation switch (FR-015 / AC-007).
watch(
  () => props.conversationId,
  () => {
    closeAtMention();
    // If the user is mid-slash-command, keep the dropdown open and let the
    // earlier conversation-switch watcher (above) refresh it for the new
    // conversation. Calling closeSlash() here would clearTimeout the debounced
    // refresh it just scheduled, silently breaking the FR-1 refetch; the
    // slashGeneration guard already drops any stale result from the old chat.
    if (!draft.value.startsWith("/")) {
      closeSlash();
    }
    // Paste bodies belong to the shared draft, not the conversation id.
    // New Chat / workspace setup / first-send id assignment used to wipe the
    // map while leaving `[Pasted text #N]` in the box, so send shipped the
    // placeholder with no pastedContents for the model to expand.
    if (parsePastedTextRefs(draft.value).length === 0) {
      resetPastedState();
    }
  }
);
</script>

<style scoped>
.v2-composer :deep(.v-field) {
  font-size: var(--app-chat-font-size, 14px);
}
.v2-composer {
  flex: 0 0 auto;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px 10px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
}
.v2-composer__mention {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 100%;
  pointer-events: none;
}
.v2-composer__mention > * {
  pointer-events: auto;
}
.v2-composer__notice {
  display: flex;
  align-items: center;
  font-size: 12px;
  padding: 4px 8px;
  border-radius: 4px;
  background: rgba(255, 152, 0, 0.1);
  color: rgba(0, 0, 0, 0.7);
}
.v2-composer__notice--voice {
  justify-content: flex-start;
}
.v2-composer__notice-text {
  min-width: 0;
  flex: 1 1 auto;
}
.v2-composer__voice-button--inline {
  margin-top: -2px;
}
.v2-composer__voice-status {
  display: flex;
  align-items: center;
  font-size: 12px;
  padding: 2px 8px;
  color: rgba(0, 0, 0, 0.7);
}
.v2-composer__voice-waveform {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-inline-start: 10px;
  color: rgb(var(--v-theme-error));
}
.v2-composer__voice-waveform > span {
  width: 2px;
  height: 16px;
  border-radius: 2px;
  background-color: currentColor;
  transition: transform 55ms ease-out;
}
@media (prefers-reduced-motion: reduce) {
  .v2-composer__voice-waveform > span {
    transition: none;
  }
}
.v2-composer__stop-speaking {
  animation: v2-composer-pulse 1.4s ease-in-out infinite;
}
@keyframes v2-composer-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.55;
  }
}
.v2-composer__files {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding-bottom: 4px;
}
.v2-composer__generated-refs {
  padding-bottom: 4px;
}
.v2-composer__generated-refs-title {
  display: flex;
  align-items: center;
  font-size: 12px;
  opacity: 0.8;
}
.v2-composer__generated-ref-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin: 2px 4px 2px 0;
  padding: 1px 4px;
  border: 1px solid rgba(128, 128, 128, 0.35);
  border-radius: 14px;
}
.v2-composer__generated-ref-badge {
  min-width: 16px;
  height: 16px;
  line-height: 16px;
  border-radius: 8px;
  background: rgba(25, 118, 210, 0.85);
  color: #fff;
  font-size: 10px;
  text-align: center;
}
.v2-composer__generated-ref-thumb {
  width: 22px;
  height: 22px;
  object-fit: cover;
  border-radius: 4px;
}
.v2-composer__generated-ref-name {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}
.v2-composer__file-size {
  font-size: 11px;
  opacity: 0.7;
  margin-left: 2px;
}
.v2-composer__bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
/*
 * PRD §16.4: pointer/touch targets are at least 40x40px. Applied to the
 * composer's compact icon-only controls (attach, microphone, stop-speaking,
 * Send, Stop) without changing their visual icon size.
 */
.v2-composer__icon-target {
  min-width: 40px;
  min-height: 40px;
}
/* Prepend slot wraps and can shrink; selectors move to the next line on
   narrow panels instead of pushing the attach/send buttons off-screen. */
.v2-composer__prepend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  row-gap: 4px;
}
.v2-composer__actions {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  margin-left: auto;
  /* Small breathing room between the trailing controls: while the assistant
     streams, the Stop button renders directly beside Send and would otherwise
     sit flush against it (user feedback 2026-10-28). Also keeps toolbar-actions
     and stop-speaking evenly spaced from the Send control. */
  gap: 6px;
}
.v2-composer__toolbar-actions {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
}

.v2-composer--workspace {
  box-sizing: border-box;
  width: calc(100% - 24px);
  margin: 4px 12px 12px;
  padding: 6px 8px 8px;
  gap: 2px;
  border: 1px solid var(--app-border-strong);
  border-radius: var(--app-radius-overlay);
  background: var(--app-surface);
  color: var(--app-text);
}

.v2-composer--workspace:has(textarea:focus-visible) {
  border-color: var(--app-focus);
}

.v2-composer__workspace {
  align-self: flex-start;
  max-inline-size: 100%;
}

.v2-composer--workspace :deep(.v-textarea .v-field) {
  --v-field-padding-start: 8px;
  --v-field-padding-end: 8px;
  --v-field-padding-top: 9px;
  --v-input-padding-top: 0px;
  --v-field-padding-bottom: 6px;
}

.v2-composer--workspace :deep(.v-textarea .v-field__input) {
  line-height: 1.5;
  color: var(--app-text);
}

.v2-composer--workspace :deep(textarea.v-field__input:not(.v-textarea__sizer)) {
  --composer-input-max-height: max(3lh, 30vh);
  /* Cap Vuetify's measured minimum so the editable field can scroll. */
  --v-input-control-height: min(var(--v-textarea-control-height), var(--composer-input-max-height));
  max-height: var(--composer-input-max-height);
  overflow-y: auto;
}

.v2-composer--workspace :deep(textarea::placeholder) {
  opacity: 1;
  color: var(--app-text-soft);
}

.v2-composer--workspace .v2-composer__bar {
  flex-wrap: wrap;
  gap: 4px;
}

.v2-composer--workspace .v2-composer__prepend {
  flex-basis: auto;
  column-gap: 3px;
  max-width: 100%;
}

.v2-composer--workspace .v2-composer__actions,
.v2-composer--workspace .v2-composer__toolbar-actions {
  flex: 0 1 auto;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 2px;
  max-width: 100%;
}

.v2-composer--workspace .v2-composer__accessory {
  border-radius: var(--app-radius-control);
}

.v2-composer--workspace .v2-composer__accessory:not(.v2-composer__accessory--recording) {
  color: var(--app-text-soft);
}

.v2-composer--workspace .v2-composer__send,
.v2-composer--workspace .v2-composer__stop {
  border-radius: var(--app-radius-panel);
}

.v2-composer--workspace .v2-composer__send {
  margin-inline-start: 3px;
  background: var(--app-accent);
  color: var(--app-canvas);
}

.v2-composer--workspace .v2-composer__icon-target:focus-visible {
  outline: 2px solid var(--app-focus);
  outline-offset: 1px;
}

.v2-composer--workspace .v2-composer__notice {
  background: var(--app-warning-soft);
  color: var(--app-text);
}

.v2-composer--workspace .v2-composer__voice-status {
  color: var(--app-text-soft);
}

@media (prefers-reduced-motion: reduce) {
  .v2-composer__stop-speaking {
    animation: none;
  }
}
</style>
