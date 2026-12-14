import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { createI18n } from "vue-i18n";
import type {
  ChatRunDetailEvent,
  ConversationSummaryEvent,
  SelectConversationResponse,
  StartChatRunResponse,
} from "@/entityTypes/aiChatWorkspaceTypes";
import type { AIChatPendingMessageEvent } from "@/entityTypes/aiChatV2Types";
import type { subscribeTitleEvents as SubscribeTitleEventsFn } from "@/views/api/aiChatWorkspace";
import en from "@/views/lang/en";

type TitleEventArg = Parameters<Parameters<typeof SubscribeTitleEventsFn>[0]>[0];

const startChatRunMock = vi.fn<(...args: unknown[]) => Promise<StartChatRunResponse>>();
const selectConversationMock = vi.fn<(...args: unknown[]) => Promise<SelectConversationResponse>>();
const getOpenAIChatModelsMock = vi.fn();
const bootstrapWorkspaceMock = vi.fn();

const summarySubscribers = new Set<(event: ConversationSummaryEvent) => void>();
const detailSubscribers = new Set<(event: ChatRunDetailEvent) => void>();
const titleSubscribers = new Set<(event: TitleEventArg) => void>();
const pendingSubscribers = new Set<(event: AIChatPendingMessageEvent) => void>();

function emitSummary(event: ConversationSummaryEvent): void {
  for (const cb of summarySubscribers) cb(event);
}
function emitDetail(event: ChatRunDetailEvent): void {
  for (const cb of detailSubscribers) cb(event);
}
function emitPending(event: AIChatPendingMessageEvent): void {
  for (const cb of pendingSubscribers) cb(event);
}

vi.mock("@/views/components/aiChatV2/aiChatV2Attachment", () => ({
  buildUploadedAttachments: vi.fn().mockResolvedValue({ uploadedFiles: [] }),
}));

vi.mock("@/views/api/workspace", () => ({
  getWorkspace: vi.fn().mockResolvedValue(null),
  revokeWorkspace: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/views/api/workspaceWatch", () => ({
  acquireWorkspaceWatch: vi.fn().mockResolvedValue(undefined),
  releaseWorkspaceWatch: vi.fn().mockResolvedValue(undefined),
  previewWorkspaceAgents: vi.fn().mockResolvedValue({ files: [] }),
}));

vi.mock("@/views/api/aiWorkspaceMemory", () => ({
  workspaceMemoryApi: {
    list: vi.fn().mockResolvedValue({ status: true, data: [] }),
  },
}));

vi.mock("@/views/api/slashCommands", () => ({
  listSlashCommands: vi.fn().mockResolvedValue({ commands: [] }),
  onAifetchlyConfigChanged: vi.fn().mockReturnValue(() => undefined),
}));

vi.mock("@/views/api/aiChatAtMentions", () => ({
  listAtMentionSuggestions: vi.fn().mockResolvedValue({ suggestions: [] }),
}));

vi.mock("@/views/components/aiChatV2/voice/BrowserVoiceRecorder", () => ({
  BrowserVoiceRecorder: vi.fn(function BrowserVoiceRecorderMock() {
    return {
      start: vi.fn(),
      stop: vi.fn(),
      dispose: vi.fn(),
    };
  }),
}));

vi.mock("@/views/api/aiChatV2Voice", () => ({
  AI_CHAT_V2_VOICE_SETTINGS_CHANGED_EVENT: "voice-settings-changed",
  AI_CHAT_V2_VOICE_MODELS_CHANGED_EVENT: "voice-models-changed",
  cancelVoiceJob: vi.fn().mockResolvedValue({ ok: true }),
  downloadVoiceModel: vi.fn(),
  getVoiceSettings: vi.fn().mockResolvedValue({
    spokenResponsesEnabled: false,
    spokenResponsePolicy: "off",
  }),
  getVoiceStatus: vi.fn().mockResolvedValue({ sttState: "ready", ttsState: "ready" }),
  notifyVoiceModelsChanged: vi.fn(),
  onVoiceModelDownloadProgress: vi.fn().mockReturnValue(() => undefined),
  setVoiceSettings: vi.fn(),
  synthesizeVoice: vi.fn(),
  transcribeVoice: vi.fn(),
}));

vi.mock("@/views/api/localAiRuntime", () => ({
  getLocalAiRuntimeStatus: vi.fn().mockResolvedValue({ state: "not_installed" }),
  prepareLocalAiRuntimeInstall: vi.fn(),
  installLocalAiRuntime: vi.fn(),
  onLocalAiRuntimeProgress: vi.fn().mockReturnValue(() => undefined),
}));

vi.mock("@/views/utils/localAiRuntimeUi", () => ({
  isLocalAiRuntimeUsable: (state: unknown): boolean => state === "installed",
}));

vi.mock("@/views/api/managedBrowser", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/views/api/managedBrowser")>(),
  listEligibleAccounts: vi.fn().mockResolvedValue([]),
  listActiveSessions: vi.fn().mockResolvedValue([]),
  startManagedBrowser: vi.fn(),
  getManagedBrowserStatus: vi.fn().mockResolvedValue(null),
  requestHandoff: vi.fn(),
  verifyManualLogin: vi.fn(),
  resumeAfterHandoff: vi.fn(),
  stopManagedBrowser: vi.fn(),
  approveBrowserAction: vi.fn(),
  captureSessionScreenshot: vi.fn(),
  cancelActiveBrowserRequest: vi.fn(),
  extendHandoff: vi.fn(),
  getEffectiveBrowserSettings: vi.fn(),
  updateBrowserPreferences: vi.fn(),
  getCacheStatus: vi.fn(),
  issueClearConfirmation: vi.fn(),
  clearCache: vi.fn(),
  onManagedBrowserStatusChanged: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserChatNotice: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserProgress: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserApprovalRequired: vi.fn((): (() => void) => (): void => undefined),
  // BrowserControlCards subscribes to these in its mounted hook; a missing
  // export throws there and aborts Vue's render queue (the surface then
  // never re-renders past its first paint).
  onManagedBrowserBatchEvent: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserCredentialRequest: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserAccountPickerRequest: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserSiteConfirmRequest: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserBatchConfirmRequest: vi.fn((): (() => void) => (): void => undefined),
  onManagedBrowserBatchConfirmCancelled: vi.fn((): (() => void) => (): void => undefined),
}));

vi.mock("@/views/api/aiChatV2", () => ({
  subscribeCompactionProgress: vi.fn().mockReturnValue(() => undefined),
  unsubscribeCompactionProgress: vi.fn(),
  getCompactionStatus: vi.fn().mockResolvedValue(null),
  startCompaction: vi.fn().mockResolvedValue({ started: true }),
  cancelCompaction: vi.fn().mockResolvedValue(false),
  subscribeAutoCompacted: vi.fn(),
  unsubscribeAutoCompacted: vi.fn(),
  denyChatV2ToolPermission: vi.fn().mockResolvedValue({ ok: true }),
  steerChatV2PendingMessage: vi.fn(),
  cancelChatV2PendingMessage: vi.fn(),
  resumeChatV2PendingQueue: vi.fn().mockResolvedValue(true),
  getChatV2History: vi.fn().mockResolvedValue({ messages: [] }),
  getChatV2Conversations: vi.fn().mockResolvedValue([]),
  getOpenAIChatModels: (...args: unknown[]): unknown =>
    getOpenAIChatModelsMock(...args),
  getChatV2ToolApprovalMode: vi.fn().mockResolvedValue("ask_for_approval"),
  setChatV2ToolApprovalMode: vi.fn(),
  approveChatV2Plan: vi.fn(),
  rejectChatV2Plan: vi.fn(),
  requestChatV2PlanChanges: vi.fn(),
  recoverChatV2PlanContinuationIntent: vi.fn().mockResolvedValue(null),
  answerChatV2Question: vi.fn(),
  clearChatV2Conversation: vi.fn(),
  listChatV2PendingMessages: vi.fn().mockResolvedValue([]),
  subscribeChatV2PendingEvents: vi.fn(
    (cb: (event: AIChatPendingMessageEvent) => void): (() => void) => {
      pendingSubscribers.add(cb);
      return (): void => {
        pendingSubscribers.delete(cb);
      };
    }
  ),
  exportGeneratedImage: vi.fn(),
  isHistoryUiEnabled: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: (...args: unknown[]): unknown =>
    bootstrapWorkspaceMock(...args),
  createWorkspaceConversationId: vi.fn().mockReturnValue("v2-new-1"),
  renameConversation: vi.fn(),
  deleteConversation: vi.fn(),
  duplicateConversation: vi.fn(),
  exportConversation: vi.fn(),
  isWorkspaceRedesignEnabled: vi.fn(),
  setWorkspaceRedesignEnabled: vi.fn(),
  fetchWorkspaceRolloutFlags: vi.fn().mockResolvedValue(null),
  setWorkspaceRolloutAdapter: vi.fn().mockResolvedValue(true),
  selectConversation: (
    ...args: unknown[]
  ): Promise<SelectConversationResponse> => selectConversationMock(...args),
  subscribeDetailEvents: vi.fn(
    (cb: (event: ChatRunDetailEvent) => void): (() => void) => {
      detailSubscribers.add(cb);
      return (): void => {
        detailSubscribers.delete(cb);
      };
    }
  ),
  subscribeSummaryEvents: vi.fn(
    (cb: (event: ConversationSummaryEvent) => void): (() => void) => {
      summarySubscribers.add(cb);
      return (): void => {
        summarySubscribers.delete(cb);
      };
    }
  ),
  subscribeTitleEvents: vi.fn(
    (cb: (event: TitleEventArg) => void): (() => void) => {
      titleSubscribers.add(cb);
      return (): void => {
        titleSubscribers.delete(cb);
      };
    }
  ),
  unsubscribeDetail: vi.fn(),
  loadHistoryPage: vi.fn(),
  markConversationRead: vi.fn().mockResolvedValue(undefined),
  startChatRun: (...args: unknown[]): Promise<StartChatRunResponse> =>
    startChatRunMock(...args),
  cancelChatRun: vi.fn(),
  createClientRequestId: vi.fn().mockReturnValue("req-default-1"),
}));

import AiChatCenterSurface from "@/views/components/aiChatWorkspace/AiChatCenterSurface.vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { useSelectedConversationStore } from "@/views/store/selectedConversation";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: { en },
});

function mountRealCenterSurface(): ReturnType<typeof mount> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/aiworkspace", component: { template: "<div />" } }],
  });
  return mount(AiChatCenterSurface, {
    global: {
      plugins: [router, i18n],
      stubs: {
        VTextarea: {
          name: "VTextarea",
          inheritAttrs: false,
          props: { modelValue: { type: String, default: "" } },
          emits: ["update:modelValue", "keydown"],
          template:
            '<div><textarea data-testid="composer-input" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" @keydown="$emit(\'keydown\', $event)" /><slot name="append-inner" /></div>',
        },
        VBtn: {
          name: "VBtn",
          inheritAttrs: false,
          props: {
            disabled: { type: Boolean, default: false },
            loading: { type: Boolean, default: false },
            icon: { type: [String, Boolean], default: false },
            color: { type: String, default: "" },
            variant: { type: String, default: "" },
            size: { type: String, default: "" },
          },
          emits: ["click"],
          template:
            '<button v-bind="$attrs" :disabled="disabled" @click="$emit(\'click\', $event)"><slot /></button>',
        },
        VIcon: true,
        VChip: { template: '<span><slot /></span>' },
        VTooltip: { template: '<span><slot name="activator" :props="{}" /><slot /></span>' },
        VMenu: { template: '<div><slot name="activator" :props="{}" /><slot /></div>' },
        VList: { template: '<div><slot /></div>' },
        VListItem: { template: '<div><slot /></div>' },
        VListItemTitle: { template: '<div><slot /></div>' },
        VDivider: true,
        VDialog: true,
        VCard: { template: '<div><slot /></div>' },
        VAlert: { template: '<div data-testid="v-alert-stub"><slot /></div>' },
        VProgressCircular: true,
        AiChatConversationHeader: true,
        AiChatHistoryDrawer: true,
        AiChatRenameDialog: true,
        AgentTaskListDialog: true,
        AIConversationReportDialog: true,
        AIContentReportDialog: true,
        AiChatVoiceRuntimeInstallDialog: true,
        AiChatVoiceTtsModelInstallDialog: true,
        AiChatSelectedContext: true,
        AiChatCompactionStatus: true,
        AiChatV2ModelSelector: true,
        AiChatV2ToolApprovalModeSelector: true,
        AiChatV2ContextBadge: true,
        AiChatVoiceOutputToggle: true,
      },
    },
  });
}

describe("AiChatCenterSurface real un-stubbed default workspace send", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    summarySubscribers.clear();
    detailSubscribers.clear();
    titleSubscribers.clear();
    pendingSubscribers.clear();
    setActivePinia(createPinia());

    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [],
      unassigned: [],
      selectedConversationId: null,
    });
    getOpenAIChatModelsMock.mockResolvedValue({
      data: [{ id: "glm-5.3-flash", name: "glm-5.3-flash" }],
      small_model: { available: false },
    });
    selectConversationMock.mockResolvedValue({
      acceptedGeneration: 1,
      conversationId: "v2-new-1",
      messages: [],
      nextBefore: null,
      hasOlder: false,
      runtimeStatus: "idle",
      activeRunId: null,
      title: "Chat",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows working indicator in transcript when first send in default workspace is accepted as queued and while pending promotes to sent", async () => {
    const queuedPendingView = {
      pendingMessageId: "pending-1",
      conversationId: "v2-new-1",
      clientRequestId: "req-default-1",
      sequence: 1,
      content: "Hello default workspace",
      status: "queued" as const,
      createdAt: "2026-12-03T05:00:00.000Z",
      updatedAt: "2026-12-03T05:00:00.000Z",
      canSteer: false,
    };
    startChatRunMock.mockImplementation(async () => {
      emitPending({
        conversationId: "v2-new-1",
        pendingMessageId: "pending-1",
        status: "queued",
        occurredAt: "2026-12-03T05:00:00.000Z",
        pendingMessage: queuedPendingView,
      });
      return {
        conversationId: "v2-new-1",
        runId: "pending-1",
        status: "queued",
        acceptedAt: "2026-12-03T05:00:00.000Z",
      };
    });

    const wrapper = mountRealCenterSurface();
    const workspaceStore = useChatWorkspaceStore();
    await workspaceStore.bootstrap();
    await flushPromises();

    // Verify we are in default workspace (no conversation selected)
    expect(workspaceStore.selectedConversationId).toBeNull();

    const textarea = wrapper.get('[data-testid="composer-input"]');
    await textarea.setValue("Hello default workspace");
    await textarea.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(startChatRunMock).toHaveBeenCalledTimes(1);
    const selectedStore = useSelectedConversationStore();

    // Store accepted queued run: working indicator SHOULD be visible to the user!
    expect(selectedStore.runtimeStatus).toBe("queued");
    // eslint-disable-next-line no-console -- temporary diagnosis
    expect(
      wrapper.find('[data-testid="workspace-transcript-working"]').exists()
    ).toBe(true);
    expect(wrapper.text()).toContain("Hello default workspace");

    // Next, queue service emits pending status="sent" (with persisted sentMessageId) BEFORE engine emits { type: "start" }
    emitPending({
      conversationId: "v2-new-1",
      pendingMessageId: "pending-1",
      status: "sent",
      occurredAt: "2026-12-03T05:00:01.000Z",
      pendingMessage: {
        ...queuedPendingView,
        status: "sent",
        sentMessageId: "user-pending-1",
      },
    });
    await flushPromises();

    expect(
      wrapper.find('[data-testid="workspace-transcript-working"]').exists()
    ).toBe(true);
    expect(wrapper.text()).toContain("Hello default workspace");

    // Engine emits start -> token -> complete
    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-1",
      sequence: 1,
      emittedAt: "2026-12-03T05:00:02.000Z",
      eventType: "start",
      payload: {
        eventType: "start",
        conversationId: "v2-new-1",
        messageId: "assistant-1",
      },
    });
    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-1",
      sequence: 2,
      emittedAt: "2026-12-03T05:00:02.100Z",
      eventType: "token",
      payload: {
        eventType: "token",
        conversationId: "v2-new-1",
        messageId: "assistant-1",
        token: "Hi there!",
      },
    });
    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-1",
      sequence: 3,
      emittedAt: "2026-12-03T05:00:02.200Z",
      eventType: "complete",
      payload: {
        eventType: "complete",
        conversationId: "v2-new-1",
        messageId: "assistant-1",
        fullContent: "Hi there!",
      },
    });
    await flushPromises();

    expect(wrapper.text()).toContain("Hi there!");
    expect(
      wrapper.find('[data-testid="workspace-transcript-working"]').exists()
    ).toBe(false);
    wrapper.unmount();
  });

  it("clears queued status when summary event reports failed runtime without prior detail error event", async () => {
    startChatRunMock.mockResolvedValue({
      conversationId: "v2-new-1",
      runId: "pending-fail-1",
      status: "queued",
      acceptedAt: "2026-12-03T05:00:00.000Z",
    });

    const wrapper = mountRealCenterSurface();
    const workspaceStore = useChatWorkspaceStore();
    await workspaceStore.bootstrap();
    await flushPromises();

    const textarea = wrapper.get('[data-testid="composer-input"]');
    await textarea.setValue("Hello fail pre-start");
    await textarea.trigger("keydown", { key: "Enter" });
    await flushPromises();

    const selectedStore = useSelectedConversationStore();
    expect(selectedStore.runtimeStatus).toBe("queued");

    emitPending({
      conversationId: "v2-new-1",
      pendingMessageId: "pending-fail-1",
      status: "sent",
      occurredAt: "2026-12-03T05:00:01.000Z",
    });
    emitSummary({
      conversationId: "v2-new-1",
      workspaceKey: null,
      runtimeStatus: "idle",
      attention: "failure",
      unread: true,
      lastActivityAt: "2026-12-03T05:00:02.000Z",
      reason: "run_failed",
    });
    await flushPromises();

    expect(["failed", "idle"]).toContain(selectedStore.runtimeStatus);
    expect(selectedStore.isBusy).toBe(false);
    wrapper.unmount();
  });

  it("keeps the error banner visible when run_failed summary follows a detail error event", async () => {
    const queuedPendingView = {
      pendingMessageId: "pending-err-1",
      conversationId: "v2-new-1",
      clientRequestId: "req-default-1",
      sequence: 1,
      content: "hello",
      status: "queued" as const,
      createdAt: "2026-12-06T07:00:12.000Z",
      updatedAt: "2026-12-06T07:00:12.000Z",
      canSteer: false,
    };
    startChatRunMock.mockImplementation(async () => {
      emitPending({
        conversationId: "v2-new-1",
        pendingMessageId: "pending-err-1",
        status: "queued",
        occurredAt: "2026-12-06T07:00:12.000Z",
        pendingMessage: queuedPendingView,
      });
      return {
        conversationId: "v2-new-1",
        runId: "pending-err-1",
        status: "queued",
        acceptedAt: "2026-12-06T07:00:12.000Z",
      };
    });

    const wrapper = mountRealCenterSurface();
    const workspaceStore = useChatWorkspaceStore();
    await workspaceStore.bootstrap();
    await flushPromises();

    const textarea = wrapper.get('[data-testid="composer-input"]');
    await textarea.setValue("hello");
    await textarea.trigger("keydown", { key: "Enter" });
    await flushPromises();

    emitPending({
      conversationId: "v2-new-1",
      pendingMessageId: "pending-err-1",
      status: "sent",
      occurredAt: "2026-12-06T07:00:12.500Z",
      pendingMessage: {
        ...queuedPendingView,
        status: "sent",
        sentMessageId: "user-pending-err-1",
      },
    });
    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-err-1",
      sequence: 1,
      emittedAt: "2026-12-06T07:00:12.700Z",
      eventType: "start",
      payload: {
        eventType: "start",
        conversationId: "v2-new-1",
        messageId: "assistant-pending-err-1",
      },
    });
    const safeError =
      "The AI service is busy or had a transient issue. Please try again in a moment.";
    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-err-1",
      sequence: 2,
      emittedAt: "2026-12-06T07:01:11.400Z",
      eventType: "error",
      payload: {
        eventType: "error",
        conversationId: "v2-new-1",
        messageId: "assistant-pending-err-1",
        errorMessage: safeError,
      },
    });
    emitSummary({
      conversationId: "v2-new-1",
      workspaceKey: null,
      runtimeStatus: "idle",
      attention: "failure",
      unread: true,
      lastActivityAt: "2026-12-06T07:01:11.500Z",
      runId: "run-err-1",
      sourceRunId: "pending-err-1",
      reason: "run_failed",
    });
    await flushPromises();

    const selectedStore = useSelectedConversationStore();
    expect(selectedStore.streamStatus).toBe("error");
    expect(selectedStore.runtimeStatus).toBe("idle");
    expect(selectedStore.isBusy).toBe(false);
    expect(
      wrapper.find('[data-testid="workspace-transcript-working"]').exists()
    ).toBe(false);
    const errorBanner = wrapper.find('[data-testid="workspace-transcript-error"]');
    expect(errorBanner.exists()).toBe(true);
    expect(errorBanner.text()).toContain(safeError);
    wrapper.unmount();
  });

  it("shows partial content and a single exact error banner when an error follows streamed tokens", async () => {
    startChatRunMock.mockResolvedValue({
      conversationId: "v2-new-1",
      runId: "pending-partial-err-1",
      status: "queued",
      acceptedAt: "2026-12-06T07:00:12.000Z",
    });

    const wrapper = mountRealCenterSurface();
    const workspaceStore = useChatWorkspaceStore();
    await workspaceStore.bootstrap();
    await flushPromises();

    const textarea = wrapper.get('[data-testid="composer-input"]');
    await textarea.setValue("hello");
    await textarea.trigger("keydown", { key: "Enter" });
    await flushPromises();

    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-partial-err-1",
      sequence: 1,
      emittedAt: "2026-12-06T07:00:12.700Z",
      eventType: "start",
      payload: {
        eventType: "start",
        conversationId: "v2-new-1",
        messageId: "assistant-partial-err-1",
      },
    });
    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-partial-err-1",
      sequence: 2,
      emittedAt: "2026-12-06T07:00:13.000Z",
      eventType: "token",
      payload: {
        eventType: "token",
        conversationId: "v2-new-1",
        messageId: "assistant-partial-err-1",
        contentDelta: "Partial answer",
      },
    });
    const safeError =
      "The AI service is busy or had a transient issue. Please try again in a moment.";
    emitDetail({
      conversationId: "v2-new-1",
      runId: "run-partial-err-1",
      sequence: 3,
      emittedAt: "2026-12-06T07:00:14.000Z",
      eventType: "error",
      payload: {
        eventType: "error",
        conversationId: "v2-new-1",
        messageId: "assistant-partial-err-1",
        errorMessage: safeError,
      },
    });
    emitSummary({
      conversationId: "v2-new-1",
      workspaceKey: null,
      runtimeStatus: "idle",
      attention: "failure",
      unread: true,
      lastActivityAt: "2026-12-06T07:00:14.100Z",
      runId: "run-partial-err-1",
      sourceRunId: "pending-partial-err-1",
      reason: "run_failed",
    });
    await flushPromises();

    const transcript = wrapper.get('[data-testid="workspace-transcript"]');
    expect(transcript.text()).toContain("Partial answer");
    expect(transcript.text()).toContain(safeError);
    expect(transcript.findAll(".v2-stream-status")).toHaveLength(1);
    wrapper.unmount();
  });

  it("renders a visible error when sending in empty default workspace is rejected (e.g. AI not enabled)", async () => {
    startChatRunMock.mockRejectedValue(
      new Error("AI chat requires an active subscription or local AI provider.")
    );

    const wrapper = mountRealCenterSurface();
    const workspaceStore = useChatWorkspaceStore();
    await workspaceStore.bootstrap();
    await flushPromises();

    const textarea = wrapper.get('[data-testid="composer-input"]');
    await textarea.setValue("Hello rejected");
    await textarea.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(startChatRunMock).toHaveBeenCalledTimes(1);
    expect(
      wrapper.find('[data-testid="workspace-transcript-working"]').exists()
    ).toBe(false);
    expect(wrapper.text()).toContain("active subscription");
    wrapper.unmount();
  });
});
