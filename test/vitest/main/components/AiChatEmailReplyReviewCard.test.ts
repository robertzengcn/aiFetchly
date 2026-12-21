import { mount, flushPromises } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { onMounted } from 'vue';
import Card from '@/views/components/aiChatWorkspace/AiChatEmailReplyReviewCard.vue';
import {
  getEmailReplyDraft,
  updateEmailReplyDraft,
  approveEmailReplyDraft,
  sendEmailReply,
} from '@/views/api/emailreply';

vi.mock('@/views/api/emailreply', () => ({
  getEmailReplyDraft: vi.fn(),
  updateEmailReplyDraft: vi.fn(),
  approveEmailReplyDraft: vi.fn(),
  sendEmailReply: vi.fn(),
}));

const detail = {
  id: 3,
  currentRevisionId: 1,
  status: 'draft',
  recipientAddress: 'customer@example.com',
  subject: 'Re: Question',
  bodyText: '<script>unsafe</script>\nReply content',
  requiresHumanReview: false,
};

let reviewMountCount = 0;

function render(draftId = 3): ReturnType<typeof mount> {
  return mount(Card, {
    props: { draftId },
    global: {
      plugins: [createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false })],
      stubs: {
        // Mirrors the stub shape used by ReplyDraftReviewCard.test.ts: the
        // loading/disabled props surface as real button attributes so the
        // busy affordance is assertable without booting full Vuetify.
        VBtn: {
          inheritAttrs: false,
          props: ['loading', 'disabled'],
          emits: ['click'],
          template: `<button v-bind="$attrs" :disabled="disabled" :class="{ 'v-btn--loading': loading }" :data-loading="loading ? 'true' : undefined" @click="$emit('click')"><slot /></button>`,
        },
        VTextField: {
          inheritAttrs: false,
          props: ['modelValue', 'label', 'disabled'],
          emits: ['update:modelValue'],
          template: `<input v-bind="$attrs" :value="modelValue" :disabled="disabled" @input="$emit('update:modelValue', $event.target.value)" />`,
        },
        VTextarea: {
          inheritAttrs: false,
          props: ['modelValue', 'label', 'disabled'],
          emits: ['update:modelValue'],
          template: `<textarea v-bind="$attrs" :value="modelValue" :disabled="disabled" @input="$emit('update:modelValue', $event.target.value)" />`,
        },
        ReplyDraftReviewCard: {
          props: ['draftId'],
          setup(): Record<string, never> {
            onMounted(() => {
              reviewMountCount += 1;
            });
            return {};
          },
          template: `<div data-testid="reply-draft-review-stub">{{ draftId }}</div>`,
        },
      },
    },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  reviewMountCount = 0;
  vi.mocked(getEmailReplyDraft).mockResolvedValue(detail as Awaited<ReturnType<typeof getEmailReplyDraft>>);
});

describe('email review approval', () => {
  it('shows saved content safely and only sends after approval click', async () => {
    const wrapper = render();
    await flushPromises();
    expect(wrapper.text()).toContain('customer@example.com');
    expect(wrapper.text()).toContain('Reply content');
    expect(wrapper.find('script').exists()).toBe(false);
    expect(sendEmailReply).not.toHaveBeenCalled();
    vi.mocked(approveEmailReplyDraft).mockResolvedValue({
      approvalId: 1,
      token: 'token',
      revisionId: 1,
      contentHash: 'hash',
    });
    vi.mocked(sendEmailReply).mockResolvedValue({
      status: 'sent',
      attemptId: 1,
      sentAt: '',
      requestCorrelationId: 'r',
    });
    vi.mocked(getEmailReplyDraft).mockResolvedValue({
      ...detail,
      status: 'sent',
    } as Awaited<ReturnType<typeof getEmailReplyDraft>>);
    await wrapper.get('[data-testid="email-reply-approve-send"]').trigger('click');
    await flushPromises();
    expect(sendEmailReply).toHaveBeenCalledWith({ draftId: 3, approvalToken: 'token' });
    expect(wrapper.find('[data-testid="email-reply-approve-send"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="email-reply-edit"]').exists()).toBe(false);
  });

  it('requires another review when the saved revision changed', async () => {
    vi.mocked(approveEmailReplyDraft).mockResolvedValue({
      approvalId: 1,
      token: 'token',
      revisionId: 2,
      contentHash: 'changed',
    });
    const wrapper = render();
    await flushPromises();
    await wrapper.get('[data-testid="email-reply-approve-send"]').trigger('click');
    await flushPromises();
    expect(sendEmailReply).not.toHaveBeenCalled();
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
  });

  it('does not send if approval is refused', async () => {
    vi.mocked(approveEmailReplyDraft).mockRejectedValue(new Error('stale revision'));
    const wrapper = render();
    await flushPromises();
    await wrapper.get('[data-testid="email-reply-approve-send"]').trigger('click');
    await flushPromises();
    expect(sendEmailReply).not.toHaveBeenCalled();
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
  });

  it('shows a busy affordance while approve/send is in flight', async () => {
    const wrapper = render();
    await flushPromises();
    // Hold the approve IPC open so the in-flight busy state is observable —
    // real sends run the pre-send mailbox probe and can take many seconds.
    let resolveApprove!: (v: { approvalId: number; token: string; revisionId: number; contentHash: string }) => void;
    vi.mocked(approveEmailReplyDraft).mockImplementation(
      () => new Promise((resolve) => {
        resolveApprove = resolve;
      })
    );
    await wrapper.get('[data-testid="email-reply-approve-send"]').trigger('click');
    const busyButton = wrapper.get('[data-testid="email-reply-approve-send"]');
    const editButton = wrapper.get('[data-testid="email-reply-edit"]');
    expect(busyButton.attributes('disabled')).toBeDefined();
    expect(editButton.attributes('disabled')).toBeDefined();
    expect(busyButton.classes()).toContain('v-btn--loading');
    expect(busyButton.text()).toContain('Sending');
    resolveApprove({ approvalId: 1, token: 'token', revisionId: 1, contentHash: 'hash' });
    await flushPromises();
    expect(sendEmailReply).toHaveBeenCalledWith({ draftId: 3, approvalToken: 'token' });
  });
});

describe('email review inline editing', () => {
  it('shows edit and approve controls when status is approved, and hides both for non-editable statuses', async () => {
    vi.mocked(getEmailReplyDraft).mockResolvedValueOnce({
      ...detail,
      status: 'approved',
    } as Awaited<ReturnType<typeof getEmailReplyDraft>>);
    const approvedWrapper = render();
    await flushPromises();
    expect(approvedWrapper.find('[data-testid="email-reply-edit"]').exists()).toBe(true);
    expect(approvedWrapper.find('[data-testid="email-reply-approve-send"]').exists()).toBe(true);

    for (const status of ['failed', 'sending', 'delivery_unknown', 'discarded']) {
      vi.mocked(getEmailReplyDraft).mockResolvedValueOnce({
        ...detail,
        status,
      } as Awaited<ReturnType<typeof getEmailReplyDraft>>);
      const w = render();
      await flushPromises();
      expect(w.find('[data-testid="email-reply-edit"]').exists()).toBe(false);
      expect(w.find('[data-testid="email-reply-approve-send"]').exists()).toBe(false);
    }
  });

  it('opens edit mode with prefilled values, hides approve/send, and cancels cleanly', async () => {
    const wrapper = render();
    await flushPromises();

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    expect(wrapper.find('[data-testid="email-reply-approve-send"]').exists()).toBe(false);

    const subjectInput = wrapper.get('[data-testid="email-reply-subject-input"]');
    const bodyInput = wrapper.get('[data-testid="email-reply-body-input"]');
    expect((subjectInput.element as HTMLInputElement).value).toBe('Re: Question');
    expect((bodyInput.element as HTMLTextAreaElement).value).toBe('<script>unsafe</script>\nReply content');

    await subjectInput.setValue('Changed subject');
    await bodyInput.setValue('Changed body');
    await wrapper.get('[data-testid="email-reply-cancel"]').trigger('click');

    expect(updateEmailReplyDraft).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="email-reply-subject-input"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="email-reply-approve-send"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Re: Question');
    expect(wrapper.text()).toContain('Reply content');
  });

  it('shows saving affordance and disables inputs and buttons while save is in flight', async () => {
    let resolveSave!: (v: { id: number }) => void;
    vi.mocked(updateEmailReplyDraft).mockImplementation(
      () => new Promise((resolve) => {
        resolveSave = resolve;
      })
    );
    const wrapper = render();
    await flushPromises();

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('Saving subject');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');

    const saveBtn = wrapper.get('[data-testid="email-reply-save"]');
    const cancelBtn = wrapper.get('[data-testid="email-reply-cancel"]');
    expect(saveBtn.attributes('disabled')).toBeDefined();
    expect(saveBtn.classes()).toContain('v-btn--loading');
    expect(saveBtn.text()).toContain('Saving');
    expect(cancelBtn.attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-testid="email-reply-subject-input"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-testid="email-reply-body-input"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="email-reply-approve-send"]').exists()).toBe(false);

    resolveSave({ id: 3 });
    await flushPromises();
    expect(wrapper.find('[data-testid="email-reply-subject-input"]').exists()).toBe(false);
  });

  it('saves edited subject and body, reloads draft, and sends the new revision', async () => {
    vi.mocked(updateEmailReplyDraft).mockResolvedValue({ id: 3 });
    vi.mocked(getEmailReplyDraft)
      .mockResolvedValueOnce(detail as Awaited<ReturnType<typeof getEmailReplyDraft>>)
      .mockResolvedValueOnce({
        ...detail,
        currentRevisionId: 2,
        subject: 'Re: Updated subject',
        bodyText: 'Updated body text',
      } as Awaited<ReturnType<typeof getEmailReplyDraft>>)
      .mockResolvedValueOnce({
        ...detail,
        currentRevisionId: 2,
        status: 'sent',
        subject: 'Re: Updated subject',
        bodyText: 'Updated body text',
      } as Awaited<ReturnType<typeof getEmailReplyDraft>>);

    const wrapper = render();
    await flushPromises();

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('  Re: Updated subject  ');
    await wrapper.get('[data-testid="email-reply-body-input"]').setValue('Updated body text');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');
    await flushPromises();

    expect(updateEmailReplyDraft).toHaveBeenCalledWith({
      id: 3,
      subject: 'Re: Updated subject',
      bodyText: 'Updated body text',
      bodyHtml: null,
    });
    expect(wrapper.find('[data-testid="email-reply-subject-input"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Re: Updated subject');
    expect(wrapper.text()).toContain('Updated body text');

    vi.mocked(approveEmailReplyDraft).mockResolvedValue({
      approvalId: 2,
      token: 'token-rev-2',
      revisionId: 2,
      contentHash: 'hash-2',
    });
    vi.mocked(sendEmailReply).mockResolvedValue({
      status: 'sent',
      attemptId: 2,
      sentAt: '',
      requestCorrelationId: 'r2',
    });

    await wrapper.get('[data-testid="email-reply-approve-send"]').trigger('click');
    await flushPromises();

    expect(sendEmailReply).toHaveBeenCalledWith({ draftId: 3, approvalToken: 'token-rev-2' });
  });

  it('validates non-empty trimmed subject and body before saving', async () => {
    const wrapper = render();
    await flushPromises();

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('   ');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');

    expect(updateEmailReplyDraft).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="email-reply-validation-error"]').exists()).toBe(true);

    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('Valid subject');
    await wrapper.get('[data-testid="email-reply-body-input"]').setValue(' \n\t ');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');

    expect(updateEmailReplyDraft).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="email-reply-validation-error"]').exists()).toBe(true);
  });

  it('keeps edit mode open with user input when save fails, and clears error on cancel', async () => {
    vi.mocked(updateEmailReplyDraft).mockRejectedValue(new Error('network error'));
    const wrapper = render();
    await flushPromises();

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('Draft subject');
    await wrapper.get('[data-testid="email-reply-body-input"]').setValue('Draft body');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect((wrapper.get('[data-testid="email-reply-subject-input"]').element as HTMLInputElement).value).toBe('Draft subject');
    expect((wrapper.get('[data-testid="email-reply-body-input"]').element as HTMLTextAreaElement).value).toBe('Draft body');

    await wrapper.get('[data-testid="email-reply-cancel"]').trigger('click');
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it('exits edit mode with saved text and shows alert if reload fails after updateEmailReplyDraft succeeds', async () => {
    vi.mocked(updateEmailReplyDraft).mockResolvedValue({ id: 3 });
    vi.mocked(getEmailReplyDraft)
      .mockResolvedValueOnce(detail as Awaited<ReturnType<typeof getEmailReplyDraft>>)
      .mockRejectedValueOnce(new Error('reload failed'));

    const wrapper = render();
    await flushPromises();

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('Persisted subject');
    await wrapper.get('[data-testid="email-reply-body-input"]').setValue('Persisted body');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid="email-reply-subject-input"]').exists()).toBe(false);
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Persisted subject');
    expect(wrapper.text()).toContain('Persisted body');
  });

  it('exits edit mode, clears validationError and stale inputs on draftId change, and ignores in-flight save from prior draft', async () => {
    let resolveSave!: (v: { id: number }) => void;
    vi.mocked(updateEmailReplyDraft).mockImplementation(
      () => new Promise((resolve) => {
        resolveSave = resolve;
      })
    );
    vi.mocked(getEmailReplyDraft)
      .mockResolvedValueOnce(detail as Awaited<ReturnType<typeof getEmailReplyDraft>>)
      .mockResolvedValueOnce({
        ...detail,
        id: 4,
        subject: 'Re: Other draft',
        bodyText: 'Other body',
      } as Awaited<ReturnType<typeof getEmailReplyDraft>>);

    const wrapper = render(3);
    await flushPromises();
    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('   ');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');
    expect(wrapper.find('[data-testid="email-reply-validation-error"]').exists()).toBe(true);

    await wrapper.get('[data-testid="email-reply-subject-input"]').setValue('Draft 3 unsaved');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');

    await wrapper.setProps({ draftId: 4 });
    await flushPromises();

    expect(wrapper.find('[data-testid="email-reply-subject-input"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="email-reply-validation-error"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Re: Other draft');

    // Completing draft 3's save must not overwrite draft 4.
    resolveSave({ id: 3 });
    await flushPromises();
    expect(wrapper.text()).toContain('Re: Other draft');

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    expect((wrapper.get('[data-testid="email-reply-subject-input"]').element as HTMLInputElement).value).toBe('Re: Other draft');
  });

  it('remounts ReplyDraftReviewCard when currentRevisionId changes after save', async () => {
    vi.mocked(updateEmailReplyDraft).mockResolvedValue({ id: 3 });
    vi.mocked(getEmailReplyDraft)
      .mockResolvedValueOnce({
        ...detail,
        requiresHumanReview: true,
        currentRevisionId: 1,
      } as Awaited<ReturnType<typeof getEmailReplyDraft>>)
      .mockResolvedValueOnce({
        ...detail,
        requiresHumanReview: true,
        currentRevisionId: 2,
        bodyText: 'Edited reviewed body',
      } as Awaited<ReturnType<typeof getEmailReplyDraft>>);

    const wrapper = render();
    await flushPromises();
    expect(reviewMountCount).toBe(1);

    await wrapper.get('[data-testid="email-reply-edit"]').trigger('click');
    await wrapper.get('[data-testid="email-reply-body-input"]').setValue('Edited reviewed body');
    await wrapper.get('[data-testid="email-reply-save"]').trigger('click');
    await flushPromises();

    expect(reviewMountCount).toBe(2);
  });
});
