import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import AiChatV2ModelSelector from "@/views/components/aiChatV2/AiChatV2ModelSelector.vue";
import type { OpenAIModel } from "@/api/aiChatApi";
import type { ReasoningEffortSelection } from "@/views/utils/aiChatReasoningPreference";

/**
 * PRD §13.4/§18 (Definition of Done item 14): the model selector
 * distinguishes BOUNDED loading from a completed empty model list. Loading
 * shows the loading placeholder and no action; a settled empty list shows a
 * disabled selector with an accessible explanation and an inline
 * provider-settings action that does not change the toolbar row height.
 */

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      aiChatV2: {
        model_selector_label: "Model",
        model_loading: "Loading models…",
        model_none_available: "No models available",
        model_none_hint: "No usable model is configured.",
        model_open_settings: "Open provider settings",
        model_auto: "Auto",
        reasoning_effort: {
          label: "Thinking intensity",
          unavailable: "Choose a model that supports thinking intensity.",
          default: "Model default",
          low: "Low",
          medium: "Medium",
          high: "High",
        },
      },
    },
  },
});

const models: OpenAIModel[] = [
  { id: "provider/gpt-x", context_size: 128_000 } as OpenAIModel,
];

function mountSelector(props: {
  items: OpenAIModel[];
  modelValue?: string;
  reasoningEffort?: ReasoningEffortSelection;
  compact?: boolean;
  loading?: boolean;
  noModels?: boolean;
}) {
  return mount(AiChatV2ModelSelector, {
    props: { modelValue: undefined, ...props },
    global: {
      plugins: [i18n],
      stubs: {
        VSelect: {
          name: "VSelect",
          props: [
            "modelValue",
            "items",
            "menu",
            "placeholder",
            "disabled",
            "loading",
            "ariaLabel",
            "variant",
            "prependInnerIcon",
            "menuProps",
          ],
          emits: ["update:modelValue", "update:menu"],
          template: `
            <div class="stub-select" :aria-label="ariaLabel" :data-variant="variant"
              :data-icon="prependInnerIcon" :data-disabled="disabled ? '' : undefined">
              {{ modelValue ?? placeholder }}
              <template v-if="menu">
                <slot name="prepend-item" />
                <slot v-for="item in items" :key="item.value" name="item"
                  :item="{ raw: item, value: item.value }"
                  :props="{ title: item.title, onClick: () => $emit('update:menu', false) }"
                />
              </template>
            </div>
          `,
        },
        VBtn: {
          props: ["ariaLabel", "title"],
          emits: ["click"],
          template:
            '<button class="stub-btn" :aria-label="ariaLabel" :title="title" @click="$emit(\'click\', $event)"><slot /></button>',
        },
        VIcon: true,
        VListItem: {
          props: ["title"],
          template: '<button type="button">{{ title }}<slot name="append" /></button>',
        },
        VListItemSubtitle: true,
        VChip: true,
      },
    },
  });
}

describe("AiChatV2ModelSelector no-model action state (PRD §13.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the loading placeholder and no settings action while loading", () => {
    const wrapper = mountSelector({ items: [], loading: true });
    expect(wrapper.text()).toContain("Loading models…");
    expect(wrapper.find('[data-testid="model-open-settings"]').exists()).toBe(
      false
    );
  });

  it("shows a disabled selector with an explanation and settings action once loading completes empty", async () => {
    const wrapper = mountSelector({ items: [], noModels: true });
    expect(wrapper.text()).toContain("No models available");
    // Accessible explanation lives on the wrapper (title + aria-label).
    expect(wrapper.attributes("title")).toContain(
      "No usable model is configured."
    );
    expect(wrapper.attributes("aria-label")).toContain(
      "No usable model is configured."
    );

    const action = wrapper.get('[data-testid="model-open-settings"]');
    expect(action.attributes("aria-label")).toBe("Open provider settings");
    await action.trigger("click");
    expect(wrapper.emitted("open-settings")).toHaveLength(1);
  });

  it("marks compatible models in the menu while leaving unresolved Auto unmarked", () => {
    const wrapper = mountSelector({
      items: [
        { ...models[0], id: "gpt-5", supports_reasoning_effort: true },
        models[0],
      ],
      compact: true,
    });
    expect(wrapper.getComponent({ name: "VSelect" }).props("items")).toEqual([
      expect.objectContaining({ value: "auto", supportsReasoningEffort: false }),
      expect.objectContaining({ value: "gpt-5", supportsReasoningEffort: true }),
      expect.objectContaining({ value: "provider/gpt-x", supportsReasoningEffort: false }),
    ]);
  });

  it("shows thinking intensity on the right and updates it with the selected model", async () => {
    const wrapper = mountSelector({
      items: [
        { ...models[0], id: "gpt-5", supports_reasoning_effort: true },
        models[0],
      ],
      modelValue: "auto",
      compact: true,
      reasoningEffort: "default",
    });
    const select = wrapper.getComponent({ name: "VSelect" });
    expect(select.props("menuProps")).toMatchObject({ minWidth: 240 });
    expect(select.props("menuProps").contentClass).toBeUndefined();
    select.vm.$emit("update:menu", true);
    await flushPromises();
    expect(wrapper.find('[data-testid="chat-reasoning-effort"]').exists()).toBe(
      false
    );

    const compatible = wrapper
      .findAll('[role="option"]')
      .find((option) => option.text().includes("gpt-5"));
    expect(compatible).toBeDefined();
    await compatible?.trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([["gpt-5"]]);
    expect(select.props("menu")).toBe(true);
    await wrapper.setProps({ modelValue: "gpt-5" });
    const group = wrapper.get('[data-testid="chat-reasoning-effort"]');
    expect(group.text()).toContain("High");
    expect(select.props("menuProps")).toMatchObject({
      minWidth: 440,
      contentClass: "v2-model-selector-menu v2-model-selector-menu--effort",
    });

    const plain = wrapper
      .findAll('[role="option"]')
      .find((option) => option.text().includes("gpt-x"));
    await plain?.trigger("click");
    expect(select.props("menu")).toBe(true);
    await wrapper.setProps({ modelValue: "provider/gpt-x" });
    expect(wrapper.find('[data-testid="chat-reasoning-effort"]').exists()).toBe(
      false
    );
    expect(select.props("menuProps").contentClass).toBeUndefined();

    await wrapper.setProps({ modelValue: "gpt-5" });
    const restored = wrapper.get('[data-testid="chat-reasoning-effort"]');
    const high = restored
      .findAll("button")
      .find((button) => button.text() === "High");
    expect(high).toBeDefined();
    await high?.trigger("click");
    expect(wrapper.emitted("update:reasoningEffort")).toEqual([["high"]]);
    expect(select.props("menu")).toBe(false);
  });

  it("hides the settings action when models exist", () => {
    const wrapper = mountSelector({ items: models });
    wrapper.setProps({ modelValue: models[0].id });
    return flushPromises().then(() => {
      expect(
        wrapper.find('[data-testid="model-open-settings"]').exists()
      ).toBe(false);
      expect(wrapper.attributes("title")).toBeUndefined();
      expect(wrapper.text()).not.toContain("No models available");
    });
  });

  it("uses a compact, named composer control and emits the full model id", async () => {
    const wrapper = mountSelector({ items: models, compact: true });
    const select = wrapper.get('[data-testid="chat-model-selector"]');
    expect(select.attributes("data-variant")).toBe("solo");
    expect(select.attributes("data-icon")).toBe("mdi-chip");
    expect(select.attributes("aria-label")).toBe("Model");
    wrapper
      .getComponent({ name: "VSelect" })
      .vm.$emit("update:modelValue", models[0].id);
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")).toEqual([[models[0].id]]);
  });

  it("lets the compact control open settings when a saved model is unavailable", async () => {
    const wrapper = mountSelector({
      items: [],
      modelValue: models[0].id,
      noModels: true,
      compact: true,
    });
    const select = wrapper.get('[data-testid="chat-model-selector"]');
    expect(select.attributes("data-disabled")).toBe("");
    expect(select.text()).toBe("No models available");
    await wrapper.get('[data-testid="model-open-settings"]').trigger("click");
    expect(wrapper.emitted("open-settings")).toEqual([[]]);
  });

  it("preserves the outlined control for form callers", () => {
    const wrapper = mountSelector({ items: models });
    expect(wrapper.get(".stub-select").attributes("data-variant")).toBe("outlined");
  });
});
