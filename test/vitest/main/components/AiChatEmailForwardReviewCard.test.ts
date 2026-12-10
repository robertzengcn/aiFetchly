import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import AiChatEmailForwardReviewCard from "@/views/components/aiChatWorkspace/AiChatEmailForwardReviewCard.vue";
import en from "@/views/lang/en";
import {
  authorizeForwardRevision,
  discardForwardDraft,
  getForwardDraftDetail,
  sendApprovedForward,
  type ForwardDraftPreviewDto,
} from "@/views/api/emailorganization";

vi.mock("@/views/api/emailorganization", () => ({
  getForwardDraftDetail: vi.fn(),
  authorizeForwardRevision: vi.fn(),
  sendApprovedForward: vi.fn(),
  discardForwardDraft: vi.fn(),
}));

const samplePreview: ForwardDraftPreviewDto = {
  draftId: 7,
  revisionId: 11,
  revisionNumber: 1,
  messageId: 20,
  sourceEmailServiceId: 1,
  sendingAccountId: 1,
  fromName: "David",
  fromAddress: "david@aiagentlnc.com",
  to: ["zengjianze@gmail.com"],
  cc: ["cc@example.com"],
  bcc: [],
  subject: "Fwd: I want to purchase aifetchly",
  note: "FYI please review",
  attachmentManifest: [
    {
      partId: "p1",
      displayName: "quote.pdf",
      contentType: "application/pdf",
      decodedSize: 2048,
      contentHash: "abc",
      disposition: "attachment",
      contentId: null,
      selected: true,
    },
  ],
  selectedAttachmentCount: 1,
  selectedAttachmentBytes: 2048,
  bodyPreviewText:
    "<script>alert(1)</script>\n---------- Forwarded message ----------\nI want to purchase your software.",
  validationFindings: [],
  composedHash: "hash123",
  composedMessageId: "<msg@example.com>",
  expiresAt: "2026-12-07T09:07:00.000Z",
  expired: false,
};

function mountCard(props: { draftId: number; revisionId?: number } = { draftId: 7 }): ReturnType<typeof mount> {
  return mount(AiChatEmailForwardReviewCard, {
    props,
    global: {
      plugins: [
        createI18n({
          legacy: false,
          locale: "en",
          messages: { en },
          missingWarn: false,
        }),
      ],
      stubs: {
        VCard: { template: '<section v-bind="$attrs"><slot /></section>' },
        VCardText: { template: '<div><slot /></div>' },
        VIcon: { template: '<span />' },
        VChip: { template: '<span v-bind="$attrs"><slot /></span>' },
        VProgressLinear: { template: '<div data-testid="loading-bar" />' },
        VAlert: { template: '<div v-bind="$attrs"><slot /></div>' },
        VBtn: {
          inheritAttrs: false,
          props: ["loading", "disabled"],
          emits: ["click"],
          template:
            '<button v-bind="$attrs" :disabled="disabled" :data-loading="loading ? \'true\' : undefined" @click="$emit(\'click\')"><slot /></button>',
        },
        EmailOrganizationOperationCard: {
          props: ["operationId"],
          template:
            '<article data-testid="embedded-op-card" :data-operation-id="operationId"></article>',
        },
      },
    },
  });
}

describe("AiChatEmailForwardReviewCard", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getForwardDraftDetail).mockResolvedValue(samplePreview);
  });

  it("displays email envelope, attachments, and body safely before sending", async () => {
    const wrapper = mountCard();
    await flushPromises();

    expect(wrapper.text()).toContain("David <david@aiagentlnc.com>");
    expect(wrapper.get('[data-testid="forward-review-to"]').text()).toContain(
      "zengjianze@gmail.com"
    );
    expect(wrapper.get('[data-testid="forward-review-subject"]').text()).toContain(
      "Fwd: I want to purchase aifetchly"
    );
    expect(wrapper.text()).toContain("FYI please review");
    expect(wrapper.text()).toContain("quote.pdf (2.0 KB)");
    expect(wrapper.get('[data-testid="forward-review-body"]').text()).toContain(
      "I want to purchase your software."
    );
    expect(wrapper.find("script").exists()).toBe(false);
    expect(sendApprovedForward).not.toHaveBeenCalled();
  });

  it("authorizes and sends the forward when the user clicks Send forward", async () => {
    vi.mocked(authorizeForwardRevision).mockResolvedValue({
      authorizationId: 42,
      expiresInSeconds: 900,
    });
    vi.mocked(sendApprovedForward).mockResolvedValue({
      status: "submitted",
      outcome: "succeeded",
      operationId: "op-20261206-fwd001",
    });

    const wrapper = mountCard();
    await flushPromises();

    await wrapper.get('[data-testid="forward-review-send"]').trigger("click");
    await flushPromises();

    expect(authorizeForwardRevision).toHaveBeenCalledWith({
      draftId: 7,
      revisionId: 11,
    });
    expect(sendApprovedForward).toHaveBeenCalledWith({
      draftId: 7,
      revisionId: 11,
      authorizationId: 42,
    });
    expect(wrapper.find('[data-testid="forward-review-sent"]').exists()).toBe(true);
    expect(
      wrapper.get('[data-testid="embedded-op-card"]').attributes("data-operation-id")
    ).toBe("op-20261206-fwd001");
    expect(wrapper.find('[data-testid="forward-review-send"]').exists()).toBe(false);
  });

  it("surfaces send errors without marking the forward as sent", async () => {
    vi.mocked(authorizeForwardRevision).mockResolvedValue({
      authorizationId: 42,
      expiresInSeconds: 900,
    });
    vi.mocked(sendApprovedForward).mockResolvedValue({
      status: "failed",
      operationId: null,
      error: "SMTP rejected recipient",
    });

    const wrapper = mountCard();
    await flushPromises();

    await wrapper.get('[data-testid="forward-review-send"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[role="alert"]').text()).toContain("SMTP rejected recipient");
    expect(wrapper.find('[data-testid="forward-review-sent"]').exists()).toBe(false);
  });

  it("discards the draft when the user clicks Discard", async () => {
    vi.mocked(discardForwardDraft).mockResolvedValue({ discarded: true });

    const wrapper = mountCard();
    await flushPromises();

    await wrapper.get('[data-testid="forward-review-discard"]').trigger("click");
    await flushPromises();

    expect(discardForwardDraft).toHaveBeenCalledWith(7);
    expect(wrapper.find('[data-testid="forward-review-discarded"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="forward-review-send"]').exists()).toBe(false);
  });

  it("hides the send button and shows a warning when the draft is expired", async () => {
    vi.mocked(getForwardDraftDetail).mockResolvedValue({
      ...samplePreview,
      expired: true,
    });

    const wrapper = mountCard();
    await flushPromises();

    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="forward-review-send"]').exists()).toBe(false);
  });
});
