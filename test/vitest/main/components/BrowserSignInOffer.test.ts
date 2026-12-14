import { flushPromises, mount } from "@vue/test-utils";
import type { GlobalMountOptions } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BrowserControlCards from "@/views/components/aiChatV2/BrowserControlCards.vue";
import BrowserSignInHistoryCards from "@/views/components/aiChatV2/BrowserSignInHistoryCards.vue";
import { signInCardRecords } from "@/views/components/aiChatV2/signInCardHistory";

/**
 * The chat sign-in card is a rectangle. Cancel only closes the form.
 * The card stays so it can be opened again, including after it is saved.
 */

const harness = vi.hoisted(() => {
  const listeners = new Set<(request: unknown) => void>();
  return {
    listeners,
    listPending: vi.fn(
      async (_conversationId: string): Promise<unknown[]> => []
    ),
    submit: vi.fn(
      async (_input: unknown): Promise<{ accepted: boolean }> => ({
        accepted: true,
      })
    ),
  };
});

vi.mock("@/views/api/managedBrowser", () => ({
  listPendingBrowserCredentials: (conversationId: string): Promise<unknown[]> =>
    harness.listPending(conversationId),
  onManagedBrowserCredentialRequest: (
    cb: (request: unknown) => void
  ): (() => void) => {
    harness.listeners.add(cb);
    return (): boolean => harness.listeners.delete(cb);
  },
  onManagedBrowserBatchEvent: (): (() => void) => () => undefined,
  onManagedBrowserAccountPickerRequest: (): (() => void) => () => undefined,
  onManagedBrowserSiteConfirmRequest: (): (() => void) => () => undefined,
  onManagedBrowserBatchConfirmRequest: (): (() => void) => () => undefined,
  onManagedBrowserBatchConfirmCancelled: (): (() => void) => () => undefined,
  submitBrowserLoginCredential: (
    input: unknown
  ): Promise<{ accepted: boolean }> => harness.submit(input),
  submitBrowserAccountPicker: (): Promise<{ accepted: boolean }> =>
    Promise.resolve({ accepted: true }),
  submitBrowserSiteConfirm: (): Promise<{ accepted: boolean }> =>
    Promise.resolve({ accepted: true }),
  submitBrowserBatchConfirm: (): Promise<{ accepted: boolean }> =>
    Promise.resolve({ accepted: true }),
  browserBatchReturnNow: (): Promise<{ ok: boolean }> =>
    Promise.resolve({ ok: true }),
  pauseBrowserTask: (): Promise<{ ok: boolean }> => Promise.resolve({ ok: true }),
  resumeBrowserTask: (): Promise<{ ok: boolean }> => Promise.resolve({ ok: true }),
  stopBrowserTask: (): Promise<{ ok: boolean }> => Promise.resolve({ ok: true }),
}));

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      browserSignIn: {
        cardTitle: "Sign in required",
        openCard: "Sign in",
        openCardHint: "Username, email, and password",
        saved: "Saved",
        clickToReview: "Click to review",
        popHint: "The assistant types the username and password into the browser.",
        username: "Username",
        email: "Email",
        password: "Password",
        saveForFuture: "Save",
        submit: "Sign in",
        signMyself: "I'll sign in myself",
        missingFields: "Enter a username or email, and a password.",
        expired: "Expired",
      },
      common: { cancel: "Cancel" },
    },
  },
});

function emitRequest(): void {
  const request = {
    requestId: "cred-offer",
    conversationId: "conv-a",
    sessionId: "mb_offer",
    siteDomain: "dev.to",
    mode: "login" as const,
    prefillUsername: "ada",
    passwordOnly: false,
    createdAt: Date.now(),
  };
  for (const listener of harness.listeners) {
    listener(request);
  }
}

function offerGlobal(): GlobalMountOptions {
  return {
    plugins: [i18n],
    stubs: {
      VCard: { template: "<div><slot /></div>" },
      VCardTitle: { template: "<div><slot /></div>" },
      VCardText: { template: "<div><slot /></div>" },
      VCardActions: { template: "<div><slot /></div>" },
      VTextField: {
        template:
          "<label>{{ label }}</label><input :value=\"modelValue\" :data-testid=\"$attrs['data-testid']\" @input=\"$emit('update:modelValue', $event.target.value)\" />",
        props: ["modelValue", "label"],
        emits: ["update:modelValue"],
      },
      VCheckbox: true,
      VBtn: {
        emits: ["click"],
        template:
          "<button :data-testid=\"$attrs['data-testid']\" @click=\"$emit('click')\"><slot /></button>",
      },
    },
  };
}

async function mountOffer(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(BrowserControlCards, {
    props: { conversationId: "conv-a" },
    global: offerGlobal(),
  });
  await flushPromises();
  return wrapper;
}

function placeTranscriptMessage(messageId: string): void {
  const host = document.createElement("div");
  host.className = "workspace-transcript";
  const message = document.createElement("div");
  message.setAttribute("data-message-id", messageId);
  host.appendChild(message);
  document.body.appendChild(host);
}

interface HistoryMounts {
  pinned: ReturnType<typeof mount>;
  anchor: ReturnType<typeof mount>;
  tail: ReturnType<typeof mount>;
}

async function mountHistory(): Promise<HistoryMounts> {
  const anchor = mount(BrowserSignInHistoryCards, {
    props: { conversationId: "conv-a", afterMessageId: "msg-9" },
    global: offerGlobal(),
  });
  const tail = mount(BrowserSignInHistoryCards, {
    props: { conversationId: "conv-a", trailing: true },
    global: offerGlobal(),
  });
  const pinned = mount(BrowserControlCards, {
    props: { conversationId: "conv-a", completedInTranscript: true },
    global: offerGlobal(),
  });
  await flushPromises();
  return { pinned, anchor, tail };
}

async function submitOpenCard(pinned: ReturnType<typeof mount>): Promise<void> {
  await pinned.find("[data-testid='browser-sign-in-offer']").trigger("click");
  await pinned.find("[data-testid='credential-username']").setValue("ada");
  await pinned.find("[data-testid='credential-email']").setValue("ada@dev.to");
  await pinned.find("[data-testid='credential-password']").setValue("secret-pass");
  await pinned.find("[data-testid='credential-submit']").trigger("click");
  await flushPromises();
}

describe("chat sign-in offer", () => {
  beforeEach((): void => {
    sessionStorage.clear();
    signInCardRecords.value = [];
    document.querySelectorAll(".workspace-transcript").forEach((node: Element): void => {
      node.remove();
    });
    harness.submit.mockClear();
    harness.listeners.clear();
  });

  it("keeps a rectangular card after cancel and a review after submit", async (): Promise<void> => {
    const wrapper = await mountOffer();
    emitRequest();
    await flushPromises();

    const offer = wrapper.find("[data-testid='browser-sign-in-offer']");
    expect(offer.exists()).toBe(true);
    expect(offer.text()).toContain("Sign in required");
    expect(offer.text()).toContain("dev.to");
    expect(wrapper.find(".browser-sign-in-pop--open").exists()).toBe(false);

    await offer.trigger("click");
    expect(wrapper.find(".browser-sign-in-pop--open").exists()).toBe(true);
    expect(wrapper.find("[data-testid='credential-email']").exists()).toBe(true);

    await wrapper.find("[data-testid='credential-cancel']").trigger("click");
    await flushPromises();
    expect(harness.submit).not.toHaveBeenCalled();
    expect(wrapper.find("[data-testid='browser-sign-in-offer']").exists()).toBe(true);
    expect(wrapper.find(".browser-sign-in-pop--open").exists()).toBe(false);

    await wrapper.find("[data-testid='browser-sign-in-offer']").trigger("click");
    await wrapper.find("[data-testid='credential-username']").setValue("ada");
    await wrapper.find("[data-testid='credential-email']").setValue("ada@dev.to");
    await wrapper.find("[data-testid='credential-password']").setValue("secret-pass");
    await wrapper.find("[data-testid='credential-submit']").trigger("click");
    await flushPromises();

    expect(harness.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "ada",
        email: "ada@dev.to",
        password: "secret-pass",
      })
    );
    expect(wrapper.find(".browser-sign-in-pop--open").exists()).toBe(false);
    const checked = wrapper.find("[data-testid='browser-sign-in-checked']");
    expect(checked.exists()).toBe(true);
    expect(checked.text()).toContain("✓");
    expect(checked.text()).toContain("dev.to");
    expect(checked.text()).toContain("Saved");

    await checked.trigger("click");
    const review = wrapper.find("[data-testid='browser-sign-in-review']");
    expect(review.exists()).toBe(true);
    expect(review.text()).toContain("dev.to");
    expect(review.find("[data-testid='review-username']").text()).toContain("ada");
    expect(review.find("[data-testid='review-email']").text()).toContain("ada@dev.to");
    expect(review.find("[data-testid='review-password']").text()).toContain("••••••••");
    expect(review.text()).not.toContain("Saved");
    expect(review.text()).not.toContain("secret-pass");
  });

  it("leaves space between the sign-in card and the chat around it", async (): Promise<void> => {
    const wrapper = await mountOffer();
    emitRequest();
    await flushPromises();
    const slot = wrapper.get(".browser-sign-in-slot");
    expect(slot.find("[data-testid='browser-sign-in-offer']").exists()).toBe(true);
    expect(slot.attributes("style")).toContain("margin: 12px 0px 16px");
  });

  it("moves a submitted card into the transcript after the latest message", async (): Promise<void> => {
    placeTranscriptMessage("msg-9");
    const { pinned, anchor, tail } = await mountHistory();
    emitRequest();
    await flushPromises();

    expect(pinned.find("[data-testid='browser-sign-in-offer']").exists()).toBe(true);
    expect(anchor.find("[data-testid='browser-sign-in-checked']").exists()).toBe(false);

    await submitOpenCard(pinned);

    expect(pinned.find("[data-testid='browser-sign-in-checked']").exists()).toBe(false);
    expect(pinned.find("[data-testid='browser-sign-in-offer']").exists()).toBe(false);
    const checked = anchor.get("[data-testid='browser-sign-in-checked']");
    expect(checked.text()).toContain("dev.to");
    expect(checked.text()).toContain("Saved");
    expect(tail.find("[data-testid='browser-sign-in-checked']").exists()).toBe(false);
    expect(anchor.get(".browser-sign-in-slot").attributes("style")).toContain(
      "margin: 12px 0px 16px"
    );
  });

  it("keeps a submitted card at the transcript tail when no message is on screen", async (): Promise<void> => {
    const { pinned, anchor, tail } = await mountHistory();
    emitRequest();
    await flushPromises();
    await submitOpenCard(pinned);

    expect(pinned.find("[data-testid='browser-sign-in-checked']").exists()).toBe(false);
    expect(anchor.find("[data-testid='browser-sign-in-checked']").exists()).toBe(false);
    expect(tail.find("[data-testid='browser-sign-in-checked']").exists()).toBe(true);
  });

  it("keeps the submitted receipt in the transcript when the chat is reopened", async (): Promise<void> => {
    placeTranscriptMessage("msg-9");
    const { pinned, anchor } = await mountHistory();
    emitRequest();
    await flushPromises();
    await submitOpenCard(pinned);

    await pinned.setProps({ conversationId: "conv-b" });
    await flushPromises();
    await pinned.setProps({ conversationId: "conv-a" });
    await flushPromises();

    expect(pinned.find("[data-testid='browser-sign-in-offer']").exists()).toBe(false);
    expect(anchor.findAll("[data-testid='browser-sign-in-checked']")).toHaveLength(1);
    expect(harness.submit).toHaveBeenCalledTimes(1);
  });

  it("moves a self sign-in card into the transcript", async (): Promise<void> => {
    placeTranscriptMessage("msg-9");
    const { pinned, anchor } = await mountHistory();
    emitRequest();
    await flushPromises();
    await pinned.find("[data-testid='browser-sign-in-offer']").trigger("click");
    await pinned.find("[data-testid='credential-self']").trigger("click");
    await flushPromises();

    expect(pinned.find("[data-testid='browser-sign-in-offer']").exists()).toBe(false);
    const moved = anchor.get("[data-testid='browser-sign-in-offer']");
    expect(moved.text()).toContain("I'll sign in myself");
    expect(moved.text()).not.toContain("secret-pass");
  });
});
