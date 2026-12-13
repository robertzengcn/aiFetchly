<template>
  <div class="v2-shell" data-testid="ai-chat-root">
    <!-- Header with icon actions like old AiChatBox -->
    <div class="v2-shell__header">
      <div class="v2-shell__header-left">
        <v-icon class="mr-2">mdi-robot</v-icon>
        <span class="v2-shell__title">{{
          t("aiChatV2.title") || "AI Assistant"
        }}</span>
        <AiChatV2PlanStatusBadge
          v-if="planState"
          :status="planState.status"
          class="ml-2"
        />
        <TaskExecutionStatusBadge
          v-if="activeTaskExecution"
          :status="activeTaskExecution.status"
          :outcome="activeTaskExecution.outcome"
          :reason-code="activeTaskExecution.reasonCode"
          :final-event-identity="activeTaskExecution.finalEventIdentity"
          class="ml-2"
        />
        <v-btn
          v-if="showContinueAction"
          size="x-small"
          variant="text"
          icon="mdi-play"
          :loading="isTaskSuccessorLoading"
          :disabled="isTaskSuccessorLoading"
          :aria-label="t('aiChatV2.taskExecution.actions.continue') || 'Continue'"
          data-testid="task-continue-btn"
          @click="continueTaskExecution"
        />
        <v-btn
          v-if="showRetryAction"
          size="x-small"
          variant="text"
          icon="mdi-refresh"
          :loading="isTaskSuccessorLoading"
          :disabled="isTaskSuccessorLoading"
          :aria-label="t('aiChatV2.taskExecution.actions.retry') || 'Retry'"
          data-testid="task-retry-btn"
          @click="retryTaskExecution"
        />
        <v-btn
          v-if="showStopAction"
          size="x-small"
          variant="text"
          icon="mdi-stop"
          :aria-label="t('aiChatV2.taskExecution.actions.cancel') || 'Stop task'"
          @click="cancelTaskExecution"
        />
        <v-chip
          v-if="activeGoal"
          size="x-small"
          :color="goalStatusDescriptor.color"
          class="ml-2"
        >
          <v-icon start size="x-small">{{ goalStatusDescriptor.icon }}</v-icon>
          <span
            class="text-truncate"
            style="max-width: 180px"
            :title="activeGoal.objective"
          >
            {{ activeGoal.objective }}
          </span>
          <span class="ml-1 font-weight-bold">
            · {{ goalStatusDescriptor.label }}
          </span>
          <v-btn
            v-if="activeGoal.status === 'running'"
            size="x-small"
            variant="text"
            icon="mdi-stop"
            :aria-label="t('aiChatV2.goalLoop.stop') || 'Stop loop'"
            @click="stopActiveLoop"
          />
        </v-chip>
        <v-chip
          v-if="activeScheduledLoop"
          size="x-small"
          :color="scheduledLoopDescriptor.color"
          class="ml-2"
        >
          <v-icon start size="x-small">mdi-clock-outline</v-icon>
          <span class="font-weight-bold">
            {{ scheduledLoopDescriptor.label }}
          </span>
          <v-btn
            v-if="
              activeScheduledLoop.status === 'active' ||
              activeScheduledLoop.status === 'running'
            "
            size="x-small"
            variant="text"
            icon="mdi-pause"
            :aria-label="t('aiChatV2.scheduledLoop.pause') || 'Pause'"
            @click="runScheduledLoopControl('pause')"
          />
          <v-btn
            v-if="activeScheduledLoop.status === 'paused'"
            size="x-small"
            variant="text"
            icon="mdi-play"
            :aria-label="t('aiChatV2.scheduledLoop.resume') || 'Resume'"
            @click="runScheduledLoopControl('resume')"
          />
          <v-btn
            size="x-small"
            variant="text"
            icon="mdi-history"
            data-testid="scheduled-loop-review-runs"
            :aria-label="
              t('aiChatV2.scheduledLoop.reviewRuns') || 'Review runs'
            "
            :title="t('aiChatV2.scheduledLoop.reviewRuns') || 'Review runs'"
            @click="openScheduledLoopRunReview"
          />
          <v-btn
            v-if="
              activeScheduledLoop.status !== 'stopped' &&
              activeScheduledLoop.status !== 'expired'
            "
            size="x-small"
            variant="text"
            icon="mdi-stop"
            :aria-label="t('aiChatV2.scheduledLoop.stop') || 'Stop loop'"
            @click="runScheduledLoopControl('stop')"
          />
        </v-chip>
      </div>
      <div class="v2-shell__header-actions">
        <AiChatV2ContextBadge
          :percent="contextPercent"
          :used-tokens="contextUsedTokens"
          :total-tokens="contextTotalTokens"
          class="mx-2"
        />
        <AiChatCompactionStatus
          :status="compactionStatus"
          :busy="compactionBusy"
          class="mx-1"
          @retry="handleCompactionRetry"
          @cancel="handleCompactionCancel"
          @open-history="historyUiEnabled && (showHistoryDrawer = true)"
        />
        <AiChatVoiceOutputToggle
          :enabled="spokenResponseEnabled"
          :saving="voiceSettingsSaving"
          class="v2-shell__speech-toggle"
          @toggle="toggleSpokenResponse"
          @open-settings="openAIProviderSettings"
        />
        <v-btn
          v-if="showCompactConversationButton"
          icon
          size="small"
          variant="text"
          :loading="isCompacting"
          :disabled="
            !activeConversationId || messages.length === 0 || chatIsRunning
          "
          @click="handleCompactStart"
          :title="
            t('aiChatV2.compact_conversation') || 'Compact conversation'
          "
        >
          <v-icon size="small">mdi-arrow-collapse</v-icon>
        </v-btn>
        <v-btn
          icon
          size="small"
          variant="text"
          v-if="historyUiEnabled"
          data-testid="ai-history-drawer-toggle"
          :disabled="!activeConversationId"
          @click="showHistoryDrawer = true"
          :title="t('aiChatHistory.drawer_title') || 'Conversation History'"
        >
          <v-icon size="small">mdi-book-search-outline</v-icon>
        </v-btn>
        <v-btn
          icon
          size="small"
          variant="text"
          @click="showConversationsDialog = true"
          :title="t('aiChatV2.conversation_history') || 'Conversation history'"
        >
          <v-icon size="small">mdi-history</v-icon>
        </v-btn>
        <v-btn
          icon
          size="small"
          variant="text"
          @click="showMCPToolManager = true"
          :title="t('aiChatV2.manage_mcp_tools') || 'Manage MCP Tools'"
        >
          <v-icon size="small">mdi-toolbox</v-icon>
        </v-btn>
        <v-btn
          icon
          size="small"
          variant="text"
          data-testid="new-conversation"
          @click="onNewConversation"
          :title="t('aiChatV2.new_conversation') || 'New conversation'"
        >
          <v-icon size="small">mdi-plus-circle</v-icon>
        </v-btn>
        <AIConversationReportButton
          :enabled="conversationReportEnabled"
          :loading="reportCapabilitiesLoading"
          :disabled-reason="conversationReportDisabledReason"
          compact
          @open="onOpenConversationReport"
        />
        <v-btn
          icon
          size="small"
          variant="text"
          @click="onClearMessages"
          :disabled="messages.length === 0"
          :title="t('aiChatV2.clear_chat') || 'Clear chat'"
        >
          <v-icon size="small">mdi-delete-outline</v-icon>
        </v-btn>
        <AgentTaskListDialog @cancel-task="handleAgentTaskCancel" />
      </div>
    </div>

    <!-- Main content (no sidebar) -->
    <div class="v2-shell__body">
      <AiChatV2Messages
        ref="messagesListRef"
        :messages="visibleMessages"
        :active-assistant-message-id="activeAssistantMessageId"
        :stream-status="streamStatus"
        :error-message="streamError ?? undefined"
        :show-typing-indicator="showTypingIndicator"
        :is-streaming="chatIsRunning"
        :retry-info="retryInfo"
        :recovery-info="recoveryInfo"
        :workspace-root="activeWorkspace?.rootPath ?? ''"
        :show-reasoning="showReasoning"
        :reported-message-ids="reportedMessageIds"
        :awaiting-tool-message-ids="awaitingToolMessageIds"
        @grant-permission="handleSkillPermissionGrant"
        @deny-permission="handleSkillPermissionDeny"
        @approve-plan="handleApprovePlan"
        @reject-plan="handleRejectPlan"
        @request-plan-changes="handleRequestPlanChanges"
        @open-artifact="(id: string) => emit('open-artifact', id)"
        @copy-artifact-html="(id: string) => emit('copy-artifact-html', id)"
        @use-generated-image="onUseGeneratedImage"
        @edit-generated-image="onEditGeneratedImage"
        @save-generated-image="onSaveGeneratedImage"
        @save-all-generated-images="onSaveAllGeneratedImages"
        @retry-generated-image-batch="onRetryGeneratedImageBatch"
        @stop-batch="onStop"
        @report="onSingleReportRequest"
      />

      <!-- Managed-browser session card: shows the live social-browser
           session (account, state, handoff controls) whenever one is
           active. Renders nothing when no session is running. -->
      <ManagedBrowserSessionCard />

      <!-- F21: live browser-batch control card (Return-now / Pause /
           Resume / Stop per task). Renders nothing without an active
           batch. -->
      <BrowserControlCards :conversation-id="activeConversationId" />

      <!-- Pinned action cards: permission + question + plan approval while awaiting user input.
           After the user approves/rejects/requests changes, the plan card moves
           into the message flow (see handleApprovePlan et al.). -->
      <div
        v-if="
          pinnedPermissionPrompt ||
          (mode === 'plan' && (pendingQuestion || pendingPlanApproval))
        "
        class="v2-shell__plan-panel"
      >
        <SkillApprovalCard
          v-if="pinnedPermissionPrompt"
          :tool-name="pinnedPermissionToolName"
          :permission-category="pinnedPermissionCategory"
          :shell-preview="pinnedPermissionShellPreview"
          :permission-preview="pinnedPermissionPermissionPreview"
          :workspace-root="activeWorkspace?.rootPath ?? ''"
          :disabled="pinnedPermissionResumeInFlight"
          :loading="pinnedPermissionResumeInFlight"
          :one-shot-only="pinnedPermissionToolResult.oneShotOnly === true"
          :taint-provenance="
            (pinnedPermissionToolResult.taintProvenance as import('@/entityTypes/untrustedContentTypes').TaintPermissionPreview | undefined) ??
            (pinnedPermissionPrompt.metadata?.taintProvenance as import('@/entityTypes/untrustedContentTypes').TaintPermissionPreview | undefined)
          "
          @grant="handlePinnedPermissionGrant"
          @deny="handlePinnedPermissionDeny"
        />
        <AiChatV2QuestionCard
          v-if="pendingQuestion"
          ref="questionCardRef"
          :question="pendingQuestion"
          @answered="handleQuestionAnswered"
        />
        <AiChatV2PlanApprovalCard
          v-if="pendingPlanApproval"
          :plan-state="pendingPlanApproval"
          :disabled="chatIsRunning"
          @approve="handleApprovePlan"
          @reject="handleRejectPlan"
          @request-changes="handleRequestPlanChanges"
        />
      </div>

      <!-- File Operations Summary Panel: lists files created/modified by the
           AI during tool execution in the active conversation. -->
      <div v-if="currentFileOps.length > 0" class="v2-shell__file-ops-panel">
        <div
          class="v2-shell__file-ops-header"
          @click="showFileOpsPanel = !showFileOpsPanel"
        >
          <v-icon size="small" class="mr-1" color="primary">
            mdi-file-document-edit-outline
          </v-icon>
          <span class="v2-shell__file-ops-summary">
            {{ currentFileOps.length }}
            {{
              currentFileOps.length === 1
                ? t("aiChatV2.file_change_one") || "file change"
                : t("aiChatV2.file_changes_other") || "file changes"
            }}
          </span>
          <span class="v2-shell__file-ops-counts">
            <v-chip
              v-if="createCount > 0"
              size="x-small"
              variant="tonal"
              color="success"
              class="ml-1"
            >
              +{{ createCount }}
            </v-chip>
            <v-chip
              v-if="editCount > 0"
              size="x-small"
              variant="tonal"
              color="info"
              class="ml-1"
            >
              ~{{ editCount }}
            </v-chip>
            <v-chip
              v-if="overwriteCount > 0"
              size="x-small"
              variant="tonal"
              color="warning"
              class="ml-1"
            >
              ~{{ overwriteCount }}
            </v-chip>
          </span>
          <v-spacer />
          <v-icon size="small">
            {{ showFileOpsPanel ? "mdi-chevron-up" : "mdi-chevron-down" }}
          </v-icon>
        </div>
        <div v-if="showFileOpsPanel" class="v2-shell__file-ops-body">
          <FileOperationBadge
            :records="currentFileOps"
            :workspace-root="activeWorkspace?.rootPath"
          />
        </div>
      </div>

      <!-- Workspace badge + required card: pinned above the composer so the
           user can see/set the workspace for the active conversation. The
           badge shows the current workspace path (or "No workspace set"),
           and the required card prompts the user to pick a folder when no
           workspace exists yet. -->
      <div class="v2-shell__workspace-panel">
        <WorkspaceBadge
          :workspace="activeWorkspace"
          :memory-count="workspaceMemoryCount"
          class="mb-1"
          @request-set-workspace="handleWorkspaceSetupRequest"
          @request-open-memory="openWorkspaceMemory"
          @request-remove-workspace="onWorkspaceRemoveRequest"
        />
        <WorkspaceRequiredCard
          v-if="showWorkspaceRequired && activeConversationId"
          :conversation-id="activeConversationId"
          @approved="onWorkspaceApproved"
          @cancel="conversationWorkspace.closeSetup()"
        />
        <!-- Phase 14 (Plan 14-04): inline trust card (D-03). Renders only
             when an approved workspace with .aifetchly instructions is
             active and not yet dismissed this session. NOT a modal/banner. -->
        <WorkspaceTrustCard
          v-if="showWorkspaceTrustCard && activeWorkspaceWatchId && activeConversationId"
          :workspace-id="activeWorkspaceWatchId"
          :conversation-id="activeConversationId"
          @trusted="onWorkspaceTrustAccepted"
          @dismissed="onWorkspaceTrustDismissed"
        />
      </div>

      <v-alert
        v-if="localToolsUnsupported"
        type="warning"
        variant="tonal"
        density="compact"
        class="mb-2"
      >
        {{ t('aiProvider.tool_warning') || 'This local provider has not confirmed tool support. Tools are disabled for this conversation.' }}
      </v-alert>

      <v-alert
        v-if="isCircuitBreakerPaused"
        type="warning"
        variant="tonal"
        density="compact"
        class="mb-2"
        data-testid="scheduled-loop-circuit-breaker-notice"
      >
        <span>{{
          t("aiChatV2.scheduledLoop.circuitBreaker") ||
          "Loop paused: external content repeatedly tried to instruct the AI."
        }}</span>
        <v-btn
          size="x-small"
          variant="text"
          class="ml-2"
          data-testid="scheduled-loop-circuit-breaker-review"
          @click="openScheduledLoopRunReview"
        >
          {{ t("aiChatV2.scheduledLoop.reviewRuns") || "Review runs" }}
        </v-btn>
      </v-alert>

      <v-dialog v-model="showWorkspaceMemory" max-width="760">
        <v-card>
          <v-card-title class="d-flex align-center">
            <v-icon class="mr-2">mdi-brain</v-icon>
            <span>{{
              t("workspaceMemory.panelTitle") || "Workspace memory"
            }}</span>
            <v-spacer />
            <v-btn icon="mdi-close" variant="text" size="small" @click="showWorkspaceMemory = false" />
          </v-card-title>
          <v-divider />
          <WorkspaceMemoryPanel
            v-if="activeConversationId"
            :conversation-id="activeConversationId"
            :workspace="activeWorkspace"
            @change="refreshWorkspaceMemoryCount"
          />
        </v-card>
      </v-dialog>

      <!-- Scheduled-loop turns stream directly into the normal chat message
           list (see handleScheduledStream) so they look identical to
           interactive responses. No separate running-area bubble. -->

      <AiChatSelectedContext
        v-if="historyUiEnabled"
        :selections="selectedContextItems"
        @remove="removeSelectedContext"
        @clear="clearSelectedContext"
      />

      <AiChatV2QueuedMessages
        :pending-messages="activePendingMessages"
        :runtime-status="authoritativeRuntimeStatus"
        @steer="onSteerPending"
        @cancel="onCancelPending"
        @resume="onResumePending"
      />

      <AiChatV2Composer
        :is-streaming="chatIsRunning"
        :is-processing="isPreparingAttachments"
        :voice-enabled="voiceInputEnabled"
        :voice-auto-send="voiceAutoSend"
        :voice-max-recording-ms="voiceMaxRecordingMs"
        :voice-model-missing="voiceMissingModel"
        :voice-runtime-unavailable="voiceRuntimeUnavailable"
        :voice-model-installing="voiceModelInstalling"
        :voice-model-install-error="voiceModelInstallError"
        :voice-playback-error="voicePlaybackError"
        :voice-speaking="voiceSpeaking"
        :voice-chat-ready="voiceChatReady"
        :conversation-id="activeConversationId"
        :selected-generated-images="selectedGeneratedImageViews"
        :generated-image-reference-limit="GENERATED_IMAGE_REFERENCE_LIMIT"
        :generated-image-focus-signal="composerFocusSignal"
        @send="onSend"
        @stop="onStop"
        @request-workspace="handleWorkspaceSetupRequest"
        @install-voice-model="handleInstallVoiceModel"
        @install-voice-runtime="handleInstallVoiceRuntime"
        @voice-recording-start="onVoiceRecordingStart"
        @stop-speaking="onStopSpeaking"
        @open-voice-settings="openAIProviderSettings"
        @remove-generated-image="onRemoveGeneratedImage"
        @clear-generated-images="onClearGeneratedImages"
        @reorder-generated-images="onReorderGeneratedImages"
      >
        <template #prepend>
          <AiChatV2ModeSelector v-model="mode" :disabled="chatIsRunning" />
          <AiChatV2ModelSelector
            v-model="selectedModel"
            :items="availableModels"
            :default-model="defaultModelId"
            :loading="availableModels.length === 0"
            class="ml-2"
          />
          <AiChatV2ReasoningEffortSelector
            :disabled="!supportsReasoningEffort"
            v-model="reasoningEffort"
            class="ml-2"
          />
          <AiChatV2ToolApprovalModeSelector
            v-model="toolApprovalMode"
            class="ml-2"
            @update:model-value="onToolApprovalModeChange"
          />
          <v-tooltip location="bottom">
            <template #activator="{ props: activatorProps }">
              <v-chip
                v-if="providerLabel"
                v-bind="activatorProps"
                size="x-small"
                :color="providerChipColor"
                variant="tonal"
                class="ml-2 cursor-pointer"
                @click="openAIProviderSettings"
              >
                <v-icon start size="small">mdi-robot-outline</v-icon>
                {{ providerLabel }}
              </v-chip>
            </template>
            <span>{{ t('aiProvider.title') || 'AI Provider' }}</span>
          </v-tooltip>
        </template>
      </AiChatV2Composer>
    </div>

    <!-- MCP Tool Manager Dialog -->
    <MCPToolManager v-model="showMCPToolManager" />

    <!-- Scheduled-loop read-only tool approval (FR-16): unattended execution
         cannot prompt at run time, so approval happens once before persistence. -->
    <ScheduledLoopToolApprovalDialog
      v-if="pendingScheduledLoop"
      v-model="showScheduledLoopApproval"
      :raw-command="pendingScheduledLoop.rawCommand"
      :prompt="pendingScheduledLoop.action.prompt"
      @confirm="onScheduledLoopApprovalConfirm"
      @cancel="onScheduledLoopApprovalCancel"
    />

    <ScheduledLoopRunReviewDialog
      v-model="showScheduledLoopRunReview"
      :runs="scheduledLoopRuns"
      :loading="scheduledLoopRunsLoading"
      :can-resume="activeScheduledLoop?.status === 'paused'"
      :circuit-breaker-paused="isCircuitBreakerPaused"
      @resume="onScheduledLoopReviewResume"
    />

    <!-- Ambiguity chooser (shared component — capability parity FR-IMG-006). -->
    <GeneratedImageChooserDialog
      v-model="showGeneratedImageChooser"
      :candidates="ambiguityCandidates"
      @select="chooseAmbiguityCandidate"
      @cancel="cancelAmbiguityChooser"
    />

    <!-- Batch confirmation (shared component — capability parity FR-IMG-008). -->
    <GeneratedImageBatchConfirmDialog
      v-model="showBatchConfirmDialog"
      :count="pendingGeneratedImageBatchCount"
      @confirm="confirmGeneratedImageBatch"
      @decline="declineGeneratedImageBatch"
    />

    <!-- Generated-image preflight errors (fusion limit, reference limit). -->
    <v-snackbar
      v-model="showGeneratedImageNotice"
      timeout="4000"
      location="bottom"
      data-testid="ai-chat-generated-error-toast"
    >
      {{ generatedImageNotice }}
    </v-snackbar>



    <v-snackbar
      v-model="scheduledPermissionNotice"
      timeout="5000"
      location="bottom"
      data-testid="scheduled-permission-notice"
    >
      {{ scheduledPermissionNoticeText }}
    </v-snackbar>

    <v-snackbar v-model="compactNotice" timeout="3000" location="bottom">
      {{
        t("aiChatV2.compact_completed") ||
        "Conversation compacted into memory."
      }}
    </v-snackbar>

    <!-- Continue/Retry successor feedback (FR-14): surfaces denied / conflict /
         reused / error outcomes so the user is never left staring at a silent
         badge after clicking Continue or Retry. -->
    <v-snackbar
      v-model="taskSuccessorNotice"
      timeout="5000"
      location="bottom"
      data-testid="task-successor-notice"
    >
      {{ taskSuccessorNoticeText }}
    </v-snackbar>

    <AiChatVoiceRuntimeInstallDialog
      v-model="voiceRuntimeInstallDialog"
      :installing="voiceRuntimeInstalling"
      :error="voiceRuntimeInstallError"
      :size-text="voiceRuntimeInstallSizeText"
      :progress-text="voiceRuntimeInstallProgressText"
      :percent="voiceRuntimeInstallPercent"
      @confirm="confirmInstallVoiceRuntime"
    />

    <!-- Spoken-response speech-model install popup: opens when the user
         enables spoken responses before a TTS model is installed, and lets
         them install it in place (spec 2026-10-26). -->
    <AiChatVoiceTtsModelInstallDialog
      v-model="voiceTtsInstallPrompt"
      :installing="voiceModelInstalling"
      :error="voiceModelInstallError"
      @confirm="handleInstallTtsModel"
      @open-settings="openAIProviderSettings"
    />

    <!-- Conversation history dialog -->
    <v-dialog v-model="showConversationsDialog" max-width="500" scrollable>
      <v-card>
        <v-card-title class="d-flex align-center justify-space-between">
          <span>{{
            t("aiChatV2.conversation_history") || "Conversation History"
          }}</span>
          <v-btn
            icon
            size="small"
            variant="text"
            @click="showConversationsDialog = false"
          >
            <v-icon>mdi-close</v-icon>
          </v-btn>
        </v-card-title>
        <v-divider></v-divider>
        <div class="px-3 pt-3">
          <v-text-field
            v-model="conversationSearch"
            :placeholder="
              t('aiChatV2.search_conversations') || 'Search conversations...'
            "
            prepend-inner-icon="mdi-magnify"
            density="compact"
            variant="outlined"
            clearable
            hide-details
            @click:clear="conversationSearch = ''"
          />
          <v-progress-linear
            v-if="searchingConversations"
            indeterminate
            color="primary"
            height="2"
            class="mt-1"
          />
        </div>
        <v-card-text style="padding: 0">
          <div
            v-if="conversations.length === 0 && !searchingConversations"
            class="pa-4 text-center"
          >
            <v-icon size="48" color="grey-lighten-2">mdi-chat-outline</v-icon>
            <p class="mt-4 text-grey">
              {{
                conversationSearch
                  ? t("aiChatV2.no_search_results") || "No conversations found"
                  : t("aiChatV2.no_conversations") || "No conversations yet"
              }}
            </p>
          </div>
          <v-list v-else density="comfortable">
            <v-list-item
              v-for="conv in conversations"
              :key="conv.conversationId"
              :class="{
                'bg-primary-lighten-5':
                  conv.conversationId === activeConversationId,
              }"
              @click="onSelectConversation(conv.conversationId)"
            >
              <template v-slot:prepend>
                <v-icon color="primary">mdi-chat</v-icon>
              </template>
              <v-list-item-title>{{
                truncateText(conv.title, 60)
              }}</v-list-item-title>
              <v-list-item-subtitle>
                <div class="d-flex align-center mt-1">
                  <v-icon size="x-small" class="mr-1">mdi-clock-outline</v-icon>
                  <span>{{ formatTimestamp(conv.lastMessageTimestamp) }}</span>
                </div>
              </v-list-item-subtitle>
              <template v-slot:append>
                <v-progress-circular
                  v-if="isConversationRunning(conv)"
                  indeterminate
                  size="16"
                  width="2"
                  color="primary"
                  class="ml-2"
                  :title="
                    t('aiChatV2.conversation_running') ||
                    'Conversation is running'
                  "
                />
              </template>
            </v-list-item>
          </v-list>
        </v-card-text>
      </v-card>
    </v-dialog>
    <!-- Recoverable-history browser drawer (technical-design §13.1, §18 stage 3).
         Gated on the history-UI rollout flag: no drawer, toggle, or selection
         chips when the stage is off so users cannot select passages that
         resolve to empty. -->
    <AiChatHistoryDrawer
      v-if="activeConversationId && historyUiEnabled"
      v-model="showHistoryDrawer"
      :conversation-id="activeConversationId"
      @select="handleHistorySelect"
      @navigate="handleHistoryNavigate"
    />
    <!-- Single-output report dialog (lifted from AiChatV2Messages, design §11.1). -->
    <AIContentReportDialog
      v-if="singleReportDialogOpen && activeSingleDescriptor"
      v-model="singleReportDialogOpen"
      :descriptor="activeSingleDescriptor"
      @submitted="onSingleReportSubmitted"
    />
    <!-- Multi-select conversation report dialog (design §10.3). NOT AI-gated. -->
    <AIConversationReportDialog
      v-if="conversationReportDialogOpen && conversationReportSnapshot"
      v-model="conversationReportDialogOpen"
      :snapshot="conversationReportSnapshot"
      @submitted="onConversationReportSubmitted"
    />
  </div>
</template>

<script setup lang="ts">
import {
  ref,
  computed,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount,
} from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { handleAiNavigationToolResult } from "@/views/utils/aiNavigationResultHandler";
import { MessageType } from "@/entityTypes/commonType";
import { useChatReportState } from "@/views/store/chatReportState";
import type {
  AIChatPendingCreateResult,
  AIChatPendingMessageEvent,
  AIChatPendingMessageView,
  ChatV2MessageView,
  ChatV2ConversationSummary,
  ChatV2StreamChunk,
  ChatV2StreamRequest,
  ChatV2MessageMetadata,
  ChatV2UploadedAttachment,
  ChatV2AttachmentMetadata,
  ChatToolApprovalMode,
  ChatV2RuntimeStatus,
  ChatV2AutoCompactedEvent,
  ChatV2GeneratedImageReference,
  ChatV2CompactionProgressEvent,
} from "@/entityTypes/aiChatV2Types";
import type {
  AIChatPlanStateView,
  AIChatPlanQuestionView,
  AskUserQuestionAnswer,
  ChatV2Mode,
} from "@/entityTypes/aiChatPlanTypes";
import {
  windowInvoke,
} from "@/views/utils/apirequest";
import {
  AI_CHAT_V2_RESUME_TOOL_AFTER_PERMISSION,
} from "@/config/channellist";
import {
  clearChatV2StreamListeners,
  attachChatV2SuccessorStream,
  clearChatV2Conversation,
  getChatV2Conversations,
  getChatV2History,
  awaitChatV2Turn,
  createChatV2PendingMessage,
  steerChatV2PendingMessage,
  cancelChatV2PendingMessage,
  resumeChatV2PendingQueue,
  subscribeChatV2PendingEvents,
  stopChatV2Stream,
  getChatV2PlanState,
  startCompaction,
  subscribeAutoCompacted,
  unsubscribeAutoCompacted,
  answerChatV2Question,
  approveChatV2Plan,
  rejectChatV2Plan,
  requestChatV2PlanChanges,
  getOpenAIChatModels,
  getChatV2ToolApprovalMode,
  setChatV2ToolApprovalMode,
  detachChatV2ConversationStreamListeners,
  exportGeneratedImage,
  getCompactionStatus,
  cancelCompaction,
  subscribeCompactionProgress,
  unsubscribeCompactionProgress,
  denyChatV2ToolPermission,
} from "@/views/api/aiChatV2";
import { cancelVoiceJob } from "@/views/api/aiChatV2Voice";
import { recordWorkspaceActionCount } from "@/views/api/aiChatWorkspaceActions";
import { useAiChatVoice } from "@/views/composables/useAiChatVoice";
import * as aiChatV2Api from "@/views/api/aiChatV2";
import {
  AI_PROVIDER_SETTINGS_CHANGED_EVENT,
  getAIProviderSettings,
} from "@/views/api/aiProvider";
import type { AIProviderSettingsView } from "@/entityTypes/aiProviderTypes";
import {
  dispatchSlashCommand,
  listSlashCommands,
  onAifetchlyConfigChanged,
} from "@/views/api/slashCommands";
import AiChatV2Messages from "./AiChatV2Messages.vue";
import AiChatV2QueuedMessages from "./AiChatV2QueuedMessages.vue";
import AiChatV2Composer from "./AiChatV2Composer.vue";
import AiChatV2ModeSelector from "./AiChatV2ModeSelector.vue";
import AiChatV2ModelSelector from "./AiChatV2ModelSelector.vue";
import AiChatV2ReasoningEffortSelector from "./AiChatV2ReasoningEffortSelector.vue";
import AiChatV2ToolApprovalModeSelector from "./AiChatV2ToolApprovalModeSelector.vue";
import AiChatV2QuestionCard from "./AiChatV2QuestionCard.vue";
import ManagedBrowserSessionCard from "./ManagedBrowserSessionCard.vue";
import BrowserControlCards from "./BrowserControlCards.vue";
import AiChatV2PlanApprovalCard from "./AiChatV2PlanApprovalCard.vue";
import AiChatV2PlanStatusBadge from "./AiChatV2PlanStatusBadge.vue";
import TaskExecutionStatusBadge from "./TaskExecutionStatusBadge.vue";
import AiChatV2ContextBadge from "./AiChatV2ContextBadge.vue";
import AiChatCompactionStatus from "./AiChatCompactionStatus.vue";
import AiChatHistoryDrawer from "./AiChatHistoryDrawer.vue";
import AiChatSelectedContext from "./AiChatSelectedContext.vue";
import type { SelectedContextItem } from "./selectedContextTypes";
import type { HistoryExcerpt } from "@/entityTypes/aiChatArchiveTypes";
import type { CompactionStatusSnapshot } from "@/service/AIChatCompactionCoordinator";
import FileOperationBadge from "../aiChat/FileOperationBadge.vue";
import SkillApprovalCard from "../aiChat/SkillApprovalCard.vue";
import MCPToolManager from "../aiChat/MCPToolManager.vue";
import AgentTaskListDialog from "./AgentTaskListDialog.vue";
import ScheduledLoopToolApprovalDialog from "./ScheduledLoopToolApprovalDialog.vue";
import ScheduledLoopRunReviewDialog from "./ScheduledLoopRunReviewDialog.vue";
import { listAiMessageTaskRuns } from "@/views/api/aiMessageTask";
import { UNTRUSTED_CIRCUIT_BREAKER_REASON } from "@/service/untrustedContent/ScheduledSafetyCircuitBreaker";
import GeneratedImageChooserDialog from "./GeneratedImageChooserDialog.vue";
import { cancelAgentTask } from "@/views/api/agentRuntime";
import GeneratedImageBatchConfirmDialog from "./GeneratedImageBatchConfirmDialog.vue";
import WorkspaceBadge from "./WorkspaceBadge.vue";
import WorkspaceRequiredCard from "./WorkspaceRequiredCard.vue";
import WorkspaceMemoryPanel from "./WorkspaceMemoryPanel.vue";
import WorkspaceTrustCard from "./WorkspaceTrustCard.vue";
import AiChatVoiceOutputToggle from "./AiChatVoiceOutputToggle.vue";
import AiChatVoiceRuntimeInstallDialog from "./AiChatVoiceRuntimeInstallDialog.vue";
import AiChatVoiceTtsModelInstallDialog from "./AiChatVoiceTtsModelInstallDialog.vue";
import { useConversationWorkspace } from "@/views/composables/useConversationWorkspace";
import { useConversationScopedOverlays } from "@/views/composables/aiChatWorkspace/useConversationScopedOverlays";
import {
  createGoal,
  getActiveGoal,
  startGoalLoop,
  stopGoalLoop,
} from "@/views/api/aiChatGoal";
import {
  continueTask,
  retryTask,
  getChatV2TaskExecutionState,
} from "@/views/api/aiChatTaskExecution";
import {
  parseAiGoalCommand,
  isValidLoopCount,
} from "@/views/utils/aiGoalCommand";
import { parseAiLoopCommand } from "@/service/slashCommands/AiChatLoopCommandParser";
import { pastedBlocksFromSend } from "@/service/pastedText/PastedTextDisplay";
import {
  parseSkillSlashCommand,
  SKILL_SLASH_DEFAULT_TASK,
} from "@/service/slashCommands/skillSlashCommand";
import { invokePromptSkill } from "@/views/api/skillInstallation";
import {
  createScheduledLoop,
  controlScheduledLoop,
  getScheduledLoopStatus,
  subscribeConversationUpdated,
  unsubscribeConversationUpdated,
  subscribeScheduledStream,
} from "@/views/api/aiChatScheduledLoop";
import type { AIChatGoalView } from "@/entityTypes/aiChatGoalTypes";
import type {
  AiTaskExecutionStatus,
  TaskOutcome,
} from "@/entityTypes/aiTaskExecutionTypes";
import type {
  ScheduledLoopView,
  ScheduledLoopParseErrorCode,
  ScheduledLoopRunReviewItem,
  ChatV2ConversationUpdatedEvent,
  ChatV2ScheduledStreamEvent,
} from "@/entityTypes/aiChatScheduledLoopTypes";
import type { WorkspaceTrustScope } from "@/entityTypes/aiChatV2Types";
import type { SlashCommandView } from "@/entityTypes/slashCommandTypes";
import type { FileOperationRecord } from "@/entityTypes/fileOperationTypes";
import {
  extractArtifactMetadata,
  extractToolOutputDescriptors,
  extractPluginArtifacts,
  ensureArtifactMetadata,
  ensureToolOutputMetadata,
  ensurePluginArtifactMetadata,
} from "./artifactMetadata";
import {
  extractFileOperationsFromMessages,
  mergeFileOperationRecords,
  type MessageWithMaybeFileToolResult,
} from "./fileOperationMetadata";
import {
  subscribeToFileOperations,
  unsubscribeFromFileOperations,
} from "@/views/api/aiChat";
import type { OpenAIModel } from "@/api/aiChatApi";
import {
  computeContextPercent,
  estimateVisibleContextTokens,
  resolveContextWindow,
  DEFAULT_CONTEXT_WINDOW,
} from "./contextUsageUtil";
import {
  clearToolProgressForToolResult,
  collectAwaitingToolMessageIds,
  hasPendingToolExecution,
  markPermissionPromptExecuting,
} from "./toolExecutionStateUtil";
import { isPlanStateActive } from "./planStateUtil";
import {
  AI_CHAT_REASONING_VISIBILITY_CHANGED_EVENT,
  readAiChatReasoningVisible,
  useChatReasoningEffort,
  type AiChatReasoningVisibilityChangedDetail,
} from "@/views/utils/aiChatReasoningPreference";
import {
  AUTH_EXPIRED_SENTINEL,
  QUOTA_EXHAUSTED_SENTINEL,
  IMAGE_EDIT_UNAVAILABLE_SENTINEL,
  IMAGE_EDIT_PROVIDER_FAILED_SENTINEL,
} from "@/service/AIChatErrorSentinels";
import {
  inferGeneratedImageReferences,
  isFusionWording,
} from "./generatedImageReferenceInference";
import type { GeneratedImageReferenceView } from "./generatedImageReferenceView";
import AIConversationReportButton from "@/views/components/aiContentReport/AIConversationReportButton.vue";
import AIContentReportDialog from "@/views/components/aiContentReport/AIContentReportDialog.vue";
import AIConversationReportDialog from "@/views/components/aiContentReport/AIConversationReportDialog.vue";
import {
  buildChatV2ConversationSnapshot,
  hasEligibleChatV2Candidate,
} from "@/views/components/aiContentReport/conversationReportSnapshot";
import { useReportCapabilities } from "@/views/utils/reportCapabilities";
import type { ReportableOutputDescriptor } from "@/views/components/aiContentReport/reportableOutput";

/**
 * Rough chars→tokens ratio used to drive a live-updating estimate while
 * tokens stream. Real usage from the server overrides this on turn end.
 */
const CHARS_PER_TOKEN_ESTIMATE = 4;

/**
 * Sentinel value used in the model selector for the "Auto" option.
 * When selected, the actual model sent to the server resolves to the
 * API's `default_model`, and the context badge reads the default model's
 * context_size from the model list.
 */
const AUTO_MODEL_VALUE = "auto";

type Status = "idle" | "streaming" | "cancelled" | "error";
type ShellPreview = {
  command: string;
  cwd?: string;
  shell: string;
  timeout_ms: number;
};

const emit = defineEmits<{
  (e: "open-artifact", artifactId: string): void;
  (e: "copy-artifact-html", artifactId: string): void;
}>();

const { t } = useI18n();
const router = useRouter();

interface AiPromptRequest {
  id: number;
  text: string;
}

interface AiOpenConversationRequest {
  id: number;
  conversationId: string;
}

const props = defineProps<{
  promptRequest?: AiPromptRequest | null;
  openConversationRequest?: AiOpenConversationRequest | null;
}>();

const lastHandledPromptRequestId = ref<number | null>(null);
const lastHandledOpenConversationRequestId = ref<number | null>(null);
const conversations = ref<ChatV2ConversationSummary[]>([]);
const activeConversationId = ref<string | null>(null);
const messages = ref<ChatV2MessageView[]>([]);
// Conversation report (v2) orchestration — lifted from AiChatV2Messages
// (design §11.1). The single-output dialog and the conversation dialog share
// this mount point; the per-message button now emits `report` upward.
const conversationReportDialogOpen = ref(false);
const conversationReportSnapshot = ref<
  ReturnType<typeof buildChatV2ConversationSnapshot> | null
>(null);
// R9 B04 (FR-RPT-009 / AD-005): the module-scope session singleton is the
// owner; it survives remounts. Same pattern as useInnerPageShellFlag.
const chatReportState = useChatReportState();
const reportedMessageIds = chatReportState.reportedMessageIds;
const singleReportDialogOpen = ref(false);
const activeSingleDescriptor = ref<ReportableOutputDescriptor | null>(null);

const isStreaming = ref(false);
const authoritativeRuntimeStatus = ref<ChatV2RuntimeStatus>("idle");
const streamError = ref<string | null>(null);
const activeAssistantMessageId = ref<string | null>(null);
// Flipped to true once the first visible AI chunk (token/tool_call/etc)
// arrives. Drives the typing indicator while we wait for the AI response.
const receivedFirstResponse = ref(false);
// Tracks the active reconnection attempt when the AI server connection
// drops and is being retried. Null when no retry is in progress.
type RetryInfo = {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
};
const retryInfo = ref<RetryInfo | null>(null);
// Active seven-layer recovery status. Null when no recovery layer is
// running. Cleared on token/tool_call/complete/cancelled/error.
type RecoveryInfo = {
  layer: import("@/service/AIChatRecoveryTypes").AIChatRecoveryLayer;
  reason: import("@/service/AIChatRecoveryTypes").AIChatRecoveryReason;
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
  elapsedMs?: number;
  originalModel?: string;
  currentModel?: string;
  fallbackModel?: string;
  message?: string;
};
const recoveryInfo = ref<RecoveryInfo | null>(null);
const showConversationsDialog = ref(false);
const showMCPToolManager = ref(false);
const isCompacting = ref(false);
const compactNotice = ref(false);
// Persistent (timeout=-1) notice shown when a scheduled run pauses for
// interactive tool permission — action-required, so it stays until dismissed.
const scheduledPermissionNotice = ref(false);
const scheduledPermissionNoticeText = ref("");
// Continue/Retry successor UI state (FR-14): a shared in-flight flag disables
// BOTH buttons while a successor IPC call is pending (prevents double-click
// races that mint duplicate successors), and a snackbar surfaces non-created
// outcomes (denied/conflict/reused/error) so the user always gets feedback.
const isTaskSuccessorLoading = ref(false);
const taskSuccessorNotice = ref(false);
const taskSuccessorNoticeText = ref("");
// Recoverable-history + incremental-compaction state (technical-design §13).
const showHistoryDrawer = ref(false);
/**
 * History-UI rollout flag (design §18 stage 3). Fail-closed: false until the
 * main-process flag read resolves true. When false the drawer toggle,
 * selected-context chips, and "use in next reply" affordances are hidden so
 * users cannot select passages that backend resolution would no-op.
 */
const historyUiEnabled = ref(false);
const compactionStatus = ref<CompactionStatusSnapshot | null>(null);
const compactionBusy = ref(false);
const selectedContextItems = ref<SelectedContextItem[]>([]);
/**
 * Per-conversation selection drafts (§13.3, FR-10): switching conversations
 * preserves each conversation's draft instead of discarding it, so context
 * choices never leak across chats and are restored on return.
 */
const selectedContextDrafts = ref<Map<string, SelectedContextItem[]>>(new Map());
/**
 * Stable submission identity (§13.3): kept until acceptance is resolved.
 * Transport retry reuses the same ID so the backend reuses the accepted
 * user-turn metadata instead of duplicating the message + selected context.
 * Provider-failure retry re-executes the existing turn rather than adding a
 * second selected-context message.
 */
const pendingSubmissionId = ref<string | null>(null);
const stoppedPendingToolConversationIds = ref<Set<string>>(new Set());
// Template ref on AiChatV2Messages so we can force-scroll to the bottom after
// history loads (the internal pinnedToBottom flag may be stale from a previous
// conversation).
const messagesListRef = ref<{ scrollToBottomForce: () => Promise<void> } | null>(null);

interface MessageListController {
  get(): ChatV2MessageView[];
  set(nextMessages: ChatV2MessageView[]): void;
}

interface ConversationRuntimeState {
  messages: ChatV2MessageView[];
  isStreaming: boolean;
  activeAssistantMessageId: string | null;
  receivedFirstResponse: boolean;
  streamError: string | null;
  retryInfo: RetryInfo | null;
  recoveryInfo: RecoveryInfo | null;
  /** Non-terminal queued messages (message-queue PRD §7.2). */
  pendingMessages: AIChatPendingMessageView[];
}

const conversationRuntime = ref<Map<string, ConversationRuntimeState>>(
  new Map()
);

const createIdleRuntimeState = (): ConversationRuntimeState => ({
  messages: [],
  isStreaming: false,
  activeAssistantMessageId: null,
  receivedFirstResponse: false,
  streamError: null,
  retryInfo: null,
  recoveryInfo: null,
  pendingMessages: [],
});

// -------------------------------------------------------------------------
// Pending-message queue state (message-queue PRD)
// -------------------------------------------------------------------------

/** Parked turn renderers for messages that dispatch later (queued case). */
interface ParkedQueuedTurn {
  readonly conversationId: string;
  readonly pendingMessageId: string;
  readonly activate: (assistantMessageId: string) => void;
}
const parkedQueuedTurns = new Map<string, ParkedQueuedTurn>();
let unsubscribePendingEvents: (() => void) | null = null;
// Per-listener teardown for the shared scheduled-stream channel (bugfix
// 2026-11-02): the selected-conversation store owns its own listener on the
// same channel, so unmount must remove exactly this listener.
let unsubscribeScheduledStreamListener: (() => void) | null = null;

const upsertPendingMessage = (view: AIChatPendingMessageView): void => {
  const current =
    getConversationRuntimeState(view.conversationId).pendingMessages ?? [];
  const exists = current.some(
    (entry) => entry.pendingMessageId === view.pendingMessageId
  );
  const next = exists
    ? current.map((entry) =>
        entry.pendingMessageId === view.pendingMessageId ? view : entry
      )
    : [...current, view];
  patchConversationRuntimeState(view.conversationId, {
    pendingMessages: next,
  });
};

const removePendingMessage = (
  conversationId: string,
  pendingMessageId: string
): void => {
  const current =
    getConversationRuntimeState(conversationId).pendingMessages ?? [];
  patchConversationRuntimeState(conversationId, {
    pendingMessages: current.filter(
      (entry) => entry.pendingMessageId !== pendingMessageId
    ),
  });
};

/** Park a queued message's turn renderer until its dispatch starts. */
const parkQueuedPendingTurn = (
  view: AIChatPendingMessageView,
  activate: (assistantMessageId: string) => void
): void => {
  upsertPendingMessage(view);
  parkedQueuedTurns.set(view.pendingMessageId, {
    conversationId: view.conversationId,
    pendingMessageId: view.pendingMessageId,
    activate,
  });
};

/**
 * Pending lifecycle events are refreshable hints: upsert the view, activate
 * parked turn renderers on dispatch, and drop bubbles once delivered.
 */
const handlePendingEvent = (event: AIChatPendingMessageEvent): void => {
  if (event.pendingMessage) {
    upsertPendingMessage(event.pendingMessage);
  }
  const parked = parkedQueuedTurns.get(event.pendingMessageId);
  if (parked && event.status === "dispatching") {
    const assistantId =
      event.pendingMessage?.activeAssistantMessageId ?? undefined;
    if (assistantId) {
      parked.activate(assistantId);
      parkedQueuedTurns.delete(event.pendingMessageId);
    }
  }
  if (
    event.status === "sent" ||
    event.status === "cancelled" ||
    event.status === "applied"
  ) {
    removePendingMessage(event.conversationId, event.pendingMessageId);
    parkedQueuedTurns.delete(event.pendingMessageId);
  }
};

const onSteerPending = async (pendingMessageId: string): Promise<void> => {
  const conversationId = activeConversationId.value;
  if (!conversationId) return;
  try {
    const view = await steerChatV2PendingMessage(
      conversationId,
      pendingMessageId
    );
    if (view) {
      upsertPendingMessage(view);
    }
  } catch (err) {
    streamError.value =
      err instanceof Error
        ? err.message
        : t("aiChatV2.queue.steer_failed") || "Couldn't steer this message.";
  }
};

const onCancelPending = async (pendingMessageId: string): Promise<void> => {
  const conversationId = activeConversationId.value;
  if (!conversationId) return;
  try {
    await cancelChatV2PendingMessage(conversationId, pendingMessageId);
  } catch (err) {
    console.error("[ai-chat-v2] cancel pending failed:", err);
  }
};

const onResumePending = async (conversationId: string): Promise<void> => {
  try {
    await resumeChatV2PendingQueue(conversationId);
  } catch (err) {
    console.error("[ai-chat-v2] resume queue failed:", err);
  }
};

const activePendingMessages = computed<AIChatPendingMessageView[]>(() => {
  const conversationId = activeConversationId.value;
  if (!conversationId) return [];
  return getConversationRuntimeState(conversationId).pendingMessages ?? [];
});

const getConversationRuntimeState = (
  conversationId: string
): ConversationRuntimeState => {
  return (
    conversationRuntime.value.get(conversationId) ?? createIdleRuntimeState()
  );
};

const applyRuntimeFieldsToActive = (
  state: ConversationRuntimeState,
  options: { applyMessages?: boolean } = {}
): void => {
  if (options.applyMessages) {
    messages.value = state.messages;
  }
  isStreaming.value = state.isStreaming;
  activeAssistantMessageId.value = state.activeAssistantMessageId;
  receivedFirstResponse.value = state.receivedFirstResponse;
  streamError.value = state.streamError;
  retryInfo.value = state.retryInfo;
  recoveryInfo.value = state.recoveryInfo;
};

const resetActiveRuntimeFields = (): void => {
  isStreaming.value = false;
  activeAssistantMessageId.value = null;
  receivedFirstResponse.value = false;
  streamError.value = null;
  retryInfo.value = null;
  recoveryInfo.value = null;
};

const patchConversationRuntimeState = (
  conversationId: string,
  patch: Partial<ConversationRuntimeState>
): ConversationRuntimeState => {
  const current = getConversationRuntimeState(conversationId);
  const nextState: ConversationRuntimeState = {
    ...current,
    ...patch,
  };
  const nextMap = new Map(conversationRuntime.value);
  nextMap.set(conversationId, nextState);
  conversationRuntime.value = nextMap;
  if (activeConversationId.value === conversationId) {
    applyRuntimeFieldsToActive(nextState, {
      applyMessages: patch.messages !== undefined,
    });
  }
  return nextState;
};

const clearConversationRuntimeState = (conversationId: string): void => {
  if (!conversationRuntime.value.has(conversationId)) return;
  const nextMap = new Map(conversationRuntime.value);
  nextMap.delete(conversationId);
  conversationRuntime.value = nextMap;
};

const markConversationRuntimeStopped = (
  conversationId: string | null | undefined,
  errorMessage?: string
): void => {
  if (!conversationId) {
    resetActiveRuntimeFields();
    if (errorMessage) {
      streamError.value = errorMessage;
    }
    return;
  }
  patchConversationRuntimeState(conversationId, {
    isStreaming: false,
    activeAssistantMessageId: null,
    retryInfo: null,
    recoveryInfo: null,
    streamError: errorMessage ?? null,
  });
};

const markActiveConversationRuntimeStopped = (errorMessage?: string): void => {
  markConversationRuntimeStopped(activeConversationId.value, errorMessage);
};

// --- Conversation-scoped generated-image selection (composer tray) ---
interface GeneratedImageDraftState {
  readonly references: ChatV2GeneratedImageReference[];
}

type GeneratedImageDraftMap = Map<string, GeneratedImageDraftState>;

/** Hard cap on stored selections per conversation (direct requests cap at 3). */
const GENERATED_IMAGE_DRAFT_CAP = 50;
/** Max generated-image refs attached to a single direct request. */
const GENERATED_IMAGE_REFERENCE_LIMIT = 3;
/** Draft key used before a conversation id exists (brand-new chat). */
const DRAFT_KEY_PENDING = "__pending_conversation__";
/** Neutral instruction sent when the user attaches refs but no text. */
const GENERATED_IMAGE_FALLBACK_PROMPT = "Describe the selected image.";

const draftKeyFor = (conversationId: string | null): string =>
  conversationId ?? DRAFT_KEY_PENDING;

const generatedImageDrafts = ref<GeneratedImageDraftMap>(new Map());

const sameGeneratedImageRef = (
  a: ChatV2GeneratedImageReference,
  b: ChatV2GeneratedImageReference
): boolean => a.messageId === b.messageId && a.imageIndex === b.imageIndex;

const setGeneratedImageDraft = (
  key: string,
  references: ChatV2GeneratedImageReference[]
): void => {
  const nextMap: GeneratedImageDraftMap = new Map(generatedImageDrafts.value);
  if (references.length === 0) nextMap.delete(key);
  else nextMap.set(key, { references });
  generatedImageDrafts.value = nextMap;
};

const getGeneratedImageDraft = (
  conversationId: string | null
): ChatV2GeneratedImageReference[] =>
  [...(generatedImageDrafts.value.get(draftKeyFor(conversationId))?.references ?? [])];

const activeGeneratedImageRefs = computed<ChatV2GeneratedImageReference[]>(() =>
  getGeneratedImageDraft(activeConversationId.value)
);

function resolveGeneratedImageViewModel(
  reference: ChatV2GeneratedImageReference
): GeneratedImageReferenceView {
  const message = messages.value.find((m) => m.id === reference.messageId);
  const image = message?.metadata?.generatedImages?.[reference.imageIndex];
  return {
    reference,
    fileName:
      typeof image?.file_name === "string" ? image.file_name : undefined,
    thumbUrl: typeof image?.url === "string" ? image.url : undefined,
  };
}

const selectedGeneratedImageViews = computed<GeneratedImageReferenceView[]>(
  () => activeGeneratedImageRefs.value.map(resolveGeneratedImageViewModel)
);

const composerFocusSignal = ref(0);

function onUseGeneratedImage(reference: ChatV2GeneratedImageReference): void {
  const key = draftKeyFor(activeConversationId.value);
  const current = getGeneratedImageDraft(activeConversationId.value);
  if (current.some((ref) => sameGeneratedImageRef(ref, reference))) {
    setGeneratedImageDraft(
      key,
      current.filter((ref) => !sameGeneratedImageRef(ref, reference))
    );
    return;
  }
  if (current.length >= GENERATED_IMAGE_DRAFT_CAP) return;
  setGeneratedImageDraft(key, [...current, reference]);
}

function onEditGeneratedImage(reference: ChatV2GeneratedImageReference): void {
  setGeneratedImageDraft(draftKeyFor(activeConversationId.value), [reference]);
  composerFocusSignal.value += 1;
}

// --- Save-to-workspace action for generated images -------------------------
// The button click IS user intent; the main process still gates on chat
// availability and authorizes the reference before copying the file.

/** Pending exports awaiting an approved workspace, keyed by conversation. */
const pendingGeneratedImageExports = ref<
  Map<string, ChatV2GeneratedImageReference[]>
>(new Map());

function showGeneratedImageToast(message: string): void {
  generatedImageNotice.value = message;
}

function enqueuePendingGeneratedImageExport(
  conversationId: string,
  reference: ChatV2GeneratedImageReference
): void {
  const key = draftKeyFor(conversationId);
  const nextMap = new Map(pendingGeneratedImageExports.value);
  const current = nextMap.get(key) ?? [];
  if (
    !current.some((ref) => sameGeneratedImageRef(ref, reference))
  ) {
    nextMap.set(key, [...current, reference]);
  }
  pendingGeneratedImageExports.value = nextMap;
}

function takePendingGeneratedImageExports(
  conversationId: string
): ChatV2GeneratedImageReference[] {
  const key = draftKeyFor(conversationId);
  const pending = pendingGeneratedImageExports.value.get(key) ?? [];
  if (pending.length > 0) {
    const nextMap = new Map(pendingGeneratedImageExports.value);
    nextMap.delete(key);
    pendingGeneratedImageExports.value = nextMap;
  }
  return pending;
}

async function attemptGeneratedImageExport(
  conversationId: string,
  reference: ChatV2GeneratedImageReference
): Promise<void> {
  try {
    const result = await exportGeneratedImage(conversationId, reference);
    if (result.status === "workspace_required") {
      // Keep the export queued and surface the SAME request-workspace flow as
      // the composer; the export retries automatically once a workspace is
      // approved for this conversation.
      enqueuePendingGeneratedImageExport(conversationId, reference);
      ensureWorkspaceConversationId();
      conversationWorkspace.requestSetup();
      showGeneratedImageToast(
        t("aiChatV2.imageTool.errors.workspaceRequired") ||
          "An approved workspace is required first."
      );
      return;
    }
    showGeneratedImageToast(
      t("aiChatV2.artifactExport.savedToWorkspace", {
        fileName: result.fileName ?? "",
      }) || `Saved ${result.fileName ?? ""} to your workspace.`
    );
  } catch (err) {
    showGeneratedImageToast(
      err instanceof Error && err.message
        ? `${t("aiChatV2.artifactExport.saveFailed") || "Could not save to workspace."} (${err.message})`
        : t("aiChatV2.artifactExport.saveFailed") ||
            "Could not save to workspace."
    );
  }
}

async function onSaveGeneratedImage(
  reference: ChatV2GeneratedImageReference
): Promise<void> {
  const conversationId = activeConversationId.value ?? ensureWorkspaceConversationId();
  await attemptGeneratedImageExport(conversationId, reference);
}

/** Serializes save-all so a second click cannot start a parallel copy. */
let saveAllGeneratedImagesInFlight = false;

function generatedImageExportErrorDetail(err: unknown): string {
  return err instanceof Error && err.message.length > 0 ? err.message : "";
}

/**
 * Save every rendered image from one assistant turn. Stops at the first
 * missing workspace and queues the rest for the existing approval retry.
 */
async function onSaveAllGeneratedImages(
  references: readonly ChatV2GeneratedImageReference[]
): Promise<void> {
  if (references.length === 0 || saveAllGeneratedImagesInFlight) return;
  saveAllGeneratedImagesInFlight = true;
  const conversationId =
    activeConversationId.value ?? ensureWorkspaceConversationId();
  try {
    let saved = 0;
    let failureDetail = "";
    for (let index = 0; index < references.length; index += 1) {
      const reference = references[index];
      if (!reference) continue;
      try {
        const result = await exportGeneratedImage(conversationId, reference);
        if (result.status === "workspace_required") {
          for (const remaining of references.slice(index)) {
            enqueuePendingGeneratedImageExport(conversationId, remaining);
          }
          ensureWorkspaceConversationId();
          conversationWorkspace.requestSetup();
          showGeneratedImageToast(
            t("aiChatV2.imageTool.errors.workspaceRequired") ||
              "An approved workspace is required first."
          );
          return;
        }
        saved += 1;
      } catch (err: unknown) {
        if (failureDetail.length === 0) {
          failureDetail = generatedImageExportErrorDetail(err);
        }
      }
    }
    if (saved === references.length) {
      showGeneratedImageToast(
        t("aiChatV2.artifactExport.savedAllToWorkspace", { count: saved }) ||
          `Saved ${saved} images to your workspace.`
      );
      return;
    }
    if (saved > 0) {
      showGeneratedImageToast(
        t("aiChatV2.artifactExport.savedSomeToWorkspace", {
          saved,
          total: references.length,
        }) ||
          `Saved ${saved} of ${references.length} images to your workspace.`
      );
      return;
    }
    showGeneratedImageToast(
      failureDetail.length > 0
        ? `${t("aiChatV2.artifactExport.saveFailed") || "Could not save to workspace."} (${failureDetail})`
        : t("aiChatV2.artifactExport.saveFailed") ||
            "Could not save to workspace."
    );
  } finally {
    saveAllGeneratedImagesInFlight = false;
  }
}

/**
 * Retry-failed action on a settled generated-image batch card: resubmit ONLY
 * the failed/cancelled opaque references (never successful ones) with the
 * original shared instruction, via the trusted user-confirmed staging channel.
 */
function onRetryGeneratedImageBatch(payload: {
  references: ChatV2GeneratedImageReference[];
  instruction: string;
}): void {
  if (payload.references.length === 0) return;
  // R8 §2: batch retry action count (labels only).
  void recordWorkspaceActionCount("image", "batch_retry", "ok");
  void onSend(payload.instruction, undefined, {
    bypassGeneratedImageInference: true,
    confirmedBatchReferences: [...payload.references],
  });
}

/**
 * Retry exports that were queued because no approved workspace existed.
 * Called once a workspace becomes approved for the active conversation so the
 * user's click completes without needing another action.
 */
async function retryPendingGeneratedImageExports(): Promise<void> {
  const conversationId = activeConversationId.value;
  if (!conversationId) return;
  const pending = takePendingGeneratedImageExports(conversationId);
  for (const reference of pending) {
    await attemptGeneratedImageExport(conversationId, reference);
  }
}

function onRemoveGeneratedImage(
  reference: ChatV2GeneratedImageReference
): void {
  const current = getGeneratedImageDraft(activeConversationId.value);
  setGeneratedImageDraft(
    draftKeyFor(activeConversationId.value),
    current.filter((ref) => !sameGeneratedImageRef(ref, reference))
  );
}

function onClearGeneratedImages(): void {
  setGeneratedImageDraft(draftKeyFor(activeConversationId.value), []);
}

function onReorderGeneratedImages(
  references: ChatV2GeneratedImageReference[]
): void {
  setGeneratedImageDraft(draftKeyFor(activeConversationId.value), [
    ...references,
  ]);
}

// Ambiguity chooser / batch confirmation / error toast state.
interface PendingGeneratedImageSend {
  /** Draft key of the conversation that created this pending send. */
  readonly conversationId: string;
  readonly text: string;
  readonly files: File[];
  /** Reference set captured at batch-confirmation time; replayed verbatim on
   * confirm so the main process stages exactly what the user approved. */
  readonly confirmedReferences?: ChatV2GeneratedImageReference[];
  readonly options?: {
    isExpandedPrompt?: boolean;
    fromVoice?: boolean;
    pastedContents?: Record<string, string>;
    onAccepted?: () => void;
  };
}

const ambiguityCandidates = ref<GeneratedImageReferenceView[]>([]);
const showGeneratedImageChooser = ref(false);
const pendingGeneratedImageSend = ref<PendingGeneratedImageSend | null>(null);
const showBatchConfirmDialog = ref(false);
/** Number of references shown in the batch-confirmation copy. */
const pendingGeneratedImageBatchCount = computed<number>(
  () => pendingGeneratedImageSend.value?.confirmedReferences?.length ?? 0
);
const generatedImageNotice = ref<string | null>(null);
const showGeneratedImageNotice = computed<boolean>({
  get: () => generatedImageNotice.value !== null,
  set: (visible: boolean) => {
    if (!visible) generatedImageNotice.value = null;
  },
});

function chooseAmbiguityCandidate(view: GeneratedImageReferenceView): void {
  const pending = pendingGeneratedImageSend.value;
  pendingGeneratedImageSend.value = null;
  ambiguityCandidates.value = [];
  showGeneratedImageChooser.value = false;
  if (
    !pending ||
    pending.conversationId !== draftKeyFor(activeConversationId.value)
  ) {
    // The pending send belongs to a different conversation (stale chooser
    // state); discard it instead of replaying it into the active one.
    return;
  }
  setGeneratedImageDraft(draftKeyFor(activeConversationId.value), [
    view.reference,
  ]);
  void onSend(pending.text, pending.files, pending.options);
}

function cancelAmbiguityChooser(): void {
  pendingGeneratedImageSend.value = null;
  ambiguityCandidates.value = [];
  showGeneratedImageChooser.value = false;
}

function confirmGeneratedImageBatch(): void {
  const pending = pendingGeneratedImageSend.value;
  const confirmed = pending?.confirmedReferences;
  pendingGeneratedImageSend.value = null;
  showBatchConfirmDialog.value = false;
  // R8 §2: batch-confirmation action count (labels only).
  void recordWorkspaceActionCount("image", "batch_confirm", "ok");
  if (!pending || !confirmed || confirmed.length === 0) return;
  // FR-IMG-015 P1-2: same stale-dialog guard as the ambiguity chooser —
  // a confirm click after the user switched conversations must never
  // submit conv-A's confirmed batch into the newly active conversation.
  if (
    pending.conversationId !== draftKeyFor(activeConversationId.value)
  ) {
    return;
  }
  void onSend(pending.text, pending.files, {
    ...pending.options,
    bypassGeneratedImageInference: true,
    // Trusted channel: the exact set the user just confirmed, replayed
    // verbatim so the main process stages it before the model runs.
    confirmedBatchReferences: [...confirmed],
  });
}

function declineGeneratedImageBatch(): void {
  pendingGeneratedImageSend.value = null;
  showBatchConfirmDialog.value = false;
  void recordWorkspaceActionCount("image", "batch_confirm", "declined");
}


const setAuthoritativeRuntimeStatus = (
  conversationId: string,
  status: ChatV2RuntimeStatus
): void => {
  conversations.value = conversations.value.map((conversation) =>
    conversation.conversationId === conversationId
      ? { ...conversation, runtimeStatus: status }
      : conversation
  );
  if (activeConversationId.value === conversationId) {
    authoritativeRuntimeStatus.value = status;
  }
};

const activeMessageListController: MessageListController = {
  get: () => messages.value,
  set: (nextMessages: ChatV2MessageView[]): void => {
    messages.value = nextMessages;
  },
};

const hasEquivalentPersistedMessage = (
  persistedMessages: ChatV2MessageView[],
  liveMessage: ChatV2MessageView
): boolean => {
  const liveToolCallId = liveMessage.metadata?.toolCallId;
  return persistedMessages.some((persisted) => {
    if (persisted.id === liveMessage.id) return true;
    if (
      liveToolCallId &&
      persisted.messageType === liveMessage.messageType &&
      persisted.metadata?.toolCallId === liveToolCallId
    ) {
      return true;
    }
    return (
      persisted.role === liveMessage.role &&
      persisted.messageType === liveMessage.messageType &&
      persisted.content === liveMessage.content &&
      liveMessage.content.length > 0
    );
  });
};

const mergePersistedAndLiveMessages = (
  persistedMessages: ChatV2MessageView[],
  liveMessages: ChatV2MessageView[]
): ChatV2MessageView[] => {
  const merged = [...persistedMessages];
  const indexById = new Map<string, number>();
  merged.forEach((message, index) => {
    indexById.set(message.id, index);
  });

  for (const liveMessage of liveMessages) {
    const existingIndex = indexById.get(liveMessage.id);
    if (existingIndex !== undefined) {
      const persistedMessage = merged[existingIndex];
      const liveImageCount =
        liveMessage.metadata?.generatedImages?.length ?? 0;
      const persistedImageCount =
        persistedMessage.metadata?.generatedImages?.length ?? 0;
      const liveReasoningLen =
        liveMessage.metadata?.reasoning?.content?.length ?? 0;
      const persistedReasoningLen =
        persistedMessage.metadata?.reasoning?.content?.length ?? 0;
      if (
        liveMessage.content.length > persistedMessage.content.length ||
        liveImageCount > persistedImageCount ||
        liveReasoningLen > persistedReasoningLen
      ) {
        const metadataSource =
          liveMessage.metadata?.source ?? persistedMessage.metadata?.source;
        const mergedMetadata =
          metadataSource &&
          (persistedMessage.metadata || liveMessage.metadata)
            ? {
                ...persistedMessage.metadata,
                ...liveMessage.metadata,
                source: metadataSource,
              }
            : undefined;
        merged[existingIndex] = {
          ...persistedMessage,
          ...liveMessage,
          metadata: mergedMetadata,
        };
      }
      continue;
    }
    if (hasEquivalentPersistedMessage(merged, liveMessage)) {
      continue;
    }
    merged.push(liveMessage);
    indexById.set(liveMessage.id, merged.length - 1);
  }

  return merged;
};

// ---------------------------------------------------------------------------
// Attachment upload state
// ---------------------------------------------------------------------------
const isPreparingAttachments = ref(false);
const attachmentError = ref<string | null>(null);


// Pure utility functions extracted to aiChatV2Utils.ts (R5.6/R6.3 split)
import {
  defaultPromptForAttachments,
  truncateText,
  formatTimestamp,
} from "./aiChatV2Utils";
import { buildUploadedAttachments } from "./aiChatV2Attachment";

// ---------------------------------------------------------------------------
// Tool approval mode
// ---------------------------------------------------------------------------
const toolApprovalMode = ref<ChatToolApprovalMode>("ask_for_approval");

async function loadToolApprovalMode(conversationId: string | null): Promise<void> {
  if (!conversationId) {
    toolApprovalMode.value = "ask_for_approval";
    return;
  }
  try {
    const mode = await getChatV2ToolApprovalMode(conversationId);
    toolApprovalMode.value = mode;
  } catch {
    toolApprovalMode.value = "ask_for_approval";
  }
}

function handleAgentTaskCancel(agentTaskId: string): void {
  // T5 (audit FR-INT-004): cancel exactly the emitted task through the
  // shared agent-runtime API (same handler the workspace center uses).
  void cancelAgentTask(agentTaskId).catch(() => undefined);
}

async function onToolApprovalModeChange(mode: ChatToolApprovalMode): Promise<void> {
  toolApprovalMode.value = mode;
  if (!activeConversationId.value) return;
  await writeToolApprovalMode(activeConversationId.value, mode);
}

/**
 * Persist a non-default selector mode once a conversation id exists.
 *
 * The selector can show Full access before a conversation id exists, and
 * that choice is only kept in memory. A scheduled run reads the persisted
 * mode, so the id must be saved before the loop is created.
 */
async function persistCurrentToolApprovalMode(
  conversationId: string
): Promise<void> {
  if (toolApprovalMode.value === "ask_for_approval") return;
  await writeToolApprovalMode(conversationId, toolApprovalMode.value);
}

async function writeToolApprovalMode(
  conversationId: string,
  mode: ChatToolApprovalMode
): Promise<void> {
  if (!conversationId) return;
  try {
    const saved = await setChatV2ToolApprovalMode(conversationId, mode);
    toolApprovalMode.value = saved;
  } catch (err) {
    console.error("[AiChatV2] failed to save tool approval mode:", err);
    toolApprovalMode.value = "ask_for_approval";
  }
}

// ---------------------------------------------------------------------------
// Workspace tracking — shared composable (chat-first shell design §9.1).
// The classic dock and the new chat center surface consume ONE implementation
// of badge state, memory counting, setup flow, watch lifecycle, and trust
// card. Read-only aliases keep the template bindings unchanged.
// ---------------------------------------------------------------------------
const conversationWorkspace = useConversationWorkspace(activeConversationId);
const activeWorkspace = computed(() => conversationWorkspace.workspace.value);
const showWorkspaceRequired = computed(
  () => conversationWorkspace.setupOpen.value
);
const workspaceMemoryCount = computed(
  () => conversationWorkspace.memoryCount.value
);
const activeWorkspaceWatchId = computed(
  () => conversationWorkspace.watchId.value
);
const showWorkspaceTrustCard = computed(
  () => conversationWorkspace.trustCardVisible.value
);

// Workspace memory panel dialog (display state local to this surface).
const showWorkspaceMemory = ref(false);

function openWorkspaceMemory(): void {
  if (!activeWorkspace.value || activeWorkspace.value.approvalState !== "approved") {
    showWorkspaceMemory.value = false;
    return;
  }
  showWorkspaceMemory.value = true;
}

function refreshWorkspaceMemoryCount(): void {
  void conversationWorkspace.refreshMemoryCount();
}

// Re-resolve relative file-op paths once the workspace root resolves (the
// composable owns workspace refresh; this is the chat-specific side effect).
watch(activeWorkspace, () => {
  const conversationId = activeConversationId.value;
  if (conversationId && messages.value.length > 0) {
    hydrateFileOpsFromMessages(
      conversationId,
      messages.value,
      activeWorkspace.value?.rootPath
    );
  }
});

function createLocalConversationId(): string {
  const randomId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `v2-${randomId}`;
}

function ensureWorkspaceConversationId(): string {
  if (activeConversationId.value) {
    return activeConversationId.value;
  }
  const conversationId = createLocalConversationId();
  activeConversationId.value = conversationId;
  messages.value = [];
  streamError.value = null;
  applyPlanState(null);
  mode.value = "chat";
  pendingQuestion.value = null;
  pendingPlanApproval.value = null;
  return conversationId;
}

function handleWorkspaceSetupRequest(): void {
  // Allow re-picking even when a workspace is already set, so the user can
  // change folders. Re-picking creates a new pending workspace that supersedes
  // the previous one once approved (see WorkspaceModule.setWorkspace).
  ensureWorkspaceConversationId();
  conversationWorkspace.requestSetup();
}

/** FR-WSP-002 remove affordance — classic-chat parity with the chat center. */
function onWorkspaceRemoveRequest(): void {
  void conversationWorkspace.removeWorkspace();
}

/**
 * Fetch the active goal (if any) for the conversation. Renderer display only;
 * the main process remains authoritative for goal state.
 */
async function refreshActiveGoal(): Promise<void> {
  const id = activeConversationId.value;
  if (!id) {
    activeGoal.value = null;
    return;
  }
  try {
    activeGoal.value = await getActiveGoal(id);
  } catch {
    activeGoal.value = null;
  }
}

/**
 * T13 (PRD FR-13/14, AC-16/24/25/27/32): restore the task-execution badge from
 * the latest stored execution row for the active conversation. Used on
 * conversation switch and after history reload so a terminal or in-flight
 * execution survives navigation/restart (NFR-10: one terminal state per
 * execution, derived from durable row state). Returns null for response-only
 * answers that never enrolled — no badge in that case. Renderer display only;
 * the main process is authoritative.
 */
async function restoreActiveTaskExecution(): Promise<void> {
  const id = activeConversationId.value;
  if (!id) {
    activeTaskExecution.value = null;
    return;
  }
  try {
    const state = await getChatV2TaskExecutionState(id);
    activeTaskExecution.value = state
      ? {
          executionId: state.executionId,
          conversationId: state.conversationId,
          status: state.status,
          reasonCode: state.reasonCode,
          outcome: state.outcome,
          finalEventIdentity: state.finalEventIdentity,
          // G01-314: restore progress, remaining limits and safe actions
          // alongside the badge so reload recovers the full durable picture.
          progress: state.progress,
          remainingLimits: state.remainingLimits,
          safeActions: state.safeActions,
        }
      : null;
  } catch {
    activeTaskExecution.value = null;
  }
}

/**
 * B10 (FR-13/14/21/22, AC-25/27/32): render a Continue/Retry successor turn.
 *
 * The successor streams on the shared conversation channels; the api helper
 * already drops parent-attributed chunks, so everything arriving here
 * belongs to the successor execution. Rendering mirrors the main-stream
 * turn lifecycle on a conversation-scoped controller: a lazily-added
 * assistant placeholder (disclosed via metadata.successorMode), token
 * appends, tool call/result/progress cards, and terminal finalization from
 * the complete chunk. The engine message id is adopted from the first chunk
 * that carries one (the placeholder's temp id is only a pre-first-chunk
 * handle).
 */
function successorMessageController(
  conversationId: string
): MessageListController {
  return {
    get: (): ChatV2MessageView[] => {
      if (activeConversationId.value === conversationId) {
        return messages.value;
      }
      return getConversationRuntimeState(conversationId).messages ?? [];
    },
    set: (nextMessages: ChatV2MessageView[]): void => {
      if (activeConversationId.value === conversationId) {
        messages.value = nextMessages;
      }
      patchConversationRuntimeState(conversationId, {
        messages: nextMessages,
      });
    },
  };
}

function lastAssistantMessageId(conversationId: string): string | null {
  const list =
    activeConversationId.value === conversationId
      ? messages.value
      : (getConversationRuntimeState(conversationId).messages ?? []);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].role === "assistant") return list[i].id;
  }
  return null;
}

function ensureSuccessorAssistantAdded(
  turn: SuccessorTurnState,
  controller: MessageListController
): void {
  if (turn.added) return;
  controller.set([
    ...controller.get(),
    {
      id: turn.assistantId,
      conversationId: turn.conversationId,
      role: "assistant",
      content: "",
      timestamp: new Date().toISOString(),
      messageType: "message" as MessageType,
      metadata: {
        source: "chat-v2",
        successorMode: turn.mode,
        successorExecutionId: turn.executionId,
      },
    },
  ]);
  turn.added = true;
}

function adoptSuccessorMessageId(
  turn: SuccessorTurnState,
  controller: MessageListController,
  engineMessageId: string
): void {
  if (turn.engineMessageId === engineMessageId) return;
  turn.engineMessageId = engineMessageId;
  if (turn.added) {
    const current = controller.get();
    const idx = current.findIndex((m) => m.id === turn.assistantId);
    if (idx !== -1) {
      const next = [...current];
      next[idx] = { ...next[idx], id: engineMessageId };
      controller.set(next);
    }
  }
  turn.assistantId = engineMessageId;
  patchConversationRuntimeState(turn.conversationId, {
    activeAssistantMessageId: engineMessageId,
  });
}

function renderSuccessorChunk(
  turn: SuccessorTurnState,
  controller: MessageListController,
  chunk: ChatV2StreamChunk
): void {
  if (chunk.messageId && !turn.engineMessageId) {
    adoptSuccessorMessageId(turn, controller, chunk.messageId);
  }
  if (chunk.eventType === "token" && chunk.contentDelta) {
    ensureSuccessorAssistantAdded(turn, controller);
    turn.content += chunk.contentDelta;
    const current = controller.get();
    const idx = current.findIndex((m) => m.id === turn.assistantId);
    if (idx !== -1) {
      const next = [...current];
      next[idx] = { ...next[idx], content: turn.content };
      controller.set(next);
    }
  } else if (chunk.eventType === "tool_call") {
    const toolCallId = chunk.toolCallId;
    const current = controller.get();
    const alreadyRendered = toolCallId
      ? current.some(
          (m) =>
            m.messageType === MessageType.TOOL_CALL &&
            m.metadata?.toolCallId === toolCallId
        )
      : false;
    if (!alreadyRendered) {
      const toolCallMsg: ChatV2MessageView = {
        id: `tool-call-${toolCallId || Date.now()}`,
        conversationId: chunk.conversationId || turn.conversationId,
        role: "assistant",
        content: "",
        timestamp: new Date().toISOString(),
        messageType: MessageType.TOOL_CALL,
        metadata: {
          source: "chat-v2",
          toolCallId,
          toolName: chunk.toolName,
          toolArguments: chunk.toolArguments,
        },
      };
      if (turn.added) {
        const aIdx = current.findIndex((m) => m.id === turn.assistantId);
        if (aIdx !== -1) {
          controller.set([
            ...current.slice(0, aIdx),
            toolCallMsg,
            ...current.slice(aIdx),
          ]);
        } else {
          controller.set([...current, toolCallMsg]);
        }
      } else {
        controller.set([...current, toolCallMsg]);
      }
    }
  } else if (chunk.eventType === "tool_result") {
    upsertToolResultMessage(
      chunk,
      chunk.conversationId || turn.conversationId,
      turn.added ? turn.assistantId : undefined,
      controller
    );
  } else if (chunk.eventType === "tool_progress") {
    upsertToolProgress(
      chunk,
      chunk.conversationId || turn.conversationId,
      controller
    );
  }
}

function finalizeSuccessorTurn(
  turn: SuccessorTurnState,
  controller: MessageListController,
  complete: ChatV2StreamChunk
): void {
  if (complete.messageId && !turn.engineMessageId) {
    adoptSuccessorMessageId(turn, controller, complete.messageId);
  }
  if (complete.fullContent !== undefined && complete.fullContent.length > 0) {
    ensureSuccessorAssistantAdded(turn, controller);
    turn.content = complete.fullContent;
    const current = controller.get();
    const idx = current.findIndex((m) => m.id === turn.assistantId);
    if (idx !== -1) {
      const next = [...current];
      next[idx] = { ...next[idx], content: turn.content };
      controller.set(next);
    }
  }
  patchConversationRuntimeState(turn.conversationId, {
    isStreaming: false,
    activeAssistantMessageId: null,
    retryInfo: null,
    recoveryInfo: null,
  });
  setAuthoritativeRuntimeStatus(turn.conversationId, "idle");
  activeSuccessorTurns.value.delete(turn.conversationId);
  // The terminal task_execution_state normally precedes complete (B08
  // engine ordering) and already badged the outcome — but a missed state
  // chunk must not hang the badge non-terminal. Re-read authoritative
  // state best-effort (latest row is this successor's).
  void getChatV2TaskExecutionState(turn.conversationId)
    .then((state) => {
      if (!state) return;
      const tracked = activeTaskExecution.value;
      if (
        tracked &&
        tracked.executionId === state.executionId &&
        tracked.conversationId === state.conversationId
      ) {
        activeTaskExecution.value = {
          ...tracked,
          status: state.status,
          reasonCode: state.reasonCode,
          outcome: state.outcome,
          finalEventIdentity: state.finalEventIdentity,
        };
      }
    })
    .catch(() => {});
  void loadConversations();
}

function failSuccessorTurn(
  turn: SuccessorTurnState,
  controller: MessageListController,
  error: Error
): void {
  ensureSuccessorAssistantAdded(turn, controller);
  turn.content = mapStreamErrorMessage(error.message);
  const current = controller.get();
  const idx = current.findIndex((m) => m.id === turn.assistantId);
  if (idx !== -1) {
    const next = [...current];
    next[idx] = {
      ...next[idx],
      content: turn.content,
      metadata: {
        ...(next[idx].metadata ?? { source: "chat-v2" }),
        error: turn.content,
      },
    };
    controller.set(next);
  }
  patchConversationRuntimeState(turn.conversationId, {
    isStreaming: false,
    activeAssistantMessageId: null,
    retryInfo: null,
    recoveryInfo: null,
    streamError: turn.content,
  });
  setAuthoritativeRuntimeStatus(turn.conversationId, "idle");
  activeSuccessorTurns.value.delete(turn.conversationId);
}

/**
 * B10: attach a successor turn's rendering + badge lifecycle. Creates the
 * turn state, marks the conversation streaming (blocks a same-conversation
 * send interleaving mid-successor), and wires the correlated api callbacks.
 * Late-parent chunks never reach these callbacks (the helper drops them).
 */
function attachSuccessorTurn(
  mode: "continue" | "retry",
  parent: ActiveTaskExecutionView,
  submissionId: string,
  executionId: string
): void {
  const controller = successorMessageController(parent.conversationId);
  const turn: SuccessorTurnState = {
    mode,
    executionId,
    conversationId: parent.conversationId,
    assistantId: `temp-assistant-successor-${executionId}`,
    engineMessageId: null,
    added: false,
    content: "",
  };
  activeSuccessorTurns.value.set(parent.conversationId, turn);
  patchConversationRuntimeState(parent.conversationId, {
    isStreaming: true,
    activeAssistantMessageId: turn.assistantId,
    receivedFirstResponse: false,
    streamError: null,
    retryInfo: null,
    recoveryInfo: null,
  });
  setAuthoritativeRuntimeStatus(parent.conversationId, "running");
  const parentMessageId =
    completedAssistantMessageIds.value[parent.conversationId] ??
    lastAssistantMessageId(parent.conversationId);
  void attachChatV2SuccessorStream({
    mode,
    parentExecutionId: parent.executionId,
    submissionId,
    conversationId: parent.conversationId,
    executionId,
    parentMessageId,
    onTaskExecutionState: (state) => {
      activeTaskExecution.value = { ...state };
    },
    onChunk: (chunk) => {
      renderSuccessorChunk(turn, controller, chunk);
    },
    onComplete: (chunk) => {
      finalizeSuccessorTurn(turn, controller, chunk);
    },
    onError: (err) => {
      console.error("[AiChatV2] successor stream failed:", err);
      failSuccessorTurn(turn, controller, err);
    },
  });
}

/** Surface Continue/Retry successor feedback so the user always knows the
 * outcome of their click. `reused` = the occurrence was already enrolled (no
 * new attempt started); `error` = the IPC handler rejected it (denied/conflict
 * or an unexpected throw). The raw IPC error message is appended so the user
 * sees the backend's reason (e.g. "Intent conflict") rather than a generic
 * string. */
function showTaskSuccessorNotice(
  kind: "reused" | "error",
  detail?: string
): void {
  const base =
    kind === "reused"
      ? t("aiChatV2.taskExecution.successor_reused") ||
        "This task is already running; no new attempt was started."
      : t("aiChatV2.taskExecution.successor_error") ||
        "Could not start the task follow-up.";
  taskSuccessorNoticeText.value = detail ? `${base} ${detail}` : base;
  taskSuccessorNotice.value = true;
}

/** Continue an incomplete task: same lineage ledger, resurrected budget
 * (PRD FR-14, AC-27). Reuses the parent's frozen contract — never re-freezes
 * from renderer input. Renders as a normal assistant turn once the
 * continuation stream begins. */
async function continueTaskExecution(): Promise<void> {
  const parent = activeTaskExecution.value;
  if (!parent) return;
  // FR-14 guard: a successor IPC call is already in flight — refuse the
  // re-entrant click instead of minting a second successor submissionId.
  if (isTaskSuccessorLoading.value) return;
  const submissionId = crypto.randomUUID();
  isTaskSuccessorLoading.value = true;
  try {
    const result = await continueTask({
      parentExecutionId: parent.executionId,
      submissionId,
    });
    if (result && result.status === "created" && result.executionId) {
      // T09: adopt the SUCCESSOR identity (not the parent's) so the badge
      // tracks the execution that actually runs, then attach the successor
      // stream. The attach helper re-invokes with the SAME submissionId —
      // the model dedups that as `reused` (no re-dispatch, no renewed
      // limits) — and forwards task_execution_state chunks to the badge.
      // B10: attachSuccessorTurn additionally renders the successor's
      // tokens/tools into a disclosed successor assistant turn and
      // correlates chunks by successor identity (late parent output can
      // neither render nor close the turn).
      // G01-314: adopt identity + phase only — the parent's restored
      // progress/limits/actions snapshot belongs to the finished run, not
      // the fresh attempt (which carries no safeActions until its own
      // states arrive, so the running-turn rules apply).
      activeTaskExecution.value = {
        executionId: result.executionId,
        conversationId: parent.conversationId,
        status: "continuing",
      };
      attachSuccessorTurn("continue", parent, submissionId, result.executionId);
    } else {
      // No new execution was created. `reused` means the occurrence was
      // already enrolled (a prior in-flight click, or main-process dedup)
      // — surface it so the click is not silently swallowed. Other null
      // shapes are treated as an unavailable successor.
      showTaskSuccessorNotice("reused");
    }
  } catch (err) {
    console.error("[AiChatV2] continueTask failed:", err);
    // D6 review fix: on failure the status was left at "continuing"
    // (non-terminal) — the Continue/Retry buttons are gated on
    // status === 'terminal', so they'd never reappear and the user was
    // stuck on a spinning badge with no recourse. Restore the parent's
    // terminal state so the actions become available again.
    activeTaskExecution.value = parent;
    // windowInvoke throws on status:false (denied/conflict) — surface the
    // reason so the user knows why nothing started, instead of a silent
    // console-only error.
    showTaskSuccessorNotice("error", err instanceof Error ? err.message : String(err));
  } finally {
    isTaskSuccessorLoading.value = false;
  }
}

/** Retry an incomplete task: new ledger, fresh manual-default budget, same
 * lineage (PRD FR-14, AC-28). Like Continue, reuses the parent contract. */
async function retryTaskExecution(): Promise<void> {
  const parent = activeTaskExecution.value;
  if (!parent) return;
  // FR-14 guard: same re-entrancy guard as Continue — a successor IPC call
  // is already in flight, so refuse the duplicate click.
  if (isTaskSuccessorLoading.value) return;
  const submissionId = crypto.randomUUID();
  // B10: a retry on a still-running parent must first abandon it —
  // otherwise the parent's live chunks interleave with the successor's on
  // the shared conversation channel and cannot be attributed. The retry
  // mints a brand-new lineage (no shared ledger), so stopping the parent
  // turn is safe abandonment of superseded work.
  if (parent.status !== "terminal") {
    stopChatV2Stream(parent.conversationId);
  }
  isTaskSuccessorLoading.value = true;
  try {
    const result = await retryTask({
      parentExecutionId: parent.executionId,
      submissionId,
    });
    if (result && result.status === "created" && result.executionId) {
      // T09: same successor-identity adoption as Continue, on the retry
      // channel — the retried execution is a NEW bounded attempt, so the
      // badge must track its id and stream, not the parent's.
      // B10: attachSuccessorTurn renders the attempt (disclosed via the
      // successor marker) with identity-correlated chunks.
      // G01-314: identity + phase only (no parent snapshot carryover).
      activeTaskExecution.value = {
        executionId: result.executionId,
        conversationId: parent.conversationId,
        status: "resolving",
      };
      attachSuccessorTurn("retry", parent, submissionId, result.executionId);
    } else {
      // `reused` (already enrolled occurrence) or null — surface it so the
      // click is not silently swallowed.
      showTaskSuccessorNotice("reused");
    }
  } catch (err) {
    console.error("[AiChatV2] retryTask failed:", err);
    // D6 review fix: restore the parent's terminal state — otherwise the
    // badge stays at "resolving" (non-terminal) and the Continue/Retry
    // buttons (gated on status === 'terminal') never reappear, leaving
    // the user stuck on a spinning badge.
    activeTaskExecution.value = parent;
    // windowInvoke throws on status:false (denied/conflict) — surface the
    // reason so the user knows why nothing started.
    showTaskSuccessorNotice("error", err instanceof Error ? err.message : String(err));
  } finally {
    isTaskSuccessorLoading.value = false;
  }
}

/** Cancel the active task execution via the standard stream stop path
 * (PRD FR-14: manual Stop cancels that execution, including checker/recovery).
 * The main-process stop handler calls coordinator.cancel before abort. */
function cancelTaskExecution(): void {
  onStop();
}

/** Handle /loop: validate bounds + active goal, then start the loop run. */
/**
 * R11: returns TRUE only when the loop actually started — the caller clears
 * the composer draft exclusively on that outcome, so validation failures
 * and start failures leave the retryable command input in place.
 */
async function runLoopCommand(count: number | null): Promise<boolean> {
  const command = `/loop${count === null ? "" : ` ${count}`}`;
  if (count === null) {
    appendLocalCommandExchange(
      ensureWorkspaceConversationId(),
      command,
      t("aiChatV2.goalLoop.countRequired") || "Please provide an iteration count."
    );
    return false;
  }
  if (!isValidLoopCount(count)) {
    appendLocalCommandExchange(
      ensureWorkspaceConversationId(),
      command,
      t("aiChatV2.goalLoop.countRange") ||
        "Iteration count must be between 1 and 10."
    );
    return false;
  }
  const goal = activeGoal.value;
  if (!goal) {
    appendLocalCommandExchange(
      ensureWorkspaceConversationId(),
      command,
      t("aiChatV2.goalLoop.noActiveGoal") ||
        "Set a goal first with /goal <objective>."
    );
    return false;
  }
  try {
    const started = await startGoalLoop({
      conversationId: activeConversationId.value ?? "",
      goalId: goal.goalId,
      maxIterations: count,
    });
    if (!started) {
      streamError.value =
        t("aiChatV2.goalLoop.startFailed") || "Could not start the loop.";
      return false;
    }
  } catch {
    streamError.value =
      t("aiChatV2.goalLoop.startFailed") || "Could not start the loop.";
    return false;
  }
  await refreshActiveGoal();
  return true;
}

/** Stop the active loop run (user pressed Stop). */
async function stopActiveLoop(): Promise<void> {
  try {
    await stopGoalLoop(activeConversationId.value ?? "");
  } catch {
    /* non-fatal */
  }
  await refreshActiveGoal();
}

/** Localized message for a scheduled-loop parser error code. */
function scheduledLoopErrorMessage(code: ScheduledLoopParseErrorCode): string {
  const key = `aiChatV2.scheduledLoop.errors.${code}`;
  const fallback: Record<ScheduledLoopParseErrorCode, string> = {
    INVALID_LOOP_SYNTAX: "The /loop command could not be parsed.",
    INVALID_INTERVAL: "The interval must be between 1 minute and 24 hours.",
    INVALID_LOOP_LIMIT: "The run count or lifetime limit is invalid.",
    PROMPT_REQUIRED: "A prompt is required for a scheduled loop.",
  };
  return t(key) || fallback[code];
}

/** Fetch the active scheduled loop (if any) for the current conversation. */
async function refreshScheduledLoopStatus(): Promise<void> {
  const id = activeConversationId.value;
  if (!id) {
    activeScheduledLoop.value = null;
    return;
  }
  try {
    const loop = await getScheduledLoopStatus(id);
    // Ignore stale responses when the user switched conversations mid-flight.
    if (activeConversationId.value !== id) return;
    activeScheduledLoop.value = loop;
  } catch {
    if (activeConversationId.value === id) {
      activeScheduledLoop.value = null;
    }
  }
}

/** Clear scheduled-loop UI state when leaving the current conversation. */
function resetScheduledLoopViewState(): void {
  activeScheduledLoop.value = null;
  if (
    liveScheduledAssistant.value &&
    activeAssistantMessageId.value === liveScheduledAssistant.value.messageId
  ) {
    activeAssistantMessageId.value = null;
  }
  liveScheduledAssistant.value = null;
  scheduledRefreshPending.value = false;
  pendingScheduledLoop.value = null;
  stagedScheduledLoopAccept = null;
  showScheduledLoopApproval.value = false;
  showScheduledLoopRunReview.value = false;
  scheduledLoopRuns.value = [];
  scheduledLoopRunsLoading.value = false;
}

// ---------------------------------------------------------------------------
// Conversation-bound overlay ownership (G01, AD-008): this surface registers
// its selection-bound dialogs with the SAME shared host the workspace
// center uses, replacing the scattered per-dialog watch(selectedId) resets
// that drifted out of sync. A dialog can never describe — or submit into —
// a conversation the user navigated away from.
// ---------------------------------------------------------------------------
const scopedOverlays = useConversationScopedOverlays(
  () => activeConversationId.value
);
// An open report dialog must never describe a conversation the user
// navigated away from — close without submitting so a later open rebuilds
// a fresh snapshot (Journey 11.5, §19; FR-RPT-008 rebinds single-output).
scopedOverlays.registerSelectionBoundOverlay("report-dialogs", () => {
  if (conversationReportDialogOpen.value) {
    conversationReportDialogOpen.value = false;
    conversationReportSnapshot.value = null;
  }
  if (singleReportDialogOpen.value) {
    singleReportDialogOpen.value = false;
    activeSingleDescriptor.value = null;
  }
});
// Conversation switch: image-dialog state never replays into the newly
// selected chat (stale chooser state is discarded, not replayed).
scopedOverlays.registerSelectionBoundOverlay("generated-image-dialogs", () => {
  pendingGeneratedImageSend.value = null;
  ambiguityCandidates.value = [];
  showGeneratedImageChooser.value = false;
  showBatchConfirmDialog.value = false;
});
// Conversation-scoped staging never leaks across selections (FR-CMD-008).
scopedOverlays.registerSelectionBoundOverlay("scheduled-loop-staging", () => {
  resetScheduledLoopViewState();
});

/**
 * Handle the auto full-compact broadcast: the main process compacted the
 * conversation after a turn pushed the context near the model's window.
 * Reset the badge baseline to the summary's token estimate — same behavior
 * as the manual compact flow — and confirm via the compact snackbar.
 */
function handleAutoCompacted(event: ChatV2AutoCompactedEvent): void {
  if (event.conversationId !== activeConversationId.value) return;
  streamingEstimatedTokens.value =
    typeof event.outputTokenEstimate === "number" && event.outputTokenEstimate > 0
      ? event.outputTokenEstimate
      : 0;
  lastUsage.value = null;
  if (event.model) {
    activeModel.value = event.model;
  }
  compactNotice.value = true;
}

/**
 * Incremental-compaction run lifecycle broadcast (technical-design §13.1).
 * Updates the status badge for the active conversation; ignored for other
 * conversations (the badge is per-conversation, not global). A `completed`
 * event also raises the compacted notice — the manual flow no longer waits
 * on a blocking RPC, so completion is observed here instead.
 */
function handleCompactionProgress(
  event: ChatV2CompactionProgressEvent
): void {
  if (event.conversationId !== activeConversationId.value) return;
  compactionStatus.value = {
    state: event.state,
    runId: event.runId,
    generationId: event.generationId,
    sectionsPacked: event.sectionsPacked,
  };
  if (event.state === "completed") {
    compactNotice.value = true;
  }
}

/**
 * Build a SelectedContextItem from a resolved history excerpt (§13.3). The
 * preview text is display-only — the backend re-resolves the opaque sourceId
 * on submit; renderer text is never trusted as the original quote.
 */
function handleHistorySelect(excerpt: HistoryExcerpt): void {
  // Fail-closed when the history-UI stage is off: ignore drawer selections
  // so no chips render without backend resolution (§18).
  if (!historyUiEnabled.value) return;
  const existing = selectedContextItems.value.find(
    (item) => item.sourceId === excerpt.sourceId
  );
  if (existing) return; // dedup: a passage can be selected only once
  const preview =
    excerpt.text.length > 80
      ? excerpt.text.slice(0, 77) + "…"
      : excerpt.text;
  const estimatedTokens = Math.ceil(excerpt.text.length / 4);
  selectedContextItems.value = [
    ...selectedContextItems.value,
    { sourceId: excerpt.sourceId, preview, estimatedTokens },
  ];
  syncActiveDraft();
}

function removeSelectedContext(sourceId: string): void {
  selectedContextItems.value = selectedContextItems.value.filter(
    (item) => item.sourceId !== sourceId
  );
  syncActiveDraft();
}

function clearSelectedContext(): void {
  selectedContextItems.value = [];
  syncActiveDraft();
}

/** Persist the active conversation's draft (per-conversation drafts, §13.3). */
function syncActiveDraft(): void {
  const id = activeConversationId.value;
  if (id) {
    selectedContextDrafts.value.set(id, [...selectedContextItems.value]);
  }
}

/**
 * Source navigation from the history drawer (§13.2, AC-17): close the drawer
 * and return to the transcript without touching model state. Viewing never
 * mutates the next model request — only an explicit "Select passage" action
 * (handleHistorySelect) adds context chips. In particular, navigating must
 * NOT draft a selection: otherwise a look-only browse would silently grow the
 * next request.
 */
function handleHistoryNavigate(excerpt?: HistoryExcerpt): void {
  showHistoryDrawer.value = false;
  if (!excerpt) return;
  void nextTick(() => {
    const selector = `[data-message-id="${excerpt.messageId}"]`;
    const el = document.querySelector(selector);
    if (!(el instanceof HTMLElement)) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    const previous = el.style.outline;
    el.style.outline = "2px solid var(--v-primary-base, #1976d2)";
    window.setTimeout(() => {
      el.style.outline = previous;
    }, 1_600);
  });
}

/** Bounded retry for a failed/paused/cancelled compaction run (§13, FR-11). */
async function handleCompactionRetry(): Promise<void> {
  if (!activeConversationId.value || compactionBusy.value) return;
  compactionBusy.value = true;
  try {
    await handleCompactStart();
  } finally {
    compactionBusy.value = false;
    void refreshCompactionStatus();
  }
}

/** User-initiated cancel of the active compaction run (§11.6, FR-09). */
async function handleCompactionCancel(): Promise<void> {
  if (!activeConversationId.value || compactionBusy.value) return;
  compactionBusy.value = true;
  try {
    await cancelCompaction(activeConversationId.value);
  } catch (err) {
    streamError.value = err instanceof Error ? err.message : String(err);
  } finally {
    compactionBusy.value = false;
    void refreshCompactionStatus();
  }
}

/**
 * Load the current compaction status when switching conversations so the
 * badge reflects the active run (if any) for the focused conversation.
 */
async function refreshCompactionStatus(): Promise<void> {
  if (!activeConversationId.value) {
    compactionStatus.value = null;
    return;
  }
  try {
    compactionStatus.value = await getCompactionStatus(
      activeConversationId.value
    );
  } catch {
    // Status is best-effort; a failure leaves the prior badge (or null).
    compactionStatus.value = null;
  }
}

/**
 * Handle a scheduled-turn completion broadcast (refresh hint only). Reloads the
 * authoritative history when the originating conversation is active and idle;
 * defers until the active stream ends so scheduled tokens never merge into an
 * interactive bubble. Always refreshes the conversation list for previews.
 */
function handleConversationUpdated(
  event: ChatV2ConversationUpdatedEvent
): void {
  void loadConversations();
  if (event.reason === "scheduled_turn_permission_requested") {
    // Surface an action-required notice so the user knows a scheduled run is
    // paused waiting for approval. Auto-dismisses after 5s — the actionable
    // permission card is also persisted in the rendered history below, so the
    // snackbar is a transient attention-grabber, not the only entry point.
    const baseText =
      t("aiChatV2.permission_requested_scheduled") ||
      "A scheduled task is asking for permission to use a tool.";
    scheduledPermissionNoticeText.value = event.toolName
      ? `${baseText} (${event.toolName})`
      : baseText;
    scheduledPermissionNotice.value = true;
  }
  if (event.conversationId === activeConversationId.value) {
    // The persisted row replaces any optimistic live message. Clear the
    // streaming marker so the normal chat bubble returns to idle; the
    // optimistic content stays until loadHistory swaps in the persisted row.
    if (liveScheduledAssistant.value) {
      if (
        activeAssistantMessageId.value ===
        liveScheduledAssistant.value.messageId
      ) {
        activeAssistantMessageId.value = null;
      }
      liveScheduledAssistant.value = null;
    }
    // A permission-requested pause is user-action-required: the persisted
    // permission card must render immediately even mid-stream, so bypass the
    // scheduledRefreshPending deferral for this reason.
    const isPermissionRequested =
      event.reason === "scheduled_turn_permission_requested";
    if (isStreaming.value && !isPermissionRequested) {
      scheduledRefreshPending.value = true;
    } else {
      void loadHistory(event.conversationId);
    }
    void refreshScheduledLoopStatus();
  }
}

// When an interactive stream terminates, flush a deferred scheduled-loop
// refresh so the completed scheduled turn renders without merging into the
// just-finished interactive bubble.
watch(isStreaming, (streaming) => {
  if (!streaming && scheduledRefreshPending.value) {
    scheduledRefreshPending.value = false;
    const id = activeConversationId.value;
    if (id) void loadHistory(id);
  }
});

/**
 * Handle a live scheduled-turn stream chunk (technical-design §13.2). Strict
 * routing: only render when the originating conversation is active and no
 * interactive turn is in flight, so scheduled tokens never merge into an
 * interactive bubble. Renders directly as a normal assistant chat message
 * (same bubble/markdown path as interactive turns) — transient until the
 * terminal conversation-updated event reloads authoritative history.
 *
 * Guard is `isStreaming || pinnedPermissionPrompt`, NOT `chatIsRunning`.
 * `chatIsRunning` is `isStreaming || authoritativeRuntimeStatus === "running"`,
 * and a scheduled turn sets `authoritativeRuntimeStatus` to "running" itself
 * (its `submitMessage` registers in the engine's `activeTurns`, which
 * `getConversationRuntimeStatus` reports as "running"). Guarding on
 * `chatIsRunning` would make a scheduled turn trip its own guard, dropping
 * every token and leaving only the typing indicator ("running label"). Only an
 * interactive stream or an interactive permission card should defer scheduled
 * rendering — the scheduled turn's own "running" status must not.
 */
function handleScheduledStream(event: ChatV2ScheduledStreamEvent): void {
  if (event.conversationId !== activeConversationId.value) return;
  // Defer only for a genuinely INTERACTIVE turn in flight (an active stream,
  // or a pinned interactive permission card) so scheduled tokens never render
  // beside an interactive bubble/card. Do NOT use `chatIsRunning` here: it
  // includes `authoritativeRuntimeStatus === "running"`, which the scheduled
  // turn itself causes and which would suppress its own token stream.
  if (isStreaming.value || pinnedPermissionPrompt.value) return;
  if (event.kind === "start") {
    // The scheduled turn has begun (before the first token). Create an empty
    // optimistic assistant message and mark it active-streaming so the bubble
    // shows the "Generating…" loading indicator immediately — the user must
    // see the AI received the message before tokens arrive. The message is
    // filled in by subsequent `token` events.
    const existingIdx = messages.value.findIndex(
      (m) => m.id === event.messageId
    );
    if (existingIdx === -1) {
      const nowIso = new Date().toISOString();
      messages.value = [
        ...messages.value,
        {
          id: event.messageId,
          conversationId: event.conversationId,
          role: "assistant",
          content: "",
          timestamp: nowIso,
          messageType: MessageType.MESSAGE,
          metadata: { source: "chat-v2" },
        },
      ];
    }
    liveScheduledAssistant.value = {
      messageId: event.messageId,
      content: "",
    };
    if (activeAssistantMessageId.value !== event.messageId) {
      activeAssistantMessageId.value = event.messageId;
    }
    return;
  }
  if (event.kind === "token") {
    const delta = event.contentDelta ?? "";
    if (!delta) return;
    const existingIdx = messages.value.findIndex(
      (m) => m.id === event.messageId
    );
    if (existingIdx === -1) {
      const nowIso = new Date().toISOString();
      messages.value = [
        ...messages.value,
        {
          id: event.messageId,
          conversationId: event.conversationId,
          role: "assistant",
          content: delta,
          timestamp: nowIso,
          messageType: MessageType.MESSAGE,
          metadata: { source: "chat-v2" },
        },
      ];
      liveScheduledAssistant.value = {
        messageId: event.messageId,
        content: delta,
      };
    } else {
      const existing = messages.value[existingIdx];
      const nextContent = existing.content + delta;
      const next = [...messages.value];
      next[existingIdx] = { ...existing, content: nextContent };
      messages.value = next;
      liveScheduledAssistant.value = {
        messageId: event.messageId,
        content: nextContent,
      };
    }
    if (activeAssistantMessageId.value !== event.messageId) {
      activeAssistantMessageId.value = event.messageId;
    }
    return;
  }
  // "done" / "error": the terminal turn has ended. Clear the streaming marker
  // so the bubble's "Generating…" loading indicator stops; the persisted row
  // from the terminal conversation-updated reload is authoritative and will
  // replace the optimistic content. Leave the message itself in place so the
  // text doesn't vanish before the reload swaps it in.
  if (liveScheduledAssistant.value?.messageId === event.messageId) {
    if (activeAssistantMessageId.value === event.messageId) {
      activeAssistantMessageId.value = null;
    }
    liveScheduledAssistant.value = null;
  }
}

/**
 * Handle /loop <duration> <prompt>: create a bounded scheduled loop (FR-16).
 * R11-1: returns TRUE only when the loop is durably persisted — the caller
 * fires the composer acceptance exactly once on that outcome; a failed
 * create keeps the retryable draft in the composer.
 */
async function runScheduledLoopCreate(
  action: {
    intervalMs: number;
    prompt: string;
    maxRuns: number;
    maxLifetimeMs: number;
  },
  rawCommand: string,
  approval?: {
    allowedTools: string[];
    autoApproveTools: boolean;
    allowSkills: boolean;
    allowMcp: boolean;
    allowSubagents: boolean;
    untrustedSinkOptIn?: {
      confirmedPhrase: string;
      sinkTools: string[];
    } | null;
  }
): Promise<boolean> {
  const conversationId = ensureWorkspaceConversationId();
  await persistCurrentToolApprovalMode(conversationId);
  try {
    const created = await createScheduledLoop({
      conversationId,
      rawCommand,
      prompt: action.prompt,
      intervalMs: action.intervalMs,
      maxRuns: action.maxRuns,
      maxLifetimeMs: action.maxLifetimeMs,
      allowedTools: approval?.allowedTools,
      autoApproveTools: approval?.autoApproveTools,
      allowSkills: approval?.allowSkills,
      allowMcp: approval?.allowMcp,
      allowSubagents: approval?.allowSubagents,
      // UCS-15/16: the typed opt-in entered in the approval dialog must
      // reach the IPC payload — dropping it silently discarded consent.
      untrustedSinkOptIn: approval?.untrustedSinkOptIn ?? null,
    });
    if (!created) {
      const message =
        t("aiChatV2.scheduledLoop.createFailed") ||
        "Could not create the scheduled loop.";
      appendLocalCommandExchange(conversationId, rawCommand, message);
      streamError.value = message;
      return false;
    }
    // The backend persisted the command + confirmation rows; switch to the
    // resolved conversation and reload history so they render immediately.
    if (
      !activeConversationId.value ||
      activeConversationId.value !== created.conversationId
    ) {
      activeConversationId.value = created.conversationId;
    }
    await loadHistory(created.conversationId);
    void loadConversations();
    await refreshScheduledLoopStatus();
    return true;
  } catch (e) {
    const message =
      e instanceof Error
        ? e.message
        : t("aiChatV2.scheduledLoop.createFailed") ||
          "Could not create the scheduled loop.";
    appendLocalCommandExchange(conversationId, rawCommand, message);
    streamError.value = message;
    return false;
  }
}

/**
 * Handle /loop pause|resume|stop (conversation-scoped control).
 * R11: returns TRUE only when the control ran — see runLoopCommand.
 */
async function runScheduledLoopControl(
  operation: "pause" | "resume" | "stop"
): Promise<boolean> {
  const id = activeConversationId.value;
  if (!id) {
    streamError.value =
      t("aiChatV2.scheduledLoop.noActiveLoop") ||
      "No active conversation for this command.";
    return false;
  }
  try {
    await controlScheduledLoop(id, operation);
    await refreshScheduledLoopStatus();
  } catch (e) {
    streamError.value =
      e instanceof Error
        ? e.message
        : t("aiChatV2.scheduledLoop.controlFailed") ||
          "Could not update the scheduled loop.";
    return false;
  }
  return true;
}

/** UCS-18: map one persisted run row to the renderer-safe review item. */
function toScheduledLoopRunReviewItem(
  raw: unknown
): ScheduledLoopRunReviewItem | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = Number(row.id);
  if (!Number.isFinite(id)) return null;
  const flagValue = row.had_untrusted_security_signal;
  const flagged =
    flagValue === true || flagValue === 1 || flagValue === "true";
  let sourcesRead = 0;
  let injectionWarnings = 0;
  let executed = 0;
  let blocked = 0;
  const digestRaw = row.safety_digest_json;
  if (typeof digestRaw === "string" && digestRaw.trim().length > 0) {
    try {
      const digest = JSON.parse(digestRaw) as Record<string, unknown>;
      sourcesRead = Number(digest.sourcesRead) || 0;
      injectionWarnings = Number(digest.injectionWarnings) || 0;
      const sinksExecuted = digest.sinksExecuted as
        | Record<string, unknown>
        | undefined;
      executed =
        (Number(sinksExecuted?.emailActions) || 0) +
        (Number(sinksExecuted?.fileWrites) || 0) +
        (Number(sinksExecuted?.other) || 0);
      blocked =
        (Array.isArray(digest.sinksBlocked) ? digest.sinksBlocked.length : 0) +
        (Array.isArray(digest.sinksPaused) ? digest.sinksPaused.length : 0);
    } catch {
      /* malformed digest: counts stay zero, flag still shown */
    }
  }
  const startedRaw = row.started_at;
  const startedAt =
    typeof startedRaw === "string"
      ? startedRaw
      : typeof startedRaw === "number"
        ? new Date(startedRaw).toISOString()
        : null;
  return {
    id,
    status: typeof row.status === "string" ? row.status : "unknown",
    startedAt,
    flagged,
    sourcesRead,
    injectionWarnings,
    executed,
    blocked,
  };
}

/** UCS-18: open the run review and load recent runs for the active loop. */
async function openScheduledLoopRunReview(): Promise<void> {
  const loop = activeScheduledLoop.value;
  showScheduledLoopRunReview.value = true;
  scheduledLoopRuns.value = [];
  if (!loop) return;
  scheduledLoopRunsLoading.value = true;
  try {
    const result = await listAiMessageTaskRuns(loop.taskId, 1, 20);
    // Ignore stale responses after a conversation switch (dialog was reset).
    if (!showScheduledLoopRunReview.value) return;
    if (activeScheduledLoop.value?.taskId !== loop.taskId) return;
    scheduledLoopRuns.value = (result.items ?? [])
      .map(toScheduledLoopRunReviewItem)
      .filter(
        (item): item is ScheduledLoopRunReviewItem => item !== null
      );
  } catch {
    scheduledLoopRuns.value = [];
  } finally {
    scheduledLoopRunsLoading.value = false;
  }
}

/** UCS-18: resume from the review dialog closes it on success. */
async function onScheduledLoopReviewResume(): Promise<void> {
  if (await runScheduledLoopControl("resume")) {
    showScheduledLoopRunReview.value = false;
  }
}

/**
 * Handler for the WorkspaceRequiredCard's `approved` event. Adopts the
 * newly-created + approved workspace through the shared composable.
 */
function onWorkspaceApproved(
  workspaceId: number,
  rootPath: string
): void {
  conversationWorkspace.applyApprovedWorkspace(workspaceId, rootPath);
  // A workspace just became ready — complete any save-to-workspace actions
  // that were queued while none existed.
  void retryPendingGeneratedImageExports();
}

// Workspace badge refresh on conversation change is owned by the shared
// useConversationWorkspace composable (design §9.1). The scheduled-loop /
// ambiguity-chooser / dialog resets moved to the shared overlay host above
// (G01, AD-008) — this watcher keeps only the draft stash/restore and the
// per-conversation refreshes.
watch(activeConversationId, (id, previousId) => {
  if (id !== previousId) {
    // Per-conversation drafts (§13.3): stash the outgoing draft and restore
    // the incoming one so switching preserves work without cross-chat leaks.
    if (previousId) {
      selectedContextDrafts.value.set(previousId, [
        ...selectedContextItems.value,
      ]);
    }
    selectedContextItems.value = id
      ? [...(selectedContextDrafts.value.get(id) ?? [])]
      : [];
    void refreshCompactionStatus();
  }
  void refreshActiveGoal();
  // T13 (PRD FR-13): restore the task badge from the stored latest execution
  // row instead of clearing, so a terminal or in-flight execution survives a
  // conversation switch. The restore fetch is AI-gated main-side; null when the
  // conversation has no enrolled execution (response-only answer → no badge).
  void restoreActiveTaskExecution();
  if (id) {
    void refreshScheduledLoopStatus();
  }
});

// ---------------------------------------------------------------------------
// Slash command cache + config-changed subscription
// (Phase 13 — Plan 04 CMD-04/05; Phase 14 — Plan 14-04 D-04 workspace filter)
// ---------------------------------------------------------------------------
// Local cache of the renderer-safe command views. Refreshed on mount and on
// AIFETCHLY_CONFIG_CHANGED events. The composer fetches its own dropdown
// contents via listSlashCommands; this cache lets future status badges /
// tooltips reflect the current command count without re-fetching on every
// render.
const slashCommandCache = ref<readonly SlashCommandView[]>([]);
// Unsubscribe function for the AIFETCHLY_CONFIG_CHANGED subscription.
// Null when no subscription is active (before mount / after unmount).
let slashConfigUnsub: (() => void) | null = null;

async function refreshSlashCommandCount(): Promise<void> {
  try {
    const resp = await listSlashCommands({});
    slashCommandCache.value = [...resp.commands];
  } catch {
    // Non-fatal: leave the cache at its previous value. The user can still
    // type slash commands; the dropdown will fetch fresh on '/'.
  }
}

// ---------------------------------------------------------------------------
// Phase 14 (Plan 14-04) — Workspace watcher lifecycle + trust card now live
// in the shared useConversationWorkspace composable (chat-first shell design
// §9.1); this surface only maps the card's events onto composable calls.
// ---------------------------------------------------------------------------

/**
 * Trust-card 'trusted' handler. The IPC was already called inside the card
 * (setWorkspaceTrust); dismissing hides the card for this session.
 */
function onWorkspaceTrustAccepted(scope: WorkspaceTrustScope): void {
  conversationWorkspace.trustAccepted();
  void scope; // Phase 17 branches on scope for per-capability trust.
}

/**
 * Trust-card 'dismissed' handler (Keep disabled). Persist the dismissal
 * in-session so the card does not reappear on the next chat open for this
 * workspace. The user keeps chatting with the workspace config untrusted.
 */
function onWorkspaceTrustDismissed(): void {
  conversationWorkspace.trustDismissed();
}

// Conversation search state
const conversationSearch = ref("");
const searchingConversations = ref(false);
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let runtimeStatusPollTimer: ReturnType<typeof setTimeout> | null = null;
const RUNTIME_STATUS_POLL_MS = 1_000;

// ---------------------------------------------------------------------------
// Context usage tracking
// ---------------------------------------------------------------------------
// Map of model id → context window size (tokens), populated from the models
// API on mount. Falls back to DEFAULT_CONTEXT_WINDOW when unknown.
const modelContextWindows = ref<Map<string, number>>(new Map());
// Last real usage report from the server for the active conversation.
const lastUsage = ref<{
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  model?: string;
} | null>(null);
// Live-running estimate of context tokens; updated on each streamed token
// delta and snapped back to the real value when usage arrives. This is what
// the badge displays while a turn is in progress.
const streamingEstimatedTokens = ref(0);
// Model id currently in use (tracked from start/usage events), used to look
// up the context window denominator.
const activeModel = ref<string | undefined>(undefined);
// Server-reported default model id from /api/ai/v1/models. Used to resolve
// the "Auto" selector option to a concrete model for stream requests and
// for context-window lookup.
const defaultModelId = ref<string | undefined>(undefined);

// ---------------------------------------------------------------------------
// Model selector
// ---------------------------------------------------------------------------
// localStorage key for the user's last-chosen model. Survives app restarts.
const LAST_MODEL_STORAGE_KEY = "ai-chat-v2-last-model";
// Available models for the dropdown. Populated from the same /api/ai/v1/models
// call that feeds modelContextWindows, so we only fetch once.
const availableModels = ref<OpenAIModel[]>([]);
// User's selected model id. Sent on every stream request. Resolved on mount
// via: saved localStorage choice → server default_model → first model id.
const selectedModel = ref<string | undefined>(undefined);

// ---------------------------------------------------------------------------
// Reasoning visibility preference (global preference, localStorage-backed).
// Survives app restarts; sent on each stream request so the main process can
// add the server `reasoning` option and persist reasoning metadata.
// ---------------------------------------------------------------------------
// Cap live-streamed reasoning length in the renderer (mirrors the persisted
// 32 KB cap in AIChatQueryEngine) so a misbehaving upstream can't OOM the view.
const REASONING_LIVE_MAX_CHARS = 32 * 1024;
const showReasoning = ref<boolean>(readAiChatReasoningVisible());
const handleReasoningVisibilityChanged = (event: Event): void => {
  const customEvent =
    event as CustomEvent<AiChatReasoningVisibilityChangedDetail>;
  showReasoning.value =
    typeof customEvent.detail?.visible === "boolean"
      ? customEvent.detail.visible
      : readAiChatReasoningVisible();
};
const resolveContextWindowLocal = (model?: string): number =>
  resolveContextWindow(modelContextWindows.value, model);

/**
 * The concrete model id used for context-window lookup. Prefers the model
 * the server actually used (reported via usage_update/start); falls back to
 * the user's explicit selection; finally resolves "Auto" to the server's
 * default_model so the badge shows a meaningful denominator before the
 * first response arrives.
 */
const effectiveModel = computed(() => {
  if (lastUsage.value?.model) return lastUsage.value.model;
  if (activeModel.value) return activeModel.value;
  const sel = selectedModel.value;
  if (sel && sel !== AUTO_MODEL_VALUE) return sel;
  return defaultModelId.value;
});

const contextPercent = computed(() =>
  computeContextPercent({
    modelContextWindows: modelContextWindows.value,
    lastTotalTokens: lastUsage.value?.totalTokens,
    streamingEstimatedTokens: streamingEstimatedTokens.value,
    model: effectiveModel.value,
  })
);

const contextUsedTokens = computed(
  () =>
    streamingEstimatedTokens.value ||
    lastUsage.value?.totalTokens ||
    0
);

const contextTotalTokens = computed(() =>
  resolveContextWindowLocal(effectiveModel.value)
);

const showCompactConversationButton = computed(
  () => contextPercent.value >= 80
);

const loadModelContextWindows = async (
  options: { resetSelection?: boolean } = {}
): Promise<void> => {
  try {
    if (options.resetSelection) {
      availableModels.value = [];
      defaultModelId.value = undefined;
      modelContextWindows.value = new Map();
      selectedModel.value = undefined;
      activeModel.value = undefined;
      lastUsage.value = null;
      streamingEstimatedTokens.value = 0;
    }
    const resp = await getOpenAIChatModels();
    const data = resp?.data;
    if (!Array.isArray(data)) return;
    const validModels = data.filter(
      (m) => m && typeof m.id === "string" && m.id.length > 0
    );
    availableModels.value = validModels;
    defaultModelId.value = resp?.default_model;
    const map = new Map<string, number>();
    for (const model of validModels) {
      if (!model || typeof model.id !== "string") continue;
      // The AI server reports context size as `context_size`; older
      // OpenAI-compatible servers use `context_window` or `context_length`.
      const window =
        model.context_size ??
        model.context_window ??
        model.context_length ??
        DEFAULT_CONTEXT_WINDOW;
      if (typeof window === "number" && window > 0) {
        map.set(model.id, window);
      }
    }
    modelContextWindows.value = map;
    // Resolve the initial model selection once the list is available. Don't
    // override a selection that was already made (e.g. restored from storage
    // before this async load completed, or changed by the user).
    if (options.resetSelection || selectedModel.value === undefined) {
      selectedModel.value = resolveInitialModel(validModels);
    }
  } catch {
    // non-fatal; denominator falls back to DEFAULT_CONTEXT_WINDOW
  }
};

/**
 * Pick the initial model for the selector. Priority:
 *   1. Saved localStorage choice — "auto" is always valid; a concrete id
 *      must still be present in the available list.
 *   2. "Auto" — lets the server pick default_model for us.
 */
const resolveInitialModel = (models: OpenAIModel[]): string => {
  const ids = new Set(models.map((m) => m.id));
  try {
    const saved = window.localStorage.getItem(LAST_MODEL_STORAGE_KEY);
    if (saved === AUTO_MODEL_VALUE) return AUTO_MODEL_VALUE;
    if (typeof saved === "string" && saved.length > 0 && ids.has(saved)) {
      return saved;
    }
  } catch {
    // localStorage may be unavailable (private mode, etc.) — ignore.
  }
  return AUTO_MODEL_VALUE;
};

/**
 * Resolve the model id to send in stream requests. A concrete selection is
 * passed through; "Auto" resolves to the server's default_model. If the
 * default is unknown (e.g. models API failed), undefined is sent so the
 * server falls back to its own default.
 */
const resolveModelForRequest = (): string | undefined => {
  const sel = selectedModel.value;
  if (typeof sel === "string" && sel.length > 0 && sel !== AUTO_MODEL_VALUE) {
    return sel;
  }
  return defaultModelId.value;
};
const {
  effort: reasoningEffort,
  supportsEffort: supportsReasoningEffort,
  reasoning: requestReasoning,
} = useChatReasoningEffort(availableModels, resolveModelForRequest);

// Persist the user's model choice so it survives app restarts.
watch(selectedModel, (val) => {
  if (typeof val !== "string" || val.length === 0) return;
  try {
    window.localStorage.setItem(LAST_MODEL_STORAGE_KEY, val);
  } catch {
    // non-fatal; selection still works for the session
  }
});

// ---------------------------------------------------------------------------
// Provider indicator (Hosted vs Local). Loaded once on mount; the chip near
// the model selector reflects which provider is active and links to settings.
// ---------------------------------------------------------------------------
// `router` is shared with the rest of the component (declared above).
const providerSettings = ref<AIProviderSettingsView | null>(null);

const providerLabel = computed<string>(() => {
  const view = providerSettings.value;
  if (!view) return "";
  if (view.mode === "hosted") {
    return t("aiProvider.indicator_hosted") || "Hosted";
  }
  if (view.localProvider) {
    const name = view.localProvider.name || view.localProvider.preset;
    return `${t("aiProvider.indicator_local") || "Local"}: ${name}`;
  }
  return t("aiProvider.indicator_offline") || "Local offline";
});

const providerChipColor = computed<string>(() => {
  const view = providerSettings.value;
  if (!view) return "grey";
  if (view.mode === "hosted") return "primary";
  return view.localProvider ? "success" : "warning";
});

/** Local providers use tools only when capability is explicitly supported. */
const localToolsUnsupported = computed<boolean>(() => {
  const view = providerSettings.value;
  return (
    !!view &&
    view.mode === "local" &&
    view.localProvider?.capabilities?.tools !== "supported"
  );
});

async function loadProviderSettings(): Promise<void> {
  try {
    providerSettings.value = await getAIProviderSettings();
  } catch {
    // Non-fatal: indicator simply stays blank.
  }
}

function isAIProviderSettingsView(value: unknown): value is AIProviderSettingsView {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AIProviderSettingsView>;
  return candidate.mode === "hosted" || candidate.mode === "local";
}

async function refreshProviderStateAfterChange(
  view?: AIProviderSettingsView
): Promise<void> {
  if (view) {
    providerSettings.value = view;
  } else {
    await loadProviderSettings();
  }
  await loadModelContextWindows({ resetSelection: true });
}

function handleProviderSettingsChanged(event: Event): void {
  const detail = event instanceof CustomEvent ? event.detail : undefined;
  const view = isAIProviderSettingsView(detail) ? detail : undefined;
  void refreshProviderStateAfterChange(view);
}

function openAIProviderSettings(): void {
  router.push({ name: "system_setting_ai_provider" });
}

const hasLoadedPendingToolExecution = computed(() => {
  const conversationId = activeConversationId.value;
  if (!conversationId) return false;
  if (
    !isStreaming.value &&
    authoritativeRuntimeStatus.value !== "running"
  ) {
    return false;
  }
  if (stoppedPendingToolConversationIds.value.has(conversationId)) {
    return false;
  }
  return hasPendingToolExecution(messages.value);
});

const EMPTY_AWAITING_TOOL_IDS: ReadonlySet<string> = new Set();

/**
 * Tool-call rows that still have no result while this turn is running.
 * Reads `messages` directly so a second tool starting (or one of several
 * finishing) refreshes the spinner. Watching only the boolean pending
 * flag would stay `true` and skip that update.
 */
const awaitingToolMessageIds = computed((): ReadonlySet<string> => {
  const currentMessages = messages.value;
  if (!hasLoadedPendingToolExecution.value) {
    return EMPTY_AWAITING_TOOL_IDS;
  }
  return collectAwaitingToolMessageIds(currentMessages);
});

const chatIsRunning = computed(
  () =>
    isStreaming.value || authoritativeRuntimeStatus.value === "running"
);

/**
 * A conversation shows a running indicator if it owns a live stream, even when
 * the user has switched away from it. Pending tool execution is only known for
 * the currently loaded conversation history, so that remains active-only.
 */
const isConversationRunning = (
  conversation: ChatV2ConversationSummary
): boolean =>
  conversationRuntime.value.get(conversation.conversationId)?.isStreaming ===
    true || conversation.runtimeStatus === "running";

const isPermissionPromptMessage = (message: ChatV2MessageView): boolean => {
  if (message.messageType !== MessageType.TOOL_RESULT) return false;
  return message.metadata?.toolResult?.needsPermissionPrompt === true;
};

const pinnedPermissionPrompt = computed<ChatV2MessageView | null>(() => {
  for (let i = messages.value.length - 1; i >= 0; i -= 1) {
    const message = messages.value[i];
    if (isPermissionPromptMessage(message)) {
      return message;
    }
  }
  return null;
});

const visibleMessages = computed<ChatV2MessageView[]>(() => {
  const pinnedId = pinnedPermissionPrompt.value?.id;
  const filtered = pinnedId
    ? messages.value.filter((message) => message.id !== pinnedId)
    : messages.value;

  return filtered.filter((msg) => {
    if (msg.role !== "assistant") return true;
    const hasContent = Boolean(msg.content && msg.content.length > 0);
    const hasReasoning = Boolean(
      showReasoning.value &&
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
  });
});

const pinnedPermissionToolResult = computed<Record<string, unknown>>(
  () => pinnedPermissionPrompt.value?.metadata?.toolResult ?? {}
);

const pinnedPermissionToolName = computed(() => {
  const toolName = pinnedPermissionPrompt.value?.metadata?.toolName;
  return typeof toolName === "string" ? toolName : "";
});

const pinnedPermissionCategory = computed(() => {
  const category = pinnedPermissionToolResult.value.permissionCategory;
  return typeof category === "string" ? category : "";
});

const pinnedPermissionShellPreview = computed<ShellPreview | undefined>(() => {
  const preview = pinnedPermissionToolResult.value.shellPreview;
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

// Metadata-only file-transfer preview (e.g. attach_local_images): which files
// will be read and where the prepared copies will be sent. Validated before
// handoff to the approval card; the tool re-validates paths after a grant.
const pinnedPermissionPermissionPreview = computed(() => {
  const preview = pinnedPermissionToolResult.value.permissionPreview;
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

const permissionResumeInFlightToolIds = ref<Set<string>>(new Set());

const setPermissionResumeInFlight = (
  toolId: string,
  inFlight: boolean
): void => {
  const next = new Set(permissionResumeInFlightToolIds.value);
  if (inFlight) {
    next.add(toolId);
  } else {
    next.delete(toolId);
  }
  permissionResumeInFlightToolIds.value = next;
};

const pinnedPermissionResumeInFlight = computed(() => {
  const toolId = pinnedPermissionPrompt.value
    ? resolveToolIdForPermissionMessage(pinnedPermissionPrompt.value)
    : undefined;
  return !!toolId && permissionResumeInFlightToolIds.value.has(toolId);
});

// True only between clicking send and the first visible AI chunk. Auto-clears
// when streaming ends for any reason (complete/error/stop/permission deny).
// Also shows during tool execution rounds (after tool_call/tool_result, before
// the next text token) so the user sees the AI is still working.
//
// True whenever the remote is running or working (stream in flight, pending tool
// executions, tool rounds, or scheduled stream running). The dedicated working indicator
// in AiChatV2Messages replaces the legacy empty assistant bubble and in-bubble "Generating…".
const showTypingIndicator = computed(() => {
  if (hasLoadedPendingToolExecution.value) return true;
  if (chatIsRunning.value || liveScheduledAssistant.value !== null) return true;
  if (isStreaming.value) return true;
  return false;
});

// Plan Mode state
const mode = ref<ChatV2Mode>("chat");
const planState = ref<AIChatPlanStateView | null>(null);
// Goal / loop state (renderer display only; authoritative state lives in main).
const activeGoal = ref<AIChatGoalView | null>(null);
/** Active task execution for the current conversation (renderer display only;
 * the main process is authoritative via task_execution_state stream chunks).
 * PRD FR-13: show checking-completion and continuing-work states. */
type ActiveTaskExecutionView = {
  readonly executionId: string;
  readonly conversationId: string;
  readonly status: AiTaskExecutionStatus;
  readonly reasonCode?: string;
  readonly outcome?: TaskOutcome;
  readonly remainingWork?: string;
  /** G02: durable delivery identity for consumer dedup (design §6.3). */
  readonly finalEventIdentity?: string;
  /** G01-314: restored progress/limits/actions (best-effort, may be absent). */
  readonly progress?: {
    readonly totalCriteria: number;
    readonly passedCriteria: number;
    readonly unmetCriterionIds: readonly string[];
  };
  readonly remainingLimits?: {
    readonly tokens: number;
    readonly providerAttempts: number;
    readonly toolExecutions: number;
    readonly checkerAttempts: number;
    readonly continuations: number;
    readonly activeRuntimeMs: number;
    readonly waitMs: number;
  };
  readonly safeActions?: readonly string[];
};
const activeTaskExecution = ref<ActiveTaskExecutionView | null>(null);
/**
 * G01-314 (FR-10/13/14; AC-06/16/27): action visibility follows the durable
 * truth. Restored states carry `safeActions` (stop while running; continue
 * only on continuable terminal outcomes; retry on finalized non-complete
 * rows; nothing on verified_complete) — when present they decide, so a
 * reload can never offer an action the main process would deny (e.g.
 * Continue on a cancelled row). Stream-driven states carry no safeActions
 * and keep the legacy status/outcome rules (byte-identical behavior).
 */
const showContinueAction = computed(() => {
  const tracked = activeTaskExecution.value;
  if (!tracked) return false;
  if (tracked.safeActions !== undefined) {
    return tracked.safeActions.includes("continue");
  }
  return (
    tracked.status === "terminal" && tracked.outcome !== "verified_complete"
  );
});
const showRetryAction = computed(() => {
  const tracked = activeTaskExecution.value;
  if (!tracked) return false;
  if (tracked.safeActions !== undefined) {
    return tracked.safeActions.includes("retry");
  }
  return (
    tracked.status === "terminal" && tracked.outcome !== "verified_complete"
  );
});
const showStopAction = computed(() => {
  const tracked = activeTaskExecution.value;
  if (!tracked) return false;
  if (tracked.safeActions !== undefined) {
    return tracked.safeActions.includes("stop");
  }
  return tracked.status !== "terminal";
});
/**
 * B10 (FR-13/14/21/22, AC-25/32): assistant message ids of turns whose
 * terminal complete already fired, per conversation. Successor attachments
 * pass the parent's id so late parent chunks/completes are attributable
 * (and ignorable) even after the badge adopted the successor identity.
 */
const completedAssistantMessageIds = ref<Record<string, string>>({});
/**
 * B10: live successor turns (Continue/Retry) by conversation. While present,
 * the main-stream complete handler skips its isStreaming/idle patch for
 * that conversation (the successor owns the running lifecycle — a late
 * parent cancelled-complete must not mark the running successor idle).
 */
interface SuccessorTurnState {
  readonly mode: "continue" | "retry";
  readonly executionId: string;
  readonly conversationId: string;
  assistantId: string;
  engineMessageId: string | null;
  added: boolean;
  content: string;
}
const activeSuccessorTurns = ref(new Map<string, SuccessorTurnState>());
/** Active scheduled loop for the current conversation (renderer display only;
 * the main process is authoritative via getScheduledLoopStatus). */
const activeScheduledLoop = ref<ScheduledLoopView | null>(null);
/** UCS-18: circuit-breaker pause derived from the persisted terminal reason. */
const isCircuitBreakerPaused = computed<boolean>(
  () =>
    activeScheduledLoop.value?.status === "paused" &&
    activeScheduledLoop.value?.reason === UNTRUSTED_CIRCUIT_BREAKER_REASON
);
const showScheduledLoopRunReview = ref(false);
const scheduledLoopRuns = ref<ScheduledLoopRunReviewItem[]>([]);
const scheduledLoopRunsLoading = ref(false);
/** Parsed scheduled-loop action staged for tool approval before persistence. */
type PendingScheduledLoop = {
  readonly action: {
    readonly intervalMs: number;
    readonly prompt: string;
    readonly maxRuns: number;
    readonly maxLifetimeMs: number;
  };
  readonly rawCommand: string;
};
const pendingScheduledLoop = ref<PendingScheduledLoop | null>(null);
const showScheduledLoopApproval = ref(false);
/**
 * R11-1: the composer's acceptance callback captured when a scheduled loop
 * was staged. Staging is NOT acceptance (R11): the callback fires exactly
 * once, when the approval durably persists the loop; a failed create keeps
 * the retryable draft in the composer.
 */
let stagedScheduledLoopAccept: (() => void) | null = null;

/**
 * Confirm tool approval and create the staged scheduled loop (FR-16).
 * R11-1: acceptance follows DURABLE creation only — a failed create already
 * surfaced its error and keeps the composer draft for retry.
 */
async function onScheduledLoopApprovalConfirm(payload: {
  allowedTools: string[];
  autoApproveTools: boolean;
  allowSkills: boolean;
  allowMcp: boolean;
  allowSubagents: boolean;
  untrustedSinkOptIn?: {
    confirmedPhrase: string;
    sinkTools: string[];
  } | null;
}): Promise<void> {
  const staged = pendingScheduledLoop.value;
  if (!staged) {
    showScheduledLoopApproval.value = false;
    return;
  }
  pendingScheduledLoop.value = null;
  showScheduledLoopApproval.value = false;
  // Consume the stashed acceptance BEFORE the durable-create await: a loop
  // re-staged mid-confirm can never inherit this callback (exactly once).
  const accept = stagedScheduledLoopAccept;
  stagedScheduledLoopAccept = null;
  if (await runScheduledLoopCreate(staged.action, staged.rawCommand, payload)) {
    accept?.();
  }
}

/** Cancel staged scheduled-loop creation (user closed the approval dialog). */
function onScheduledLoopApprovalCancel(): void {
  pendingScheduledLoop.value = null;
  stagedScheduledLoopAccept = null;
  showScheduledLoopApproval.value = false;
}
/** Set when a scheduled turn completes while an interactive stream is active;
 * the history is reloaded once the active stream terminates (design §18.3). */
const scheduledRefreshPending = ref(false);
/** Tracker for the in-flight scheduled turn rendered as a normal chat
 * message. Transient — cleared on terminal reload or conversation switch.
 * The message itself lives in `messages` so it renders through the standard
 * AiChatV2Messages/AiChatV2Message path (technical-design §13.2). */
const liveScheduledAssistant = ref<{ messageId: string; content: string } | null>(null);
const goalStatusDescriptor = computed(() => {
  const status = activeGoal.value?.status;
  switch (status) {
    case "running":
      return {
        color: "primary",
        icon: "mdi-autorenew",
        label: t("aiChatV2.goalLoop.statusRunning") || "running",
      };
    case "complete":
      return {
        color: "success",
        icon: "mdi-check-circle",
        label: t("aiChatV2.goalLoop.statusComplete") || "complete",
      };
    case "blocked":
      return {
        color: "warning",
        icon: "mdi-alert",
        label: t("aiChatV2.goalLoop.statusBlocked") || "blocked",
      };
    case "needs_user_input":
      return {
        color: "info",
        icon: "mdi-help-circle",
        label: t("aiChatV2.goalLoop.statusNeedsInput") || "needs input",
      };
    case "failed":
      return {
        color: "error",
        icon: "mdi-alert-circle",
        label: t("aiChatV2.goalLoop.statusFailed") || "failed",
      };
    case "cancelled":
      return {
        color: "grey-darken-1",
        icon: "mdi-cancel",
        label: t("aiChatV2.goalLoop.statusCancelled") || "cancelled",
      };
    default:
      return { color: "default", icon: "mdi-flag", label: status ?? "goal" };
  }
});
const scheduledLoopDescriptor = computed(() => {
  const status = activeScheduledLoop.value?.status;
  switch (status) {
    case "running":
      return {
        color: "primary",
        label: t("aiChatV2.scheduledLoop.statusRunning") || "running",
      };
    case "active":
      return {
        color: "success",
        label: t("aiChatV2.scheduledLoop.statusActive") || "active",
      };
    case "paused":
      return {
        color: "warning",
        label: t("aiChatV2.scheduledLoop.statusPaused") || "paused",
      };
    case "expired":
      return {
        color: "grey-darken-1",
        label: t("aiChatV2.scheduledLoop.statusExpired") || "expired",
      };
    case "failed":
      return {
        color: "error",
        label: t("aiChatV2.scheduledLoop.statusFailed") || "failed",
      };
    case "stopped":
      return {
        color: "grey-darken-1",
        label: t("aiChatV2.scheduledLoop.statusStopped") || "stopped",
      };
    default:
      return { color: "default", label: status ?? "scheduled" };
  }
});
const pendingQuestion = ref<AIChatPlanQuestionView | null>(null);
// Template handle on the pinned question card so we can un-lock it if the
// answer IPC rejects (see handleQuestionAnswered's catch path).
const questionCardRef = ref<{ resetSubmitted: () => void } | null>(null);
// While a plan is awaiting the user's decision, its approval card is pinned
// at the bottom of the chat (alongside the question card). Once the user
// approves/rejects/requests changes, it is moved into the message flow and
// this ref is cleared.
const pendingPlanApproval = ref<AIChatPlanStateView | null>(null);

// ---------------------------------------------------------------------------
// File operation tracking
// ---------------------------------------------------------------------------
// Map of conversationId → file operation records emitted via IPC during tool
// execution. The panel also includes locally downloaded generated images so
// users can reopen generated files after provider URLs expire.
const fileOps = ref<Map<string, readonly FileOperationRecord[]>>(new Map());
const showFileOpsPanel = ref(true);
const generatedImageFileOps = computed<readonly FileOperationRecord[]>(() => {
  if (!activeConversationId.value) return [];
  return messages.value.flatMap((message) =>
    (message.metadata?.generatedImages ?? [])
      .map((image, index): FileOperationRecord | null => {
        if (!image.local_path) return null;
        const timestamp = Date.parse(message.timestamp);
        return {
          id: `generated-image-${message.id}-${index}`,
          type: "create",
          filePath: image.local_path,
          timestamp: Number.isNaN(timestamp) ? 0 : timestamp,
          success: true,
          conversationId:
            message.conversationId || activeConversationId.value || "",
          skillName: "generated_image",
        };
      })
      .filter((record): record is FileOperationRecord => record !== null)
  );
});
const currentFileOps = computed<readonly FileOperationRecord[]>(() => {
  if (!activeConversationId.value) return [];
  const records = [
    ...(fileOps.value.get(activeConversationId.value) ?? []),
    ...generatedImageFileOps.value,
  ];
  const seen = new Set<string>();
  return records.filter((record) => {
    const key = `${record.type}:${record.filePath}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});
const createCount = computed(
  () => currentFileOps.value.filter((r) => r.type === "create").length
);
const editCount = computed(
  () => currentFileOps.value.filter((r) => r.type === "edit").length
);
const overwriteCount = computed(
  () => currentFileOps.value.filter((r) => r.type === "overwrite").length
);

/**
 * Rebuild the bottom file-ops panel from persisted tool_result messages.
 * Live IPC records are session-only; without this, reopening a conversation
 * from history hides AI-created file chips (same pattern as ensureArtifactMetadata).
 */
function hydrateFileOpsFromMessages(
  conversationId: string,
  msgs: readonly MessageWithMaybeFileToolResult[],
  workspaceRoot?: string | null
): void {
  const fromHistory = extractFileOperationsFromMessages(
    msgs,
    conversationId,
    workspaceRoot
  );
  const live = fileOps.value.get(conversationId) ?? [];
  if (fromHistory.length === 0 && live.length === 0) return;
  const merged = mergeFileOperationRecords(live, fromHistory);
  const next = new Map(fileOps.value);
  next.set(conversationId, merged);
  fileOps.value = next;
}

const applyPlanState = (state: AIChatPlanStateView | null): void => {
  planState.value = state;
  // Drive the mode selector from the plan state ONLY when a plan actually
  // exists: an active plan forces "plan"; a terminal plan (completed /
  // cancelled / rejected) returns the conversation to "chat" (the leak this
  // guards against — mode used to be set to "plan" and never reset). When
  // state is null (no plan at all) we leave mode untouched, so a user's
  // manually-selected "plan" mode survives a conversation switch or a
  // mid-turn plan_state:null chunk. Explicit fresh starts (new conversation)
  // reset mode directly at their call sites.
  if (state !== null) {
    mode.value = isPlanStateActive(state) ? "plan" : "chat";
  }
};

const streamStatus = computed<Status>(() => {
  // A scheduled turn streams into an optimistic assistant message (see
  // handleScheduledStream) without ever setting `isStreaming`. Treat an
  // in-flight scheduled stream as streaming so its bubble shows the
  // "Generating…" loading indicator immediately — `chatIsRunning` alone is
  // insufficient because it depends on `authoritativeRuntimeStatus`, which is
  // only refreshed by the 1s runtime-status poll and so may still be "idle"
  // when the `start` event arrives.
  if (chatIsRunning.value || liveScheduledAssistant.value) return "streaming";
  if (streamError.value) return "error";
  const last = messages.value[messages.value.length - 1];
  if (last?.metadata?.cancelled) return "cancelled";
  return "idle";
});

// truncateText + formatTimestamp extracted to aiChatV2Utils.ts
// FR-1.3, §9.1: the header button is enabled only when the capability
// envelope enables v2 reporting AND at least one visible message is an
// eligible reportable AI output. With zero eligible outputs the button is
// disabled and announces the noEligibleOutputs reason so the action is
// stable-but-clear rather than opening an empty dialog.
const hasReportableConversationOutput = computed(() =>
  hasEligibleChatV2Candidate({
    conversationId: activeConversationId.value ?? "",
    messages: visibleMessages.value,
    activeAssistantMessageId: activeAssistantMessageId.value,
    streamStatus: streamStatus.value,
  })
);
// Capability state with retry — see the useReportCapabilities docstring
// (src/views/utils/reportCapabilities.ts) for the bug history. The rearm
// key makes every conversation switch restart the retry chain, including
// switches between two conversations that both hold eligible output.
const { capabilities: reportCapabilities, loading: reportCapabilitiesLoading } =
  useReportCapabilities({
    hasEligibleOutput: () => hasReportableConversationOutput.value,
    rearmKey: () => activeConversationId.value,
  });
const conversationReportEnabled = computed(
  () =>
    reportCapabilities.value?.conversationReporting.enabled === true &&
    hasReportableConversationOutput.value
);
const conversationReportDisabledReason = computed(() => {
  if (reportCapabilities.value?.conversationReporting.enabled !== true) {
    return (
      t("aiConversationReport.unavailable") ||
      "Conversation reporting is currently unavailable."
    );
  }
  if (!hasReportableConversationOutput.value) {
    return (
      t("aiConversationReport.noEligibleOutputs") ||
      "There are no reportable AI outputs in this conversation yet."
    );
  }
  return "";
});

// Journey 11.5, §19: the report dialog's close-on-switch rule moved to the
// shared overlay host registration above (G01, AD-008) — no local watcher.

/**
 * Map a backend-mapped error string to a user-facing, translated message.
 * The backend {@link userSafeError} returns sentinel codes for known error
 * classes (e.g. QUOTA_EXHAUSTED for HTTP 402); unknown strings pass through
 * verbatim so ad-hoc server messages still surface.
 */
const normalizeLoginBaseUrl = (raw: unknown): string => {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^["']|["']$/g, "").replace(/\/+$/g, "");
};

const mapStreamErrorMessage = (raw: string): string => {
  if (raw === QUOTA_EXHAUSTED_SENTINEL) {
    const baseMessage =
      t("aiChatV2.quota_exhausted") ||
      "The AI tokens included in your subscription plan have been exhausted. Please recharge your account to continue using AI features.";
    const loginBaseUrl = normalizeLoginBaseUrl(import.meta.env.VITE_LOGIN_URL);
    return loginBaseUrl ? `${baseMessage} ${loginBaseUrl}` : baseMessage;
  }
  if (raw === AUTH_EXPIRED_SENTINEL) {
    return (
      t("aiChatV2.auth_expired") ||
      "Your session has expired. Please sign in again."
    );
  }
  if (raw === IMAGE_EDIT_UNAVAILABLE_SENTINEL) {
    return (
      t("aiChatV2.generatedImageRefs.errors.image_edit_unavailable") ||
      "Image editing is unavailable: no edit-capable model is configured. Configure one and try again."
    );
  }
  if (raw === IMAGE_EDIT_PROVIDER_FAILED_SENTINEL) {
    return (
      t("aiChatV2.generatedImageRefs.errors.image_edit_provider_failed") ||
      "The AI provider failed to edit the image. Retry, or check the provider configuration."
    );
  }
  // R8 P2-8: the former English prose became a stable sentinel (shared with
  // workspaceErrorLocalization); map it back to the identical copy so the
  // Chat V2 banner does not regress.
  if (raw === "CONTEXT_WINDOW_EXCEEDED") {
    return (
      t("aiChatV2.context_window_exceeded") ||
      "The conversation is too long for the model's context window. Please start a new conversation or clear some history."
    );
  }
  return raw;
};

/**
 * Localize machine-readable generated-image error codes carried by terminal
 * stream chunks (mapped onto the Error by the api layer). Falls back to the
 * existing raw-message mapping when no translation exists for the code.
 */
const displayStreamErrorMessage = (error: Error): string => {
  const code = (error as { errorCode?: unknown }).errorCode;
  if (
    typeof code === "string" &&
    (code.startsWith("generated_image_") || code.startsWith("image_edit_"))
  ) {
    const key = `aiChatV2.generatedImageRefs.errors.${code}`;
    const translated = t(key);
    if (translated && translated !== key) return translated;
  }
  return mapStreamErrorMessage(error.message);
};

const loadConversations = async (): Promise<void> => {
  try {
    const nextConversations = await getChatV2Conversations();
    conversations.value = nextConversations;
    reconcileConversationRuntimeStatuses(nextConversations);
    scheduleRuntimeStatusPoll();
  } catch {
    // non-fatal; leave list empty
  }
};

function reconcileConversationRuntimeStatuses(
  nextConversations: ChatV2ConversationSummary[]
): void {
  const activeSummary = nextConversations.find(
    (conversation) =>
      conversation.conversationId === activeConversationId.value
  );
  if (!isStreaming.value) {
    authoritativeRuntimeStatus.value =
      activeSummary?.runtimeStatus ?? "idle";
  }

  for (const conversation of nextConversations) {
    if (conversation.runtimeStatus === "running") continue;
    const runtime = conversationRuntime.value.get(conversation.conversationId);
    const isAttachedActiveStream =
      conversation.conversationId === activeConversationId.value &&
      isStreaming.value;
    if (runtime?.isStreaming && !isAttachedActiveStream) {
      markConversationRuntimeStopped(conversation.conversationId);
    }
  }
}

function needsRuntimeStatusPoll(): boolean {
  return conversations.value.some((conversation) => {
    if (conversation.runtimeStatus !== "running") return false;
    return !(
      conversation.conversationId === activeConversationId.value &&
      isStreaming.value
    );
  });
}

function stopRuntimeStatusPoll(): void {
  if (!runtimeStatusPollTimer) return;
  clearTimeout(runtimeStatusPollTimer);
  runtimeStatusPollTimer = null;
}

function scheduleRuntimeStatusPoll(): void {
  if (runtimeStatusPollTimer || !needsRuntimeStatusPoll()) return;
  runtimeStatusPollTimer = setTimeout(() => {
    runtimeStatusPollTimer = null;
    void pollRuntimeStatuses();
  }, RUNTIME_STATUS_POLL_MS);
}

async function pollRuntimeStatuses(): Promise<void> {
  const previousActiveStatus = authoritativeRuntimeStatus.value;
  try {
    const detachedRunningConversations = conversations.value.filter(
      (conversation) =>
        conversation.runtimeStatus === "running" &&
        !(
          conversation.conversationId === activeConversationId.value &&
          isStreaming.value
        )
    );
    const statusResults = await Promise.all(
      detachedRunningConversations.map(async (conversation) => ({
        conversationId: conversation.conversationId,
        history: await getChatV2History(conversation.conversationId),
      }))
    );
    const statusByConversation = new Map(
      statusResults
        .filter((result) => result.history !== null)
        .map((result) => [
          result.conversationId,
          result.history?.runtimeStatus ?? "idle",
        ])
    );
    const nextConversations = conversations.value.map((conversation) => ({
      ...conversation,
      runtimeStatus:
        statusByConversation.get(conversation.conversationId) ??
        conversation.runtimeStatus,
    }));
    conversations.value = nextConversations;
    reconcileConversationRuntimeStatuses(nextConversations);
    const reachedTerminalStatus = statusResults.some(
      (result) =>
        result.history !== null && result.history?.runtimeStatus !== "running"
    );
    if (
      previousActiveStatus === "running" &&
      authoritativeRuntimeStatus.value !== "running" &&
      activeConversationId.value &&
      !isStreaming.value
    ) {
      await loadHistory(activeConversationId.value);
    }
    if (reachedTerminalStatus) {
      await loadConversations();
    }
  } catch {
    // A transient status-query failure should not change the visible state.
  } finally {
    scheduleRuntimeStatusPoll();
  }
}

/**
 * Debounced conversation search. Empty query reloads the full list;
 * non-empty query filters conversations by message content server-side.
 */
const runConversationSearch = (query: string): void => {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  searchDebounceTimer = setTimeout(async () => {
    searchDebounceTimer = null;
    searchingConversations.value = true;
    try {
      const q = query.trim();
      conversations.value = await getChatV2Conversations(
        q.length > 0 ? q : undefined
      );
      reconcileConversationRuntimeStatuses(conversations.value);
      scheduleRuntimeStatusPoll();
    } catch {
      // non-fatal; keep previous list
    } finally {
      searchingConversations.value = false;
    }
  }, 300);
};

// Debounced search as the user types
watch(conversationSearch, (val) => {
  const query = (val ?? "").trim();
  runConversationSearch(query);
});

// Reset search when the dialog opens
watch(showConversationsDialog, (open) => {
  if (open) {
    conversationSearch.value = "";
    void loadConversations();
  }
});

const loadHistory = async (conversationId: string): Promise<void> => {
  try {
    const resp = await getChatV2History(conversationId);
    if (activeConversationId.value !== conversationId) return;
    setAuthoritativeRuntimeStatus(
      conversationId,
      resp?.runtimeStatus ?? "idle"
    );
    // Persisted tool-result rows store only the raw `toolResult` (with the
    // artifact nested under .artifact), not the renderer's `metadata.artifact`
    // shortcut. Re-derive it on load so artifact cards reappear on history
    // reopen (PRD ART-009). Auto-open is NOT triggered here — only live
    // tool_result chunks auto-open.
    //
    // The same nesting applies to the preserved-output descriptors
    // (`toolOutputRefs`/`toolOutputPreservation`/`toolOutputPreview`): they
    // live under `metadata.toolResult` in persisted rows but are read at the
    // top level by `AiChatV2Message.vue`. Lifting them on load keeps the
    // receipt card visible after a restart (PRD §11 cross-restart durability).
    // Host-registered plugin result artifacts (design §13.4) nest under
    // `metadata.toolResult` the same way; without the lift the result-file
    // card disappears on conversation reopen.
    const persistedMessages = (resp?.messages ?? []).map((m) =>
      ensurePluginArtifactMetadata(
        ensureToolOutputMetadata(ensureArtifactMetadata(m))
      )
    );
    // Seed pending bubbles from the durable queue (FR-43).
    patchConversationRuntimeState(conversationId, {
      pendingMessages: resp?.pendingMessages ?? [],
    });
    const runtime = conversationRuntime.value.get(conversationId);
    messages.value =
      runtime?.isStreaming && runtime.messages.length > 0
        ? mergePersistedAndLiveMessages(persistedMessages, runtime.messages)
        : persistedMessages;
    if (runtime?.isStreaming) {
      patchConversationRuntimeState(conversationId, {
        messages: messages.value,
      });
    }
    // Restore bottom file-ops panel from persisted file_write/file_edit
    // tool results. Live IPC records alone are wiped on reload.
    hydrateFileOpsFromMessages(
      conversationId,
      messages.value,
      activeWorkspace.value?.rootPath
    );
    // Reset context-usage tracking for the loaded conversation. Prefer a
    // persisted tokensUsed value. When history has none (the request was
    // rejected before a usage report), estimate from the visible transcript
    // so the header meter is not stuck at 0%.
    lastUsage.value = null;
    const latestWithTokens = [...messages.value]
      .reverse()
      .find(
        (m) =>
          m.role === "assistant" &&
          typeof m.tokensUsed === "number" &&
          m.tokensUsed > 0
      );
    const persistedTokens =
      typeof latestWithTokens?.tokensUsed === "number"
        ? latestWithTokens.tokensUsed
        : 0;
    streamingEstimatedTokens.value =
      persistedTokens > 0
        ? persistedTokens
        : estimateVisibleContextTokens(messages.value);
    if (latestWithTokens?.model) {
      activeModel.value = latestWithTokens.model;
    }
    // Load plan state for this conversation.
    try {
      const nextPlanState = await getChatV2PlanState(conversationId);
      if (activeConversationId.value !== conversationId) return;
      applyPlanState(nextPlanState);
      void refreshActiveGoal();
      // T13 (PRD FR-13, AC-16/25/27/32): restore the task badge from the latest
      // stored execution row after history loads so reload/restart shows the
      // real terminal outcome or in-flight state. The guard above already
      // pinned the active conversation; restoreActiveTaskExecution re-checks it.
      void restoreActiveTaskExecution();
      void refreshScheduledLoopStatus();
      if (planState.value?.pendingQuestion) {
        pendingQuestion.value = planState.value.pendingQuestion;
      } else {
        pendingQuestion.value = null;
      }
      // If the plan has content, decide where to render it:
      //  - awaiting_approval → pin at the bottom so the user can act on it
      //  - any other status → render inline as part of the history
      pendingPlanApproval.value = null;
      if (planState.value?.latestVersion) {
        if (planState.value.status === "awaiting_approval") {
          pendingPlanApproval.value = planState.value;
        } else {
          upsertPlanMessage(planState.value);
        }
      }
    } catch {
      applyPlanState(null);
      mode.value = "chat";
      pendingQuestion.value = null;
      pendingPlanApproval.value = null;
    }
    // Load tool approval mode for this conversation
    void loadToolApprovalMode(conversationId);
    // Scroll to the latest message after history loads. Use the force variant
    // because the child component's pinnedToBottom flag may be stale from a
    // previous conversation where the user scrolled up.
    await messagesListRef.value?.scrollToBottomForce();
  } catch (err) {
    if (activeConversationId.value !== conversationId) return;
    streamError.value = err instanceof Error ? err.message : String(err);
  }
};

/**
 * Insert tool rows that were saved but never arrived as live chunks.
 * A full history reload is not safe here: it also resets plan approval,
 * reasoning, and the task badge from whatever the history response contains.
 */
const reconcileMissedToolMessages = async (
  conversationId: string,
  messageList: MessageListController,
  assistantMessageId: string
): Promise<void> => {
  try {
    const resp = await getChatV2History(conversationId);
    if (activeConversationId.value !== conversationId) return;
    if (activeSuccessorTurns.value.has(conversationId)) return;
    const runtime = conversationRuntime.value.get(conversationId);
    if (runtime?.isStreaming) return;

    const current = messageList.get();
    const missing = (resp?.messages ?? [])
      .filter((message) => {
        if (
          message.messageType !== MessageType.TOOL_CALL &&
          message.messageType !== MessageType.TOOL_RESULT
        ) {
          return false;
        }
        const toolCallId = message.metadata?.toolCallId;
        return !current.some((live) => {
          if (live.id === message.id) return true;
          return (
            typeof toolCallId === "string" &&
            toolCallId.length > 0 &&
            live.messageType === message.messageType &&
            live.metadata?.toolCallId === toolCallId
          );
        });
      })
      .map((message) =>
        ensureToolOutputMetadata(ensureArtifactMetadata(message))
      );
    if (missing.length === 0) return;
    if (activeConversationId.value !== conversationId) return;
    if (conversationRuntime.value.get(conversationId)?.isStreaming) return;

    const next = [...messageList.get()];
    const assistantIndex = next.findIndex(
      (message) => message.id === assistantMessageId
    );
    const insertAt = assistantIndex === -1 ? next.length : assistantIndex;
    next.splice(insertAt, 0, ...missing);
    messageList.set(next);
  } catch {
    // A failed history read must leave the live transcript in place.
  }
};

const onNewConversation = (): void => {
  activeConversationId.value = null;
  messages.value = [];
  authoritativeRuntimeStatus.value = "idle";
  resetActiveRuntimeFields();
  resetScheduledLoopViewState();
  applyPlanState(null);
  mode.value = "chat";
  pendingQuestion.value = null;
  pendingPlanApproval.value = null;
  // Reset context-usage tracking for the new conversation.
  lastUsage.value = null;
  streamingEstimatedTokens.value = 0;
  activeModel.value = undefined;
  toolApprovalMode.value = "ask_for_approval";
  // Refresh the model list so newly-added server-side models appear in the
  // selector without an app restart. Non-blocking and preserves the user's
  // chosen model (loadModelContextWindows only re-resolves when undefined).
  void loadModelContextWindows();
};

const onClearMessages = (): void => {
  onNewConversation();
};

async function clearCurrentConversation(): Promise<void> {
  const conversationId = activeConversationId.value;
  if (conversationId) {
    // FR-14: a conversation with an active scheduled loop must confirm the
    // schedule will also be stopped before its history is cleared.
    const loop = activeScheduledLoop.value;
    if (
      loop &&
      loop.conversationId === conversationId &&
      loop.status !== "stopped" &&
      loop.status !== "expired"
    ) {
      const confirmMsg =
        t("aiChatV2.scheduledLoop.clearConfirm") ||
        "This conversation has an active scheduled loop. Clearing will also stop the loop. Continue?";
      if (!window.confirm(confirmMsg)) return;
      try {
        await controlScheduledLoop(conversationId, "stop");
        await refreshScheduledLoopStatus();
      } catch {
        /* proceed with clear best-effort */
      }
    }
    try {
      await clearChatV2Conversation(conversationId);
      clearConversationRuntimeState(conversationId);
      setGeneratedImageDraft(conversationId, []);
      const next = new Map(fileOps.value);
      next.delete(conversationId);
      fileOps.value = next;
    } catch (err) {
      streamError.value = err instanceof Error ? err.message : String(err);
      return;
    }
  }
  onNewConversation();
}

const onSelectConversation = (conversationId: string): void => {
  stopSpeechPlayback();
  // Release only the active-view fields — do NOT clear stream listeners. Each
  // conversation owns its own listener now; a backgrounded streaming turn must
  // keep its listener so its chunks keep updating conversationRuntime[conv]
  // for switch-back. (Full listener teardown happens only on unmount.)
  resetActiveRuntimeFields();
  activeConversationId.value = conversationId;
  authoritativeRuntimeStatus.value =
    conversations.value.find(
      (conversation) => conversation.conversationId === conversationId
    )?.runtimeStatus ?? "idle";
  const runtime = conversationRuntime.value.get(conversationId);
  if (runtime) {
    applyRuntimeFieldsToActive(runtime, { applyMessages: true });
  } else {
    messages.value = [];
    resetActiveRuntimeFields();
  }
  showConversationsDialog.value = false;
  void loadHistory(conversationId);
  scheduleRuntimeStatusPoll();
};

const detachActiveStreamView = (): void => {
  clearChatV2StreamListeners();
  resetActiveRuntimeFields();
};

const onStop = (): void => {
  stopSpeechPlayback();
  // Cancel in-flight STT/TTS worker work so the shared worker stops
  // synthesizing for a response the user has abandoned (TODO P0-5).
  void cancelVoiceJob();
  const conversationId = activeConversationId.value;
  // Stop ONLY the active conversation's turn — background conversations keep
  // streaming. Detach this conversation's listener and resolve its pending
  // stream promise so the awaited streamChatV2Message call in onSend unblocks.
  stopChatV2Stream(conversationId ?? undefined);
  if (conversationId) {
    detachChatV2ConversationStreamListeners(conversationId, true);
    markActiveConversationRuntimeStopped();
    setAuthoritativeRuntimeStatus(conversationId, "idle");
    stoppedPendingToolConversationIds.value = new Set([
      ...stoppedPendingToolConversationIds.value,
      conversationId,
    ]);
  } else {
    clearChatV2StreamListeners();
  }
};

const resolveToolIdForPermissionMessage = (
  message: ChatV2MessageView
): string | undefined => {
  const direct = message.metadata?.toolCallId;
  if (typeof direct === "string" && direct.length > 0) {
    return direct;
  }
  const toolName = message.metadata?.toolName;
  if (!toolName) {
    return undefined;
  }
  const idx = messages.value.findIndex((m) => m.id === message.id);
  for (let i = idx - 1; i >= 0; i -= 1) {
    const candidate = messages.value[i];
    if (
      candidate.messageType === MessageType.TOOL_CALL &&
      candidate.metadata?.toolName === toolName &&
      candidate.metadata?.toolCallId
    ) {
      return candidate.metadata.toolCallId;
    }
  }
  return undefined;
};

const upsertToolProgress = (
  chunk: ChatV2StreamChunk,
  conversationId: string,
  list: MessageListController = activeMessageListController
): void => {
  if (!chunk.toolCallId) return;
  const currentMessages = list.get();
  const idx = currentMessages.findIndex(
    (m) =>
      m.messageType === MessageType.TOOL_CALL &&
      m.metadata?.toolCallId === chunk.toolCallId
  );
  if (idx === -1) {
    return;
  }
  const existing = currentMessages[idx];
  const nextProgress: {
    phase?: "queued" | "running" | "fetching" | "extracting" | "finalizing";
    message?: string;
    progress: number | null;
    partialCount: number | null;
    expectedCount: number | null;
    updatedAt: number;
  } = {
    phase: chunk.phase,
    message: chunk.progressMessage,
    progress:
      typeof chunk.progressFraction === "number" ? chunk.progressFraction : null,
    partialCount: chunk.partialCount ?? null,
    expectedCount: chunk.expectedCount ?? null,
    updatedAt: chunk.progressTimestamp ?? Date.now(),
  };
  const updatedMessage: ChatV2MessageView = {
    ...existing,
    metadata: {
      ...existing.metadata,
      toolProgress: nextProgress,
    } as ChatV2MessageMetadata,
  };
  list.set([
    ...currentMessages.slice(0, idx),
    updatedMessage,
    ...currentMessages.slice(idx + 1),
  ]);
};

const upsertToolResultMessage = (
  chunk: ChatV2StreamChunk,
  conversationId: string,
  insertBeforeAssistantId?: string,
  list: MessageListController = activeMessageListController
): void => {
  const initialMessages = list.get();
  const completedToolCallId =
    chunk.toolCallId ?? chunk.replacesPermissionPromptForToolId;
  const currentMessages = clearToolProgressForToolResult(
    initialMessages,
    completedToolCallId
  );
  const toolProgressCleared = currentMessages !== initialMessages;
  const toolResult = chunk.toolResult ?? {};
  if (
    chunk.toolCallId &&
    toolResult.needsPermissionPrompt !== true &&
    permissionResumeInFlightToolIds.value.has(chunk.toolCallId)
  ) {
    setPermissionResumeInFlight(chunk.toolCallId, false);
  }
  const content =
    typeof chunk.fullContent === "string" && chunk.fullContent.trim().length > 0
      ? chunk.fullContent
      : JSON.stringify(toolResult, null, 2);
  const pluginArtifactsMetadata = extractPluginArtifacts(toolResult);
  const existingIdx = chunk.replacesPermissionPromptForToolId
    ? currentMessages.findIndex(
        (message) =>
          message.messageType === MessageType.TOOL_RESULT &&
          message.metadata?.toolCallId ===
            chunk.replacesPermissionPromptForToolId
      )
    : -1;

  const metadata = {
    source: "chat-v2" as const,
    toolCallId: completedToolCallId,
    toolName: chunk.toolName,
    toolResult,
    toolResultStatus:
      toolResult.success === false ? ("error" as const) : ("success" as const),
    toolResultSummary:
      typeof toolResult.summary === "string" ? toolResult.summary : undefined,
    success: toolResult.success !== false,
    executionTimeMs:
      typeof toolResult.executionTimeMs === "number"
        ? toolResult.executionTimeMs
        : undefined,
    summary:
      typeof toolResult.summary === "string" ? toolResult.summary : undefined,
    error: typeof toolResult.error === "string" ? toolResult.error : undefined,
    artifact: extractArtifactMetadata(toolResult),
    // Preserved-output descriptors (recoverable large tool results): the
    // capture pipeline spreads these into the live `tool_result` payload via
    // `toolResultReceiptUiMetadata`, so extract them to the metadata top level
    // on the same boundary as `artifact`. Without this the receipt card never
    // renders during a live stream — the descriptors are present but nested
    // under `metadata.toolResult`, where `preservedOutput` does not read.
    ...(extractToolOutputDescriptors(toolResult) ?? {}),
    // Host-registered plugin result artifacts (design §13.4): same live
    // boundary — the host attaches validated `pa_…` descriptors to the tool
    // payload, so lift them to the top-level slot the result-file card reads.
    ...(pluginArtifactsMetadata ? { pluginArtifacts: pluginArtifactsMetadata } : {}),
  };

  if (existingIdx !== -1) {
    const updatedMessages = [...currentMessages];
    updatedMessages[existingIdx] = {
      ...updatedMessages[existingIdx],
      content,
      metadata: {
        ...updatedMessages[existingIdx].metadata,
        ...metadata,
      },
    };
    list.set(updatedMessages);
    return;
  }

  if (
    completedToolCallId &&
    currentMessages.some(
      (message) =>
        message.messageType === MessageType.TOOL_RESULT &&
        message.metadata?.toolCallId === completedToolCallId
    )
  ) {
    if (toolProgressCleared) {
      list.set(currentMessages);
    }
    return;
  }

  const toolResultMsg: ChatV2MessageView = {
    id: `tool-result-${chunk.toolCallId || Date.now()}`,
    conversationId,
    role: "assistant",
    content,
    timestamp: new Date().toISOString(),
    messageType: MessageType.TOOL_RESULT,
    metadata,
  };
  // Insert before the assistant placeholder so tool results always
  // appear before the assistant's text response.
  if (insertBeforeAssistantId) {
    const aIdx = currentMessages.findIndex(
      (m) => m.id === insertBeforeAssistantId
    );
    if (aIdx !== -1) {
      list.set([
        ...currentMessages.slice(0, aIdx),
        toolResultMsg,
        ...currentMessages.slice(aIdx),
      ]);
      return;
    }
  }
  list.set([...currentMessages, toolResultMsg]);
};

const handleSkillPermissionGrant = async (
  message: ChatV2MessageView,
): Promise<void> => {
  const toolId = resolveToolIdForPermissionMessage(message);
  if (!toolId) {
    const errMsg =
      t("aiChatV2.permission_resume_no_tool_id") ||
      "Missing tool call information; cannot continue execution.";
    markConversationRuntimeStopped(message.conversationId, errMsg);
    return;
  }

  if (permissionResumeInFlightToolIds.value.has(toolId)) {
    return;
  }

  setPermissionResumeInFlight(toolId, true);
  messages.value = markPermissionPromptExecuting(messages.value, message.id);

  try {
    const raw = await windowInvoke(AI_CHAT_V2_RESUME_TOOL_AFTER_PERMISSION, {
      toolId,
      conversationId: message.conversationId || activeConversationId.value,
    });
    const res = raw as { ok: boolean; error?: string } | null;
    if (!res?.ok) {
      const errMsg =
        res?.error ||
        t("aiChatV2.permission_resume_failed") ||
        "Could not continue the tool after permission was granted.";
      const idx = messages.value.findIndex((m) => m.id === message.id);
      if (idx !== -1) {
        messages.value[idx] = {
          ...messages.value[idx],
          content: errMsg,
          metadata: {
            ...messages.value[idx].metadata,
            source: "chat-v2",
            toolResult: { error: errMsg, success: false },
            success: false,
            error: errMsg,
          },
        };
      }
      markConversationRuntimeStopped(message.conversationId, errMsg);
      setPermissionResumeInFlight(toolId, false);
    }
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    markConversationRuntimeStopped(message.conversationId, errMsg);
    setPermissionResumeInFlight(toolId, false);
  }
};

const handlePinnedPermissionGrant = (): void => {
  const message = pinnedPermissionPrompt.value;
  if (!message) return;
  void handleSkillPermissionGrant(message);
};

const handleSkillPermissionDeny = async (
  message: ChatV2MessageView
): Promise<void> => {
  const idx = messages.value.findIndex((m) => m.id === message.id);
  const deniedMessage =
    t("aiChatV2.permission_denied") ||
    "Permission denied. The tool will not be executed.";
  if (idx !== -1) {
    messages.value[idx] = {
      ...messages.value[idx],
      content: deniedMessage,
      metadata: {
        ...messages.value[idx].metadata,
        source: "chat-v2",
        toolResult: undefined,
        success: false,
      },
    };
  }
  const targetConversationId = message.conversationId || undefined;
  const toolId = resolveToolIdForPermissionMessage(message);
  if (toolId) {
    try {
      const result = await denyChatV2ToolPermission(
        toolId,
        targetConversationId
      );
      if (result.handled) {
        // Scheduled engine owned the paused turn — it synthesized a denied
        // tool_result and the run continues. Do NOT stop the stream; the
        // terminal event resolves the card.
        return;
      }
    } catch {
      // IPC denied (e.g. AI gate) — fall through to interactive stop below.
    }
  }
  // Interactive path (no scheduled engine, or IPC failed): stop the stream.
  stopChatV2Stream(targetConversationId);
  if (message.conversationId) {
    detachChatV2ConversationStreamListeners(message.conversationId, true);
  } else {
    clearChatV2StreamListeners();
  }
  markConversationRuntimeStopped(message.conversationId);
};

const handlePinnedPermissionDeny = (): void => {
  const message = pinnedPermissionPrompt.value;
  if (!message) return;
  void handleSkillPermissionDeny(message);
};

// ---------------------------------------------------------------------------
// Plan Mode handlers
// ---------------------------------------------------------------------------

const isSubmitPlanToolMessage = (message: ChatV2MessageView): boolean =>
  message.metadata?.toolName === "SubmitPlanForApproval";

const readPlanToolResultVersion = (
  message: ChatV2MessageView
): { planId?: string; version?: number } | null => {
  if (message.messageType !== MessageType.TOOL_RESULT) return null;
  const result = message.metadata?.toolResult;
  if (result) {
    return {
      planId: typeof result.planId === "string" ? result.planId : undefined,
      version: typeof result.version === "number" ? result.version : undefined,
    };
  }
  try {
    const parsed = JSON.parse(message.content) as Record<string, unknown>;
    return {
      planId: typeof parsed.planId === "string" ? parsed.planId : undefined,
      version: typeof parsed.version === "number" ? parsed.version : undefined,
    };
  } catch {
    return null;
  }
};

const findPlanMessageInsertionIndex = (
  state: AIChatPlanStateView,
  existingPlanIndex: number,
  list: MessageListController = activeMessageListController
): number => {
  const currentMessages = list.get();
  let fallbackIndex = -1;
  for (let i = currentMessages.length - 1; i >= 0; i -= 1) {
    if (i === existingPlanIndex) continue;
    const message = currentMessages[i];
    if (!isSubmitPlanToolMessage(message)) continue;
    fallbackIndex = i + 1;
    const versionInfo = readPlanToolResultVersion(message);
    if (
      versionInfo?.planId === state.planId &&
      versionInfo.version === state.currentVersion
    ) {
      return i + 1;
    }
  }
  if (fallbackIndex !== -1) return fallbackIndex;

  const planCreatedAt = state.latestVersion
    ? Date.parse(state.latestVersion.createdAt)
    : NaN;
  if (!Number.isNaN(planCreatedAt)) {
    const chronologicalIndex = currentMessages.findIndex((message, index) => {
      if (index === existingPlanIndex) return false;
      const messageTime = Date.parse(message.timestamp);
      return !Number.isNaN(messageTime) && messageTime > planCreatedAt;
    });
    if (chronologicalIndex !== -1) return chronologicalIndex;
  }

  return currentMessages.length;
};

/**
 * Insert or update the inline plan-approval message row so the card appears
 * in the conversation flow (not pinned at the bottom). After approval/reject
 * the row stays in place; later messages render below it.
 */
const upsertPlanMessage = (
  state: AIChatPlanStateView,
  list: MessageListController = activeMessageListController
): void => {
  const currentMessages = list.get();
  const planMsgId = `plan-${state.planId}`;
  const existingIdx = currentMessages.findIndex((m) => m.id === planMsgId);
  const insertIdx = findPlanMessageInsertionIndex(state, existingIdx, list);
  const metadata = {
    source: "chat-v2" as const,
    planEventType: "plan_submitted" as const,
    planId: state.planId,
    planStateView: state,
  };
  const planMessage: ChatV2MessageView = {
    id: planMsgId,
    conversationId: state.conversationId,
    role: "assistant",
    content: "",
    timestamp: state.latestVersion?.createdAt ?? new Date().toISOString(),
    messageType: "message" as MessageType,
    metadata,
  };
  if (existingIdx !== -1) {
    const existingMessage = currentMessages[existingIdx];
    planMessage.timestamp = currentMessages[existingIdx].timestamp;
    planMessage.metadata = {
      ...existingMessage.metadata,
      ...metadata,
    };
    const withoutExisting = currentMessages.filter((m) => m.id !== planMsgId);
    const adjustedInsertIdx =
      existingIdx < insertIdx ? insertIdx - 1 : insertIdx;
    const targetIdx = Math.min(adjustedInsertIdx, withoutExisting.length);
    list.set([
      ...withoutExisting.slice(0, targetIdx),
      planMessage,
      ...withoutExisting.slice(targetIdx),
    ]);
    return;
  }
  list.set([
    ...currentMessages.slice(0, insertIdx),
    planMessage,
    ...currentMessages.slice(insertIdx),
  ]);
};

const handleQuestionAnswered = async (
  questionId: string,
  answers: AskUserQuestionAnswer[]
): Promise<void> => {
  if (!activeConversationId.value) return;
  // Clear any previous error so a retry isn't pre-emptively flagged.
  streamError.value = null;
  try {
    await answerChatV2Question(activeConversationId.value, questionId, answers);
    pendingQuestion.value = null;
    // Refresh plan state to reflect the updated status.
    applyPlanState(await getChatV2PlanState(activeConversationId.value));
  } catch (err) {
    streamError.value = err instanceof Error ? err.message : String(err);
    // Un-lock the card so the user can correct and resubmit instead of being
    // stuck with a frozen UI until reload (their in-progress draft is kept).
    questionCardRef.value?.resetSubmitted();
  }
};

const handleApprovePlan = async (): Promise<void> => {
  if (!planState.value || !activeConversationId.value) return;
  if (chatIsRunning.value) return;
  try {
    const updated = await approveChatV2Plan(
      activeConversationId.value,
      planState.value.planId,
      planState.value.currentVersion
    );
    if (!updated) {
      // Approval did not take effect (no updated state came back). Do NOT
      // send the "begin executing" message — the model would start executing
      // a plan that was never approved. Surface the failure so the user can
      // retry from the still-pinned card.
      streamError.value =
        t("aiChatV2Plan.approve_failed") ||
        "Plan approval did not complete. Please try again.";
      return;
    }
    applyPlanState(updated);
    // Move the card out of the pinned panel into the message flow.
    pendingPlanApproval.value = null;
    upsertPlanMessage(updated);

    // After approval, kick off a new AI round so the assistant begins
    // executing the plan. applyPlanState above flipped the mode back to
    // "chat" (approval ends plan mode), so this round runs with the normal
    // chat system prompt and the full toolset. This also drives the typing
    // indicator (isStreaming + !receivedFirstResponse).
    const continueText =
      t("aiChatV2Plan.approved_continue_message") ||
      "Plan approved. Please begin executing the plan now.";
    await onSend(continueText);
  } catch (err) {
    streamError.value = err instanceof Error ? err.message : String(err);
  }
};

const handleRejectPlan = async (feedback: string): Promise<void> => {
  if (!planState.value || !activeConversationId.value) return;
  if (chatIsRunning.value) return;
  try {
    const updated = await rejectChatV2Plan(
      activeConversationId.value,
      planState.value.planId,
      planState.value.currentVersion,
      feedback
    );
    if (!updated) {
      // Rejection did not take effect. Do not send the revise message —
      // the plan status is unchanged and the model must not be told the
      // user rejected it. The card stays pinned for a retry.
      streamError.value =
        t("aiChatV2Plan.reject_failed") ||
        "Plan rejection did not complete. Please try again.";
      return;
    }
    applyPlanState(updated);
    // Move the card out of the pinned panel into the message flow.
    pendingPlanApproval.value = null;
    upsertPlanMessage(updated);

    // After rejection, send the feedback to the LLM so it can revise
    // the plan or respond accordingly.
    const prefix =
      t("aiChatV2Plan.rejected_continue_message") ||
      "Plan rejected. Please revise the plan based on the following feedback and resubmit for approval.";
    const continueText = feedback
      ? `${prefix}\n\nFeedback: ${feedback}`
      : prefix;
    await onSend(continueText);
  } catch (err) {
    streamError.value = err instanceof Error ? err.message : String(err);
  }
};

const handleRequestPlanChanges = async (feedback: string): Promise<void> => {
  if (!planState.value || !activeConversationId.value) return;
  if (chatIsRunning.value) return;
  try {
    const updated = await requestChatV2PlanChanges(
      activeConversationId.value,
      planState.value.planId,
      planState.value.currentVersion,
      feedback
    );
    if (!updated) {
      // The change request did not take effect. Do not send the update
      // message — the plan status is unchanged and the model must not be
      // told the user requested changes. The card stays pinned for a retry.
      streamError.value =
        t("aiChatV2Plan.changes_request_failed") ||
        "Requesting plan changes did not complete. Please try again.";
      return;
    }
    applyPlanState(updated);
    // Move the card out of the pinned panel into the message flow.
    pendingPlanApproval.value = null;
    upsertPlanMessage(updated);

    // After requesting changes, send the feedback to the LLM so it can
    // update the plan accordingly.
    const prefix =
      t("aiChatV2Plan.changes_requested_continue_message") ||
      "Plan changes requested. Please update the plan based on the following feedback and resubmit for approval.";
    const continueText = feedback
      ? `${prefix}\n\nFeedback: ${feedback}`
      : prefix;
    await onSend(continueText);
  } catch (err) {
    streamError.value = err instanceof Error ? err.message : String(err);
  }
};

/**
 * Manual compact entry point (design §13.1 start/status/progress). Starts a
 * bounded run and returns IMMEDIATELY — the batch continues in the main
 * process while the badge follows progress events + status, so navigating
 * away mid-batch loses nothing. Resume/retry is just another start call.
 * Completion surfaces via `handleCompactionProgress` (notice + badge).
 */
const handleCompactStart = async (): Promise<void> => {
  if (
    !activeConversationId.value ||
    chatIsRunning.value ||
    isCompacting.value
  ) {
    return;
  }
  isCompacting.value = true;
  streamError.value = null;
  try {
    const ack = await startCompaction(
      activeConversationId.value,
      resolveModelForRequest()
    );
    if (!ack.started) {
      streamError.value =
        t("aiChatCompaction.compaction_start_failed") ||
        "Compaction failed to start.";
    }
    void refreshCompactionStatus();
  } catch (err) {
    streamError.value = err instanceof Error ? err.message : String(err);
  } finally {
    isCompacting.value = false;
  }
};

function showGeneratedImageError(message: string): void {
  generatedImageNotice.value = message;
}

/**
 * Resolve the generated-image references for an outgoing turn.
 *
 * Returns the effective reference list (empty = plain text send), or null
 * when the send must abort because a dialog is now waiting on the user
 * (ambiguity chooser / batch confirmation) or a guard tripped (fusion /
 * reference limit toast).
 */
function runGeneratedImagePreflight(
  text: string,
  files: File[],
  options?: {
    isExpandedPrompt?: boolean;
    fromVoice?: boolean;
    pastedContents?: Record<string, string>;
    onAccepted?: () => void;
    /** Internal: user-confirmed batch reference set (trusted resend). */
    confirmedBatchReferences?: ChatV2GeneratedImageReference[];
  },
  bypassInference = false
): ChatV2GeneratedImageReference[] | null {
  // Trusted resend channel: the user just approved this exact reference set in
  // the batch-confirmation dialog. The confirmed set rides outside
  // generatedImageReferences, so return an empty effective list and skip every
  // guard — otherwise the explicit tray (still holding the selection) would
  // re-trigger the same dialog in a loop.
  if (
    options?.confirmedBatchReferences &&
    options.confirmedBatchReferences.length > 0
  ) {
    return [];
  }
  const explicit = getGeneratedImageDraft(activeConversationId.value);
  let effective: ChatV2GeneratedImageReference[] = [];
  if (explicit.length > 0) {
    effective = [...explicit];
  } else if (!bypassInference) {
    const result = inferGeneratedImageReferences({
      text,
      messages: messages.value,
      explicitSelection: [],
    });
    if (result.kind === "ambiguous") {
      pendingGeneratedImageSend.value = {
        conversationId: draftKeyFor(activeConversationId.value),
        text,
        files,
        options,
      };
      ambiguityCandidates.value = result.candidates.map((candidate) => ({
        reference: candidate.reference,
        fileName: candidate.fileName,
        thumbUrl:
          resolveGeneratedImageViewModel(candidate.reference).thumbUrl ??
          candidate.thumbUrl,
      }));
      showGeneratedImageChooser.value = true;
      // R8 §2: renderer-side image actions count into the workspace
      // action counter (fire-and-forget, labels only).
      void recordWorkspaceActionCount("image", "chooser_open", "ok");
      return null;
    }
    if (
      (result.kind === "resolved" || result.kind === "batch_confirmation") &&
      result.references.length > GENERATED_IMAGE_REFERENCE_LIMIT &&
      isFusionWording(text)
    ) {
      showGeneratedImageError(
        t("aiChatV2.generatedImageRefs.errors.generated_image_fusion_limit") ||
          "Combining images is limited to 3 at a time."
      );
      return null;
    }
    if (result.kind === "batch_confirmation") {
      pendingGeneratedImageSend.value = {
        conversationId: draftKeyFor(activeConversationId.value),
        text,
        files,
        options,
        confirmedReferences: [...result.references],
      };
      showBatchConfirmDialog.value = true;
      return null;
    }
    if (result.kind === "resolved") {
      effective = [...result.references];
    }
  }
  if (effective.length > GENERATED_IMAGE_REFERENCE_LIMIT) {
    if (isFusionWording(text)) {
      showGeneratedImageError(
        t(
          "aiChatV2.generatedImageRefs.errors.generated_image_fusion_limit"
        ) || "Combining images is limited to 3 at a time."
      );
      return null;
    }
    // Explicit multi-selections above three are paid work: ask for batch
    // confirmation instead of hard-blocking. Confirm stages the approved set
    // via the trusted channel; decline keeps the tray untouched.
    pendingGeneratedImageSend.value = {
      conversationId: draftKeyFor(activeConversationId.value),
      text,
      files,
      options,
      confirmedReferences: [...effective],
    };
    showBatchConfirmDialog.value = true;
    return null;
  }
  return effective;
}

const onSend = async (
  text: string,
  files?: File[],
  options?: {
    isExpandedPrompt?: boolean;
    fromVoice?: boolean;
    pastedContents?: Record<string, string>;
    onAccepted?: () => void;
    /** Internal: skip generated-image inference (batch-confirm resend). */
    bypassGeneratedImageInference?: boolean;
    /** Internal: the user-confirmed batch reference set (trusted channel). */
    confirmedBatchReferences?: ChatV2GeneratedImageReference[];
  }
): Promise<void> => {
  // Parse /loop before the stream guard so scheduled-loop staging (approval
  // dialog only — no interactive stream) works while another conversation
  // is still running.
  const loopCmd = parseAiLoopCommand(text);

  // Message-queue PRD §7.1: ORDINARY messages submitted while the active
  // conversation streams are queued durably — the composer stays usable.
  // Command-like inputs (slash/goal/loop) keep their dedicated paths and
  // stay blocked while streaming, exactly as before.
  const isCommandLike =
    loopCmd.type !== "none" || text.trim().startsWith("/");
  if (isCommandLike && chatIsRunning.value) {
    return;
  }
  // R11 (PRD acceptance 36 / §3.4): the composer clears text/files/paste ONLY
  // when this handler reports acceptance — after successful command handling
  // or a DURABLE enqueue. Validation failures (goal objective, skill lookup,
  // loop syntax), attachment preparation errors, image-chooser parking and
  // transport rejections all leave the retryable draft in place.
  streamError.value = null;
  // Drafted history selections are submitted as OPAQUE ARCHIVE REFERENCES ONLY
  // (§13.3) — never the passage text. The backend re-resolves each reference
  // against the current epoch/revision and the final budget. The draft is kept
  // until the `start` event reports which references were accepted, so a
  // rejected/unchanged selection is never silently dropped.
  const pendingSelectionIds = selectedContextItems.value.map((item) => item.sourceId);
  // Stable submission identity (§13.3): reuse the pending ID across transport
  // retries so the backend reuses the same user-turn metadata instead of
  // duplicating the message. Resolved (cleared) on `start` acceptance below.
  if (!pendingSubmissionId.value) {
    pendingSubmissionId.value = crypto.randomUUID();
  }
  const submissionId = pendingSubmissionId.value;

  attachmentError.value = null;
  // Record whether this user message originated from voice input so the
  // `after_voice_input` TTS policy speaks only the reply to a voice send
  // (PRD §7.5 / TODO P0-2). Reset for every send — typed/programmatic sends
  // pass no `fromVoice`, which correctly clears the flag. The composable
  // clears any stale playback error when arming the new session.
  beginAssistantResponse(options?.fromVoice === true);

  // /goal and /loop need stateful handling before the generic slash dispatcher.
  // The unified /loop parser classifies goal-loop vs scheduled-loop vs control.
  if (loopCmd.type === "goal_loop") {
    if (await runLoopCommand(loopCmd.maxIterations)) {
      options?.onAccepted?.();
    }
    return;
  }
  if (loopCmd.type === "scheduled_loop") {
    // Stage the parsed loop and ask the user to approve any read-only tools
    // before persisting (FR-16). Unattended execution cannot prompt at run
    // time, so approval happens once, up front. R11 + R11-1: staging is NOT
    // acceptance — the draft survives until the approval persists the loop
    // (a cancelled dialog must leave the command retryable), and the stashed
    // acceptance fires exactly once on durable creation.
    pendingScheduledLoop.value = { action: loopCmd, rawCommand: text };
    stagedScheduledLoopAccept = options?.onAccepted ?? null;
    showScheduledLoopApproval.value = true;
    return;
  }
  if (loopCmd.type === "scheduled_loop_control") {
    if (loopCmd.operation === "status") {
      await refreshScheduledLoopStatus();
      options?.onAccepted?.();
    } else if (await runScheduledLoopControl(loopCmd.operation)) {
      options?.onAccepted?.();
    }
    return;
  }
  if (loopCmd.type === "invalid_loop") {
    streamError.value = scheduledLoopErrorMessage(loopCmd.code);
    return;
  }

  const cmd = parseAiGoalCommand(text);
  let modelMessage = text;
  let requestMode: ChatV2Mode = mode.value;
  if (cmd.type === "loop") {
    if (await runLoopCommand(cmd.count)) {
      options?.onAccepted?.();
    }
    return;
  }
  // `/skill <name> [task]` — explicit prompt-skill invocation (PRD §9.5):
  // resolves through the SAME invocation service as use_skill, then sends
  // the remaining task text; the invoked instructions attach as hidden
  // context for the streamed turn.
  const skillCmd = parseSkillSlashCommand(text);
  if (skillCmd.type === "skill_invoke") {
    const skillConversationId = ensureWorkspaceConversationId();
    const ack = await invokePromptSkill({
      conversationId: skillConversationId,
      skill: skillCmd.name,
      ...(skillCmd.taskText ? { arguments: skillCmd.taskText } : {}),
    });
    if (!ack) {
      streamError.value =
        t("aiChatV2.skillSlash.notFound", { name: skillCmd.name }) ||
        `No installed prompt skill matches '${skillCmd.name}'.`;
      return;
    }
    modelMessage =
      skillCmd.taskText || SKILL_SLASH_DEFAULT_TASK;
  }
  if (cmd.type === "goal") {
    if (!cmd.objective) {
      streamError.value =
        t("aiChatV2.goalLoop.objectiveRequired") ||
        "Please provide a goal objective. Usage: /goal <objective>";
      return;
    }
    // Bind the goal to the same conversation the plan prompt will stream
    // against. ensureWorkspaceConversationId() creates the v2- id (and
    // resets chat state) on a fresh chat, instead of passing "" and
    // orphaning the goal from the streamed turn below.
    // Declared outside try so the catch path can still append a local exchange.
    const goalConversationId = ensureWorkspaceConversationId();
    try {
      // /goal is create-or-replace. Always pass replace so a retry after a
      // failed stream (e.g. "AI server is busy") does not hit the module's
      // "active goal already exists" guard from the leftover draft.
      const created = await createGoal({
        conversationId: goalConversationId,
        objective: cmd.objective,
        replace: true,
      });
      if (!created) {
        const message =
          t("aiChatV2.goalLoop.createFailed") || "Could not create the goal.";
        appendLocalCommandExchange(goalConversationId, text, message);
        streamError.value = message;
        return;
      }
      void refreshActiveGoal();
      // Keep the typed "/goal …" visible; send the plan prompt to the model
      // in Plan Mode (display/model content split).
      modelMessage = created.planPrompt;
      requestMode = "plan";
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t("aiChatV2.goalLoop.createFailed") || "Could not create the goal.";
      appendLocalCommandExchange(goalConversationId, text, message);
      streamError.value = message;
      return;
    }
  }

  if (activeConversationId.value) {
    const nextStopped = new Set(stoppedPendingToolConversationIds.value);
    nextStopped.delete(activeConversationId.value);
    stoppedPendingToolConversationIds.value = nextStopped;
  }

  // Manual user input that starts with `/` is intercepted as a slash command.
  // An EXPANDED prompt (from handleSlashCommandSubmission) must bypass this —
  // even if its body happens to start with `/`, it is chat content to stream,
  // not a second slash command to re-dispatch (TODO #3).
  // Goal and loop commands are already handled above (cmd.type !== "none"):
  // they must NOT fall through to the generic dispatcher, which returns
  // show_result usage text for /goal and /loop and would swallow the goal's
  // Plan Mode prompt before it streams.
  if (
    !options?.isExpandedPrompt &&
    (!files || files.length === 0) &&
    cmd.type === "none" &&
    text.trim().startsWith("/")
  ) {
    const outcome = await handleSlashCommandSubmission(
      text.trim(),
      options?.pastedContents,
      options?.onAccepted
    );
    // R11: handled commands accept; expansions accept inside their own send;
    // failures retain the draft; unhandled falls through to the ordinary
    // send, which accepts at durable enqueue below.
    if (outcome !== "unhandled") {
      if (outcome === "handled") {
        options?.onAccepted?.();
      }
      return;
    }
  }

  // Process attachments if present
  let uploadedFiles: ChatV2UploadedAttachment[] | undefined;
  let attachmentMetadata: ChatV2AttachmentMetadata[] | undefined;
  if (files && files.length > 0) {
    isPreparingAttachments.value = true;
    try {
      uploadedFiles = await buildUploadedAttachments(files);
      attachmentMetadata = uploadedFiles.map((f) => ({
        fileName: f.fileName,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        kind: f.kind,
        processingMode: f.kind === "image" ? "image_url" : "staged_markdown",
        // Carry the downscaled preview so the user's own bubble can render
        // the image they just sent (matches what the model receives).
        previewDataUrl:
          f.kind === "image"
            ? `data:${f.mimeType};base64,${f.contentBase64}`
            : undefined,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      attachmentError.value = msg;
      isPreparingAttachments.value = false;
      return;
    }
    isPreparingAttachments.value = false;
  }

  // Generated-image preflight: resolve which images this turn references.
  // Explicit tray selections win; otherwise deterministic inference runs over
  // the visible conversation. Ambiguous matches open the chooser dialog and
  // over-limit batches ask for confirmation — both abort this send (the user's
  // selection is preserved) until resolved.
  const effectiveGeneratedImageRefs = runGeneratedImagePreflight(
    text,
    files ?? [],
    options,
    options?.bypassGeneratedImageInference === true
  );
  if (effectiveGeneratedImageRefs === null) return;

  if (
    effectiveGeneratedImageRefs.length > 0 &&
    modelMessage.trim().length === 0
  ) {
    modelMessage = GENERATED_IMAGE_FALLBACK_PROMPT;
  }

  // Resolve text: if only images with no text, use default prompt
  let displayText = text || defaultPromptForAttachments(files ?? []);
  if (
    effectiveGeneratedImageRefs.length > 0 &&
    displayText.trim().length === 0
  ) {
    displayText = GENERATED_IMAGE_FALLBACK_PROMPT;
  }
  const streamConversationId = ensureWorkspaceConversationId();
  const sentDraftKey = draftKeyFor(streamConversationId);
  // A brand-new chat just received its real id: move any pending draft entry
  // so the tray keeps showing the selection under the new key.
  if (
    sentDraftKey !== DRAFT_KEY_PENDING &&
    generatedImageDrafts.value.has(DRAFT_KEY_PENDING)
  ) {
    const pendingEntry = generatedImageDrafts.value.get(DRAFT_KEY_PENDING);
    if (
      pendingEntry &&
      !generatedImageDrafts.value.has(sentDraftKey) &&
      activeConversationId.value === streamConversationId
    ) {
      setGeneratedImageDraft(sentDraftKey, [...pendingEntry.references]);
      setGeneratedImageDraft(DRAFT_KEY_PENDING, []);
    }
  }
  const isCurrentStreamView = (): boolean =>
    activeConversationId.value === streamConversationId;
  const isCurrentStreamChunk = (chunk: ChatV2StreamChunk): boolean =>
    (!chunk.conversationId || chunk.conversationId === streamConversationId);

  const nowIso = new Date().toISOString();
  const optimisticPastedBlocks = pastedBlocksFromSend(
    displayText,
    options?.pastedContents
  );
  const tempUserMetadata: ChatV2MessageMetadata | undefined =
    attachmentMetadata || optimisticPastedBlocks
      ? {
          source: "chat-v2",
          ...(attachmentMetadata
            ? { attachments: attachmentMetadata }
            : {}),
          ...(optimisticPastedBlocks
            ? { pastedBlocks: optimisticPastedBlocks }
            : {}),
        }
      : undefined;
  const tempUser: ChatV2MessageView = {
    id: `temp-user-${Date.now()}`,
    conversationId: streamConversationId,
    role: "user",
    content: displayText,
    timestamp: nowIso,
    messageType: "message" as MessageType,
    metadata: tempUserMetadata,
  };
  let streamMessages = [...messages.value, tempUser];
  const streamMessageListController: MessageListController = {
    get: (): ChatV2MessageView[] => streamMessages,
    set: (nextMessages: ChatV2MessageView[]): void => {
      streamMessages = nextMessages;
      patchConversationRuntimeState(streamConversationId, {
        messages: nextMessages,
      });
    },
  };
  streamMessageListController.set(streamMessages);

  const assistantId = `temp-assistant-${Date.now()}`;
  const assistant: ChatV2MessageView = {
    id: assistantId,
    conversationId: streamConversationId,
    role: "assistant",
    content: "",
    timestamp: nowIso,
    messageType: "message" as MessageType,
  };
  // Lazily add the assistant placeholder only when real content arrives.
  // This keeps tool_call/tool_result chunks (which typically arrive before
  // the final text tokens) visually above the assistant text message.
  let assistantAdded = false;
  let speechReceivedTextDelta = false;
  const ensureAssistantAdded = (): void => {
    if (assistantAdded) return;
    // Push a shallow copy so the array element is an independent object,
    // not a reference to the raw closure-captured `assistant`. Vue's
    // reactive proxy fully owns the copy, preventing reactivity gaps
    // where mutations to `assistant.content` (the raw object) fail to
    // trigger DOM updates — especially after many tool-call card pushes.
    streamMessageListController.set([
      ...streamMessageListController.get(),
      { ...assistant },
    ]);
    assistantAdded = true;
  };
  const showAssistantError = (message: string): void => {
    assistant.timestamp = new Date().toISOString();
    ensureAssistantAdded();
    assistant.content = message;
    assistant.metadata = {
      source: "chat-v2",
      error: message,
    };
    const currentMessages = streamMessageListController.get();
    const idx = currentMessages.findIndex((m) => m.id === assistant.id);
    if (idx !== -1) {
      const nextMessages = [...currentMessages];
      nextMessages[idx] = {
        ...nextMessages[idx],
        content: assistant.content,
        timestamp: assistant.timestamp,
        metadata: assistant.metadata,
      };
      streamMessageListController.set(nextMessages);
    }
  };

  // Queue turn renderer guard: while a message is QUEUED behind a running
  // turn, its renderer must ignore the other turn's chunks. PARKED turns
  // activate only on their own dispatch (assistant id from the pending
  // event). Immediate dispatches (conversation was idle) adopt the first
  // chunk they see — the engine always emits start first. Captured BEFORE
  // this send's own optimistic isStreaming patch.
  const turnParked = chatIsRunning.value;
  let turnAssistantId: string | null = null;
  let turnActive = false;
  patchConversationRuntimeState(streamConversationId, {
    isStreaming: true,
    activeAssistantMessageId: assistantId,
    receivedFirstResponse: false,
    streamError: null,
    retryInfo: null,
    recoveryInfo: null,
  });
  setAuthoritativeRuntimeStatus(streamConversationId, "running");
  // Seed the live context estimate from the last known server usage. If no
  // usage_update has arrived yet this session, fall back to the existing
  // streaming estimate (e.g. seeded from persisted tokensUsed on history
  // load) so the badge keeps a meaningful baseline instead of resetting
  // to 0 on every turn.
  const usageBaseline = lastUsage.value?.totalTokens;
  streamingEstimatedTokens.value =
    typeof usageBaseline === "number" && usageBaseline > 0
      ? usageBaseline
      : streamingEstimatedTokens.value;

  await nextTick();

  try {
    const streamRequest: ChatV2StreamRequest = {
      conversationId: streamConversationId,
      message: modelMessage,
      mode: requestMode,
      model: resolveModelForRequest(),
      pastedContents: options?.pastedContents,
      toolApprovalMode: toolApprovalMode.value,
      showReasoning: showReasoning.value,
      reasoning: requestReasoning.value ??
        (showReasoning.value ? { enabled: true, summary: "auto" } : undefined),
      generatedImageReferences:
        effectiveGeneratedImageRefs.length > 0
          ? [...effectiveGeneratedImageRefs]
          : undefined,
    };
    if (uploadedFiles && uploadedFiles.length > 0) {
      streamRequest.uploadedFiles = uploadedFiles;
    }
    // Trusted channel: the user-confirmed batch reference set rides outside
    // generatedImageReferences (which stays capped at 3 for direct sends).
    if (
      options?.confirmedBatchReferences &&
      options.confirmedBatchReferences.length > 0
    ) {
      streamRequest.confirmedGeneratedImageBatch = {
        references: [...options.confirmedBatchReferences],
      };
    }
    // Selected archived passages (§13.3): opaque refs + stable submission id.
    if (pendingSelectionIds.length > 0) {
      streamRequest.historySelectionIds = pendingSelectionIds;
    }
    streamRequest.submissionId = submissionId;
    // Queue path (design §9.2/§14.3): attach the turn renderer FIRST, then
    // create the durable pending row; the main process dispatches it.
    const queuedTurn = awaitChatV2Turn(
      streamConversationId,
      (chunk: ChatV2StreamChunk) => {
        if (!turnActive) {
          if (turnParked) {
            // Queued behind a running turn: bind strictly to THIS turn's
            // dispatch (assistant id arrives via the pending event).
            if (
              chunk.eventType === "start" &&
              chunk.messageId &&
              chunk.messageId === turnAssistantId
            ) {
              turnActive = true;
            } else {
              return;
            }
          } else if (chunk.eventType === "start" && chunk.messageId) {
            if (turnAssistantId && chunk.messageId !== turnAssistantId) {
              return;
            }
            turnAssistantId = chunk.messageId;
            turnActive = true;
          } else {
            turnActive = true;
          }
        }
        if (!isCurrentStreamChunk(chunk)) return;
        if (chunk.eventType === "start") {
          if (chunk.conversationId) {
            tempUser.conversationId = chunk.conversationId;
            assistant.conversationId = chunk.conversationId;
          }
          if (chunk.messageId && chunk.messageId !== assistant.id) {
            const previousId = assistant.id;
            assistant.id = chunk.messageId;
            patchConversationRuntimeState(streamConversationId, {
              activeAssistantMessageId: chunk.messageId,
            });
            if (assistantAdded) {
              const currentMessages = streamMessageListController.get();
              const idx = currentMessages.findIndex(
                (m) => m.id === previousId
              );
              if (idx !== -1) {
                const nextMessages = [...currentMessages];
                nextMessages[idx] = {
                  ...nextMessages[idx],
                  id: chunk.messageId,
                };
                streamMessageListController.set(nextMessages);
              }
            }
          }
          // `start` marks acceptance/persistence (§13.3): clear ONLY the
          // selected passages the backend actually accepted — those are now
          // folded into the turn. Drafts whose source changed or could not
          // fit stay in the chips so the user is not silently charged for
          // context they did not get. Changed-source survivors are flagged
          // so the user explicitly re-confirms the refreshed passage before
          // it is ever quoted (§4.2, AC-18). Acceptance also resolves the
          // stable submission identity so the next turn mints a fresh ID.
          if (pendingSelectionIds.length > 0) {
            const accepted = new Set<string>(
              chunk.historySelectionAcceptedIds ?? []
            );
            const changed = new Set<string>(
              chunk.historySelectionChangedIds ?? []
            );
            const rejected = new Set<string>(
              (chunk as { historySelectionRejectedIds?: readonly string[] })
                .historySelectionRejectedIds ?? []
            );
            selectedContextItems.value = selectedContextItems.value
              .filter((item) => !accepted.has(item.sourceId))
              .map((item) =>
                changed.has(item.sourceId)
                  ? { ...item, refreshed: true }
                  : rejected.has(item.sourceId)
                    ? { ...item, rejected: true }
                    : item
              );
            syncActiveDraft();
          }
          pendingSubmissionId.value = null;
          // `start` is metadata only; keep showing the typing indicator.
        } else if (chunk.eventType === "usage_update") {
          // Real token counts from the server. Replace the streaming
          // estimate with ground truth and reset the running counter.
          if (
            typeof chunk.totalTokens === "number" &&
            typeof chunk.promptTokens === "number" &&
            typeof chunk.completionTokens === "number"
          ) {
            if (isCurrentStreamView()) {
              lastUsage.value = {
                promptTokens: chunk.promptTokens,
                completionTokens: chunk.completionTokens,
                totalTokens: chunk.totalTokens,
                model: chunk.model,
              };
              if (chunk.model) {
                activeModel.value = chunk.model;
              }
              streamingEstimatedTokens.value = chunk.totalTokens;
            }
          }
        } else if (chunk.eventType === "retry_connect") {
          // Connection to AI server is being retried. Show the reconnect
          // indicator but don't treat it as the first AI response.
          if (
            typeof chunk.retryAttempt === "number" &&
            typeof chunk.retryMaxAttempts === "number"
          ) {
            patchConversationRuntimeState(streamConversationId, {
              retryInfo: {
                attempt: chunk.retryAttempt,
                maxAttempts: chunk.retryMaxAttempts,
                delayMs: chunk.retryDelayMs ?? 0,
              },
            });
          }
        } else if (
          chunk.eventType === "reasoning_delta" &&
          chunk.reasoningDelta
        ) {
          // Toggle off → ignore reasoning entirely (PRD UX-2): don't build
          // metadata, don't touch assistant.content, never route to voice.
          if (!showReasoning.value) {
            return;
          }
          // Cap live accumulation to bound renderer work on very long reasoning
          // (matches the persisted 32 KB cap; without this a misbehaving
          // upstream could jank/OOM the renderer via per-delta concat + spread).
          const prevReasoning = assistant.metadata?.reasoning?.content ?? "";
          if (prevReasoning.length >= REASONING_LIVE_MAX_CHARS) {
            return;
          }
          patchConversationRuntimeState(streamConversationId, {
            receivedFirstResponse: true,
            retryInfo: null,
            recoveryInfo: null,
          });
          ensureAssistantAdded();
          const combined = prevReasoning + chunk.reasoningDelta;
          const over = combined.length > REASONING_LIVE_MAX_CHARS;
          assistant.metadata = {
            ...(assistant.metadata ?? { source: "chat-v2" }),
            reasoning: {
              content: over
                ? combined.slice(0, REASONING_LIVE_MAX_CHARS)
                : combined,
              format: "plain_text",
              source: "server",
              model: chunk.model,
              truncated: over,
            },
          };
          const currentMessages = streamMessageListController.get();
          const reasoningIdx = currentMessages.findIndex(
            (m) => m.id === assistant.id
          );
          if (reasoningIdx !== -1) {
            const nextMessages = [...currentMessages];
            nextMessages[reasoningIdx] = {
              ...nextMessages[reasoningIdx],
              metadata: assistant.metadata,
            };
            streamMessageListController.set(nextMessages);
          }
        } else if (chunk.eventType === "recovery_status") {
          // Seven-layer recovery status. Show the badge but keep streaming.
          if (chunk.recoveryLayer && chunk.recoveryReason) {
            patchConversationRuntimeState(streamConversationId, {
              recoveryInfo: {
                layer: chunk.recoveryLayer,
                reason: chunk.recoveryReason,
                attempt: chunk.recoveryAttempt,
                maxAttempts: chunk.recoveryMaxAttempts,
                delayMs: chunk.recoveryDelayMs,
                elapsedMs: chunk.recoveryElapsedMs,
                originalModel: chunk.recoveryOriginalModel,
                currentModel: chunk.recoveryCurrentModel,
                fallbackModel: chunk.recoveryFallbackModel,
                message: chunk.recoveryMessage,
              },
            });
          }
        } else if (
          chunk.eventType === "task_execution_state" &&
          chunk.taskExecutionState
        ) {
          // Task completion policy (PRD FR-13, NFR-10): keep the badge in sync
          // with main-process authoritative state. Continue/Retry use the
          // executionId once the run reaches a terminal outcome.
          const te = chunk.taskExecutionState;
          // T13 Piece C — executionId dedup:
          //  (a) A late chunk from an OLD execution (stale callback racing a
          //      Continue/Retry successor) must NOT overwrite the badge of the
          //      currently-tracked newer execution. The tracked executionId is
          //      the most recent by construction (Continue/Retry adopt the
          //      successor id before attaching its stream), so any incoming
          //      chunk for a different execution on the same conversation is
          //      stale — drop it.
          //  (b) NFR-10: one terminal event per execution. A terminal chunk
          //      for an execution already in terminal state is a replay —
          //      drop it so the badge does not flicker or re-fire actions.
          const tracked = activeTaskExecution.value;
          const isTerminal = te.status === "terminal";
          const sameExecution = tracked?.executionId === te.executionId;
          const trackedIsTerminal = tracked?.status === "terminal";
          const staleOldExecution =
            tracked !== null &&
            !sameExecution &&
            te.conversationId === tracked.conversationId &&
            // B09 (NFR-10; AC-25/32): stale unless this is a legitimate
            // replacement — tracked TERMINAL adopted by an incoming
            // NON-terminal run (task B after task A finished). A different
            // execution arriving while the tracked one still RUNS is a
            // late chunk from an older run — drop it; a different TERMINAL
            // while tracked is terminal is the older run's delayed
            // terminal — also dropped (see olderTerminalReplay).
            (!trackedIsTerminal || isTerminal);
          const duplicateTerminal =
            tracked !== null &&
            sameExecution &&
            isTerminal &&
            tracked.status === "terminal";
          // G02 (design §6.3, NFR-10): durable delivery dedup. A redelivered
          // terminal event reuses the stored final_event_identity instead of
          // minting a second one — drop it even if the tracked badge was
          // reconstructed without terminal status (e.g. reload raced the
          // redelivery). Identity match implies same execution (1:1).
          const duplicateDelivery =
            tracked !== null &&
            isTerminal &&
            te.finalEventIdentity !== undefined &&
            tracked.finalEventIdentity !== undefined &&
            te.finalEventIdentity === tracked.finalEventIdentity;
          // B09: a DIFFERENT terminal execution arriving while the tracked
          // one is already terminal is the older run's delayed terminal —
          // keep the tracked (newer-adopted) badge, never resurrect the
          // older terminal over it. (A genuinely newer run is always
          // adopted via its non-terminal chunks first — see above.)
          const olderTerminalReplay =
            tracked !== null &&
            !sameExecution &&
            isTerminal &&
            trackedIsTerminal;
          if (staleOldExecution || duplicateTerminal || duplicateDelivery || olderTerminalReplay) {
            // drop — keep the newer / already-applied tracked state
          } else {
            activeTaskExecution.value = {
              executionId: te.executionId,
              conversationId: te.conversationId,
              status: te.status,
              reasonCode: te.reasonCode,
              outcome: te.outcome,
              remainingWork: te.remainingWork,
              finalEventIdentity: te.finalEventIdentity,
            };
          }
        } else if (chunk.eventType === "goal_state" && chunk.goalState) {
          // Loop engine (later phase) pushes goal status; keep display in sync.
          const g = chunk.goalState;
          activeGoal.value = {
            goalId: g.goalId,
            conversationId: g.conversationId,
            objective: g.objective,
            criteria: activeGoal.value?.criteria ?? [],
            status: g.status,
            iterationCount: g.iterationCount ?? activeGoal.value?.iterationCount ?? 0,
            latestVerdict: g.latestVerdict,
            terminalReason: g.terminalReason,
            createdAt: activeGoal.value?.createdAt ?? new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
        } else {
          // Any non-start/non-retry chunk means the AI has started responding.
          patchConversationRuntimeState(streamConversationId, {
            receivedFirstResponse: true,
            retryInfo: null,
            recoveryInfo: null,
          });
          if (chunk.eventType === "token" && chunk.contentDelta) {
            if (!assistantAdded) {
              console.log(
                `[ai-chat-v2] first token for assistant message ${assistant.id}, adding placeholder`
              );
            }
            ensureAssistantAdded();
            assistant.content += chunk.contentDelta;
            if (chunk.contentDelta.trim().length > 0) {
              speechReceivedTextDelta = true;
            }
            // Only feed the shared speech synth for the conversation the user
            // is currently viewing. Background concurrent streams are kept
            // alive (concurrent-turns feature), so without this guard their
            // deltas would fire/garble spoken responses for a conversation the
            // user isn't looking at — every sibling active-view mutation below
            // is already gated by isCurrentStreamView().
            if (isCurrentStreamView()) {
              pushAssistantDelta(chunk.contentDelta);
            }
            // Live estimate: each streamed delta adds ~chars/4 tokens to the
            // running context total. The next usage_update event will snap
            // this back to the server's ground-truth count.
            const deltaEstimate = Math.ceil(
              chunk.contentDelta.length / CHARS_PER_TOKEN_ESTIMATE
            );
            if (isCurrentStreamView()) {
              streamingEstimatedTokens.value += deltaEstimate;
            }
            const currentMessages = streamMessageListController.get();
            const idx = currentMessages.findIndex(
              (m) => m.id === assistant.id
            );
            if (idx !== -1) {
              const nextMessages = [...currentMessages];
              nextMessages[idx] = {
                ...nextMessages[idx],
                content: assistant.content,
                metadata:
                  assistant.metadata ?? nextMessages[idx].metadata,
              };
              streamMessageListController.set(nextMessages);
            }
          } else if (chunk.eventType === ("ask_user_question" as never)) {
            // Plan Mode: show question card, stream may pause
            const planChunk = chunk as ChatV2StreamChunk;
            if (isCurrentStreamView()) {
              if (planChunk.question) {
                pendingQuestion.value = planChunk.question;
              }
              if (planChunk.planState) {
                applyPlanState(planChunk.planState);
              }
            }
          } else if (chunk.eventType === ("plan_submitted" as never)) {
            const planChunk = chunk as ChatV2StreamChunk;
            if (planChunk.planState && isCurrentStreamView()) {
              applyPlanState(planChunk.planState);
              // Pin the card at the bottom while awaiting the user's action.
              // It moves into the message flow only after the user approves,
              // rejects, or requests changes (see the plan handlers below).
              pendingPlanApproval.value = planChunk.planState;
            }
          } else if (chunk.eventType === ("plan_state" as never)) {
            // Model auto-entered Plan Mode via EnterPlanMode. Light up the
            // Plan Mode indicator; do not render a plan message yet (the
            // plan content does not exist until SubmitPlanForApproval).
            const planChunk = chunk as ChatV2StreamChunk;
            if (planChunk.planState) {
              if (isCurrentStreamView()) {
                applyPlanState(planChunk.planState);
              }
              if (planChunk.planState.status !== "awaiting_approval") {
                if (isCurrentStreamView()) {
                  pendingPlanApproval.value = null;
                }
                if (planChunk.planState.latestVersion) {
                  upsertPlanMessage(
                    planChunk.planState,
                    streamMessageListController
                  );
                }
              }
            }
          } else if (chunk.eventType === ("plan_blocked_tool" as never)) {
            // Tool was blocked by plan policy — surface as a tool result message
            const planChunk = chunk as ChatV2StreamChunk;
            upsertToolResultMessage(
              planChunk,
              planChunk.conversationId || streamConversationId,
              assistantAdded ? assistant.id : undefined,
              streamMessageListController
            );
          } else if (chunk.eventType === "tool_progress") {
            upsertToolProgress(
              chunk,
              chunk.conversationId || streamConversationId,
              streamMessageListController
            );
          } else if (chunk.eventType === "tool_call") {
            const toolCallId = chunk.toolCallId;
            const currentMessages = streamMessageListController.get();
            // Defensive dedup: if the same tool_call event is delivered twice
            // (IPC re-delivery, listener cleanup race, or history already
            // loaded), avoid rendering a duplicate card.
            const alreadyRendered = toolCallId
              ? currentMessages.some(
                  (m) =>
                    m.messageType === MessageType.TOOL_CALL &&
                    m.metadata?.toolCallId === toolCallId
                )
              : false;
            if (!alreadyRendered) {
              const toolCallMsg: ChatV2MessageView = {
                id: `tool-call-${toolCallId || Date.now()}`,
                conversationId: chunk.conversationId || streamConversationId,
                role: "assistant",
                content: "",
                timestamp: new Date().toISOString(),
                messageType: MessageType.TOOL_CALL,
                metadata: {
                  source: "chat-v2",
                  toolCallId,
                  toolName: chunk.toolName,
                  toolArguments: chunk.toolArguments,
                },
              };
              // Insert before the assistant placeholder if it was already
              // added (text tokens arrived in an earlier round). This keeps
              // tool calls visually before the assistant's text response.
              if (assistantAdded) {
                const aIdx = currentMessages.findIndex(
                  (m) => m.id === assistant.id
                );
                if (aIdx !== -1) {
                  streamMessageListController.set([
                    ...currentMessages.slice(0, aIdx),
                    toolCallMsg,
                    ...currentMessages.slice(aIdx),
                  ]);
                } else {
                  streamMessageListController.set([
                    ...currentMessages,
                    toolCallMsg,
                  ]);
                }
              } else {
                streamMessageListController.set([
                  ...currentMessages,
                  toolCallMsg,
                ]);
              }
            }
          } else if (chunk.eventType === "tool_result") {
            upsertToolResultMessage(
              chunk,
              chunk.conversationId || streamConversationId,
              assistantAdded ? assistant.id : undefined,
              streamMessageListController
            );
            // Auto-open the artifact preview during a live tool result.
            // (History loads render the card but must NOT auto-open.)
            const liveArtifact = extractArtifactMetadata(chunk.toolResult ?? {});
            if (liveArtifact?.openImmediately && isCurrentStreamView()) {
              emit("open-artifact", liveArtifact.id);
            }
            // AI app navigation: route on open_app_page navigate commands.
            if (isCurrentStreamView()) {
              void handleAiNavigationToolResult(router, chunk.toolResult);
            }
          }
        }
      },
      (complete: ChatV2StreamChunk) => {
        if (!turnActive) {
          // Complete-only turns (no streamed chunks) still belong to this
          // send when it was an immediate dispatch.
          if (turnParked) return;
          turnActive = true;
        }
        if (!isCurrentStreamChunk(complete)) return;
        // The turn was accepted end-to-end: drop this conversation's
        // generated-image selection. Error paths intentionally keep it so the
        // user can retry without re-picking.
        if (complete.eventType === "complete") {
          setGeneratedImageDraft(sentDraftKey, []);
        }
        // B10: record the completed turn's assistant message id so a later
        // successor attachment can attribute (and ignore) late stragglers.
        if (complete.messageId) {
          completedAssistantMessageIds.value = {
            ...completedAssistantMessageIds.value,
            [streamConversationId]: complete.messageId,
          };
        }
        // B10: a successor turn owns this conversation's running lifecycle —
        // a late parent terminal (e.g. cancelled after a retry-on-active
        // stop) must not mark the running successor idle. Message
        // finalization below still runs (idempotent for a finished turn).
        const successorOwnsLifecycle = activeSuccessorTurns.value.has(
          streamConversationId
        );
        if (!successorOwnsLifecycle) {
          patchConversationRuntimeState(streamConversationId, {
            isStreaming: false,
            activeAssistantMessageId: null,
            retryInfo: null,
            recoveryInfo: null,
          });
          setAuthoritativeRuntimeStatus(streamConversationId, "idle");
        }
        // Snap to ground-truth usage carried by the complete event so the
        // badge reflects the real context size even if usage_update chunks
        // didn't fire during the stream (some servers only report usage on
        // the final chunk, which the accumulator captures but emits after
        // the last token round).
        if (
          typeof complete.totalTokens === "number" &&
          typeof complete.promptTokens === "number" &&
          typeof complete.completionTokens === "number"
        ) {
          if (isCurrentStreamView()) {
            lastUsage.value = {
              promptTokens: complete.promptTokens,
              completionTokens: complete.completionTokens,
              totalTokens: complete.totalTokens,
              model: complete.model ?? lastUsage.value?.model,
            };
            streamingEstimatedTokens.value = complete.totalTokens;
            if (complete.model) {
              activeModel.value = complete.model;
            }
          }
        }
        if (
          complete.fullContent !== undefined &&
          complete.fullContent.length > 0
        ) {
          ensureAssistantAdded();
          assistant.content = complete.fullContent;
          // Same view guard as the streaming token path: a background
          // conversation's completion must not speak/flush into the shared
          // speech synth while the user is viewing a different conversation.
          if (isCurrentStreamView()) {
            if (!speechReceivedTextDelta) {
              pushAssistantDelta(complete.fullContent);
            }
            completeAssistantResponse();
          }
        }
        const generatedImages =
          complete.images && complete.images.length > 0
            ? complete.images
            : undefined;
        if (generatedImages) {
          ensureAssistantAdded();
          assistant.metadata = {
            ...assistant.metadata,
            source: "chat-v2",
            generatedImages,
          };
        }
        if (
          showReasoning.value &&
          typeof complete.reasoningContent === "string" &&
          complete.reasoningContent.length > 0
        ) {
          ensureAssistantAdded();
          const existing = assistant.metadata?.reasoning?.content ?? "";
          if (complete.reasoningContent.length >= existing.length) {
            const truncated =
              complete.reasoningContent.length > REASONING_LIVE_MAX_CHARS;
            assistant.metadata = {
              ...(assistant.metadata ?? { source: "chat-v2" }),
              reasoning: {
                content: truncated
                  ? complete.reasoningContent.slice(0, REASONING_LIVE_MAX_CHARS)
                  : complete.reasoningContent,
                format: "plain_text",
                source: "server",
                model: complete.model,
                truncated,
              },
            };
          }
        }
        if (assistantAdded) {
          const currentMessages = streamMessageListController.get();
          const idx = currentMessages.findIndex((m) => m.id === assistant.id);
          console.log(
            `[ai-chat-v2] stream complete: assistantId=${assistant.id} fullContentLen=${complete.fullContent?.length ?? 0} imageCount=${generatedImages?.length ?? 0} idxInMessages=${idx} assistantAdded=${assistantAdded} messagesLen=${currentMessages.length}`
          );
          if (idx !== -1) {
            const nextMessages = [...currentMessages];
            nextMessages[idx] = {
              ...nextMessages[idx],
              content: assistant.content,
              metadata: assistant.metadata ?? nextMessages[idx].metadata,
            };
            streamMessageListController.set(nextMessages);
          }
        }
        if (
          (!assistantAdded || assistant.content.length === 0) &&
          !generatedImages
        ) {
          const emptyMessage =
            t("aiChatV2.empty_response_error") ||
            "The AI returned an empty response. This is typically a transient server issue (rate limit, timeout, or 502). Please try sending your message again.";
          patchConversationRuntimeState(streamConversationId, {
            streamError: emptyMessage,
          });
          showAssistantError(emptyMessage);
        }
        // Safety net: ensure the assistant message appears after all tool
        // calls and tool results from this turn. During multi-round
        // tool-calling, the placeholder may have been inserted before some
        // tool calls if text tokens arrived in an earlier round. Moving it
        // to the end guarantees correct final display order.
        {
          const currentMessages = streamMessageListController.get();
          const aIdx = currentMessages.findIndex(
            (m) => m.id === assistant.id
          );
          if (aIdx !== -1 && aIdx < currentMessages.length - 1) {
            const reordered = [...currentMessages];
            const [assistantMsg] = reordered.splice(aIdx, 1);
            reordered.push(assistantMsg);
            streamMessageListController.set(reordered);
          }
        }
        streamMessageListController.set([...streamMessageListController.get()]);
        // Force a second render pass after Vue's render cycle completes.
        // After many tool-call card pushes followed by the lazy assistant
        // add + token updates, Vue's render scheduler can miss the final
        // state of the newly-added assistant element. This nextTick
        // re-spread guarantees the DOM picks up the final content.
        void nextTick(() => {
          streamMessageListController.set([
            ...streamMessageListController.get(),
          ]);
          // Tool rows are committed before this complete event. Pull in any
          // saved call or result the live handler missed, without replacing
          // the transcript or the task/plan state built during the turn.
          if (
            isCurrentStreamView() &&
            !activeSuccessorTurns.value.has(streamConversationId)
          ) {
            void reconcileMissedToolMessages(
              streamConversationId,
              streamMessageListController,
              assistant.id
            );
          }
        });
        void loadConversations();
      },
      (error: Error) => {
        if (!turnActive) {
          if (turnParked) return;
          turnActive = true;
        }
        const displayMessage = displayStreamErrorMessage(error);
        patchConversationRuntimeState(streamConversationId, {
          isStreaming: false,
          activeAssistantMessageId: null,
          retryInfo: null,
          recoveryInfo: null,
          streamError: displayMessage,
        });
        setAuthoritativeRuntimeStatus(streamConversationId, "idle");
        showAssistantError(displayMessage);
      }
    );
    const clientRequestId = `cr-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 10)}`;
    let receipt: AIChatPendingCreateResult | null = null;
    try {
      receipt = await createChatV2PendingMessage(
        clientRequestId,
        streamRequest
      );
    } catch (err) {
      queuedTurn.detach();
      throw err;
    }
    if (!receipt) {
      queuedTurn.detach();
      throw new Error(
        t("aiChatV2.queue.limit_reached") ||
          "The message could not be queued. Please try again."
      );
    }
    // R11: the durable pending row exists — THIS is acceptance. Both the
    // dispatched and the parked-behind-running-turn dispositions keep the
    // row, so the draft clears exactly once, after durability.
    options?.onAccepted?.();
    if (receipt.disposition === "dispatch_scheduled") {
      await queuedTurn.promise;
      return;
    }
    // Queued behind a running turn (or a held queue): park the renderer.
    // The pending bubble replaces the optimistic user bubble; the runtime
    // flags we optimistically set are rolled back (the running turn owns
    // the streaming state).
    parkQueuedPendingTurn(receipt.pendingMessage, (assistantId: string) => {
      turnAssistantId = assistantId;
    });
    streamMessageListController.set(
      streamMessageListController.get().filter(
        (m) => m.id !== tempUser.id && m.id !== assistant.id
      )
    );
    patchConversationRuntimeState(streamConversationId, {
      isStreaming: false,
      activeAssistantMessageId: null,
      receivedFirstResponse: false,
      streamError: null,
    });
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const runtimeError = getConversationRuntimeState(streamConversationId)
      .streamError;
    if (!runtimeError) {
      const displayMessage = displayStreamErrorMessage(
        err instanceof Error ? err : new Error(rawMessage)
      );
      patchConversationRuntimeState(streamConversationId, {
        isStreaming: false,
        activeAssistantMessageId: null,
        retryInfo: null,
        recoveryInfo: null,
        streamError: displayMessage,
      });
      setAuthoritativeRuntimeStatus(streamConversationId, "idle");
      showAssistantError(displayMessage);
    }
  }
};

/**
 * R11 outcome contract:
 *  - "handled":   the command completed (receipt/clear) — the caller accepts.
 *  - "expanded":  a submit_prompt expansion was submitted through onSend;
 *                 acceptance belongs to THAT send's durable enqueue (the
 *                 composer's onAccepted is threaded through), never to the
 *                 outer command — so an enqueue failure keeps the draft.
 *  - "failed":    transport failure or an explicit server denial — the local
 *                 receipt explains it and the draft is RETAINED for retry
 *                 (FR-SUB-002/003; mirrors the workspace B07 contract).
 *  - "unhandled": not registry-owned — continue the ordinary send path.
 */
async function handleSlashCommandSubmission(
  rawInput: string,
  pastedContents?: Record<string, string>,
  onAccepted?: () => void
): Promise<"handled" | "expanded" | "failed" | "unhandled"> {
  const conversationId = ensureWorkspaceConversationId();
  let result: Awaited<ReturnType<typeof dispatchSlashCommand>>;
  try {
    result = await dispatchSlashCommand({
      conversationId,
      rawInput,
    });
  } catch (err) {
    appendLocalCommandExchange(
      conversationId,
      rawInput,
      err instanceof Error ? err.message : String(err)
    );
    return "failed";
  }

  if (!result.status) {
    appendLocalCommandExchange(conversationId, rawInput, result.msg);
    return "failed";
  }

  if (result.action === "submit_prompt") {
    // Submit the expanded prompt directly to the Chat V2 stream. The
    // isExpandedPrompt flag tells onSend to skip slash-command interception
    // so a prompt body that begins with `/` streams instead of re-dispatching.
    await onSend(result.prompt, [], {
      isExpandedPrompt: true,
      pastedContents,
      onAccepted,
    });
    return "expanded";
  }

  if (result.commandId === "built-in:command:clear") {
    await clearCurrentConversation();
    return "handled";
  }

  appendLocalCommandExchange(conversationId, rawInput, result.content);
  return "handled";
}

function appendLocalCommandExchange(
  conversationId: string,
  input: string,
  content: string
): void {
  const nowIso = new Date().toISOString();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  messages.value = [
    ...messages.value,
    {
      id: `local-command-user-${suffix}`,
      conversationId,
      role: "user",
      content: input,
      timestamp: nowIso,
      messageType: "message" as MessageType,
    },
    {
      id: `local-command-assistant-${suffix}`,
      conversationId,
      role: "assistant",
      content,
      timestamp: nowIso,
      messageType: "message" as MessageType,
      metadata: { source: "slash-command" },
    },
  ];
}

function sendPromptRequest(request: AiPromptRequest | null | undefined): void {
  if (!request || request.id === lastHandledPromptRequestId.value) return;
  const text = request.text.trim();
  if (!text || chatIsRunning.value) return;

  lastHandledPromptRequestId.value = request.id;
  void nextTick(() => {
    void onSend(text, []);
  });
}

watch(
  [() => props.promptRequest, chatIsRunning],
  ([request]) => {
    sendPromptRequest(request);
  }
);

watch(
  () => props.openConversationRequest,
  (request) => {
    if (!request) return;
    if (lastHandledOpenConversationRequestId.value === request.id) return;
    const conversationId = request.conversationId.trim();
    if (!conversationId) return;
    lastHandledOpenConversationRequestId.value = request.id;
    onSelectConversation(conversationId);
  }
);

// ---------------------------------------------------------------------------
// Voice orchestration — shared composable (chat-first shell design §11.1).
// The classic dock and the chat center surface consume ONE implementation of
// settings loading, availability detection, installs, and spoken-response
// playback. Destructured aliases preserve the composer's prop bindings.
// ---------------------------------------------------------------------------
const {
  inputEnabled: voiceInputEnabled,
  autoSend: voiceAutoSend,
  maxRecordingMs: voiceMaxRecordingMs,
  spokenResponseEnabled,
  speaking: voiceSpeaking,
  settingsSaving: voiceSettingsSaving,
  modelInstalling: voiceModelInstalling,
  modelInstallError: voiceModelInstallError,
  ttsInstallPrompt: voiceTtsInstallPrompt,
  playbackError: voicePlaybackError,
  missingInputModel: voiceMissingModel,
  runtimeUnavailable: voiceRuntimeUnavailable,
  chatReady: voiceChatReady,
  runtimeInstallDialog: voiceRuntimeInstallDialog,
  runtimeInstalling: voiceRuntimeInstalling,
  runtimeInstallError: voiceRuntimeInstallError,
  runtimeInstallSizeText: voiceRuntimeInstallSizeText,
  runtimeInstallProgressText: voiceRuntimeInstallProgressText,
  runtimeInstallPercent: voiceRuntimeInstallPercent,
  loadSettings: loadVoiceSettings,
  toggleSpokenResponse,
  installRequiredModel: handleInstallVoiceModel,
  installTtsModel: handleInstallTtsModel,
  installRequiredRuntime: handleInstallVoiceRuntime,
  confirmRuntimeInstall: confirmInstallVoiceRuntime,
  stopSpeaking: onStopSpeaking,
  onRecordingStart: onVoiceRecordingStart,
  beginAssistantResponse,
  pushAssistantDelta,
  completeAssistantResponse,
  stopSpeechPlayback,
  dispose: disposeAiChatVoice,
} = useAiChatVoice({
  chatReady: () => availableModels.value.length > 0,
});

onMounted(() => {
  // Pending lifecycle events drive queued-bubble state and activate parked
  // turn renderers when the queue dispatches (message-queue PRD §7).
  unsubscribePendingEvents = subscribeChatV2PendingEvents(handlePendingEvent);
  void loadConversations();
  void loadVoiceSettings();
  // History-UI rollout flag (§18 stage 3, R-1): fail-closed. A missing
  // helper is treated like a transport error (false) — never enabled.
  // Component tests that need the drawer stub `isHistoryUiEnabled`.
  // Production always exports the function via preload + IPC.
  try {
    const fn = (aiChatV2Api as unknown as Record<string, unknown>)
      .isHistoryUiEnabled as (() => Promise<boolean>) | undefined;
    if (typeof fn !== "function") {
      historyUiEnabled.value = false;
    } else {
      void fn()
        .then((enabled) => {
          historyUiEnabled.value = enabled === true;
        })
        .catch(() => {
          historyUiEnabled.value = false;
        });
    }
  } catch {
    historyUiEnabled.value = false;
  }
  void loadModelContextWindows();
  void loadProviderSettings();
  window.addEventListener(
    AI_PROVIDER_SETTINGS_CHANGED_EVENT,
    handleProviderSettingsChanged
  );
  window.addEventListener(
    AI_CHAT_REASONING_VISIBILITY_CHANGED_EVENT,
    handleReasoningVisibilityChanged
  );
  // Subscribe to file operation events emitted during tool execution.
  // Records are appended per-conversation so the summary panel reflects
  // all changes made within the active conversation.
  subscribeToFileOperations((record: FileOperationRecord) => {
    const convId = record.conversationId;
    const current = fileOps.value.get(convId) ?? [];
    const next = new Map(fileOps.value);
    next.set(convId, [...current, record]);
    fileOps.value = next;
  });
  // Scheduled-loop turn completions arrive as a narrow refresh-hint broadcast.
  subscribeConversationUpdated(handleConversationUpdated);
  // Live scheduled-turn token stream (strict routing renderer-side). Capture
  // the per-listener unsubscribe: the channel is shared with the workspace
  // selected-conversation store now, so teardown must remove exactly this
  // listener (bugfix 2026-11-02) instead of wiping the whole channel.
  unsubscribeScheduledStreamListener = subscribeScheduledStream(
    handleScheduledStream
  );
  // Phase 13 (Plan 04) + Phase 14 (Plan 14-04): subscribe to AiFetchly
  // config-changed events so the local command cache refreshes whenever
  // the main process reloads the global config OR a workspace-config
  // change is forwarded with the active workspace's id (design §16.3,
  // §18.2, D-04).
  //
  // D-04 filter: refresh only when the event is global (source === "user")
  // OR the event's workspaceId matches the active workspace's watch token.
  // Non-matching workspace events are intended for a different conversation
  // and would cause a stale refresh here. The subscriber returns an
  // unsubscribe function that we invoke on unmount to avoid leaking
  // listeners across AiChatV2 instance re-mounts.
  slashConfigUnsub = onAifetchlyConfigChanged((event) => {
    const isGlobal = event.source === "user";
    const isForActiveWorkspace =
      event.workspaceId !== undefined &&
      event.workspaceId === activeWorkspaceWatchId.value;
    if (!isGlobal && !isForActiveWorkspace) return;
    // Refresh the local command count cache so any badge / status indicator
    // reflects the latest config. Non-fatal on failure — the cache stays
    // stale until the next event, which is acceptable (the user can also
    // run /reload-config to force a refresh).
    void refreshSlashCommandCount();
  });
  // Auto full-compact completions reset the context badge (strict routing
  // renderer-side: only the active conversation's badge updates).
  subscribeAutoCompacted(handleAutoCompacted);
  // Incremental-compaction run lifecycle updates the status badge (§13.1).
  subscribeCompactionProgress(handleCompactionProgress);
});

// --- Conversation + single-output report orchestration (design §11.1) -----
// `streamStatus` is a computed<Status> (line ~2550); `visibleMessages` is a
// computed<ChatV2MessageView[]> (line ~2210). The snapshot is captured at open
// time from the current visible messages so a streaming response is frozen.
function onOpenConversationReport(): void {
  conversationReportSnapshot.value = buildChatV2ConversationSnapshot({
    conversationId: activeConversationId.value ?? "",
    messages: visibleMessages.value,
    activeAssistantMessageId: activeAssistantMessageId.value,
    streamStatus: streamStatus.value,
  });
  conversationReportDialogOpen.value = true;
}

function onConversationReportSubmitted(payload: {
  reportId: string;
  selectedMessageIds: string[];
}): void {
  // R9 B04: the session-scoped store owns the markers.
  chatReportState.markReported(payload.selectedMessageIds);
  // FR-5.5 / Journey 11.1 step 8: keep the dialog OPEN so the user can see
  // and copy the report reference; the dialog itself owns closing on dismiss.
}

function onSingleReportRequest(
  descriptor: ReportableOutputDescriptor
): void {
  activeSingleDescriptor.value = descriptor;
  singleReportDialogOpen.value = true;
}

function onSingleReportSubmitted(): void {
  const id = activeSingleDescriptor.value?.context.messageId;
  if (id) {
    // R9 B04: the session-scoped store owns the markers.
    chatReportState.markReported([id]);
  }
}

onBeforeUnmount(() => {
  unsubscribePendingEvents?.();
  unsubscribePendingEvents = null;
  disposeAiChatVoice();
  stopRuntimeStatusPoll();
  detachActiveStreamView();
  window.removeEventListener(
    AI_PROVIDER_SETTINGS_CHANGED_EVENT,
    handleProviderSettingsChanged
  );
  window.removeEventListener(
    AI_CHAT_REASONING_VISIBILITY_CHANGED_EVENT,
    handleReasoningVisibilityChanged
  );
  unsubscribeFromFileOperations();
  unsubscribeConversationUpdated();
  // Precise teardown (bugfix 2026-11-02): the scheduled-stream channel is
  // shared with the workspace store — remove only this page's listener.
  unsubscribeScheduledStreamListener?.();
  unsubscribeScheduledStreamListener = null;
  unsubscribeAutoCompacted();
  unsubscribeCompactionProgress();
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  if (slashConfigUnsub) {
    slashConfigUnsub();
    slashConfigUnsub = null;
  }
  // Phase 14 (Plan 14-04): release the active workspace watch so the worker
  // can GC consumers. Non-fatal on failure; main will eventually drop the
  // consumer when no other consumers reference the workspace.
  void conversationWorkspace.dispose();
});

// Expose internal handlers for component tests. The permission card and
// conversation list have deep rendering dependencies (many stubbed
// subcomponents); driving them through the template proved brittle, so tests
// assert contracts at this level instead.
defineExpose({ handleSkillPermissionDeny, onSelectConversation });
</script>

<style scoped>
.v2-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: #fff;
}
.v2-shell__header {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
}
.v2-shell__header-left {
  display: flex;
  align-items: center;
}
.v2-shell__header-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
.v2-shell__title {
  font-weight: 600;
}
.v2-shell__body {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.v2-shell__plan-panel {
  flex: 0 0 auto;
  padding: 0 12px;
  max-height: 300px;
  overflow-y: auto;
}
.v2-shell__workspace-panel {
  flex: 0 0 auto;
  padding: 4px 12px;
}
.v2-shell__file-ops-panel {
  flex: 0 0 auto;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  background: #fafafa;
}
.v2-shell__file-ops-header {
  display: flex;
  align-items: center;
  padding: 6px 12px;
  cursor: pointer;
  user-select: none;
  transition: background-color 0.15s ease;
}
.v2-shell__file-ops-header:hover {
  background-color: rgba(0, 0, 0, 0.04);
}
.v2-shell__file-ops-summary {
  font-size: 13px;
  font-weight: 500;
}
.v2-shell__file-ops-counts {
  display: flex;
  align-items: center;
}
.v2-shell__file-ops-body {
  padding: 4px 12px 10px;
  border-top: 1px solid rgba(0, 0, 0, 0.05);
}
</style>

<style>
:root[theme="dark"] .v2-shell {
  background: #1e1e1e;
}
:root[theme="dark"] .v2-shell__header {
  border-bottom-color: rgba(255, 255, 255, 0.12);
}
:root[theme="dark"] .v2-shell__file-ops-panel {
  background: #2d2d2d;
  border-top-color: rgba(255, 255, 255, 0.12);
}
:root[theme="dark"] .v2-shell__file-ops-header:hover {
  background-color: rgba(255, 255, 255, 0.06);
}
:root[theme="dark"] .v2-shell__file-ops-body {
  border-top-color: rgba(255, 255, 255, 0.08);
}
</style>
