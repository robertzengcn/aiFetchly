import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";

const { push, route } = vi.hoisted(() => ({
  push: vi.fn(),
  route: { path: "/aiworkspace", name: "AI_Chat_Workspace" },
}));

vi.mock("vue-router", () => ({
  useRouter: (): { push: typeof push } => ({ push }),
  useRoute: (): { path: string; name: string } => route,
}));

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

import AiChatWorkspaceSidebar from "@/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue";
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
        automations: "Automations",
        insights: "Insights",
        knowledgeLibrary: "Knowledge Library",
        plugins: "Plugins",
        search: { placeholder: "Search conversations" },
        sidebar: {
          region: "Chat workspaces",
          loadError: "Failed to load workspaces",
          empty: "No conversations yet",
          unassigned: "Other chats",
          projects: "Project",
          refresh: "Refresh projects",
          collapse: "Collapse projects",
          expand: "Expand projects",
          workspace: "Workspace",
          needsAttentionCount: "{count} conversations need attention",
          pinned: "Pinned",
          collapsePinned: "Collapse pinned projects",
          expandPinned: "Expand pinned projects",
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
  workspaceKey: string | null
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
  };
}

function projectGroup(
  workspaceKey: string,
  title: string,
  conversationIds: readonly string[]
): VisibleWorkspaceGroup {
  return {
    workspaceKey,
    displayName: title,
    canonicalRootPath: `/tmp/${workspaceKey}`,
    approvalState: "approved",
    conversations: conversationIds.map((id) => summary(id, workspaceKey)),
    totalCount: conversationIds.length,
    collapsed: false,
  };
}

/**
 * `attachToBody` is required for focus-based (keyboard) tests: VTU mounts
 * detached from the document by default, so `element.focus()` would never
 * move `document.activeElement`.
 */
function mountSidebar(
  props: Record<string, unknown> = {},
  attachToBody = false
): ReturnType<typeof mount> {
  return mount(AiChatWorkspaceSidebar, {
    props,
    attachTo: attachToBody ? document.body : undefined,
    global: {
      plugins: [i18n],
      stubs: {
        AccountMenu: { template: '<div data-testid="account-menu-stub" />' },
        "v-menu": {
          template:
            '<div class="menu-stub"><slot name="activator" :props="{ }" /><slot /></div>',
        },
        "v-list": { template: '<div role="menu"><slot /></div>' },
        "v-list-item": {
          template:
            '<div role="menuitem" @click="$emit(\'click\')"><slot />{{ title }}</div>',
          props: ["title", "prependIcon", "disabled"],
          emits: ["click"],
        },
        "v-divider": { template: "<hr />" },
        "v-icon": { template: "<i />" },
      },
    },
  });
}

/** Two projects (Alpha: pa1, Beta: pb1) + one unassigned chat, Other chats expanded. */
async function mountSeeded(attachToBody = false): Promise<ReturnType<typeof mount>> {
  const store = useChatWorkspaceStore();
  store.workspaces = [
    projectGroup("ws_a", "Alpha", ["pa1"]),
    projectGroup("ws_b", "Beta", ["pb1"]),
  ];
  store.unassigned = [summary("u1", null)];
  const wrapper = mountSidebar({}, attachToBody);
  await wrapper.get('[data-nav-row="unassigned"]').trigger("click");
  await flushPromises();
  return wrapper;
}

interface RowLike {
  attributes(name: string): string | undefined;
}

/** VTU types `.element` loosely; focus-based assertions need the HTMLElement. */
function html(row: { readonly element: unknown }): HTMLElement {
  return row.element as HTMLElement;
}

/** Stable row label: folder key, else the row test id, else the unassigned header. */
function rowLabel(row: RowLike): string {
  return (
    row.attributes("data-workspace-key") ??
    row.attributes("data-testid") ??
    "unassigned"
  );
}

beforeEach(() => {
  push.mockClear();
  route.path = "/aiworkspace";
  route.name = "AI_Chat_Workspace";
  window.localStorage?.clear();
  setActivePinia(createPinia());
});

afterEach(() => {
  // Attached mounts live in document.body — drop them between tests.
  document.body.innerHTML = "";
});

describe("AiChatWorkspaceSidebar — Pinned section (FR-05, AC-06/AC-07)", () => {
  it("renders a pinned folder exactly once, in Pinned directly above Project", async () => {
    const wrapper = await mountSeeded();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(
      false
    );

    useChatWorkspaceStore().pinWorkspace("ws_b");
    await flushPromises();

    const pinned = wrapper.get('[data-testid="workspace-pinned-section"]');
    expect(
      wrapper.get('[data-testid="workspace-pinned-header"]').text()
    ).toContain("Pinned");
    // Exactly once, inside Pinned — never duplicated under Project.
    expect(wrapper.findAll('[data-testid="workspace-group-ws_b"]')).toHaveLength(1);
    expect(pinned.find('[data-testid="workspace-group-ws_b"]').exists()).toBe(true);
    expect(pinned.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);
    // DOM order: the Pinned header precedes the Project header.
    const pinnedHeader = wrapper.get('[data-testid="workspace-pinned-header"]').element;
    const projectHeader = wrapper.get('[data-testid="workspace-tree-header"]').element;
    expect(
      pinnedHeader.compareDocumentPosition(projectHeader) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      wrapper.get('[data-testid="workspace-pinned-collapse"]').attributes(
        "aria-expanded"
      )
    ).toBe("true");
  });

  it("hides the Pinned section when the last pinned folder is unpinned (AC-07)", async () => {
    const wrapper = await mountSeeded();
    const store = useChatWorkspaceStore();
    store.pinWorkspace("ws_a");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(true);

    store.unpinWorkspace("ws_a");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(
      false
    );
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);
  });

  it("the menu's Pin Project item pins through the store and flips to Unpin Project", async () => {
    const wrapper = await mountSeeded();
    expect(wrapper.get('[data-testid="workspace-group-pin-ws_a"]').text()).toBe(
      "Pin Project"
    );
    await wrapper.get('[data-testid="workspace-group-pin-ws_a"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="workspace-group-pin-ws_a"]').text()).toBe(
      "Unpin Project"
    );

    await wrapper.get('[data-testid="workspace-group-pin-ws_a"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(
      false
    );
  });

  it("collapses Pinned independently, and the Project fold leaves pinned folders visible (FR-05.3)", async () => {
    const wrapper = await mountSeeded();
    useChatWorkspaceStore().pinWorkspace("ws_a");
    await flushPromises();

    await wrapper.get('[data-testid="workspace-pinned-collapse"]').trigger("click");
    await flushPromises();
    expect(
      wrapper.get('[data-testid="workspace-pinned-collapse"]').attributes("aria-expanded")
    ).toBe("false");
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-ws_b"]').exists()).toBe(true);

    // Re-open Pinned, then fold the Project tree: only Project folds.
    await wrapper.get('[data-testid="workspace-pinned-collapse"]').trigger("click");
    await wrapper.get('[data-testid="workspace-tree-collapse"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="workspace-group-ws_b"]').exists()).toBe(false);
    expect(wrapper.find('[data-nav-row="unassigned"]').exists()).toBe(false);
  });
});

describe("AiChatWorkspaceSidebar — folder action intents (FR-01/FR-03)", () => {
  it("bubbles new-chat-in-project, open-project-folder and delete-project with the key", async () => {
    const wrapper = await mountSeeded();
    await wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-open-folder-ws_a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-delete-ws_b"]').trigger("click");
    expect(wrapper.emitted("new-chat-in-project")).toEqual([["ws_a"]]);
    expect(wrapper.emitted("open-project-folder")).toEqual([["ws_a"]]);
    expect(wrapper.emitted("delete-project")).toEqual([["ws_b"]]);
    // A folder action never fires the global New chat intent.
    expect(wrapper.emitted("new-chat")).toBeUndefined();
  });

  it("disables + only on the folder whose chat is being created (FR-02.4)", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [
      projectGroup("ws_a", "Alpha", []),
      projectGroup("ws_b", "Beta", []),
    ];
    const wrapper = mountSidebar({ creatingChatWorkspaceKeys: ["ws_a"] });
    await flushPromises();
    expect(
      wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').attributes("disabled")
    ).toBeDefined();
    expect(
      wrapper.get('[data-testid="workspace-group-new-chat-ws_b"]').attributes("disabled")
    ).toBeUndefined();
  });

  it("disables + on EVERY in-flight folder, in Pinned and Project alike (TODO-04)", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [
      projectGroup("ws_a", "Alpha", []),
      projectGroup("ws_b", "Beta", []),
      projectGroup("ws_c", "Gamma", []),
    ];
    store.pinWorkspace("ws_c");
    const wrapper = mountSidebar({ creatingChatWorkspaceKeys: ["ws_a", "ws_c"] });
    await flushPromises();

    for (const key of ["ws_a", "ws_c"]) {
      expect(
        wrapper.get(`[data-testid="workspace-group-new-chat-${key}"]`).attributes("disabled")
      ).toBeDefined();
    }
    expect(
      wrapper.get('[data-testid="workspace-group-new-chat-ws_b"]').attributes("disabled")
    ).toBeUndefined();
  });

  it("Other chats renders no project action buttons (FR-01.4, AC-11)", async () => {
    const wrapper = await mountSeeded();
    const section = wrapper.get('[data-nav-row="unassigned"]').element.closest("section");
    expect(section).not.toBeNull();
    const container = section as HTMLElement;
    expect(
      container.querySelectorAll('[data-testid^="workspace-group-new-chat-"]').length
    ).toBe(0);
    expect(
      container.querySelectorAll('[data-testid^="workspace-group-menu-"]').length
    ).toBe(0);
    expect(wrapper.find('[data-testid="workspace-group-unassigned"]').exists()).toBe(
      false
    );
  });
});

describe("AiChatWorkspaceSidebar — roving keyboard navigation (FR-07.3, AC-12)", () => {
  it("walks pinned → project → other chats in DOM order; action buttons are never rows", async () => {
    const wrapper = await mountSeeded(true);
    useChatWorkspaceStore().pinWorkspace("ws_b");
    await flushPromises();

    const rows = wrapper.findAll("button[data-nav-row]");
    expect(rows.map(rowLabel)).toEqual([
      "ws_b",
      "workspace-conversation-pb1",
      "ws_a",
      "workspace-conversation-pa1",
      "unassigned",
      "workspace-conversation-u1",
    ]);
    expect(
      wrapper.find('[data-testid="workspace-group-new-chat-ws_b"]').attributes("data-nav-row")
    ).toBeUndefined();

    html(rows[2]).focus(); // Alpha header (Project)
    expect(document.activeElement).toBe(html(rows[2]));
    await rows[2].trigger("keydown", { key: "ArrowUp" });
    expect(document.activeElement).toBe(html(rows[1])); // pb1 (Pinned folder's chat)

    await rows[1].trigger("keydown", { key: "ArrowLeft" });
    expect(document.activeElement).toBe(html(rows[0])); // Beta header (Pinned)

    await rows[0].trigger("keydown", { key: "ArrowDown" });
    expect(document.activeElement).toBe(html(rows[1])); // pb1 again

    // ArrowDown crosses seamlessly from the Pinned section into Project.
    await rows[1].trigger("keydown", { key: "ArrowDown" });
    expect(document.activeElement).toBe(html(rows[2])); // Alpha header
  });

  it("ArrowRight expands a collapsed folder and ArrowLeft collapses it (never toggles)", async () => {
    const wrapper = await mountSeeded(true);
    const store = useChatWorkspaceStore();
    store.collapseWorkspace("ws_a");
    await flushPromises();
    const header = wrapper.get('[data-workspace-key="ws_a"]');
    expect(header.attributes("aria-expanded")).toBe("false");

    html(header).focus();
    await header.trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);

    await wrapper.get('[data-workspace-key="ws_a"]').trigger("keydown", { key: "ArrowRight" });
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false); // stays expanded

    await wrapper.get('[data-workspace-key="ws_a"]').trigger("keydown", { key: "ArrowLeft" });
    await flushPromises();
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(true);
  });
});

/**
 * TODO-09: the store forces individual folders open during a query, but a
 * COLLAPSED Pinned or Project section unmounted every folder inside it, so a
 * query could match a chat and reveal nothing. A query now reveals matches in
 * both sections regardless of their fold; clearing it restores each fold.
 */
describe("AiChatWorkspaceSidebar — search across collapsed sections (TODO-09)", () => {
  it("reveals matches inside a COLLAPSED Project section and restores the fold afterwards", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [projectGroup("ws_a", "Alpha", ["pa1"])];
    const wrapper = mountSidebar();
    await flushPromises();

    await wrapper.get('[data-testid="workspace-tree-collapse"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);

    store.searchQuery = "pa1";
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="workspace-conversation-pa1"]').exists()).toBe(true);
    const fold = wrapper.get('[data-testid="workspace-tree-collapse"]');
    expect(fold.attributes("aria-expanded")).toBe("true");
    // Nothing to fold while searching: the control is inert, the preference untouched.
    expect(fold.attributes("disabled")).toBeDefined();

    store.searchQuery = "";
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="workspace-tree-collapse"]').attributes("aria-expanded")).toBe("false");
  });

  it("reveals matches inside a COLLAPSED Pinned section and restores the fold afterwards", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [projectGroup("ws_a", "Alpha", ["pa1"])];
    store.pinWorkspace("ws_a");
    const wrapper = mountSidebar();
    await flushPromises();

    await wrapper.get('[data-testid="workspace-pinned-collapse"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);
    // Project stays expanded — the two folds are independent.
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(true);

    store.searchQuery = "pa1";
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-conversation-pa1"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="workspace-pinned-collapse"]').attributes("aria-expanded")).toBe("true");

    store.searchQuery = "";
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);
  });

  it("keeps pin order while searching and leaves Project collapsed", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [
      projectGroup("ws_a", "Alpha", ["pa1"]),
      projectGroup("ws_b", "Beta", ["pb1"]),
      projectGroup("ws_c", "Gamma", ["pc1"]),
    ];
    store.pinWorkspace("ws_c");
    store.pinWorkspace("ws_a");
    const wrapper = mountSidebar();
    await flushPromises();
    await wrapper.get('[data-testid="workspace-tree-collapse"]').trigger("click");
    await flushPromises();

    store.searchQuery = "p";
    await flushPromises();

    const pinnedSection = wrapper.get('[data-testid="workspace-pinned-section"]');
    expect(
      pinnedSection.findAll('[data-testid^="workspace-group-ws_"]').map((g) => g.attributes("data-testid"))
    ).toEqual(["workspace-group-ws_c", "workspace-group-ws_a"]);
    // ws_b is not pinned: it sits in the (folded) Project section, revealed by the search.
    const tree = wrapper.get('[data-testid="workspace-tree"]');
    expect(tree.find('[data-testid="workspace-group-ws_b"]').exists()).toBe(true);
    expect(tree.find('[data-testid="workspace-conversation-pb1"]').exists()).toBe(true);
  });
});

/**
 * TODO-10: keyboard focus must survive the folder menu, pin/unpin and the
 * dialog. ArrowUp/ArrowDown on the More activator used to open the menu AND
 * fall through to the tree's "non-row → first row" fallback; pinning moved the
 * folder to another section and stranded focus on the document body.
 */
describe("AiChatWorkspaceSidebar — focus across menu and pin transitions (TODO-10)", () => {
  it("leaves ArrowDown on the More activator to Vuetify — focus is not yanked to the first row", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [projectGroup("ws_a", "Alpha", ["pa1"])];
    const wrapper = mountSidebar({}, true);
    await flushPromises();

    const activator = wrapper.get('[data-testid="workspace-group-menu-ws_a"]');
    (activator.element as HTMLElement).focus();
    expect(document.activeElement).toBe(activator.element);

    await activator.trigger("keydown", { key: "ArrowDown" });
    await activator.trigger("keydown", { key: "ArrowUp" });
    expect(document.activeElement).toBe(activator.element);

    wrapper.unmount();
  });

  it("ignores an arrow key another control already handled (defaultPrevented)", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [projectGroup("ws_a", "Alpha", ["pa1"])];
    const wrapper = mountSidebar({}, true);
    await flushPromises();

    const rows = wrapper.findAll('button[data-nav-row]');
    const header = rows.find((r) => r.attributes("data-nav-row") === "group")!;
    const headerEl = header.element as HTMLElement;
    headerEl.addEventListener("keydown", (event: Event): void => event.preventDefault());
    headerEl.focus();
    headerEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(headerEl);
    // The folder's collapsed state is untouched too (ArrowDown was not ours).
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);

    wrapper.unmount();
  });

  it("still enters the roving chain when the tree container itself has focus", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [projectGroup("ws_a", "Alpha", ["pa1"])];
    const wrapper = mountSidebar({}, true);
    await flushPromises();

    const tree = wrapper.get('[data-testid="workspace-tree"]').element as HTMLElement;
    tree.setAttribute("tabindex", "-1");
    tree.focus();
    tree.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })
    );
    const rows = wrapper.findAll('button[data-nav-row]');
    expect(document.activeElement).toBe(rows[0].element);

    wrapper.unmount();
  });

  it("moves focus to the folder's control after pinning, and back after unpinning", async () => {
    const wrapper = await mountSeeded(true);
    const activator = wrapper.get('[data-testid="workspace-group-menu-ws_b"]');
    (activator.element as HTMLElement).focus();

    await wrapper.get('[data-testid="workspace-group-pin-ws_b"]').trigger("click");
    await flushPromises();

    const pinnedActivator = wrapper.get('[data-testid="workspace-group-menu-ws_b"]');
    expect(document.activeElement).toBe(pinnedActivator.element);
    expect(
      pinnedActivator.element.closest('[data-testid="workspace-pinned-section"]')
    ).not.toBeNull();

    await wrapper.get('[data-testid="workspace-group-pin-ws_b"]').trigger("click");
    await flushPromises();
    const unpinnedActivator = wrapper.get('[data-testid="workspace-group-menu-ws_b"]');
    expect(document.activeElement).toBe(unpinnedActivator.element);
    expect(
      unpinnedActivator.element.closest('[data-testid="workspace-pinned-section"]')
    ).toBeNull();

    wrapper.unmount();
  });
});
