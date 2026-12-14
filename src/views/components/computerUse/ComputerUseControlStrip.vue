<template>
  <v-card class="cu-control-strip" density="compact">
    <v-card-text class="d-flex flex-column ga-2">
      <v-alert
        v-if="interruptedCount > 0"
        type="warning"
        variant="tonal"
        density="compact"
      >
        {{ t('computerUse.interrupted_notice', { count: interruptedCount }) }}
      </v-alert>

      <v-alert
        v-if="lastError"
        type="error"
        variant="tonal"
        density="compact"
      >
        {{ lastError }}
      </v-alert>

      <div class="d-flex align-center flex-wrap ga-2">
        <strong>{{ session.targetWindow?.title ?? t('computerUse.title') }}</strong>

        <v-chip size="x-small" :color="stateColor" variant="tonal">
          {{ session.state }}
        </v-chip>

        <v-chip size="x-small" variant="tonal">
          {{ session.plannerMode === 'visual' ? t('computerUse.planner_visual') : t('computerUse.planner_local_only') }}
        </v-chip>

        <v-chip size="x-small" :color="permissions.input ? 'primary' : 'warning'" variant="tonal">
          {{ permissions.input ? t('computerUse.permission_input_enabled') : t('computerUse.permission_locate_only') }}
        </v-chip>

        <span v-if="session.stopHotkey" class="text-caption text-medium-emphasis">
          {{ t('computerUse.stop_hotkey') }}: {{ session.stopHotkey }}
        </span>

        <v-spacer />

        <div class="d-flex ga-1">
          <v-btn
            v-if="isPausedOrHandoff"
            size="small"
            color="primary"
            variant="tonal"
            data-test="cu-resume"
            :loading="busy"
            :disabled="busy"
            @click="onResume"
          >
            {{ t('computerUse.resume') }}
          </v-btn>
          <v-btn
            v-else-if="isLive"
            size="small"
            variant="outlined"
            data-test="cu-pause"
            :loading="busy"
            :disabled="busy"
            @click="onPause"
          >
            {{ t('computerUse.pause') }}
          </v-btn>
          <v-btn
            v-if="isLive"
            size="small"
            color="warning"
            variant="outlined"
            data-test="cu-takeover"
            :loading="busy"
            :disabled="busy"
            @click="onTakeOver"
          >
            {{ t('computerUse.take_over') }}
          </v-btn>
          <v-btn
            v-if="session.state !== 'STOPPED' && session.state !== 'FAILED'"
            size="small"
            color="error"
            variant="flat"
            data-test="cu-stop"
            :loading="busy"
            :disabled="busy"
            @click="onStop"
          >
            {{ t('computerUse.stop') }}
          </v-btn>
        </div>
      </div>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  pauseComputerUseSession,
  resumeComputerUseSession,
  stopComputerUseSession,
} from "@/views/api/computerUse";
import type { ComputerUseSessionSummary } from "@/entityTypes/computerUseTypes";
import type { ComputerUsePermissionState } from "@/service/computerUse/ComputerUsePermissions";

const props = withDefaults(
  defineProps<{
    session: ComputerUseSessionSummary;
    permissions: ComputerUsePermissionState;
    interruptedCount?: number;
  }>(),
  { interruptedCount: 0 }
);

const emit = defineEmits<{
  (e: "updated", summary: ComputerUseSessionSummary): void;
}>();

const { t } = useI18n();
const busy = ref(false);
const lastError = ref("");

const isPausedOrHandoff = computed(
  () => props.session.state === "PAUSED" || props.session.state === "HANDOFF"
);
const isLive = computed(
  () =>
    props.session.state !== "STOPPED" &&
    props.session.state !== "FAILED" &&
    !isPausedOrHandoff.value
);
const stateColor = computed(() => {
  if (props.session.state === "READY") return "success";
  if (props.session.state === "PAUSED" || props.session.state === "HANDOFF") return "warning";
  if (props.session.state === "FAILED" || props.session.state === "STOPPED") return "error";
  return "primary";
});

async function runControl(op: () => Promise<ComputerUseSessionSummary>): Promise<void> {
  lastError.value = "";
  busy.value = true;
  try {
    emit("updated", await op());
  } catch (error) {
    lastError.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}

const onStop = (): Promise<void> =>
  runControl(() => stopComputerUseSession(props.session.sessionId));
const onPause = (): Promise<void> =>
  runControl(() => pauseComputerUseSession(props.session.sessionId, "user_request"));
const onTakeOver = (): Promise<void> =>
  runControl(() => pauseComputerUseSession(props.session.sessionId, "handoff"));
const onResume = (): Promise<void> =>
  runControl(() => resumeComputerUseSession(props.session.sessionId));
</script>

<style scoped>
.ga-1 { gap: 4px; }
.ga-2 { gap: 8px; }
</style>
