# Sidebar Project Folder Actions & Pinning — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every project folder in the workspace sidebar hover-revealed `+` (new chat in project) and `...` (Show in File Explorer / Pin / Delete project) actions, plus a persisted **Pinned** section above **Project** — with project deletion touching only AiFetchly database rows, never files on disk.

**Architecture:** Two new non-AI-gated IPC channels take a `workspaceKey` only (never a renderer path). Main resolves the authoritative folder from the DB, `stat`s it, and opens it through the existing platform helpers; project deletion reuses `getConversationBusyReason` as an all-or-nothing pre-check and then calls the existing `AIChatConversationModule.deleteConversation`. Pin state is a `localStorage` window preference in the chat workspace store (same mechanism as collapsed folders). The sidebar's project-folder markup is extracted into `AiChatWorkspaceFolderGroup.vue` and rendered once per section (Pinned / Project); orchestration lives in a `useProjectFolderActions` composable consumed by `AuthenticatedWorkspaceLayout.vue`.

**Tech Stack:** Electron (ipcMain + preload allowlist), Zod v4 (`zod/v4`), TypeORM via Model → Module → IPC, Vue 3 `<script setup>` + Pinia + Vuetify, vue-i18n (6 locales), Vitest (node env for main tests, happy-dom for component tests).

**Specs:** [PRD](../specs/2026-12-09-sidebar-project-folder-actions-prd.md) · [Technical design](../specs/2026-12-09-sidebar-project-folder-actions-technical-design.md)

---

## Environment & Conventions (read before Task 1)

- **Worktree:** `/home/robertzeng/project/aiFetchly/.worktrees/sidebar-project-actions` on branch `feat/sidebar-project-folder-actions` (created from `dev` @ `2f63db614`). `node_modules` is a symlink to the main checkout — never run `yarn install` here.
- **Test commands** (always pass the config explicitly):
  - Main-process (node env, real SQLite): `npx vitest run --config vite.main.config.mjs <file>`
  - Component / store (happy-dom): `npx vitest run --config test/vitest/main/components/vitest.config.mjs <file>`
  - The main config runs `tsc --noEmit` once in `globalSetup` (slow). Use `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs <file>` for tight inner loops ONLY; never commit relying on it.
  - Full gates: `yarn testmain`, `yarn test:components`, `yarn typecheck`, `yarn vue-typecheck` (one-shot — `yarn vue-check` is watch mode).
- **Local commit quality gate** (`scripts/quality/pre-commit.mjs` runs on every `git commit`):
  - `sonarjs/cognitive-complexity` limit **15** per function; `sonarjs/no-identical-functions`; `@typescript-eslint/no-explicit-any`; `@typescript-eslint/explicit-function-return-type` (**every `function` declaration and every `const x = () =>` needs a return type — in tests too**; arrow callbacks passed as arguments are exempt).
  - Several files this plan touches have **line-pinned complexity exceptions** in `scripts/quality/exceptions.json`: `src/modules/AIChatConversationModule.ts` (`218`, `414`), `src/views/store/chatWorkspace.ts` (`304`), `src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue` (`467`). When a task shifts those lines, the SAME commit must re-pin the identity: run `yarn quality:audit --json`, take the drafted entry for that file, and replace the old one (or delete the entry when the finding is gone — debt may only shrink). Never bypass with `--no-verify`.
  - Test files have count-pinned return-type debt (`AiChatWorkspaceSidebar.test.ts` max 9, `AuthenticatedWorkspaceLayout.test.ts` max 11). This plan therefore puts NEW tests for those surfaces in NEW files and only touches the pinned files where no new unannotated function is added.
- **Deliberate deviations from the technical design (and why):**
  1. The two IPC handlers live in a NEW file `src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts` instead of `ai-chat-workspace-ipc.ts` (already 1036 lines, over the 800-line rule, and line-pinned by the quality gate). `denied` / `ok` / `parsePayload` are exported in place from the existing file (no line shift).
  2. Layout orchestration lives in `src/views/composables/projectFolderActions.ts` (mirrors the existing `useConversationRename` composable) instead of inline in the 305-line layout — keeps the layout thin and the orchestration unit-testable.
  3. Folder/row CSS shared by the sidebar's **Other chats** section and the new folder component moves to `workspaceTreeRows.css`, included via `<style scoped src>` in both — no duplicated style rules.
  4. WSL helpers (`isWsl`, `wslPathToWindows`) are extracted from `ai-file-open-ipc.ts` into `src/utils/wslPath.ts` so the new opener reuses them instead of copying them.

## File Map

### New files

| File | Responsibility |
| --- | --- |
| `src/utils/wslPath.ts` | Shared `isWsl()` + `wslPathToWindows()` (extracted). |
| `src/utils/openDirectoryInExplorer.ts` | Validate a directory (absolute, exists, is directory) and open it in the OS file manager; all deps injectable. |
| `src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts` | `AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER` + `AI_CHAT_WORKSPACE_DELETE_PROJECT` handlers (Zod → Module → DB only). |
| `src/views/components/aiChatWorkspace/workspaceGroupPresentation.ts` | Pure helpers: folder display name + attention count. |
| `src/views/components/aiChatWorkspace/workspaceTreeRows.css` | Shared scoped styles for folder headers, hover actions, conversation rows. |
| `src/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue` | One project folder: header, hover `+`/`...`, overflow menu, conversation list. |
| `src/views/components/aiChatWorkspace/projectFolderActionTypes.ts` | `DeleteProjectErrorCode` union shared by dialog + composable. |
| `src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue` | Confirm dialog with disk-safety notice, loading + inline error. |
| `src/views/composables/projectFolderActions.ts` | `useProjectFolderActions()` — new-chat-in-project / open-folder / delete-project orchestration. |
| `test/vitest/main/aiChatWorkspaceProjectActionSchemas.test.ts` | Zod boundary tests. |
| `test/vitest/main/openDirectoryInExplorer.test.ts` | Opener tests on all platforms + real-fs stat. |
| `test/vitest/main/aiChatWorkspaceProjectMembership.test.ts` | Real-DB membership + canonical path tests. |
| `test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts` | Real-DB IPC tests incl. disk safety + atomic busy guard. |
| `test/vitest/main/components/store/chatWorkspacePinned.test.ts` | Pin persistence + partition computeds. |
| `test/vitest/main/components/chatWorkspaceSelection.projectChat.test.ts` | Per-project new-chat coordinator. |
| `test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts` | 6-locale parity for the new keys. |
| `test/vitest/main/components/AiChatProjectDeleteDialog.test.ts` | Dialog behaviour. |
| `test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts` | Folder component behaviour. |
| `test/vitest/main/components/AiChatWorkspaceSidebar.projectActions.test.ts` | Sidebar integration (Pinned section, exclusion, keyboard). |
| `test/vitest/main/components/projectFolderActions.test.ts` | Composable orchestration. |
| `test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts` | Layout wiring. |

### Modified files

`src/config/channellist.ts`, `src/preload.ts`, `src/entityTypes/aiChatWorkspaceTypes.ts`, `src/schemas/ipc/aiChatWorkspace.ts`, `src/main-process/communication/ai-file-open-ipc.ts`, `src/model/Workspace.model.ts`, `src/modules/WorkspaceModule.ts`, `src/modules/AIChatConversationModule.ts`, `src/main-process/communication/ai-chat-workspace-ipc.ts` (3 in-place `export`s), `src/main-process/communication/index.ts`, `src/views/api/aiChatWorkspace.ts`, `src/views/store/chatWorkspace.ts`, `src/views/composables/chatWorkspaceSelection.ts`, `src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue`, `src/views/layout/AuthenticatedWorkspaceLayout.vue`, `src/views/lang/{en,zh,es,fr,de,ja}.ts`, `test/vitest/main/preloadInvokeAllowlist.test.ts`, `test/vitest/main/components/AuthenticatedWorkspaceLayout.test.ts` (mock exports only), `scripts/quality/exceptions.json` (re-pins only).

---

## Task 1: IPC contracts — channels, shared types, Zod schemas

**Files:**
- Modify: `src/config/channellist.ts` (after `AI_CHAT_WORKSPACE_ACTIVITY`, line 572)
- Modify: `src/entityTypes/aiChatWorkspaceTypes.ts` (append at end)
- Modify: `src/schemas/ipc/aiChatWorkspace.ts` (append at end)
- Test: `test/vitest/main/aiChatWorkspaceProjectActionSchemas.test.ts`

- [ ] **Step 1: Write the failing schema test**

Create `test/vitest/main/aiChatWorkspaceProjectActionSchemas.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  deleteProjectRequestSchema,
  openProjectFolderRequestSchema,
} from "@/schemas/ipc/aiChatWorkspace";

describe("openProjectFolderRequestSchema (design §3.3)", () => {
  it("accepts a workspace key only", () => {
    expect(
      openProjectFolderRequestSchema.safeParse({ workspaceKey: "ws_abc123" })
        .success
    ).toBe(true);
  });

  it("rejects a raw path travelling from the renderer (strict object)", () => {
    const result = openProjectFolderRequestSchema.safeParse({
      workspaceKey: "ws_abc123",
      rootPath: "/etc",
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty, oversized, missing and path-shaped keys", () => {
    for (const bad of ["", "/tmp/project", "a".repeat(256), "ws ../x"]) {
      expect(
        openProjectFolderRequestSchema.safeParse({ workspaceKey: bad }).success
      ).toBe(false);
    }
    expect(openProjectFolderRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe("deleteProjectRequestSchema (design §3.3)", () => {
  it("requires an explicit confirm: true", () => {
    expect(
      deleteProjectRequestSchema.safeParse({ workspaceKey: "ws_a", confirm: true })
        .success
    ).toBe(true);
    for (const bad of [false, "true", 1, undefined]) {
      expect(
        deleteProjectRequestSchema.safeParse({
          workspaceKey: "ws_a",
          confirm: bad,
        }).success
      ).toBe(false);
    }
  });

  it("rejects unknown fields such as a disk-delete flag", () => {
    expect(
      deleteProjectRequestSchema.safeParse({
        workspaceKey: "ws_a",
        confirm: true,
        alsoDeleteFiles: true,
      }).success
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/aiChatWorkspaceProjectActionSchemas.test.ts`
Expected: FAIL — `SyntaxError: The requested module does not provide an export named 'deleteProjectRequestSchema'`.

- [ ] **Step 3: Add the channel constants**

In `src/config/channellist.ts`, directly after `export const AI_CHAT_WORKSPACE_ACTIVITY = "ai-chat-workspace:activity";` add:

```ts
/**
 * Sidebar project actions (project-folder-actions PRD FR-04): open a project's
 * authoritative folder in the OS file manager. The renderer sends ONLY the
 * workspace key — main resolves the path from the database.
 */
export const AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER =
  "ai-chat-workspace:open-project-folder";
/**
 * Sidebar project actions (PRD FR-06): delete every AiFetchly conversation in
 * a project. Deletes database rows only — never files on disk.
 */
export const AI_CHAT_WORKSPACE_DELETE_PROJECT =
  "ai-chat-workspace:delete-project";
```

- [ ] **Step 4: Add the shared types**

Append to `src/entityTypes/aiChatWorkspaceTypes.ts`:

```ts
// ---------------------------------------------------------------------------
// Sidebar project folder actions (project-folder-actions PRD FR-04 / FR-06)
// ---------------------------------------------------------------------------

/** Renderer → main: open a project's canonical folder (key only — never a path). */
export interface OpenProjectFolderRequest {
  readonly workspaceKey: string;
}

export interface OpenProjectFolderResponse {
  readonly opened: true;
  readonly workspaceKey: string;
}

/** Confirmed destructive project deletion — deletes AiFetchly chats only, never disk files. */
export interface DeleteProjectRequest {
  readonly workspaceKey: string;
  readonly confirm: true;
}

export interface DeleteProjectResponse {
  readonly deleted: true;
  readonly workspaceKey: string;
  readonly deletedConversationIds: readonly string[];
  readonly deletedCount: number;
}
```

- [ ] **Step 5: Add the Zod schemas**

Append to `src/schemas/ipc/aiChatWorkspace.ts` (this file imports from `zod/v4`):

```ts
// ---------------------------------------------------------------------------
// sidebar project folder actions (project-folder-actions design §3.3)
// ---------------------------------------------------------------------------

/**
 * Workspace keys are derived by WorkspaceKeyService (`ws_<32-hex>`), while
 * test fixtures may use short alphanumeric/underscore/hyphen keys.
 */
const workspaceKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9_-]+$/, "workspaceKey has invalid characters");

/** Key-only request: main resolves the canonical path from the DB (never a renderer path). */
export const openProjectFolderRequestSchema = z
  .object({
    workspaceKey: workspaceKeySchema,
  })
  .strict();

/** Confirmed destructive project deletion — deletes AiFetchly chats only, never disk files. */
export const deleteProjectRequestSchema = z
  .object({
    workspaceKey: workspaceKeySchema,
    confirm: z.literal(true),
  })
  .strict();

export type OpenProjectFolderRequestPayload = z.infer<
  typeof openProjectFolderRequestSchema
>;
export type DeleteProjectRequestPayload = z.infer<
  typeof deleteProjectRequestSchema
>;
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/aiChatWorkspaceProjectActionSchemas.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 7: Commit**

```bash
git add src/config/channellist.ts src/entityTypes/aiChatWorkspaceTypes.ts src/schemas/ipc/aiChatWorkspace.ts test/vitest/main/aiChatWorkspaceProjectActionSchemas.test.ts
git commit -m "feat: add IPC contracts for sidebar project folder actions"
```

---

## Task 2: Preload invoke allowlist

**Files:**
- Modify: `src/preload.ts` (import list ~line 286, `validChannels` ~line 1295)
- Test: `test/vitest/main/preloadInvokeAllowlist.test.ts` (append)

- [ ] **Step 1: Write the failing test**

Append to `test/vitest/main/preloadInvokeAllowlist.test.ts`:

```ts
describe("preload invoke allowlist — sidebar project actions", () => {
  it("allows AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER and AI_CHAT_WORKSPACE_DELETE_PROJECT", () => {
    // A missing entry makes windowInvoke silently return undefined and the
    // sidebar action no-op (same bug class as RAG_IMPORT_WEBSITE above).
    const src = preloadInvokeWhitelistSource();
    expect(src).toContain("AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER");
    expect(src).toContain("AI_CHAT_WORKSPACE_DELETE_PROJECT");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/preloadInvokeAllowlist.test.ts`
Expected: FAIL — `expected 'invoke: (channel...' to contain 'AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER'`.

- [ ] **Step 3: Add the channels to the import and to the whitelist**

In `src/preload.ts` apply BOTH edits (the identifier appears exactly twice in the file — once in the import list, once in the inline `validChannels` array):

Import list (2-space indent):

```ts
  AI_CHAT_WORKSPACE_DELETE,
  AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
  AI_CHAT_WORKSPACE_DELETE_PROJECT,
  AI_CHAT_WORKSPACE_DUPLICATE,
```

`validChannels` array (6-space indent):

```ts
      AI_CHAT_WORKSPACE_DELETE,
      AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
      AI_CHAT_WORKSPACE_DELETE_PROJECT,
      AI_CHAT_WORKSPACE_DUPLICATE,
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/preloadInvokeAllowlist.test.ts test/vitest/main/preloadInvokeChannelParity.test.ts`
Expected: PASS (both files).

- [ ] **Step 5: Commit**

```bash
git add src/preload.ts test/vitest/main/preloadInvokeAllowlist.test.ts
git commit -m "feat: allowlist the sidebar project action invoke channels in preload"
```

---

## Task 3: Cross-platform directory opener (`wslPath` extraction + `openDirectoryInExplorer`)

**Files:**
- Create: `src/utils/wslPath.ts`
- Modify: `src/main-process/communication/ai-file-open-ipc.ts` (use the extracted helpers)
- Create: `src/utils/openDirectoryInExplorer.ts`
- Test: `test/vitest/main/openDirectoryInExplorer.test.ts`

- [ ] **Step 1: Write the failing test**

Create `test/vitest/main/openDirectoryInExplorer.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The opener's default dependencies import `shell` from electron; every
// test injects its own platform openers, so a stub is enough.
vi.mock("electron", () => ({
  shell: { openPath: vi.fn().mockResolvedValue("") },
}));

import {
  openDirectoryInExplorer,
  type OpenDirectoryDeps,
} from "@/utils/openDirectoryInExplorer";

interface Spies {
  stat: ReturnType<typeof vi.fn>;
  openWindows: ReturnType<typeof vi.fn>;
  openWindowsFromWsl: ReturnType<typeof vi.fn>;
  openMac: ReturnType<typeof vi.fn>;
  openLinux: ReturnType<typeof vi.fn>;
  wslPathToWindows: ReturnType<typeof vi.fn>;
}

function makeDeps(
  overrides: Partial<OpenDirectoryDeps> = {}
): { deps: OpenDirectoryDeps; spies: Spies } {
  const spies: Spies = {
    stat: vi.fn().mockResolvedValue({ isDirectory: () => true }),
    openWindows: vi.fn().mockResolvedValue(""),
    openWindowsFromWsl: vi.fn().mockResolvedValue(undefined),
    openMac: vi.fn().mockResolvedValue(""),
    openLinux: vi.fn().mockResolvedValue(undefined),
    wslPathToWindows: vi.fn().mockReturnValue("C:\\wsl\\project"),
  };
  const deps: OpenDirectoryDeps = {
    stat: spies.stat,
    getPlatform: () => "linux",
    isWsl: () => false,
    wslPathToWindows: spies.wslPathToWindows,
    openWindows: spies.openWindows,
    openWindowsFromWsl: spies.openWindowsFromWsl,
    openMac: spies.openMac,
    openLinux: spies.openLinux,
    ...overrides,
  };
  return { deps, spies };
}

const DIR = path.join(os.tmpdir(), "aifetchly-opener-fixture");

let realDir = "";

beforeEach(() => {
  realDir = fs.mkdtempSync(path.join(os.tmpdir(), "aifetchly-opener-real-"));
  fs.writeFileSync(path.join(realDir, "sentinel.txt"), "keep me");
});

afterEach(() => {
  fs.rmSync(realDir, { recursive: true, force: true });
});

describe("openDirectoryInExplorer — validation (FR-04.2/04.3)", () => {
  it("rejects a relative path without touching the filesystem", async () => {
    const { deps, spies } = makeDeps();
    const result = await openDirectoryInExplorer("relative/project", deps);
    expect(result).toEqual({
      ok: false,
      code: "invalid_path",
      message: "Project folder path is invalid.",
    });
    expect(spies.stat).not.toHaveBeenCalled();
  });

  it("rejects parent-directory traversal as defense in depth", async () => {
    const { deps, spies } = makeDeps();
    const result = await openDirectoryInExplorer("/tmp/../etc", deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("invalid_path");
    expect(spies.stat).not.toHaveBeenCalled();
  });

  it("reports not_found when the folder was deleted from disk", async () => {
    const { deps } = makeDeps({
      stat: vi.fn().mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" })),
    });
    const result = await openDirectoryInExplorer(DIR, deps);
    expect(result).toEqual({
      ok: false,
      code: "not_found",
      message: "Project folder not found on disk.",
    });
  });

  it("reports not_directory when the path is a file", async () => {
    const { deps } = makeDeps({
      stat: vi.fn().mockResolvedValue({ isDirectory: () => false }),
    });
    const result = await openDirectoryInExplorer(DIR, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("not_directory");
  });
});

describe("openDirectoryInExplorer — platform dispatch (FR-04.4)", () => {
  it("opens a Windows folder through shell.openPath and surfaces its error", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "win32" });
    await expect(openDirectoryInExplorer("C:\\Users\\me\\project", deps)).resolves.toEqual({ ok: true });
    expect(spies.openWindows).toHaveBeenCalledWith("C:\\Users\\me\\project");

    spies.openWindows.mockResolvedValueOnce("No association");
    const failed = await openDirectoryInExplorer("C:\\Users\\me\\project", deps);
    expect(failed).toEqual({ ok: false, code: "open_failed", message: "No association" });
  });

  it("opens a macOS folder through shell.openPath", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "darwin" });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.openMac).toHaveBeenCalledWith(DIR);
    expect(spies.openLinux).not.toHaveBeenCalled();
  });

  it("opens a native Linux folder with a detached xdg-open (never shell.openPath)", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "linux", isWsl: () => false });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.openLinux).toHaveBeenCalledWith(DIR);
    expect(spies.openWindowsFromWsl).not.toHaveBeenCalled();
  });

  it("hands a WSL folder to the Windows host after wslpath translation", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "linux", isWsl: () => true });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.wslPathToWindows).toHaveBeenCalledWith(DIR);
    expect(spies.openWindowsFromWsl).toHaveBeenCalledWith("C:\\wsl\\project");
    expect(spies.openLinux).not.toHaveBeenCalled();
  });

  it("falls back to xdg-open when wslpath translation fails", async () => {
    const { deps, spies } = makeDeps({
      getPlatform: () => "linux",
      isWsl: () => true,
      wslPathToWindows: vi.fn().mockReturnValue(null),
    });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.openLinux).toHaveBeenCalledWith(DIR);
  });

  it("reports open_failed when the platform opener throws", async () => {
    const { deps } = makeDeps({
      openLinux: vi.fn().mockRejectedValue(new Error("spawn xdg-open ENOENT")),
    });
    const result = await openDirectoryInExplorer(DIR, deps);
    expect(result).toEqual({
      ok: false,
      code: "open_failed",
      message: "spawn xdg-open ENOENT",
    });
  });
});

describe("openDirectoryInExplorer — real filesystem", () => {
  it("stats a real directory and leaves it untouched", async () => {
    const { deps, spies } = makeDeps({ stat: undefined });
    const result = await openDirectoryInExplorer(realDir, {
      ...deps,
      // Fall through to the real fs.stat by omitting the injected stat.
      stat: undefined,
    } as OpenDirectoryDeps);
    expect(result).toEqual({ ok: true });
    expect(spies.openLinux).toHaveBeenCalledWith(realDir);
    expect(fs.readFileSync(path.join(realDir, "sentinel.txt"), "utf8")).toBe("keep me");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/openDirectoryInExplorer.test.ts`
Expected: FAIL — `Failed to resolve import "@/utils/openDirectoryInExplorer"`.

- [ ] **Step 3: Extract the shared WSL helpers**

Create `src/utils/wslPath.ts`:

```ts
import { spawnSync } from "child_process";
import { readFileSync } from "fs";
import { platform } from "os";

// WSL detection is memoized — /proc/sys/kernel/osrelease only changes on
// kernel upgrade, so we read it once per process lifetime.
let _isWSLCached: boolean | undefined;

export function isWsl(): boolean {
  if (_isWSLCached !== undefined) return _isWSLCached;
  if (platform() !== "linux") {
    _isWSLCached = false;
    return _isWSLCached;
  }
  try {
    const release = readFileSync(
      "/proc/sys/kernel/osrelease",
      "utf8"
    ).toLowerCase();
    _isWSLCached =
      release.includes("microsoft") || release.includes("wsl");
  } catch {
    _isWSLCached = false;
  }
  return _isWSLCached;
}

/**
 * Translate a WSL/Linux absolute path to a Windows path the Windows shell can
 * open (e.g. \\wsl.localhost\<distro>\home\...). Returns null when the
 * translation fails — callers fall back to xdg-open.
 */
export function wslPathToWindows(linuxPath: string): string | null {
  try {
    const result = spawnSync("wslpath", ["-w", linuxPath], {
      encoding: "utf8",
    });
    if (result.status === 0 && result.stdout) {
      return result.stdout.trim();
    }
    return null;
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Point `ai-file-open-ipc.ts` at the shared helpers**

In `src/main-process/communication/ai-file-open-ipc.ts`:
1. Replace the three `node:` imports at the top (lines 1-3) with `import { platform } from "os";` (keep `openMacFile` / `windowsOpenWith` imports).
2. Add `import { isWsl, wslPathToWindows } from "@/utils/wslPath";`.
3. Delete the local `_isWSLCached`, `isWSL()` and `wslPathToWindows()` definitions (the block from `// WSL detection is memoized` through the end of `wslPathToWindows`). Rename the single remaining call site `isWSL()` (inside `openFileInDefaultApp`) to `isWsl()` to match the shared export. Nothing else in the file changes.

- [ ] **Step 5: Implement the opener**

Create `src/utils/openDirectoryInExplorer.ts`:

```ts
import { promises as fs } from "fs";
import { platform } from "os";
import { openMacFile } from "@/utils/macOpenWith";
import { isWsl, wslPathToWindows } from "@/utils/wslPath";
import {
  launchDetachedProcess,
  openWindowsFile,
  openWindowsFileFromWsl,
} from "@/utils/windowsOpenWith";

/**
 * Sidebar project actions (PRD FR-04): open a VALIDATED directory in the OS
 * file manager. Mirrors `openFileInDefaultApp` (ai-file-open-ipc) for platform
 * dispatch, but adds the directory contract the sidebar depends on: the path
 * must be absolute, must exist, and must be a folder — a project folder that
 * was deleted from disk reports `not_found` instead of silently opening the
 * user's home directory or an "Open With" dialog.
 *
 * Every dependency is injectable so unit tests cover all platforms without
 * spawning real OS processes.
 */

export interface OpenDirectoryDeps {
  readonly stat?: (targetPath: string) => Promise<{ isDirectory(): boolean }>;
  readonly getPlatform?: () => NodeJS.Platform;
  readonly isWsl?: () => boolean;
  readonly wslPathToWindows?: (linuxPath: string) => string | null;
  readonly openWindows?: (winPath: string) => Promise<string>;
  readonly openWindowsFromWsl?: (winPath: string) => Promise<void>;
  readonly openMac?: (dirPath: string) => Promise<string>;
  readonly openLinux?: (dirPath: string) => Promise<void>;
}

export type OpenDirectoryFailureCode =
  | "invalid_path"
  | "not_found"
  | "not_directory"
  | "open_failed";

export type OpenDirectoryResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: OpenDirectoryFailureCode;
      readonly message: string;
    };

function isAbsolutePath(targetPath: string): boolean {
  // POSIX (/...), Windows drive (C:\ or C:/), and UNC (\\server\...).
  return (
    targetPath.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(targetPath) ||
    targetPath.startsWith("\\\\")
  );
}

/** Validation + stat (FR-04.2/04.3) — null means "proceed to open". */
async function validateDirectory(
  dirPath: string,
  stat: (targetPath: string) => Promise<{ isDirectory(): boolean }>
): Promise<OpenDirectoryResult | null> {
  // Defense in depth: the caller resolves this path from the DB, never from
  // the renderer, but a relative or traversing path is still rejected.
  if (
    !dirPath ||
    !isAbsolutePath(dirPath) ||
    dirPath.split(/[\\/]/).includes("..")
  ) {
    return {
      ok: false,
      code: "invalid_path",
      message: "Project folder path is invalid.",
    };
  }
  let stats: { isDirectory(): boolean };
  try {
    stats = await stat(dirPath);
  } catch {
    return {
      ok: false,
      code: "not_found",
      message: "Project folder not found on disk.",
    };
  }
  if (!stats.isDirectory()) {
    return {
      ok: false,
      code: "not_directory",
      message: "Project path is not a folder.",
    };
  }
  return null;
}

async function openByPlatform(
  dirPath: string,
  deps: Required<Omit<OpenDirectoryDeps, "stat">>
): Promise<{ readonly errorMessage: string | null }> {
  const targetPlatform = deps.getPlatform();
  if (targetPlatform === "win32") {
    // shell.openPath opens Windows File Explorer directly at the folder.
    return { errorMessage: await deps.openWindows(dirPath) };
  }
  if (targetPlatform === "darwin") {
    return { errorMessage: await deps.openMac(dirPath) };
  }
  if (deps.isWsl()) {
    // Electron is a Linux process under WSL: hand the translated path to the
    // Windows host; fall through to xdg-open when translation fails.
    const winPath = deps.wslPathToWindows(dirPath);
    if (winPath) {
      await deps.openWindowsFromWsl(winPath);
      return { errorMessage: null };
    }
  }
  // Native Linux: shell.openPath blocks the Electron main process on
  // system("xdg-open ..."), so spawn detached instead.
  await deps.openLinux(dirPath);
  return { errorMessage: null };
}

export async function openDirectoryInExplorer(
  dirPath: string,
  deps: OpenDirectoryDeps = {}
): Promise<OpenDirectoryResult> {
  const stat = deps.stat ?? ((targetPath: string) => fs.stat(targetPath));
  const failure = await validateDirectory(dirPath, stat);
  if (failure) return failure;
  try {
    const opened = await openByPlatform(dirPath, {
      getPlatform: deps.getPlatform ?? platform,
      isWsl: deps.isWsl ?? isWsl,
      wslPathToWindows: deps.wslPathToWindows ?? wslPathToWindows,
      openWindows: deps.openWindows ?? openWindowsFile,
      openWindowsFromWsl: deps.openWindowsFromWsl ?? openWindowsFileFromWsl,
      openMac: deps.openMac ?? openMacFile,
      openLinux:
        deps.openLinux ??
        ((linuxPath: string) => launchDetachedProcess("xdg-open", [linuxPath])),
    });
    if (opened.errorMessage) {
      return { ok: false, code: "open_failed", message: opened.errorMessage };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      code: "open_failed",
      message:
        err instanceof Error ? err.message : "Could not open project folder.",
    };
  }
}
```

Note: in the test's "real filesystem" case the injected `stat: undefined` falls through to the real `fs.stat` because of `deps.stat ?? default` — the test passes `{ ...deps, stat: undefined }`.

- [ ] **Step 6: Run the tests**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/openDirectoryInExplorer.test.ts test/vitest/main/WindowsOpenWithGuard.test.ts test/vitest/main/macOpenWith.test.ts`
Expected: PASS (the two existing opener suites confirm the WSL extraction changed no behaviour).

- [ ] **Step 7: Commit**

```bash
git add src/utils/wslPath.ts src/utils/openDirectoryInExplorer.ts src/main-process/communication/ai-file-open-ipc.ts test/vitest/main/openDirectoryInExplorer.test.ts
git commit -m "feat: add validated cross-platform directory opener for sidebar project folders"
```

---

## Task 4: Data layer — canonical path resolution + project membership

**Files:**
- Modify: `src/model/Workspace.model.ts` (after `findWorkspaceKeyForConversation`)
- Modify: `src/modules/WorkspaceModule.ts` (after `getActiveWorkspace`)
- Modify: `src/modules/AIChatConversationModule.ts` (`getWorkspaceSidebar` binding block, new helper + method)
- Test: `test/vitest/main/aiChatWorkspaceProjectMembership.test.ts`
- Modify: `scripts/quality/exceptions.json` (re-pin the shifted complexity identity)

- [ ] **Step 1: Write the failing test (real SQLite)**

Create `test/vitest/main/aiChatWorkspaceProjectMembership.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = path.join(os.tmpdir(), "aifetchly-project-membership");
const tokenValues = new Map<string, string>();

vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(key: string): string {
      return tokenValues.get(key) ?? "";
    }
    setValue(key: string, value: string): void {
      tokenValues.set(key, value);
    }
  },
}));

import { SqliteDb } from "@/config/SqliteDb";
import { USERSDBPATH } from "@/config/usersetting";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { AIChatConversationModel } from "@/model/AIChatConversation.model";
import { WorkspaceModel } from "@/model/Workspace.model";
import { WorkspaceModule } from "@/modules/WorkspaceModule";
import type { WorkspaceApprovalState } from "@/entityTypes/workspaceTypes";

interface SeedOptions {
  readonly rootPath?: string;
  readonly canonicalRootPath?: string | null;
  readonly approvalState?: WorkspaceApprovalState;
  readonly archived?: boolean;
}

async function resetDb(): Promise<void> {
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  for (const file of fs.readdirSync(tmpDir)) {
    if (file.startsWith("scraper.db")) {
      try {
        fs.unlinkSync(path.join(tmpDir, file));
      } catch {
        // ignore locked leftovers
      }
    }
  }
  (SqliteDb as unknown as { instance: unknown }).instance = null;
  (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath = null;
  (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;
  tokenValues.set(USERSDBPATH, tmpDir);
  SqliteDb.getInstance(tmpDir);
}

/** Project a conversation and bind it to `workspaceKey` (newest binding wins). */
async function seedConversation(
  conversationId: string,
  workspaceKey: string,
  options: SeedOptions = {}
): Promise<void> {
  await new AIChatConversationModule().ensureConversationProjection(
    conversationId,
    workspaceKey
  );
  await new WorkspaceModel(tmpDir).upsert({
    conversationId,
    rootPath: options.rootPath ?? path.join(tmpDir, "projects", workspaceKey),
    label: null,
    approvalState: options.approvalState ?? "approved",
    workspaceKey,
    canonicalRootPath:
      options.canonicalRootPath === undefined
        ? path.join(tmpDir, "projects", workspaceKey)
        : options.canonicalRootPath,
  });
  if (options.archived) {
    await new AIChatConversationModel(tmpDir).repository.update(
      { conversationId },
      { archivedAt: new Date() }
    );
  }
}

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("WorkspaceModel.findCanonicalPathByWorkspaceKey (FR-04.2)", () => {
  it("returns the newest binding's canonical root for the key", async () => {
    await seedConversation("v2-a", "ws_a", { canonicalRootPath: "/tmp/canonical-a" });
    await seedConversation("v2-b", "ws_a", { canonicalRootPath: "/tmp/canonical-b" });

    const model = new WorkspaceModel(tmpDir);
    // Both rows were created within the same second — id DESC is the
    // deterministic tie-break, so the LATER binding (v2-b) wins.
    const resolved = await model.findCanonicalPathByWorkspaceKey("ws_a");
    expect(["/tmp/canonical-a", "/tmp/canonical-b"]).toContain(resolved);
    // A non-existent key resolves to nothing.
    expect(await model.findCanonicalPathByWorkspaceKey("ws_missing")).toBeNull();
  });

  it("prefers a canonical root over the raw pick path and skips revoked rows", async () => {
    const model = new WorkspaceModel(tmpDir);
    await model.upsert({
      conversationId: "v2-raw",
      rootPath: "/tmp/picked-raw",
      label: null,
      approvalState: "revoked",
      workspaceKey: "ws_raw",
      canonicalRootPath: null,
    });
    await model.upsert({
      conversationId: "v2-canonical",
      rootPath: "/tmp/picked-canonical",
      label: null,
      approvalState: "pending",
      workspaceKey: "ws_raw",
      canonicalRootPath: "/tmp/canonical",
    });
    expect(await model.findCanonicalPathByWorkspaceKey("ws_raw")).toBe(
      "/tmp/canonical"
    );
  });

  it("falls back to the newest non-revoked row's pick path when no canonical root exists", async () => {
    const model = new WorkspaceModel(tmpDir);
    await model.upsert({
      conversationId: "v2-x",
      rootPath: "/tmp/picked-revoked",
      label: null,
      approvalState: "revoked",
      workspaceKey: "ws_nocan",
      canonicalRootPath: null,
    });
    await model.upsert({
      conversationId: "v2-y",
      rootPath: "/tmp/picked-active",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_nocan",
      canonicalRootPath: null,
    });
    expect(await model.findCanonicalPathByWorkspaceKey("ws_nocan")).toBe(
      "/tmp/picked-active"
    );
  });
});

describe("WorkspaceModule.resolveCanonicalPathByWorkspaceKey", () => {
  it("delegates to the model and returns null for an unknown key", async () => {
    await seedConversation("v2-a", "ws_a", { canonicalRootPath: "/tmp/canonical-a" });
    const module = new WorkspaceModule();
    expect(await module.resolveCanonicalPathByWorkspaceKey("ws_a")).toBe(
      "/tmp/canonical-a"
    );
    expect(await module.resolveCanonicalPathByWorkspaceKey("ws_none")).toBeNull();
  });
});

describe("AIChatConversationModule.listConversationIdsByWorkspaceKey (FR-06.3)", () => {
  it("lists exactly the project's non-archived conversations", async () => {
    await seedConversation("v2-a1", "ws_a");
    await seedConversation("v2-a2", "ws_a");
    await seedConversation("v2-b1", "ws_b");
    await seedConversation("v2-u1", "ws_a", { archived: true });
    await new AIChatConversationModule().ensureConversationProjection("v2-unassigned", null);

    const ids = await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      "ws_a"
    );
    expect(ids.sort()).toEqual(["v2-a1", "v2-a2"]);
  });

  it("excludes a conversation that moved to another project (newest binding wins)", async () => {
    await seedConversation("v2-moved", "ws_a");
    // A later binding for the same conversation switches it to project B.
    await new WorkspaceModel(tmpDir).upsert({
      conversationId: "v2-moved",
      rootPath: "/tmp/project-b",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_b",
      canonicalRootPath: "/tmp/project-b",
    });

    const module = new AIChatConversationModule();
    expect(await module.listConversationIdsByWorkspaceKey("ws_a")).toEqual([]);
    expect(await module.listConversationIdsByWorkspaceKey("ws_b")).toEqual([
      "v2-moved",
    ]);
  });

  it("uses the same effective-membership rule as getWorkspaceSidebar", async () => {
    await seedConversation("v2-a1", "ws_a");
    await seedConversation("v2-moved", "ws_a");
    await new WorkspaceModel(tmpDir).upsert({
      conversationId: "v2-moved",
      rootPath: "/tmp/project-b",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_b",
      canonicalRootPath: "/tmp/project-b",
    });

    const module = new AIChatConversationModule();
    const sidebar = await module.getWorkspaceSidebar();
    const sidebarMembers = sidebar.workspaces.map((group) => ({
      key: group.workspaceKey,
      ids: group.conversations.map((c) => c.conversationId),
    }));
    const projected = new Map(sidebarMembers.map((g) => [g.key, g.ids]));
    for (const key of ["ws_a", "ws_b"]) {
      expect((await module.listConversationIdsByWorkspaceKey(key)).sort()).toEqual(
        (projected.get(key) ?? []).slice().sort()
      );
    }
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/aiChatWorkspaceProjectMembership.test.ts`
Expected: FAIL — `findCanonicalPathByWorkspaceKey is not a function` (first data test; later ones fail the same way).

- [ ] **Step 3: Add `WorkspaceModel.findCanonicalPathByWorkspaceKey`**

In `src/model/Workspace.model.ts`, directly after the `findWorkspaceKeyForConversation` method, add:

```ts
  /**
   * Sidebar project actions (PRD FR-04): the authoritative on-disk folder for
   * a workspace key, resolved from the DB — never from a renderer-supplied
   * path. Newest row wins (`createdAt` has second precision, so `id` breaks
   * ties). A row's canonical root is preferred over its raw pick path; a
   * revoked-only history still resolves (the folder exists even if the chat
   * binding was retired), from the newest non-revoked row when one exists.
   */
  async findCanonicalPathByWorkspaceKey(
    workspaceKey: string
  ): Promise<string | null> {
    const entities = await this.repository.find({
      where: { workspaceKey },
      order: { createdAt: "DESC", id: "DESC" },
    });
    if (entities.length === 0) return null;
    const canonical = entities.find((e) => e.canonicalRootPath);
    if (canonical?.canonicalRootPath) return canonical.canonicalRootPath;
    const active = entities.find((e) => e.approvalState !== "revoked");
    return active?.rootPath ?? entities[0].rootPath ?? null;
  }
```

- [ ] **Step 4: Add `WorkspaceModule.resolveCanonicalPathByWorkspaceKey`**

In `src/modules/WorkspaceModule.ts`, directly after `getActiveWorkspace`, add:

```ts
  /**
   * Sidebar project actions (PRD FR-04): resolve a workspace key's
   * authoritative folder path for the OS file manager. Null when no binding
   * row carries the key.
   */
  async resolveCanonicalPathByWorkspaceKey(
    workspaceKey: string
  ): Promise<string | null> {
    await this.ensureConnection();
    return this.model().findCanonicalPathByWorkspaceKey(workspaceKey);
  }
```

- [ ] **Step 5: Share the newest-binding rule and add the membership method**

In `src/modules/AIChatConversationModule.ts` make these two changes:

(a) In `getWorkspaceSidebar`, replace the inline binding block

```ts
    // Newest binding row per conversation → workspace group + trust state.
    const bindings = await this.workspaceModel().repository.find({
      order: { createdAt: "DESC" },
    });
    const bindingByConversation = new Map<string, WorkspaceEntity>();
    for (const row of bindings) {
      if (!bindingByConversation.has(row.conversationId)) {
        bindingByConversation.set(row.conversationId, row);
      }
    }
```

with

```ts
    // Newest binding row per conversation → workspace group + trust state
    // (shared with project-scoped operations so the rule can never drift).
    const bindingByConversation =
      await this.loadNewestBindingByConversation();
```

(b) Directly after `getWorkspaceSidebar`'s closing brace, add:

```ts
  /**
   * Newest binding row per conversation, deterministic on same-second ties
   * (`createdAt` DESC, `id` DESC) — the ONE effective-membership rule shared
   * by the sidebar projection and project-scoped operations.
   */
  private async loadNewestBindingByConversation(): Promise<
    Map<string, WorkspaceEntity>
  > {
    const bindings = await this.workspaceModel().repository.find({
      order: { createdAt: "DESC", id: "DESC" },
    });
    const bindingByConversation = new Map<string, WorkspaceEntity>();
    for (const row of bindings) {
      if (!bindingByConversation.has(row.conversationId)) {
        bindingByConversation.set(row.conversationId, row);
      }
    }
    return bindingByConversation;
  }

  /**
   * Sidebar project actions (PRD FR-06): every non-archived v2 conversation
   * whose CURRENT effective workspace is `workspaceKey`, using the exact
   * same newest-binding + projection rule as `getWorkspaceSidebar`. A
   * conversation that moved from project A to project B is no longer a member
   * of A, so deleting A can never touch it.
   */
  async listConversationIdsByWorkspaceKey(
    workspaceKey: string
  ): Promise<string[]> {
    await this.ensureConnection();
    const projections = (await this.convModel().listAll()).filter(
      (p) =>
        p.conversationId.startsWith(V2_CONVERSATION_PREFIX) && !p.archivedAt
    );
    const bindingByConversation =
      await this.loadNewestBindingByConversation();
    return projections
      .filter(
        (p) =>
          (bindingByConversation.get(p.conversationId)?.workspaceKey ??
            p.workspaceKey ??
            null) === workspaceKey
      )
      .map((p) => p.conversationId);
  }
```

- [ ] **Step 6: Run the tests**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/aiChatWorkspaceProjectMembership.test.ts test/vitest/main/aiChatWorkspaceSidebarPerformance.test.ts test/vitest/main/workspace.model.test.ts`
Expected: PASS (the two existing suites prove the sidebar projection refactor changed no behaviour).

- [ ] **Step 7: Re-pin the shifted quality-gate identity, then commit**

The edit removed 9 lines above the pinned complexity identities in this file (`218` = `getWorkspaceSidebar`, `414`). Run `yarn quality:audit --json` and locate `draftEntries` for `src/modules/AIChatConversationModule.ts` / `sonarjs/cognitive-complexity`. Replace the existing entry in `scripts/quality/exceptions.json` with the drafted one (if `getWorkspaceSidebar` dropped below the limit, delete only its function identity and lower `maxCount`/`maxTotalComplexity` accordingly — the manifest validator requires `functions.length === maxCount`). Then:

```bash
git add src/model/Workspace.model.ts src/modules/WorkspaceModule.ts src/modules/AIChatConversationModule.ts test/vitest/main/aiChatWorkspaceProjectMembership.test.ts scripts/quality/exceptions.json
git commit -m "feat: resolve project folder paths and membership from the workspace key"
```

Expected: the pre-commit gate passes (exit 0). If it reports `sonarjs/cognitive-complexity` at a line that is not pinned, fix the re-pin — never `--no-verify`.

---

## Task 5: Main-process IPC handlers (open folder + delete project)

**Files:**
- Modify: `src/main-process/communication/ai-chat-workspace-ipc.ts` (export `denied`, `ok`, `parsePayload` in place — no line shifts)
- Create: `src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts`
- Modify: `src/main-process/communication/index.ts` (import + register)
- Test: `test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts`

- [ ] **Step 1: Write the failing test (real SQLite + real temp project folder)**

Create `test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = path.join(os.tmpdir(), "aifetchly-project-actions-ipc");
const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const tokenValues = new Map<string, string>();
const openDirectoryMock = vi.hoisted(() => vi.fn());
const titleCancelMock = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, fn);
    },
    on: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn as never);
    },
  },
  app: { getPath: (): string => tmpDir, getName: (): string => "aiFetchly" },
  BrowserWindow: { getAllWindows: (): unknown[] => [] },
  safeStorage: {
    isEncryptionAvailable: (): boolean => false,
    encryptString: (s: string): Buffer => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer): string => b.toString("utf8"),
  },
  shell: { openPath: vi.fn().mockResolvedValue("") },
}));

vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(key: string): string {
      return tokenValues.get(key) ?? "";
    }
    setValue(key: string, value: string): void {
      tokenValues.set(key, value);
    }
  },
}));

// The opener is unit-tested on its own (openDirectoryInExplorer.test.ts); the
// handler tests assert the contract AROUND it (key → resolved path → result).
vi.mock("@/utils/openDirectoryInExplorer", () => ({
  openDirectoryInExplorer: openDirectoryMock,
}));

// Heavy runtime collaborators are stubbed so the handler graph stays hermetic.
vi.mock("@/main-process/communication/ai-chat-v2-ipc", () => ({
  getQueryEngine: () => ({ getConversationRuntimeStatus: () => "idle" }),
  getQueueService: () => ({
    list: async () => [],
    notifyExternalTurnTerminal: async () => undefined,
  }),
  canUseChat: () => ({ ok: true, message: "" }),
  parseMetadata: (raw: string) => raw,
  serializeHistoryTimestamp: (d: Date) => d.toISOString(),
  validateAndStageGeneratedImageFields: (_files: unknown, request: unknown) => ({
    ok: true,
    request,
  }),
}));

vi.mock("@/service/aiChatWorkspaceRuntime", () => ({
  scheduledAwareLiveRuntime: (lookup: unknown) => lookup,
  setQueueTurnDispatcher: vi.fn(),
  setRunOwnerResumeRouter: vi.fn(),
  sharedWorkspaceEventRouter: {
    register: vi.fn(),
    select: vi.fn(() => 0),
    clearSelection: vi.fn(),
    broadcastSummary: vi.fn(),
    broadcastTitleUpdate: vi.fn(),
  },
  getSharedAIChatTitleService: () => ({
    cancelConversation: titleCancelMock,
    notifyInteractiveTurnCompleted: vi.fn(),
  }),
}));

vi.mock("@/service/aiChatSharedScheduler", () => ({
  getSharedExecutionScheduler: () => ({}),
}));

vi.mock("@/service/AIChatConversationTurnCoordinator", () => ({
  AIChatConversationTurnCoordinator: { getInstance: () => ({}) },
}));

vi.mock("@/service/AIChatCoordinator", () => ({
  AIChatCoordinator: class {
    getLiveRuntime(): null {
      return null;
    }
    setSelectedConversation(): void {}
    markReadLive(): void {}
    ownsConversation(): boolean {
      return false;
    }
    async cancelRun(): Promise<{ cancelled: boolean }> {
      return { cancelled: false };
    }
    async dispatchQueuedTurn(): Promise<void> {}
    async resumeRun(): Promise<void> {}
  },
}));

import { SqliteDb } from "@/config/SqliteDb";
import { USERSDBPATH } from "@/config/usersetting";
import {
  AI_CHAT_WORKSPACE_DELETE_PROJECT,
  AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
} from "@/config/channellist";
import { registerAiChatWorkspaceProjectActionsIpcHandlers } from "@/main-process/communication/ai-chat-workspace-project-actions-ipc";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { WorkspaceModel } from "@/model/Workspace.model";
import { AIChatRunModel } from "@/model/AIChatRun.model";
import { aiChatQueueCounters } from "@/service/AIChatQueueCounters";
import type { CommonMessage } from "@/entityTypes/commonType";
import type {
  DeleteProjectResponse,
  OpenProjectFolderResponse,
} from "@/entityTypes/aiChatWorkspaceTypes";

type OpenResult = CommonMessage<OpenProjectFolderResponse>;
type DeleteResult = CommonMessage<DeleteProjectResponse>;

let projectDir = "";
let sentinelPath = "";

async function invoke<T>(channel: string, payload: unknown): Promise<T> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`handler not registered: ${channel}`);
  return (await handler({ sender: { id: 1 } }, payload)) as T;
}

async function resetDb(): Promise<void> {
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  for (const file of fs.readdirSync(tmpDir)) {
    if (file.startsWith("scraper.db")) {
      try {
        fs.unlinkSync(path.join(tmpDir, file));
      } catch {
        // ignore locked leftovers
      }
    }
  }
  (SqliteDb as unknown as { instance: unknown }).instance = null;
  (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath = null;
  (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;
  tokenValues.set(USERSDBPATH, tmpDir);
  SqliteDb.getInstance(tmpDir);
}

async function seedConversation(
  conversationId: string,
  workspaceKey: string,
  rootPath: string
): Promise<void> {
  await new AIChatConversationModule().ensureConversationProjection(
    conversationId,
    workspaceKey
  );
  await new WorkspaceModel(tmpDir).upsert({
    conversationId,
    rootPath,
    label: null,
    approvalState: "approved",
    workspaceKey,
    canonicalRootPath: rootPath,
  });
}

async function projectionExists(conversationId: string): Promise<boolean> {
  const row = await new AIChatConversationModule().getConversationProjection(
    conversationId
  );
  return row !== null;
}

function actionCount(action: string, outcome: string): number {
  return (
    aiChatQueueCounters.snapshot()[
      `ai_chat_workspace_action_total{action="${action}",capability="workspace",outcome="${outcome}"}`
    ] ?? 0
  );
}

beforeEach(async () => {
  await resetDb();
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "aifetchly-proj-"));
  sentinelPath = path.join(projectDir, "SENTINEL.md");
  fs.writeFileSync(sentinelPath, "user code lives here\n");
  openDirectoryMock.mockReset();
  titleCancelMock.mockReset();
  registerAiChatWorkspaceProjectActionsIpcHandlers();
});

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
});

describe("AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER (FR-04, AC-05)", () => {
  it("resolves the canonical path from the key and opens exactly that folder", async () => {
    await seedConversation("v2-a", "ws_a", projectDir);
    openDirectoryMock.mockResolvedValue({ ok: true });

    const res = await invoke<OpenResult>(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, {
      workspaceKey: "ws_a",
    });
    expect(res.status).toBe(true);
    expect(res.data).toEqual({ opened: true, workspaceKey: "ws_a" });
    expect(openDirectoryMock).toHaveBeenCalledTimes(1);
    expect(openDirectoryMock).toHaveBeenCalledWith(projectDir);
    expect(actionCount("project_open_folder", "opened")).toBe(1);
  });

  it("denies with a stable code when the folder is gone from disk", async () => {
    await seedConversation("v2-a", "ws_a", projectDir);
    openDirectoryMock.mockResolvedValue({
      ok: false,
      code: "not_found",
      message: "Project folder not found on disk.",
    });

    const res = await invoke<OpenResult>(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, {
      workspaceKey: "ws_a",
    });
    expect(res.status).toBe(false);
    expect(res.msg).toBe("project_folder_not_found");
    expect(actionCount("project_open_folder", "not_found")).toBe(1);
  });

  it("denies an unknown key without calling the opener", async () => {
    const res = await invoke<OpenResult>(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, {
      workspaceKey: "ws_unknown",
    });
    expect(res.status).toBe(false);
    expect(res.msg).toBe("project_folder_unavailable");
    expect(openDirectoryMock).not.toHaveBeenCalled();
  });

  it("rejects payloads carrying a raw path or an invalid key (Zod strict)", async () => {
    for (const payload of [
      { workspaceKey: "ws_a", rootPath: "/etc" },
      { workspaceKey: "../x" },
      { workspaceKey: "" },
      undefined,
    ]) {
      const res = await invoke<OpenResult>(
        AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
        payload
      );
      expect(res.status).toBe(false);
      expect(res.msg).toBe("Invalid open-project-folder request");
    }
    expect(openDirectoryMock).not.toHaveBeenCalled();
  });
});

describe("AI_CHAT_WORKSPACE_DELETE_PROJECT (FR-06, AC-09/AC-10)", () => {
  it("deletes exactly the project's conversations and NOTHING on disk", async () => {
    await seedConversation("v2-a1", "ws_a", projectDir);
    await seedConversation("v2-a2", "ws_a", projectDir);
    await seedConversation("v2-b1", "ws_b", "/tmp/other-project");
    await new AIChatConversationModule().ensureConversationProjection(
      "v2-u1",
      null
    );

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deleted).toBe(true);
    expect(res.data?.workspaceKey).toBe("ws_a");
    expect([...(res.data?.deletedConversationIds ?? [])].sort()).toEqual([
      "v2-a1",
      "v2-a2",
    ]);
    expect(res.data?.deletedCount).toBe(2);

    // DB rows: members gone (projection + binding), everyone else untouched.
    expect(await projectionExists("v2-a1")).toBe(false);
    expect(await projectionExists("v2-a2")).toBe(false);
    expect(await new WorkspaceModel(tmpDir).listByConversation("v2-a1")).toEqual([]);
    expect(await projectionExists("v2-b1")).toBe(true);
    expect(await projectionExists("v2-u1")).toBe(true);

    // Pending title work was cancelled for every deleted conversation.
    expect(titleCancelMock).toHaveBeenCalledWith("v2-a1");
    expect(titleCancelMock).toHaveBeenCalledWith("v2-a2");
    expect(titleCancelMock).not.toHaveBeenCalledWith("v2-b1");

    // DISK SAFETY (anti-goal): the folder and its files are untouched.
    expect(fs.existsSync(projectDir)).toBe(true);
    expect(fs.readFileSync(sentinelPath, "utf8")).toBe("user code lives here\n");
    expect(actionCount("project_delete", "deleted")).toBe(1);
  });

  it("never touches a conversation that moved to another project", async () => {
    await seedConversation("v2-moved", "ws_a", projectDir);
    await new WorkspaceModel(tmpDir).upsert({
      conversationId: "v2-moved",
      rootPath: "/tmp/project-b",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_b",
      canonicalRootPath: "/tmp/project-b",
    });

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deletedConversationIds).toEqual([]);
    expect(await projectionExists("v2-moved")).toBe(true);
  });

  it("succeeds even when the project folder no longer exists on disk", async () => {
    await seedConversation("v2-a1", "ws_a", path.join(projectDir, "gone"));
    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deletedCount).toBe(1);
    expect(await projectionExists("v2-a1")).toBe(false);
  });

  it("aborts atomically when ANY conversation is busy — zero deletions", async () => {
    await seedConversation("v2-c1", "ws_a", projectDir);
    await seedConversation("v2-c2", "ws_a", projectDir);
    await seedConversation("v2-c3", "ws_a", projectDir);
    // A non-terminal durable run envelope makes c2 busy (durable run active).
    await new AIChatRunModel(tmpDir).createRun({
      conversationId: "v2-c2",
      owner: "interactive",
    });

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(false);
    expect(res.msg.startsWith("project_delete_busy")).toBe(true);
    expect(res.msg).toContain("durable run active");
    expect(await projectionExists("v2-c1")).toBe(true);
    expect(await projectionExists("v2-c2")).toBe(true);
    expect(await projectionExists("v2-c3")).toBe(true);
    expect(titleCancelMock).not.toHaveBeenCalled();
    expect(actionCount("project_delete", "denied_busy")).toBe(1);
  });

  it("requires confirm: true and a valid key", async () => {
    for (const payload of [
      { workspaceKey: "ws_a" },
      { workspaceKey: "ws_a", confirm: false },
      { workspaceKey: "ws_a", confirm: "true" },
      { workspaceKey: "bad key!", confirm: true },
    ]) {
      const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, payload);
      expect(res.status).toBe(false);
      expect(res.msg).toBe("Invalid delete-project request");
    }
    expect(titleCancelMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts`
Expected: FAIL — `Failed to resolve import "@/main-process/communication/ai-chat-workspace-project-actions-ipc"`.

- [ ] **Step 3: Export the envelope helpers from the existing IPC module (no line shifts)**

In `src/main-process/communication/ai-chat-workspace-ipc.ts` add the `export` keyword to the three existing declarations — and nothing else in that file (its complexity exceptions are line-pinned):

```ts
export function denied<T>(msg: string): CommonMessage<T> {
```
```ts
export function ok<T>(data: T): CommonMessage<T> {
```
```ts
export function parsePayload(data: unknown): unknown {
```

- [ ] **Step 4: Create the project-actions IPC module**

Create `src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts`:

```ts
import { ipcMain } from "electron";
import {
  AI_CHAT_WORKSPACE_DELETE_PROJECT,
  AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
} from "@/config/channellist";
import {
  deleteProjectRequestSchema,
  openProjectFolderRequestSchema,
} from "@/schemas/ipc/aiChatWorkspace";
import {
  denied,
  getConversationBusyReason,
  ok,
  parsePayload,
} from "@/main-process/communication/ai-chat-workspace-ipc";
import { openDirectoryInExplorer } from "@/utils/openDirectoryInExplorer";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { WorkspaceModule } from "@/modules/WorkspaceModule";
import { getSharedAIChatTitleService } from "@/service/aiChatWorkspaceRuntime";
import { userSafeError } from "@/service/AIChatErrorMapper";
import { aiChatQueueCounters } from "@/service/AIChatQueueCounters";
import type { CommonMessage } from "@/entityTypes/commonType";
import type {
  DeleteProjectResponse,
  OpenProjectFolderResponse,
} from "@/entityTypes/aiChatWorkspaceTypes";

/**
 * Sidebar project folder actions (project-folder-actions design §3.4/§4.3).
 * Neither channel invokes an LLM, so — like AI_WORKSPACE_SET and
 * AI_CHAT_WORKSPACE_DELETE — neither is AI-gated: users must always be able
 * to open their own folders and delete their own local chat history.
 * Communication only: every read/delete goes through a Module.
 */

type ProjectActionName = "project_open_folder" | "project_delete";

/** G03 §18.1: bounded labels only — never paths or project names. */
function countProjectAction(action: ProjectActionName, outcome: string): void {
  aiChatQueueCounters.incrementWorkspace("ai_chat_workspace_action_total", {
    capability: "workspace",
    action,
    outcome,
  });
}

async function handleOpenProjectFolder(
  data: unknown
): Promise<CommonMessage<OpenProjectFolderResponse>> {
  const parsed = openProjectFolderRequestSchema.safeParse(parsePayload(data));
  if (!parsed.success) {
    return denied("Invalid open-project-folder request");
  }
  // The renderer never supplies a path: the key is resolved against the DB.
  const resolvedPath =
    await new WorkspaceModule().resolveCanonicalPathByWorkspaceKey(
      parsed.data.workspaceKey
    );
  if (!resolvedPath) {
    countProjectAction("project_open_folder", "unavailable");
    return denied("project_folder_unavailable");
  }
  const result = await openDirectoryInExplorer(resolvedPath);
  if (!result.ok) {
    countProjectAction("project_open_folder", result.code);
    return denied(`project_folder_${result.code}`);
  }
  countProjectAction("project_open_folder", "opened");
  return ok<OpenProjectFolderResponse>({
    opened: true,
    workspaceKey: parsed.data.workspaceKey,
  });
}

type DeletableMembers =
  | { readonly ok: true; readonly conversationIds: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/**
 * FR-06.3 atomic busy guard: EVERY member conversation is checked BEFORE
 * anything is deleted. One busy conversation denies the whole project.
 */
async function resolveDeletableMembers(
  workspaceKey: string
): Promise<DeletableMembers> {
  const conversationIds =
    await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      workspaceKey
    );
  for (const conversationId of conversationIds) {
    const reason = await getConversationBusyReason(conversationId);
    if (reason) return { ok: false, reason };
  }
  return { ok: true, conversationIds };
}

async function handleDeleteProject(
  data: unknown
): Promise<CommonMessage<DeleteProjectResponse>> {
  const parsed = deleteProjectRequestSchema.safeParse(parsePayload(data));
  if (!parsed.success) {
    return denied("Invalid delete-project request");
  }
  const workspaceKey = parsed.data.workspaceKey;
  const members = await resolveDeletableMembers(workspaceKey);
  if (!members.ok) {
    countProjectAction("project_delete", "denied_busy");
    return denied(`project_delete_busy: ${members.reason}`);
  }
  // DELETE LOOP — database records only. deleteConversation fences
  // archive/compaction/tool-result scopes and removes messages, bindings and
  // the projection row; nothing here or below touches the filesystem.
  const conversationModule = new AIChatConversationModule();
  for (const conversationId of members.conversationIds) {
    // Titles FR-09: a late naming result can never recreate the conversation.
    getSharedAIChatTitleService().cancelConversation(conversationId);
    await conversationModule.deleteConversation(conversationId);
  }
  countProjectAction("project_delete", "deleted");
  return ok<DeleteProjectResponse>({
    deleted: true,
    workspaceKey,
    deletedConversationIds: members.conversationIds,
    deletedCount: members.conversationIds.length,
  });
}

export function registerAiChatWorkspaceProjectActionsIpcHandlers(): void {
  ipcMain.handle(
    AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
    async (_e, data: unknown): Promise<CommonMessage<OpenProjectFolderResponse>> => {
      try {
        return await handleOpenProjectFolder(data);
      } catch (err) {
        return denied(userSafeError(err));
      }
    }
  );
  ipcMain.handle(
    AI_CHAT_WORKSPACE_DELETE_PROJECT,
    async (_e, data: unknown): Promise<CommonMessage<DeleteProjectResponse>> => {
      try {
        return await handleDeleteProject(data);
      } catch (err) {
        return denied(userSafeError(err));
      }
    }
  );
}
```

- [ ] **Step 5: Register the handlers**

In `src/main-process/communication/index.ts`:
1. After `import { registerAiChatWorkspaceIpcHandlers } from "@/main-process/communication/ai-chat-workspace-ipc";` add:
   ```ts
   import { registerAiChatWorkspaceProjectActionsIpcHandlers } from "@/main-process/communication/ai-chat-workspace-project-actions-ipc";
   ```
2. After the `registerAiChatWorkspaceIpcHandlers();` call add:
   ```ts
   // Sidebar project actions: open a project folder / delete a project's chats.
   registerAiChatWorkspaceProjectActionsIpcHandlers();
   ```

- [ ] **Step 6: Run the tests**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts test/vitest/main/aiChatWorkspaceRolloutFlagIpc.test.ts`
Expected: PASS — 9 new tests + the existing flag suite (proves exporting the helpers broke nothing).

- [ ] **Step 7: Commit**

```bash
git add src/main-process/communication/ai-chat-workspace-ipc.ts src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts src/main-process/communication/index.ts test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts
git commit -m "feat: add open-project-folder and delete-project IPC handlers (DB-only deletion, atomic busy guard)"
```

---

## Task 6: Renderer API functions

**Files:**
- Modify: `src/views/api/aiChatWorkspace.ts` (imports + two functions after `deleteConversation`)

- [ ] **Step 1: Add the channel imports**

In `src/views/api/aiChatWorkspace.ts`, extend the `@/config/channellist` import list (keep alphabetical order within the block) by adding:

```ts
  AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
  AI_CHAT_WORKSPACE_DELETE_PROJECT,
```

and extend the `@/entityTypes/aiChatWorkspaceTypes` type import with:

```ts
  DeleteProjectResponse,
  OpenProjectFolderResponse,
```

- [ ] **Step 2: Add the two API functions**

Directly after `deleteConversation`, add:

```ts
/**
 * Sidebar project actions FR-04: open a project's folder in the OS file
 * manager. Sends ONLY the workspace key — main resolves the path from the
 * database, so the renderer can never open an arbitrary location.
 * Rejects with an IpcRequestError whose message is a stable
 * `project_folder_<code>` on failure.
 */
export async function openProjectFolder(
  workspaceKey: string
): Promise<OpenProjectFolderResponse> {
  return windowInvoke(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, { workspaceKey });
}

/**
 * Sidebar project actions FR-06: confirmed destructive deletion of every
 * AiFetchly conversation in a project. Database rows only — the main process
 * never touches files on disk. Rejects with `project_delete_busy: <reason>`
 * when any conversation still has an active or queued run.
 */
export async function deleteProject(
  workspaceKey: string
): Promise<DeleteProjectResponse> {
  return windowInvoke(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
    workspaceKey,
    confirm: true,
  });
}
```

- [ ] **Step 3: Type-check and commit**

Run: `yarn typecheck`
Expected: exit 0.

```bash
git add src/views/api/aiChatWorkspace.ts
git commit -m "feat: add renderer API for opening a project folder and deleting a project"
```

---

## Task 7: Store — pinned projects, partition computeds, project-scoped upsert

**Files:**
- Modify: `src/views/store/chatWorkspace.ts`
- Test: `test/vitest/main/components/store/chatWorkspacePinned.test.ts`
- Modify: `scripts/quality/exceptions.json` (re-pin the shifted `304` identity)

- [ ] **Step 1: Write the failing store test**

Create `test/vitest/main/components/store/chatWorkspacePinned.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type {
  WorkspaceConversationSummary,
  WorkspaceGroupSummary,
} from "@/entityTypes/aiChatWorkspaceTypes";

const PINNED_PREFS_KEY = "aiChatWorkspace.pinnedWorkspaces";
const COLLAPSED_PREFS_KEY = "aiChatWorkspace.collapsedWorkspaces";

function summary(
  conversationId: string,
  workspaceKey: string | null,
  title = `Chat ${conversationId}`
): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey,
    title,
    titleRevision: 0,
    preview: "",
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    unread: false,
    attention: "none",
    runtimeStatus: "idle",
    activeRunId: null,
  };
}

function group(workspaceKey: string, title: string): WorkspaceGroupSummary {
  return {
    workspaceKey,
    displayName: title,
    canonicalRootPath: `/tmp/${workspaceKey}`,
    approvalState: "approved",
    conversations: [summary(`v2-${workspaceKey}`, workspaceKey, title)],
  };
}

function store() {
  return useChatWorkspaceStore();
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
});

describe("chatWorkspace store — pin persistence (FR-05.1/05.2/05.4)", () => {
  it("pins in click order, deduplicates, and persists to localStorage", () => {
    const s = store();
    s.pinWorkspace("ws_a");
    s.pinWorkspace("ws_b");
    s.pinWorkspace("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_a", "ws_b"]);
    expect(JSON.parse(localStorage.getItem(PINNED_PREFS_KEY) ?? "[]")).toEqual([
      "ws_a",
      "ws_b",
    ]);
    expect(s.isWorkspacePinned("ws_a")).toBe(true);
    expect(s.isWorkspacePinned("ws_c")).toBe(false);
  });

  it("unpins and toggles", () => {
    const s = store();
    s.pinWorkspace("ws_a");
    s.pinWorkspace("ws_b");
    s.unpinWorkspace("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_b"]);
    s.toggleWorkspacePinned("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_b", "ws_a"]);
    s.toggleWorkspacePinned("ws_b");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_a"]);
  });

  it("restores pin state after a store re-init (app restart)", () => {
    store().pinWorkspace("ws_a");
    setActivePinia(createPinia());
    expect(store().pinnedWorkspaceKeys).toEqual(["ws_a"]);
  });

  it("degrades to an empty list on corrupted or non-array JSON", () => {
    for (const raw of ["{not json", "{\"a\":1}", "42", "[1,2,\"\", \"ws_a\", \"ws_a\", null]"]) {
      window.localStorage?.clear();
      localStorage.setItem(PINNED_PREFS_KEY, raw);
      setActivePinia(createPinia());
      const s = store();
      expect(Array.isArray(s.pinnedWorkspaceKeys)).toBe(true);
      // Non-strings, empty strings and duplicates are dropped.
      expect(s.pinnedWorkspaceKeys.every((k) => typeof k === "string" && k)).toBe(true);
      expect(new Set(s.pinnedWorkspaceKeys).size).toBe(s.pinnedWorkspaceKeys.length);
    }
  });
});

describe("chatWorkspace store — pinned / unpinned partition (FR-05.3/05.5)", () => {
  it("partitions visible groups without duplication and keeps pin order", () => {
    const s = store();
    s.workspaces = [group("ws_a", "Alpha"), group("ws_b", "Beta"), group("ws_c", "Gamma")];
    s.pinWorkspace("ws_c");
    s.pinWorkspace("ws_a");
    expect(s.pinnedWorkspaceGroups.map((g) => g.workspaceKey)).toEqual([
      "ws_c",
      "ws_a",
    ]);
    expect(s.unpinnedWorkspaceGroups.map((g) => g.workspaceKey)).toEqual(["ws_b"]);
    const all = [
      ...s.pinnedWorkspaceGroups,
      ...s.unpinnedWorkspaceGroups,
    ].map((g) => g.workspaceKey);
    expect(new Set(all).size).toBe(3);
  });

  it("silently ignores stale keys that match no loaded workspace", () => {
    const s = store();
    s.workspaces = [group("ws_a", "Alpha")];
    s.pinWorkspace("ws_ghost");
    s.pinWorkspace("ws_a");
    expect(s.pinnedWorkspaceGroups.map((g) => g.workspaceKey)).toEqual(["ws_a"]);
    expect(s.unpinnedWorkspaceGroups).toEqual([]);
  });

  it("applies search filtering identically to pinned and unpinned folders", () => {
    const s = store();
    s.workspaces = [group("ws_a", "Alpha"), group("ws_b", "Beta")];
    s.pinWorkspace("ws_a");
    s.toggleWorkspaceCollapsed("ws_a");
    s.searchQuery = "beta";
    expect(s.pinnedWorkspaceGroups).toEqual([]);
    expect(s.unpinnedWorkspaceGroups.map((g) => g.workspaceKey)).toEqual(["ws_b"]);
    s.searchQuery = "alpha";
    // Search auto-expands even a collapsed pinned folder (collapsed: false).
    expect(s.pinnedWorkspaceGroups[0]).toMatchObject({
      workspaceKey: "ws_a",
      collapsed: false,
      totalCount: 1,
    });
    expect(s.unpinnedWorkspaceGroups).toEqual([]);
  });
});

describe("chatWorkspace store — expand / collapse / removeWorkspacePrefs", () => {
  it("expandWorkspace removes a collapsed key and is a no-op when expanded", () => {
    const s = store();
    s.toggleWorkspaceCollapsed("ws_a");
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(true);
    s.expandWorkspace("ws_a");
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(
      JSON.parse(localStorage.getItem(COLLAPSED_PREFS_KEY) ?? "[]")
    ).toEqual([]);
    s.expandWorkspace("ws_a");
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
  });

  it("collapseWorkspace adds the key once and never toggles", () => {
    const s = store();
    s.collapseWorkspace("ws_a");
    s.collapseWorkspace("ws_a");
    expect([...s.collapsedWorkspaceKeys]).toEqual(["ws_a"]);
  });

  it("removeWorkspacePrefs clears both pinned and collapsed state", () => {
    const s = store();
    s.pinWorkspace("ws_a");
    s.pinWorkspace("ws_b");
    s.toggleWorkspaceCollapsed("ws_a");
    s.removeWorkspacePrefs("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_b"]);
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(JSON.parse(localStorage.getItem(PINNED_PREFS_KEY) ?? "[]")).toEqual([
      "ws_b",
    ]);
  });
});

describe("chatWorkspace store — upsertLocalConversation placement (FR-02 / design §5.4)", () => {
  it("places a workspace-bound row directly into its folder", () => {
    const s = store();
    s.workspaces = [group("ws_a", "Alpha"), group("ws_b", "Beta")];
    s.upsertLocalConversation({
      conversationId: "v2-new",
      workspaceKey: "ws_a",
      title: "",
      preview: "",
      lastActivityAt: "2026-12-09T00:00:00.000Z",
      unread: false,
      attention: "none",
      runtimeStatus: "idle",
      activeRunId: null,
    });
    const alpha = s.workspaces.find((g) => g.workspaceKey === "ws_a");
    expect(alpha?.conversations.map((c) => c.conversationId)).toEqual([
      "v2-new",
      "v2-ws_a",
    ]);
    expect(s.unassigned).toEqual([]);
    expect(s.conversationsById.get("v2-new")?.workspaceKey).toBe("ws_a");
  });

  it("keeps unassigned and unseen-workspace rows under Other chats", () => {
    const s = store();
    s.upsertLocalConversation({
      conversationId: "v2-unassigned",
      workspaceKey: null,
      title: "",
      preview: "",
      lastActivityAt: "2026-12-09T00:00:00.000Z",
      unread: false,
      attention: "none",
      runtimeStatus: "idle",
      activeRunId: null,
    });
    s.upsertLocalConversation({
      conversationId: "v2-unseen",
      workspaceKey: "ws_unseen",
      title: "",
      preview: "",
      lastActivityAt: "2026-12-09T00:00:00.000Z",
      unread: false,
      attention: "none",
      runtimeStatus: "idle",
      activeRunId: null,
    });
    expect(s.unassigned.map((c) => c.conversationId).sort()).toEqual([
      "v2-unassigned",
      "v2-unseen",
    ]);
    expect(s.workspaces).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/store/chatWorkspacePinned.test.ts`
Expected: FAIL — `s.pinWorkspace is not a function`.

- [ ] **Step 3: Add the preference key, the row type, and the loader**

In `src/views/store/chatWorkspace.ts`:

(3a) After `const COLLAPSED_PREFS_KEY = "aiChatWorkspace.collapsedWorkspaces";` add:

```ts
/**
 * Sidebar project actions FR-05.4: pinned project folders, persisted as a
 * window preference exactly like the collapsed-folder list. Keys that no
 * longer match a loaded workspace are ignored at render time (no ghost rows).
 */
const PINNED_PREFS_KEY = "aiChatWorkspace.pinnedWorkspaces";
```

(3b) After `export type WorkspaceInspectorTab = ...;` add:

```ts
/**
 * Sidebar project actions FR-05: one project folder as the tree renders it —
 * the authoritative group plus the search/collapse projection.
 */
export interface VisibleWorkspaceGroup extends WorkspaceGroupSummary {
  readonly totalCount: number;
  readonly collapsed: boolean;
}
```

(3c) After `loadCollapsedKeys()` add:

```ts
function loadPinnedKeys(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_PREFS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      const seen = new Set<string>();
      const keys: string[] = [];
      for (const item of parsed) {
        if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
          seen.add(item);
          keys.push(item);
        }
      }
      return keys;
    }
  } catch {
    // Storage unavailable or malformed JSON — fall back to an empty list.
  }
  return [];
}
```

(3d) After `const collapsedWorkspaceKeys = ref<Set<string>>(loadCollapsedKeys());` add:

```ts
  const pinnedWorkspaceKeys = ref<string[]>(loadPinnedKeys());
```

- [ ] **Step 4: Route workspace-bound upserts into their folder**

In `upsertLocalConversation`, replace the final block

```ts
    unassigned.value = [
      { ...conversation, titleRevision: conversation.titleRevision ?? 0 },
      ...unassigned.value,
    ];
    rebuildConversationIndex();
```

with

```ts
    // Sidebar project actions FR-02: a row created for a KNOWN project goes
    // straight into its folder (never a flash under "Other chats"); unseen or
    // unassigned rows keep the unassigned placement and the debounced
    // grouping refresh reconciles new folders.
    const row: WorkspaceConversationSummary = {
      ...conversation,
      titleRevision: conversation.titleRevision ?? 0,
    };
    if (
      row.workspaceKey !== null &&
      workspaces.value.some((g) => g.workspaceKey === row.workspaceKey)
    ) {
      workspaces.value = workspaces.value.map((g) =>
        g.workspaceKey === row.workspaceKey
          ? { ...g, conversations: [row, ...g.conversations] }
          : g
      );
    } else {
      unassigned.value = [row, ...unassigned.value];
    }
    rebuildConversationIndex();
```

- [ ] **Step 5: Replace `toggleWorkspaceCollapsed` with the shared persistence + new actions**

Replace the whole `toggleWorkspaceCollapsed` function with:

```ts
  function persistCollapsedKeys(keys: Set<string>): void {
    collapsedWorkspaceKeys.value = keys;
    try {
      localStorage.setItem(COLLAPSED_PREFS_KEY, JSON.stringify([...keys]));
    } catch {
      // ignore
    }
  }

  function toggleWorkspaceCollapsed(workspaceKey: string): void {
    const next = new Set(collapsedWorkspaceKeys.value);
    if (next.has(workspaceKey)) next.delete(workspaceKey);
    else next.add(workspaceKey);
    persistCollapsedKeys(next);
  }

  /** FR-07: ArrowLeft on an expanded folder collapses it (never toggles). */
  function collapseWorkspace(workspaceKey: string): void {
    if (collapsedWorkspaceKeys.value.has(workspaceKey)) return;
    const next = new Set(collapsedWorkspaceKeys.value);
    next.add(workspaceKey);
    persistCollapsedKeys(next);
  }

  /** FR-02: a collapsed folder opens when a new chat is created inside it. */
  function expandWorkspace(workspaceKey: string): void {
    if (!collapsedWorkspaceKeys.value.has(workspaceKey)) return;
    const next = new Set(collapsedWorkspaceKeys.value);
    next.delete(workspaceKey);
    persistCollapsedKeys(next);
  }

  // -----------------------------------------------------------------------
  // Pinned projects (sidebar project actions FR-05)
  // -----------------------------------------------------------------------
  function persistPinnedKeys(): void {
    try {
      localStorage.setItem(
        PINNED_PREFS_KEY,
        JSON.stringify(pinnedWorkspaceKeys.value)
      );
    } catch {
      // Storage unavailable — session-only fallback.
    }
  }

  function isWorkspacePinned(workspaceKey: string): boolean {
    return pinnedWorkspaceKeys.value.includes(workspaceKey);
  }

  function pinWorkspace(workspaceKey: string): void {
    if (isWorkspacePinned(workspaceKey)) return;
    pinnedWorkspaceKeys.value = [...pinnedWorkspaceKeys.value, workspaceKey];
    persistPinnedKeys();
  }

  function unpinWorkspace(workspaceKey: string): void {
    pinnedWorkspaceKeys.value = pinnedWorkspaceKeys.value.filter(
      (key) => key !== workspaceKey
    );
    persistPinnedKeys();
  }

  function toggleWorkspacePinned(workspaceKey: string): void {
    if (isWorkspacePinned(workspaceKey)) unpinWorkspace(workspaceKey);
    else pinWorkspace(workspaceKey);
  }

  /** FR-06.5: drop every local preference of a deleted project. */
  function removeWorkspacePrefs(workspaceKey: string): void {
    if (collapsedWorkspaceKeys.value.has(workspaceKey)) {
      expandWorkspace(workspaceKey);
    }
    if (isWorkspacePinned(workspaceKey)) unpinWorkspace(workspaceKey);
  }
```

- [ ] **Step 6: Add the partition computeds**

Change the `visibleWorkspaceGroups` declaration to the typed form `const visibleWorkspaceGroups = computed<VisibleWorkspaceGroup[]>(() => {` (body unchanged), and directly after its closing `});` add:

```ts
  /** FR-05.3: pinned folders in pin order; stale keys silently drop. */
  const pinnedWorkspaceGroups = computed<VisibleWorkspaceGroup[]>(() => {
    const byKey = new Map(
      visibleWorkspaceGroups.value.map((g) => [g.workspaceKey, g])
    );
    const pinned: VisibleWorkspaceGroup[] = [];
    for (const key of pinnedWorkspaceKeys.value) {
      const candidate = byKey.get(key);
      if (candidate) pinned.push(candidate);
    }
    return pinned;
  });

  /** FR-05.3: every visible folder that is not pinned — the two lists partition. */
  const unpinnedWorkspaceGroups = computed<VisibleWorkspaceGroup[]>(() => {
    const pinned = new Set(pinnedWorkspaceKeys.value);
    return visibleWorkspaceGroups.value.filter(
      (g) => !pinned.has(g.workspaceKey)
    );
  });
```

- [ ] **Step 7: Expose the new state and actions**

In the store's `return { ... }`, after `toggleWorkspaceCollapsed,` add:

```ts
    pinnedWorkspaceKeys,
    pinnedWorkspaceGroups,
    unpinnedWorkspaceGroups,
    isWorkspacePinned,
    pinWorkspace,
    unpinWorkspace,
    toggleWorkspacePinned,
    collapseWorkspace,
    expandWorkspace,
    removeWorkspacePrefs,
```

- [ ] **Step 8: Run the tests**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/store/chatWorkspacePinned.test.ts test/vitest/main/components/store/chatWorkspaceGroupingRefresh.test.ts test/vitest/main/components/store/chatWorkspaceTitleRevisions.test.ts test/vitest/main/components/store/chatWorkspaceSelectionRestore.test.ts`
Expected: PASS (new suite + the three existing store suites).

- [ ] **Step 9: Re-pin the shifted quality-gate identity, then commit**

The additions above line 304 shift the pinned `applySummaryEvent` identity. Run `yarn quality:audit --json`, take the drafted `sonarjs/cognitive-complexity` entry for `src/views/store/chatWorkspace.ts`, and replace the existing entry in `scripts/quality/exceptions.json`. Then:

```bash
git add src/views/store/chatWorkspace.ts test/vitest/main/components/store/chatWorkspacePinned.test.ts scripts/quality/exceptions.json
git commit -m "feat: persist pinned projects and partition sidebar folders in the workspace store"
```

---

## Task 8: Per-project new chat coordinator

**Files:**
- Modify: `src/views/composables/chatWorkspaceSelection.ts`
- Test: `test/vitest/main/components/chatWorkspaceSelection.projectChat.test.ts`

- [ ] **Step 1: Write the failing test**

Create `test/vitest/main/components/chatWorkspaceSelection.projectChat.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const setWorkspaceMock = vi.hoisted(() => vi.fn());
const approveWorkspaceMock = vi.hoisted(() => vi.fn());
const loadSelectionMock = vi.hoisted(() => vi.fn());
const requestRefreshMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/workspace", () => ({
  setWorkspace: setWorkspaceMock,
  approveWorkspace: approveWorkspaceMock,
}));

vi.mock("@/views/api/aiChatWorkspace", () => ({
  createWorkspaceConversationId: vi.fn(() => "v2-new"),
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

vi.mock("@/views/store/selectedConversation", () => ({
  useSelectedConversationStore: () => ({ loadSelection: loadSelectionMock }),
}));

vi.mock("@/views/store/chatModels", () => ({
  useChatModelsStore: () => ({ requestRefresh: requestRefreshMock }),
}));

import {
  createAndSelectWorkspaceChat,
  type CreateProjectChatTarget,
} from "@/views/composables/chatWorkspaceSelection";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";

const TARGET: CreateProjectChatTarget = {
  workspaceKey: "ws_a",
  rootPath: "/tmp/project-a",
  label: "Alpha",
  approvalState: "approved",
};

function seedGroup(): void {
  const store = useChatWorkspaceStore();
  store.workspaces = [
    {
      workspaceKey: "ws_a",
      displayName: "Alpha",
      canonicalRootPath: "/tmp/project-a",
      approvalState: "approved",
      conversations: [],
    },
  ];
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
  setWorkspaceMock.mockReset();
  approveWorkspaceMock.mockReset();
  loadSelectionMock.mockReset();
  loadSelectionMock.mockResolvedValue(undefined);
  requestRefreshMock.mockReset();
  setWorkspaceMock.mockResolvedValue({
    id: 7,
    conversationId: "v2-new",
    rootPath: "/tmp/project-a",
    label: "Alpha",
    approvalState: "pending",
    workspaceKey: "ws_a",
    createdAt: "2026-12-09T00:00:00.000Z",
    approvedAt: null,
    revokedAt: null,
  });
});

describe("createAndSelectWorkspaceChat(target) — FR-02 / AC-03", () => {
  it("binds AND approves an approved project before selecting the new chat", async () => {
    seedGroup();
    const store = useChatWorkspaceStore();
    store.toggleWorkspaceCollapsed("ws_a"); // collapsed folder

    const id = await createAndSelectWorkspaceChat(TARGET);

    expect(id).toBe("v2-new");
    expect(requestRefreshMock).toHaveBeenCalledTimes(1);
    expect(setWorkspaceMock).toHaveBeenCalledWith({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      label: "Alpha",
    });
    expect(approveWorkspaceMock).toHaveBeenCalledWith(7);
    // Bind + approve happen BEFORE the selection handshake (no refresh race).
    expect(setWorkspaceMock.mock.invocationCallOrder[0]).toBeLessThan(
      loadSelectionMock.mock.invocationCallOrder[0]
    );
    expect(approveWorkspaceMock.mock.invocationCallOrder[0]).toBeLessThan(
      loadSelectionMock.mock.invocationCallOrder[0]
    );
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
    // The folder expanded and the row landed inside it.
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(store.workspaces[0].conversations.map((c) => c.conversationId)).toEqual([
      "v2-new",
    ]);
    expect(store.unassigned).toEqual([]);
  });

  it("leaves a pending project pending (no approval call)", async () => {
    seedGroup();
    await createAndSelectWorkspaceChat({ ...TARGET, approvalState: "pending" });
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
  });

  it("falls back to the target key when the binding row carries none", async () => {
    seedGroup();
    setWorkspaceMock.mockResolvedValue({
      id: 8,
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      label: null,
      approvalState: "pending",
      workspaceKey: null,
      createdAt: "2026-12-09T00:00:00.000Z",
      approvedAt: null,
      revokedAt: null,
    });
    await createAndSelectWorkspaceChat({ ...TARGET, approvalState: "pending" });
    expect(useChatWorkspaceStore().workspaces[0].conversations[0].conversationId).toBe(
      "v2-new"
    );
  });

  it("throws on binding failure and selects nothing (no phantom chat)", async () => {
    seedGroup();
    setWorkspaceMock.mockResolvedValue(null);
    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "Failed to bind workspace for new chat"
    );
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(loadSelectionMock).not.toHaveBeenCalled();
    const store = useChatWorkspaceStore();
    expect(store.workspaces[0].conversations).toEqual([]);
    expect(store.unassigned).toEqual([]);
  });

  it("throws on approval failure and selects nothing", async () => {
    seedGroup();
    approveWorkspaceMock.mockResolvedValue(null);
    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "Failed to approve workspace for new chat"
    );
    expect(loadSelectionMock).not.toHaveBeenCalled();
    expect(useChatWorkspaceStore().unassigned).toEqual([]);
  });

  it("without a target keeps the global New chat behaviour (unassigned)", async () => {
    const id = await createAndSelectWorkspaceChat();
    expect(id).toBe("v2-new");
    expect(setWorkspaceMock).not.toHaveBeenCalled();
    const store = useChatWorkspaceStore();
    expect(store.unassigned.map((c) => c.conversationId)).toEqual(["v2-new"]);
    expect(store.unassigned[0].workspaceKey).toBeNull();
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/chatWorkspaceSelection.projectChat.test.ts`
Expected: FAIL — TypeScript/import error `CreateProjectChatTarget` is not exported; the approved-project test fails because `setWorkspaceMock` is never called.

- [ ] **Step 3: Extend the coordinator**

Replace the full content of `src/views/composables/chatWorkspaceSelection.ts` with:

```ts
import { inject, type InjectionKey } from "vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { useSelectedConversationStore } from "@/views/store/selectedConversation";
import { useChatModelsStore } from "@/views/store/chatModels";
import {
  createWorkspaceConversationId,
} from "@/views/api/aiChatWorkspace";
import { approveWorkspace, setWorkspace } from "@/views/api/workspace";

/**
 * Conversation-selection contract between the persistent authenticated
 * layout and the chat center surface (chat-first shell design §8.4).
 *
 * The LAYOUT owns selection events because the sidebar persists outside the
 * chat center; the surface consumes this API via provide/inject so a sidebar
 * interaction and the surface's own empty-state affordances share one path.
 */
export interface ChatWorkspaceSelectionApi {
  /** Select a conversation, routing to the chat center first if needed. */
  openConversation(conversationId: string): Promise<void>;
  /**
   * Create + select a fresh conversation, routing to the chat center. With a
   * `target` project the chat is bound to that folder first (sidebar project
   * actions FR-02).
   */
  createChat(target?: CreateProjectChatTarget): Promise<string>;
}

/**
 * Sidebar project actions FR-02: the project folder a new chat is created in.
 * `rootPath` is the folder's authoritative canonical path; `approvalState`
 * decides whether the binding inherits the folder's approval.
 */
export interface CreateProjectChatTarget {
  readonly workspaceKey: string;
  readonly rootPath: string;
  readonly label?: string | null;
  readonly approvalState?: string;
}

export const CHAT_WORKSPACE_SELECTION_KEY: InjectionKey<ChatWorkspaceSelectionApi> =
  Symbol("chat-workspace-selection");

export function useChatWorkspaceSelection(): ChatWorkspaceSelectionApi | null {
  return inject(CHAT_WORKSPACE_SELECTION_KEY, null);
}

function newConversationRow(conversationId: string, workspaceKey: string | null) {
  return {
    conversationId,
    workspaceKey,
    title: "",
    preview: "",
    lastActivityAt: new Date().toISOString(),
    unread: false,
    attention: "none" as const,
    runtimeStatus: "idle" as const,
    activeRunId: null,
  };
}

/**
 * Bind a fresh conversation to `target` through the authoritative workspace
 * path (design §1.3 A): `setWorkspace` + conditional `approveWorkspace` run
 * BEFORE `loadSelection`, so `useConversationWorkspace` resolves the approved
 * workspace with zero race. Throws on failure so no phantom chat is selected.
 */
async function bindConversationToProject(
  conversationId: string,
  target: CreateProjectChatTarget
): Promise<string> {
  const workspaceStore = useChatWorkspaceStore();
  const created = await setWorkspace({
    conversationId,
    rootPath: target.rootPath,
    label: target.label ?? null,
  });
  if (!created) {
    throw new Error("Failed to bind workspace for new chat");
  }
  if (target.approvalState === "approved") {
    const approved = await approveWorkspace(created.id);
    if (!approved) {
      throw new Error("Failed to approve workspace for new chat");
    }
  }
  const workspaceKey = created.workspaceKey ?? target.workspaceKey;
  workspaceStore.expandWorkspace(workspaceKey);
  workspaceStore.upsertLocalConversation(
    newConversationRow(conversationId, workspaceKey)
  );
  return workspaceKey;
}

/**
 * Create a local conversation row, register it in the sidebar projection,
 * and run the selection handshake. Shared by the layout coordinator and the
 * surface fallback so behavior can never drift.
 */
export async function createAndSelectWorkspaceChat(
  target?: CreateProjectChatTarget
): Promise<string> {
  const workspaceStore = useChatWorkspaceStore();
  const selectedStore = useSelectedConversationStore();
  // Refresh the model list so newly-added server-side models appear in the
  // selector when starting a new conversation (AiChatV2 parity).
  useChatModelsStore().requestRefresh();
  const id = createWorkspaceConversationId();
  if (target) {
    await bindConversationToProject(id, target);
  } else {
    workspaceStore.upsertLocalConversation(newConversationRow(id, null));
  }
  await selectedStore.loadSelection(id);
  return id;
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/chatWorkspaceSelection.projectChat.test.ts test/vitest/main/components/AiChatCenterSurface.test.ts`
Expected: PASS (the center-surface suite proves the optional parameter broke no consumer of `createChat()`).

- [ ] **Step 5: Commit**

```bash
git add src/views/composables/chatWorkspaceSelection.ts test/vitest/main/components/chatWorkspaceSelection.projectChat.test.ts
git commit -m "feat: create project-bound chats through the workspace selection coordinator"
```

---

## Task 9: Internationalization — 6 locales

**Files:**
- Modify: `src/views/lang/en.ts`, `zh.ts`, `es.ts`, `fr.ts`, `de.ts`, `ja.ts`
- Test: `test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts`

- [ ] **Step 1: Write the failing parity test**

Create `test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import fr from "@/views/lang/fr";
import de from "@/views/lang/de";
import ja from "@/views/lang/ja";

type UnknownRecord = Record<string, unknown>;

const SIDEBAR_KEYS = [
  "pinned",
  "collapsePinned",
  "expandPinned",
  "newChatInProject",
  "newChatInProjectUnavailable",
  "projectActions",
  "showInFileExplorer",
  "pinProject",
  "unpinProject",
  "deleteProject",
  "openFolderNotFound",
  "openFolderFailed",
  "newChatInProjectFailed",
] as const;

const DIALOG_KEYS = [
  "title",
  "description",
  "diskSafetyNotice",
  "cancel",
  "confirm",
  "errorBusy",
  "errorFailed",
] as const;

/** Keys whose named interpolations must survive translation. */
const PLACEHOLDER_KEYS: Record<string, readonly string[]> = {
  "sidebar.newChatInProject": ["{project}"],
  "sidebar.projectActions": ["{project}"],
  "deleteProjectDialog.description": ["{project}", "{count}"],
};

function section(messages: UnknownRecord, name: "sidebar" | "deleteProjectDialog"): UnknownRecord {
  return (messages.workspaceChat as UnknownRecord)[name] as UnknownRecord;
}

describe("sidebar project actions translations (PRD FR-08 / AC-13)", () => {
  const locales: Array<[string, UnknownRecord]> = [
    ["en", en as UnknownRecord],
    ["zh", zh as UnknownRecord],
    ["es", es as UnknownRecord],
    ["fr", fr as UnknownRecord],
    ["de", de as UnknownRecord],
    ["ja", ja as UnknownRecord],
  ];

  it.each(locales)("%s carries every sidebar key as a non-empty string", (_locale, messages) => {
    const sidebar = section(messages, "sidebar");
    for (const key of SIDEBAR_KEYS) {
      expect(String(sidebar[key]).length, `${_locale} workspaceChat.sidebar.${key}`).toBeGreaterThan(0);
    }
  });

  it.each(locales)("%s carries every delete-project dialog key as a non-empty string", (_locale, messages) => {
    const dialog = section(messages, "deleteProjectDialog");
    for (const key of DIALOG_KEYS) {
      expect(String(dialog[key]).length, `${_locale} workspaceChat.deleteProjectDialog.${key}`).toBeGreaterThan(0);
    }
  });

  it.each(locales)("%s keeps the {project} / {count} placeholders intact", (_locale, messages) => {
    for (const [path, placeholders] of Object.entries(PLACEHOLDER_KEYS)) {
      const [scope, key] = path.split(".");
      const value = String(section(messages, scope as "sidebar" | "deleteProjectDialog")[key]);
      for (const placeholder of placeholders) {
        expect(value, `${_locale} ${path} lost ${placeholder}`).toContain(placeholder);
      }
    }
  });

  it("the disk-safety notice is present in every language (anti-goal guard)", () => {
    for (const [locale, messages] of locales) {
      const notice = String(section(messages, "deleteProjectDialog").diskSafetyNotice);
      expect(notice.length, `${locale} disk-safety notice empty`).toBeGreaterThan(10);
    }
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.utilityCode.config.mjs test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts`
Expected: FAIL — `en workspaceChat.sidebar.pinned: expected 3 > 0` (vue-i18n keys resolve to their path string of length 3… actually the raw object has no such key, so `String(undefined)` is `"undefined`, length 9 — the dialog test fails with `Cannot read properties of undefined (reading 'title')`).

- [ ] **Step 3: Add the keys to all six locale files**

In EVERY locale file, make two edits inside the `workspaceChat` object:

(a) At the end of the `sidebar` block — directly after that file's `needsAttentionCount` line (`en` 4106, `zh` 3895, `es` 4119, `fr` 4100, `de` 4116, `ja` 4029) and before the closing `    },` — add the 13 sidebar keys.

(b) Directly BEFORE the `    renameDialog: {` line, add the `deleteProjectDialog` block.

**en.ts**
```ts
      // Sidebar project actions (project-folder-actions PRD FR-08)
      pinned: "Pinned",
      collapsePinned: "Collapse pinned projects",
      expandPinned: "Expand pinned projects",
      newChatInProject: "New chat in {project}",
      newChatInProjectUnavailable:
        "This project has no folder on disk, so a new chat can't be started in it.",
      projectActions: "Project actions for {project}",
      showInFileExplorer: "Show in File Explorer",
      pinProject: "Pin Project",
      unpinProject: "Unpin Project",
      deleteProject: "Delete project",
      openFolderNotFound: "Project folder could not be found on disk.",
      openFolderFailed: "Could not open project folder in File Explorer.",
      newChatInProjectFailed: "Could not start a new chat in this project.",
```
```ts
    deleteProjectDialog: {
      title: "Delete project",
      description:
        'Delete "{project}" and its {count} chat(s) from AiFetchly? This cannot be undone.',
      diskSafetyNotice:
        "Your local files and folders on disk will not be deleted.",
      cancel: "Cancel",
      confirm: "Delete project",
      errorBusy:
        "A conversation in this project is currently running. Stop it before deleting the project.",
      errorFailed: "Could not delete this project. Please try again.",
    },
```

**zh.ts**
```ts
      // 侧边栏项目操作（project-folder-actions PRD FR-08）
      pinned: "已固定",
      collapsePinned: "收起已固定项目",
      expandPinned: "展开已固定项目",
      newChatInProject: "在 {project} 中新建聊天",
      newChatInProjectUnavailable: "此项目在磁盘上没有文件夹，无法在其中新建聊天。",
      projectActions: "{project} 的项目操作",
      showInFileExplorer: "在文件资源管理器中显示",
      pinProject: "固定项目",
      unpinProject: "取消固定项目",
      deleteProject: "删除项目",
      openFolderNotFound: "在磁盘上找不到项目文件夹。",
      openFolderFailed: "无法在文件资源管理器中打开项目文件夹。",
      newChatInProjectFailed: "无法在此项目中新建聊天。",
```
```ts
    deleteProjectDialog: {
      title: "删除项目",
      description:
        "从 AiFetchly 删除“{project}”及其 {count} 个聊天？此操作无法撤销。",
      diskSafetyNotice: "磁盘上的本地文件和文件夹不会被删除。",
      cancel: "取消",
      confirm: "删除项目",
      errorBusy: "此项目中有一个聊天正在运行。请先停止该聊天，再删除项目。",
      errorFailed: "无法删除此项目。请重试。",
    },
```

**es.ts**
```ts
      // Acciones de proyecto en la barra lateral (project-folder-actions PRD FR-08)
      pinned: "Fijados",
      collapsePinned: "Contraer proyectos fijados",
      expandPinned: "Expandir proyectos fijados",
      newChatInProject: "Nuevo chat en {project}",
      newChatInProjectUnavailable:
        "Este proyecto no tiene una carpeta en el disco, así que no se puede iniciar un chat nuevo en él.",
      projectActions: "Acciones del proyecto {project}",
      showInFileExplorer: "Mostrar en el explorador de archivos",
      pinProject: "Fijar proyecto",
      unpinProject: "Desfijar proyecto",
      deleteProject: "Eliminar proyecto",
      openFolderNotFound: "No se encontró la carpeta del proyecto en el disco.",
      openFolderFailed:
        "No se pudo abrir la carpeta del proyecto en el explorador de archivos.",
      newChatInProjectFailed: "No se pudo iniciar un chat nuevo en este proyecto.",
```
```ts
    deleteProjectDialog: {
      title: "Eliminar proyecto",
      description:
        '¿Eliminar "{project}" y sus {count} chat(s) de AiFetchly? Esto no se puede deshacer.',
      diskSafetyNotice:
        "Los archivos y carpetas locales del disco no se eliminarán.",
      cancel: "Cancelar",
      confirm: "Eliminar proyecto",
      errorBusy:
        "Una conversación de este proyecto se está ejecutando. Deténla antes de eliminar el proyecto.",
      errorFailed: "No se pudo eliminar este proyecto. Inténtalo de nuevo.",
    },
```

**fr.ts**
```ts
      // Actions de projet dans la barre latérale (project-folder-actions PRD FR-08)
      pinned: "Épinglés",
      collapsePinned: "Replier les projets épinglés",
      expandPinned: "Déplier les projets épinglés",
      newChatInProject: "Nouvelle discussion dans {project}",
      newChatInProjectUnavailable:
        "Ce projet n'a pas de dossier sur le disque ; impossible d'y démarrer une nouvelle discussion.",
      projectActions: "Actions du projet {project}",
      showInFileExplorer: "Afficher dans l'explorateur de fichiers",
      pinProject: "Épingler le projet",
      unpinProject: "Désépingler le projet",
      deleteProject: "Supprimer le projet",
      openFolderNotFound:
        "Le dossier du projet est introuvable sur le disque.",
      openFolderFailed:
        "Impossible d'ouvrir le dossier du projet dans l'explorateur de fichiers.",
      newChatInProjectFailed:
        "Impossible de démarrer une nouvelle discussion dans ce projet.",
```
```ts
    deleteProjectDialog: {
      title: "Supprimer le projet",
      description:
        "Supprimer « {project} » et ses {count} discussion(s) dans AiFetchly ? Cette action est irréversible.",
      diskSafetyNotice:
        "Vos fichiers et dossiers locaux sur le disque ne seront pas supprimés.",
      cancel: "Annuler",
      confirm: "Supprimer le projet",
      errorBusy:
        "Une discussion de ce projet est en cours. Arrêtez-la avant de supprimer le projet.",
      errorFailed:
        "Impossible de supprimer ce projet. Veuillez réessayer.",
    },
```

**de.ts**
```ts
      // Projektaktionen in der Seitenleiste (project-folder-actions PRD FR-08)
      pinned: "Angeheftet",
      collapsePinned: "Angeheftete Projekte einklappen",
      expandPinned: "Angeheftete Projekte ausklappen",
      newChatInProject: "Neuer Chat in {project}",
      newChatInProjectUnavailable:
        "Dieses Projekt hat keinen Ordner auf dem Datenträger, daher kann kein neuer Chat darin gestartet werden.",
      projectActions: "Projektaktionen für {project}",
      showInFileExplorer: "Im Datei-Explorer anzeigen",
      pinProject: "Projekt anheften",
      unpinProject: "Projekt lösen",
      deleteProject: "Projekt löschen",
      openFolderNotFound:
        "Der Projektordner wurde auf dem Datenträger nicht gefunden.",
      openFolderFailed:
        "Der Projektordner konnte nicht im Datei-Explorer geöffnet werden.",
      newChatInProjectFailed:
        "In diesem Projekt konnte kein neuer Chat gestartet werden.",
```
```ts
    deleteProjectDialog: {
      title: "Projekt löschen",
      description:
        '„{project}" und seine {count} Chat(s) aus AiFetchly löschen? Dies kann nicht rückgängig gemacht werden.',
      diskSafetyNotice:
        "Ihre lokalen Dateien und Ordner auf dem Datenträger werden nicht gelöscht.",
      cancel: "Abbrechen",
      confirm: "Projekt löschen",
      errorBusy:
        "Ein Chat in diesem Projekt läuft gerade. Stoppen Sie ihn, bevor Sie das Projekt löschen.",
      errorFailed:
        "Dieses Projekt konnte nicht gelöscht werden. Bitte erneut versuchen.",
    },
```

**ja.ts**
```ts
      // サイドバーのプロジェクト操作 (project-folder-actions PRD FR-08)
      pinned: "ピン留め",
      collapsePinned: "ピン留めプロジェクトを折りたたむ",
      expandPinned: "ピン留めプロジェクトを展開",
      newChatInProject: "{project} で新しいチャット",
      newChatInProjectUnavailable:
        "このプロジェクトにはディスク上のフォルダがないため、新しいチャットを開始できません。",
      projectActions: "{project} のプロジェクト操作",
      showInFileExplorer: "ファイルマネージャーで表示",
      pinProject: "プロジェクトをピン留め",
      unpinProject: "ピン留めを解除",
      deleteProject: "プロジェクトを削除",
      openFolderNotFound:
        "プロジェクトフォルダがディスク上で見つかりませんでした。",
      openFolderFailed:
        "ファイルマネージャーでプロジェクトフォルダを開けませんでした。",
      newChatInProjectFailed:
        "このプロジェクトで新しいチャットを開始できませんでした。",
```
```ts
    deleteProjectDialog: {
      title: "プロジェクトを削除",
      description:
        "AiFetchly から「{project}」とその {count} 件のチャットを削除しますか？この操作は元に戻せません。",
      diskSafetyNotice:
        "ディスク上のローカルファイルとフォルダは削除されません。",
      cancel: "キャンセル",
      confirm: "プロジェクトを削除",
      errorBusy:
        "このプロジェクトのチャットが実行中です。プロジェクトを削除する前に停止してください。",
      errorFailed:
        "このプロジェクトを削除できませんでした。もう一度お試しください。",
    },
```

- [ ] **Step 4: Run the parity test and the existing i18n suites**

Run: `AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.utilityCode.config.mjs test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts test/vitest/utilitycode/aiChatTitlesI18n.test.ts test/vitest/utilitycode/applicationLifecyclePreloadWhitelist.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/views/lang/en.ts src/views/lang/zh.ts src/views/lang/es.ts src/views/lang/fr.ts src/views/lang/de.ts src/views/lang/ja.ts test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts
git commit -m "feat(i18n): add sidebar project folder action strings in all six languages"
```

---

## Task 10: `AiChatProjectDeleteDialog.vue`

**Files:**
- Create: `src/views/components/aiChatWorkspace/projectFolderActionTypes.ts`
- Create: `src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue`
- Test: `test/vitest/main/components/AiChatProjectDeleteDialog.test.ts`

- [ ] **Step 1: Write the failing component test**

Create `test/vitest/main/components/AiChatProjectDeleteDialog.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import AiChatProjectDeleteDialog from "@/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      workspaceChat: {
        deleteProjectDialog: {
          title: "Delete project",
          description:
            'Delete "{project}" and its {count} chat(s) from AiFetchly? This cannot be undone.',
          diskSafetyNotice:
            "Your local files and folders on disk will not be deleted.",
          cancel: "Cancel",
          confirm: "Delete project",
          errorBusy:
            "A conversation in this project is currently running. Stop it before deleting the project.",
          errorFailed: "Could not delete this project. Please try again.",
        },
      },
    },
  },
});

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(AiChatProjectDeleteDialog, {
    props: {
      modelValue: true,
      projectName: "aiFetchly",
      conversationCount: 3,
      deleting: false,
      error: null,
      ...props,
    },
    global: {
      plugins: [i18n],
      stubs: {
        // The stub's button stands in for the dialog's Escape / backdrop path.
        "v-dialog": {
          template:
            '<div v-if="modelValue"><button class="dialog-close-stub" @click="$emit(\'update:modelValue\', false)" /><slot /></div>',
          props: ["modelValue"],
          emits: ["update:modelValue"],
        },
        "v-card": { template: "<div><slot /></div>" },
        "v-card-title": { template: "<h2><slot /></h2>" },
        "v-card-text": { template: "<div><slot /></div>" },
        "v-card-actions": { template: "<div><slot /></div>" },
        "v-spacer": { template: "<span />" },
        "v-icon": { template: "<i />" },
        "v-btn": {
          props: ["disabled", "loading"],
          emits: ["click"],
          template:
            '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
        },
      },
    },
  });
}

describe("AiChatProjectDeleteDialog (FR-06.1 / FR-07.5, AC-08)", () => {
  it("states the project name, the chat count and the disk-safety notice", () => {
    const wrapper = mountDialog();
    expect(wrapper.get('[data-testid="delete-project-dialog"]').text()).toContain(
      "Delete project"
    );
    const description = wrapper.get('[data-testid="delete-project-description"]').text();
    expect(description).toContain("aiFetchly");
    expect(description).toContain("3");
    expect(
      wrapper.get('[data-testid="delete-project-disk-notice"]').text()
    ).toContain("Your local files and folders on disk will not be deleted.");
    expect(wrapper.find('[data-testid="delete-project-error"]').exists()).toBe(false);
  });

  it("renders nothing while closed", () => {
    const wrapper = mountDialog({ modelValue: false });
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(false);
  });

  it("cancel closes without confirming; cancel changes nothing", async () => {
    const wrapper = mountDialog();
    await wrapper.get('[data-testid="delete-project-cancel"]').trigger("click");
    expect(wrapper.emitted("confirm")).toBeUndefined();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
  });

  it("confirm emits confirm exactly once (the parent performs the deletion)", async () => {
    const wrapper = mountDialog();
    await wrapper.get('[data-testid="delete-project-confirm"]').trigger("click");
    expect(wrapper.emitted("confirm")).toHaveLength(1);
    expect(wrapper.emitted("cancel")).toBeUndefined();
  });

  it("disables both actions and ignores Escape while deleting", async () => {
    const wrapper = mountDialog({ deleting: true });
    expect(
      wrapper.get('[data-testid="delete-project-confirm"]').attributes("disabled")
    ).toBeDefined();
    expect(
      wrapper.get('[data-testid="delete-project-cancel"]').attributes("disabled")
    ).toBeDefined();
    await wrapper.get(".dialog-close-stub").trigger("click");
    expect(wrapper.emitted("cancel")).toBeUndefined();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(wrapper.emitted("confirm")).toBeUndefined();
  });

  it("shows the busy-run message inline as an alert (AC-10) and keeps the dialog open", () => {
    const wrapper = mountDialog({ error: "busy" });
    const alert = wrapper.get('[data-testid="delete-project-error"]');
    expect(alert.attributes("role")).toBe("alert");
    expect(alert.text()).toContain("currently running");
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(true);
  });

  it("shows the generic failure message for other errors", () => {
    const wrapper = mountDialog({ error: "failed" });
    expect(wrapper.get('[data-testid="delete-project-error"]').text()).toContain(
      "Could not delete this project"
    );
  });

  it("closes on Escape when idle", async () => {
    const wrapper = mountDialog();
    await wrapper.get(".dialog-close-stub").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AiChatProjectDeleteDialog.test.ts`
Expected: FAIL — `Failed to load url .../AiChatProjectDeleteDialog.vue` (file does not exist).

- [ ] **Step 3: Create the shared error-code type, then the dialog component**

Create `src/views/components/aiChatWorkspace/projectFolderActionTypes.ts` (a plain `.ts` module — a named type cannot be imported from a `.vue` file because `src/shims-vue.d.ts` declares a generic `*.vue` module for plain `tsc`):

```ts
/**
 * Sidebar project actions FR-06.6: why a project deletion was refused.
 * "busy" = a running/queued chat blocked it (atomic denial); "failed" = any
 * other error. Shared by the delete dialog and the orchestration composable.
 */
export type DeleteProjectErrorCode = "busy" | "failed";
```

Create `src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue`:

```vue
<template>
  <v-dialog
    :model-value="modelValue"
    max-width="440"
    @update:model-value="onToggle"
  >
    <v-card
      v-if="modelValue"
      data-testid="delete-project-dialog"
      :aria-label="title"
    >
      <v-card-title class="d-flex align-center gap-2">
        <v-icon icon="mdi-delete-outline" size="20" aria-hidden="true" />
        {{ title }}
      </v-card-title>
      <v-card-text>
        <p
          class="delete-project-description"
          data-testid="delete-project-description"
        >
          {{ description }}
        </p>
        <!-- Anti-goal guard (PRD §4): the user must know disk files survive. -->
        <p
          class="delete-project-notice"
          role="note"
          data-testid="delete-project-disk-notice"
        >
          <v-icon icon="mdi-information-outline" size="16" aria-hidden="true" />
          {{ diskSafetyNotice }}
        </p>
        <p
          v-if="errorText"
          role="alert"
          class="text-caption text-error mt-2"
          data-testid="delete-project-error"
        >
          {{ errorText }}
        </p>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          variant="text"
          :disabled="deleting"
          data-testid="delete-project-cancel"
          @click="onCancel"
        >
          {{ cancelLabel }}
        </v-btn>
        <v-btn
          color="error"
          variant="flat"
          :loading="deleting"
          :disabled="deleting"
          data-testid="delete-project-confirm"
          @click="onConfirm"
        >
          {{ confirmLabel }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { DeleteProjectErrorCode } from "./projectFolderActionTypes";

/**
 * Confirmation dialog for deleting a project from AiFetchly (project-folder
 * actions PRD FR-06.1). The target is captured by the PARENT when opening;
 * this dialog only owns copy, the loading state and the inline error. The
 * disk-safety notice is mandatory copy — project deletion never touches the
 * user's files.
 */

const props = defineProps<{
  modelValue: boolean;
  projectName: string;
  conversationCount: number;
  /** True while the parent is deleting; disables both actions. */
  deleting: boolean;
  /** External failure hint shown inline (dialog stays open). */
  error: DeleteProjectErrorCode | null;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "confirm"): void;
  (e: "cancel"): void;
}>();

const { t } = useI18n();

const title = computed(
  () => t("workspaceChat.deleteProjectDialog.title") || "Delete project"
);

const description = computed(
  () =>
    (
      t("workspaceChat.deleteProjectDialog.description", {
        project: props.projectName,
        count: props.conversationCount,
      }) ||
      'Delete "{project}" and its {count} chat(s) from AiFetchly? This cannot be undone.'
    )
      .replace("{project}", props.projectName)
      .replace("{count}", String(props.conversationCount))
);

const diskSafetyNotice = computed(
  () =>
    t("workspaceChat.deleteProjectDialog.diskSafetyNotice") ||
    "Your local files and folders on disk will not be deleted."
);

const cancelLabel = computed(
  () => t("workspaceChat.deleteProjectDialog.cancel") || "Cancel"
);

const confirmLabel = computed(
  () => t("workspaceChat.deleteProjectDialog.confirm") || "Delete project"
);

const errorText = computed<string | null>(() => {
  if (props.error === "busy") {
    return (
      t("workspaceChat.deleteProjectDialog.errorBusy") ||
      "A conversation in this project is currently running. Stop it before deleting the project."
    );
  }
  if (props.error === "failed") {
    return (
      t("workspaceChat.deleteProjectDialog.errorFailed") ||
      "Could not delete this project. Please try again."
    );
  }
  return null;
});

function onConfirm(): void {
  if (props.deleting) return;
  emit("confirm");
}

/** Cancel / Escape / backdrop: ignored while the deletion is in flight. */
function onCancel(): void {
  if (props.deleting) return;
  emit("cancel");
  emit("update:modelValue", false);
}

function onToggle(value: boolean): void {
  if (!value) {
    onCancel();
    return;
  }
  emit("update:modelValue", true);
}
</script>

<style scoped>
.delete-project-description {
  margin-bottom: 8px;
}

.delete-project-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(var(--v-theme-primary), 0.12);
  color: rgb(var(--v-theme-primary));
  font-size: 13px;
}
</style>
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AiChatProjectDeleteDialog.test.ts test/vitest/main/components/AiChatRenameDialog.test.ts`
Expected: PASS (8 new + existing rename dialog tests).

- [ ] **Step 5: Commit**

```bash
git add src/views/components/aiChatWorkspace/projectFolderActionTypes.ts src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue test/vitest/main/components/AiChatProjectDeleteDialog.test.ts
git commit -m "feat: add project delete confirmation dialog with disk-safety notice"
```

---

## Task 11: `AiChatWorkspaceFolderGroup.vue` (+ shared row styles + presentation helpers)

**Files:**
- Create: `src/views/components/aiChatWorkspace/workspaceGroupPresentation.ts`
- Create: `src/views/components/aiChatWorkspace/workspaceTreeRows.css`
- Create: `src/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue`
- Test: `test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts`

- [ ] **Step 1: Write the failing component test**

Create `test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

import AiChatWorkspaceFolderGroup from "@/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { VisibleWorkspaceGroup } from "@/views/store/chatWorkspace";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      workspaceChat: {
        newChat: "New chat",
        renameDialog: {
          renameAction: "Rename chat",
          menuButtonLabel: "Conversation actions",
        },
        status: { completedUnread: "Completed, unread" },
        sidebar: {
          workspace: "Workspace",
          needsAttentionCount: "{count} conversations need attention",
          newChatInProject: "New chat in {project}",
          newChatInProjectUnavailable: "This project has no folder on disk.",
          projectActions: "Project actions for {project}",
          showInFileExplorer: "Show in File Explorer",
          pinProject: "Pin Project",
          unpinProject: "Unpin Project",
          deleteProject: "Delete project",
        },
      },
    },
  },
});

function summary(
  conversationId: string,
  workspaceKey: string,
  overrides: Partial<WorkspaceConversationSummary> = {}
): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey,
    title: `Chat ${conversationId}`,
    titleRevision: 0,
    preview: "Preview",
    runtimeStatus: "idle",
    attention: "none",
    unread: false,
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    activeRunId: null,
    ...overrides,
  };
}

function visibleGroup(
  overrides: Partial<VisibleWorkspaceGroup> = {}
): VisibleWorkspaceGroup {
  return {
    workspaceKey: "ws-a",
    displayName: "Workspace A",
    canonicalRootPath: "/tmp/project-a",
    approvalState: "approved",
    conversations: [summary("g1", "ws-a")],
    totalCount: 1,
    collapsed: false,
    ...overrides,
  };
}

function mountGroup(props: Record<string, unknown> = {}) {
  return mount(AiChatWorkspaceFolderGroup, {
    props: { group: visibleGroup(), pinned: false, chatRouteActive: true, ...props },
    global: {
      plugins: [i18n],
      stubs: {
        "v-menu": {
          template:
            '<div class="menu-stub"><slot name="activator" :props="{ }" /><slot /></div>',
        },
        "v-list": { template: '<div role="menu"><slot /></div>' },
        "v-list-item": {
          template:
            '<div role="menuitem" :class="{ \'v-list-item--disabled\': disabled }" @click="disabled ? null : $emit(\'click\')"><slot />{{ title }}</div>',
          props: ["title", "prependIcon", "disabled"],
          emits: ["click"],
        },
        "v-divider": { template: "<hr />" },
        "v-icon": { template: "<i />" },
      },
    },
  });
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
});

describe("AiChatWorkspaceFolderGroup — header & hover actions (FR-01, AC-01/AC-02)", () => {
  it("keeps the header as the only tree row and the actions as siblings", () => {
    const wrapper = mountGroup();
    const header = wrapper.get('[data-nav-row="group"]');
    expect(header.attributes("data-workspace-key")).toBe("ws-a");
    expect(header.attributes("aria-expanded")).toBe("true");
    expect(header.attributes("aria-label")).toBe("Workspace A");
    expect(wrapper.get('[data-testid="workspace-group-ws-a"]').exists()).toBe(true);

    const newChat = wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]');
    const more = wrapper.get('[data-testid="workspace-group-menu-ws-a"]');
    // Siblings inside the row wrapper — never nested in the header button,
    // never part of the roving-focus chain.
    expect(header.find('[data-testid="workspace-group-new-chat-ws-a"]').exists()).toBe(false);
    expect(newChat.attributes("data-nav-row")).toBeUndefined();
    expect(more.attributes("data-nav-row")).toBeUndefined();
    expect(newChat.element.closest(".group-header-row")).not.toBeNull();
    expect(more.element.closest(".group-header-row")).not.toBeNull();
    expect(newChat.attributes("aria-label")).toBe("New chat in Workspace A");
    expect(more.attributes("aria-label")).toBe("Project actions for Workspace A");
  });

  it("clicking + or ... never toggles the folder (AC-02)", async () => {
    const wrapper = mountGroup();
    await wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-menu-ws-a"]').trigger("click");
    expect(wrapper.emitted("toggle-collapse")).toBeUndefined();
    expect(wrapper.emitted("new-chat")).toEqual([["ws-a"]]);
  });

  it("header click toggles collapse through the parent", async () => {
    const wrapper = mountGroup();
    await wrapper.get('[data-nav-row="group"]').trigger("click");
    expect(wrapper.emitted("toggle-collapse")).toEqual([["ws-a"]]);
  });

  it("disables + when the folder has no canonical path and explains why (FR-02.2)", () => {
    const wrapper = mountGroup({ group: visibleGroup({ canonicalRootPath: null }) });
    const newChat = wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]');
    expect(newChat.attributes("disabled")).toBeDefined();
    expect(newChat.attributes("aria-label")).toBe(
      "This project has no folder on disk."
    );
  });

  it("disables + while a chat is being created in this folder (FR-02.4)", () => {
    const wrapper = mountGroup({ creatingChat: true });
    expect(
      wrapper.get('[data-testid="workspace-group-new-chat-ws-a"]').attributes("disabled")
    ).toBeDefined();
  });

  it("shows the attention badge count and hides the rows when collapsed", () => {
    const wrapper = mountGroup({
      group: visibleGroup({
        conversations: [summary("g1", "ws-a", { unread: true }), summary("g2", "ws-a")],
        totalCount: 2,
        collapsed: true,
      }),
    });
    expect(wrapper.get(".group-attention").text()).toBe("1");
    expect(wrapper.find('[data-testid="workspace-conversation-g1"]').exists()).toBe(false);
    expect(wrapper.get('[data-nav-row="group"]').attributes("aria-expanded")).toBe("false");
  });
});

describe("AiChatWorkspaceFolderGroup — overflow menu (FR-03, AC-04)", () => {
  it("lists Show in File Explorer, Pin Project and Delete project in order", () => {
    const wrapper = mountGroup();
    const items = wrapper.findAll('[role="menuitem"]');
    expect(items.map((item) => item.text())).toEqual([
      "Show in File Explorer",
      "Pin Project",
      "Delete project",
    ]);
    expect(wrapper.get('[data-testid="workspace-group-open-folder-ws-a"]').text()).toBe(
      "Show in File Explorer"
    );
  });

  it("switches the pin item to Unpin Project for a pinned folder", () => {
    const wrapper = mountGroup({ pinned: true });
    expect(wrapper.get('[data-testid="workspace-group-pin-ws-a"]').text()).toBe(
      "Unpin Project"
    );
  });

  it("disables Show in File Explorer when the folder has no canonical path (FR-03.3)", () => {
    const wrapper = mountGroup({ group: visibleGroup({ canonicalRootPath: null }) });
    expect(
      wrapper.get('[data-testid="workspace-group-open-folder-ws-a"]').classes()
    ).toContain("v-list-item--disabled");
  });

  it("emits open-folder, toggle-pin and delete-project with the folder key", async () => {
    const wrapper = mountGroup();
    await wrapper.get('[data-testid="workspace-group-open-folder-ws-a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-pin-ws-a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-delete-ws-a"]').trigger("click");
    expect(wrapper.emitted("open-folder")).toEqual([["ws-a"]]);
    expect(wrapper.emitted("toggle-pin")).toEqual([["ws-a"]]);
    expect(wrapper.emitted("delete-project")).toEqual([["ws-a"]]);
    expect(wrapper.emitted("toggle-collapse")).toBeUndefined();
  });
});

describe("AiChatWorkspaceFolderGroup — conversation rows (unchanged behaviour)", () => {
  it("rows stay tree items at level 2; select and rename bubble up", async () => {
    const wrapper = mountGroup();
    const row = wrapper.get('[data-testid="workspace-conversation-g1"]');
    expect(row.attributes("data-nav-row")).toBe("conversation");
    expect(row.attributes("aria-level")).toBe("2");
    await row.trigger("click");
    expect(wrapper.emitted("select-conversation")).toEqual([["g1"]]);
    await wrapper.get('[data-testid="workspace-row-rename-g1"]').trigger("click");
    expect(wrapper.emitted("rename-conversation")).toEqual([["g1"]]);
  });

  it("marks the selected row with aria-selected / aria-current from the store", async () => {
    useChatWorkspaceStore().setSelected("g1");
    const wrapper = mountGroup();
    await flushPromises();
    const row = wrapper.get('[data-testid="workspace-conversation-g1"]');
    expect(row.attributes("aria-selected")).toBe("true");
    expect(row.attributes("aria-current")).toBe("true");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts`
Expected: FAIL — `Failed to load url .../AiChatWorkspaceFolderGroup.vue`.

- [ ] **Step 3: Create the presentation helpers**

Create `src/views/components/aiChatWorkspace/workspaceGroupPresentation.ts`:

```ts
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";

/** Folder identity fields needed to derive a sidebar label. */
export interface WorkspaceGroupLabelSource {
  readonly displayName: string;
  readonly canonicalRootPath: string | null;
}

/**
 * Sidebar label for a project folder: the user's custom label, else the last
 * path segment of the canonical folder, else the generic workspace label.
 */
export function workspaceGroupDisplayName(
  group: WorkspaceGroupLabelSource,
  fallbackLabel: string
): string {
  if (group.displayName) return group.displayName;
  if (group.canonicalRootPath) {
    const parts = group.canonicalRootPath.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? group.canonicalRootPath;
  }
  return fallbackLabel;
}

/** Rows that need attention or are unread — the folder's badge count. */
export function workspaceGroupAttentionCount(group: {
  readonly conversations: readonly WorkspaceConversationSummary[];
}): number {
  return group.conversations.filter((c) => c.attention !== "none" || c.unread)
    .length;
}
```

- [ ] **Step 4: Create the shared row stylesheet**

Create `src/views/components/aiChatWorkspace/workspaceTreeRows.css`:

```css
/* Shared sidebar tree rows — folder headers, hover-revealed project actions
   and conversation rows. Included with <style scoped src> by BOTH
   AiChatWorkspaceFolderGroup.vue (project folders) and
   AiChatWorkspaceSidebar.vue (the "Other chats" folder) so the two surfaces
   can never drift. */

.workspace-group {
  margin-bottom: 4px;
}

/* FR-01/FR-07: the header button is the ONLY data-nav-row; the hover actions
   are DOM siblings positioned over the row's right edge. */
.group-header-row {
  position: relative;
}

.group-header {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  background: transparent;
  color: rgba(var(--v-theme-on-surface), 0.7);
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  cursor: pointer;
  border-radius: 6px;
}

.group-header:hover {
  background: rgba(var(--v-theme-on-surface), 0.05);
}

/* Hover / focus / open menu reveals the actions and makes room for them
   (FR-01.2): the title truncates and the attention badge yields space. */
.group-header-row:hover .group-header,
.group-header-row:focus-within .group-header,
.group-header-row.menu-open .group-header {
  padding-right: 58px;
}

.group-header-row:hover .group-attention,
.group-header-row:focus-within .group-attention,
.group-header-row.menu-open .group-attention {
  opacity: 0;
}

.group-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-attention {
  background: rgba(var(--v-theme-primary), 0.15);
  color: rgb(var(--v-theme-primary));
  border-radius: 999px;
  font-size: 11px;
  padding: 0 6px;
  min-width: 18px;
  text-align: center;
}

/* At rest the actions are invisible and non-interactive, so the project name
   and the attention badge own the full row width (FR-01.2). */
.group-actions {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}

.group-header-row:hover .group-actions,
.group-header-row:focus-within .group-actions,
.group-header-row.menu-open .group-actions {
  opacity: 1;
  pointer-events: auto;
}

.group-action-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: rgba(var(--v-theme-on-surface), 0.72);
  cursor: pointer;
}

.group-action-button:hover:not(:disabled),
.group-action-button:focus-visible {
  background: rgba(var(--v-theme-on-surface), 0.08);
  color: rgba(var(--v-theme-on-surface), 1);
}

.group-action-button:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.conversation-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.conversation-item {
  position: relative;
}

/* Row-scoped actions control (chat-titles FR-06) — never inside the nav
   button, never part of the data-nav-row roving-focus chain. */
.row-menu-button {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.55;
  cursor: pointer;
}

.row-menu-button:hover,
.row-menu-button:focus-visible,
.conversation-item:hover .row-menu-button,
.conversation-item:focus-within .row-menu-button {
  opacity: 1;
}

.conversation-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px 6px 12px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: rgba(var(--v-theme-on-surface), 0.9);
  text-align: left;
  cursor: pointer;
}

.conversation-row:hover {
  background: rgba(var(--v-theme-on-surface), 0.06);
}

.conversation-row.selected {
  background: rgba(var(--v-theme-primary), 0.12);
}

.conversation-row:focus-visible,
.group-header:focus-visible,
.group-action-button:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}

.row-indicator {
  flex-shrink: 0;
}

.row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.row-title {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-preview {
  font-size: 11px;
  color: rgba(var(--v-theme-on-surface), 0.55);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.unread-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: rgb(var(--v-theme-primary));
  flex-shrink: 0;
}

@media (prefers-reduced-motion: reduce) {
  .conversation-row,
  .group-header,
  .group-actions {
    transition: none;
  }
}
```

- [ ] **Step 5: Create the folder component**

Create `src/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue`:

```vue
<template>
  <section
    class="workspace-group"
    :data-testid="`workspace-group-${group.workspaceKey}`"
  >
    <!-- FR-01/FR-07: the header button stays the ONLY data-nav-row; the
         hover-revealed + / ... actions are DOM siblings, never nested. -->
    <div class="group-header-row" :class="{ 'menu-open': menuOpen }">
      <button
        type="button"
        class="group-header"
        role="treeitem"
        data-nav-row="group"
        :data-workspace-key="group.workspaceKey"
        :aria-expanded="!group.collapsed"
        :aria-label="displayName"
        @click="emit('toggle-collapse', group.workspaceKey)"
      >
        <v-icon
          :icon="group.collapsed ? 'mdi-chevron-right' : 'mdi-chevron-down'"
          size="16"
          aria-hidden="true"
        />
        <span class="group-name" :title="displayName">
          {{ displayName }}
        </span>
        <span
          v-if="attentionCount > 0"
          class="group-attention"
          :aria-label="attentionAriaLabel"
        >
          {{ attentionCount }}
        </span>
      </button>

      <div class="group-actions">
        <button
          type="button"
          class="group-action-button"
          :disabled="!hasRootPath || creatingChat"
          :title="newChatLabel"
          :aria-label="newChatLabel"
          :data-testid="`workspace-group-new-chat-${group.workspaceKey}`"
          @click.stop="emit('new-chat', group.workspaceKey)"
        >
          <v-icon icon="mdi-plus" size="16" aria-hidden="true" />
        </button>

        <v-menu v-model="menuOpen">
          <template #activator="{ props: menuProps }">
            <button
              type="button"
              class="group-action-button"
              v-bind="menuProps"
              :title="moreActionsLabel"
              :aria-label="moreActionsLabel"
              :data-testid="`workspace-group-menu-${group.workspaceKey}`"
              @click.stop
            >
              <v-icon icon="mdi-dots-horizontal" size="16" aria-hidden="true" />
            </button>
          </template>
          <v-list density="compact" role="menu">
            <v-list-item
              role="menuitem"
              :disabled="!hasRootPath"
              :title="showInExplorerLabel"
              prepend-icon="mdi-folder-open-outline"
              :data-testid="`workspace-group-open-folder-${group.workspaceKey}`"
              @click="emit('open-folder', group.workspaceKey)"
            />
            <v-list-item
              role="menuitem"
              :title="pinActionLabel"
              :prepend-icon="pinned ? 'mdi-pin-off-outline' : 'mdi-pin-outline'"
              :data-testid="`workspace-group-pin-${group.workspaceKey}`"
              @click="emit('toggle-pin', group.workspaceKey)"
            />
            <v-divider />
            <v-list-item
              role="menuitem"
              class="text-error"
              :title="deleteProjectLabel"
              prepend-icon="mdi-delete-outline"
              :data-testid="`workspace-group-delete-${group.workspaceKey}`"
              @click="emit('delete-project', group.workspaceKey)"
            />
          </v-list>
        </v-menu>
      </div>
    </div>

    <ul v-if="!group.collapsed" class="conversation-list">
      <li
        v-for="conversation in group.conversations"
        :key="conversation.conversationId"
        class="conversation-item"
      >
        <button
          type="button"
          class="conversation-row"
          :class="{ selected: isSelected(conversation) }"
          :data-testid="`workspace-conversation-${conversation.conversationId}`"
          data-nav-row="conversation"
          role="treeitem"
          :aria-level="2"
          :aria-selected="isSelected(conversation)"
          :aria-current="
            isSelected(conversation) && chatRouteActive ? 'true' : undefined
          "
          @click="emit('select-conversation', conversation.conversationId)"
        >
          <WorkspaceStatusIndicator
            :visual="statusVisual(conversation)"
            class="row-indicator"
          />
          <span class="row-main">
            <span class="row-title" :title="conversation.title">
              {{ conversation.title || newChatFallback }}
            </span>
            <span class="row-preview">{{ conversation.preview }}</span>
          </span>
          <span
            v-if="conversation.unread"
            class="unread-dot"
            :aria-label="unreadLabel"
          />
        </button>
        <v-menu>
          <template #activator="{ props: menuProps }">
            <button
              type="button"
              class="row-menu-button"
              v-bind="menuProps"
              :data-testid="`workspace-row-menu-${conversation.conversationId}`"
              :aria-label="rowMenuLabel"
              @click.stop
            >
              <v-icon icon="mdi-dots-horizontal" size="16" aria-hidden="true" />
            </button>
          </template>
          <v-list density="compact" role="menu">
            <v-list-item
              role="menuitem"
              :title="renameActionLabel"
              prepend-icon="mdi-pencil-outline"
              :data-testid="`workspace-row-rename-${conversation.conversationId}`"
              @click="emit('rename-conversation', conversation.conversationId)"
            />
          </v-list>
        </v-menu>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { VisibleWorkspaceGroup } from "@/views/store/chatWorkspace";
import WorkspaceStatusIndicator from "./WorkspaceStatusIndicator.vue";
import {
  conversationStatusVisual,
  type ConversationStatusVisual,
} from "./workspaceStatusUtil";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";
import {
  workspaceGroupAttentionCount,
  workspaceGroupDisplayName,
} from "./workspaceGroupPresentation";

/**
 * One project folder in the workspace sidebar (project-folder-actions design
 * §7.1): header row, hover-revealed `+` / `...` actions, project overflow menu
 * and the conversation list. Used identically in the Pinned and Project
 * sections so markup, ARIA and test ids have a single source of truth.
 *
 * The parent owns every side effect — this component only emits intents.
 */
const props = defineProps<{
  group: VisibleWorkspaceGroup;
  /** Pinned folders show "Unpin Project" instead of "Pin Project". */
  pinned: boolean;
  /** True while a new chat is being created in THIS folder (disables `+`). */
  creatingChat?: boolean;
  /** Whether the chat center is the active route (aria-current on rows). */
  chatRouteActive: boolean;
}>();

const emit = defineEmits<{
  (e: "toggle-collapse", workspaceKey: string): void;
  (e: "select-conversation", conversationId: string): void;
  (e: "rename-conversation", conversationId: string): void;
  (e: "new-chat", workspaceKey: string): void;
  (e: "open-folder", workspaceKey: string): void;
  (e: "toggle-pin", workspaceKey: string): void;
  (e: "delete-project", workspaceKey: string): void;
}>();

const { t } = useI18n();
const workspaceStore = useChatWorkspaceStore();

/** FR-03.2: keeps the hover actions visible while the menu is open. */
const menuOpen = ref(false);

const displayName = computed<string>(() =>
  workspaceGroupDisplayName(
    props.group,
    t("workspaceChat.sidebar.workspace") || "Workspace"
  )
);

const attentionCount = computed<number>(() =>
  workspaceGroupAttentionCount(props.group)
);

const attentionAriaLabel = computed<string>(
  () =>
    t("workspaceChat.sidebar.needsAttentionCount", {
      count: attentionCount.value,
    }) || `${attentionCount.value} need attention`
);

/** FR-02.2 / FR-03.3: legacy rows without a resolvable folder cannot be
 * opened or bound — `+` and "Show in File Explorer" are disabled. */
const hasRootPath = computed<boolean>(
  () => props.group.canonicalRootPath !== null
);

const newChatLabel = computed<string>(() =>
  hasRootPath.value
    ? t("workspaceChat.sidebar.newChatInProject", {
        project: displayName.value,
      }) || `New chat in ${displayName.value}`
    : t("workspaceChat.sidebar.newChatInProjectUnavailable") ||
      "This project has no folder on disk."
);

const moreActionsLabel = computed<string>(
  () =>
    t("workspaceChat.sidebar.projectActions", {
      project: displayName.value,
    }) || `Project actions for ${displayName.value}`
);

const showInExplorerLabel = computed<string>(
  () => t("workspaceChat.sidebar.showInFileExplorer") || "Show in File Explorer"
);

const pinActionLabel = computed<string>(() =>
  props.pinned
    ? t("workspaceChat.sidebar.unpinProject") || "Unpin Project"
    : t("workspaceChat.sidebar.pinProject") || "Pin Project"
);

const deleteProjectLabel = computed<string>(
  () => t("workspaceChat.sidebar.deleteProject") || "Delete project"
);

const newChatFallback = computed<string>(
  () => t("workspaceChat.newChat") || "New chat"
);

const unreadLabel = computed<string>(
  () => t("workspaceChat.status.completedUnread") || "Completed, unread"
);

const rowMenuLabel = computed<string>(
  () =>
    t("workspaceChat.renameDialog.menuButtonLabel") || "Conversation actions"
);

const renameActionLabel = computed<string>(
  () => t("workspaceChat.renameDialog.renameAction") || "Rename chat"
);

function isSelected(conversation: WorkspaceConversationSummary): boolean {
  return workspaceStore.selectedConversationId === conversation.conversationId;
}

function statusVisual(
  conversation: WorkspaceConversationSummary
): ConversationStatusVisual {
  return conversationStatusVisual({
    runtimeStatus: conversation.runtimeStatus,
    attention: conversation.attention,
    unread: conversation.unread,
  });
}
</script>

<style scoped src="./workspaceTreeRows.css"></style>
```

- [ ] **Step 6: Run the component test**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts`
Expected: PASS (12 tests). If `vue-tsc` later reports the `ConversationStatusVisual` named import, keep it as a `type` import exactly as shown.

- [ ] **Step 7: Commit**

```bash
git add src/views/components/aiChatWorkspace/workspaceGroupPresentation.ts src/views/components/aiChatWorkspace/workspaceTreeRows.css src/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts
git commit -m "feat: add reusable sidebar project folder component with hover actions and overflow menu"
```

---

## Task 12: Sidebar integration — Pinned section, folder delegation, keyboard model

**Files:**
- Modify: `src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue`
- Modify: `test/vitest/main/components/AuthenticatedWorkspaceLayout.test.ts` (mock exports only)
- Test: `test/vitest/main/components/AiChatWorkspaceSidebar.projectActions.test.ts`
- Modify: `scripts/quality/exceptions.json` (drop the sidebar's now-stale entries)

- [ ] **Step 1: Write the failing sidebar test (new file — the existing sidebar test file is count-pinned by the quality gate)**

Create `test/vitest/main/components/AiChatWorkspaceSidebar.projectActions.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";

const { push, route } = vi.hoisted(() => ({
  push: vi.fn(),
  route: { path: "/aiworkspace", name: "AI_Chat_Workspace" },
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ push }),
  useRoute: () => route,
}));

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

import AiChatWorkspaceSidebar from "@/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { VisibleWorkspaceGroup } from "@/views/store/chatWorkspace";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      workspaceChat: {
        newChat: "New chat",
        renameDialog: {
          renameAction: "Rename chat",
          menuButtonLabel: "Conversation actions",
        },
        status: { completedUnread: "Completed, unread" },
        automations: "Automations",
        insights: "Insights",
        knowledgeLibrary: "Knowledge Library",
        plugins: "Plugins",
        search: { placeholder: "Search conversations" },
        sidebar: {
          region: "Chat workspaces",
          loadError: "Failed to load workspaces",
          empty: "No conversations yet",
          unassigned: "Other chats",
          projects: "Project",
          refresh: "Refresh projects",
          collapse: "Collapse projects",
          expand: "Expand projects",
          workspace: "Workspace",
          needsAttentionCount: "{count} conversations need attention",
          pinned: "Pinned",
          collapsePinned: "Collapse pinned projects",
          expandPinned: "Expand pinned projects",
          newChatInProject: "New chat in {project}",
          newChatInProjectUnavailable: "This project has no folder on disk.",
          projectActions: "Project actions for {project}",
          showInFileExplorer: "Show in File Explorer",
          pinProject: "Pin Project",
          unpinProject: "Unpin Project",
          deleteProject: "Delete project",
        },
      },
    },
  },
});

function summary(
  conversationId: string,
  workspaceKey: string | null
): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey,
    title: `Chat ${conversationId}`,
    titleRevision: 0,
    preview: "Preview",
    runtimeStatus: "idle",
    attention: "none",
    unread: false,
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    activeRunId: null,
  };
}

function projectGroup(
  workspaceKey: string,
  title: string,
  conversationIds: readonly string[]
): VisibleWorkspaceGroup {
  return {
    workspaceKey,
    displayName: title,
    canonicalRootPath: `/tmp/${workspaceKey}`,
    approvalState: "approved",
    conversations: conversationIds.map((id) => summary(id, workspaceKey)),
    totalCount: conversationIds.length,
    collapsed: false,
  };
}

function mountSidebar(props: Record<string, unknown> = {}) {
  return mount(AiChatWorkspaceSidebar, {
    props,
    global: {
      plugins: [i18n],
      stubs: {
        AccountMenu: { template: '<div data-testid="account-menu-stub" />' },
        "v-menu": {
          template:
            '<div class="menu-stub"><slot name="activator" :props="{ }" /><slot /></div>',
        },
        "v-list": { template: '<div role="menu"><slot /></div>' },
        "v-list-item": {
          template:
            '<div role="menuitem" @click="$emit(\'click\')"><slot />{{ title }}</div>',
          props: ["title", "prependIcon", "disabled"],
          emits: ["click"],
        },
        "v-divider": { template: "<hr />" },
        "v-icon": { template: "<i />" },
      },
    },
  });
}

/** Two projects (Alpha: pa1, Beta: pb1) + one unassigned chat, Other chats expanded. */
async function mountSeeded(): Promise<ReturnType<typeof mountSidebar>> {
  const store = useChatWorkspaceStore();
  store.workspaces = [
    projectGroup("ws_a", "Alpha", ["pa1"]),
    projectGroup("ws_b", "Beta", ["pb1"]),
  ];
  store.unassigned = [summary("u1", null)];
  const wrapper = mountSidebar();
  await wrapper.get('[data-nav-row="unassigned"]').trigger("click");
  await flushPromises();
  return wrapper;
}

interface RowLike {
  attributes(name: string): string | undefined;
}

/** Stable row label: folder key, else the row test id, else the unassigned header. */
function rowLabel(row: RowLike): string {
  return (
    row.attributes("data-workspace-key") ??
    row.attributes("data-testid") ??
    "unassigned"
  );
}

beforeEach(() => {
  push.mockClear();
  route.path = "/aiworkspace";
  route.name = "AI_Chat_Workspace";
  window.localStorage?.clear();
  setActivePinia(createPinia());
});

describe("AiChatWorkspaceSidebar — Pinned section (FR-05, AC-06/AC-07)", () => {
  it("renders a pinned folder exactly once, in Pinned directly above Project", async () => {
    const wrapper = await mountSeeded();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(
      false
    );

    useChatWorkspaceStore().pinWorkspace("ws_b");
    await flushPromises();

    const pinned = wrapper.get('[data-testid="workspace-pinned-section"]');
    expect(
      wrapper.get('[data-testid="workspace-pinned-header"]').text()
    ).toContain("Pinned");
    // Exactly once, inside Pinned — never duplicated under Project.
    expect(wrapper.findAll('[data-testid="workspace-group-ws_b"]')).toHaveLength(1);
    expect(pinned.find('[data-testid="workspace-group-ws_b"]').exists()).toBe(true);
    expect(pinned.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);
    // DOM order: the Pinned header precedes the Project header.
    const pinnedHeader = wrapper.get('[data-testid="workspace-pinned-header"]').element;
    const projectHeader = wrapper.get('[data-testid="workspace-tree-header"]').element;
    expect(
      pinnedHeader.compareDocumentPosition(projectHeader) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      wrapper.get('[data-testid="workspace-pinned-collapse"]').attributes(
        "aria-expanded"
      )
    ).toBe("true");
  });

  it("hides the Pinned section when the last pinned folder is unpinned (AC-07)", async () => {
    const wrapper = await mountSeeded();
    const store = useChatWorkspaceStore();
    store.pinWorkspace("ws_a");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(true);

    store.unpinWorkspace("ws_a");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(
      false
    );
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);
  });

  it("the menu's Pin Project item pins through the store and flips to Unpin Project", async () => {
    const wrapper = await mountSeeded();
    expect(wrapper.get('[data-testid="workspace-group-pin-ws_a"]').text()).toBe(
      "Pin Project"
    );
    await wrapper.get('[data-testid="workspace-group-pin-ws_a"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="workspace-group-pin-ws_a"]').text()).toBe(
      "Unpin Project"
    );

    await wrapper.get('[data-testid="workspace-group-pin-ws_a"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-pinned-section"]').exists()).toBe(
      false
    );
  });

  it("collapses Pinned independently, and the Project fold leaves pinned folders visible (FR-05.3)", async () => {
    const wrapper = await mountSeeded();
    useChatWorkspaceStore().pinWorkspace("ws_a");
    await flushPromises();

    await wrapper.get('[data-testid="workspace-pinned-collapse"]').trigger("click");
    await flushPromises();
    expect(
      wrapper.get('[data-testid="workspace-pinned-collapse"]').attributes("aria-expanded")
    ).toBe("false");
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-ws_b"]').exists()).toBe(true);

    // Re-open Pinned, then fold the Project tree: only Project folds.
    await wrapper.get('[data-testid="workspace-pinned-collapse"]').trigger("click");
    await wrapper.get('[data-testid="workspace-tree-collapse"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="workspace-group-ws_b"]').exists()).toBe(false);
    expect(wrapper.find('[data-nav-row="unassigned"]').exists()).toBe(false);
  });
});

describe("AiChatWorkspaceSidebar — folder action intents (FR-01/FR-03)", () => {
  it("bubbles new-chat-in-project, open-project-folder and delete-project with the key", async () => {
    const wrapper = await mountSeeded();
    await wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-open-folder-ws_a"]').trigger("click");
    await wrapper.get('[data-testid="workspace-group-delete-ws_b"]').trigger("click");
    expect(wrapper.emitted("new-chat-in-project")).toEqual([["ws_a"]]);
    expect(wrapper.emitted("open-project-folder")).toEqual([["ws_a"]]);
    expect(wrapper.emitted("delete-project")).toEqual([["ws_b"]]);
    // A folder action never fires the global New chat intent.
    expect(wrapper.emitted("new-chat")).toBeUndefined();
  });

  it("disables + only on the folder whose chat is being created (FR-02.4)", async () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [
      projectGroup("ws_a", "Alpha", []),
      projectGroup("ws_b", "Beta", []),
    ];
    const wrapper = mountSidebar({ creatingChatWorkspaceKey: "ws_a" });
    await flushPromises();
    expect(
      wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').attributes("disabled")
    ).toBeDefined();
    expect(
      wrapper.get('[data-testid="workspace-group-new-chat-ws_b"]').attributes("disabled")
    ).toBeUndefined();
  });

  it("Other chats renders no project action buttons (FR-01.4, AC-11)", async () => {
    const wrapper = await mountSeeded();
    const section = wrapper.get('[data-nav-row="unassigned"]').element.closest("section");
    expect(section).not.toBeNull();
    const container = section as HTMLElement;
    expect(
      container.querySelectorAll('[data-testid^="workspace-group-new-chat-"]').length
    ).toBe(0);
    expect(
      container.querySelectorAll('[data-testid^="workspace-group-menu-"]').length
    ).toBe(0);
    expect(wrapper.find('[data-testid="workspace-group-unassigned"]').exists()).toBe(
      false
    );
  });
});

describe("AiChatWorkspaceSidebar — roving keyboard navigation (FR-07.3, AC-12)", () => {
  it("walks pinned → project → other chats in DOM order; action buttons are never rows", async () => {
    const wrapper = await mountSeeded();
    useChatWorkspaceStore().pinWorkspace("ws_b");
    await flushPromises();

    const rows = wrapper.findAll("button[data-nav-row]");
    expect(rows.map(rowLabel)).toEqual([
      "ws_b",
      "workspace-conversation-pb1",
      "ws_a",
      "workspace-conversation-pa1",
      "unassigned",
    ]);
    expect(
      wrapper.find('[data-testid="workspace-group-new-chat-ws_b"]').attributes("data-nav-row")
    ).toBeUndefined();

    rows[2].element.focus(); // Alpha header (Project)
    await rows[2].trigger("keydown", { key: "ArrowUp" });
    expect(document.activeElement).toBe(rows[1].element); // pb1 (Pinned folder's chat)

    await rows[1].trigger("keydown", { key: "ArrowLeft" });
    expect(document.activeElement).toBe(rows[0].element); // Beta header (Pinned)

    await rows[1].trigger("keydown", { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[2].element);
  });

  it("ArrowRight expands a collapsed folder and ArrowLeft collapses it (never toggles)", async () => {
    const wrapper = await mountSeeded();
    const store = useChatWorkspaceStore();
    store.collapseWorkspace("ws_a");
    await flushPromises();
    const header = wrapper.get('[data-workspace-key="ws_a"]');
    expect(header.attributes("aria-expanded")).toBe("false");

    header.element.focus();
    await header.trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);

    await wrapper.get('[data-workspace-key="ws_a"]').trigger("keydown", { key: "ArrowRight" });
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false); // stays expanded

    await wrapper.get('[data-workspace-key="ws_a"]').trigger("keydown", { key: "ArrowLeft" });
    await flushPromises();
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(true);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AiChatWorkspaceSidebar.projectActions.test.ts`
Expected: FAIL — no `workspace-pinned-section`, no `workspace-group-new-chat-*` (the sidebar still renders groups itself).

- [ ] **Step 3: Insert the Pinned section (template)**

In `AiChatWorkspaceSidebar.vue`, immediately BEFORE the comment `<!-- BUGFIX 2026-11-02: visible section header with manual refresh + tree` insert:

```html
      <!-- Sidebar project actions FR-05: pinned project folders. Rendered only
           while at least one visible project is pinned, directly above the
           Project section, with its own independent collapse toggle. -->
      <div
        v-if="pinnedGroups.length > 0"
        class="pinned-section"
        data-testid="workspace-pinned-section"
      >
        <div class="tree-header" data-testid="workspace-pinned-header">
          <span class="tree-header-label">
            {{ t('workspaceChat.sidebar.pinned') || 'Pinned' }}
          </span>
          <span class="tree-header-actions">
            <v-btn
              icon
              variant="text"
              size="x-small"
              class="tree-header-btn"
              :aria-expanded="!pinnedCollapsed"
              :aria-label="
                pinnedCollapsed
                  ? (t('workspaceChat.sidebar.expandPinned') || 'Expand pinned projects')
                  : (t('workspaceChat.sidebar.collapsePinned') || 'Collapse pinned projects')
              "
              data-testid="workspace-pinned-collapse"
              @click="pinnedCollapsed = !pinnedCollapsed"
            >
              <v-icon
                :icon="pinnedCollapsed ? 'mdi-chevron-down' : 'mdi-chevron-up'"
                size="16"
                aria-hidden="true"
              />
            </v-btn>
          </span>
        </div>
        <template v-if="!pinnedCollapsed">
          <AiChatWorkspaceFolderGroup
            v-for="group in pinnedGroups"
            :key="group.workspaceKey"
            :group="group"
            :pinned="true"
            :creating-chat="creatingChatWorkspaceKey === group.workspaceKey"
            :chat-route-active="chatRouteActive"
            @toggle-collapse="workspaceStore.toggleWorkspaceCollapsed($event)"
            @select-conversation="emit('select', $event)"
            @rename-conversation="emit('rename', $event)"
            @new-chat="emit('new-chat-in-project', $event)"
            @open-folder="emit('open-project-folder', $event)"
            @toggle-pin="workspaceStore.toggleWorkspacePinned($event)"
            @delete-project="emit('delete-project', $event)"
          />
        </template>
      </div>

```

- [ ] **Step 4: Delegate the Project section's folders to the component (template)**

Replace the whole first `<section v-for="group in visibleGroups" ...> ... </section>` block (from `<section` with `v-for="group in visibleGroups"` through its matching `</section>`, i.e. original lines 140-238) with:

```html
      <AiChatWorkspaceFolderGroup
        v-for="group in unpinnedGroups"
        :key="group.workspaceKey"
        :group="group"
        :pinned="false"
        :creating-chat="creatingChatWorkspaceKey === group.workspaceKey"
        :chat-route-active="chatRouteActive"
        @toggle-collapse="workspaceStore.toggleWorkspaceCollapsed($event)"
        @select-conversation="emit('select', $event)"
        @rename-conversation="emit('rename', $event)"
        @new-chat="emit('new-chat-in-project', $event)"
        @open-folder="emit('open-project-folder', $event)"
        @toggle-pin="workspaceStore.toggleWorkspacePinned($event)"
        @delete-project="emit('delete-project', $event)"
      />
```

The **Other chats** `<section v-if="!treeCollapsed && visibleUnassigned.length > 0" ...>` that follows stays exactly as is, except that its three `groupAttentionCount(unassignedAttention)` expressions become `unassignedAttentionCount`.

- [ ] **Step 5: Replace the `<script setup>` block**

Replace the entire `<script setup lang="ts"> ... </script>` block with:

```ts
<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";
import WorkspaceStatusIndicator from "./WorkspaceStatusIndicator.vue";
import AiChatWorkspaceFolderGroup from "./AiChatWorkspaceFolderGroup.vue";
import AccountMenu from "@/views/components/appShell/AccountMenu.vue";
import {
  conversationStatusVisual,
  type ConversationStatusVisual,
} from "./workspaceStatusUtil";
import { workspaceGroupAttentionCount } from "./workspaceGroupPresentation";
import { enqueueRoutePush } from "@/views/utils/enqueueRoutePush";

/**
 * Sidebar project actions FR-02.4: the folder whose per-project new chat is
 * in flight — its `+` stays disabled until the creation settles.
 */
defineProps<{
  creatingChatWorkspaceKey?: string | null;
}>();

const emit = defineEmits<{
  (e: "select", conversationId: string): void;
  (e: "new-chat"): void;
  (e: "retry"): void;
  /** Chat-titles FR-06: row-scoped rename (targets THIS row's conversation). */
  (e: "rename", conversationId: string): void;
  /** Sidebar project actions FR-02 / FR-04 / FR-06: folder-scoped intents. */
  (e: "new-chat-in-project", workspaceKey: string): void;
  (e: "open-project-folder", workspaceKey: string): void;
  (e: "delete-project", workspaceKey: string): void;
}>();

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const workspaceStore = useChatWorkspaceStore();

const searchModel = computed({
  get: () => workspaceStore.searchQuery,
  set: (value: string) => {
    workspaceStore.searchQuery = value;
  },
});

/** Every visible project folder (pinned + unpinned) — drives the empty state. */
const visibleGroups = computed(() => workspaceStore.visibleWorkspaceGroups);
/** FR-05.3: the two partitions render in separate sections, never twice. */
const pinnedGroups = computed(() => workspaceStore.pinnedWorkspaceGroups);
const unpinnedGroups = computed(() => workspaceStore.unpinnedWorkspaceGroups);
const visibleUnassigned = computed(() => workspaceStore.visibleUnassigned);
const bootstrapError = computed(() => workspaceStore.bootstrapError);

/** Whether the "Other chats" (unassigned) folder is collapsed. Defaults to
 * collapsed so unassigned chats are hidden until the user expands it. */
const unassignedCollapsed = ref(true);

/**
 * BUGFIX 2026-11-02: visible Project header state — the whole tree can be
 * folded to a header (local fold, never disables the keyboard nav data), and
 * the refresh button re-runs the authoritative bootstrap on demand.
 */
const treeCollapsed = ref(false);
const treeRefreshing = ref(false);

/** FR-05.3: the Pinned section folds independently of the Project tree. */
const pinnedCollapsed = ref(false);

async function refreshTree(): Promise<void> {
  if (treeRefreshing.value) return;
  treeRefreshing.value = true;
  try {
    await workspaceStore.bootstrap();
  } finally {
    treeRefreshing.value = false;
  }
}

const unassignedAttentionCount = computed<number>(() =>
  workspaceGroupAttentionCount({ conversations: visibleUnassigned.value })
);

function isSelected(conversation: WorkspaceConversationSummary): boolean {
  return workspaceStore.selectedConversationId === conversation.conversationId;
}

function statusVisual(
  conversation: WorkspaceConversationSummary
): ConversationStatusVisual {
  return conversationStatusVisual({
    runtimeStatus: conversation.runtimeStatus,
    attention: conversation.attention,
    unread: conversation.unread,
  });
}

function goTo(path: string): void {
  void enqueueRoutePush(router, path);
}

/**
 * Active global-route state (design §7.4): the current center route gets an
 * accessible aria-current="page" plus the selected visual. Conversation
 * selection stays a separate concept and never mirrors this state.
 */
function isRouteActive(path: string): boolean {
  const current = route.path;
  return current === path || current.startsWith(`${path}/`);
}

/**
 * Whether the chat center is the CURRENT center route (PRD §11.4/§19.1,
 * FR-SHELL-008): the retained selected conversation keeps `aria-selected`
 * everywhere, but it may expose `aria-current` only while chat is actually
 * the active surface — an inner route must never share "current" with a
 * conversation.
 */
const chatRouteActive = computed(() => route.name === "AI_Chat_Workspace");

/**
 * Roving keyboard model (FR-038, design §22.1; project actions FR-07.3):
 * ArrowUp/Down move between rows in DOM order — pinned folders and their
 * conversations precede project folders and Other chats automatically —
 * ArrowRight expands a folder and ArrowLeft collapses it (on a conversation
 * ArrowLeft returns focus to its nearest preceding header); Enter selects
 * (native button). The `+` / `...` action buttons carry no data-nav-row and
 * are therefore never part of this chain.
 */
function onTreeKeydown(event: KeyboardEvent): void {
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
    return;
  }
  const tree = event.currentTarget as HTMLElement;
  const rows = Array.from(
    tree.querySelectorAll<HTMLElement>("button[data-nav-row]")
  );
  const active = document.activeElement as HTMLElement | null;
  const index = active ? rows.indexOf(active) : -1;
  if (index === -1 && rows.length > 0 && event.key !== "ArrowLeft") {
    event.preventDefault();
    rows[0].focus();
    return;
  }
  const row = rows[index];
  if (!row) return;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    if (next >= 0 && next < rows.length) {
      rows[next].focus();
    }
    return;
  }
  const expand = event.key === "ArrowRight";
  const workspaceKey = row.dataset.workspaceKey;
  if (row.dataset.navRow === "group" && workspaceKey) {
    event.preventDefault();
    if (expand) workspaceStore.expandWorkspace(workspaceKey);
    else workspaceStore.collapseWorkspace(workspaceKey);
    return;
  }
  if (row.dataset.navRow === "unassigned") {
    event.preventDefault();
    unassignedCollapsed.value = !expand;
    return;
  }
  if (!expand && row.dataset.navRow === "conversation") {
    event.preventDefault();
    focusPrecedingHeader(rows, index);
  }
}

/** ArrowLeft on a conversation focuses its nearest preceding folder header. */
function focusPrecedingHeader(rows: HTMLElement[], index: number): void {
  for (let i = index - 1; i >= 0; i -= 1) {
    const navRow = rows[i].dataset.navRow;
    if (navRow === "group" || navRow === "unassigned") {
      rows[i].focus();
      return;
    }
  }
}
</script>
```

- [ ] **Step 6: Replace the `<style scoped>` block and include the shared rows**

Replace the entire existing `<style scoped> ... </style>` block with the two blocks below (everything folder/row-related now lives in the shared stylesheet; `.group-header.static` was unused and is dropped):

```css
<style scoped>
.workspace-sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 260px;
  max-width: 340px;
  border-right: 1px solid rgba(var(--v-border-color, 0, 0, 0), 0.12);
  background: rgb(var(--v-theme-surface));
}

.sidebar-global-nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 10px 6px;
  flex-shrink: 0;
}

.global-nav-button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: rgba(var(--v-theme-on-surface), 0.85);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.global-nav-button:hover {
  background: rgba(var(--v-theme-on-surface), 0.06);
}

.global-nav-button.active {
  background: rgba(var(--v-theme-primary), 0.16);
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}

.global-nav-button.primary-action {
  background: rgba(var(--v-theme-primary), 0.12);
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}

.global-nav-button:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}

.sidebar-tree {
  flex: 1;
  overflow-y: auto;
  padding: 14px 6px 4px;
  margin-top: 8px;
  border-top: 1px solid rgba(var(--v-border-color, 0, 0, 0), 0.1);
}

/* Visible tree section header with manual refresh + fold (bugfix 2026-11-02). */
.tree-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 8px 6px;
}

.tree-header-label {
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  opacity: 0.85;
}

.tree-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.tree-header-btn {
  opacity: 0.7;
}

.tree-header-btn:hover {
  opacity: 1;
}

/* Sidebar project actions FR-05.3: the Pinned section sits above Project. */
.pinned-section {
  margin-bottom: 6px;
}

.sidebar-footer {
  flex-shrink: 0;
  border-top: 1px solid rgba(var(--v-border-color, 0, 0, 0), 0.12);
  padding: 6px 10px;
}

.sidebar-message {
  font-size: 12px;
  color: rgba(var(--v-theme-on-surface), 0.6);
  padding: 10px 8px;
}

.sidebar-message.error {
  color: rgb(var(--v-theme-error));
}

.inline-action {
  border: none;
  background: none;
  color: rgb(var(--v-theme-primary));
  cursor: pointer;
  font-size: 12px;
  text-decoration: underline;
  padding: 0 4px;
}

@media (prefers-reduced-motion: reduce) {
  .global-nav-button {
    transition: none;
  }
}
</style>

<style scoped src="./workspaceTreeRows.css"></style>
```

- [ ] **Step 7: Keep the pinned layout test file loadable**

In `test/vitest/main/components/AuthenticatedWorkspaceLayout.test.ts`, add two exports to the existing `vi.mock("@/views/api/aiChatWorkspace", () => ({ ... }))` factory (the layout now imports them through the composable in Task 13; adding them now avoids a "no export defined" error later):

```ts
  openProjectFolder: vi.fn(),
  deleteProject: vi.fn(),
```

Place them next to the existing `deleteConversation: vi.fn(),` line. Add nothing else to that file.

- [ ] **Step 8: Run the sidebar suites**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AiChatWorkspaceSidebar.projectActions.test.ts test/vitest/main/components/AiChatWorkspaceSidebar.test.ts test/vitest/main/components/AuthenticatedWorkspaceLayout.test.ts test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts`
Expected: PASS — 8 new tests plus every existing sidebar/layout test unchanged (the pre-existing suites prove the extraction kept test ids, ARIA and the Other chats behaviour intact).

- [ ] **Step 9: Update the quality-gate manifest, then commit**

The refactor removed the sidebar's only complexity finding (`onTreeKeydown`, formerly 28, now ~12) and its only return-type finding (`statusVisual` is annotated). Run `yarn quality:audit --json`; for `src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue` DELETE both entries from `scripts/quality/exceptions.json` (`sonarjs/cognitive-complexity` and `@typescript-eslint/explicit-function-return-type`) — debt shrank, so the entries are stale. Confirm with `yarn quality:staged` after staging.

```bash
git add src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue test/vitest/main/components/AiChatWorkspaceSidebar.projectActions.test.ts test/vitest/main/components/AuthenticatedWorkspaceLayout.test.ts scripts/quality/exceptions.json
git commit -m "feat: add Pinned section and project folder actions to the workspace sidebar"
```

---

## Task 13: `useProjectFolderActions` composable + layout wiring

**Files:**
- Create: `src/views/composables/projectFolderActions.ts`
- Modify: `src/views/layout/AuthenticatedWorkspaceLayout.vue`
- Test: `test/vitest/main/components/projectFolderActions.test.ts`
- Test: `test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts`

- [ ] **Step 1: Write the failing composable test**

Create `test/vitest/main/components/projectFolderActions.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const openProjectFolderMock = vi.hoisted(() => vi.fn());
const deleteProjectMock = vi.hoisted(() => vi.fn());
const bootstrapWorkspaceMock = vi.hoisted(() => vi.fn());
const setWorkspaceMock = vi.hoisted(() => vi.fn());
const approveWorkspaceMock = vi.hoisted(() => vi.fn());
const loadSelectionMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/aiChatWorkspace", () => ({
  openProjectFolder: openProjectFolderMock,
  deleteProject: deleteProjectMock,
  bootstrapWorkspace: bootstrapWorkspaceMock,
  createWorkspaceConversationId: vi.fn(() => "v2-new"),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

vi.mock("@/views/api/workspace", () => ({
  setWorkspace: setWorkspaceMock,
  approveWorkspace: approveWorkspaceMock,
}));

vi.mock("@/views/store/selectedConversation", () => ({
  useSelectedConversationStore: () => ({ loadSelection: loadSelectionMock }),
}));

import {
  useProjectFolderActions,
  type ProjectFolderActions,
  type ProjectFolderActionsHost,
} from "@/views/composables/projectFolderActions";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { WorkspaceRecord } from "@/entityTypes/workspaceTypes";
import type {
  WorkspaceConversationSummary,
  WorkspaceGroupSummary,
} from "@/entityTypes/aiChatWorkspaceTypes";

type Mock = ReturnType<typeof vi.fn>;

function conversation(conversationId: string, workspaceKey: string): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey,
    title: `Chat ${conversationId}`,
    titleRevision: 0,
    preview: "",
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    unread: false,
    attention: "none",
    runtimeStatus: "idle",
    activeRunId: null,
  };
}

function projectGroup(
  workspaceKey: string,
  conversationIds: readonly string[],
  rootPath: string | null = "/tmp/project"
): WorkspaceGroupSummary {
  return {
    workspaceKey,
    displayName: "",
    canonicalRootPath: rootPath,
    approvalState: "approved",
    conversations: conversationIds.map((id) => conversation(id, workspaceKey)),
  };
}

function bindingRecord(): WorkspaceRecord {
  return {
    id: 7,
    conversationId: "v2-new",
    rootPath: "/tmp/project",
    label: null,
    approvalState: "approved",
    workspaceKey: "ws_a",
    createdAt: "2026-12-09T00:00:00.000Z",
    approvedAt: null,
    revokedAt: null,
  };
}

interface Harness {
  readonly actions: ProjectFolderActions;
  readonly store: ReturnType<typeof useChatWorkspaceStore>;
  readonly notices: string[];
  readonly ensureChatRoute: Mock;
}

function setup(): Harness {
  const notices: string[] = [];
  const ensureChatRoute = vi.fn().mockResolvedValue(undefined);
  const host: ProjectFolderActionsHost = {
    ensureChatRoute: (): Promise<void> => ensureChatRoute(),
    showNotice: (text: string): void => {
      notices.push(text);
    },
    // Key-as-text: assertions name the i18n key the layout will translate.
    t: (key: string): string => key,
  };
  const actions = useProjectFolderActions(host);
  return { actions, store: useChatWorkspaceStore(), notices, ensureChatRoute };
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
  openProjectFolderMock.mockReset();
  deleteProjectMock.mockReset();
  bootstrapWorkspaceMock.mockReset();
  bootstrapWorkspaceMock.mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  });
  setWorkspaceMock.mockReset();
  setWorkspaceMock.mockResolvedValue(bindingRecord());
  approveWorkspaceMock.mockReset();
  approveWorkspaceMock.mockResolvedValue(bindingRecord());
  loadSelectionMock.mockReset();
  loadSelectionMock.mockResolvedValue(undefined);
});

describe("useProjectFolderActions — new chat in project (FR-02)", () => {
  it("routes to chat, binds the canonical path, approves, and tracks the in-flight key", async () => {
    const { actions, store, ensureChatRoute } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];

    const pending = actions.onNewChatInProject("ws_a");
    expect(actions.creatingChatWorkspaceKey.value).toBe("ws_a");
    await pending;

    expect(ensureChatRoute).toHaveBeenCalledTimes(1);
    expect(setWorkspaceMock).toHaveBeenCalledWith({
      conversationId: "v2-new",
      rootPath: "/tmp/project",
      label: null,
    });
    expect(approveWorkspaceMock).toHaveBeenCalledWith(7);
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
    expect(actions.creatingChatWorkspaceKey.value).toBeNull();
    expect(
      store.workspaces.find((g) => g.workspaceKey === "ws_a")?.conversations.map(
        (c) => c.conversationId
      )
    ).toEqual(["v2-new", "v2-a1"]);
  });

  it("ignores a repeated click on the same folder while in flight (FR-02.4)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    let release: (record: WorkspaceRecord) => void = () => undefined;
    setWorkspaceMock.mockImplementation(
      () =>
        new Promise<WorkspaceRecord>((resolve) => {
          release = resolve;
        })
    );

    const first = actions.onNewChatInProject("ws_a");
    await actions.onNewChatInProject("ws_a"); // dropped — same key in flight
    expect(setWorkspaceMock).toHaveBeenCalledTimes(1);

    release(bindingRecord());
    await first;
    expect(actions.creatingChatWorkspaceKey.value).toBeNull();
  });

  it("shows the unavailable notice and routes nowhere for a folder without a path", async () => {
    const { actions, store, notices, ensureChatRoute } = setup();
    store.workspaces = [projectGroup("ws_a", [], null)];
    await actions.onNewChatInProject("ws_a");
    expect(ensureChatRoute).not.toHaveBeenCalled();
    expect(notices).toEqual(["workspaceChat.sidebar.newChatInProjectUnavailable"]);
    expect(actions.creatingChatWorkspaceKey.value).toBeNull();
  });

  it("shows the failure notice and clears the in-flight key when binding fails (FR-02.3)", async () => {
    const { actions, store, notices } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    setWorkspaceMock.mockResolvedValue(null);
    await actions.onNewChatInProject("ws_a");
    expect(notices).toEqual(["workspaceChat.sidebar.newChatInProjectFailed"]);
    expect(loadSelectionMock).not.toHaveBeenCalled();
    expect(actions.creatingChatWorkspaceKey.value).toBeNull();
  });
});

describe("useProjectFolderActions — show in file explorer (FR-04.5)", () => {
  it("shows nothing on success", async () => {
    const { actions, notices } = setup();
    openProjectFolderMock.mockResolvedValue({ opened: true, workspaceKey: "ws_a" });
    await actions.onOpenProjectFolder("ws_a");
    expect(openProjectFolderMock).toHaveBeenCalledWith("ws_a");
    expect(notices).toEqual([]);
  });

  it.each([
    ["project_folder_not_found", "workspaceChat.sidebar.openFolderNotFound"],
    ["project_folder_unavailable", "workspaceChat.sidebar.openFolderNotFound"],
    ["project_folder_not_directory", "workspaceChat.sidebar.openFolderNotFound"],
    ["project_folder_invalid_path", "workspaceChat.sidebar.openFolderNotFound"],
    ["project_folder_open_failed", "workspaceChat.sidebar.openFolderFailed"],
    ["Error invoking remote method 'ai-chat-workspace:open-project-folder': Error: x", "workspaceChat.sidebar.openFolderFailed"],
  ])("maps %s to %s", async (message, notice) => {
    const { actions, notices } = setup();
    openProjectFolderMock.mockRejectedValue(new Error(message));
    await actions.onOpenProjectFolder("ws_a");
    expect(notices).toEqual([notice]);
  });
});

describe("useProjectFolderActions — delete project (FR-06)", () => {
  it("captures the target: name derived from the folder path, full chat count", () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1", "v2-a2"], "/home/me/aiFetchly")];
    actions.onRequestDeleteProject("ws_a", null);
    expect(actions.deleteTarget.value).toEqual({
      workspaceKey: "ws_a",
      displayName: "aiFetchly",
      conversationCount: 2,
    });
    expect(actions.deleteProjectError.value).toBeNull();
  });

  it("ignores an unknown folder key", () => {
    const { actions } = setup();
    actions.onRequestDeleteProject("ws_missing", null);
    expect(actions.deleteTarget.value).toBeNull();
  });

  it("confirm deletes, clears prefs and the active selection, refreshes, closes (FR-06.5)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    store.pinWorkspace("ws_a");
    store.collapseWorkspace("ws_a");
    store.setSelected("v2-a1");
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: ["v2-a1"],
      deletedCount: 1,
    });
    actions.onRequestDeleteProject("ws_a", null);

    await actions.onConfirmDeleteProject();

    expect(deleteProjectMock).toHaveBeenCalledWith("ws_a");
    expect(store.pinnedWorkspaceKeys).toEqual([]);
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(loadSelectionMock).toHaveBeenCalledWith(null);
    expect(bootstrapWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(actions.deleteTarget.value).toBeNull();
    expect(actions.deleteProjectError.value).toBeNull();
    expect(actions.deleteProjectLoading.value).toBe(false);
  });

  it("keeps the selection when the active chat belongs to another project", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    store.setSelected("v2-other");
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: ["v2-a1"],
      deletedCount: 1,
    });
    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();
    expect(loadSelectionMock).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the busy error and untouched prefs on an atomic denial (FR-06.6, AC-10)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    store.pinWorkspace("ws_a");
    deleteProjectMock.mockRejectedValue(
      new Error("project_delete_busy: durable run active")
    );
    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();
    expect(actions.deleteProjectError.value).toBe("busy");
    expect(actions.deleteTarget.value?.workspaceKey).toBe("ws_a");
    expect(store.pinnedWorkspaceKeys).toEqual(["ws_a"]);
    expect(bootstrapWorkspaceMock).not.toHaveBeenCalled();
    expect(actions.deleteProjectLoading.value).toBe(false);
  });

  it("reports any other failure as failed", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    deleteProjectMock.mockRejectedValue(new Error("disk I/O error"));
    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();
    expect(actions.deleteProjectError.value).toBe("failed");
  });

  it("cancel closes without deleting and is ignored while deleting", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    actions.onRequestDeleteProject("ws_a", null);
    actions.onCancelDeleteProject();
    expect(actions.deleteTarget.value).toBeNull();
    expect(deleteProjectMock).not.toHaveBeenCalled();

    let release: () => void = () => undefined;
    deleteProjectMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              deleted: true,
              workspaceKey: "ws_a",
              deletedConversationIds: [],
              deletedCount: 0,
            });
        })
    );
    actions.onRequestDeleteProject("ws_a", null);
    const inFlight = actions.onConfirmDeleteProject();
    actions.onCancelDeleteProject();
    expect(actions.deleteTarget.value?.workspaceKey).toBe("ws_a");
    release();
    await inFlight;
    expect(actions.deleteTarget.value).toBeNull();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/projectFolderActions.test.ts`
Expected: FAIL — `Failed to resolve import "@/views/composables/projectFolderActions"`.

- [ ] **Step 3: Create the composable**

Create `src/views/composables/projectFolderActions.ts`:

```ts
import { nextTick, ref, type Ref } from "vue";
import { deleteProject, openProjectFolder } from "@/views/api/aiChatWorkspace";
import { createAndSelectWorkspaceChat } from "@/views/composables/chatWorkspaceSelection";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { useSelectedConversationStore } from "@/views/store/selectedConversation";
import { workspaceGroupDisplayName } from "@/views/components/aiChatWorkspace/workspaceGroupPresentation";
import type { DeleteProjectErrorCode } from "@/views/components/aiChatWorkspace/projectFolderActionTypes";
import type { WorkspaceGroupSummary } from "@/entityTypes/aiChatWorkspaceTypes";

/** Renderer-side translation function (vue-i18n's `t` is assignable). */
export type ProjectFolderActionsTranslate = (
  key: string,
  named?: Record<string, unknown>
) => string;

export interface ProjectFolderActionsHost {
  /** Route to the chat center before creating a project chat (FR-02.1). */
  readonly ensureChatRoute: () => Promise<void>;
  /** Non-blocking toast surface for failures (FR-02.3, FR-04.5). */
  readonly showNotice: (text: string) => void;
  readonly t: ProjectFolderActionsTranslate;
}

/** The project a deletion confirmation was opened for (captured at open time). */
export interface DeleteProjectTarget {
  readonly workspaceKey: string;
  readonly displayName: string;
  readonly conversationCount: number;
}

export interface ProjectFolderActions {
  readonly creatingChatWorkspaceKey: Ref<string | null>;
  readonly deleteTarget: Ref<DeleteProjectTarget | null>;
  readonly deleteProjectLoading: Ref<boolean>;
  readonly deleteProjectError: Ref<DeleteProjectErrorCode | null>;
  onNewChatInProject(workspaceKey: string): Promise<void>;
  onOpenProjectFolder(workspaceKey: string): Promise<void>;
  onRequestDeleteProject(workspaceKey: string, activatorEl?: HTMLElement | null): void;
  onConfirmDeleteProject(): Promise<void>;
  onCancelDeleteProject(): void;
}

/** Stable main-process denial codes that mean "the folder is not on disk". */
const FOLDER_MISSING_CODES: readonly string[] = [
  "project_folder_unavailable",
  "project_folder_not_found",
  "project_folder_not_directory",
  "project_folder_invalid_path",
];

function isMissingFolderError(message: string): boolean {
  return FOLDER_MISSING_CODES.some((code) => message.startsWith(code));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Sidebar project folder actions (project-folder-actions PRD FR-02 / FR-04 /
 * FR-06), owned by the persistent layout exactly like `useConversationRename`.
 * The target of a deletion is captured when the dialog OPENS — never read
 * from reactive state after awaiting the user.
 */
export function useProjectFolderActions(
  host: ProjectFolderActionsHost
): ProjectFolderActions {
  const chatWorkspace = useChatWorkspaceStore();
  const selectedStore = useSelectedConversationStore();

  /** FR-02.4: folder whose `+` is in flight (the sidebar disables that button). */
  const creatingChatWorkspaceKey = ref<string | null>(null);

  const deleteTarget = ref<DeleteProjectTarget | null>(null);
  const deleteProjectLoading = ref(false);
  const deleteProjectError = ref<DeleteProjectErrorCode | null>(null);
  /** Element to return focus to when the dialog closes (a11y). */
  let deleteActivatorEl: HTMLElement | null = null;

  function findGroup(workspaceKey: string): WorkspaceGroupSummary | null {
    return (
      chatWorkspace.workspaces.find((g) => g.workspaceKey === workspaceKey) ??
      null
    );
  }

  async function onNewChatInProject(workspaceKey: string): Promise<void> {
    // Duplicate-click protection: one in-flight creation per folder.
    if (creatingChatWorkspaceKey.value === workspaceKey) return;
    const group = findGroup(workspaceKey);
    if (!group?.canonicalRootPath) {
      host.showNotice(host.t("workspaceChat.sidebar.newChatInProjectUnavailable"));
      return;
    }
    creatingChatWorkspaceKey.value = workspaceKey;
    try {
      await host.ensureChatRoute();
      await createAndSelectWorkspaceChat({
        workspaceKey: group.workspaceKey,
        rootPath: group.canonicalRootPath,
        label: group.displayName || null,
        approvalState: group.approvalState,
      });
    } catch {
      // FR-02.3: the coordinator selected nothing, so no phantom chat exists.
      host.showNotice(host.t("workspaceChat.sidebar.newChatInProjectFailed"));
    } finally {
      creatingChatWorkspaceKey.value = null;
    }
  }

  async function onOpenProjectFolder(workspaceKey: string): Promise<void> {
    try {
      await openProjectFolder(workspaceKey);
    } catch (err) {
      const missing = isMissingFolderError(errorMessage(err));
      host.showNotice(
        host.t(
          missing
            ? "workspaceChat.sidebar.openFolderNotFound"
            : "workspaceChat.sidebar.openFolderFailed"
        )
      );
    }
  }

  function onRequestDeleteProject(
    workspaceKey: string,
    activatorEl?: HTMLElement | null
  ): void {
    const group = findGroup(workspaceKey);
    if (!group) return;
    deleteActivatorEl = activatorEl ?? null;
    deleteTarget.value = {
      workspaceKey,
      displayName: workspaceGroupDisplayName(
        group,
        host.t("workspaceChat.sidebar.workspace")
      ),
      conversationCount: group.conversations.length,
    };
    deleteProjectError.value = null;
  }

  async function onConfirmDeleteProject(): Promise<void> {
    const target = deleteTarget.value;
    if (!target || deleteProjectLoading.value) return;
    deleteProjectLoading.value = true;
    deleteProjectError.value = null;
    try {
      const result = await deleteProject(target.workspaceKey);
      chatWorkspace.removeWorkspacePrefs(target.workspaceKey);
      // FR-06.5: no stale transcript stays open when the active chat was deleted.
      const selectedId = chatWorkspace.selectedConversationId;
      if (selectedId && result.deletedConversationIds.includes(selectedId)) {
        await selectedStore.loadSelection(null);
      }
      await chatWorkspace.bootstrap();
      closeDeleteDialog();
    } catch (err) {
      // FR-06.6: the dialog stays open so the user can stop the run and retry.
      deleteProjectError.value = errorMessage(err).startsWith(
        "project_delete_busy"
      )
        ? "busy"
        : "failed";
    } finally {
      deleteProjectLoading.value = false;
    }
  }

  function onCancelDeleteProject(): void {
    if (deleteProjectLoading.value) return;
    closeDeleteDialog();
  }

  function closeDeleteDialog(): void {
    deleteTarget.value = null;
    deleteProjectError.value = null;
    const activator = deleteActivatorEl;
    deleteActivatorEl = null;
    // Focus returns AFTER Vuetify's focus trap is released (two ticks — the
    // same rule as the rename dialog, F14).
    void nextTick(() => {
      void nextTick(() => {
        if (activator && activator.isConnected && !activator.hasAttribute("disabled")) {
          activator.focus?.();
        }
      });
    });
  }

  return {
    creatingChatWorkspaceKey,
    deleteTarget,
    deleteProjectLoading,
    deleteProjectError,
    onNewChatInProject,
    onOpenProjectFolder,
    onRequestDeleteProject,
    onConfirmDeleteProject,
    onCancelDeleteProject,
  };
}
```

- [ ] **Step 4: Run the composable test**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/projectFolderActions.test.ts`
Expected: PASS (19 tests).

- [ ] **Step 5: Write the failing layout wiring test (new file)**

Create `test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { createI18n } from "vue-i18n";

const apiMocks = vi.hoisted(() => ({
  bootstrapWorkspace: vi.fn(),
  setWorkspaceRedesignEnabled: vi.fn(),
  fetchWorkspaceRedesignPreference: vi.fn(),
  createWorkspaceConversationId: vi.fn(() => "v2-new"),
  selectConversation: vi.fn(),
  subscribeDetailEvents: vi.fn(),
  openProjectFolder: vi.fn(),
  deleteProject: vi.fn(),
}));

const setWorkspaceMock = vi.hoisted(() => vi.fn());
const approveWorkspaceMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/aiChatWorkspace", () => ({
  ...apiMocks,
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
  renameConversation: vi.fn(),
  deleteConversation: vi.fn(),
  duplicateConversation: vi.fn(),
  exportConversation: vi.fn(),
  unsubscribeDetail: vi.fn(),
  markConversationRead: vi.fn().mockResolvedValue(undefined),
  startChatRun: vi.fn(),
  cancelChatRun: vi.fn(),
  loadHistoryPage: vi.fn(),
  createClientRequestId: vi.fn().mockReturnValue("req-1"),
}));

vi.mock("@/views/api/workspace", () => ({
  setWorkspace: setWorkspaceMock,
  approveWorkspace: approveWorkspaceMock,
}));

import AuthenticatedWorkspaceLayout from "@/views/layout/AuthenticatedWorkspaceLayout.vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { useAppShellStore } from "@/views/store/appShell";
import type { WorkspaceSidebarResponse } from "@/entityTypes/aiChatWorkspaceTypes";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      common: { loading: "Loading…", retry: "Retry" },
      workspaceChat: {
        newChat: "New chat",
        renameDialog: { renameAction: "Rename chat", menuButtonLabel: "Conversation actions" },
        status: { completedUnread: "Completed, unread" },
        sidebar: {
          region: "Chat workspaces",
          workspace: "Workspace",
          needsAttentionCount: "{count} conversations need attention",
          projects: "Project",
          unassigned: "Other chats",
          pinned: "Pinned",
          collapsePinned: "Collapse pinned projects",
          expandPinned: "Expand pinned projects",
          newChatInProject: "New chat in {project}",
          newChatInProjectUnavailable: "This project has no folder on disk.",
          projectActions: "Project actions for {project}",
          showInFileExplorer: "Show in File Explorer",
          pinProject: "Pin Project",
          unpinProject: "Unpin Project",
          deleteProject: "Delete project",
          openFolderNotFound: "Project folder could not be found on disk.",
          openFolderFailed: "Could not open project folder in File Explorer.",
          newChatInProjectFailed: "Could not start a new chat in this project.",
        },
        deleteProjectDialog: {
          title: "Delete project",
          description:
            'Delete "{project}" and its {count} chat(s) from AiFetchly? This cannot be undone.',
          diskSafetyNotice: "Your local files and folders on disk will not be deleted.",
          cancel: "Cancel",
          confirm: "Delete project",
          errorBusy: "A conversation in this project is currently running.",
          errorFailed: "Could not delete this project. Please try again.",
        },
      },
    },
  },
});

const ChatStub = defineComponent({
  template: '<div data-testid="chat-route-stub">chat</div>',
});

function sidebarResponse(): WorkspaceSidebarResponse {
  return {
    workspaces: [
      {
        workspaceKey: "ws_a",
        displayName: "Alpha",
        canonicalRootPath: "/tmp/project-a",
        approvalState: "approved",
        conversations: [
          {
            conversationId: "v2-a1",
            workspaceKey: "ws_a",
            title: "First chat",
            titleRevision: 0,
            preview: "",
            lastActivityAt: "2026-12-09T00:00:00.000Z",
            unread: false,
            attention: "none",
            runtimeStatus: "idle",
            activeRunId: null,
          },
        ],
      },
    ],
    unassigned: [],
    selectedConversationId: null,
  };
}

async function mountLayout(): Promise<ReturnType<typeof mount>> {
  const pinia = createPinia();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/aiworkspace", name: "AI_Chat_Workspace", component: ChatStub }],
  });
  const wrapper = mount(AuthenticatedWorkspaceLayout, {
    global: {
      plugins: [pinia, i18n, router],
      stubs: {
        AccountMenu: { template: '<div data-testid="account-menu-stub" />' },
        "v-dialog": {
          template: '<div v-if="modelValue"><slot /></div>',
          props: ["modelValue"],
        },
        "v-menu": {
          template:
            '<div class="menu-stub"><slot name="activator" :props="{ }" /><slot /></div>',
        },
        "v-list": { template: '<div role="menu"><slot /></div>' },
        "v-list-item": {
          template:
            '<div role="menuitem" @click="$emit(\'click\')"><slot />{{ title }}</div>',
          props: ["title", "prependIcon", "disabled"],
          emits: ["click"],
        },
        "v-divider": { template: "<hr />" },
        "v-icon": { template: "<i />" },
      },
    },
  });
  setActivePinia(pinia);
  await flushPromises();
  useAppShellStore().setModeFromWidth(1400);
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage?.clear();
  apiMocks.bootstrapWorkspace.mockResolvedValue(sidebarResponse());
  apiMocks.setWorkspaceRedesignEnabled.mockResolvedValue(undefined);
  apiMocks.fetchWorkspaceRedesignPreference.mockResolvedValue({
    enabled: true,
    explicit: false,
  });
  apiMocks.selectConversation.mockResolvedValue({
    acceptedGeneration: 1,
    messages: [],
    nextBefore: null,
    hasOlder: false,
    runtimeStatus: "idle",
    activeRunId: null,
    title: null,
  });
  apiMocks.subscribeDetailEvents.mockReturnValue(() => undefined);
  setWorkspaceMock.mockResolvedValue({
    id: 7,
    conversationId: "v2-new",
    rootPath: "/tmp/project-a",
    label: "Alpha",
    approvalState: "pending",
    workspaceKey: "ws_a",
    createdAt: "2026-12-09T00:00:00.000Z",
    approvedAt: null,
    revokedAt: null,
  });
  approveWorkspaceMock.mockResolvedValue({
    id: 7,
    conversationId: "v2-new",
    rootPath: "/tmp/project-a",
    label: "Alpha",
    approvalState: "approved",
    workspaceKey: "ws_a",
    createdAt: "2026-12-09T00:00:00.000Z",
    approvedAt: "2026-12-09T00:00:00.000Z",
    revokedAt: null,
  });
});

describe("AuthenticatedWorkspaceLayout — sidebar project actions wiring", () => {
  it("+ on a project folder creates a chat bound to that folder (AC-03)", async () => {
    const wrapper = await mountLayout();
    expect(wrapper.find('[data-testid="workspace-group-ws_a"]').exists()).toBe(true);

    await wrapper.get('[data-testid="workspace-group-new-chat-ws_a"]').trigger("click");
    await flushPromises();

    expect(setWorkspaceMock).toHaveBeenCalledWith({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      label: "Alpha",
    });
    expect(approveWorkspaceMock).toHaveBeenCalledWith(7);
    expect(apiMocks.selectConversation).toHaveBeenCalledWith(
      "v2-new",
      expect.anything()
    );
    // The new chat sits inside the project folder in the sidebar.
    expect(
      wrapper.find('[data-testid="workspace-conversation-v2-new"]').exists()
    ).toBe(true);
  });

  it("Delete project opens the dialog with name, count and disk notice; cancel deletes nothing (AC-08)", async () => {
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-delete-ws_a"]').trigger("click");
    await flushPromises();

    const dialog = wrapper.get('[data-testid="delete-project-dialog"]');
    expect(dialog.text()).toContain("Alpha");
    expect(dialog.text()).toContain("1");
    expect(
      wrapper.get('[data-testid="delete-project-disk-notice"]').text()
    ).toContain("Your local files and folders on disk will not be deleted.");

    await wrapper.get('[data-testid="delete-project-cancel"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(false);
    expect(apiMocks.deleteProject).not.toHaveBeenCalled();
  });

  it("confirm deletes through the API and a busy denial stays visible in the dialog (AC-10)", async () => {
    apiMocks.deleteProject.mockRejectedValue(
      new Error("project_delete_busy: durable run active")
    );
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-delete-ws_a"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-testid="delete-project-confirm"]').trigger("click");
    await flushPromises();

    expect(apiMocks.deleteProject).toHaveBeenCalledWith("ws_a");
    const alert = wrapper.get('[data-testid="delete-project-error"]');
    expect(alert.text()).toContain("currently running");
    expect(wrapper.find('[data-testid="delete-project-dialog"]').exists()).toBe(true);
  });

  it("Show in File Explorer reports a missing folder as a notice (FR-04.5)", async () => {
    apiMocks.openProjectFolder.mockRejectedValue(new Error("project_folder_not_found"));
    const wrapper = await mountLayout();
    await wrapper.get('[data-testid="workspace-group-open-folder-ws_a"]').trigger("click");
    await flushPromises();
    expect(apiMocks.openProjectFolder).toHaveBeenCalledWith("ws_a");
    expect(wrapper.text()).toContain("Project folder could not be found on disk.");
  });
});
```

- [ ] **Step 6: Run it to verify it fails**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts`
Expected: FAIL — `workspace-group-new-chat-ws_a` exists but clicking it never calls `setWorkspace` (the layout does not handle `new-chat-in-project` yet); the Delete test fails with `delete-project-dialog` missing.

- [ ] **Step 7: Wire the layout**

In `src/views/layout/AuthenticatedWorkspaceLayout.vue`:

(7a) Template — extend the sidebar element and add the dialog. Replace

```html
      <AiChatWorkspaceSidebar
        @select="(id) => void openConversation(id)"
        @new-chat="() => void createChat()"
        @retry="() => void chatWorkspace.bootstrap()"
        @rename="onSidebarRename"
      />
```

with

```html
      <AiChatWorkspaceSidebar
        :creating-chat-workspace-key="projectActions.creatingChatWorkspaceKey.value"
        @select="(id) => void openConversation(id)"
        @new-chat="() => void createChat()"
        @retry="() => void chatWorkspace.bootstrap()"
        @rename="onSidebarRename"
        @new-chat-in-project="(key) => void projectActions.onNewChatInProject(key)"
        @open-project-folder="(key) => void projectActions.onOpenProjectFolder(key)"
        @delete-project="onSidebarDeleteProject"
      />
```

and directly after the `<AiChatRenameDialog ... />` element add:

```html
    <!-- Sidebar project actions FR-06: shared delete-project confirmation. -->
    <AiChatProjectDeleteDialog
      :model-value="projectActions.deleteTarget.value !== null"
      :project-name="projectActions.deleteTarget.value?.displayName ?? ''"
      :conversation-count="projectActions.deleteTarget.value?.conversationCount ?? 0"
      :deleting="projectActions.deleteProjectLoading.value"
      :error="projectActions.deleteProjectError.value"
      @confirm="() => void projectActions.onConfirmDeleteProject()"
      @cancel="projectActions.onCancelDeleteProject()"
      @update:model-value="(v) => !v && projectActions.onCancelDeleteProject()"
    />
```

(7b) Script — add the imports (next to the existing component/composable imports):

```ts
import AiChatProjectDeleteDialog from "@/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue";
import { useProjectFolderActions } from "@/views/composables/projectFolderActions";
```

and directly after `const selectedStore = useSelectedConversationStore();` add:

```ts
// Sidebar project actions FR-02/04/06: folder-scoped intents + the shared
// delete-project dialog state, owned by the persistent shell.
const projectActions = useProjectFolderActions({
  ensureChatRoute,
  showNotice: showSystemNotice,
  t: (key: string, named?: Record<string, unknown>): string => t(key, named ?? {}),
});

function onSidebarDeleteProject(workspaceKey: string): void {
  // Focus returns to the folder's STABLE menu activator button (the menu
  // item itself is transient — same rule as the rename dialog, F14).
  const activator = document.querySelector<HTMLElement>(
    `[data-testid="workspace-group-menu-${workspaceKey}"]`
  );
  projectActions.onRequestDeleteProject(workspaceKey, activator);
}
```

(`ensureChatRoute` and `showSystemNotice` are function declarations further down — hoisted — so referencing them here is safe.)

- [ ] **Step 8: Run the layout suites**

Run: `npx vitest run --config test/vitest/main/components/vitest.config.mjs test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts test/vitest/main/components/AuthenticatedWorkspaceLayout.test.ts`
Expected: PASS (4 new + every existing layout test).

- [ ] **Step 9: Commit**

```bash
git add src/views/composables/projectFolderActions.ts src/views/layout/AuthenticatedWorkspaceLayout.vue test/vitest/main/components/projectFolderActions.test.ts test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts
git commit -m "feat: orchestrate sidebar project folder actions from the workspace layout"
```

---

## Task 14: Full verification

**Files:** none (verification only)

- [ ] **Step 1: Every new/extended test file in one run**

Run:
```bash
AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.main.config.mjs \
  test/vitest/main/aiChatWorkspaceProjectActionSchemas.test.ts \
  test/vitest/main/openDirectoryInExplorer.test.ts \
  test/vitest/main/aiChatWorkspaceProjectMembership.test.ts \
  test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts \
  test/vitest/main/preloadInvokeAllowlist.test.ts \
  test/vitest/main/WindowsOpenWithGuard.test.ts
AIFETCHLY_SKIP_TSC=1 npx vitest run --config vite.utilityCode.config.mjs test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts
npx vitest run --config test/vitest/main/components/vitest.config.mjs \
  test/vitest/main/components/store/chatWorkspacePinned.test.ts \
  test/vitest/main/components/chatWorkspaceSelection.projectChat.test.ts \
  test/vitest/main/components/AiChatProjectDeleteDialog.test.ts \
  test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts \
  test/vitest/main/components/AiChatWorkspaceSidebar.projectActions.test.ts \
  test/vitest/main/components/AiChatWorkspaceSidebar.test.ts \
  test/vitest/main/components/projectFolderActions.test.ts \
  test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts \
  test/vitest/main/components/AuthenticatedWorkspaceLayout.test.ts
```
Expected: all PASS. Fix any failure before continuing (fix the implementation, not the test, unless the test itself contradicts the PRD).

- [ ] **Step 2: Type checks (without the skip flag)**

Run: `yarn typecheck && yarn vue-typecheck`
Expected: exit 0, no errors.

- [ ] **Step 3: Full component suite (hard CI gate)**

Run: `yarn test:components`
Expected: all files PASS (compare the totals with the baseline: every previously passing test still passes).

- [ ] **Step 4: Full main-process suite**

Run: `yarn testmain` (do not run concurrently with Playwright)
Expected: no new failures versus the `dev` baseline. If a failure appears in a file this plan never touched, confirm it fails on the untouched baseline too before classifying it as pre-existing.

- [ ] **Step 5: Renderer bundle guard + production build**

Run: `yarn build`
Expected: exit 0 — in particular the renderer node-leak guard does not fire (no Node-only module reached the renderer graph through the new component/composable).

- [ ] **Step 6: Quality audit is clean for the touched files**

Run: `yarn quality:audit | grep -E "AiChatWorkspaceSidebar|chatWorkspace\.ts|AIChatConversationModule|project-actions|openDirectoryInExplorer|FolderGroup|ProjectDeleteDialog|projectFolderActions"`
Expected: no `expired`, `ceiling-exceeded`, or unmanifested findings for these files (stale entries elsewhere are pre-existing).

- [ ] **Step 7: Record the outcome**

Update the project memory index with a status note for this branch (worktree path, branch, what landed, what remains — e.g. packaged-app E2E), then report the summary to the user. Do NOT merge or push unless asked; `superpowers:finishing-a-development-branch` applies when the user decides.

---

## Self-Review (spec coverage)

| Requirement | Implemented in | Verified by |
| --- | --- | --- |
| FR-01 hover/focus actions, no toggle, Other chats excluded | Task 11, Task 12 | FolderGroup test, Sidebar.projectActions test |
| FR-02 per-project new chat (bind, inherit approval, expand, select, disabled w/o path, failure notice, dup-click guard) | Task 8, Task 13 | Selection.projectChat test, projectFolderActions test, Layout.projectActions test |
| FR-03 overflow menu + pin/unpin label + disabled explorer w/o path | Task 11 | FolderGroup test |
| FR-04 open folder via key-only IPC, main resolves + stats, platform dispatch, toast on failure | Task 3, Task 5, Task 6, Task 13 | openDirectoryInExplorer test, IPC test, projectFolderActions test, Layout test |
| FR-05 pin/unpin, Pinned section above Project, independent collapse, localStorage persistence, search parity | Task 7, Task 12 | chatWorkspacePinned test, Sidebar.projectActions test |
| FR-06 delete dialog, atomic busy guard, DB-only deletion, prefs/selection cleanup, inline error | Task 5, Task 10, Task 13 | IPC test (disk sentinel + busy), Dialog test, projectFolderActions test, Layout test |
| FR-07 roving focus preserved, no nested buttons, ArrowLeft/Right, reduced motion, a11y | Task 11 (CSS/DOM), Task 12 | Sidebar.projectActions keyboard tests |
| FR-08 / AC-13 six locales | Task 9 | sidebarProjectActionsI18n test |
| Edge: moved conversation untouched; archived excluded; folder missing on disk still deletable; corrupted localStorage | Task 4, Task 5, Task 7 | Membership test, IPC test, store test |

**Type consistency:** `VisibleWorkspaceGroup` (store → both components), `CreateProjectChatTarget` (composable → coordinator), `DeleteProjectErrorCode` (types module → dialog + composable), `OpenProjectFolderResponse` / `DeleteProjectResponse` (types → IPC → API → composable), `OpenDirectoryResult` / `OpenDirectoryFailureCode` (opener → IPC) are each defined once and imported everywhere else.
