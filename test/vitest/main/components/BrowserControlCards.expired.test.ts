import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BrowserControlCards from "@/views/components/aiChatV2/BrowserControlCards.vue";
import { signInCardRecords } from "@/views/components/aiChatV2/signInCardHistory";
import type { BrowserCredentialRequestEvent } from "@/views/api/managedBrowser";

let credentialListener: ((event: BrowserCredentialRequestEvent) => void) | null = null;
const listPendingCredentials = vi.fn<
  (conversationId: string) => Promise<BrowserCredentialRequestEvent[]>
>(async (): Promise<BrowserCredentialRequestEvent[]> => []);

vi.mock("@/views/api/managedBrowser", () => ({
  onManagedBrowserBatchEvent: (): (() => void) => (): void => undefined,
  onManagedBrowserCredentialRequest: (
    cb: (event: BrowserCredentialRequestEvent) => void
  ): (() => void) => {
    credentialListener = cb;
    return (): void => {
      credentialListener = null;
    };
  },
  onManagedBrowserAccountPickerRequest: (): (() => void) => (): void => undefined,
  onManagedBrowserSiteConfirmRequest: (): (() => void) => (): void => undefined,
  onManagedBrowserBatchConfirmRequest: (): (() => void) => (): void => undefined,
  onManagedBrowserBatchConfirmCancelled: (): (() => void) => (): void => undefined,
  listPendingBrowserCredentials: (
    conversationId: string
  ): Promise<BrowserCredentialRequestEvent[]> =>
    listPendingCredentials(conversationId),
  submitBrowserLoginCredential: vi.fn().mockResolvedValue({ accepted: false }),
  submitBrowserAccountPicker: vi.fn().mockResolvedValue({ accepted: true }),
  submitBrowserSiteConfirm: vi.fn().mockResolvedValue({ accepted: true }),
  submitBrowserBatchConfirm: vi.fn().mockResolvedValue({ accepted: true }),
  pauseBrowserTask: vi.fn().mockResolvedValue({ status: true }),
  resumeBrowserTask: vi.fn().mockResolvedValue({ status: true }),
  stopBrowserTask: vi.fn().mockResolvedValue({ status: true }),
  browserBatchReturnNow: vi.fn().mockResolvedValue({ status: true }),
}));

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      browserSignIn: {
        cardTitle: "Sign in required",
        createAccountTitle: "Create an account",
        openCardHint: "Username, email, and password",
        saved: "Saved",
        signMyself: "I'll sign in myself",
        clickToReview: "Click to review",
        expired: "This sign-in request expired. Try again.",
        username: "Username",
        email: "Email",
        password: "Password",
        saveForFuture: "Save for future use",
        submit: "Sign in",
        createAccount: "Create account",
        popHint: "After you submit, the assistant types the username and password into the browser.",
        missingFields: "Enter a username and password.",
      },
      common: { cancel: "Cancel" },
    },
  },
});

beforeEach((): void => {
  sessionStorage.clear();
  signInCardRecords.value = [];
  credentialListener = null;
  listPendingCredentials.mockReset();
  listPendingCredentials.mockResolvedValue([]);
});

describe("BrowserControlCards expired credential card dismissal", () => {
  it("removes the card from the bottom when it expires on submit", async (): Promise<void> => {
    const wrapper = mount(BrowserControlCards, {
      props: { conversationId: "conv-exp" },
      global: { plugins: [i18n] },
    });
    await flushPromises();
    credentialListener?.({
      requestId: "cred-expired-1",
      conversationId: "conv-exp",
      sessionId: "mb_cred0000009",
      siteDomain: "example.test",
      mode: "register",
      prefillUsername: null,
      passwordOnly: false,
      createdAt: Date.now(),
    });
    await flushPromises();
    const card = wrapper.findComponent({ name: "BrowserCredentialCard" });
    expect(card.exists()).toBe(true);
    expect(wrapper.find('[data-testid="browser-sign-in-offer"]').exists()).toBe(true);
    card.vm.$emit("expired");
    await flushPromises();
    expect(wrapper.findComponent({ name: "BrowserCredentialCard" }).exists()).toBe(false);
    expect(wrapper.find('[data-testid="browser-sign-in-offer"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("prunes stale open cards when pending list from main process is empty", async (): Promise<void> => {
    listPendingCredentials.mockResolvedValueOnce([]);
    const wrapper = mount(BrowserControlCards, {
      props: { conversationId: "conv-stale-open" },
      global: { plugins: [i18n] },
    });
    await flushPromises();
    credentialListener?.({
      requestId: "cred-stale-open-1",
      conversationId: "conv-stale-open",
      sessionId: "mb_cred0000010",
      siteDomain: "example.test",
      mode: "register",
      prefillUsername: null,
      passwordOnly: false,
      createdAt: Date.now(),
    });
    await flushPromises();
    expect(wrapper.find('[data-testid="browser-sign-in-offer"]').exists()).toBe(true);
    listPendingCredentials.mockResolvedValueOnce([]);
    await wrapper.setProps({ conversationId: "conv-other" });
    await flushPromises();
    listPendingCredentials.mockResolvedValueOnce([]);
    await wrapper.setProps({ conversationId: "conv-stale-open" });
    await flushPromises();
    expect(wrapper.find('[data-testid="browser-sign-in-offer"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
