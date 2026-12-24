import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import type { WorkspaceSummary } from "@/entityTypes/workspaceTypes";

/**
 * Sidebar project actions TODO-03 (pending approval): `+` on a project whose
 * newest binding is still PENDING creates the chat with a pending binding
 * (approval is inherited, never granted implicitly). The center surface only
 * resolves APPROVED workspaces (AI_WORKSPACE_GET), so the user used to see a
 * null workspace and had to pick the same folder again. The required card now
 * detects the pre-bound pending folder and offers to approve it in place —
 * AI execution stays gated until that approval succeeds.
 */

const listWorkspacesMock = vi.hoisted(() => vi.fn());
const approveWorkspaceMock = vi.hoisted(() => vi.fn());
const setWorkspaceMock = vi.hoisted(() => vi.fn());
const pickFolderMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/workspace", () => ({
  listWorkspaces: listWorkspacesMock,
  approveWorkspace: approveWorkspaceMock,
  setWorkspace: setWorkspaceMock,
  pickFolder: pickFolderMock,
}));

import WorkspaceRequiredCard from "@/views/components/aiChatV2/WorkspaceRequiredCard.vue";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      workspace: {
        required: {
          title: "Choose a workspace folder",
          body: "Pick a folder for this conversation's workspace.",
          pick: "Pick folder",
          cancel: "Cancel",
          pendingBody: 'This chat is already bound to "{folder}". Approve it to use that folder here.',
          pendingApprove: "Approve folder",
          pendingPickAnother: "Pick another folder",
          approveFailed: "Failed to approve workspace.",
        },
      },
    },
  },
});

function binding(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    id: 7,
    conversationId: "v2-conv-1",
    rootPath: "/home/me/projects/client-site",
    label: null,
    approvalState: "pending",
    ...overrides,
  };
}

function mountCard(conversationId = "v2-conv-1"): ReturnType<typeof mount> {
  return mount(WorkspaceRequiredCard, {
    props: { conversationId },
    global: {
      plugins: [i18n],
      stubs: {
        VIcon: true,
        VCard: { template: "<div><slot /></div>" },
        VCardItem: { template: "<div><slot /></div>" },
        VCardText: { template: "<div><slot /></div>" },
        VCardActions: { template: "<div><slot /></div>" },
        VSpacer: true,
        VBtn: {
          template:
            '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>',
          props: ["disabled", "loading", "color", "variant"],
          emits: ["click"],
        },
      },
    },
  });
}

beforeEach(() => {
  listWorkspacesMock.mockReset();
  approveWorkspaceMock.mockReset();
  setWorkspaceMock.mockReset();
  pickFolderMock.mockReset();
  listWorkspacesMock.mockResolvedValue([]);
  approveWorkspaceMock.mockResolvedValue(binding({ approvalState: "approved" }));
});

describe("WorkspaceRequiredCard — pre-bound pending folder (TODO-03)", () => {
  it("offers the pre-bound pending folder by name without re-picking", async () => {
    listWorkspacesMock.mockResolvedValue([
      binding({ id: 7, approvalState: "revoked", rootPath: "/old" }),
      binding({ id: 8 }),
    ]);
    const wrapper = mountCard();
    await flushPromises();

    expect(listWorkspacesMock).toHaveBeenCalledWith("v2-conv-1");
    const body = wrapper.text();
    expect(body).toContain("client-site");
    expect(wrapper.find('[data-testid="workspace-required-approve"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="workspace-required-pick"]').exists()).toBe(true);
    // No binding was created or approved just by rendering.
    expect(setWorkspaceMock).not.toHaveBeenCalled();
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
  });

  it("approves the pending binding in place and emits approved(id, rootPath)", async () => {
    listWorkspacesMock.mockResolvedValue([binding()]);
    const wrapper = mountCard();
    await flushPromises();

    await wrapper.get('[data-testid="workspace-required-approve"]').trigger("click");
    await flushPromises();

    expect(approveWorkspaceMock).toHaveBeenCalledWith(7);
    expect(pickFolderMock).not.toHaveBeenCalled();
    expect(setWorkspaceMock).not.toHaveBeenCalled();
    expect(wrapper.emitted("approved")).toEqual([[7, "/home/me/projects/client-site"]]);
  });

  it("keeps the card open with an inline error when the approval fails", async () => {
    listWorkspacesMock.mockResolvedValue([binding()]);
    approveWorkspaceMock.mockResolvedValue(null);
    const wrapper = mountCard();
    await flushPromises();

    await wrapper.get('[data-testid="workspace-required-approve"]').trigger("click");
    await flushPromises();

    expect(wrapper.emitted("approved")).toBeUndefined();
    expect(wrapper.text()).toContain("Failed to approve workspace.");
    expect(wrapper.find('[data-testid="workspace-required-approve"]').exists()).toBe(true);
  });

  it("falls back to the classic pick-only UI when no pending binding exists", async () => {
    listWorkspacesMock.mockResolvedValue([
      binding({ id: 3, approvalState: "revoked" }),
      binding({ id: 4, approvalState: "approved" }),
    ]);
    const wrapper = mountCard();
    await flushPromises();

    expect(wrapper.find('[data-testid="workspace-required-approve"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-required-pick"]').exists()).toBe(true);
  });

  it("falls back to the classic UI when the binding lookup fails (non-fatal)", async () => {
    listWorkspacesMock.mockRejectedValue(new Error("ipc down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const wrapper = mountCard();
      await flushPromises();
      expect(wrapper.find('[data-testid="workspace-required-approve"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="workspace-required-pick"]').exists()).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
