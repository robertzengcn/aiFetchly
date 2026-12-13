import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import ScheduledLoopToolApprovalDialog from "@/views/components/aiChatV2/ScheduledLoopToolApprovalDialog.vue";
import type { SchedulableAiToolSummary } from "@/entityTypes/aiMessageTaskTypes";

vi.mock("@/views/api/aiMessageTask", () => ({
  listAvailableAiMessageTaskTools: vi.fn(),
}));

import { listAvailableAiMessageTaskTools } from "@/views/api/aiMessageTask";

const mockedList = vi.mocked(listAvailableAiMessageTaskTools);

function tool(overrides: Partial<SchedulableAiToolSummary>): SchedulableAiToolSummary {
  return {
    name: "tool_x",
    description: "A tool",
    permissionCategory: "automation",
    source: "built-in",
    requiresConfirmation: false,
    schedulable: true,
    autoApproveAllowed: true,
    riskLevel: "medium",
    ...overrides,
  };
}

const TOOLS: SchedulableAiToolSummary[] = [
  tool({
    name: "read_url_content",
    riskLevel: "medium",
    isUntrustedSource: true,
  }),
  tool({
    name: "send_email_reply",
    riskLevel: "high",
    isSink: true,
  }),
  tool({
    name: "file_write",
    riskLevel: "high",
    isSink: true,
  }),
  tool({
    name: "create_schedule",
    riskLevel: "high",
    isSink: true,
    isEscalation: true,
  }),
];

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      common: { cancel: "Cancel" },
      aiChatV2: {
        scheduledLoop: {
          toolApprovalTitle: "Approve unattended tools",
          toolApprovalIntro: "intro",
          toolApprovalCommand: "Command",
          extendedCapabilities: "Extended capabilities",
          allowSkills: "Allow imported skills",
          allowMcp: "Allow MCP tools",
          allowSubagents: "Allow subagents",
          enableTools: "Allow built-in tools to run unattended",
          readOnlyAutoApproved: "Read-only tools auto-approve",
          automationTools: "Automation tools",
          automationToolsHint: "hint",
          highImpactTools: "Write / email tools",
          highImpactWarning: "warning",
          createLoop: "Schedule loop",
          untrusted: {
            title: "External content safety",
            explain: "This loop reads content from websites or emails.",
            typeToConfirm: "Type {phrase} to let this loop act after reading external content",
            guardrails: "Always on: provenance blocks, per-run caps, no installs.",
            cleared: "The loop's prompt or tools changed, so permission was turned off.",
            escalationNote: "Escalation tools always ask for confirmation.",
            confirmPhrase: "ALLOW",
          },
        },
      },
    },
  },
});

function mountDialog() {
  return mount(ScheduledLoopToolApprovalDialog, {
    props: { modelValue: true, rawCommand: "/loop check leads", prompt: "check leads" },
    global: {
      plugins: [i18n],
      stubs: {
        "v-dialog": { template: "<div><slot /></div>", props: ["modelValue"] },
        "v-card": { template: "<div><slot /></div>" },
        "v-card-title": { template: "<div><slot /></div>" },
        "v-card-text": { template: "<div><slot /></div>" },
        "v-card-actions": { template: "<div><slot /></div>" },
        "v-btn": {
          props: ["disabled", "loading", "icon"],
          emits: ["click"],
          template: '<button :data-icon="icon" @click="$emit(\'click\')"><slot /></button>',
        },
        "v-icon": true,
        "v-divider": true,
        "v-alert": { template: "<div><slot /></div>" },
        "v-progress-linear": true,
        "v-switch": {
          props: ["modelValue", "label"],
          emits: ["update:modelValue"],
          template: '<label data-testid="switch"><input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" /> {{ label }}</label>',
        },
        "v-checkbox": {
          props: ["modelValue"],
          emits: ["update:modelValue"],
          template: '<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
        },
        "v-select": {
          props: ["modelValue", "items", "itemTitle", "itemValue", "placeholder"],
          emits: ["update:modelValue"],
          template: '<select multiple @change="$emit(\'update:modelValue\', [...$event.target.selectedOptions].map(o => o.value))"><option v-for="i in items" :key="i.name" :value="i.name">{{ i.name }}</option></select>',
        },
        "v-text-field": {
          props: ["modelValue", "label"],
          emits: ["update:modelValue"],
          template: '<input :data-testid="$attrs[\'data-testid\']" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
      },
    },
  });
}

describe("ScheduledLoopToolApprovalDialog — external content safety", () => {
  beforeEach(() => {
    mockedList.mockResolvedValue(TOOLS);
  });

  it("shows the External content safety section once a source and a sink are selected", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    // Catalog alone does not trigger the section (UCS-15: confirmed selection).
    expect(wrapper.find('[data-testid="scheduled-loop-untrusted-section"]').exists()).toBe(false);
    const vm = wrapper.vm as unknown as {
      selectedAutomation: string[];
      pendingHighImpact: Record<string, boolean>;
    };
    vm.selectedAutomation.push("read_url_content");
    vm.pendingHighImpact["send_email_reply"] = true;
    await flushPromises();
    const section = wrapper.find('[data-testid="scheduled-loop-untrusted-section"]');
    expect(section.exists()).toBe(true);
    expect(section.text()).toContain("External content safety");
    await wrapper.unmount();
  });

  it("lists only the CONFIRMED non-escalation sinks as checkboxes", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    const vm = wrapper.vm as unknown as {
      selectedAutomation: string[];
      pendingHighImpact: Record<string, boolean>;
    };
    vm.selectedAutomation.push("read_url_content");
    vm.pendingHighImpact["send_email_reply"] = true;
    await flushPromises();
    expect(wrapper.find('[data-testid="untrusted-sink-check-send_email_reply"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="untrusted-sink-check-file_write"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="untrusted-sink-check-create_schedule"]').exists()).toBe(false);
    await wrapper.unmount();
  });

  it("submits untrustedSinkOptIn: null when the user skips the opt-in", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    const vm = wrapper.vm as unknown as {
      selectedAutomation: string[];
      pendingHighImpact: Record<string, boolean>;
    };
    vm.selectedAutomation.push("read_url_content");
    vm.pendingHighImpact["send_email_reply"] = true;
    await flushPromises();
    await wrapper.find('[data-testid="scheduled-loop-approval-confirm"]').trigger("click");
    const emitted = wrapper.emitted("confirm");
    expect(emitted).toHaveLength(1);
    const payload = emitted?.[0]?.[0] as Record<string, unknown>;
    expect(payload.untrustedSinkOptIn).toBeNull();
    expect(payload.allowedTools).toEqual(["read_url_content", "send_email_reply"]);
    await wrapper.unmount();
  });

  it("submits a validated opt-in record when the typed phrase matches", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    const vm = wrapper.vm as unknown as {
      selectedAutomation: string[];
      pendingHighImpact: Record<string, boolean>;
      pendingOptInSinks: Record<string, boolean>;
    };
    vm.selectedAutomation.push("read_url_content");
    vm.pendingHighImpact["send_email_reply"] = true;
    await flushPromises();
    // Stage consent AFTER the selection-change reset (UCS-16 watcher).
    vm.pendingOptInSinks["send_email_reply"] = true;
    const input = wrapper.find('input[data-testid="scheduled-loop-untrusted-confirm-input"]');
    await input.setValue("ALLOW");
    await flushPromises();
    await wrapper.find('[data-testid="scheduled-loop-approval-confirm"]').trigger("click");
    const emitted = wrapper.emitted("confirm");
    expect(emitted).toHaveLength(1);
    const payload = emitted?.[0]?.[0] as Record<string, unknown>;
    expect(payload.untrustedSinkOptIn).toEqual({
      confirmedPhrase: "ALLOW",
      sinkTools: ["send_email_reply"],
    });
    await wrapper.unmount();
  });

  it("treats a wrong typed phrase as NO opt-in so the loop is still created", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    const vm = wrapper.vm as unknown as {
      selectedAutomation: string[];
      pendingHighImpact: Record<string, boolean>;
      pendingOptInSinks: Record<string, boolean>;
    };
    vm.selectedAutomation.push("read_url_content");
    vm.pendingHighImpact["send_email_reply"] = true;
    await flushPromises();
    vm.pendingOptInSinks["send_email_reply"] = true;
    const input = wrapper.find('input[data-testid="scheduled-loop-untrusted-confirm-input"]');
    await input.setValue("allowed");
    await flushPromises();
    await wrapper.find('[data-testid="scheduled-loop-approval-confirm"]').trigger("click");
    const emitted = wrapper.emitted("confirm");
    expect(emitted).toHaveLength(1);
    const payload = emitted?.[0]?.[0] as Record<string, unknown>;
    expect(payload.untrustedSinkOptIn).toBeNull();
    expect(payload.allowedTools).toEqual(["read_url_content", "send_email_reply"]);
    await wrapper.unmount();
  });
});
