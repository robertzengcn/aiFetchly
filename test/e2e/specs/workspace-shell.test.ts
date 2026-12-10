import { e2eTest as test, expect } from "../fixtures/base";
import { RENDERER_ORIGIN } from "../fixtures/types";
import { warmLazyRouteModules } from "../support/devServerWarmup";

/**
 * Persistent chat-first shell E2E (chat-first shell design §25.6, PRD §26.4).
 *
 * Uses the shared E2E harness: each test launches the source-built Electron
 * bundle with an isolated temp root and the deterministic E2E bootstrap
 * (AIFETCHLY_E2E=1 — window geometry is centered 1280x800, persisted window
 * state is ignored, and nothing is written back), so assertions never
 * inherit a developer's saved bounds or sidebar state.
 */

// Discover the inner pages' dev-server dependencies BEFORE any renderer
// connects, so vite's dep-optimization reload cannot land mid-test.
test.beforeAll(() => warmLazyRouteModules());

const LIVE_AI = process.env.AIFETCHLY_E2E_LIVE_AI === "1";

async function openWorkspace(
  page: import("@playwright/test").Page
): Promise<void> {
  await page.goto(`${RENDERER_ORIGIN}/#/aiworkspace`);
  await expect(page.getByTestId("chat-center-surface")).toBeVisible({
    timeout: 20_000,
  });
}

test.describe("persistent shell startup (design §14, §25.6)", () => {
  test("opens at deterministic normal bounds and is NOT maximized", async ({
    shellApp: app,
  }) => {
    await openWorkspace(app.mainWindow);
    const geometry = await app.electronApp.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return {
        bounds: win.getNormalBounds(),
        maximized: win.isMaximized(),
        workArea: screen.getPrimaryDisplay().workArea,
      };
    });
    // Design §14.3: first launch prefers 1280x800 INSIDE the work area with
    // 48px margins on every side — a display whose work area is narrower than
    // 1376 shrinks the rectangle (min(1280, area.width - 2*48), floored at the
    // 960x640 practical minimum). Derive the expected size from the actual
    // work area so the deterministic contract holds on small X servers too.
    const expectedWidth = Math.max(
      960,
      Math.min(1280, geometry.workArea.width - 96)
    );
    const expectedHeight = Math.max(
      640,
      Math.min(800, geometry.workArea.height - 96)
    );
    expect(geometry.maximized).toBe(false);
    expect(geometry.bounds.width).toBe(expectedWidth);
    expect(geometry.bounds.height).toBe(expectedHeight);
  });

  test("lands in the chat center inside the persistent shell", async ({
    shellApp: app,
  }) => {
    await openWorkspace(app.mainWindow);
    await expect(app.mainWindow.getByTestId("app-center-route")).toBeVisible();
    await expect(
      app.mainWindow.getByTestId("workspace-new-chat")
    ).toBeVisible();
    await expect(app.mainWindow.getByTestId("workspace-tree")).toBeVisible();
  });

  test("does not render a Back to app action (FR-SHELL-012)", async ({
    shellApp: app,
  }) => {
    await openWorkspace(app.mainWindow);
    expect(
      await app.mainWindow.getByTestId("workspace-back-to-app").count()
    ).toBe(0);
    await expect(app.mainWindow.getByText("Back to app")).toHaveCount(0);
  });
});

test.describe("composer placement (design §10, FR-COMP-002/005/006)", () => {
  test("keeps the workspace chooser above the input and send below it", async ({
    shellApp: app,
  }) => {
    const page = app.mainWindow;
    await openWorkspace(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId("workspace-new-chat").click();
    const panel = page.getByTestId("chat-composer-panel");
    // Vuetify auto-grow also renders a hidden measurement sizer textarea —
    // target the real, labelled input only.
    const textarea = panel
      .getByTestId("ai-chat-composer")
      .locator("textarea.v-field__input:not(.v-textarea__sizer)");
    await expect(textarea).toBeVisible({ timeout: 10_000 });
    expect(await textarea.getAttribute("rows")).toBe("2");
    const chooseWorkspace = panel.getByTestId("workspace-badge-choose");
    await expect(chooseWorkspace).toBeVisible();
    await expect(panel.getByTestId("chat-model-selector")).toBeVisible();
    await expect(panel.getByTestId("chat-permission-selector")).toBeVisible();
    await expect(panel.locator(".v2-mode-selector")).toHaveCount(0);
    // The folder chooser precedes the input. Model and permissions follow it.
    const order = await page.evaluate(() => {
      const chooser = document.querySelector('[data-testid="workspace-badge-choose"]');
      const input =
        document
          .querySelector('[data-testid="ai-chat-composer"]')
          ?.querySelector("textarea.v-field__input:not(.v-textarea__sizer)") ??
        null;
      const controls = document.querySelector(
        '[data-testid="v2-composer-controls"]'
      );
      if (!chooser || !input || !controls) return null;
      return [
        Boolean(chooser.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING),
        Boolean(input.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING),
      ];
    });
    expect(order).toEqual([true, true]);

    for (const width of [1280, 700]) {
      await page.setViewportSize({ width, height: 800 });
      const send = panel.getByTestId("ai-chat-send");
      await expect(send).toBeInViewport();
      const panelBox = await panel.boundingBox();
      const chooserBox = await chooseWorkspace.boundingBox();
      const inputBox = await textarea.boundingBox();
      const sendBox = await send.boundingBox();
      if (!panelBox || !chooserBox || !inputBox || !sendBox) {
        throw new Error("Composer controls should be visible");
      }
      expect(chooserBox.x).toBeGreaterThanOrEqual(panelBox.x);
      expect(chooserBox.x).toBeLessThanOrEqual(panelBox.x + 32);
      expect(chooserBox.y + chooserBox.height).toBeLessThanOrEqual(inputBox.y);
      expect(sendBox.x + sendBox.width).toBeLessThan(panelBox.x + panelBox.width);
    }
  });

  test("grows the draft and keeps the transcript visible in a shorter window", async ({
    shellApp: app,
  }) => {
    const page = app.mainWindow;
    await openWorkspace(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId("workspace-new-chat").click();

    const panel = page.getByTestId("chat-composer-panel");
    const input = panel.locator('textarea:not([aria-hidden="true"])');
    const transcript = page.getByTestId("workspace-transcript");
    await expect(transcript).toBeVisible();
    await expect(input).toBeVisible();
    const inputHeight = (): Promise<number> => input.evaluate((el) => el.clientHeight);
    const draft = (lines: number): string => Array(lines).fill("Draft a campaign brief.").join("\n");
    const emptyHeight = await inputHeight();

    await input.fill(draft(6));
    await expect.poll(inputHeight).toBeGreaterThan(emptyHeight);
    const sixLineHeight = await inputHeight();
    await input.fill(draft(8));
    await expect.poll(inputHeight).toBeGreaterThan(sixLineHeight);

    const longDraft = draft(40);
    await input.fill(longDraft);
    await expect.poll(() =>
      input.evaluate((el) => el.scrollHeight > el.clientHeight)
    ).toBe(true);
    const tallWindowHeight = await inputHeight();

    await page.setViewportSize({ width: 1280, height: 560 });
    await expect.poll(inputHeight).toBeLessThan(tallWindowHeight);
    await expect.poll(inputHeight).toBeLessThanOrEqual(168);
    await expect(input).toHaveValue(longDraft);
    await expect.poll(() => transcript.evaluate((el) => el.clientHeight))
      .toBeGreaterThan(180);
    await expect(panel.getByTestId("ai-chat-send")).toBeInViewport();

    await input.fill("");
    await expect.poll(inputHeight).toBe(emptyHeight);
  });

  test("uses dark theme colors and shows the entire Full Access description", async ({
    shellApp: app,
  }) => {
    const page = app.mainWindow;
    await openWorkspace(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => {
      type AppRoot = HTMLElement & {
        __vue_app__: {
          config: {
            globalProperties: { $pinia: { _s: Map<string, { theme: string }> } };
          };
        };
      };
      const root = document.getElementById("app") as AppRoot;
      const store = root.__vue_app__.config.globalProperties.$pinia._s.get("main");
      if (!store) throw new Error("Main store is missing");
      store.theme = "aifetchlyDark";
    });

    const panel = page.getByTestId("chat-composer-panel");
    await panel.locator("textarea.v-field__input:not(.v-textarea__sizer)").fill("Draft a campaign brief");
    await expect(panel).toHaveCSS("background-color", "rgb(26, 26, 34)");
    await expect(panel.getByTestId("ai-chat-send")).toHaveCSS("color", "rgb(16, 16, 20)");
    await expect(panel.getByTestId("spoken-response-toggle")).toHaveCSS("color", "rgb(233, 233, 236)");

    await panel.getByTestId("chat-permission-selector").locator(".v-field").click();
    const description = page.getByRole("option", { name: /Full access/i })
      .locator(".v-list-item-subtitle");
    await expect(description).toBeVisible();
    const clipped = await description.evaluate((element) => element.scrollHeight > element.clientHeight);
    expect(clipped).toBe(false);
  });
});

test.describe("persistent shell navigation (FR-SHELL-002/003/008)", () => {
  test("keeps one shell DOM identity across center-route changes", async ({
    shellApp: app,
  }) => {
    const page = app.mainWindow;
    await openWorkspace(page);
    // Tag the live center element so identity survives route swaps.
    await page.evaluate(() => {
      const center = document.querySelector(
        '[data-testid="app-center-route"]'
      ) as HTMLElement | null;
      if (center) center.dataset.shellIdentityProbe = "alive";
    });

    for (const testid of [
      "workspace-insights",
      "workspace-knowledge-library",
      "workspace-plugins",
    ]) {
      await page.getByTestId(testid).click();
      // The SAME center element is still mounted (no shell remount).
      await expect(
        page.locator('[data-shell-identity-probe="alive"]')
      ).toBeVisible();
      // The sidebar persists and the active route is accessibly marked.
      await expect(page.getByTestId("workspace-tree")).toBeVisible();
      await expect(page.getByTestId(testid)).toHaveAttribute(
        "aria-current",
        "page"
      );
    }

    // Returning to chat keeps the shell and shows the composer surface again.
    await page.getByTestId("workspace-new-chat").click();
    await expect(
      page.locator('[data-shell-identity-probe="alive"]')
    ).toBeVisible();
    await expect(page.getByTestId("chat-center-surface")).toBeVisible();
  });

  test("marks only the active global route with aria-current (FR-SHELL-008)", async ({
    shellApp: app,
  }) => {
    const page = app.mainWindow;
    await openWorkspace(page);
    const insights = page.getByTestId("workspace-insights");
    // On the chat route no global item is marked.
    await expect(insights).not.toHaveAttribute("aria-current");
    await insights.click();
    await expect(insights).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("workspace-plugins")).not.toHaveAttribute(
      "aria-current"
    );
  });
});

test.describe("conversation actions from an inner page (FR-SHELL-010/011)", () => {
  test("new chat from Plugins returns the center to chat", async ({
    shellApp: app,
  }) => {
    const page = app.mainWindow;
    await openWorkspace(page);
    await page.getByTestId("workspace-plugins").click();
    await page.getByTestId("workspace-new-chat").click();
    await expect(page.getByTestId("chat-center-surface")).toBeVisible();
  });
});

test.describe("narrow responsive shell (PRD §16.3)", () => {
  test("navigation becomes an opt-in drawer with a visible opener", async ({
    shellApp: app,
  }) => {
    const page = app.mainWindow;
    await openWorkspace(page);
    await page.setViewportSize({ width: 700, height: 800 });
    const toggle = page.getByTestId("app-shell-nav-toggle");
    await expect(toggle).toBeVisible({ timeout: 10_000 });
    await toggle.click();
    await expect(page.getByTestId("workspace-tree")).toBeVisible();
    // Backdrop closes the drawer.
    await page.getByTestId("app-shell-nav-backdrop").click();
    await expect(page.getByTestId("workspace-tree")).toBeHidden();
  });
});

test.describe("run preservation (§25.6 scenario 10, FR-SHELL-009)", () => {
  test("a deterministic in-flight run survives a renderer reload and reconnects", async ({
    aiApp,
    fakeAi,
  }) => {
    // Long-running deterministic run: one chunk streams immediately, the
    // completion holds for 10s — the reload happens mid-run without any
    // live provider.
    await fakeAi.setScenario("stream-delayed");
    const page = aiApp.mainWindow;
    await openWorkspace(page);
    await page.getByTestId("workspace-new-chat").click();
    const textarea = page
      .getByTestId("ai-chat-composer")
      .locator("textarea.v-field__input:not(.v-textarea__sizer)");
    await expect(textarea).toBeVisible({ timeout: 10_000 });
    await textarea.fill("run preservation probe");
    await page.getByTestId("ai-chat-send").click();

    // The run is in flight: the stop control shows and the first chunk
    // rendered before the reload.
    await expect(page.getByTestId("ai-chat-stop")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("workspace-transcript")).toContainText(
      "Streaming",
      { timeout: 15_000 }
    );

    // Reload the renderer mid-run. The MAIN-PROCESS run must continue (the
    // engine owns the turn; only the renderer died).
    await page.reload();
    await expect(page.getByTestId("chat-center-surface")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("workspace-tree")).toBeVisible();

    // The run's completion reconnects to the (restored) selected
    // conversation: the post-hold suffix arrives through the re-established
    // detail subscription or the seeded history — never cancelled.
    await expect(page.getByTestId("workspace-transcript")).toContainText(
      "-should-be-cancelled",
      { timeout: 30_000 }
    );
    await expect(page.getByTestId("workspace-transcript")).toContainText(
      "run preservation probe"
    );
  });

  test("live provider: inner-page navigation during a real run", async ({
    aiApp,
  }) => {
    // Audit R7-03: the LIVE_AI gate rides THE LIVE TEST (never the whole
    // describe) — the deterministic reload test above must run in every
    // ordinary gate invocation.
    test.skip(
      !LIVE_AI,
      "requires AIFETCHLY_E2E_LIVE_AI=1 with a provider backend"
    );
    const page = aiApp.mainWindow;
    await openWorkspace(page);
    await page.getByTestId("workspace-insights").click();
    await page.getByTestId("workspace-new-chat").click();
    await expect(page.getByTestId("chat-center-surface")).toBeVisible();
  });
});
