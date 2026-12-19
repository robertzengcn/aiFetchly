import { computed, ref, watch, type Ref } from "vue";
import type { WorkspaceSummary } from "@/entityTypes/workspaceTypes";
import { WORKSPACE_FILE_TOOLS } from "@/entityTypes/fileToolTypes";
import { getWorkspace, revokeWorkspace } from "@/views/api/workspace";
import {
  acquireWorkspaceWatch,
  previewWorkspaceAgents,
  releaseWorkspaceWatch,
} from "@/views/api/workspaceWatch";
import { workspaceMemoryApi } from "@/views/api/aiWorkspaceMemory";
import {
  emitShellDiagnostic,
  hashConversationId,
  workspaceFailureCategory,
} from "@/views/utils/shellDiagnostics";

/**
 * Shared conversation-workspace state (chat-first shell design §9.1).
 *
 * Extracted from the classic chat (`AiChatV2.vue` workspace tracking) so the
 * classic dock and the new chat center surface consume ONE implementation of
 * badge state, memory counting, setup-card flow, filesystem-watch lifecycle,
 * and the AGENTS.md trust card.
 *
 * Contract rules (design §9.1):
 * - Conversation ID changes are a request-generation boundary; stale
 *   workspace responses are rejected.
 * - Filesystem watching stays scoped to the current APPROVED workspace and is
 *   released on conversation change or disposal.
 * - The renderer never touches the filesystem or database directly — every
 *   capability flows through the existing preload API wrappers.
 */
export interface ConversationWorkspaceState {
  /** Resolved workspace for the active conversation; null when unassigned. */
  readonly workspace: Readonly<Ref<WorkspaceSummary | null>>;
  readonly loading: Readonly<Ref<boolean>>;
  readonly errorMessage: Readonly<Ref<string | null>>;
  /** Whether the pick-a-folder card should render for this conversation. */
  readonly setupOpen: Readonly<Ref<boolean>>;
  readonly fileSetupRequired: Readonly<Ref<boolean>>;
  handleFileToolResult(toolName: unknown, result: unknown, owner?: string | null): void;
  readonly memoryCount: Readonly<Ref<number>>;
  /** AGENTS.md trust card mount gate (approved + watching + has content). */
  readonly trustCardVisible: Readonly<Ref<boolean>>;
  /** Watch token for the approved workspace (slash-config filter key). */
  readonly watchId: Readonly<Ref<string | null>>;
  /**
   * FR-WS-002 "unavailable path": the approved workspace's root could not be
   * watched (deleted/externally inaccessible). Recoverable via retry.
   */
  readonly pathUnavailable: Readonly<Ref<boolean>>;
  refresh(): Promise<void>;
  refreshMemoryCount(): Promise<void>;
  /**
   * FR-WSP-002 remove leg: revoke the active workspace binding through the
   * canonical revoke channel, then refresh so the badge returns to its unset
   * state. No-op when no workspace is resolved. Callers enforce the FR-WS-007
   * busy gate.
   */
  removeWorkspace(): Promise<void>;
  requestSetup(): void;
  closeSetup(): void;
  /**
   * Adopt a workspace the main process just created + approved (the
   * WorkspaceRequiredCard flow) without a re-fetch.
   */
  applyApprovedWorkspace(workspaceId: number, rootPath: string): void;
  /** Trust-card handlers — dismiss the card for this session. */
  trustAccepted(): void;
  trustDismissed(): void;
  dispose(): Promise<void>;
}

export function useConversationWorkspace(
  conversationId: Readonly<Ref<string | null>>,
  isBusy: () => boolean = () => false
): ConversationWorkspaceState {
  const workspace = ref<WorkspaceSummary | null>(null);
  const loading = ref(false);
  const errorMessage = ref<string | null>(null);
  const manualSetupOpen = ref(false);
  const fileSetupOwner = ref<string | null>(null);
  // A live failure may arrive while other tools are still using the root.
  // Wait for the run and the initial workspace lookup before offering a pick.
  const fileSetupRequired = computed(() =>
    fileSetupOwner.value !== null &&
    fileSetupOwner.value === conversationId.value &&
    !isBusy() && !loading.value &&
    workspace.value?.approvalState !== "approved"
  );
  const setupOpen = computed(() => manualSetupOpen.value || fileSetupRequired.value);
  const memoryCount = ref(0);

  const watchId = ref<string | null>(null);
  const pathUnavailable = ref(false);
  /** Conversation the active watch belongs to — releases must target it even
   * after the active conversation changed (classic-chat parity fix). */
  let watchedConversationId: string | null = null;
  const workspaceHasAgents = ref(false);
  /** Per-session dismissals — the card must not reappear until remount. */
  const dismissedTrustWatchIds = ref<ReadonlySet<string>>(new Set());

  const trustCardVisible = computed(() => {
    const wid = watchId.value;
    if (!wid) return false;
    if (!workspace.value) return false;
    if (workspace.value.approvalState !== "approved") return false;
    if (!workspaceHasAgents.value) return false;
    if (dismissedTrustWatchIds.value.has(wid)) return false;
    return true;
  });

  /** Monotonic refresh generation — stale responses are dropped. */
  let refreshGeneration = 0;
  /** Monotonic acquire generation — stale preview-probe retries are dropped. */
  let acquireGeneration = 0;
  /** True once the owning surface disposed: late acquisitions self-release. */
  let disposed = false;

  const PROBE_RETRY_DELAYS_MS = [1500, 3500] as const;

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * AGENTS.md probe with bounded retries. The first snapshot from the
   * workspace-watch worker can lag the acquire ack by a few seconds, so a
   * single immediate preview would show "no instructions" whenever the scan
   * has not landed yet (trust card never mounting). Retry until content or
   * the bounded budget elapses; every retry bails when a newer acquisition
   * (conversation/workspace change) superseded it.
   */
  async function probeInstructions(workspaceId: string): Promise<boolean> {
    const generation = acquireGeneration;
    for (let attempt = 0; attempt <= PROBE_RETRY_DELAYS_MS.length; attempt++) {
      try {
        const content = await previewWorkspaceAgents(workspaceId);
        if (content.length > 0) return true;
      } catch {
        // Not watched yet / transient IPC failure — fall through to retry.
      }
      if (generation !== acquireGeneration) return false;
      if (attempt < PROBE_RETRY_DELAYS_MS.length) {
        await sleep(PROBE_RETRY_DELAYS_MS[attempt]);
      }
    }
    return false;
  }

  async function refreshMemoryCount(): Promise<void> {
    const id = conversationId.value;
    if (
      !id ||
      !workspace.value ||
      workspace.value.approvalState !== "approved"
    ) {
      memoryCount.value = 0;
      return;
    }
    try {
      // One IPC + DB round-trip: fetch up to 200 active memories and use the
      // returned length as the badge count (beyond that the exact number does
      // not matter to the user).
      const resp = await workspaceMemoryApi.list({
        conversationId: id,
        status: "active",
        limit: 200,
      });
      memoryCount.value =
        resp.status && Array.isArray(resp.data) ? resp.data.length : 0;
    } catch {
      memoryCount.value = 0;
    }
  }

  /** Fetch the workspace (if any) for the active conversation (design §9.1). */
  async function refresh(): Promise<void> {
    const id = conversationId.value;
    const generation = ++refreshGeneration;
    if (!id) {
      workspace.value = null;
      closeSetup();
      errorMessage.value = null;
      loading.value = false;
      void refreshMemoryCount();
      return;
    }
    const startedAt = Date.now();
    loading.value = true;
    errorMessage.value = null;
    try {
      const ws = await getWorkspace(id);
      if (generation !== refreshGeneration) return; // stale response
      workspace.value = ws
        ? {
            id: ws.id,
            conversationId: ws.conversationId,
            rootPath: ws.rootPath,
            label: ws.label,
            approvalState: ws.approvalState,
          }
        : null;
      // Keep an in-flight setup card open only while no workspace resolved.
      if (ws) manualSetupOpen.value = false;
      if (ws?.approvalState === "approved") fileSetupOwner.value = null;
      // Structured, content-free diagnostics (design §22): hashed id +
      // booleans + latency — never the workspace path.
      emitShellDiagnostic({
        type: "chat.workspace_loaded",
        conversationHash: hashConversationId(id),
        assigned: ws !== null,
        approved: ws?.approvalState === "approved",
        latencyMs: Date.now() - startedAt,
      });
    } catch (err) {
      if (generation !== refreshGeneration) return; // stale response
      // Non-fatal: fall back to the last known safe summary and surface an
      // inline retry state without broadening tool permissions (design §9.3).
      errorMessage.value =
        err instanceof Error ? err.message : "Failed to load workspace";
      emitShellDiagnostic({
        type: "chat.workspace_load_failed",
        conversationHash: hashConversationId(id),
        category: workspaceFailureCategory(err),
      });
    } finally {
      if (generation === refreshGeneration) {
        loading.value = false;
      }
    }
    void refreshMemoryCount();
  }

  function handleFileToolResult(
    toolName: unknown,
    result: unknown,
    owner: string | null = conversationId.value
  ): void {
    if (!owner || owner !== conversationId.value) return;
    if (workspace.value?.conversationId === owner && workspace.value.approvalState === "approved") return;
    if (
      typeof toolName === "string" && WORKSPACE_FILE_TOOLS.has(toolName) &&
      result && typeof result === "object" &&
      "error_code" in result && result.error_code === "WORKSPACE_NOT_APPROVED" &&
      "success" in result && result.success === false
    ) {
      fileSetupOwner.value = owner;
    }
  }

  function requestSetup(): void {
    // Allow re-picking even when a workspace is already set — re-picking
    // creates a new pending workspace that supersedes the previous one once
    // approved (WorkspaceModule.setWorkspace). The CALLER ensures a
    // conversation id exists first.
    manualSetupOpen.value = true;
  }

  function closeSetup(): void {
    manualSetupOpen.value = false;
    fileSetupOwner.value = null;
  }

  async function removeWorkspace(): Promise<void> {
    const ws = workspace.value;
    if (!ws) return;
    try {
      await revokeWorkspace(ws.id);
    } catch (err) {
      // Non-fatal: the refresh below still reflects the persisted state.
      console.error(
        "[useConversationWorkspace] revokeWorkspace failed (non-fatal):",
        err
      );
    }
    await refresh();
  }

  function applyApprovedWorkspace(workspaceId: number, rootPath: string): void {
    workspace.value = {
      id: workspaceId,
      conversationId: conversationId.value ?? "",
      rootPath,
      label: null,
      approvalState: "approved",
    };
    closeSetup();
  }

  async function acquireWatch(id: string): Promise<void> {
    // Release any previous watch first (covers workspace switch).
    await releaseWatch();
    if (disposed) return; // owner unmounted while acquisition was starting
    acquireGeneration += 1;
    workspaceHasAgents.value = false;
    pathUnavailable.value = false;
    try {
      const result = await acquireWorkspaceWatch({ conversationId: id });
      if (!result) {
        // No approved workspace / resolver miss — fail closed, no watch.
        watchId.value = null;
        // An APPROVED workspace whose root cannot be resolved is the FR-WS-002
        // "unavailable path" state (folder deleted or externally inaccessible).
        if (workspace.value?.approvalState === "approved") {
          pathUnavailable.value = true;
        }
        return;
      }
      watchId.value = result.workspaceId;
      watchedConversationId = id;
      // Probe for AGENTS.md content via the preview channel — the renderer
      // NEVER touches the filesystem (TRS-07). Retried with bounded backoff
      // to cover the async first-worker-scan window.
      workspaceHasAgents.value = await probeInstructions(result.workspaceId);
      // Owner unmounted while the acquisition was in flight — release the
      // claim immediately instead of leaking the main-process watcher.
      if (disposed) {
        await releaseWatch();
      }
    } catch (err) {
      // Non-fatal: chat still works without live workspace updates.
      console.error(
        "[useConversationWorkspace] acquireWorkspaceWatch failed (non-fatal):",
        err
      );
      watchId.value = null;
      pathUnavailable.value = true;
    }
  }

  async function releaseWatch(): Promise<void> {
    const wid = watchId.value;
    const id = watchedConversationId;
    watchId.value = null;
    watchedConversationId = null;
    if (!wid || !id) return;
    try {
      await releaseWorkspaceWatch({ conversationId: id, workspaceId: wid });
    } catch (err) {
      // Non-fatal: main GCs the consumer when no other consumers remain.
      console.error(
        "[useConversationWorkspace] releaseWorkspaceWatch failed (non-fatal):",
        err
      );
    }
  }

  function dismissTrustCard(): void {
    const wid = watchId.value;
    if (!wid) return;
    dismissedTrustWatchIds.value = new Set([
      ...dismissedTrustWatchIds.value,
      wid,
    ]);
  }

  function trustAccepted(): void {
    dismissTrustCard();
  }

  function trustDismissed(): void {
    dismissTrustCard();
  }

  /** Conversation SWITCH cleanup: release + clear flags, stays usable. */
  async function resetForConversationSwitch(): Promise<void> {
    await releaseWatch();
    workspaceHasAgents.value = false;
    pathUnavailable.value = false;
  }

  /** FINAL disposal (owning surface unmounted): no further acquisition. */
  async function dispose(): Promise<void> {
    disposed = true;
    acquireGeneration += 1;
    await releaseWatch();
    workspaceHasAgents.value = false;
    pathUnavailable.value = false;
  }

  // Conversation changes release the previous watch and refresh the badge.
  watch(conversationId, () => {
    fileSetupOwner.value = null;
    void resetForConversationSwitch().finally(() => {
      void refresh();
    });
  }, { flush: "sync" });

  // Workspace material changes (switch / approval flip) re-acquire the watch.
  // An UNCHANGED identity also re-acquires when no watch exists (review fix):
  // after an unavailable-path failure the Retry refresh resolves the same
  // workspace, and the identity-only early return would leave the error
  // stuck forever.
  watch(workspace, (next, prev) => {
    const prevKey = prev ? `${prev.id}:${prev.approvalState}` : "null";
    const nextKey = next ? `${next.id}:${next.approvalState}` : "null";
    if (prevKey === nextKey && watchId.value !== null) return;
    if (!next || next.approvalState !== "approved") {
      void releaseWatch();
      return;
    }
    const id = conversationId.value;
    if (!id) return;
    void acquireWatch(id);
  });

  return {
    workspace,
    loading,
    errorMessage,
    setupOpen,
    fileSetupRequired,
    handleFileToolResult,
    memoryCount,
    trustCardVisible,
    watchId,
    pathUnavailable,
    refresh,
    refreshMemoryCount,
    removeWorkspace,
    requestSetup,
    closeSetup,
    applyApprovedWorkspace,
    trustAccepted,
    trustDismissed,
    dispose,
  };
}
