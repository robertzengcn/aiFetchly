import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { describe, expect, it } from "vitest";
import WorkspaceRequiredCard from "@/views/components/aiChatV2/WorkspaceRequiredCard.vue";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import de from "@/views/lang/de";
import fr from "@/views/lang/fr";
import ja from "@/views/lang/ja";

const locales = { en, zh, es, de, fr, ja };
const slot = { template: "<div><slot /></div>" };

describe("WorkspaceRequiredCard", () => {
  it.each(Object.entries(locales))(
    "explains file access and retry only for file requests in %s",
    async (locale, messages): Promise<void> => {
      const { required } = messages.workspace;
      const i18n = createI18n({
        legacy: false, locale, messages: { [locale]: { workspace: { required } } },
      });
      const wrapper = mount(WorkspaceRequiredCard, {
        props: { conversationId: "files" },
        global: {
          plugins: [i18n],
          stubs: {
            VCard: slot, VCardText: slot, VCardItem: slot, VCardActions: slot,
            VBtn: { template: "<button><slot /></button>" }, VIcon: true, VSpacer: true,
          },
        },
      });
      expect(wrapper.text()).toContain(required.body);
      await wrapper.setProps({ fileRequest: true });
      expect(wrapper.text()).toContain(required.fileRequest);
      expect(wrapper.text()).toContain(required.pick);
      await wrapper.get("button").trigger("click");
      expect(wrapper.emitted("cancel")).toHaveLength(1);
      wrapper.unmount();
    }
  );
});
