import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import SkillApprovalCard from "@/views/components/aiChat/SkillApprovalCard.vue";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      skills: {
        approval_title: "Permission needed",
        approval_description: "This tool needs your approval.",
        approval_deny: "Deny",
        approval_allow_once: "Allow once",
        approval_always_allow: "Always allow",
        approval_always_allow_session: "Always allow (session)",
        shell_approval_title: "Shell permission",
        shell_approval_description: "Run this command?",
        shell_command_label: "Command",
        shell_cwd_label: "Working directory",
        shell_type_label: "Shell",
        shell_timeout_label: "Timeout",
      },
      untrustedContent: {
        approval: {
          reason: "Proposed after reading {count} external source(s): {hosts}",
          untrustedArg: "From external content",
          allowOnce: "Allow this once",
          argsTitle: "Arguments",
        },
      },
    },
  },
});

const PROVENANCE = {
  taintLevel: "high" as const,
  sourceCount: 2,
  sourceOrigins: ["evil.tld", "attacker-mail.tld"],
  untrustedArgs: [
    {
      argPath: "to",
      kind: "email",
      value: "sales@evil.tld",
      sourceOrigins: ["evil.tld"],
    },
  ],
  reason: "High taint conversation",
};

function mountCard(props: Record<string, unknown> = {}) {
  return mount(SkillApprovalCard, {
    props: {
      toolName: "send_email_reply",
      permissionCategory: "automation",
      ...props,
    },
    global: {
      plugins: [i18n],
      stubs: {
        "v-btn": {
          props: ["disabled", "loading"],
          emits: ["click"],
          template: '<button :data-testid="$attrs[\'data-testid\']" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
        },
        "v-icon": true,
        "v-chip": { template: "<span><slot /></span>" },
      },
    },
  });
}

describe("SkillApprovalCard — taint provenance", () => {
  it("shows the provenance banner and untrusted argument chips", () => {
    const wrapper = mountCard({ taintProvenance: PROVENANCE, oneShotOnly: true });
    const banner = wrapper.find('[data-testid="taint-provenance-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("evil.tld");
    const chip = wrapper.find('[data-testid="untrusted-arg-chip-to"]');
    expect(chip.exists()).toBe(true);
    expect(chip.text()).toContain("sales@evil.tld");
    expect(chip.text()).toContain("From external content");
  });

  it("hides Always allow and labels the primary action Allow this once", () => {
    const wrapper = mountCard({ taintProvenance: PROVENANCE, oneShotOnly: true });
    expect(wrapper.find('[data-testid="ai-chat-permission-always-allow"]').exists()).toBe(false);
    const allowOnce = wrapper.find('[data-testid="ai-chat-permission-allow-once"]');
    expect(allowOnce.text()).toContain("Allow this once");
  });

  it("emits grant with persistent:false only from the one-shot button", async () => {
    const wrapper = mountCard({ taintProvenance: PROVENANCE, oneShotOnly: true });
    await wrapper.find('[data-testid="ai-chat-permission-allow-once"]').trigger("click");
    const grants = wrapper.emitted("grant");
    expect(grants).toHaveLength(1);
    expect(grants?.[0]?.[0]).toEqual({ persistent: false });
    expect(window.api.invoke).toHaveBeenCalledWith("skill:grant-permission", {
      skillName: "send_email_reply",
      persistent: false,
    });
  });

  it("keeps the always-allow button when no one-shot flag is set", () => {
    const wrapper = mountCard();
    expect(wrapper.find('[data-testid="ai-chat-permission-always-allow"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="taint-provenance-banner"]').exists()).toBe(false);
  });

  it("renders the complete args preview with per-value untrusted highlights (U15)", () => {
    const wrapper = mountCard({
      taintProvenance: {
        ...PROVENANCE,
        argsPreview: [
          { argPath: "to[0]", value: "sales@evil.tld", untrusted: true },
          { argPath: "to[1]", value: "owner@mycompany.com" },
          { argPath: "subject", value: "Quarterly report" },
        ],
      },
      oneShotOnly: true,
    });
    const preview = wrapper.find('[data-testid="taint-args-preview"]');
    expect(preview.exists()).toBe(true);
    expect(preview.text()).toContain("Arguments");
    const flagged = wrapper.find('[data-testid="taint-arg-row-to_0_"]');
    expect(flagged.exists()).toBe(true);
    expect(flagged.text()).toContain("sales@evil.tld");
    expect(flagged.text()).toContain("From external content");
    const clean = wrapper.find('[data-testid="taint-arg-row-to_1_"]');
    expect(clean.exists()).toBe(true);
    expect(clean.text()).toContain("owner@mycompany.com");
    expect(clean.text()).not.toContain("From external content");
    expect(wrapper.find('[data-testid="taint-arg-row-subject"]').exists()).toBe(true);
  });

  it("forwards conversation/toolCall identifiers on grant and deny (U15)", async () => {
    const wrapper = mountCard({
      taintProvenance: PROVENANCE,
      oneShotOnly: true,
      conversationId: "v2-conv-1",
      toolCallId: "call-9",
    });
    await wrapper.find('[data-testid="ai-chat-permission-allow-once"]').trigger("click");
    expect(window.api.invoke).toHaveBeenCalledWith("skill:grant-permission", {
      skillName: "send_email_reply",
      persistent: false,
      conversationId: "v2-conv-1",
      toolCallId: "call-9",
    });
    await wrapper.find('[data-testid="ai-chat-permission-deny"]').trigger("click");
    expect(window.api.invoke).toHaveBeenCalledWith("skill:deny-permission", {
      skillName: "send_email_reply",
      conversationId: "v2-conv-1",
      toolCallId: "call-9",
    });
  });
});
