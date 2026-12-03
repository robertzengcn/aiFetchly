<template>
  <div
    class="v2-model-selector"
    :class="{ 'v2-model-selector--compact': compact }"
    :title="noModels ? noModelsHint : undefined"
    :aria-label="noModels ? noModelsHint : undefined"
  >
    <v-select
      :model-value="displayModelValue"
      v-model:menu="menuOpen"
      :items="selectItems"
      item-value="value"
      item-title="title"
      :placeholder="
        loading
          ? t('aiChatV2.model_loading') || 'Loading models…'
          : t('aiChatV2.model_none_available') || 'No models available'
      "
      density="compact"
      :variant="compact ? 'solo' : 'outlined'"
      :flat="compact"
      :prepend-inner-icon="compact ? 'mdi-chip' : undefined"
      :menu-icon="compact ? 'mdi-chevron-down' : undefined"
      :menu-props="menuProps"
      hide-details
      :disabled="disabled || (compact && (noModels || loading))"
      :loading="loading"
      :aria-label="t('aiChatV2.model_selector_label') || 'Model'"
      :aria-busy="compact && loading ? true : undefined"
      :data-testid="compact ? 'chat-model-selector' : undefined"
      class="v2-model-selector__select"
      :class="{
        'chat-composer-select': compact,
        'v2-model-selector__select--status': compact && (loading || noModels),
      }"
      @update:model-value="onChange"
    >
      <template v-if="compact" #selection="{ item }">
        <span class="chat-composer-select__label" :title="item.title">{{ item.title }}</span>
      </template>
      <template v-if="showEffortPanel" #prepend-item>
        <div
          ref="effortGroup"
          class="v2-model-selector__effort"
          role="group"
          :aria-label="effortLabel"
          data-testid="chat-reasoning-effort"
          @keydown.tab.stop
        >
          <div class="v2-model-selector__effort-label">{{ effortLabel }}</div>
          <div class="v2-model-selector__effort-options">
            <v-btn
              v-for="option in effortOptions"
              :key="option.value"
              size="small"
              :aria-pressed="reasoningEffort === option.value"
              :variant="reasoningEffort === option.value ? 'tonal' : 'text'"
              @click.stop="onEffortChange(option.value)"
            >
              {{ option.title }}
            </v-btn>
          </div>
        </div>
      </template>
      <template #item="{ item, props: itemProps }">
        <v-list-item
          v-bind="reasoningEffort !== undefined
            ? { ...itemProps, onClick: () => onModelSelected(item.value) }
            : itemProps"
          role="option"
          :aria-selected="item.value === displayModelValue"
        >
          <template #append>
            <v-chip
              v-if="item.raw.isFree"
              size="x-small"
              color="success"
              variant="flat"
              class="ml-2"
            >
              {{ t('aiChatV2.model_free') || 'Free' }}
            </v-chip>
          </template>
          <v-list-item-subtitle
            v-if="item.raw.subtitle"
            class="text-caption text-grey"
          >
            {{ item.raw.subtitle }}
          </v-list-item-subtitle>
          <v-list-item-subtitle
            v-else-if="item.raw.contextSize"
            class="text-caption text-grey"
          >
            {{ formatContextSize(item.raw.contextSize) }}
          </v-list-item-subtitle>
        </v-list-item>
      </template>
    </v-select>
    <!--
      Actionable no-model state (PRD §13.4/§18): once loading has COMPLETED
      with no usable model, an inline provider-settings action replaces the
      dead end. The icon button keeps the toolbar row height unchanged.
    -->
    <v-btn
      v-if="noModels && !loading"
      icon
      size="x-small"
      variant="text"
      class="v2-model-selector__settings"
      data-testid="model-open-settings"
      :aria-label="t('aiChatV2.model_open_settings') || 'Open provider settings'"
      :title="t('aiChatV2.model_open_settings') || 'Open provider settings'"
      @click.stop="emit('open-settings')"
    >
      <v-icon size="small">mdi-cog-outline</v-icon>
    </v-btn>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { OpenAIModel } from "@/api/aiChatApi";
import {
  useReasoningEffortItems,
  type ReasoningEffortSelection,
} from "@/views/utils/aiChatReasoningPreference";

const props = defineProps<{
  modelValue: string | undefined;
  items: OpenAIModel[];
  compact?: boolean;
  /** Server-reported default model id; shown as the resolved target of "Auto". */
  defaultModel?: string;
  /**
   * Provide the value to show thinking levels in a column on the right
   * of the model menu. The column appears only for a model that supports it.
   */
  reasoningEffort?: ReasoningEffortSelection;
  disabled?: boolean;
  loading?: boolean;
  /** Loading has COMPLETED with no usable model (PRD §13.4 action state). */
  noModels?: boolean;
}>();
const emit = defineEmits<{
  (e: "update:modelValue", value: string): void;
  (e: "update:reasoningEffort", value: ReasoningEffortSelection): void;
  (e: "open-settings"): void;
}>();
const { t } = useI18n();
const menuOpen = ref(false);
const effortGroup = ref<HTMLElement | null>(null);
const effortLabel = computed(() =>
  t("aiChatV2.reasoning_effort.label") || "Thinking intensity"
);
const effortOptions = useReasoningEffortItems();

const noModelsHint = computed(
  () =>
    t("aiChatV2.model_none_hint") ||
    "No usable model is configured. Open provider settings."
);

interface ModelSelectItem {
  value: string;
  title: string;
  contextSize?: number;
  subtitle?: string;
  isFree?: boolean;
  supportsReasoningEffort?: boolean;
}

/** Sentinel matching the parent's AUTO_MODEL_VALUE. */
const AUTO_MODEL_VALUE = "auto";

const displayModelValue = computed((): string | undefined => {
  if (!props.compact) return props.modelValue;
  if (props.loading || props.noModels) return undefined;
  return props.modelValue ?? AUTO_MODEL_VALUE;
});

/** Show the provider-independent model name without changing its submitted id. */
const getDisplayModelName = (modelId: string): string => {
  const separatorIndex = modelId.lastIndexOf("/");
  return separatorIndex >= 0 ? modelId.slice(separatorIndex + 1) : modelId;
};

const selectItems = computed<ModelSelectItem[]>(() => {
  const modelItems = (props.items ?? [])
    .filter((m) => m && typeof m.id === "string" && m.id.length > 0)
    .map((m) => ({
      value: m.id,
      title: getDisplayModelName(m.id),
      contextSize: m.context_size,
      isFree: m.is_free === true,
      supportsReasoningEffort: m.supports_reasoning_effort === true,
    }));
  // Resolve the context size for "Auto" from the default model's entry so
  // the dropdown shows the same context info as the concrete model.
  const defaultEntry = props.defaultModel
    ? (props.items ?? []).find((m) => m.id === props.defaultModel)
    : undefined;
  const autoSubtitle = props.defaultModel
    ? `${t("aiChatV2.model_auto_default") || "Default"}: ${getDisplayModelName(props.defaultModel)}`
    : t("aiChatV2.model_auto") || "Auto";
  return [
    {
      value: AUTO_MODEL_VALUE,
      title: t("aiChatV2.model_auto") || "Auto",
      subtitle: autoSubtitle,
      contextSize: defaultEntry?.context_size,
      supportsReasoningEffort: defaultEntry?.supports_reasoning_effort === true,
    },
    ...modelItems,
  ];
});

const onChange = (value: unknown): void => {
  if (typeof value === "string" && value.length > 0) {
    emit("update:modelValue", value);
  }
};

const selectedSupportsEffort = computed(() =>
  selectItems.value.some(
    (item) => item.value === displayModelValue.value && item.supportsReasoningEffort
  )
);

const showEffortPanel = computed(
  () => props.reasoningEffort !== undefined && selectedSupportsEffort.value
);

const menuProps = computed(() => {
  if (!props.compact) return undefined;
  const withEffort = showEffortPanel.value;
  return {
    location: "top start" as const,
    minWidth: withEffort ? 440 : 240,
    maxHeight: withEffort ? 360 : undefined,
    contentClass: withEffort
      ? "v2-model-selector-menu v2-model-selector-menu--effort"
      : undefined,
  };
});

function modelSupportsEffort(value: string): boolean {
  return selectItems.value.some(
    (item) => item.value === value && item.supportsReasoningEffort
  );
}

function onModelSelected(value: string): void {
  onChange(value);
  // Keep the menu open so the right-hand intensity column can update.
  menuOpen.value = true;
  void nextTick(() => {
    if (!modelSupportsEffort(value)) return;
    effortGroup.value
      ?.querySelector<HTMLElement>('button[aria-pressed="true"]')
      ?.focus();
  });
}

function onEffortChange(value: ReasoningEffortSelection): void {
  emit("update:reasoningEffort", value);
  menuOpen.value = false;
}

const formatContextSize = (tokens: number): string => {
  if (tokens >= 1000) {
    const k = tokens / 1000;
    return k % 1 === 0 ? `${k}K context` : `${k.toFixed(1)}K context`;
  }
  return `${tokens} context`;
};
</script>

<style scoped>
.v2-model-selector {
  display: flex;
  align-items: center;
}
.v2-model-selector__effort {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  background: rgb(var(--v-theme-surface));
}
.v2-model-selector__effort-label {
  font-size: 0.8125rem;
  font-weight: 600;
}
.v2-model-selector__effort-options {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
}
.v2-model-selector__effort-options :deep(.v-btn) {
  justify-content: flex-start;
  width: 100%;
}
.v2-model-selector__select {
  min-width: 130px;
  max-width: 200px;
}
.v2-model-selector--compact {
  min-inline-size: 0;
  max-inline-size: 100%;
}
.v2-model-selector--compact .v2-model-selector__select {
  min-inline-size: 0;
  max-inline-size: min(100%, 13rem);
}
.v2-model-selector--compact .v2-model-selector__select--status {
  inline-size: 12rem;
}
.v2-model-selector__select--status :deep(.v-field__input > input) {
  align-self: center;
  text-overflow: ellipsis;
}
.v2-model-selector__settings {
  margin-left: 2px;
  /* PRD §16.4: interaction targets at least 40x40. */
  min-width: 40px;
  min-height: 40px;
}
</style>

<style scoped src="./composerSelect.css"></style>

<style>
/* The menu is teleported, so this layout cannot live in scoped CSS. */
.v2-model-selector-menu--effort .v-list {
  position: relative;
  min-block-size: 13rem;
  padding-inline-end: 11.75rem;
}
.v2-model-selector-menu--effort .v-list > .v2-model-selector__effort {
  position: absolute;
  z-index: 2;
  inset-block: 0;
  inset-inline-end: 0;
  inline-size: 11.5rem;
  overflow: auto;
  border-inline-start: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}
</style>
