<template>
  <v-container fluid class="pa-0">
    <!-- Task Name -->
    <v-row>
      <v-col cols="12">
        <v-text-field
          v-model="formState.name"
          :label="t('schedule.ai_message_task_name') || 'Task Name'"
          :placeholder="t('schedule.ai_message_task_name_hint') || 'Enter a name for this AI message task'"
          density="compact"
          variant="outlined"
          :rules="[rules.required]"
          @update:model-value="emitChange"
        />
      </v-col>
    </v-row>

    <!-- AI Message -->
    <v-row>
      <v-col cols="12">
        <v-textarea
          v-model="formState.message"
          :label="t('schedule.ai_message_task_message') || 'AI Message'"
          :placeholder="t('schedule.ai_message_task_message_hint') || 'The prompt to send to the AI on each scheduled run'"
          rows="4"
          density="compact"
          variant="outlined"
          :rules="[rules.required]"
          @update:model-value="emitChange"
        />
      </v-col>
    </v-row>

    <!-- AI Model -->
    <v-row>
      <v-col cols="12">
        <div class="text-caption text-medium-emphasis mb-1">
          {{ t('schedule.ai_message_task_model') || 'AI Model' }}
        </div>
        <AiChatV2ModelSelector
          v-model="formState.model"
          :items="availableModels"
          :default-model="defaultModelId"
          :loading="modelsLoading"
          @update:model-value="emitChange"
        />
      </v-col>
    </v-row>

    <!-- Workspace path -->
    <v-row>
      <v-col cols="12">
        <v-text-field
          v-model="formState.workspacePath"
          :label="t('schedule.ai_message_task_workspace_path') || 'Workspace Path'"
          :placeholder="t('schedule.ai_message_task_workspace_path_hint') || 'Folder the scheduled AI message can use'"
          :hint="t('schedule.ai_message_task_workspace_path_hint') || 'Absolute folder the scheduled run uses as its workspace'"
          persistent-hint
          density="compact"
          variant="outlined"
          append-inner-icon="mdi-folder-open"
          :loading="pickingFolder"
          @click:append-inner="handlePickWorkspace"
          @update:model-value="emitChange"
        />
      </v-col>
    </v-row>

    <!-- Allowed Tools -->
    <v-row>
      <v-col cols="12">
        <v-select
          v-model="formState.allowedTools"
          :items="schedulableTools"
          item-title="name"
          item-value="name"
          :label="t('schedule.ai_message_task_allowed_tools') || 'Allowed Tools'"
          :placeholder="t('schedule.ai_message_task_allowed_tools_hint') || 'Select built-in tools the AI can use'"
          multiple
          chips
          closable-chips
          density="compact"
          variant="outlined"
          :loading="toolsLoading"
          :disabled="toolsLoading"
          @update:model-value="emitChange"
        >
          <template #chip="{ props: chipProps, item }">
            <v-chip
              v-bind="chipProps"
              :color="getRiskColor(item.raw.riskLevel)"
              size="small"
            >
              {{ item.raw.name }}
            </v-chip>
          </template>
          <template v-slot:item="{ props: itemProps, item }">
            <v-list-item v-bind="itemProps">
              <template v-slot:prepend>
                <v-chip
                  :color="getRiskColor(item.raw.riskLevel)"
                  size="x-small"
                  class="mr-2"
                >
                  {{ getRiskLabel(item.raw.riskLevel) }}
                </v-chip>
              </template>
              <v-list-item-subtitle class="text-caption">
                {{ item.raw.description }}
              </v-list-item-subtitle>
            </v-list-item>
          </template>
        </v-select>
      </v-col>
    </v-row>

    <!-- Auto-Approve Tools -->
    <v-row>
      <v-col cols="12">
        <v-switch
          v-model="formState.autoApproveTools"
          :label="t('schedule.ai_message_task_auto_approve') || 'Auto-Approve Tools'"
          color="warning"
          density="compact"
          hide-details
          @update:model-value="emitChange"
        />
        <v-alert
          v-if="formState.autoApproveTools"
          type="warning"
          variant="tonal"
          density="compact"
          class="mt-2"
        >
          {{ t('schedule.ai_message_task_auto_approve_warning') || 'Warning: Auto-approve allows unattended tool execution. Only select tools you trust.' }}
        </v-alert>
      </v-col>
    </v-row>

    <!-- Safety Limits (collapsible) -->
    <v-row>
      <v-col cols="12">
        <v-expansion-panels flat>
          <v-expansion-panel>
            <v-expansion-panel-title>
              <v-icon class="mr-2">mdi-shield-check</v-icon>
              {{ t('schedule.ai_message_task_safety_limits') || 'Safety Limits' }}
            </v-expansion-panel-title>
            <v-expansion-panel-text>
              <v-row>
                <v-col cols="12" md="4">
                  <v-text-field
                    v-model.number="formState.maxToolCalls"
                    :label="t('schedule.ai_message_task_max_tool_calls') || 'Max Tool Calls'"
                    type="number"
                    min="1"
                    density="compact"
                    variant="outlined"
                    @update:model-value="emitChange"
                  />
                </v-col>
                <v-col cols="12" md="4">
                  <v-text-field
                    v-model.number="formState.maxRuntimeMs"
                    :label="t('schedule.ai_message_task_max_runtime') || 'Max Runtime (ms)'"
                    type="number"
                    min="1000"
                    density="compact"
                    variant="outlined"
                    @update:model-value="emitChange"
                  />
                </v-col>
                <v-col cols="12" md="4">
                  <v-text-field
                    v-model.number="formState.maxContinueCalls"
                    :label="t('schedule.ai_message_task_max_continue_calls') || 'Max Continue Calls'"
                    type="number"
                    min="1"
                    density="compact"
                    variant="outlined"
                    @update:model-value="emitChange"
                  />
                </v-col>
              </v-row>
            </v-expansion-panel-text>
          </v-expansion-panel>
          <!-- UCS-15/16: typed opt-in for unattended sink execution after
               reading external content. Editor surface per PRD §10/UCS-15. -->
          <v-expansion-panel>
            <v-expansion-panel-title>
              <v-icon class="mr-2">mdi-shield-alert</v-icon>
              {{
                t("aiChatV2.scheduledLoop.untrusted.title") ||
                "External content safety"
              }}
            </v-expansion-panel-title>
            <v-expansion-panel-text>
              <template v-if="needsUntrustedOptIn">
                <v-alert type="warning" variant="tonal" density="compact" class="mb-2">
                  {{
                    t("aiChatV2.scheduledLoop.untrusted.explain") ||
                    "This loop reads content from websites or emails. That content could contain hidden instructions that try to make the AI send emails or change files while you're away."
                  }}
                </v-alert>
                <div
                  v-for="sinkTool in optInSinkTools"
                  :key="sinkTool"
                  class="d-flex align-center mb-1"
                >
                  <v-checkbox
                    v-model="pendingOptInSinks[sinkTool]"
                    hide-details
                    density="compact"
                    class="shrink-0"
                    :data-testid="`editor-untrusted-sink-check-${sinkTool}`"
                  />
                  <div class="ml-2 text-body-2">{{ sinkTool }}</div>
                </div>
                <div class="text-caption text-medium-emphasis mb-2">
                  {{
                    t("aiChatV2.scheduledLoop.untrusted.escalationNote") ||
                    "Escalation tools (installs, schedules, shell, proxy) always ask for confirmation after reading external content."
                  }}
                </div>
                <v-text-field
                  v-model="optInPhrase"
                  density="compact"
                  variant="outlined"
                  :label="
                    t('aiChatV2.scheduledLoop.untrusted.typeToConfirm', {
                      phrase: confirmPhrase,
                    }) ||
                    `Type ${confirmPhrase} to let this loop act after reading external content`
                  "
                  :error-messages="optInPhraseError"
                  data-testid="editor-untrusted-confirm-input"
                  class="mb-2"
                />
                <div class="text-caption text-medium-emphasis">
                  {{
                    t("aiChatV2.scheduledLoop.untrusted.guardrails") ||
                    "Always on: recipients or links found only in external content are blocked, per-run limits apply, the loop can't install skills or change schedules, and it pauses if warnings repeat."
                  }}
                </div>
              </template>
              <div v-else class="text-caption text-medium-emphasis">
                {{
                  t("aiChatV2.scheduledLoop.untrusted.explain") ||
                  "This loop reads content from websites or emails. That content could contain hidden instructions that try to make the AI send emails or change files while you're away."
                }}
              </div>
            </v-expansion-panel-text>
          </v-expansion-panel>
        </v-expansion-panels>
      </v-col>
    </v-row>
  </v-container>
</template>

<script setup lang="ts">
import { ref, onMounted, reactive, watch, computed } from "vue";
import { useI18n } from "vue-i18n";
import { listAvailableAiMessageTaskTools } from "@/views/api/aiMessageTask";
import { getOpenAIChatModels } from "@/views/api/aiChatV2";
import { AI_MESSAGE_TASK_DEFAULTS } from "@/entityTypes/aiMessageTaskTypes";
import type { SchedulableAiToolSummary } from "@/entityTypes/aiMessageTaskTypes";
import {
  isEscalationTool,
  isSinkTool,
  isUntrustedSourceTool,
} from "@/config/untrustedToolPolicy";
import type { OpenAIModel } from "@/api/aiChatApi";
import AiChatV2ModelSelector from "@/views/components/aiChatV2/AiChatV2ModelSelector.vue";
import { pickFolder } from "@/views/api/workspace";

const { t } = useI18n();

export interface AiMessageTaskFormState {
  name: string;
  message: string;
  systemPrompt: string;
  model: string;
  autoApproveTools: boolean;
  allowedTools: string[];
  maxToolCalls: number;
  maxRuntimeMs: number;
  maxContinueCalls: number;
  workspacePath: string;
}

interface Props {
  initialTaskData?: {
    name?: string;
    message?: string;
    system_prompt?: string;
    model?: string;
    allowed_tools_json?: string;
    auto_approve_tools?: boolean;
    max_tool_calls?: number;
    max_runtime_ms?: number;
    max_continue_calls?: number;
    workspace_path?: string | null;
  };
  isEdit?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  isEdit: false,
});

const emit = defineEmits<{
  (e: "change", formData: AiMessageTaskFormState | undefined): void;
}>();

// Parse allowed tools from JSON string
function parseAllowedTools(json?: string): string[] {
  if (!json) return [];
  try {
    return JSON.parse(json) as string[];
  } catch {
    return [];
  }
}

// Form state
const formState = reactive<AiMessageTaskFormState>({
  name: props.initialTaskData?.name ?? "",
  message: props.initialTaskData?.message ?? "",
  systemPrompt: props.initialTaskData?.system_prompt ?? "",
  model: props.initialTaskData?.model ?? AI_MESSAGE_TASK_DEFAULTS.model,
  autoApproveTools: props.initialTaskData?.auto_approve_tools ?? AI_MESSAGE_TASK_DEFAULTS.autoApproveTools,
  allowedTools: parseAllowedTools(props.initialTaskData?.allowed_tools_json),
  maxToolCalls: props.initialTaskData?.max_tool_calls ?? AI_MESSAGE_TASK_DEFAULTS.maxToolCalls,
  maxRuntimeMs: props.initialTaskData?.max_runtime_ms ?? AI_MESSAGE_TASK_DEFAULTS.maxRuntimeMs,
  maxContinueCalls: props.initialTaskData?.max_continue_calls ?? AI_MESSAGE_TASK_DEFAULTS.maxContinueCalls,
  workspacePath: props.initialTaskData?.workspace_path ?? "",
});

function taskDataKey(data: Props["initialTaskData"]): string {
  if (!data) return "";
  return [
    data.name ?? "",
    data.message ?? "",
    data.system_prompt ?? "",
    data.model ?? "",
    data.allowed_tools_json ?? "",
    String(data.auto_approve_tools ?? ""),
    String(data.max_tool_calls ?? ""),
    String(data.max_runtime_ms ?? ""),
    String(data.max_continue_calls ?? ""),
    data.workspace_path ?? "",
  ].join("\u0000");
}

const hydratedKey = ref(taskDataKey(props.initialTaskData));

function applyInitialTaskData(
  data: NonNullable<Props["initialTaskData"]>
): void {
  formState.name = data.name ?? "";
  formState.message = data.message ?? "";
  formState.systemPrompt = data.system_prompt ?? "";
  formState.model = data.model ?? AI_MESSAGE_TASK_DEFAULTS.model;
  formState.autoApproveTools =
    data.auto_approve_tools ?? AI_MESSAGE_TASK_DEFAULTS.autoApproveTools;
  formState.allowedTools = parseAllowedTools(data.allowed_tools_json);
  formState.maxToolCalls =
    data.max_tool_calls ?? AI_MESSAGE_TASK_DEFAULTS.maxToolCalls;
  formState.maxRuntimeMs =
    data.max_runtime_ms ?? AI_MESSAGE_TASK_DEFAULTS.maxRuntimeMs;
  formState.maxContinueCalls =
    data.max_continue_calls ?? AI_MESSAGE_TASK_DEFAULTS.maxContinueCalls;
  formState.workspacePath = data.workspace_path ?? "";
  emitChange();
}

// Hydrate once when the edit page finishes loading the task. A later
// pass of the same payload must not put removed tools back.
watch(
  () => props.initialTaskData,
  (newData) => {
    if (!newData) return;
    const key = taskDataKey(newData);
    if (key === hydratedKey.value) return;
    hydratedKey.value = key;
    applyInitialTaskData(newData);
  }
);

// Tools catalog
const schedulableTools = ref<SchedulableAiToolSummary[]>([]);
const toolsLoading = ref(false);
const pickingFolder = ref(false);

async function handlePickWorkspace(): Promise<void> {
  pickingFolder.value = true;
  try {
    const folder = await pickFolder();
    if (folder) {
      formState.workspacePath = folder;
      emitChange();
    }
  } catch (error: unknown) {
    console.error("Failed to pick workspace folder:", error);
  } finally {
    pickingFolder.value = false;
  }
}

// Models catalog
const availableModels = ref<OpenAIModel[]>([]);
const defaultModelId = ref<string | undefined>(undefined);
const modelsLoading = ref(false);

// Validation
const rules = {
  required: (value: string): boolean | string =>
    !!value?.trim() || (t('schedule.this_field_required') || 'This field is required'),
};

// Risk helpers
function getRiskColor(level: string): string {
  switch (level) {
    case "low": return "success";
    case "medium": return "warning";
    case "high": return "error";
    default: return "grey";
  }
}

function getRiskLabel(level: string): string {
  switch (level) {
    case "low": return t('schedule.ai_message_task_risk_low') || "Low";
    case "medium": return t('schedule.ai_message_task_risk_medium') || "Med";
    case "high": return t('schedule.ai_message_task_risk_high') || "High";
    default: return t('schedule.ai_message_task_risk_blocked') || "Blocked";
  }
}

function currentFormState(): AiMessageTaskFormState | undefined {
  if (!formState.name?.trim() || !formState.message?.trim()) {
    return undefined;
  }
  return {
    name: formState.name,
    message: formState.message,
    systemPrompt: formState.systemPrompt,
    model: formState.model,
    autoApproveTools: formState.autoApproveTools,
    allowedTools: [...formState.allowedTools],
    maxToolCalls: formState.maxToolCalls,
    maxRuntimeMs: formState.maxRuntimeMs,
    maxContinueCalls: formState.maxContinueCalls,
    workspacePath: formState.workspacePath,
  };
}

function emitChange(): void {
  emit("change", currentFormState());
}

// ---------------------------------------------------------------------------
// UCS-15/16: typed opt-in state for the task editor surface.
// ---------------------------------------------------------------------------
const optInPhrase = ref("");
const pendingOptInSinks = reactive<Record<string, boolean>>({});

const confirmPhrase = computed(
  () => t("aiChatV2.scheduledLoop.untrusted.confirmPhrase") || "ALLOW"
);

const optInPhraseError = computed(() => {
  const phrase = optInPhrase.value.trim();
  if (phrase.length === 0) return "";
  const allowlist = [
    confirmPhrase.value,
    "ALLOW",
    "允许",
    "PERMITIR",
    "AUTORISER",
    "ERLAUBEN",
    "許可",
  ];
  if (allowlist.some((p) => p.toLowerCase() === phrase.toLowerCase())) {
    return "";
  }
  return (
    t("aiChatV2.scheduledLoop.untrusted.typeToConfirm", {
      phrase: confirmPhrase.value,
    }) || `Type ${confirmPhrase.value} to confirm`
  );
});

const selectedTools = computed<string[]>(() => [...formState.allowedTools]);

const needsUntrustedOptIn = computed(() => {
  const hasSource = selectedTools.value.some((name) =>
    isUntrustedSourceTool(name)
  );
  const hasSink = selectedTools.value.some(
    (name) => isSinkTool(name) && !isEscalationTool(name)
  );
  return hasSource && hasSink;
});

const optInSinkTools = computed(() =>
  selectedTools.value.filter(
    (name) => isSinkTool(name) && !isEscalationTool(name)
  )
);

/** Validated opt-in payload for create/update, or null when not opted in. */
function buildOptInPayload():
  | { confirmedPhrase: string; sinkTools: string[] }
  | null {
  const checked = optInSinkTools.value.filter(
    (tool) => pendingOptInSinks[tool]
  );
  const phrase = optInPhrase.value.trim();
  if (phrase.length === 0 || checked.length === 0) return null;
  if (optInPhraseError.value.length > 0) return null;
  return { confirmedPhrase: phrase, sinkTools: checked };
}

defineExpose({
  getFormState: currentFormState,
  buildOptInPayload,
});

async function loadToolsCatalog(): Promise<void> {
  toolsLoading.value = true;
  try {
    const tools = await listAvailableAiMessageTaskTools();
    schedulableTools.value = tools.filter((tool) => tool.schedulable);
  } catch (error: unknown) {
    console.error("Failed to load tools catalog:", error);
  } finally {
    toolsLoading.value = false;
  }
}

async function loadModelsCatalog(): Promise<void> {
  modelsLoading.value = true;
  try {
    const resp = await getOpenAIChatModels();
    if (resp) {
      availableModels.value = resp.data ?? [];
      defaultModelId.value = resp.default_model;
    }
  } catch (error: unknown) {
    console.error("Failed to load models catalog:", error);
  } finally {
    modelsLoading.value = false;
  }
}

onMounted((): void => {
  // Model listing hits the provider and can be slow. It must not delay
  // the allowed-tools catalog or the first form snapshot.
  void loadToolsCatalog();
  void loadModelsCatalog();
  if (props.initialTaskData) {
    emitChange();
  }
});
</script>
