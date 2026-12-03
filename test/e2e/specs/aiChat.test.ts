/**
 * AI chat Electron integration specs (design §15.2-15.3, test matrix T-03/T-04/T-05).
 *
 * These drive the real renderer -> preload -> IPC -> AIProviderResolver ->
 * OpenAICompatibleProviderClient -> FakeOpenAI loopback server path. The app is
 * seeded authenticated (local Token store) so it leaves /login, and either
 * local-enabled (requests hit the fake server) or hosted-disabled (the AI gate
 * rejects before any transport call).
 */

import { e2eTest as test, expect } from "../fixtures/base";
import { assertCleanTeardown } from "../support/assertions";
import { STREAM_TEXT_FINAL } from "../scenarios/aiChatScenarios";

/** The composer's real <textarea> (Vuetify auto-grow adds a hidden measurement
 * textarea, so pick the first one — the user-editable input). */
function composerTextarea(app: {
  readonly mainWindow: import("@playwright/test").Page;
}): import("@playwright/test").Locator {
  return app.mainWindow
    .getByTestId("ai-chat-composer")
    .locator("textarea")
    .first();
}

/** Open the chat center surface and wait for the composer to be actionable.
 * The chat-first shell lands authenticated users in the persistent workspace;
 * New chat creates + selects a conversation, mounting the same composer the
 * legacy dock used to open. */
async function openChat(app: {
  readonly mainWindow: import("@playwright/test").Page;
}): Promise<void> {
  // Chat-first boot race: composer may already be present.
  const chatToggle = app.mainWindow.getByTestId("ai-chat-toggle");
  if (await chatToggle.isVisible().catch(() => false)) {
    await chatToggle.click();
  }
  await app.mainWindow.getByTestId("workspace-new-chat").click();
  await expect(composerTextarea(app)).toBeVisible({ timeout: 30_000 });
}

/** Fill the composer with a unique message and return it. */
async function composeUniqueMessage(
  app: { readonly mainWindow: import("@playwright/test").Page },
  prefix: string
): Promise<string> {
  const message = `${prefix}-${Date.now()}`;
  await composerTextarea(app).fill(message);
  return message;
}

test.describe("AI chat (Electron integration)", () => {
  test.afterEach(({ app, aiApp, disabledApp }) => {
    const a = app ?? aiApp ?? disabledApp;
    if (a) {
      assertCleanTeardown(a);
    }
  });

  test("opens the AI chat dock through the real preload/IPC path (T-03)", async ({
    aiApp,
  }) => {
    await openChat(aiApp);
    // Composer + surface landmark render via the real shell/AiChatV2 components.
    await expect(
      aiApp.mainWindow.getByTestId("chat-center-surface")
    ).toBeVisible();
    await expect(composerTextarea(aiApp)).toBeVisible();
  });

  test("streams a deterministic response in order (T-05)", async ({
    aiApp,
    fakeAi,
  }) => {
    await fakeAi.setScenario("stream-text");
    await openChat(aiApp);
    await composeUniqueMessage(aiApp, "e2e-stream");

    // Send triggers the real renderer->IPC->provider->FakeOpenAI path.
    await aiApp.mainWindow.getByTestId("ai-chat-send").click();

    // The fake server received a chat-completion request.
    await expect
      .poll(async () => (await fakeAi.getRequests()).length, {
        timeout: 30_000,
      })
      .toBeGreaterThanOrEqual(1);

    // Final streamed content renders exactly (chunks arrive in order, no dupes).
    await expect(
      aiApp.mainWindow.getByTestId("workspace-transcript")
    ).toContainText(STREAM_TEXT_FINAL, { timeout: 30_000 });
  });

  test("submits the chosen thinking intensity from the workspace composer", async ({
    aiApp,
  }) => {
    await aiApp.electronApp.evaluate(({ ipcMain }) => {
      const state = globalThis as typeof globalThis & { reasoningRequest?: unknown };
      ipcMain.removeHandler("ai-chat-v2:models");
      ipcMain.handle("ai-chat-v2:models", () => ({
        status: true,
        data: {
          data: [
            { id: "gpt-4o", supports_reasoning_effort: false },
            { id: "gpt-5", supports_reasoning_effort: true },
          ],
        },
      }));
      ipcMain.removeHandler("ai-chat-workspace:start-run");
      ipcMain.handle("ai-chat-workspace:start-run", (_event, raw: unknown) => {
        const request = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
          conversationId: string;
          model?: string;
          reasoning?: unknown;
        };
        state.reasoningRequest = { model: request.model, reasoning: request.reasoning };
        return {
          status: true,
          data: {
            conversationId: request.conversationId,
            runId: "thinking-intensity-run",
            status: "running",
            acceptedAt: new Date().toISOString(),
          },
        };
      });
    });

    await openChat(aiApp);
    const modelPicker = aiApp.mainWindow.getByTestId("chat-model-selector");
    const thinkingLevels = aiApp.mainWindow.getByTestId("chat-reasoning-effort");
    await expect(thinkingLevels).toHaveCount(0);
    await modelPicker.getByRole("combobox").click();
    await expect(thinkingLevels).toHaveCount(0);
    const supportedModel = aiApp.mainWindow.getByRole("option", { name: /gpt-5/ });
    await supportedModel.click();
    await expect(thinkingLevels.getByRole("button", { name: "Model default" })).toHaveAttribute("aria-pressed", "true");
    await thinkingLevels.getByRole("button", { name: "High", exact: true }).click();
    await expect(thinkingLevels).toBeHidden();
    await composeUniqueMessage(aiApp, "e2e-reasoning-effort");
    await aiApp.mainWindow.getByTestId("ai-chat-send").click();

    await expect.poll(() => aiApp.electronApp.evaluate(() => {
      const state = globalThis as typeof globalThis & { reasoningRequest?: unknown };
      return state.reasoningRequest;
    })).toEqual({
      model: "gpt-5",
      reasoning: { enabled: true, effort: "high" },
    });
  });

  test("AI-disabled gate rejects before any transport call (T-04)", async ({
    disabledApp,
    fakeAi,
  }) => {
    await openChat(disabledApp);
    await composeUniqueMessage(disabledApp, "e2e-disabled");

    // Send is attempted; the entitlement gate rejects before the fake transport.
    await disabledApp.mainWindow.getByTestId("ai-chat-send").click();

    // No request ever reaches the fake provider — the gate ran first.
    await expect
      .poll(async () => (await fakeAi.getRequests()).length, {
        timeout: 15_000,
      })
      .toEqual(0);

    // The composer returns to an actionable state (no stuck streaming).
    await expect(composerTextarea(disabledApp)).not.toBeDisabled({
      timeout: 15_000,
    });
  });
});
