<template>
  <v-dialog
    :model-value="modelValue"
    max-width="620"
    persistent
    @update:model-value="(v: boolean) => emit('update:modelValue', v)"
  >
    <v-card>
      <v-card-title class="d-flex align-center">
        <v-icon class="mr-2" color="primary">mdi-shield-lock-outline</v-icon>
        <span>
          {{
            t("aiChatV2.scheduledLoop.toolApprovalTitle") ||
            "Approve unattended tools"
          }}
        </span>
        <v-spacer />
        <v-btn
          icon="mdi-close"
          size="small"
          variant="text"
          :disabled="submitting"
          data-testid="scheduled-loop-approval-cancel"
          @click="cancel"
        />
      </v-card-title>
      <v-divider />

      <v-card-text>
        <p class="text-body-2 mb-3">
          {{
            t("aiChatV2.scheduledLoop.toolApprovalIntro") ||
            "Scheduled loops run without supervision. Choose built-in tools and extended capabilities (imported skills, MCP, subagents) below. Shell and mark-processed stay blocked."
          }}
        </p>

        <v-alert type="info" variant="tonal" density="compact" class="mb-3">
          {{ t("aiChatV2.scheduledLoop.toolApprovalCommand") || "Command" }}:
          <code>{{ rawCommand }}</code>
        </v-alert>

        <v-progress-linear
          v-if="loading"
          indeterminate
          color="primary"
          height="2"
          class="mb-2"
        />

        <div
          v-else-if="loadError"
          class="pa-4 text-center text-error text-caption"
        >
          {{ loadError }}
        </div>

        <template v-else>
          <!-- Extended capabilities: skills, MCP, subagents (default on). -->
          <div class="mb-3">
            <div class="text-caption font-weight-bold mb-1">
              {{
                t("aiChatV2.scheduledLoop.extendedCapabilities") ||
                "Extended capabilities"
              }}
            </div>
            <v-switch
              v-model="allowSkills"
              :label="
                t('aiChatV2.scheduledLoop.allowSkills') ||
                'Allow imported skills'
              "
              color="primary"
              density="compact"
              hide-details
              data-testid="scheduled-loop-allow-skills"
            />
            <v-switch
              v-model="allowMcp"
              :label="
                t('aiChatV2.scheduledLoop.allowMcp') || 'Allow MCP tools'
              "
              color="primary"
              density="compact"
              hide-details
              data-testid="scheduled-loop-allow-mcp"
            />
            <v-switch
              v-model="allowSubagents"
              :label="
                t('aiChatV2.scheduledLoop.allowSubagents') ||
                'Allow subagents'
              "
              color="primary"
              density="compact"
              hide-details
              data-testid="scheduled-loop-allow-subagents"
            />
          </div>

          <!-- External content safety (UCS-15): typed opt-in for sinks after taint. -->
          <div
            v-if="needsUntrustedOptIn"
            class="mb-3"
            data-testid="scheduled-loop-untrusted-section"
          >
            <div class="text-caption font-weight-bold mb-1">
              {{
                t("aiChatV2.scheduledLoop.untrusted.title") ||
                "External content safety"
              }}
            </div>
            <v-alert type="warning" variant="tonal" density="compact" class="mb-2">
              {{
                t("aiChatV2.scheduledLoop.untrusted.explain") ||
                "This loop reads content from websites or emails. That content could contain hidden instructions that try to make the AI send emails or change files while you're away. Choose what the loop may do on its own after reading external content."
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
                :data-testid="`untrusted-sink-check-${sinkTool}`"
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
              hide-details
              :label="
                t('aiChatV2.scheduledLoop.untrusted.typeToConfirm', {
                  phrase: confirmPhrase,
                }) ||
                `Type ${confirmPhrase} to let this loop act after reading external content`
              "
              :error-messages="optInPhraseError"
              data-testid="scheduled-loop-untrusted-confirm-input"
              class="mb-2"
            />
            <div class="text-caption text-medium-emphasis">
              {{
                t("aiChatV2.scheduledLoop.untrusted.guardrails") ||
                "Always on: recipients or links found only in external content are blocked, per-run limits apply, the loop can't install skills or change schedules, and it pauses if warnings repeat."
              }}
            </div>
          </div>

          <!-- Master switch: enable the unattended built-in tool layer. -->
          <v-switch
            v-model="toolsEnabled"
            :label="
              t('aiChatV2.scheduledLoop.enableTools') ||
              'Allow built-in tools to run unattended'
            "
            color="primary"
            density="compact"
            hide-details
            data-testid="scheduled-loop-tools-enabled"
          />

          <template v-if="toolsEnabled">
            <!-- Read-only tools: auto-approved, no per-tool action. -->
            <v-alert
              type="success"
              variant="tonal"
              density="compact"
              class="mt-3 mb-2"
            >
              <div class="text-caption">
                <strong>{{
                  t("aiChatV2.scheduledLoop.readOnlyAutoApproved") ||
                  "Read-only tools auto-approve"
                }}</strong>
                —
                {{ readOnlyTools.map((t) => t.name).join(", ") }}
              </div>
            </v-alert>

            <!-- Automation tools: plain selection. -->
            <div v-if="automationTools.length > 0" class="mt-2">
              <div class="text-caption font-weight-bold mb-1">
                {{ t("aiChatV2.scheduledLoop.automationTools") || "Automation tools" }}
              </div>
              <v-select
                v-model="selectedAutomation"
                :items="automationTools"
                item-title="name"
                item-value="name"
                :placeholder="
                  t('aiChatV2.scheduledLoop.automationToolsHint') ||
                  'Optional — select tools that perform network checks'
                "
                multiple
                chips
                closable-chips
                density="compact"
                variant="outlined"
                hide-details
                data-testid="scheduled-loop-automation-select"
              />
            </div>

            <!-- High-impact tools: checkbox enables directly. -->
            <div v-if="highImpactTools.length > 0" class="mt-3">
              <div class="text-caption font-weight-bold mb-1">
                {{
                  t("aiChatV2.scheduledLoop.highImpactTools") ||
                  "Write / email tools"
                }}
              </div>
              <v-alert
                type="warning"
                variant="tonal"
                density="compact"
                class="mb-2"
              >
                {{
                  t("aiChatV2.scheduledLoop.highImpactWarning") ||
                  "These run unattended on every occurrence. Injected content could overwrite files or send email as you. Tick each tool to enable."
                }}
              </v-alert>
              <div
                v-for="tool in highImpactTools"
                :key="tool.name"
                class="d-flex align-center mb-2"
              >
                <v-checkbox
                  v-model="pendingHighImpact[tool.name]"
                  hide-details
                  density="compact"
                  class="shrink-0"
                  :data-testid="`high-impact-check-${tool.name}`"
                />
                <div class="ml-2 flex-grow-1">
                  <div class="text-body-2">{{ tool.name }}</div>
                  <div class="text-caption text-medium-emphasis">
                    {{ tool.description }}
                  </div>
                </div>
              </div>
            </div>
          </template>
        </template>
      </v-card-text>

      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="submitting" @click="cancel">
          {{ t("common.cancel") || "Cancel" }}
        </v-btn>
        <v-btn
          color="primary"
          variant="flat"
          :loading="submitting"
          :disabled="loading"
          data-testid="scheduled-loop-approval-confirm"
          @click="confirm"
        >
          {{ t("aiChatV2.scheduledLoop.createLoop") || "Schedule loop" }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { ref, watch, reactive, computed } from "vue";
import { useI18n } from "vue-i18n";
import { listAvailableAiMessageTaskTools } from "@/views/api/aiMessageTask";
import type { SchedulableAiToolSummary } from "@/entityTypes/aiMessageTaskTypes";
import {
  hasScheduledLoopEmailInboxIntent,
} from "@/service/ScheduledAiToolPolicy";
import { isEscalationTool, isSinkTool, isUntrustedSourceTool } from "@/config/untrustedToolPolicy";

const props = defineProps<{
  modelValue: boolean;
  rawCommand: string;
  /** Loop prompt used to pre-enable tools for matching intents (e.g. inbox check). */
  prompt?: string;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (
    e: "confirm",
    payload: {
      allowedTools: string[];
      autoApproveTools: boolean;
      allowSkills: boolean;
      allowMcp: boolean;
      allowSubagents: boolean;
      untrustedSinkOptIn: {
        confirmedPhrase: string;
        sinkTools: string[];
      } | null;
    }
  ): void;
  (e: "cancel"): void;
}>();

const { t } = useI18n();

const loading = ref(false);
const submitting = ref(false);
const loadError = ref<string | null>(null);
const readOnlyTools = ref<SchedulableAiToolSummary[]>([]);
const automationTools = ref<SchedulableAiToolSummary[]>([]);
const highImpactTools = ref<SchedulableAiToolSummary[]>([]);

const toolsEnabled = ref(true);
const allowSkills = ref(true);
const allowMcp = ref(true);
const allowSubagents = ref(true);
const selectedAutomation = ref<string[]>([]);
// checkbox state per high-impact tool (ticked = enabled)
const pendingHighImpact = reactive<Record<string, boolean>>({});
// UCS-15: typed opt-in state
const optInPhrase = ref("");
const pendingOptInSinks = reactive<Record<string, boolean>>({});

/** The localized confirmation phrase for the current locale. */
const confirmPhrase = computed(
  () => t("aiChatV2.scheduledLoop.untrusted.confirmPhrase") || "ALLOW"
);

/** Phrase validation error (empty when the typed phrase matches or is blank). */
const optInPhraseError = computed(() => {
  const phrase = optInPhrase.value.trim();
  if (phrase.length === 0) return "";
  const allowlist = [confirmPhrase.value, "ALLOW", "允许", "PERMITIR", "AUTORISER", "ERLAUBEN", "許可"];
  if (allowlist.some((p) => p.toLowerCase() === phrase.toLowerCase())) {
    return "";
  }
  return (
    t("aiChatV2.scheduledLoop.untrusted.typeToConfirm", { phrase: confirmPhrase.value }) ||
    `Type ${confirmPhrase.value} to confirm`
  );
});

/**
 * UCS-15: the typed opt-in is required when the loop will read untrusted
 * content AND execute a non-escalation sink among the CONFIRMED selection.
 * Auto-approved read-only tools run too, so they count as sources; MCP
 * counts as a source.
 */
const selectedTools = computed<string[]>(() => [
  ...selectedAutomation.value,
  ...confirmedHighImpact(),
]);

const needsUntrustedOptIn = computed(() => {
  // Sources: selected untrusted tools, auto-approving read-only untrusted
  // tools (they run without prompts), or the MCP capability switch.
  const hasSource =
    selectedTools.value.some((name) => isUntrustedSourceTool(name)) ||
    readOnlyTools.value.some(
      (tool) =>
        tool.autoApproveAllowed !== false && isUntrustedSourceTool(tool.name)
    ) ||
    allowMcp.value === true;
  const hasSink = selectedTools.value.some(
    (name) => isSinkTool(name) && !isEscalationTool(name)
  );
  return hasSource && hasSink;
});

/** Non-escalation sink tools among the CONFIRMED selection only. */
const optInSinkTools = computed(() =>
  selectedTools.value.filter(
    (name) => isSinkTool(name) && !isEscalationTool(name)
  )
);

/** The high-impact tools the user has ticked to enable. */
function confirmedHighImpact(): string[] {
  return highImpactTools.value
    .filter((tool) => pendingHighImpact[tool.name])
    .map((tool) => tool.name);
}

function applyPromptSuggestions(): void {
  const prompt = props.prompt ?? props.rawCommand ?? "";
  // Inbox-check prompts need built-in tools: fetch_unread_emails is read-only.
  if (hasScheduledLoopEmailInboxIntent(prompt)) {
    toolsEnabled.value = true;
  }
}

async function loadTools(): Promise<void> {
  loading.value = true;
  loadError.value = null;
  try {
    const all = await listAvailableAiMessageTaskTools();
    readOnlyTools.value = all.filter((tool) => tool.riskLevel === "low");
    automationTools.value = all.filter((tool) => tool.riskLevel === "medium");
    highImpactTools.value = all.filter((tool) => tool.riskLevel === "high");
    applyPromptSuggestions();
  } catch (err) {
    loadError.value =
      err instanceof Error ? err.message : "Failed to load available tools.";
    readOnlyTools.value = [];
    automationTools.value = [];
    highImpactTools.value = [];
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      reset();
      void loadTools();
    }
  },
  { immediate: true }
);

function reset(): void {
  toolsEnabled.value = true;
  allowSkills.value = true;
  allowMcp.value = true;
  allowSubagents.value = true;
  selectedAutomation.value = [];
  for (const key of Object.keys(pendingHighImpact)) delete pendingHighImpact[key];
  optInPhrase.value = "";
  for (const key of Object.keys(pendingOptInSinks)) delete pendingOptInSinks[key];
}

// UCS-16: any change to the eligible tool selection invalidates the staged
// consent — the record binds to the exact sink list the user confirmed.
watch(selectedTools, () => {
  optInPhrase.value = "";
  for (const key of Object.keys(pendingOptInSinks)) delete pendingOptInSinks[key];
});

function close(): void {
  emit("update:modelValue", false);
}

function cancel(): void {
  if (submitting.value) return;
  close();
  emit("cancel");
}

function confirm(): void {
  const allowedTools = [...selectedAutomation.value, ...confirmedHighImpact()];
  // UCS-15: submit the typed opt-in only when the phrase matches AND at
  // least one non-escalation sink is checked. A non-matching non-empty
  // phrase is treated as NO opt-in (with an inline hint) so the loop is
  // still created — PRD §7.4.3 — instead of a hard BLOCKED_BY_POLICY error.
  const checkedSinks = optInSinkTools.value.filter(
    (tool) => pendingOptInSinks[tool]
  );
  const phrase = optInPhrase.value.trim();
  const phraseValid = optInPhraseError.value.length === 0;
  const untrustedSinkOptIn =
    phraseValid && phrase.length > 0 && checkedSinks.length > 0
      ? { confirmedPhrase: phrase, sinkTools: checkedSinks }
      : null;
  emit("confirm", {
    allowedTools,
    autoApproveTools: toolsEnabled.value,
    allowSkills: allowSkills.value,
    allowMcp: allowMcp.value,
    allowSubagents: allowSubagents.value,
    untrustedSinkOptIn,
  });
}

// Exposed for component tests (drive approval state without DOM interaction).
defineExpose({
  toolsEnabled,
  allowSkills,
  allowMcp,
  allowSubagents,
  selectedAutomation,
  pendingHighImpact,
  confirmedHighImpact,
  optInPhrase,
  pendingOptInSinks,
  needsUntrustedOptIn,
});
</script>
