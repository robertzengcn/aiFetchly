"use strict";
/**
 * Regression guard for the preload `invoke` channel allowlist.
 *
 * The preload's `invoke` exposes `window.api.invoke`, but it forwards to
 * `ipcRenderer.invoke` ONLY for channels listed in its inline `validChannels`
 * array — every other channel silently returns `undefined`. A renderer call on
 * a non-allowlisted channel therefore never reaches its main-process handler.
 *
 * This happened to `RAG_IMPORT_WEBSITE`: the channel was registered in
 * `rag-ipc.ts`, called by the renderer (`importWebsite` → `windowInvoke`), and
 * had a handler (`handleRagImportWebsite`), but was missing from the preload
 * allowlist — so clicking Import in `WebsiteImportDialog.vue` no-op'd. These
 * tests pin the invariant for the channels the Knowledge Library UI depends on.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";

const PRELOAD_SRC = readFileSync("src/preload.ts", "utf8");

/**
 * Slice of preload.ts covering the `invoke` method body. `invoke` is the last
 * method exposed on `window.api` (followed only by the closing `});` of
 * `contextBridge.exposeInMainWorld`), so the substring from its signature to
 * EOF is exactly its `validChannels` whitelist.
 */
function preloadInvokeWhitelistSource(): string {
  const marker = "invoke: (channel: string, data?: unknown) =>";
  const idx = PRELOAD_SRC.indexOf(marker);
  expect(idx).toBeGreaterThan(-1); // sanity: the invoke marker still exists
  return PRELOAD_SRC.slice(idx);
}

describe("preload invoke allowlist", () => {
  it("allows RAG_IMPORT_WEBSITE (Knowledge Library website import)", () => {
    // Referenced by identifier in preload.ts (not by its string value), so the
    // assertion checks for the identifier token.
    expect(preloadInvokeWhitelistSource()).toContain("RAG_IMPORT_WEBSITE");
  });

  it("allows the entitlement reconciliation invoke channels (FR-1/FR-3)", () => {
    const src = preloadInvokeWhitelistSource();
    expect(src).toContain("USER_REFRESH_ENTITLEMENT");
    expect(src).toContain("USER_OPEN_PRICING_PLAN");
  });

  it("allows the preserved tool-result viewer channels", () => {
    // Same bug class: these handlers are registered in tool-result-ipc.ts and
    // invoked by AiChatToolResultViewer.vue, but a missing allowlist entry makes
    // windowInvoke silently return undefined and the viewer show nothing.
    const src = preloadInvokeWhitelistSource();
    expect(src).toContain("AI_TOOL_RESULT_GET");
    expect(src).toContain("AI_TOOL_RESULT_READ");
    expect(src).toContain("AI_TOOL_RESULT_SEARCH");
    expect(src).toContain("AI_TOOL_RESULT_EXPORT");
  });

  it("allows UNIFIED_EMAIL_SEND_LOG (unified send-log view reads via invoke)", () => {
    // The unified send-log channel was registered in buckEmail-ipc.ts and
    // invoked by UnifiedEmailSendLogTable via windowInvoke, but was missing
    // from the preload invoke allowlist — the call silently returned
    // undefined and windowInvoke threw "unknow error". This pins it.
    expect(preloadInvokeWhitelistSource()).toContain("UNIFIED_EMAIL_SEND_LOG");
  });

  it("allows UNIFIED_EMAIL_SEND_LOG_DETAIL (detail view read via invoke)", () => {
    // Same bug class as UNIFIED_EMAIL_SEND_LOG above: the detail channel is
    // registered in buckEmail-ipc.ts and invoked by the detail page via
    // windowInvoke — a missing allowlist entry silently returns undefined
    // and windowInvoke throws "unknow error". This pins it.
    expect(preloadInvokeWhitelistSource()).toContain(
      "UNIFIED_EMAIL_SEND_LOG_DETAIL"
    );
  });

  it("allows USER_INFO_UPDATED on the receive allowlist (FR-7 broadcast)", () => {
    // USER_INFO_UPDATED is a main->renderer push channel, allowlisted in the
    // `receive` method body (and removeAllListeners), not `invoke`.
    const marker = "receive: (channel: string, func:";
    const idx = PRELOAD_SRC.indexOf(marker);
    expect(idx).toBeGreaterThan(-1);
    const receiveSrc = PRELOAD_SRC.slice(idx, PRELOAD_SRC.indexOf("invoke:"));
    expect(receiveSrc).toContain("USER_INFO_UPDATED");
  });

  it("forwards managed-browser card pushes on receive, remove, and removeAll", () => {
    // These are webContents.send channels. The invoke allowlist does not
    // deliver them. Each of receive / removeListener / removeAllListeners
    // keeps its own list, and a missing entry drops the chat card.
    const cardChannels = [
      "MANAGED_BROWSER_CREDENTIAL_REQUEST",
      "MANAGED_BROWSER_ACCOUNT_PICKER_REQUEST",
      "MANAGED_BROWSER_SITE_CONFIRM_REQUEST",
      "MANAGED_BROWSER_BATCH_CONFIRM_REQUEST",
      "MANAGED_BROWSER_BATCH_CONFIRM_CANCELLED",
    ];
    const receiveStart = PRELOAD_SRC.indexOf(
      "receive: (channel: string, func:"
    );
    const removeStart = PRELOAD_SRC.indexOf(
      "removeListener: (channel: string, func:"
    );
    const removeAllStart = PRELOAD_SRC.indexOf(
      "removeAllListeners: (channel: string)"
    );
    const invokeStart = PRELOAD_SRC.indexOf(
      "invoke: (channel: string, data?: unknown)"
    );
    expect(receiveStart).toBeGreaterThan(-1);
    expect(removeStart).toBeGreaterThan(receiveStart);
    expect(removeAllStart).toBeGreaterThan(removeStart);
    expect(invokeStart).toBeGreaterThan(removeAllStart);
    const slices = [
      PRELOAD_SRC.slice(receiveStart, removeStart),
      PRELOAD_SRC.slice(removeStart, removeAllStart),
      PRELOAD_SRC.slice(removeAllStart, invokeStart),
    ];
    for (const source of slices) {
      for (const channel of cardChannels) {
        expect(source).toContain(channel);
      }
    }
  });
});

describe("preload invoke allowlist — sidebar project actions", () => {
  it("allows AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER and AI_CHAT_WORKSPACE_DELETE_PROJECT", () => {
    // A missing entry makes windowInvoke silently return undefined and the
    // sidebar action no-op (same bug class as RAG_IMPORT_WEBSITE above).
    const src = preloadInvokeWhitelistSource();
    expect(src).toContain("AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER");
    expect(src).toContain("AI_CHAT_WORKSPACE_DELETE_PROJECT");
  });
});
