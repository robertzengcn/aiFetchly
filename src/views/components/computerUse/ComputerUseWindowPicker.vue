<template>
  <v-card>
    <v-card-title class="d-flex align-center">
      <span>{{ t('computerUse.title') }}</span>
      <v-chip size="x-small" class="ml-2" variant="tonal">
        {{ readiness }}
      </v-chip>
      <v-spacer />
      <v-btn
        size="small"
        variant="text"
        :loading="loading"
        data-test="cu-refresh-windows"
        @click="refresh"
      >
        {{ t('computerUse.refresh_windows') }}
      </v-btn>
    </v-card-title>

    <v-card-text>
      <v-alert v-if="lastError" type="error" variant="tonal" density="compact" class="mb-3">
        {{ lastError }}
      </v-alert>

      <div class="mb-3">
        <div class="text-caption mb-1">{{ t('computerUse.select_window') }}</div>
        <div v-if="windows.length === 0" class="text-caption text-medium-emphasis">
          {{ t('computerUse.no_windows') }}
        </div>
        <div v-for="win in windows" :key="win.windowId" class="d-flex align-center mb-1 ga-2">
          <v-btn
            size="small"
            :variant="selectedWindowId === win.windowId ? 'flat' : 'outlined'"
            :color="selectedWindowId === win.windowId ? 'primary' : undefined"
            :data-test="`select-window-${win.windowId}`"
            @click="selectedWindowId = win.windowId"
          >
            {{ win.title }} ({{ win.processName }})
          </v-btn>
        </div>
      </div>

      <div class="d-flex align-center ga-2 mb-3">
        <v-text-field
          v-model="stopHotkey"
          :label="t('computerUse.stop_hotkey')"
          density="compact"
          hide-details
        />
        <v-btn
          size="small"
          variant="outlined"
          data-test="cu-validate-hotkey"
          @click="onValidateHotkey"
        >
          {{ t('computerUse.validate_hotkey') }}
        </v-btn>
        <v-chip v-if="hotkeyValid !== null" size="x-small" :color="hotkeyValid ? 'success' : 'error'" variant="tonal">
          {{ hotkeyValid ? 'OK' : 'Invalid' }}
        </v-chip>
      </div>

      <v-switch
        :model-value="inputEnabled"
        :label="t('computerUse.permission_input_enabled')"
        @update:model-value="onToggleInput"
      />

      <v-btn
        color="primary"
        data-test="cu-start-session"
        :disabled="!selectedWindowId || starting"
        :loading="starting"
        @click="onStart"
      >
        {{ t('computerUse.start_session') }}
      </v-btn>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  getComputerUseGroundingReadiness,
  getComputerUseSettings,
  listComputerUseWindows,
  saveComputerUseSettings,
  startComputerUseSession,
  validateComputerUseHotkey,
} from "@/views/api/computerUse";
import {
  DEFAULT_COMPUTER_USE_STOP_HOTKEY,
  type ComputerUseSessionSummary,
  type ComputerUseWindowInfo,
  type GroundingReadiness,
} from "@/entityTypes/computerUseTypes";

const emit = defineEmits<{
  (e: "started", summary: ComputerUseSessionSummary): void;
}>();

const { t } = useI18n();
const windows = ref<ComputerUseWindowInfo[]>([]);
const selectedWindowId = ref<string | null>(null);
const stopHotkey = ref(DEFAULT_COMPUTER_USE_STOP_HOTKEY);
const hotkeyValid = ref<boolean | null>(null);
const inputEnabled = ref(true);
const readiness = ref<GroundingReadiness>("not_installed");
const loading = ref(false);
const starting = ref(false);
const lastError = ref("");

async function refresh(): Promise<void> {
  loading.value = true;
  lastError.value = "";
  try {
    const [list, settings, gr] = await Promise.all([
      listComputerUseWindows(),
      getComputerUseSettings(),
      getComputerUseGroundingReadiness(),
    ]);
    windows.value = list;
    stopHotkey.value = settings.stopHotkey;
    inputEnabled.value = settings.inputEnabled;
    readiness.value = gr;
    if (selectedWindowId.value && !list.some((w) => w.windowId === selectedWindowId.value)) {
      selectedWindowId.value = null;
    }
  } catch (error) {
    lastError.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function onValidateHotkey(): Promise<void> {
  lastError.value = "";
  try {
    const res = await validateComputerUseHotkey(stopHotkey.value);
    hotkeyValid.value = res.valid;
    if (res.valid) {
      await saveComputerUseSettings({ stopHotkey: stopHotkey.value });
    }
  } catch (error) {
    hotkeyValid.value = false;
    lastError.value = error instanceof Error ? error.message : String(error);
  }
}

async function onToggleInput(enabled: boolean | null): Promise<void> {
  if (enabled === null) return;
  lastError.value = "";
  try {
    const updated = await saveComputerUseSettings({ inputEnabled: enabled });
    inputEnabled.value = updated.inputEnabled;
  } catch (error) {
    lastError.value = error instanceof Error ? error.message : String(error);
  }
}

async function onStart(): Promise<void> {
  if (!selectedWindowId.value) return;
  lastError.value = "";
  starting.value = true;
  try {
    const summary = await startComputerUseSession(selectedWindowId.value);
    emit("started", summary);
  } catch (error) {
    lastError.value = error instanceof Error ? error.message : String(error);
  } finally {
    starting.value = false;
  }
}

onMounted(() => {
  void refresh();
});
</script>

<style scoped>
.ga-2 { gap: 8px; }
</style>
