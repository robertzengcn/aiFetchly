<template>
  <v-dialog
    :model-value="modelValue"
    max-width="620"
    @update:model-value="(v: boolean) => emit('update:modelValue', v)"
  >
    <v-card>
      <v-card-title class="d-flex align-center">
        <v-icon class="mr-2" color="warning">mdi-shield-alert-outline</v-icon>
        <span>
          {{
            t("aiChatV2.scheduledLoop.reviewRunsTitle") || "Recent runs"
          }}
        </span>
        <v-spacer />
        <v-btn
          icon="mdi-close"
          size="small"
          variant="text"
          data-testid="scheduled-loop-review-close-x"
          @click="close"
        />
      </v-card-title>
      <v-divider />

      <v-card-text>
        <v-alert
          v-if="circuitBreakerPaused"
          type="warning"
          variant="tonal"
          density="compact"
          class="mb-3"
          data-testid="scheduled-loop-review-circuit-breaker"
        >
          {{
            t("aiChatV2.scheduledLoop.circuitBreaker") ||
            "Loop paused: external content repeatedly tried to instruct the AI."
          }}
        </v-alert>

        <v-progress-linear
          v-if="loading"
          indeterminate
          color="primary"
          height="2"
          class="mb-2"
        />

        <div
          v-else-if="runs.length === 0"
          class="pa-4 text-center text-caption text-medium-emphasis"
          data-testid="scheduled-loop-review-empty"
        >
          {{
            t("aiChatV2.scheduledLoop.reviewRunsEmpty") ||
            "No runs recorded yet."
          }}
        </div>

        <div v-else data-testid="scheduled-loop-run-list">
          <div
            v-for="run in runs"
            :key="run.id"
            class="d-flex align-center mb-2"
            data-testid="scheduled-loop-run-item"
          >
            <v-chip
              size="x-small"
              :color="run.flagged ? 'error' : 'success'"
              variant="tonal"
              class="mr-2 shrink-0"
              :data-testid="
                run.flagged
                  ? `scheduled-loop-run-flagged-${run.id}`
                  : `scheduled-loop-run-clean-${run.id}`
              "
            >
              {{
                run.flagged
                  ? t("aiChatV2.scheduledLoop.runFlagged") ||
                    "External content warning"
                  : t("aiChatV2.scheduledLoop.runClean") || "No warning"
              }}
            </v-chip>
            <div class="flex-grow-1">
              <div class="text-body-2">
                {{ t("aiChatV2.scheduledLoop.runStatus") || "Status" }}:
                {{ run.status }}
                <span v-if="run.startedAt">
                  ·
                  {{ t("aiChatV2.scheduledLoop.runStarted") || "Started" }}:
                  {{ run.startedAt }}
                </span>
              </div>
              <div class="text-caption text-medium-emphasis">
                {{
                  t("aiChatV2.scheduledLoop.safetySummary", {
                    sources: run.sourcesRead,
                    warnings: run.injectionWarnings,
                    executed: run.executed,
                    blocked: run.blocked,
                  }) || "Safety summary"
                }}
              </div>
            </div>
          </div>
        </div>
      </v-card-text>

      <v-card-actions>
        <v-spacer />
        <v-btn
          variant="text"
          data-testid="scheduled-loop-review-close"
          @click="close"
        >
          {{ t("aiChatV2.scheduledLoop.close") || "Close" }}
        </v-btn>
        <v-btn
          v-if="canResume"
          color="primary"
          variant="flat"
          data-testid="scheduled-loop-review-resume"
          @click="emit('resume')"
        >
          {{ t("aiChatV2.scheduledLoop.resumeLoop") || "Resume loop" }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { useI18n } from "vue-i18n";
import type { ScheduledLoopRunReviewItem } from "@/entityTypes/aiChatScheduledLoopTypes";

defineProps<{
  modelValue: boolean;
  runs: readonly ScheduledLoopRunReviewItem[];
  loading?: boolean;
  canResume: boolean;
  circuitBreakerPaused: boolean;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "resume"): void;
}>();

const { t } = useI18n();

function close(): void {
  emit("update:modelValue", false);
}
</script>
