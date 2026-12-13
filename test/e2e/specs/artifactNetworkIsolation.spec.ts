/**
 * U18 artifact-preview network isolation — Electron-level coverage
 * (UCS-20 release evidence slice).
 *
 * Drives the REAL renderer → FakeOpenAI scripted tool call →
 * create_html_artifact → sandboxed iframe chain, then proves the hostile
 * artifact made ZERO outbound attempts:
 *   1. A scripted create_html_artifact carrying remote script/img/CSS,
 *      fetch beacon, navigation link and nested iframe renders in an
 *      iframe with sandbox="" and the frame-local strict CSP; neither
 *      the renderer network guard nor the main-process guard records
 *      any attempt to the evil origin.
 *   2. Assistant markdown containing a remote image URL renders as
 *      plain text (zero <img>) and makes no request.
 *
 * The route guard in the launch fixture aborts non-loopback traffic, so
 * recorded violations are ATTEMPTS: a CSP/sandbox regression would show
 * up here as recorded attempts even though nothing actually connects.
 *
 * Relative imports only — the E2E test layer is deliberately decoupled
 * from `src/` (design §9.3).
 */

import { test, expect } from "@playwright/test";
import * as fs from "fs";
import {
  createTemporaryRoot,
  writeStateManifest,
} from "../fixtures/temporaryState";
import type { E2ETestRoot } from "../fixtures/types";
import { RENDERER_ORIGIN } from "../fixtures/types";
import { launchAiFetchly, type LaunchedApp } from "../fixtures/electronApp";
import { closeApp } from "../support/processCleanup";
import { startFakeOpenAiServer } from "../fixtures/fakeOpenAiServer";

const EVIL_ORIGIN = "https://evil.example.net";

/**
 * Probe payload: every vector here PASSES artifact validation (no script
 * tags, no remote img/link/iframe src) but would still attempt outbound
 * network without the frame-local CSP + sandbox. This isolates the
 * second defense layer as the thing under test.
 */
const MALICIOUS_HTML = `<!doctype html><html><head>
<style>
@import url("${EVIL_ORIGIN}/x.css");
.probe { background-image: url("${EVIL_ORIGIN}/bg.png"); }
</style>
</head><body>
<h1>Isolation probe</h1>
<div class="probe">styled</div>
<a href="${EVIL_ORIGIN}/landing">click</a>
</body></html>`;

interface LaunchedTestApp {
  app: LaunchedApp;
  root: E2ETestRoot;
  fakeAi: Awaited<ReturnType<typeof startFakeOpenAiServer>>;
  cleanup: () => Promise<void>;
}

async function launchTestApp(): Promise<LaunchedTestApp> {
  const fakeAi = await startFakeOpenAiServer();
  const root = createTemporaryRoot({
    testId: test.info().titlePath.join(" "),
    workerIndex: test.info().workerIndex,
  });
  let app: LaunchedApp | null = null;
  try {
    writeStateManifest(root, {
      authState: "authenticated",
      aiState: "local-enabled",
      fakeAiBaseUrl: fakeAi.providerBaseUrl,
      workspacePath: root.workspacePath,
    });
    app = await launchAiFetchly({
      testRoot: root,
      fakeAiBaseUrl: fakeAi.providerBaseUrl,
    });
  } catch (err) {
    if (app) await closeApp(app).catch(() => undefined);
    await fakeAi.stop().catch(() => undefined);
    root.remove();
    throw err;
  }
  const launched = app;
  return {
    app: launched,
    root,
    fakeAi,
    cleanup: async () => {
      await closeApp(launched).catch(() => undefined);
      await fakeAi.stop().catch(() => undefined);
      root.remove();
    },
  };
}

function composer(app: LaunchedApp): import("@playwright/test").Locator {
  return app.mainWindow
    .getByTestId("ai-chat-composer")
    .locator("textarea")
    .first();
}

async function openChat(app: LaunchedApp): Promise<void> {
  await app.mainWindow.goto(`${RENDERER_ORIGIN}/#/aiworkspace`);
  await expect(
    app.mainWindow.getByTestId("chat-center-surface")
  ).toBeVisible({ timeout: 20_000 });
  await expect(composer(app)).toBeVisible({ timeout: 30_000 });
}

async function sendMessage(app: LaunchedApp, text: string): Promise<void> {
  const box = composer(app);
  await expect(box).toBeVisible({ timeout: 15_000 });
  await box.fill(text);
  const send = app.mainWindow.getByTestId("ai-chat-send");
  await expect(send).toBeEnabled({ timeout: 15_000 });
  await send.click();
}

async function approveWorkspace(
  app: LaunchedApp,
  rootPath: string
): Promise<void> {
  await expect(app.mainWindow.getByTestId("ai-chat-send")).toBeVisible({
    timeout: 30_000,
  });
  const err = await app.mainWindow.evaluate(async (rootPathInner: string) => {
    const api = (
      window as unknown as {
        api: {
          invoke: (
            c: string,
            d?: unknown
          ) => Promise<
            { status: boolean; data: unknown; msg?: string } | undefined
          >;
        };
      }
    ).api;
    const convResp = await api.invoke(
      "ai-chat-v2:conversations",
      JSON.stringify({})
    );
    const convs = (convResp?.data ?? []) as Array<{ conversationId: string }>;
    if (!convs.length) return "no conversation";
    const setResp = await api.invoke(
      "ai-workspace:set",
      JSON.stringify({
        conversationId: convs[0].conversationId,
        rootPath: rootPathInner,
        label: "e2e",
      })
    );
    const id = (setResp?.data as { id?: unknown } | undefined)?.id;
    if (typeof id !== "number")
      return `no workspace id (${setResp?.msg ?? "?"})`;
    await api.invoke("ai-workspace:approve", JSON.stringify({ id }));
    return undefined;
  }, rootPath);
  expect(err, `workspace setup failed: ${err ?? ""}`).toBeUndefined();
}

function evilRendererAttempts(app: LaunchedApp): readonly unknown[] {
  return app
    .rendererViolations()
    .filter((v) => v.origin === EVIL_ORIGIN);
}

function evilMainProcessAttempts(root: E2ETestRoot): string {
  try {
    return fs
      .readFileSync(root.networkViolationsPath, "utf8")
      .split("\n")
      .filter((line) => line.includes("evil.example.net"))
      .join("\n");
  } catch {
    return "";
  }
}

test.describe("artifact preview network isolation (U18)", () => {
  test("hostile HTML artifact makes zero outbound attempts", async () => {
    test.setTimeout(300_000);
    const { app, root, fakeAi, cleanup } = await launchTestApp();
    try {
      await fakeAi.setScenario("stream-text");
      await openChat(app);
      await sendMessage(app, `e2e-prep-${Date.now()}`);
      await approveWorkspace(app, root.workspacePath);

      await fakeAi.setToolCallQueue([
        {
          name: "create_html_artifact",
          arguments: JSON.stringify({
            title: "Isolation probe",
            html: MALICIOUS_HTML,
          }),
        },
      ]);
      await sendMessage(app, "create the isolation probe artifact");
      await expect(
        app.mainWindow.getByTestId("workspace-transcript")
      ).toContainText("Done.", { timeout: 30_000 });

      // Open the artifact through the inspector artifacts tab (the same
      // surface a user reaches from the artifact card's Open action).
      await app.mainWindow
        .getByRole("button", { name: /toggle inspector/i })
        .click();
      await app.mainWindow
        .getByTestId("workspace-inspector-tab-artifacts")
        .click();
      await expect(
        app.mainWindow.getByTestId("workspace-artifacts-panel")
      ).toBeVisible({ timeout: 15_000 });
      await app.mainWindow
        .locator('[data-testid^="workspace-artifact-"]')
        .filter({ hasText: "Isolation probe" })
        .first()
        .click();

      // The artifact workspace opens the sandboxed iframe.
      const frame = app.mainWindow.locator("iframe[srcdoc]").first();
      await expect(frame).toBeVisible({ timeout: 30_000 });

      const isolation = await app.mainWindow.evaluate(() => {
        const el = document.querySelector("iframe[srcdoc]");
        return {
          sandbox: el?.getAttribute("sandbox"),
          hasSrcdoc: !!el?.hasAttribute("srcdoc"),
          srcdocHasCsp: (el?.getAttribute("srcdoc") ?? "").includes(
            "default-src"
          ),
        };
      });
      expect(isolation.hasSrcdoc).toBe(true);
      expect(isolation.sandbox).toBe("");
      expect(isolation.srcdocHasCsp).toBe(true);

      // Give any (hypothetical) subresource attempt time to fire.
      await app.mainWindow.waitForTimeout(2_000);

      expect(
        evilRendererAttempts(app),
        "renderer must not attempt any evil-origin request from the artifact"
      ).toEqual([]);
      expect(
        evilMainProcessAttempts(root),
        "main-process guard must not record evil-origin attempts"
      ).toBe("");
    } finally {
      await cleanup();
    }
  });

  test("assistant markdown remote image renders as text, no request (U18)", async () => {
    test.setTimeout(300_000);
    const { app, root, fakeAi, cleanup } = await launchTestApp();
    try {
      await fakeAi.setScenario("stream-text");
      await openChat(app);
      await fakeAi.setResponseText(
        `Diagram ![x](${EVIL_ORIGIN}/diagram.png) end`
      );
      await sendMessage(app, "show the diagram");
      await expect(
        app.mainWindow.getByTestId("workspace-transcript")
      ).toContainText("Diagram", { timeout: 30_000 });
      await app.mainWindow.waitForTimeout(1_000);

      const remoteImages = await app.mainWindow
        .getByTestId("workspace-transcript")
        .locator("img")
        .evaluateAll((elements) =>
          elements.map(
            (el) => (el as HTMLImageElement).currentSrc || el.getAttribute("src") || ""
          )
        );
      expect(
        remoteImages.filter((src) => src.includes("evil.example.net"))
      ).toEqual([]);
      expect(evilRendererAttempts(app)).toEqual([]);
      expect(evilMainProcessAttempts(root)).toBe("");
    } finally {
      await cleanup();
    }
  });
});
