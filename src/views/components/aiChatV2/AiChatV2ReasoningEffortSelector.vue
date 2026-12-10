<template>
  <div
    class="reasoning-effort"
    data-testid="chat-reasoning-effort"
    :title="disabled ? unavailableHint : undefined"
  >
    <v-select
      :model-value="disabled ? 'default' : modelValue"
      :items="items"
      :disabled="disabled"
      :aria-label="label"
      :aria-description="disabled ? unavailableHint : undefined"
      density="compact"
      :variant="compact ? 'solo' : 'outlined'"
      :flat="compact"
      :prepend-inner-icon="compact ? 'mdi-brain' : undefined"
      :menu-props="compact ? { location: 'top start' } : undefined"
      hide-details
      :class="{ 'chat-composer-select': compact }"
      @update:model-value="onChange"
    >
      <template #selection="{ item }">
        <span class="chat-composer-select__label">
          {{ label }}<template v-if="!disabled"> · {{ item.title }}</template>
        </span>
      </template>
    </v-select>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import {
  isReasoningEffortSelection,
  useReasoningEffortItems,
  type ReasoningEffortSelection,
} from "@/views/utils/aiChatReasoningPreference";

const props = defineProps<{
  modelValue: ReasoningEffortSelection;
  compact?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  (event: "update:modelValue", value: ReasoningEffortSelection): void;
}>();
const { t } = useI18n();

const label = computed(() =>
  t("aiChatV2.reasoning_effort.label") || "Thinking intensity"
);
const unavailableHint = computed(() =>
  t("aiChatV2.reasoning_effort.unavailable") ||
  "Choose a model that supports thinking intensity."
);
const items = useReasoningEffortItems();

function onChange(value: unknown): void {
  if (!props.disabled && isReasoningEffortSelection(value)) {
    emit("update:modelValue", value);
  }
}
</script>

<style scoped>
.reasoning-effort {
  display: flex;
  max-inline-size: 100%;
  min-inline-size: 0;
}
</style>

<style scoped src="./composerSelect.css"></style>
