<template>
  <v-card>
    <v-card-title class="d-flex align-center">
      <v-icon class="mr-2">mdi-history</v-icon>
      {{ t('computerUse.traces_title') }}
      <v-spacer />
      <v-btn
        size="small"
        variant="text"
        :loading="pruning"
        data-test="cu-traces-prune"
        @click="onPrune"
      >
        {{ t('computerUse.traces_prune') }}
      </v-btn>
    </v-card-title>

    <v-card-text>
      <v-alert v-if="lastError" type="error" variant="tonal" density="compact" class="mb-3">
        {{ lastError }}
      </v-alert>

      <div v-if="traces.length === 0" class="text-caption text-medium-emphasis">
        {{ t('computerUse.traces_empty') }}
      </div>

      <div v-for="trace in traces" :key="trace.traceId" class="mb-4" :data-test="`trace-${trace.traceId}`">
        <div class="d-flex align-center flex-wrap ga-2 mb-1">
          <strong>{{ trace.traceId }}</strong>
          <v-chip size="x-small" variant="tonal">
            {{ t('computerUse.traces_redacted') }}
          </v-chip>
          <v-chip size="x-small" variant="tonal">
            {{ trace.plannerMode }}
          </v-chip>
          <span v-if="trace.target.windowTitle" class="text-caption text-medium-emphasis">
            {{ trace.target.windowTitle }}
          </span>
          <v-spacer />
          <v-btn
            size="small"
            color="primary"
            variant="outlined"
            :data-test="`export-${trace.traceId}`"
            :disabled="!reviewedConsent[trace.traceId]"
            :loading="exporting[trace.traceId]"
            @click="onExport(trace.traceId)"
          >
            {{ t('computerUse.traces_export') }}
          </v-btn>
        </div>

        <v-checkbox
          v-model="reviewedConsent[trace.traceId]"
          density="compact"
          hide-details
          :label="t('computerUse.traces_review_confirm')"
          :data-test="`review-consent-${trace.traceId}`"
        />

        <div v-for="step in trace.steps" :key="step.stepId" class="text-caption mb-1">
          <strong>{{ step.stepId }}</strong>
          <span v-if="step.observation" class="ml-2">{{ step.observation }}</span>
          <span v-if="step.grounding" class="ml-2">{{ step.grounding }}</span>
          <span v-if="step.action" class="ml-2">{{ step.action }}</span>
          <span v-if="step.verification" class="ml-2">{{ step.verification }}</span>
        </div>
      </div>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  exportComputerUseReviewedTrace,
  listComputerUseTraces,
  pruneComputerUseTraces,
} from "@/views/api/computerUse";
import type { TraceManifestV1 } from "@/service/computerUse/ComputerUseTraceStore";

const { t } = useI18n();
const traces = ref<TraceManifestV1[]>([]);
const reviewedConsent = reactive<Record<string, boolean>>({});
const exporting = reactive<Record<string, boolean>>({});
const pruning = ref(false);
const lastError = ref("");

async function refresh(): Promise<void> {
  try {
    traces.value = await listComputerUseTraces();
  } catch (error) {
    lastError.value = error instanceof Error ? error.message : String(error);
  }
}

async function onExport(traceId: string): Promise<void> {
  if (!reviewedConsent[traceId]) return;
  lastError.value = "";
  exporting[traceId] = true;
  try {
    // The exported bundle is redacted and marked consent: true ONLY after this review.
    await exportComputerUseReviewedTrace({ traceId, reviewedConsent: true });
  } catch (error) {
    lastError.value = error instanceof Error ? error.message : String(error);
  } finally {
    exporting[traceId] = false;
  }
}

async function onPrune(): Promise<void> {
  lastError.value = "";
  pruning.value = true;
  try {
    await pruneComputerUseTraces();
    await refresh();
  } catch (error) {
    lastError.value = error instanceof Error ? error.message : String(error);
  } finally {
    pruning.value = false;
  }
}

onMounted(() => {
  void refresh();
});
</script>

<style scoped>
.ga-2 { gap: 8px; }
</style>
