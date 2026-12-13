// test/vitest/main/components/AiChatExecutionRow.toolNameLink.test.ts
//
// Workspace execution rows: the raw tool name is a link (when the row is
// bound to a persisted tool-call id) that opens the shared tool-call detail
// popup. Legacy unpaired rows keep plain-text names — they have no call id
// to look up.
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
      toolName: "web_search",
      toolArguments: { query: "leads" },
    }),
    msg(MessageType.TOOL_RESULT, {
      toolCallId: "tc-1",
      toolName: "web_search",
      toolResultSummary: "3 results",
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

describe("AiChatExecutionRow — clickable tool name", () => {
  it("renders the raw tool name as a link and emits open-tool-detail with the call id", async () => {
    const wrapper = mountRow(pairedExecution());

    const link = wrapper.find('[data-testid="workspace-execution-tool-name"]');
    expect(link.exists()).toBe(true);
    expect(link.text()).toBe("web_search");

    await link.trigger("click");
    expect(wrapper.emitted("open-tool-detail")?.[0]).toEqual(["tc-1"]);
  });

  it("keeps a legacy unpaired row free of any popup target", () => {
    const legacy: ToolExecutionView = {
      ...pairedExecution(),
      toolCallId: null,
      isLegacyUnpaired: true,
    };
    const wrapper = mountRow(legacy);

    // Legacy rows intentionally hide the raw name entirely (rawNameShown is
    // false) and never render a popup link.
    expect(
      wrapper.find('[data-testid="workspace-execution-tool-name"]').exists()
    ).toBe(false);
    expect(wrapper.find(".row-tool-name").exists()).toBe(false);
  });
});

describe("AiChatExecutionGroup — forwards open-tool-detail", () => {
  it("re-emits the row's tool-name click with the call id", async () => {
    const groups = buildToolExecutionGroups([
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-1",
        toolName: "web_search",
        toolArguments: { query: "leads" },
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-1",
        toolName: "web_search",
        toolResultSummary: "3 results",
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
      .find('[data-testid="workspace-execution-tool-name"]')
      .trigger("click");

    expect(wrapper.emitted("open-tool-detail")?.[0]).toEqual(["tc-1"]);
  });
});

describe("AiChatWorkspaceTranscript — tool-name click opens the shared popup", () => {
  it("mounts the detail dialog with the transcript conversation and clicked call id", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "user", "Find leads"),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-9",
        toolName: "web_search",
        toolArguments: { query: "leads" },
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-9",
        toolName: "web_search",
        toolResultSummary: "5 results",
      }),
      msg(MessageType.MESSAGE, {}, "assistant", "Here is what I found."),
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

    // Completed groups render collapsed; expand, then click the tool name.
    await wrapper.find(".group-summary").trigger("click");
    await wrapper
      .find('[data-testid="workspace-execution-tool-name"]')
      .trigger("click");
    await flushPromises();

    const stub = wrapper.find('[data-testid="tool-detail-stub"]');
    expect(stub.exists()).toBe(true);
    expect(stub.text()).toContain("v2-test|tc-9");
  });
});
