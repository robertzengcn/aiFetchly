import { e2eTest as test, expect } from "../fixtures/base";
import { RENDERER_ORIGIN } from "../fixtures/types";
import { warmLazyRouteModules } from "../support/devServerWarmup";
import {
  createTemporaryRoot,
  writeStateManifest,
} from "../fixtures/temporaryState";
import { launchAiFetchly } from "../fixtures/electronApp";
import { closeApp } from "../support/processCleanup";
import { startFakeOpenAiServer } from "../fixtures/fakeOpenAiServer";
import {
  countRows,
  finishRun,
  listBindings,
  seedProjects,
  type SeededProject,
} from "../support/sidebarProjectSeed";
import type { Page } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";

/**
 * Sidebar project folder actions — Electron acceptance journey
 * (project-folder-actions PRD AC-01 … AC-12; verification plan §10).
 *
 * Drives the REAL renderer → preload → IPC → module → SQLite path: the
 * sidebar's hover `+` / `...` actions on real Vuetify overlays, the delete
 * dialog's Escape / Cancel / confirm paths, focus after pin and deletion, and
 * the durable outcome of a deletion — records gone, user files untouched.
 *
 * Fixture data is seeded through the sqlite3 CLI (see sidebarProjectSeed):
 * two chats with messages (one owning a conversation-scoped artifact) bound
 * to project A, one chat bound to project B, with real files on disk in A.
 */

test.beforeAll(() => warmLazyRouteModules());

interface SidebarGroup {
  readonly workspaceKey: string;
  readonly approvalState: string;
  readonly conversations: readonly { readonly conversationId: string }[];
}

async function openWorkspace(page: Page): Promise<void> {
  await page.goto(`${RENDERER_ORIGIN}/#/aiworkspace`);
  await expect(page.getByTestId("chat-center-surface")).toBeVisible({
    timeout: 20_000,
  });
}

/** The authoritative sidebar projection, read through the real IPC. */
async function readSidebar(
  page: Page
): Promise<{ groups: SidebarGroup[]; selectedConversationId: string | null }> {
  return page.evaluate(async () => {
    const api = (
      window as unknown as {
        api: { invoke: (channel: string, data?: unknown) => Promise<{ status: boolean; data: unknown } | undefined> };
      }
    ).api;
    const response = await api.invoke("ai-chat-workspace:bootstrap", "{}");
    const data = response?.data as {
      workspaces?: SidebarGroup[];
      selectedConversationId?: string | null;
    };
    return {
      groups: data?.workspaces ?? [],
      selectedConversationId: data?.selectedConversationId ?? null,
    };
  });
}

async function activeElementTestid(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.getAttribute("data-testid") ?? null;
  });
}

/**
 * The persistent shell bootstraps the sidebar the moment the app launches —
 * BEFORE the test process seeds its rows — so re-run the authoritative
 * bootstrap through the tree's own Refresh control once seeding is done.
 */
async function refreshSidebar(page: Page): Promise<void> {
  await page.getByTestId("workspace-tree-refresh").click();
}

/**
 * The `+` / `...` actions are hover-revealed (opacity 0, pointer-events none
 * until the row is hovered or focused — AC-01). A pointer user hovers first;
 * so does the journey, before clicking either button.
 */
async function hoverGroupActions(page: Page, workspaceKey: string): Promise<void> {
  await page
    .getByTestId(`workspace-group-${workspaceKey}`)
    .locator(".group-header-row")
    .hover();
}

async function focusIsInsideTree(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.activeElement;
    return el instanceof HTMLElement && el.closest('[data-testid="workspace-tree"]') !== null;
  });
}

function groupRowIds(page: Page, workspaceKey: string): Promise<string[]> {
  return page.evaluate((key) => {
    const group = document.querySelector(`[data-testid="workspace-group-${key}"]`);
    if (!group) return [];
    return Array.from(group.querySelectorAll('[data-testid^="workspace-conversation-v2-"]')).map(
      (row) => row.getAttribute("data-testid") ?? ""
    );
  }, workspaceKey);
}

/** Close whatever menu is open (Escape on the overlay) before the next step. */
async function pressEscape(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
}

test.describe("sidebar project folder actions", () => {
  test("approved project: hover actions, + in the folder, pin, missing-folder notice, cancel, and a confirmed delete removes records but never files", async ({}, testInfo) => {
    test.setTimeout(240_000);
    const fakeAi = await startFakeOpenAiServer();
    await fakeAi.setScenario("stream-text");
    const root = createTemporaryRoot({
      testId: testInfo.titlePath.join(" "),
      workerIndex: testInfo.workerIndex,
    });
    const projectA = path.join(root.workspacePath, "client-site");
    const projectB = path.join(root.workspacePath, "zine");
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    const sentinel = path.join(projectA, "SENTINEL.md");
    const portableDir = path.join(projectA, ".aifetchly");
    fs.mkdirSync(portableDir, { recursive: true });
    const portable = path.join(portableDir, "portable-workspace.json");
    fs.writeFileSync(sentinel, "user code lives here\n");
    fs.writeFileSync(portable, '{"memory":"user authored"}\n');

    const openerLog = path.join(root.rootPath, "opened-folder.txt");
    const bin = path.join(root.rootPath, "bin");
    fs.mkdirSync(bin);
    if (process.platform === "linux") {
      fs.writeFileSync(path.join(bin, "xdg-open"), '#!/bin/sh\nprintf "%s\\n" "$1" > "$AIFETCHLY_E2E_OPENER_LOG"\n', { mode: 0o755 });
      // Exercise the same detached Linux handoff on WSL workers.
      fs.writeFileSync(path.join(bin, "wslpath"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    }
    const launchOptions = {
      testRoot: root,
      fakeAiBaseUrl: fakeAi.providerBaseUrl,
      extraEnv: {
        PATH: [bin, process.env.PATH ?? ""].join(path.delimiter),
        AIFETCHLY_E2E_OPENER_LOG: openerLog,
      },
    };

    try {
      writeStateManifest(root, {
        authState: "authenticated",
        aiState: "local-enabled",
        fakeAiBaseUrl: fakeAi.providerBaseUrl,
        workspacePath: root.workspacePath,
      });
      let app = await launchAiFetchly(launchOptions);
      try {
        const seeded = await seedProjects(root, [
          {
            rootPath: projectA,
            approvalState: "approved",
            chats: [
              { conversationId: "v2-e2e-a1", title: "Launch plan", messages: 2, artifact: true },
              { conversationId: "v2-e2e-a2", title: "Budget", messages: 1 },
            ],
          },
          {
            rootPath: projectB,
            approvalState: "approved",
            chats: [{ conversationId: "v2-e2e-b1", title: "Ideas", messages: 1 }],
          },
        ]);
        const projectASeeded = seeded.byRoot(projectA);
        const projectBSeeded = seeded.byRoot(projectB);
        const keyA = projectASeeded.workspaceKey;
        const keyB = projectBSeeded.workspaceKey;
        let page = app.mainWindow;
        await openWorkspace(page);
        await refreshSidebar(page);

        // ------------------------------------------------------------- AC-01/02
        const groupA = page.getByTestId(`workspace-group-${keyA}`);
        await expect(groupA).toBeVisible({ timeout: 20_000 });
        await expect(page.getByTestId("workspace-conversation-v2-e2e-a1")).toBeVisible();
        const actions = groupA.locator(".group-actions");
        await expect(actions).toHaveCSS("opacity", "0");
        await groupA.locator(".group-header-row").hover();
        await expect(actions).toHaveCSS("opacity", "1");
        await expect(page.getByTestId(`workspace-group-new-chat-${keyA}`)).toBeVisible();
        await expect(page.getByTestId(`workspace-group-menu-${keyA}`)).toBeVisible();
        // Other chats carries no project actions (AC-11).
        await expect(
          page.locator('[data-nav-row="unassigned"]').locator(".group-actions")
        ).toHaveCount(0);

        // ------------------------------------------------------------- AC-03 (+)
        const newChatA = page.getByTestId(`workspace-group-new-chat-${keyA}`);
        await page.getByTestId("workspace-insights").click();
        await expect(page.getByTestId("workspace-insights")).toHaveAttribute("aria-current", "page");
        const searchField = (): ReturnType<Page["getByRole"]> =>
          page.getByRole("textbox", { name: "Search conversations" });
        await searchField().fill("Launch plan");
        await hoverGroupActions(page, keyA);
        await newChatA.click();
        await expect(page.getByTestId("ai-chat-composer")).toBeVisible({ timeout: 15_000 });
        // Disabled while in flight, then re-enabled (AC-03 / FR-02.4).
        await expect(newChatA).toBeEnabled({ timeout: 15_000 });
        await expect(searchField()).toHaveValue("Launch plan");
        // The new chat is the one group member that was not seeded — never a
        // positional index, and never the main-process selection pointer.
        const afterPlus = await readSidebar(page);
        const groupAAfter = afterPlus.groups.find((g) => g.workspaceKey === keyA);
        const seededIds = new Set(projectASeeded.conversationIds);
        const createdIds = (groupAAfter?.conversations ?? [])
          .map((c) => c.conversationId)
          .filter((id) => !seededIds.has(id));
        expect(createdIds).toHaveLength(1);
        expect(groupAAfter?.conversations).toHaveLength(projectASeeded.conversationIds.length + 1);
        const createdId = createdIds[0];
        // The binding inherited the folder's approval (strict, approved, named folder).
        const createdBindings = await listBindings(root, String(createdId));
        expect(createdBindings[0]).toEqual({
          approvalState: "approved",
          workspaceKey: keyA,
          label: null,
        });
        // The new chat renders inside the folder, not under Other chats.
        expect(await groupRowIds(page, keyA)).toContain(`workspace-conversation-${createdId}`);
        await searchField().clear();

        // ------------------------------------------------------------- AC-04/AC-05 (pin, keyboard)
        const menuA = page.getByTestId(`workspace-group-menu-${keyA}`);
        await menuA.focus();
        await page.keyboard.press("ArrowDown"); // opens Vuetify's menu; focus must stay put
        expect(await activeElementTestid(page)).toBe(`workspace-group-menu-${keyA}`);
        await expect(page.getByTestId(`workspace-group-pin-${keyA}`)).toBeVisible();
        await page.getByTestId(`workspace-group-pin-${keyA}`).click();
        const pinnedSection = page.getByTestId("workspace-pinned-section");
        await expect(pinnedSection).toBeVisible();
        await expect(pinnedSection.getByTestId(`workspace-group-${keyA}`)).toBeVisible();
        // Rendered exactly once (FR-05.3), and focus followed the moved folder.
        await expect(page.getByTestId(`workspace-group-${keyA}`)).toHaveCount(1);
        expect(await activeElementTestid(page)).toBe(`workspace-group-menu-${keyA}`);
        expect(await focusIsInsideTree(page)).toBe(true);
        // A full process restart keeps the pin in the same profile.
        const firstProcess = app.pid;
        await closeApp(app);
        app = await launchAiFetchly(launchOptions);
        expect(app.pid).not.toBe(firstProcess);
        page = app.mainWindow;
        await openWorkspace(page);
        await expect(page.getByTestId("chat-center-surface")).toBeVisible({ timeout: 20_000 });
        await expect(
          page.getByTestId("workspace-pinned-section").getByTestId(`workspace-group-${keyA}`)
        ).toBeVisible({ timeout: 20_000 });
        // Unpin into a folded Project section, then pin into folded Pinned.
        const projectFold = page.getByTestId("workspace-tree-collapse");
        await projectFold.click();
        await hoverGroupActions(page, keyA);
        await page.getByTestId(`workspace-group-menu-${keyA}`).click();
        await page.getByTestId(`workspace-group-pin-${keyA}`).click();
        await expect(page.getByTestId("workspace-pinned-section")).toHaveCount(0);
        await expect(projectFold).toBeFocused();
        await projectFold.click();
        await hoverGroupActions(page, keyA);
        await page.getByTestId(`workspace-group-menu-${keyA}`).click();
        await page.getByTestId(`workspace-group-pin-${keyA}`).click();
        const pinnedFold = page.getByTestId("workspace-pinned-collapse");
        await pinnedFold.click();
        await hoverGroupActions(page, keyB);
        await page.getByTestId(`workspace-group-menu-${keyB}`).click();
        await page.getByTestId(`workspace-group-pin-${keyB}`).click();
        await expect(pinnedFold).toBeFocused();
        await pinnedFold.click();

        // The Linux test launcher records the actual detached xdg-open argv.
        if (process.platform === "linux") {
          await hoverGroupActions(page, keyA);
          await page.getByTestId(`workspace-group-menu-${keyA}`).click();
          await page.getByTestId(`workspace-group-open-folder-${keyA}`).click();
          await expect.poll(() => fs.existsSync(openerLog) ? fs.readFileSync(openerLog, "utf8").trim() : "").toBe(projectA);
          await expect(page.getByText(/could not (open|confirm|be found)/)).toHaveCount(0);
        }

        // ------------------------------------------------------------- AC-05 (missing folder)
        fs.rmSync(projectB, { recursive: true, force: true });
        await hoverGroupActions(page, keyB);
        await page.getByTestId(`workspace-group-menu-${keyB}`).click();
        await page.getByTestId(`workspace-group-open-folder-${keyB}`).click();
        await expect(page.getByText(/could not be found on disk/)).toBeVisible({
          timeout: 10_000,
        });
        await pressEscape(page);
        // `+` on the vanished folder is refused BEFORE any binding exists.
        await hoverGroupActions(page, keyB);
        await page.getByTestId(`workspace-group-new-chat-${keyB}`).click();
        await expect(page.getByText(/no folder on disk/)).toBeVisible({ timeout: 10_000 });
        expect(await countRows(root, "workspace", `workspaceKey = '${keyB}'`)).toBe(1);

        // ------------------------------------------------------------- AC-08 (cancel / Escape)
        await hoverGroupActions(page, keyB);
        await page.getByTestId(`workspace-group-menu-${keyB}`).click();
        await page.getByTestId(`workspace-group-delete-${keyB}`).click();
        const dialogB = page.getByTestId("delete-project-dialog");
        await expect(dialogB).toBeVisible();
        // Vuetify's overlay element owns role=dialog and is NAMED by the title
        // (TODO-10) — the accessible name must live on the dialog element.
        const dialogElement = page.getByRole("dialog");
        await expect(dialogElement).toHaveAttribute("aria-labelledby", "delete-project-dialog-title");
        await expect(page.locator("#delete-project-dialog-title")).toHaveText(/delete project/i);
        await expect(page.getByTestId("delete-project-disk-notice")).toContainText(
          /will not be deleted/
        );
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("delete-project-dialog")).toHaveCount(0);
        expect(await countRows(root, "ai_chat_conversations", `conversationId = 'v2-e2e-b1'`)).toBe(1);

        await page.getByTestId(`workspace-conversation-${createdId}`).click();
        // ------------------------------------------------------------- AC-08/AC-09 (delete A)
        await hoverGroupActions(page, keyA);
        await page.getByTestId(`workspace-group-menu-${keyA}`).click();
        await page.getByTestId(`workspace-group-delete-${keyA}`).click();
        const dialog = page.getByTestId("delete-project-dialog");
        await expect(dialog).toBeVisible();
        // The confirmed copy names the folder and the FULL chat count (2 seeded + 1 new).
        await expect(page.getByTestId("delete-project-description")).toContainText(
          "3 chat(s)"
        );
        await expect(dialog).toContainText("client-site");
        await page.getByTestId("delete-project-confirm").click();
        await expect(page.getByTestId("delete-project-dialog")).toHaveCount(0, { timeout: 20_000 });
        await expect(page.getByTestId(`workspace-group-${keyA}`)).toHaveCount(0);
        // The deleted project's active chat is no longer open (FR-06.5).
        expect((await readSidebar(page)).selectedConversationId).toBeNull();
        // Focus landed on an available tree control (TODO-10).
        expect(await focusIsInsideTree(page)).toBe(true);
        // Durable outcome: every record of A's chats is gone (AC-09)…
        expect(
          await countRows(
            root,
            "ai_chat_conversations",
            `conversationId IN ('v2-e2e-a1','v2-e2e-a2','${createdId}')`
          )
        ).toBe(0);
        expect(
          await countRows(
            root,
            "ai_chat_messages",
            `conversationId IN ('v2-e2e-a1','v2-e2e-a2','${createdId}')`
          )
        ).toBe(0);
        expect(await countRows(root, "workspace", `workspaceKey = '${keyA}'`)).toBe(0);
        expect(await countRows(root, "ai_artifacts", `conversationId = 'v2-e2e-a1'`)).toBe(0);
        // …while B and the user's files are untouched (PRD §4 anti-goal).
        expect(await countRows(root, "ai_chat_conversations", `conversationId = 'v2-e2e-b1'`)).toBe(1);
        expect(fs.readFileSync(sentinel, "utf8")).toBe("user code lives here\n");
        expect(fs.readFileSync(portable, "utf8")).toBe('{"memory":"user authored"}\n');
        await searchField().fill("Ideas");
        await hoverGroupActions(page, keyB);
        await page.getByTestId(`workspace-group-menu-${keyB}`).click();
        await page.getByTestId(`workspace-group-delete-${keyB}`).click();
        await page.getByTestId("delete-project-confirm").click();
        await expect(page.getByTestId(`workspace-group-${keyB}`)).toHaveCount(0);
        await expect(searchField()).toBeFocused();

      } finally {
        await closeApp(app);
      }
    } finally {
      root.remove();
    }
  });

  test("a running turn denies the deletion with actionable copy; once it finishes the retry succeeds", async ({}, testInfo) => {
    test.setTimeout(240_000);
    const fakeAi = await startFakeOpenAiServer();
    await fakeAi.setScenario("stream-text");
    const root = createTemporaryRoot({
      testId: testInfo.titlePath.join(" "),
      workerIndex: testInfo.workerIndex,
    });
    const projectC = path.join(root.workspacePath, "busy-project");
    fs.mkdirSync(projectC, { recursive: true });
    try {
      writeStateManifest(root, {
        authState: "authenticated",
        aiState: "local-enabled",
        fakeAiBaseUrl: fakeAi.providerBaseUrl,
        workspacePath: root.workspacePath,
      });
      const app = await launchAiFetchly({
        testRoot: root,
        fakeAiBaseUrl: fakeAi.providerBaseUrl,
      });
      try {
        const seeded = await seedProjects(root, [
          {
            rootPath: projectC,
            approvalState: "approved",
            chats: [
              { conversationId: "v2-e2e-c1", title: "Idle chat", messages: 1 },
              { conversationId: "v2-e2e-c2", title: "Busy chat", messages: 1, activeRun: true },
            ],
          },
        ]);
        const project = seeded.byRoot(projectC) as SeededProject;
        const key = project.workspaceKey;
        const page = app.mainWindow;
        await openWorkspace(page);
        await refreshSidebar(page);
        await expect(page.getByTestId(`workspace-group-${key}`)).toBeVisible({ timeout: 20_000 });

        await hoverGroupActions(page, key);
        await page.getByTestId(`workspace-group-menu-${key}`).click();
        await page.getByTestId(`workspace-group-delete-${key}`).click();
        await page.getByTestId("delete-project-confirm").click();
        // AC-10: the dialog stays open with actionable copy; nothing was deleted.
        const error = page.getByTestId("delete-project-error");
        await expect(error).toBeVisible({ timeout: 15_000 });
        await expect(error).toContainText(/currently running|queued turn/);
        expect(await countRows(root, "ai_chat_conversations", `workspaceKey = '${key}'`)).toBe(2);

        // The run finishes → the retry (same confirmed membership) succeeds.
        await finishRun(root, "v2-e2e-c2");
        await page.getByTestId("delete-project-confirm").click();
        await expect(page.getByTestId("delete-project-dialog")).toHaveCount(0, { timeout: 20_000 });
        expect(await countRows(root, "ai_chat_conversations", `workspaceKey = '${key}'`)).toBe(0);
        expect(fs.existsSync(projectC)).toBe(true);
      } finally {
        await closeApp(app);
      }
    } finally {
      root.remove();
    }
  });

  test("a pending project keeps the binding pending and the card approves the pre-bound folder in place", async ({}, testInfo) => {
    test.setTimeout(240_000);
    const fakeAi = await startFakeOpenAiServer();
    await fakeAi.setScenario("stream-text");
    const root = createTemporaryRoot({
      testId: testInfo.titlePath.join(" "),
      workerIndex: testInfo.workerIndex,
    });
    const projectP = path.join(root.workspacePath, "pending-project");
    fs.mkdirSync(projectP, { recursive: true });
    try {
      writeStateManifest(root, {
        authState: "authenticated",
        aiState: "local-enabled",
        fakeAiBaseUrl: fakeAi.providerBaseUrl,
        workspacePath: root.workspacePath,
      });
      const app = await launchAiFetchly({
        testRoot: root,
        fakeAiBaseUrl: fakeAi.providerBaseUrl,
      });
      try {
        const seeded = await seedProjects(root, [
          {
            rootPath: projectP,
            approvalState: "pending",
            chats: [{ conversationId: "v2-e2e-p1", title: "Unapproved", messages: 1 }],
          },
        ]);
        const key = seeded.byRoot(projectP).workspaceKey;
        const page = app.mainWindow;
        await openWorkspace(page);
        await refreshSidebar(page);
        await expect(page.getByTestId(`workspace-group-${key}`)).toBeVisible({ timeout: 20_000 });

        // `+` inherits the pending state: approval is never granted implicitly.
        await hoverGroupActions(page, key);
        await page.getByTestId(`workspace-group-new-chat-${key}`).click();
        await expect(page.getByTestId("ai-chat-composer")).toBeVisible({ timeout: 15_000 });
        const pendingSeeded = seeded.byRoot(projectP).conversationIds;
        const pendingGroup = (await readSidebar(page)).groups.find((g) => g.workspaceKey === key);
        const createdId = (pendingGroup?.conversations ?? [])
          .map((c) => c.conversationId)
          .find((id) => !pendingSeeded.includes(id));
        expect(createdId).toBeTruthy();
        const bindings = await listBindings(root, String(createdId));
        expect(bindings[0]).toEqual({ approvalState: "pending", workspaceKey: key, label: null });

        // The center resolves only APPROVED workspaces → the badge offers the
        // setup card, which now approves the pre-bound folder without re-picking.
        await expect(page.getByTestId("workspace-badge-choose")).toBeVisible({ timeout: 15_000 });
        await page.getByTestId("workspace-badge-choose").click();
        const card = page.getByTestId("workspace-required");
        await expect(card).toBeVisible({ timeout: 10_000 });
        await expect(card).toContainText("pending-project");
        await page.getByTestId("workspace-required-approve").click();
        await expect(page.getByTestId("workspace-badge")).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId("workspace-badge").locator(".workspace-badge__status")).toHaveText(
          /approved/i
        );
        expect((await listBindings(root, String(createdId)))[0]?.approvalState).toBe("approved");
        // Approval is per binding: the pre-bound chat is approved, the seeded
        // member keeps its own pending binding, and the folder still holds both.
        expect((await listBindings(root, "v2-e2e-p1"))[0]?.approvalState).toBe("pending");
        const groups = await readSidebar(page);
        expect(groups.groups.find((g) => g.workspaceKey === key)?.conversations).toHaveLength(2);
      } finally {
        await closeApp(app);
      }
    } finally {
      root.remove();
    }
  });
});
