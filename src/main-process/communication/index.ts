// export { default as SyncMsg } from "./sync-msg";
// export { default as AsyncMsg } from "./async-msg";
import { registerExtraModulesIpcHandlers } from "@/main-process/communication/extramodule-ipc";
import { registerScheduleIpcHandlers } from "@/main-process/communication/scheduleIpc";
import SyncMsg from "@/main-process/communication/sync-msg";
import AsyncMsg from "@/main-process/communication/async-msg";
import { BrowserWindow } from "electron";
import { registerSearchIpcHandlers } from "@/main-process/communication/search-ipc";
import { registeProxyIpcHandlers } from "@/main-process/communication/proxy-ipc";
import { registerEmailextractionIpcHandlers } from "@/main-process/communication/emailextraction-ipc";
import { registerEmailMarketingIpcHandlers } from "@/main-process/communication/emailMarketingIpc";
import { registerBuckEmailIpcHandlers } from "@/main-process/communication/buckEmail-ipc";
import { registerEmailTemplateIpcHandlers } from "@/main-process/communication/emailTemplate-ipc";
import { registerSocialAccountIpcHandlers } from "@/main-process/communication/socialaccount-ipc";
import { registerSystemSettingIpcHandlers } from "@/main-process/communication/systemSettingIpc";
import { registerUserIpcHandlers } from "@/main-process/communication/userIpc";
import { registerPlatformIpcHandlers } from "@/main-process/communication/platform-ipc";
import { registerSessionRecordingIpcHandlers } from "@/main-process/communication/sessionRecording-ipc";
import { registerLanguagePreferenceIpcHandlers } from "@/main-process/communication/language-ipc";
import { registerRagIpcHandlers } from "@/main-process/communication/rag-ipc";
import { registerAiChatV2IpcHandlers } from "@/main-process/communication/ai-chat-v2-ipc";
import { registerGeneratedImageExportIpcHandlers } from "@/main-process/communication/generatedImageExportIpc";
import { registerAiFileOpenIpcHandlers } from "@/main-process/communication/ai-file-open-ipc";
import { registerAiChatWorkspaceIpcHandlers } from "@/main-process/communication/ai-chat-workspace-ipc";
import { registerAiChatRendererMetricsIpcHandlers } from "@/main-process/communication/aiChatRendererMetricsIpc";
import { registerAiChatWorkspaceActionCountIpcHandlers } from "@/main-process/communication/aiChatWorkspaceActionCountIpc";
import { registerAiChatAtMentionIpcHandlers } from "@/main-process/communication/ai-chat-at-mention-ipc";
import { registerAiChatGoalIpcHandlers } from "@/main-process/communication/ai-chat-goal-ipc";
import { registerToolResultIpcHandlers } from "@/main-process/communication/tool-result-ipc";
import { registerAiChatV2ToolDetailIpcHandlers } from "@/main-process/communication/ai-chat-v2-tool-detail-ipc";
import { registerAiChatScheduledLoopIpcHandlers } from "@/main-process/communication/ai-chat-scheduled-loop-ipc";
import {
  registerSkillInstallationIpcHandlers,
  registerSkillInstallationLifecycleIpcHandlers,
  registerPromptSkillInvokeIpcHandler,
  registerSkillInstallRunCommandIpcHandler,
  registerSkillInstallRevealSourceIpcHandler,
} from "@/main-process/communication/skill-installation-ipc";
import { registerAiTaskRolloutMetricsIpcHandlers } from "@/main-process/communication/aiTaskRolloutMetrics-ipc";
import { AIChatConversationUpdateBroadcaster } from "@/service/AIChatConversationUpdateBroadcaster";
import { AIChatV2EventBroadcaster } from "@/service/AIChatV2EventBroadcaster";
import { registerAIEmailTemplateHandlers } from "@/main-process/communication/ai-email-template-ipc";
import { registerDashboardIpcHandlers } from "@/main-process/communication/dashboard-ipc";
import { registerMCPToolIpcHandlers } from "@/main-process/communication/mcp-tool-ipc";
import { registerSearchResultIpcHandlers } from "@/main-process/communication/search-result-ipc";
import { registerWebSocketIpcHandlers } from "@/main-process/communication/websocket-ipc";
import { registerContactExtractionHandlers } from "@/main-process/communication/contactExtraction-ipc";
import { registerSkillsIpcHandlers } from "@/main-process/communication/skills-ipc";
import { registerSystemDependencyIpcHandlers } from "@/main-process/communication/system-dependency-ipc";
import { registerGoogleMapsHandlers } from "@/main-process/communication/googleMaps-ipc";
import { registerYandexMapsHandlers } from "@/main-process/communication/yandexMaps-ipc";
import { registerAiMessageTaskIpcHandlers } from "@/main-process/communication/aiMessageTask-ipc";
import { registerAgentRuntimeIpcHandlers } from "@/main-process/communication/agent-runtime-ipc";
import { registerAgentDefinitionIpcHandlers } from "@/main-process/communication/agent-definition-ipc";
import { registerManagedBrowserIpcHandlers } from "@/main-process/communication/managed-browser-ipc";
import { registerPluginIpcHandlers } from "@/main-process/communication/plugin-ipc";
import { registerCommunityPluginIpcHandlers } from "@/main-process/communication/community-plugin-ipc";
import { registerPluginMarketplaceIpcHandlers } from "@/main-process/communication/plugin-marketplace-ipc";
import { registerAIUserMemoryIpcHandlers } from "@/main-process/communication/ai-user-memory-ipc";
import { registerAIWorkspaceIpcHandlers } from "@/main-process/communication/ai-workspace-ipc";
import { registerLocalAiRuntimeIpcHandlers } from "@/main-process/communication/local-ai-runtime-ipc";
import {
  registerComputerUseIpcHandlers,
  setComputerUseSettingsStore,
} from "@/main-process/communication/computer-use-ipc";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import { TokenComputerUseSettingsStore } from "@/service/computerUse/ComputerUseSettingsStore";
import { registerAIProviderIpcHandlers } from "@/main-process/communication/ai-provider-ipc";
import { registerAiChatVoiceIpcHandlers } from "@/main-process/communication/ai-chat-v2-voice-ipc";
import { registerAIArtifactIpcHandlers } from "@/main-process/communication/ai-artifact-ipc";
import { registerPluginArtifactIpcHandlers } from "@/main-process/communication/plugin-artifact-ipc";
import { registerAIWorkspaceMemoryIpcHandlers } from "@/main-process/communication/ai-workspace-memory-ipc";
import { registerPortableWorkspaceMemoryIpcHandlers } from "@/main-process/communication/portable-workspace-memory-ipc";
import { registerEmailReceiveIpcHandlers } from "@/main-process/communication/emailReceive-ipc";
import { registerEmailOrganizationIpcHandlers } from "@/main-process/communication/emailOrganization-ipc";
import { registerDiagnosticsIpcHandlers } from "@/main-process/communication/diagnostics-ipc";
import { registerHooksIpcHandlers } from "@/main-process/communication/hooks-ipc";
import { registerSlashCommandHandlers } from "@/main-process/communication/slash-command-ipc";
import { registerWorkspaceWatchHandlers } from "@/main-process/communication/workspace-watch-ipc";
import { initWorkspaceWatchManager } from "@/service/workspaceWatch/WorkspaceWatchManagerSingleton";
import { registerAboutIpcHandlers } from "@/main-process/communication/about-ipc";
import { registerAIContentReportIpcHandlers } from "@/main-process/communication/ai-content-report-ipc";
import { registerOutboundEmailDeliveryIpcHandlers } from "@/main-process/communication/outboundEmailDelivery-ipc";
import { registerE2ESeedIpcHandlers } from "@/main-process/e2e/E2ESeedIpc";
import { EmailReplyReliabilityStartup } from "@/service/emailReply/EmailReplyReliabilityStartup";
import { OutboundEmailReliabilityStartup } from "@/service/outboundEmail/OutboundEmailReliabilityStartup";

type GlobalIpcState = typeof globalThis & {
  __aifetchlyIpcHandlersRegistered?: boolean;
};

export function registerCommunicationIpcHandlers(
  win: BrowserWindow,
  getWin: () => BrowserWindow | null
) {
  const globalState = globalThis as GlobalIpcState;
  if (globalState.__aifetchlyIpcHandlersRegistered) {
    console.warn("[IPC] Skipping duplicate handler registration (HMR guard)");
    return;
  }
  globalState.__aifetchlyIpcHandlersRegistered = true;
  try {
    SyncMsg(win);
    // Register the window so scheduled-loop turn completions can broadcast a
    // narrow conversation-update refresh hint to the renderer (FR-11).
    AIChatConversationUpdateBroadcaster.getInstance().register(win);
    // Interactive stream chunks + pending-message lifecycle broadcasts
    // (message-queue design §14.2) — queue-dispatched turns start in the
    // main process and must reach every live window.
    AIChatV2EventBroadcaster.getInstance().register(win);
    registerExtraModulesIpcHandlers();
    registerScheduleIpcHandlers();
    registerSearchIpcHandlers();
    registeProxyIpcHandlers();
    registerEmailextractionIpcHandlers();
    registerEmailMarketingIpcHandlers();
    registerBuckEmailIpcHandlers();
    registerEmailTemplateIpcHandlers();
    registerSocialAccountIpcHandlers(win);
    registerSystemSettingIpcHandlers();
    // Use the lazy getWin provider, NOT the captured `win` argument. The
    // HMR guard above means this closure lives for the whole app lifetime;
    // capturing `win` here would pin the FIRST window forever, so after a
    // window recreation (crash recovery, second-instance) every login-flow
    // lookup would return the destroyed window and post-login IPC would
    // never reach the live renderer.
    registerUserIpcHandlers(getWin);
    registerPlatformIpcHandlers();
    registerSessionRecordingIpcHandlers();
    registerLanguagePreferenceIpcHandlers();
    registerRagIpcHandlers();
    registerAiChatV2IpcHandlers();
    registerGeneratedImageExportIpcHandlers();
    registerAiFileOpenIpcHandlers();
    registerAiChatWorkspaceIpcHandlers();
    // Audit R2 G01: renderer projection aggregates → main telemetry merge.
    registerAiChatRendererMetricsIpcHandlers();
    // R8 §2: renderer-originated workspace action counts.
    registerAiChatWorkspaceActionCountIpcHandlers();
    registerAiChatAtMentionIpcHandlers();
    registerAiChatGoalIpcHandlers();
    registerToolResultIpcHandlers();
    registerAiChatV2ToolDetailIpcHandlers();
    registerAiChatScheduledLoopIpcHandlers();
    registerSkillInstallationIpcHandlers();
    registerSkillInstallationLifecycleIpcHandlers();
    registerPromptSkillInvokeIpcHandler();
    registerSkillInstallRunCommandIpcHandler();
    registerSkillInstallRevealSourceIpcHandler();
    registerAiTaskRolloutMetricsIpcHandlers();
    registerAIEmailTemplateHandlers();
    registerDashboardIpcHandlers();
    registerMCPToolIpcHandlers();
    registerSearchResultIpcHandlers();
    registerWebSocketIpcHandlers(win);
    registerContactExtractionHandlers();
    registerSkillsIpcHandlers();
    registerSystemDependencyIpcHandlers();
    registerGoogleMapsHandlers();
    registerYandexMapsHandlers();
    registerAiMessageTaskIpcHandlers();
    registerAgentRuntimeIpcHandlers();
    registerAgentDefinitionIpcHandlers();
    registerManagedBrowserIpcHandlers(win);
    registerPluginIpcHandlers();
    // Community catalog (NON-AI-gated): the registration call was dropped by
    // a dev-side merge, leaving plugin:community:* unregistered ("No handler
    // registered") and the unified plugin page unable to load any catalog.
    registerCommunityPluginIpcHandlers();
    registerPluginMarketplaceIpcHandlers();
    registerAIUserMemoryIpcHandlers();
    registerAIWorkspaceIpcHandlers(win);
    registerLocalAiRuntimeIpcHandlers(() => win);
    registerComputerUseIpcHandlers({
      // Until a qualified plugin backend ships, sessions fail closed with
      // the typed `backend_unavailable` instead of "No handler registered"
      // (review D1-A). Settings/status/readiness are live.
      listSessions: () => [],
      startSession: async () => {
        throw new ComputerUseError(
          "backend_unavailable",
          "No qualified desktop backend is installed"
        );
      },
      stopSession: async () => {
        throw new ComputerUseError("session_invalid", "No session is active");
      },
      pauseSession: async () => {
        throw new ComputerUseError("session_invalid", "No session is active");
      },
      resumeSession: async () => {
        throw new ComputerUseError("session_invalid", "No session is active");
      },
      listWindows: async () => [],
      // Grounding is Windows-only in this release; on other platforms the
      // components cannot be offered at all (PRD §5.2 platform matrix).
      groundingReadiness: () =>
        process.platform === "win32" ? "not_installed" : "unsupported_target",
    });
    // Audit A21: writes are persisted through the Token-backed store (validated
    // on write AND on load); readiness is derived, not hardcoded.
    setComputerUseSettingsStore(new TokenComputerUseSettingsStore());
    registerAIProviderIpcHandlers();
    registerAiChatVoiceIpcHandlers();
    registerAIArtifactIpcHandlers();
    registerPluginArtifactIpcHandlers();
    registerAIWorkspaceMemoryIpcHandlers();
    registerPortableWorkspaceMemoryIpcHandlers();
    registerEmailReceiveIpcHandlers();
    registerEmailOrganizationIpcHandlers();
    // Best-effort reply-reliability startup: lift legacy drafts onto immutable
    // revisions and sweep stale in-flight send attempts to delivery_unknown.
    // Fire-and-forget; never blocks app startup.
    new EmailReplyReliabilityStartup()
      .start()
      .catch((e) => console.error("[reply-reliability] startup failed:", e));
    // Best-effort outbound-reliability startup (technical design §21): expire
    // stale authorizations and conservatively reconcile in-flight send attempts
    // (failed only with proof, delivery_unknown otherwise). Fire-and-forget.
    new OutboundEmailReliabilityStartup()
      .start()
      .catch((e) => console.error("[outbound-reliability] startup failed:", e));
    registerDiagnosticsIpcHandlers();
    registerHooksIpcHandlers();
    registerSlashCommandHandlers(win);
    const workspaceWatchManager = initWorkspaceWatchManager(win);
    registerWorkspaceWatchHandlers(win, workspaceWatchManager);
    registerAboutIpcHandlers(getWin);
    registerAIContentReportIpcHandlers();
    // Intent-Aware Outbound Email Delivery (§17). Plain handlers — not
    // AI-gated (they operate on already-authorized state and must stay usable
    // for inspection even when AI is disabled). BATCH_SEND wires the production
    // OutboundEmailWorkerStarter (v2 payload + decrypted service credentials +
    // taskCode.js utility-process fork); a start failure is recorded as
    // worker_start_failed by the delivery service.
    registerOutboundEmailDeliveryIpcHandlers();
    // E2E-only seed channels (Playwright harness): registered solely under
    // AIFETCHLY_E2E=1 and double-gated inside registerE2ESeedIpcHandlers. They
    // exist because the sanitized E2E environment cannot run the production
    // email-service create path (credential encryption needs the remote
    // secret-key backend); see src/main-process/e2e/E2ESeedIpc.ts.
    if (process.env.AIFETCHLY_E2E === "1") {
      registerE2ESeedIpcHandlers();
    }
    AsyncMsg();
  } catch (e) {
    console.log("registerCommunicationIpcHandlers error:");
    console.error(e);
  }
  // Register extra modules IPC handlers
}
