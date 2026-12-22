import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import AiChatProjectDeleteDialog from "@/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      workspaceChat: {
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
          errorQueued:
            "A conversation in this project has a queued turn. Wait for it to finish or cancel it before deleting the project.",
          errorUnverifiable:
            "Could not verify that no chat in this project is running. Try again in a moment.",
          errorChanged:
            "This project's chats changed since you opened this dialog. It now has {count} chat(s). Review and confirm again.",
          partialDeleted: "{count} chat(s) were already deleted.",
        },
      },
    },
  },
});

function mountDialog(
  props: Record<string, unknown> = {}
): ReturnType<typeof mount> {
  return mount(AiChatProjectDeleteDialog, {
    props: {
      modelValue: true,
      projectName: "aiFetchly",
      conversationCount: 3,
      deleting: false,
      error: null,
      ...props,
    },
    global: {
      plugins: [i18n],
      stubs: {
        // The stub's button stands in for the dialog's Escape / backdrop path.
        // Stands in for Vuetify's overlay: role="dialog" lives on THIS root
        // and the component's attrs (aria-labelledby) fall through to it.
        "v-dialog": {
          template:
            '<div v-if="modelValue" role="dialog"><button class="dialog-close-stub" @click="$emit(\'update:modelValue\', false)" /><slot /></div>',
          props: ["modelValue"],
          emits: ["update:modelValue"],
        },
        "v-card": { template: "<div><slot /></div>" },
        "v-card-title": { template: "<h2><slot /></h2>" },
        "v-card-text": { template: "<div><slot /></div>" },
        "v-card-actions": { template: "<div><slot /></div>" },
        "v-spacer": { template: "<span />" },
        "v-icon": { template: "<i />" },
        "v-btn": {
          props: ["disabled", "loading"],
          emits: ["click"],
          template:
            '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
        },
      },
    },
  });
}

describe("AiChatProjectDeleteDialog (FR-06.1 / FR-07.5, AC-08)", () => {
  it("states the project name, the chat count and the disk-safety notice", () => {
    const wrapper = mountDialog();
    expect(wrapper.get('[data-testid="delete-project-dialog"]').text()).toContain(
      "Delete project"
    );
    const description = wrapper.get('[data-testid="delete-project-description"]').text();
    expect(description).toContain("aiFetchly");
    expect(description).toContain("3");
    expect(
      wrapper.get('[data-testid="delete-project-disk-notice"]').text()
    ).toContain("Your local files and folders on disk will not be deleted.");
    expect(wrapper.find('[data-testid="delete-project-error"]').exists()).toBe(false);
  });

  it("renders nothing while closed", () => {
    const wrapper = mountDialog({ modelValue: false });
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(false);
  });

  // TODO-10: exactly ONE cancellation signal — the parent owns modelValue, and
  // a second signal used to run its close handler twice (re-scheduling focus
  // onto the first tree row instead of the opening control).
  it("cancel closes without confirming; cancel changes nothing", async () => {
    const wrapper = mountDialog();
    await wrapper.get('[data-testid="delete-project-cancel"]').trigger("click");
    expect(wrapper.emitted("confirm")).toBeUndefined();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("names the dialog element for assistive tech via aria-labelledby (TODO-10)", () => {
    const wrapper = mountDialog();
    // The stub's root stands in for Vuetify's overlay element (role=dialog).
    const dialog = wrapper.get("[role=\"dialog\"]");
    const titleId = dialog.attributes("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(wrapper.get(`#${titleId}`).text()).toContain("Delete project");
  });

  it("confirm emits confirm exactly once (the parent performs the deletion)", async () => {
    const wrapper = mountDialog();
    await wrapper.get('[data-testid="delete-project-confirm"]').trigger("click");
    expect(wrapper.emitted("confirm")).toHaveLength(1);
    expect(wrapper.emitted("cancel")).toBeUndefined();
  });

  it("disables both actions and ignores Escape while deleting", async () => {
    const wrapper = mountDialog({ deleting: true });
    expect(
      wrapper.get('[data-testid="delete-project-confirm"]').attributes("disabled")
    ).toBeDefined();
    expect(
      wrapper.get('[data-testid="delete-project-cancel"]').attributes("disabled")
    ).toBeDefined();
    await wrapper.get(".dialog-close-stub").trigger("click");
    expect(wrapper.emitted("cancel")).toBeUndefined();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(wrapper.emitted("confirm")).toBeUndefined();
  });

  it("shows the busy-run message inline as an alert (AC-10) and keeps the dialog open", () => {
    const wrapper = mountDialog({ error: "busy" });
    const alert = wrapper.get('[data-testid="delete-project-error"]');
    expect(alert.attributes("role")).toBe("alert");
    expect(alert.text()).toContain("currently running");
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(true);
  });

  it.each([
    ["queued", "has a queued turn"],
    ["unverifiable", "Could not verify that no chat in this project is running"],
  ])("shows actionable copy for the %s denial (TODO-05)", (error, text) => {
    const wrapper = mountDialog({ error });
    const alert = wrapper.get('[data-testid="delete-project-error"]');
    expect(alert.text()).toContain(text);
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(true);
  });

  it("tells the user the membership changed, with the refreshed count, and keeps asking (TODO-05)", () => {
    const wrapper = mountDialog({ error: "changed", conversationCount: 5 });
    const alert = wrapper.get('[data-testid="delete-project-error"]');
    expect(alert.text()).toContain("This project's chats changed since you opened this dialog.");
    expect(alert.text()).toContain("5");
    expect(wrapper.get('[data-testid="delete-project-description"]').text()).toContain("5");
    expect(wrapper.find('[data-testid="delete-project-confirm"]').exists()).toBe(true);
  });

  it("says how many chats a partial failure already deleted, and nothing when none did (TODO-06)", () => {
    const partial = mountDialog({ error: "busy", partialDeletedCount: 2 });
    const note = partial.get('[data-testid="delete-project-partial"]');
    expect(note.text()).toContain("2 chat(s) were already deleted.");
    expect(partial.get('[data-testid="delete-project-error"]').text()).toContain(
      "currently running"
    );

    const none = mountDialog({ error: "busy", partialDeletedCount: null });
    expect(none.find('[data-testid="delete-project-partial"]').exists()).toBe(false);
    const zero = mountDialog({ error: "busy", partialDeletedCount: 0 });
    expect(zero.find('[data-testid="delete-project-partial"]').exists()).toBe(false);
  });

  /**
   * TODO-12: the old code ran `.replace("{count}")` over the ALREADY
   * translated text, so a project named `Client {count}` was announced as
   * `Client 2`. Interpolation happens on the untranslated template only.
   */
  it("keeps a project name that contains placeholder-like text exactly as spelled (TODO-12)", () => {
    const wrapper = mountDialog({ projectName: "Client {count}", conversationCount: 2 });
    const description = wrapper.get('[data-testid="delete-project-description"]').text();
    expect(description).toContain('Delete "Client {count}" and its 2 chat(s)');
    expect(description).not.toContain("Client 2");

    const weird = mountDialog({ projectName: "{project} {count}", conversationCount: 3 });
    expect(weird.get('[data-testid="delete-project-description"]').text()).toContain(
      '"{project} {count}" and its 3 chat(s)'
    );
  });

  it("interpolates the English fallback template correctly when the locale lacks the key (TODO-12)", () => {
    const bare = createI18n({ legacy: false, locale: "en", messages: { en: {} } });
    const wrapper = mount(AiChatProjectDeleteDialog, {
      props: {
        modelValue: true,
        projectName: "Client {count}",
        conversationCount: 2,
        deleting: false,
        error: null,
      },
      global: {
        plugins: [bare],
        stubs: {
          "v-dialog": {
            template:
              '<div v-if="modelValue" role="dialog"><button class="dialog-close-stub" @click="$emit(\'update:modelValue\', false)" /><slot /></div>',
            props: ["modelValue"],
            emits: ["update:modelValue"],
          },
          "v-card": { template: "<div><slot /></div>" },
          "v-card-title": { template: "<h2><slot /></h2>" },
          "v-card-text": { template: "<div><slot /></div>" },
          "v-card-actions": { template: "<div><slot /></div>" },
          "v-spacer": { template: "<span />" },
          "v-icon": { template: "<i />" },
          "v-btn": {
            props: ["disabled", "loading"],
            emits: ["click"],
            template:
              '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    });
    const description = wrapper.get('[data-testid="delete-project-description"]').text();
    expect(description).toBe(
      'Delete "Client {count}" and its 2 chat(s) from AiFetchly? This cannot be undone.'
    );
    // The disk-safety notice falls back too, and the title keeps its name.
    expect(wrapper.text()).toContain("Your local files and folders on disk will not be deleted.");
  });

  it("shows the generic failure message for other errors", () => {
    const wrapper = mountDialog({ error: "failed" });
    expect(wrapper.get('[data-testid="delete-project-error"]').text()).toContain(
      "Could not delete this project"
    );
  });

  it("closes on Escape when idle — one cancel, no second close signal (TODO-10)", async () => {
    const wrapper = mountDialog();
    await wrapper.get(".dialog-close-stub").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });
});
