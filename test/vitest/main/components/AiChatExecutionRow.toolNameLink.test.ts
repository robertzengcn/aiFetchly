// test/vitest/main/components/AiChatExecutionRow.toolNameLink.test.ts
//
// Workspace execution rows: the existing action label (e.g. "Running
// browser_get_status") is clickable when the row is bound to a persisted
// tool-call id, opening the shared tool-call detail popup. The raw monospace
// tool name stays plain text — no link affordance. Legacy unpaired rows have
// no popup target at all.
import { describe, expect, it, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import type { VueWrapper } from "@vue/test-utils";
import type { ComponentPublicInstance } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import { MessageType } from "@/entityTypes/commonType";
import type { ChatV2MessageView } from "@/entityTypes/aiChatV2Types";
import AiChatExecutionRow from "@/views/components/aiChatWorkspace/AiChatExecutionRow.vue";
import AiChatExecutionGroup from "@/views/components/aiChatWorkspace/AiChatExecutionGroup.vue";
import AiChatWorkspaceTranscript from "@/views/components/aiChatWorkspace/AiChatWorkspaceTranscript.vue";
import {
  buildToolExecutionGroups,
  type ToolExecutionView,
} from "@/views/components/aiChatWorkspace/toolExecutionProjection";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      aiChatV2: {
        toolDetail: {
          open_title: "View full request parameters and result",
        },
      },
      workspaceChat: {
        execution: {
          groupTitle: "Execution",
          progress: "{completed} of {total} complete",
          runningTool: "Running {tool}",
        },
      },
    },
  },
});

beforeEach(() => {
  setActivePinia(createPinia());
});

function msg(
  messageType: MessageType,
  metadata: Record<string, unknown>,
  content = ""
): ChatV2MessageView {
  return {
    id: `m-${metadata.toolCallId ?? Math.random()}-${messageType}`,
    conversationId: "v2-test",
    role: "assistant",
    content,
    timestamp: new Date(2026, 11, 13, 10, 0, 0).toISOString(),
    messageType,
    metadata: { source: "chat-v2", ...metadata },
  };
}

/** A paired (completed) execution for a tool call + result pair. */
function pairedExecution(): ToolExecutionView {
  const groups = buildToolExecutionGroups([
    msg(MessageType.TOOL_CALL, {
      toolCallId: "tc-1",
      toolName: "browser_get_status",
      toolArguments: { session_id: "s-1" },
    }),
    msg(MessageType.TOOL_RESULT, {
      toolCallId: "tc-1",
      toolName: "browser_get_status",
      toolResultSummary: "idle",
    }),
  ]);
  return groups[0].executions[0];
}

function mountRow(
  execution: ToolExecutionView
): VueWrapper<ComponentPublicInstance> {
  return mount(AiChatExecutionRow, {
    global: {
      plugins: [i18n],
      stubs: {
        WorkspaceStatusIndicator: true,
        SemanticToolResult: true,
        AiChatExecutionDetail: true,
      },
    },
    props: { execution },
  }) as unknown as VueWrapper<ComponentPublicInstance>;
}

describe("AiChatExecutionRow — clickable action label", () => {
  it("makes the action label clickable and emits open-tool-detail with the call id", async () => {
    const wrapper = mountRow(pairedExecution());

    const label = wrapper.find(
      '[data-testid="workspace-execution-tool-label"]'
    );
    expect(label.exists()).toBe(true);
    // "browser_get_status" is not in the known-label registry, so the label
    // reads exactly like the user-facing fallback.
    expect(label.text()).toBe("Running browser_get_status");

    await label.trigger("click");
    expect(wrapper.emitted("open-tool-detail")?.[0]).toEqual(["tc-1"]);
  });

  it("keeps the raw tool name as plain text — never a popup link", () => {
    const wrapper = mountRow(pairedExecution());

    const rawName = wrapper.find(".row-tool-name");
    expect(rawName.exists()).toBe(true);
    expect(rawName.text()).toBe("browser_get_status");
    // The raw name is a span, not the clickable element.
    expect(rawName.element.tagName).toBe("SPAN");
  });

  it("keeps a legacy unpaired row free of any popup target", () => {
    const legacy: ToolExecutionView = {
      ...pairedExecution(),
      toolCallId: null,
      isLegacyUnpaired: true,
    };
    const wrapper = mountRow(legacy);

    expect(
      wrapper.find('[data-testid="workspace-execution-tool-label"]').exists()
    ).toBe(false);
  });
});

describe("AiChatExecutionGroup — forwards open-tool-detail", () => {
  it("re-emits the row's label click with the call id", async () => {
    const groups = buildToolExecutionGroups([
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-1",
        toolName: "browser_get_status",
        toolArguments: { session_id: "s-1" },
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-1",
        toolName: "browser_get_status",
        toolResultSummary: "idle",
      }),
    ]);
    const wrapper = mount(AiChatExecutionGroup, {
      global: {
        plugins: [i18n],
        stubs: {
          WorkspaceStatusIndicator: true,
          SemanticToolResult: true,
          AiChatExecutionDetail: true,
        },
      },
      props: { group: groups[0] },
    });

    // The group summary button expands the row list; the completed group is
    // collapsed by default.
    await wrapper.find(".group-summary").trigger("click");
    await wrapper
      .find('[data-testid="workspace-execution-tool-label"]')
      .trigger("click");

    expect(wrapper.emitted("open-tool-detail")?.[0]).toEqual(["tc-1"]);
  });
});

describe("AiChatWorkspaceTranscript — action-label click opens the shared popup", () => {
  it("mounts the detail dialog with the transcript conversation and clicked call id", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "Find leads"),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-9",
        toolName: "browser_get_status",
        toolArguments: { session_id: "s-9" },
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-9",
        toolName: "browser_get_status",
        toolResultSummary: "idle",
      }),
      msg(MessageType.MESSAGE, {}, "Here is what I found."),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: {
        plugins: [i18n],
        stubs: {
          // Capture the shared popup bindings; the dialog itself has its own
          // suite.
          AiChatToolCallDetailDialog: {
            props: ["modelValue", "conversationId", "toolCallId"],
            template:
              '<div data-testid="tool-detail-stub" v-if="modelValue">{{ conversationId }}|{{ toolCallId }}</div>',
          },
        },
      },
    });
    await flushPromises();

    // Completed groups render collapsed; expand, then click the action label.
    await wrapper.find(".group-summary").trigger("click");
    await wrapper
      .find('[data-testid="workspace-execution-tool-label"]')
      .trigger("click");
    await flushPromises();

    const stub = wrapper.find('[data-testid="tool-detail-stub"]');
    expect(stub.exists()).toBe(true);
    expect(stub.text()).toContain("v2-test|tc-9");
  });
});
