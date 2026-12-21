import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

import AiChatWorkspaceFolderGroup from "@/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { VisibleWorkspaceGroup } from "@/views/store/chatWorkspace";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      workspaceChat: {
        newChat: "New chat",
        renameDialog: {
          renameAction: "Rename chat",
          menuButtonLabel: "Conversation actions",
        },
        status: { completedUnread: "Completed, unread" },
        sidebar: {
          workspace: "Workspace",
          needsAttentionCount: "{count} conversations need attention",
          newChatInProject: "New chat in {project}",
          newChatInProjectUnavailable: "This project has no folder on disk.",
          projectActions: "Project actions for {project}",
          showInFileExplorer: "Show in File Explorer",
          pinProject: "Pin Project",
          unpinProject: "Unpin Project",
          deleteProject: "Delete project",
        },
      },
    },
  },
});

function summary(
  conversationId: string,
  workspaceKey: string,
  overrides: Partial<WorkspaceConversationSummary> = {}
): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey,
    title: `Chat ${conversationId}`,
    titleRevision: 0,
    preview: "Preview",
    runtimeStatus: "idle",
    attention: "none",
    unread: false,
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    activeRunId: null,
    ...overrides,
  };
}

function visibleGroup(
  overrides: Partial<VisibleWorkspaceGroup> = {}
): VisibleWorkspaceGroup {
  return {
    workspaceKey: "ws-a",
    displayName: "Workspace A",
    canonicalRootPath: "/tmp/project-a",
    approvalState: "approved",
    conversations: [summary("g1", "ws-a")],
    totalCount: 1,
    collapsed: false,
    ...overrides,
  };
}

function mountGroup(
  props: Record<string, unknown> = {}
): ReturnType<typeof mount> {
  return mount(AiChatWorkspaceFolderGroup, {
    props: { group: visibleGroup(), pinned: false, chatRouteActive: true, ...props },
    global: {
      plugins: [i18n],
      stubs: {
        "v-menu": {
          template:
            '<div class="menu-stub"><slot name="activator" :props="{ }" /><slot /></div>',
        },
        "v-list": { template: '<div role="menu"><slot /></div>' },
        "v-list-item": {
          template:
            '<div role="menuitem" :class="{ \'v-list-item--disabled\': disabled }" @click="disabled ? null : $emit(\'click\')"><slot />{{ title }}</div>',
          props: ["title", "prependIcon", "disabled"],
          emits: ["click"],
        },
        "v-divider": { template: "<hr />" },
        "v-icon": { template: "<i />" },
      },
    },
  });
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
});

describe("AiChatWorkspaceFolderGroup — header & hover actions (FR-01, AC-01/AC-02)", () => {
  it("keeps the header as the only tree row and the actions as siblings", () => {
    const wrapper = mountGroup();
    const header = wrapper.get('[data-nav-row="group"]');
    expect(header.attributes("data-workspace-key")).toBe("ws-a");
    expect(header.attributes("aria-expanded")).toBe("true");
    expect(header.attributes("aria-label")).toBe("Workspace A");
    expect(wrapper.find('[data-testid="workspace-group-ws-a"]').exists()).toBe(true);

    const newChat = wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]');
    const more = wrapper.get('[data-testid="workspace-group-menu-ws-a"]');
    // Siblings inside the row wrapper — never nested in the header button,
    // never part of the roving-focus chain.
    expect(header.find('[data-testid="workspace-group-new-chat-ws-a"]').exists()).toBe(
      false
    );
    expect(newChat.attributes("data-nav-row")).toBeUndefined();
    expect(more.attributes("data-nav-row")).toBeUndefined();
    expect(newChat.element.closest(".group-header-row")).not.toBeNull();
    expect(more.element.closest(".group-header-row")).not.toBeNull();
    expect(newChat.attributes("aria-label")).toBe("New chat in Workspace A");
    expect(more.attributes("aria-label")).toBe("Project actions for Workspace A");
  });

  it("clicking + or ... never toggles the folder (AC-02)", async () => {
    const wrapper = mountGroup();
    await wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-menu-ws-a"]').trigger("click");
    expect(wrapper.emitted("toggle-collapse")).toBeUndefined();
    expect(wrapper.emitted("new-chat")).toEqual([["ws-a"]]);
  });

  it("header click toggles collapse through the parent", async () => {
    const wrapper = mountGroup();
    await wrapper.get('[data-nav-row="group"]').trigger("click");
    expect(wrapper.emitted("toggle-collapse")).toEqual([["ws-a"]]);
  });

  it("disables + when the folder has no canonical path and explains why (FR-02.2)", () => {
    const wrapper = mountGroup({ group: visibleGroup({ canonicalRootPath: null }) });
    const newChat = wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]');
    expect(newChat.attributes("disabled")).toBeDefined();
    expect(newChat.attributes("aria-label")).toBe(
      "This project has no folder on disk."
    );
  });

  it("disables + while a chat is being created in this folder (FR-02.4)", () => {
    const wrapper = mountGroup({ creatingChat: true });
    expect(
      wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]').attributes("disabled")
    ).toBeDefined();
  });

  it("shows the attention badge count and hides the rows when collapsed", () => {
    const wrapper = mountGroup({
      group: visibleGroup({
        conversations: [summary("g1", "ws-a", { unread: true }), summary("g2", "ws-a")],
        totalCount: 2,
        collapsed: true,
      }),
    });
    expect(wrapper.get(".group-attention").text()).toBe("1");
    expect(wrapper.find('[data-testid="workspace-conversation-g1"]').exists()).toBe(false);
    expect(wrapper.get('[data-nav-row="group"]').attributes("aria-expanded")).toBe("false");
  });
});

describe("AiChatWorkspaceFolderGroup — overflow menu (FR-03, AC-04)", () => {
  it("lists Show in File Explorer, Pin Project and Delete project in order", () => {
    const wrapper = mountGroup();
    // Scoped to the PROJECT menu (row rename menus are role=menuitem too).
    const items = wrapper.get(".group-actions").findAll('[role="menuitem"]');
    expect(items.map((item) => item.text())).toEqual([
      "Show in File Explorer",
      "Pin Project",
      "Delete project",
    ]);
    expect(wrapper.get('[data-testid="workspace-group-open-folder-ws-a"]').text()).toBe(
      "Show in File Explorer"
    );
  });

  it("switches the pin item to Unpin Project for a pinned folder", () => {
    const wrapper = mountGroup({ pinned: true });
    expect(wrapper.get('[data-testid="workspace-group-pin-ws-a"]').text()).toBe(
      "Unpin Project"
    );
  });

  it("disables Show in File Explorer when the folder has no canonical path (FR-03.3)", () => {
    const wrapper = mountGroup({ group: visibleGroup({ canonicalRootPath: null }) });
    expect(
      wrapper.get('[data-testid="workspace-group-open-folder-ws-a"]').classes()
    ).toContain("v-list-item--disabled");
  });

  it("keeps Pin and Delete available for a folder without a canonical path (TODO-07, design §4.1)", async () => {
    // A folder whose rows carry no resolvable path is exactly the one a user
    // may want to pin out of the way or delete — only the actions that need
    // the folder on disk (`+`, Open) are unavailable.
    const wrapper = mountGroup({ group: visibleGroup({ canonicalRootPath: null }) });
    expect(wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]').attributes("disabled")).toBeDefined();

    const pin = wrapper.get('[data-testid="workspace-group-pin-ws-a"]');
    const del = wrapper.get('[data-testid="workspace-group-delete-ws-a"]');
    expect(pin.classes()).not.toContain("v-list-item--disabled");
    expect(del.classes()).not.toContain("v-list-item--disabled");

    await wrapper.get('[data-testid="workspace-group-open-folder-ws-a"]').trigger("click");
    await pin.trigger("click");
    await del.trigger("click");
    expect(wrapper.emitted("open-folder")).toBeUndefined();
    expect(wrapper.emitted("toggle-pin")).toEqual([["ws-a"]]);
    expect(wrapper.emitted("delete-project")).toEqual([["ws-a"]]);
  });

  it("emits open-folder, toggle-pin and delete-project with the folder key", async () => {
    const wrapper = mountGroup();
    await wrapper.get('[data-testid="workspace-group-open-folder-ws-a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-pin-ws-a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-delete-ws-a"]').trigger("click");
    expect(wrapper.emitted("open-folder")).toEqual([["ws-a"]]);
    expect(wrapper.emitted("toggle-pin")).toEqual([["ws-a"]]);
    expect(wrapper.emitted("delete-project")).toEqual([["ws-a"]]);
    expect(wrapper.emitted("toggle-collapse")).toBeUndefined();
  });
});

describe("AiChatWorkspaceFolderGroup — conversation rows (unchanged behaviour)", () => {
  it("rows stay tree items at level 2; select and rename bubble up", async () => {
    const wrapper = mountGroup();
    const row = wrapper.get('[data-testid="workspace-conversation-g1"]');
    expect(row.attributes("data-nav-row")).toBe("conversation");
    expect(row.attributes("aria-level")).toBe("2");
    await row.trigger("click");
    expect(wrapper.emitted("select-conversation")).toEqual([["g1"]]);
    await wrapper.get('[data-testid="workspace-row-rename-g1"]').trigger("click");
    expect(wrapper.emitted("rename-conversation")).toEqual([["g1"]]);
  });

  it("marks the selected row with aria-selected / aria-current from the store", async () => {
    useChatWorkspaceStore().setSelected("g1");
    const wrapper = mountGroup();
    await flushPromises();
    const row = wrapper.get('[data-testid="workspace-conversation-g1"]');
    expect(row.attributes("aria-selected")).toBe("true");
    expect(row.attributes("aria-current")).toBe("true");
  });
});
