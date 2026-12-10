import { expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import AiChatV2ReasoningEffortSelector from "@/views/components/aiChatV2/AiChatV2ReasoningEffortSelector.vue";
import zh from "@/views/lang/zh";

it("labels the thinking levels in the current language and emits the user's choice", async () => {
  const wrapper = mount(AiChatV2ReasoningEffortSelector, {
    props: { modelValue: "default", compact: true },
    global: {
      plugins: [createI18n({ legacy: false, locale: "zh", messages: { zh } })],
      stubs: {
        VSelect: {
          props: ["items", "modelValue", "disabled"],
          emits: ["update:modelValue"],
          template: `
            <select :value="modelValue" :disabled="disabled" @change="$emit('update:modelValue', $event.target.value)">
              <option v-for="item in items" :key="item.value" :value="item.value">
                {{ item.title }}
              </option>
            </select>
          `,
        },
      },
    },
  });

  const select = wrapper.get("select");
  expect(select.attributes("aria-label")).toBe("思考强度");
  expect(wrapper.findAll("option").map((option) => option.text())).toEqual([
    "模型默认", "低", "中", "高",
  ]);

  await select.setValue("high");
  expect(wrapper.emitted("update:modelValue")).toEqual([["high"]]);

  await wrapper.setProps({ disabled: true });
  expect(select.attributes("disabled")).toBeDefined();
  expect(select.attributes("aria-description")).toBe("请选择支持调节思考强度的模型。");
});
