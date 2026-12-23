import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, inject, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { createI18n } from "vue-i18n";

const apiMocks = vi.hoisted(() => ({
  bootstrapWorkspace: vi.fn(),
  setWorkspaceRedesignEnabled: vi.fn(),
  fetchWorkspaceRedesignPreference: vi.fn(),
  createWorkspaceConversationId: vi.fn(() => "v2-new"),
  selectConversation: vi.fn(),
  subscribeDetailEvents: vi.fn(),
  openProjectFolder: vi.fn(),
  deleteProject: vi.fn(),
}));

const setWorkspaceMock = vi.hoisted(() => vi.fn());
const approveWorkspaceMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/aiChatWorkspace", () => ({
  ...apiMocks,
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
  renameConversation: vi.fn(),
  deleteConversation: vi.fn(),
  duplicateConversation: vi.fn(),
  exportConversation: vi.fn(),
  unsubscribeDetail: vi.fn(),
  markConversationRead: vi.fn().mockResolvedValue(undefined),
  startChatRun: vi.fn(),
  cancelChatRun: vi.fn(),
  loadHistoryPage: vi.fn(),
  createClientRequestId: vi.fn().mockReturnValue("req-1"),
}));

vi.mock("@/views/api/workspace", () => ({
  setWorkspace: setWorkspaceMock,
  approveWorkspace: approveWorkspaceMock,
}));

import AuthenticatedWorkspaceLayout from "@/views/layout/AuthenticatedWorkspaceLayout.vue";
import { useAppShellStore } from "@/views/store/appShell";
import {
  CHAT_WORKSPACE_SELECTION_KEY,
  type ChatWorkspaceSelectionApi,
} from "@/views/composables/chatWorkspaceSelection";
import { workspaceSetSchema } from "@/schemas/ipc/workspace";
import type { WorkspaceSidebarResponse } from "@/entityTypes/aiChatWorkspaceTypes";
import type { WorkspaceRecord } from "@/entityTypes/workspaceTypes";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      common: { loading: "Loading…", retry: "Retry" },
      workspaceChat: {
        newChat: "New chat",
        renameDialog: {
          renameAction: "Rename chat",
          menuButtonLabel: "Conversation actions",
        },
        status: { completedUnread: "Completed, unread" },
        sidebar: {
          region: "Chat workspaces",
          workspace: "Workspace",
          needsAttentionCount: "{count} conversations need attention",
          projects: "Project",
          unassigned: "Other chats",
          pinned: "Pinned",
          collapsePinned: "Collapse pinned projects",
          expandPinned: "Expand pinned projects",
          newChatInProject: "New chat in {project}",
          newChatInProjectUnavailable: "This project has no folder on disk.",
          newChatInProjectFolderChanged: "This project now points to a different folder.",
          projectActions: "Project actions for {project}",
          showInFileExplorer: "Show in File Explorer",
          pinProject: "Pin Project",
          unpinProject: "Unpin Project",
          deleteProject: "Delete project",
          openFolderNotFound: "Project folder could not be found on disk.",
          openFolderFailed: "Could not open project folder in File Explorer.",
          newChatInProjectFailed: "Could not start a new chat in this project.",
        },
        deleteProjectDialog: {
          title: "Delete project",
          description:
            'Delete "{project}" and its {count} chat(s) from AiFetchly? This cannot be undone.',
          diskSafetyNotice:
            "Your local files and folders on disk will not be deleted.",
          cancel: "Cancel",
          confirm: "Delete project",
          errorBusy:
            "A conversation in this project is currently running. Stop it before deleting the project.",
          errorFailed: "Could not delete this project. Please try again.",
        },
      },
    },
  },
});

const ChatStub = defineComponent({
  template: '<div data-testid="chat-route-stub">chat</div>',
});

/** Captures the selection API the layout provides to the center surface. */
let capturedSelectionApi: ChatWorkspaceSelectionApi | null = null;
/** TS cannot see assignments made inside the probe's setup closure. */
function selectionApi(): ChatWorkspaceSelectionApi | null {
  return capturedSelectionApi;
}
const SelectionProbe = defineComponent({
  setup() {
    capturedSelectionApi = inject(CHAT_WORKSPACE_SELECTION_KEY, null);
    return {};
  },
  template: '<div data-testid="chat-route-stub">chat</div>',
});

function sidebarResponse(): WorkspaceSidebarResponse {
  return {
    workspaces: [
      {
        workspaceKey: "ws_a",
        displayName: "Alpha",
        canonicalRootPath: "/tmp/project-a",
        approvalState: "approved",
        conversations: [
          {
            conversationId: "v2-a1",
            workspaceKey: "ws_a",
            title: "First chat",
            titleRevision: 0,
            preview: "",
            lastActivityAt: "2026-12-09T00:00:00.000Z",
            unread: false,
            attention: "none",
            runtimeStatus: "idle",
            activeRunId: null,
          },
        ],
      },
    ],
    unassigned: [],
    selectedConversationId: null,
  };
}

function bindingRecord(approvalState: WorkspaceRecord["approvalState"]): WorkspaceRecord {
  return {
    id: 7,
    conversationId: "v2-new",
    rootPath: "/tmp/project-a",
    label: "Alpha",
    approvalState,
    workspaceKey: "ws_a",
    createdAt: "2026-12-09T00:00:00.000Z",
    approvedAt: approvalState === "approved" ? "2026-12-09T00:00:01.000Z" : null,
    revokedAt: null,
  };
}

async function mountLayout(options: MountOptions = {}): Promise<ReturnType<typeof mount>> {
  const pinia = createPinia();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: "/aiworkspace",
        name: "AI_Chat_Workspace",
        component: options.routeComponent ?? ChatStub,
      },
    ],
  });
  const wrapper = mount(AuthenticatedWorkspaceLayout, {
    global: {
      plugins: [pinia, i18n, router],
      stubs: {
        AccountMenu: { template: '<div data-testid="account-menu-stub" />' },
        "v-dialog": {
          template: '<div v-if="modelValue"><slot /></div>',
          props: ["modelValue"],
        },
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
  setActivePinia(pinia);
  await flushPromises();
  useAppShellStore().setModeFromWidth(1400);
  await flushPromises();
  if (options.landOnChatRoute) {
    await router.push({ name: "AI_Chat_Workspace" });
    await flushPromises();
  }
  return wrapper;
}

interface MountOptions {
  readonly routeComponent?: Component;
  readonly landOnChatRoute?: boolean;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage?.clear();
  apiMocks.bootstrapWorkspace.mockResolvedValue(sidebarResponse());
  apiMocks.setWorkspaceRedesignEnabled.mockResolvedValue(undefined);
  apiMocks.fetchWorkspaceRedesignPreference.mockResolvedValue({
    enabled: true,
    explicit: false,
  });
  apiMocks.selectConversation.mockResolvedValue({
    acceptedGeneration: 1,
    messages: [],
    nextBefore: null,
    hasOlder: false,
    runtimeStatus: "idle",
    activeRunId: null,
    title: null,
  });
  apiMocks.subscribeDetailEvents.mockReturnValue(() => undefined);
  setWorkspaceMock.mockResolvedValue(bindingRecord("pending"));
  approveWorkspaceMock.mockResolvedValue(bindingRecord("approved"));
});

describe("AuthenticatedWorkspaceLayout — sidebar project actions wiring", () => {
  it("+ on a project folder creates a chat bound to that folder (AC-03)", async () => {
    const wrapper = await mountLayout();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);

    await wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').trigger("click");
    await flushPromises();

    expect(setWorkspaceMock).toHaveBeenCalledWith({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      label: "Alpha",
      expectedWorkspaceKey: "ws_a",
      inheritProjectApproval: true,
    });
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(apiMocks.selectConversation).toHaveBeenCalledWith(
      "v2-new",
      expect.anything()
    );
    // The new chat sits inside the project folder in the sidebar.
    expect(wrapper.find('[data-testid="workspace-conversation-v2-new"]').exists()).toBe(
      true
    );
  });

  it("+ on an UNNAMED project folder sends a payload the production IPC schema accepts (TODO-01, AC-03)", async () => {
    // No explicit label on the binding: displayName is "" and the sidebar
    // derives the visible name from the folder path.
    const named = sidebarResponse();
    const unnamed = {
      ...named,
      workspaces: [{ ...named.workspaces[0], displayName: "" }],
    };
    apiMocks.bootstrapWorkspace.mockResolvedValue(unnamed);
    setWorkspaceMock.mockResolvedValue(bindingRecord("pending"));
    approveWorkspaceMock.mockResolvedValue(bindingRecord("approved"));

    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').trigger("click");
    await flushPromises();

    expect(setWorkspaceMock).toHaveBeenCalledTimes(1);
    const payload = setWorkspaceMock.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toStrictEqual({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      expectedWorkspaceKey: "ws_a",
      inheritProjectApproval: true,
    });
    expect(workspaceSetSchema.safeParse(payload).success).toBe(true);
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(apiMocks.selectConversation).toHaveBeenCalledWith("v2-new", expect.anything());
    expect(wrapper.find('[data-testid="workspace-conversation-v2-new"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Could not start a new chat in this project.");
  });

  it("the provided selection API forwards an explicit project target (TODO-01, AC-03)", async () => {
    capturedSelectionApi = null;
    await mountLayout({ routeComponent: SelectionProbe, landOnChatRoute: true });
    expect(capturedSelectionApi).not.toBeNull();

    await selectionApi()?.createChat({
      workspaceKey: "ws_a",
      rootPath: "/tmp/project-a",
      label: "Alpha",
      approvalState: "approved",
    });
    await flushPromises();

    expect(setWorkspaceMock).toHaveBeenCalledWith({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      label: "Alpha",
      expectedWorkspaceKey: "ws_a",
      inheritProjectApproval: true,
    });
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(apiMocks.selectConversation).toHaveBeenCalledWith("v2-new", expect.anything());
  });

  it("+ on a project whose folder vanished shows the localized notice and selects nothing (TODO-02)", async () => {
    setWorkspaceMock.mockRejectedValue(new Error("project_folder_not_found"));
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').trigger("click");
    await flushPromises();

    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(apiMocks.selectConversation).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("This project has no folder on disk.");
    expect(wrapper.find('[data-testid="workspace-conversation-v2-new"]').exists()).toBe(false);
  });

  it("+ on a project whose folder now resolves elsewhere shows the changed-folder notice (TODO-02)", async () => {
    setWorkspaceMock.mockRejectedValue(new Error("project_folder_changed"));
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').trigger("click");
    await flushPromises();

    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(apiMocks.selectConversation).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("This project now points to a different folder.");
  });

  it("the provided selection API without a target keeps the global New chat behaviour", async () => {
    capturedSelectionApi = null;
    await mountLayout({ routeComponent: SelectionProbe, landOnChatRoute: true });

    await selectionApi()?.createChat();
    await flushPromises();

    expect(setWorkspaceMock).not.toHaveBeenCalled();
    expect(apiMocks.selectConversation).toHaveBeenCalledWith("v2-new", expect.anything());
  });

  it("Delete project opens the dialog with name, count and disk notice; cancel deletes nothing (AC-08)", async () => {
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-delete-ws_a"]').trigger("click");
    await flushPromises();

    const dialog = wrapper.get('[data-testid="delete-project-dialog"]');
    expect(dialog.text()).toContain("Alpha");
    expect(dialog.text()).toContain("1");
    expect(wrapper.get('[data-testid="delete-project-disk-notice"]').text()).toContain(
      "Your local files and folders on disk will not be deleted."
    );

    await wrapper.get('[data-testid="delete-project-cancel"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(false);
    expect(apiMocks.deleteProject).not.toHaveBeenCalled();
  });

  it("confirm deletes through the API and a busy denial stays visible in the dialog (AC-10)", async () => {
    apiMocks.deleteProject.mockRejectedValue(
      new Error("project_delete_busy: durable run active")
    );
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-delete-ws_a"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-testid="delete-project-confirm"]').trigger("click");
    await flushPromises();

    expect(apiMocks.deleteProject).toHaveBeenCalledWith("ws_a", ["v2-a1"]);
    const alert = wrapper.get('[data-testid="delete-project-error"]');
    expect(alert.text()).toContain("currently running");
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(true);
  });

  it("Show in File Explorer reports a missing folder as a notice (FR-04.5)", async () => {
    apiMocks.openProjectFolder.mockRejectedValue(
      new Error("project_folder_not_found")
    );
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-open-folder-ws_a"]').trigger("click");
    await flushPromises();
    expect(apiMocks.openProjectFolder).toHaveBeenCalledWith("ws_a");
    expect(wrapper.text()).toContain("Project folder could not be found on disk.");
  });
});
