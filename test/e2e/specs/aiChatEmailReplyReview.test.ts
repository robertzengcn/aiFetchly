import { e2eTest as test, expect } from '../fixtures/base';

test('workspace email card remains above composer and sends only after approval', async ({ aiApp }) => {
  await aiApp.mainWindow.getByTestId('workspace-new-chat').click();
  await expect(aiApp.mainWindow.getByTestId('ai-chat-composer')).toBeVisible();
  // Controlled delivery ports: this UI journey must never send real email.
  await aiApp.electronApp.evaluate(({ ipcMain }) => {
    let sent = false;
    for (const channel of ['email:reply:draft:detail', 'email:reply:draft:approve', 'email:reply:send']) ipcMain.removeHandler(channel);
    ipcMain.handle('email:reply:draft:detail', () => ({ status: true, data: {
      id: 42, status: sent ? 'sent' : 'draft', currentRevisionId: 1,
      recipientAddress: 'customer@example.com', subject: 'Review this reply',
      bodyText: Array.from({ length: 30 }, (_, i) => `Reply line ${i}`).join('\n'), requiresHumanReview: false,
    } }));
    ipcMain.handle('email:reply:draft:approve', () => ({ status: true, data: { token: 'ui-test-token', revisionId: 1 } }));
    ipcMain.handle('email:reply:send', (_event, raw: unknown) => {
      const input = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { approvalToken?: string };
      if (input.approvalToken !== 'ui-test-token') throw new Error('Approval required');
      sent = true;
      return { status: true, data: { status: 'sent', attemptId: 1, sentAt: '', requestCorrelationId: 'ui-test' } };
    });
  });
  await aiApp.mainWindow.evaluate(() => {
    type Store = { messages: Array<Record<string, unknown>> };
    const app = document.querySelector('#app') as Element & { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, Store> } } } } };
    const store = app.__vue_app__.config.globalProperties.$pinia._s.get('selectedConversation');
    if (!store) throw new Error('Selected conversation store missing');
    store.messages.push({ id: 'email-review-test', role: 'assistant', content: '', messageType: 'tool_result', conversationId: 'test', metadata: { toolName: 'create_email_reply_draft', toolCallId: 'reply-test', toolResult: { operationStatus: 'success', draftId: 42 } } });
  });
  const card = aiApp.mainWindow.getByTestId('email-reply-review');
  await expect(card).toContainText('customer@example.com');
  const approve = card.getByTestId('email-reply-approve-send');
  await approve.scrollIntoViewIfNeeded();
  const buttonBox = await approve.boundingBox();
  const composerBox = await aiApp.mainWindow.getByTestId('chat-composer-panel').boundingBox();
  expect(buttonBox).not.toBeNull();
  expect(composerBox).not.toBeNull();
  expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(composerBox!.y);
  await approve.click();
  await expect(card).toContainText('Email sent');
  await expect(approve).toHaveCount(0);
});

test('workspace email card lets user edit subject and body before sending', async ({ aiApp }) => {
  await aiApp.mainWindow.getByTestId('workspace-new-chat').click();
  await expect(aiApp.mainWindow.getByTestId('ai-chat-composer')).toBeVisible();
  await aiApp.electronApp.evaluate(({ ipcMain }) => {
    let sent = false;
    let currentRevisionId = 1;
    let subject = 'Initial subject';
    let bodyText = 'Initial reply body';
    for (const channel of [
      'email:reply:draft:detail',
      'email:reply:draft:update',
      'email:reply:draft:approve',
      'email:reply:send',
    ]) ipcMain.removeHandler(channel);
    ipcMain.handle('email:reply:draft:detail', () => ({
      status: true,
      data: {
        id: 43,
        status: sent ? 'sent' : 'draft',
        currentRevisionId,
        recipientAddress: 'customer@example.com',
        subject,
        bodyText,
        requiresHumanReview: false,
      },
    }));
    ipcMain.handle('email:reply:draft:update', (_event, raw: unknown) => {
      const input = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
        subject: string;
        bodyText: string;
      };
      subject = input.subject;
      bodyText = input.bodyText;
      currentRevisionId = 2;
      return { status: true, data: { id: 43 } };
    });
    ipcMain.handle('email:reply:draft:approve', () => ({
      status: true,
      data: { token: `ui-edit-token-rev-${currentRevisionId}`, revisionId: currentRevisionId },
    }));
    ipcMain.handle('email:reply:send', (_event, raw: unknown) => {
      const input = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { approvalToken?: string };
      if (input.approvalToken !== 'ui-edit-token-rev-2') {
        throw new Error('Expected approval token for edited revision');
      }
      sent = true;
      return { status: true, data: { status: 'sent', attemptId: 2, sentAt: '', requestCorrelationId: 'ui-edit-test' } };
    });
  });
  await aiApp.mainWindow.evaluate(() => {
    type Store = { messages: Array<Record<string, unknown>> };
    const app = document.querySelector('#app') as Element & { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, Store> } } } } };
    const store = app.__vue_app__.config.globalProperties.$pinia._s.get('selectedConversation');
    if (!store) throw new Error('Selected conversation store missing');
    store.messages.push({ id: 'email-review-edit-test', role: 'assistant', content: '', messageType: 'tool_result', conversationId: 'test', metadata: { toolName: 'create_email_reply_draft', toolCallId: 'reply-edit-test', toolResult: { operationStatus: 'success', draftId: 43 } } });
  });

  const card = aiApp.mainWindow.getByTestId('email-reply-review');
  await expect(card).toContainText('Initial subject');
  await expect(card).toContainText('Initial reply body');

  await card.getByTestId('email-reply-edit').click();
  await card.getByTestId('email-reply-subject-input').locator('input').fill('Edited subject');
  await card.getByTestId('email-reply-body-input').locator('textarea:visible').fill('Edited reply body');
  await card.getByTestId('email-reply-save').click();

  await expect(card).toContainText('Edited subject');
  await expect(card).toContainText('Edited reply body');

  await card.getByTestId('email-reply-approve-send').click();
  await expect(card).toContainText('Email sent');
  await expect(card.getByTestId('email-reply-edit')).toHaveCount(0);
});
