/**
 * Workspace-less generated-image editing flow (E2E, task 14).
 *
 * Covers the UI-level contract of "Use as reference" on rendered generated
 * images without any workspace tools involved (seeding helpers live in
 * ../support/generatedImageSeed.ts):
 *   - a seeded history assistant message carrying
 *     `metadata.generatedImages` renders numbered image tiles with
 *     Use-as-reference / Save-to-workspace actions (no separate Edit
 *     control — Edit only attached the same reference);
 *   - clicking the action populates the composer reference tray, with badge
 *     numbers following SELECTION order (not document order);
 *   - tray state is isolated per conversation (new conversation clears the
 *     visible tray; switching back restores it);
 *   - sending an edit request ("add a dog beside the lion") completes against
 *     the FakeOpenAI loopback server, persists
 *     `metadata.generatedImageReferences` on the user turn, never surfaces a
 *     workspace_required tool card, and clears the tray on success.
 *
 * The full generate→edit round-trip and provider-request image assertions
 * live in ai-chat-generated-image-roundtrip.test.ts (the fake server now has
 * a "stream-generated-image" scenario and image-part hashes in its redacted
 * request log).
 */

import { e2eTest as test, expect } from "../fixtures/base";
import { assertCleanTeardown, assertImagesDecoded } from "../support/assertions";
import { STREAM_TEXT_FINAL } from "../scenarios/aiChatScenarios";
import type { LaunchedApp } from "../fixtures/electronApp";
import type { E2ETestRoot } from "../fixtures/types";
import type { Locator } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";

/** Must match the seeded USEREMAIL in src/main-process/e2e/E2EStateSeeder.ts. */
const E2E_USER_EMAIL = "e2e@aifetchly.test";

/** URL-encoded form used inside protocol URLs (encodeURIComponent of the
 * normalized email), matching buildGeneratedImageProtocolUrl exactly. */
const E2E_USER_EMAIL_URL_PART = "e2e%40aifetchly.test";

const GENERATED_IMAGE_PROTOCOL_HOST = "aifetchly-generated-image://local/";

/** Directory name under userData — matches AI_CHAT_GENERATED_IMAGE_DIR. */
const GENERATED_IMAGE_DIR = "ai-chat-generated-images";

/** SQLite file created by SqliteDb under USERSDBPATH (the database dir). */
const DB_FILE_NAME = "scraper.db";

/** Minimal valid 1x1 transparent PNG (well-known constant bytes). */
const ONE_PX_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

interface GeneratedImageMetadataEntry {
  readonly type: "image";
  readonly delivery: "local_file";
  readonly url: string;
  readonly local_path: string;
  readonly file_name: string;
  readonly mime_type: "image/png";
  readonly download_required: false;
  readonly width: number;
  readonly height: number;
}

interface SeedSqlPayload {
  readonly dbPath: string;
  readonly messageId: string;
  readonly conversationId: string;
  readonly metadataJson: string;
}

interface SeedSqlResult {
  readonly changes: number;
}

interface HistoryMessageView {
  readonly id: string;
  readonly role: string;
  readonly messageType?: string;
  readonly content?: string;
  readonly metadata?: {
    readonly source?: string;
    readonly generatedImageReferences?: readonly unknown[];
  } | null;
}

interface SeededGeneratedImageTurn {
  readonly conversationId: string;
  readonly assistantMessageId: string;
  readonly updatedRows: number;
}

/** The composer's real <textarea> (first one — Vuetify adds a hidden
 * measurement textarea). Mirrors aiChat.test.ts. */
function composerTextarea(app: LaunchedApp): Locator {
  return app.mainWindow
    .getByTestId("ai-chat-composer")
    .locator("textarea")
    .first();
}

/** Open the AI chat dock and wait for the composer to be actionable. */
async function openChat(app: LaunchedApp): Promise<void> {
  await app.mainWindow.getByTestId("workspace-new-chat").click();
  await expect(composerTextarea(app)).toBeVisible({ timeout: 30_000 });
}

/**
 * Read conversation id + last persisted chat-v2 assistant message id through
 * the REAL history IPC (same bridge usage as persistence.test.ts).
 */
async function readLatestAssistantTurn(
  app: LaunchedApp,
  marker: string
): Promise<{ conversationId: string; assistantMessageId: string }> {
  const result = await app.mainWindow.evaluate(async (titleMarker: string) => {
    const api = (
      window as unknown as {
        api: {
          invoke: (
            channel: string,
            data?: unknown
          ) => Promise<{ status: boolean; data: unknown } | undefined>;
        };
      }
    ).api;
    const convResp = await api.invoke(
      "ai-chat-v2:conversations",
      JSON.stringify({})
    );
    const convs = (convResp?.data ?? []) as Array<{
      conversationId: string;
      title: string;
    }>;
    // The v2 conversation list derives `title` from the NEWEST message row,
    // so once the streamed turn completes the title is the assistant reply
    // and no longer contains this test's marker. Resolve the conversation by
    // its persisted USER row containing the marker instead — deterministic,
    // independent of either title system, and cheap on the isolated
    // per-test database (a handful of conversations at most).
    let target: { conversationId: string } | null = null;
    let messages: HistoryMessageView[] = [];
    for (const conv of convs) {
      const histResp = await api.invoke(
        "ai-chat-v2:history",
        JSON.stringify({ conversationId: conv.conversationId })
      );
      const histData = (histResp?.data ?? {}) as {
        messages?: HistoryMessageView[];
      };
      const rows = histData.messages ?? [];
      const isTargetConversation = rows.some(
        (m) =>
          m.role === "user" &&
          typeof m.content === "string" &&
          m.content.includes(titleMarker)
      );
      if (isTargetConversation) {
        target = conv;
        messages = rows;
        break;
      }
    }
    if (!target) {
      return null;
    }
    const assistants = messages.filter(
      (m) =>
        m.role === "assistant" &&
        m.messageType === "message" &&
        m.metadata?.source === "chat-v2"
    );
    const last = assistants[assistants.length - 1];
    if (!last) {
      return null;
    }
    return {
      conversationId: target.conversationId,
      assistantMessageId: last.id,
    };
  }, marker);
  if (!result) {
    throw new Error(
      "No persisted chat-v2 assistant message found after streamed turn"
    );
  }
  return result;
}

/**
 * Deterministically turn the latest streamed assistant message into a
 * generated-image message:
 *   1. write two real PNG files under the redirected userData root using the
 *      exact layout the production storage service produces;
 *   2. rewrite the row's metadata.generatedImages with protocol URLs pointing
 *      at those files (better-sqlite3 runs in the Electron main process so
 *      the native module matches Electron's ABI).
 * Returns the seeded turn identity + the number of updated rows.
 */
async function seedGeneratedImagesOnLastTurn(
  app: LaunchedApp,
  testRoot: E2ETestRoot,
  marker: string
): Promise<SeededGeneratedImageTurn> {
  const { conversationId, assistantMessageId } = await readLatestAssistantTurn(
    app,
    marker
  );

  const messageDir = path.join(
    testRoot.userDataPath,
    GENERATED_IMAGE_DIR,
    E2E_USER_EMAIL,
    conversationId,
    assistantMessageId
  );
  fs.mkdirSync(messageDir, { recursive: true });

  const pngBytes = Buffer.from(ONE_PX_PNG_BASE64, "base64");
  const entries: GeneratedImageMetadataEntry[] = [];
  for (let index = 1; index <= 2; index += 1) {
    const fileName = index === 1 ? "lion.png" : "savanna.png";
    const filePath = path.join(messageDir, `image-${index}.png`);
    fs.writeFileSync(filePath, pngBytes);
    const protocolUrl =
      `${GENERATED_IMAGE_PROTOCOL_HOST}${E2E_USER_EMAIL_URL_PART}/` +
      `${encodeURIComponent(conversationId)}/` +
      `${encodeURIComponent(assistantMessageId)}/` +
      `${encodeURIComponent(`image-${index}.png`)}`;
    entries.push({
      type: "image",
      delivery: "local_file",
      url: protocolUrl,
      local_path: filePath,
      file_name: fileName,
      mime_type: "image/png",
      download_required: false,
      width: 1,
      height: 1,
    });
  }

  const metadataJson = JSON.stringify({
    source: "chat-v2",
    finishReason: "stop",
    generatedImages: entries,
  });

  // Playwright evaluates the callback below in a realm WITHOUT the CommonJS
  // `require` global and WITHOUT a dynamic-import callback, so the native
  // better-sqlite3 binding cannot be loaded from the spec at all. Instead
  // call the narrow seeding bridge the E2E main bootstrap installs on
  // globalThis (src/main-process/e2e/E2ESqlSeedService.ts) — it runs in the
  // real main process with the correct Electron ABI.
  const payload: SeedSqlPayload = {
    dbPath: path.join(testRoot.databasePath, DB_FILE_NAME),
    messageId: assistantMessageId,
    conversationId,
    metadataJson,
  };

  const result: SeedSqlResult = await app.electronApp.evaluate(
    ({ app: electronApp }, sqlPayload: SeedSqlPayload) => {
      void electronApp;
      const bridge = (
        globalThis as unknown as {
          __aifetchlyE2eSeed?: {
            updateMessageMetadata: (p: {
              dbPath: string;
              messageId: string;
              conversationId: string;
              metadataJson: string;
            }) => { changes: number };
          };
        }
      ).__aifetchlyE2eSeed;
      if (!bridge) {
        throw new Error(
          "E2E seed bridge missing — is the E2E main entry stale? Re-run yarn build:e2e."
        );
      }
      return bridge.updateMessageMetadata(sqlPayload);
    },
    payload
  );

  if (result.changes !== 1) {
    throw new Error(
      `Expected to update exactly 1 message row, updated ${result.changes}`
    );
  }

  return {
    conversationId,
    assistantMessageId,
    updatedRows: result.changes,
  };
}

/** Resolve the conversation whose persisted USER row contains `marker` via
 * the real conversations/history IPC (the workspace sidebar titles are not
 * the opener text, so the marker cannot be matched against row labels). */
async function findConversationIdByUserMarker(
  app: LaunchedApp,
  marker: string,
  attempts = 24,
  intervalMs = 500
): Promise<string | null> {
  for (let i = 0; i < attempts; i++) {
    const conversationId = await app.mainWindow.evaluate(
      async (titleMarker: string) => {
        const api = (
          window as unknown as {
            api: {
              invoke: (
                channel: string,
                data?: unknown
              ) => Promise<{ status: boolean; data: unknown } | undefined>;
            };
          }
        ).api;
        const convResp = await api.invoke(
          "ai-chat-v2:conversations",
          JSON.stringify({})
        );
        const convs = (convResp?.data ?? []) as Array<{
          conversationId: string;
        }>;
        for (const conv of convs) {
          const histResp = await api.invoke(
            "ai-chat-v2:history",
            JSON.stringify({ conversationId: conv.conversationId })
          );
          const rows =
            ((histResp?.data ?? {}) as { messages?: HistoryMessageView[] })
              .messages ?? [];
          if (
            rows.some(
              (m) =>
                m.role === "user" &&
                typeof m.content === "string" &&
                m.content.includes(titleMarker)
            )
          ) {
            return conv.conversationId;
          }
        }
        return null;
      },
      marker
    );
    if (conversationId) return conversationId;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return null;
}

/** Select the conversation whose seeded user turn contains `marker` in the
 * persistent shell sidebar, which reloads history through the real
 * selection IPC. */
async function switchToConversationByMarker(
  app: LaunchedApp,
  marker: string
): Promise<void> {
  const conversationId = await findConversationIdByUserMarker(app, marker);
  if (!conversationId) {
    throw new Error(`No conversation found for marker ${marker}`);
  }
  const tree = app.mainWindow.getByTestId("workspace-tree");
  const row = tree
    .locator(`[data-testid="workspace-conversation-${conversationId}"]`)
    .first();
  // Workspace-less conversations live in the "Other chats" folder, which
  // defaults collapsed — expand it when the row is hidden.
  if (await row.isHidden()) {
    await tree.locator('[data-nav-row="unassigned"]').click();
  }
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(composerTextarea(app)).toBeVisible({ timeout: 30_000 });
}

/** Create a fresh (workspace-less) conversation view. */
async function startNewConversation(app: LaunchedApp): Promise<void> {
  await app.mainWindow.getByTestId("workspace-new-chat").click();
  await expect(
    app.mainWindow.getByTestId("ai-chat-generated-ref-tray")
  ).toHaveCount(0);
}

/** Run one deterministic text turn so a real conversation exists. */
async function createConversationWithStreamedTurn(
  app: LaunchedApp,
  marker: string
): Promise<void> {
  await openChat(app);
  await composerTextarea(app).fill(marker);
  await app.mainWindow.getByTestId("ai-chat-send").click();
  await expect(
    app.mainWindow.getByTestId("workspace-transcript")
  ).toContainText(STREAM_TEXT_FINAL, { timeout: 30_000 });
  // The accepted-send rule (FR-COMP-011) clears the draft when the run is
  // accepted, so an EMPTY composer correctly disables Send afterwards. The
  // turn-complete signal is the stop control disappearing instead.
  await expect(app.mainWindow.getByTestId("ai-chat-stop")).toBeHidden({
    timeout: 30_000,
  });
}

test.describe("Workspace-less generated-image editing (Electron integration)", () => {
  test.afterEach(({ app, aiApp }) => {
    const a = aiApp ?? app;
    if (a) {
      assertCleanTeardown(a);
    }
  });

  test("seeded generated images render actions; tray numbering follows selection order; tray is per-conversation", async ({
    aiApp,
    fakeAi,
    testRoot,
  }) => {
    await fakeAi.setScenario("stream-text");
    const marker = `e2e-genimg-order-${Date.now()}`;
    await createConversationWithStreamedTurn(aiApp, marker);

    await seedGeneratedImagesOnLastTurn(aiApp, testRoot, marker);

    // Leave and re-enter the conversation so history reloads through the real
    // history IPC and the renderer maps metadata.generatedImages to tiles.
    await startNewConversation(aiApp);
    await switchToConversationByMarker(aiApp, marker);

    const root = aiApp.mainWindow.getByTestId("chat-center-surface");
    const imageBlocks = root.locator(".v2-message__generated-image");
    await expect(imageBlocks).toHaveCount(2);
    await assertImagesDecoded(root, { minCount: 2 });

    // Numbered badges reflect the document position of each generated image.
    const tileBadges = root.locator(".v2-message__generated-image-index");
    await expect(tileBadges.nth(0)).toHaveText("1");
    await expect(tileBadges.nth(1)).toHaveText("2");

    // Message-level actions are present on every generated image.
    // Edit is not a separate control: it only attached the same reference.
    for (let index = 0; index < 2; index += 1) {
      await expect(
        imageBlocks.nth(index).getByRole("button", { name: "Use as reference" })
      ).toBeVisible();
      await expect(
        imageBlocks.nth(index).getByRole("button", { name: "Save to workspace" })
      ).toBeVisible();
      await expect(
        imageBlocks.nth(index).getByRole("button", { name: "Edit" })
      ).toHaveCount(0);
    }

    // Select in REVERSE document order: the tray must number chips by
    // selection order (badge 1 = savanna.png selected first), not by the
    // order images appear in the message.
    await imageBlocks
      .nth(1)
      .getByRole("button", { name: "Use as reference" })
      .click();
    await expect(
      aiApp.mainWindow.getByTestId("ai-chat-generated-ref-tray")
    ).toBeVisible();

    await imageBlocks
      .nth(0)
      .getByRole("button", { name: "Use as reference" })
      .click();

    const chips = aiApp.mainWindow.getByTestId("ai-chat-generated-ref-chip");
    await expect(chips).toHaveCount(2);
    const chipBadges = chips.locator(".v2-composer__generated-ref-badge");
    await expect(chipBadges.nth(0)).toHaveText("1");
    await expect(chipBadges.nth(1)).toHaveText("2");
    const chipNames = chips.locator(".v2-composer__generated-ref-name");
    await expect(chipNames.nth(0)).toHaveText("savanna.png");
    await expect(chipNames.nth(1)).toHaveText("lion.png");

    // Conversation-switch isolation: a new conversation starts with an empty
    // tray; switching back restores THIS conversation's selection untouched.
    await startNewConversation(aiApp);
    await switchToConversationByMarker(aiApp, marker);
    await expect(
      aiApp.mainWindow.getByTestId("ai-chat-generated-ref-chip")
    ).toHaveCount(2);
    await expect(chipNames.nth(0)).toHaveText("savanna.png");
    await expect(chipNames.nth(1)).toHaveText("lion.png");

    // The clear-all control empties the tray and removes it from the DOM.
    await aiApp.mainWindow.getByTestId("ai-chat-generated-ref-clear").click();
    await expect(
      aiApp.mainWindow.getByTestId("ai-chat-generated-ref-tray")
    ).toHaveCount(0);
  });

  test("sending an edit request with a referenced image completes without workspace_required and persists references", async ({
    aiApp,
    fakeAi,
    testRoot,
  }) => {
    await fakeAi.setScenario("stream-text");
    const marker = `e2e-genimg-edit-${Date.now()}`;
    await createConversationWithStreamedTurn(aiApp, marker);
    await seedGeneratedImagesOnLastTurn(aiApp, testRoot, marker);

    await startNewConversation(aiApp);
    await switchToConversationByMarker(aiApp, marker);

    const imageBlocks = aiApp.mainWindow
      .getByTestId("chat-center-surface")
      .locator(".v2-message__generated-image");
    await expect(imageBlocks).toHaveCount(2);
    await assertImagesDecoded(
      aiApp.mainWindow.getByTestId("chat-center-surface"),
      { minCount: 2 }
    );

    await imageBlocks
      .nth(0)
      .getByRole("button", { name: "Use as reference" })
      .click();
    await expect(
      aiApp.mainWindow.getByTestId("ai-chat-generated-ref-chip")
    ).toHaveCount(1);

    const requestsBefore = (await fakeAi.getRequests()).length;

    await composerTextarea(aiApp).fill("add a dog beside the lion");
    await aiApp.mainWindow.getByTestId("ai-chat-send").click();

    // The edit turn reached the fake provider through the real
    // renderer -> preload -> IPC -> engine -> provider path.
    await expect
      .poll(async () => (await fakeAi.getRequests()).length, {
        timeout: 30_000,
      })
      .toBeGreaterThan(requestsBefore);

    // The turn completes (composer actionable again)…
    await expect(composerTextarea(aiApp)).toBeEnabled({ timeout: 30_000 });

    // …no workspace_required card/text ever appears — this flow must stay
    // workspace-less end to end.
    const root = aiApp.mainWindow.getByTestId("chat-center-surface");
    await expect(root.locator(".workspace-required-card")).toHaveCount(0);
    await expect(root).not.toContainText(
      "An approved workspace is required first."
    );

    // Success clears the conversation's reference selection.
    await expect(
      aiApp.mainWindow.getByTestId("ai-chat-generated-ref-tray")
    ).toHaveCount(0);

    // The user turn persisted generatedImageReferences through the engine —
    // proof the tray contents were attached to the outgoing request.
    const persistedRefs = await aiApp.mainWindow.evaluate(async () => {
      const api = (
        window as unknown as {
          api: {
            invoke: (
              channel: string,
              data?: unknown
            ) => Promise<{ status: boolean; data: unknown } | undefined>;
          };
        }
      ).api;
      const convResp = await api.invoke(
        "ai-chat-v2:conversations",
        JSON.stringify({})
      );
      const convs = (convResp?.data ?? []) as Array<{
        conversationId: string;
      }>;
      if (convs.length === 0) return [];
      const histResp = await api.invoke(
        "ai-chat-v2:history",
        JSON.stringify({ conversationId: convs[0].conversationId })
      );
      const histData = (histResp?.data ?? {}) as {
        messages?: HistoryMessageView[];
      };
      const messages = histData.messages ?? [];
      const usersWithRefs = messages.filter(
        (m) =>
          m.role === "user" &&
          Array.isArray(m.metadata?.generatedImageReferences) &&
          (m.metadata?.generatedImageReferences?.length ?? 0) > 0
      );
      return usersWithRefs.map(
        (m) => m.metadata?.generatedImageReferences?.length ?? 0
      );
    });
    expect(persistedRefs.length).toBeGreaterThanOrEqual(1);
    expect(persistedRefs[persistedRefs.length - 1]).toEqual(1);
  });


  // The full generate→edit round-trip (live fake-server image output,
  // provider-request image-part assertions, forged references, and the
  // attach_local_images handoff flow) lives in
  // ai-chat-generated-image-roundtrip.test.ts.
});
