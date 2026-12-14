import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BrowserCredentialCard from "@/views/components/aiChatV2/BrowserCredentialCard.vue";
import { submitBrowserLoginCredential } from "@/views/api/managedBrowser";

/**
 * PRD A-FR-05: the credential card. Domain comes from the main process;
 * submit goes over the single-use secure channel; "I'll sign in myself"
 * cancels into handoff (C-FR-13).
 */

vi.mock("@/views/api/managedBrowser", () => ({
  submitBrowserLoginCredential: vi.fn().mockResolvedValue({ accepted: true }),
}));

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      browserSignIn: {
        cardTitle: "Secure credentials store",
        disclosure: "The site domain is verified by the app.",
        username: "Username",
        password: "Password",
        saveForFuture: "Save for future use",
        submit: "Sign in",
        createAccount: "Create account",
        updateCredentials: "Update credentials",
        createAccountTitle: "Create an account",
        email: "Email",
        popHint: "The assistant types the username and password into the browser.",
        missingFieldsRegister: "Enter an email and password.",
        signMyself: "I'll sign in myself",
        missingFields: "Enter a username and password.",
        expired: "This sign-in request expired. Try again.",
      },
      common: { cancel: "Cancel" },
    },
  },
});

function mountCard(props: Partial<Record<string, unknown>> = {}) {
  return mount(BrowserCredentialCard, {
    props: {
      requestId: "cred_req_1",
      conversationId: "conv-1",
      siteDomain: "example.test",
      mode: "login",
      prefillUsername: "user@example.test",
      ...props,
    },
    global: {
      plugins: [i18n],
      stubs: {
        VCard: { template: "<div><slot /></div>" },
        VCardTitle: { template: "<div><slot /></div>" },
        VCardText: { template: "<div><slot /></div>" },
        VCardActions: { template: "<div><slot /></div>" },
        VTextField: {
          template:
            "<label>{{ label }}</label><input :value=\"modelValue\" :disabled=\"disabled\" :data-testid=\"$attrs['data-testid']\" @input=\"$emit('update:modelValue', $event.target.value)\" />",
          props: ["modelValue", "label", "disabled"],
          emits: ["update:modelValue"],
        },
        VCheckbox: true,
        VBtn: {
          template: "<button :data-testid=\"$attrs['data-testid']\" @click=\"$emit('click')\"><slot /></button>",
        },
      },
    },
  });
}

beforeEach(() => {
  vi.mocked(submitBrowserLoginCredential).mockClear();
  vi.mocked(submitBrowserLoginCredential).mockResolvedValue({ accepted: true });
});

describe("BrowserCredentialCard (A-FR-05)", () => {
  it("renders the Secure credentials store title, site domain, and pre-filled username", () => {
    const wrapper = mountCard();
    expect(wrapper.text()).toContain("Secure credentials store");
    expect(wrapper.text()).toContain("example.test");
    expect(wrapper.find('[data-testid="credential-username"]').exists()).toBe(true);
  });

  it("renders update mode with validation reason and Update credentials button", async () => {
    const reason =
      "Email addresses are not valid usernames. Usernames can only contain letters, digits, dashes and underscores.";
    const wrapper = mountCard({ mode: "update", reason });
    expect(wrapper.text()).toContain("Secure credentials store");
    expect(wrapper.find('[data-testid="credential-reason"]').text()).toContain(reason);
    expect(wrapper.find('[data-testid="credential-submit"]').text()).toContain("Update credentials");
    await wrapper.find('[data-testid="credential-username"]').setValue("valid_user_99");
    await wrapper.find('[data-testid="credential-password"]').setValue("new-secret-pw");
    await wrapper.find('[data-testid="credential-submit"]').trigger("click");
    await flushPromises();
    expect(submitBrowserLoginCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "valid_user_99",
        password: "new-secret-pw",
        cancelled: false,
      })
    );
  });

  it("uses 'Create account' wording in register mode (A-FR-12)", () => {
    const wrapper = mountCard({ mode: "register" });
    expect(wrapper.text()).toContain("Create an account");
    expect(wrapper.text()).toContain("Email");
    expect(wrapper.html()).toContain("Create account");
  });

  it("submits username, email, and password over the secure channel", async (): Promise<void> => {
    const wrapper = mountCard();
    await wrapper.find('[data-testid="credential-username"]').setValue("ada");
    await wrapper.find('[data-testid="credential-email"]').setValue("ada@example.test");
    await wrapper.find('[data-testid="credential-password"]').setValue("sentinel-password");
    await wrapper.find('[data-testid="credential-submit"]').trigger("click");
    await flushPromises();
    expect(submitBrowserLoginCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "cred_req_1",
        conversationId: "conv-1",
        username: "ada",
        email: "ada@example.test",
        password: "sentinel-password",
        save: true,
        cancelled: false,
      })
    );
    expect(wrapper.emitted("submitted")).toBeTruthy();
  });

  it("A-FR-05: a password-only card disables the username and still submits", async () => {
    const wrapper = mountCard({ passwordOnly: true });
    await flushPromises();
    const username = wrapper.find("input[data-testid='credential-username']");
    expect((username.element as HTMLInputElement).disabled).toBe(true);
    expect((username.element as HTMLInputElement).value).toBe(
      "user@example.test"
    );
    await wrapper.find("input[data-testid='credential-password']").setValue("pw-only");
    const submitBtn = wrapper
      .findAll("button")
      .find((b) => b.attributes("data-testid") === "credential-submit");
    expect(submitBtn).toBeDefined();
    await submitBtn!.trigger("click");
    await flushPromises();
    expect(submitBrowserLoginCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "cred_req_1",
        conversationId: "conv-1",
        username: "user@example.test",
        password: "pw-only",
        cancelled: false,
      })
    );
  });

  it("cancelled submit ('I'll sign in myself') requests handoff (C-FR-13)", async () => {
    const wrapper = mountCard();
    await wrapper.find('[data-testid="credential-self"]').trigger("click");
    await flushPromises();
    expect(submitBrowserLoginCredential).toHaveBeenCalledWith(
      expect.objectContaining({ cancelled: true, save: false })
    );
    expect(wrapper.emitted("handoff")).toBeTruthy();
  });

  it("shows an expiry message and emits expired when the single-use request was consumed", async () => {
    vi.mocked(submitBrowserLoginCredential).mockResolvedValue({ accepted: false });
    const wrapper = mountCard();
    await wrapper.find('[data-testid="credential-username"]').setValue("user@example.test");
    await wrapper.find('[data-testid="credential-password"]').setValue("sentinel-password");
    await wrapper.find('[data-testid="credential-submit"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("expired");
    expect(wrapper.emitted("submitted")).toBeFalsy();
    expect(wrapper.emitted("expired")).toBeTruthy();
  });
});
