import { computed, ref, watch, type ComputedRef, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import type {
  OpenAIModel,
  OpenAIReasoningEffort,
  OpenAIReasoningOptions,
} from "@/api/aiChatApi";

const EFFORT_STORAGE_KEY = "aiChatV2.reasoningEffort";
export const REASONING_EFFORT_LEVELS = ["low", "medium", "high"] as const;
export type ReasoningEffortSelection = OpenAIReasoningEffort | "default";

export function isReasoningEffortSelection(
  value: unknown
): value is ReasoningEffortSelection {
  return value === "default" || REASONING_EFFORT_LEVELS.some((level) => level === value);
}

export function useReasoningEffortItems(): ComputedRef<
  { value: ReasoningEffortSelection; title: string }[]
> {
  const { t } = useI18n();
  const labels = { default: "Model default", low: "Low", medium: "Medium", high: "High" };
  return computed(() =>
    (["default", ...REASONING_EFFORT_LEVELS] as const).map((value) => ({
      value,
      title: t(`aiChatV2.reasoning_effort.${value}`) || labels[value],
    }))
  );
}

export function useChatReasoningEffort(
  models: Readonly<Ref<OpenAIModel[]>>,
  requestModel: () => string | undefined
): {
  effort: Ref<ReasoningEffortSelection>;
  supportsEffort: Readonly<Ref<boolean>>;
  reasoning: Readonly<Ref<OpenAIReasoningOptions | undefined>>;
} {
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(EFFORT_STORAGE_KEY);
  } catch {
    // Storage is optional for this preference.
  }
  const effort = ref<ReasoningEffortSelection>(
    isReasoningEffortSelection(saved) ? saved : "default"
  );
  watch(effort, (value) => {
    try {
      window.localStorage.setItem(EFFORT_STORAGE_KEY, value);
    } catch {
      // Keep the in-memory preference when storage is unavailable.
    }
  });
  const supportsEffort = computed((): boolean => {
    const id = requestModel();
    return models.value.some(
      (model) => model.id === id && model.supports_reasoning_effort === true
    );
  });
  const reasoning = computed((): OpenAIReasoningOptions | undefined =>
    supportsEffort.value && effort.value !== "default"
      ? { enabled: true, effort: effort.value }
      : undefined
  );
  return { effort, supportsEffort, reasoning };
}

export const AI_CHAT_REASONING_VISIBLE_STORAGE_KEY = "aiChatV2.showReasoning";
export const AI_CHAT_REASONING_VISIBILITY_CHANGED_EVENT =
  "aifetchly:ai-chat-reasoning-visibility-changed";

export interface AiChatReasoningVisibilityChangedDetail {
  visible: boolean;
}

export function readAiChatReasoningVisible(): boolean {
  try {
    const stored = window.localStorage.getItem(
      AI_CHAT_REASONING_VISIBLE_STORAGE_KEY
    );
    return stored !== "false";
  } catch {
    return true;
  }
}

export function writeAiChatReasoningVisible(visible: boolean): void {
  try {
    window.localStorage.setItem(
      AI_CHAT_REASONING_VISIBLE_STORAGE_KEY,
      visible ? "true" : "false"
    );
  } catch {
    /* localStorage unavailable - keep the current in-memory UI state only. */
  }

  window.dispatchEvent(
    new CustomEvent<AiChatReasoningVisibilityChangedDetail>(
      AI_CHAT_REASONING_VISIBILITY_CHANGED_EVENT,
      { detail: { visible } }
    )
  );
}
