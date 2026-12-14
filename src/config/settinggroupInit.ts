import { SystemSettingGroupdf } from "@/entityTypes/systemsettingType";
import { MANAGED_BROWSER_SETTING_KEYS } from "@/config/managedBrowser";
export const twocaptcha_enabled = "2captcha-enabled";
export const twocaptchagroup = "2captcha-group";
export const twocaptchatoken = "2captcha-token";
export const twocaptchadescription = "2captcha-description";
export const external_system = "external_system";
export const chrome_path = "chrome_path";
export const firefox_path = "firefox_path";
export const user_preferences = "user_preferences";
export const language_preference = "language_preference";
/** Root font scale stored in system settings. Mirrored in index.html. */
export const ui_font_scale = "ui_font_scale";
/** Chat message and composer size, in whole pixels. */
export const ui_chat_font_size = "ui_chat_font_size";
export const ai_website_analysis_business_info =
  "ai_website_analysis_business_info";
export const embedding_group = "embedding_group";
export const embedding_group_description = "embedding_group_description";
export const default_embedding_model = "default_embedding_model";
// AI user-controllable preferences (stored in system_setting table).
// Key strings match the historical Token-based keys for back-compat.
export const ai_preferences = "ai_preferences";
export const ai_preferences_description = "ai-preferences-group-description";
export const ai_auto_dream_enabled = "user_ai_auto_dream";
export const ai_memory_injection_enabled = "user_ai_memory_injection";
export const ai_custom_context_directive = "user_ai_custom_context_directive";
// Workspace memory preferences (stored in system_setting table).
export const ai_workspace_memory_injection_enabled =
  "user_ai_workspace_memory_injection";
export const ai_workspace_auto_dream_enabled = "user_ai_workspace_auto_dream";
export const ai_workspace_manual_memory_enabled =
  "user_ai_workspace_manual_memory";
/** Desktop completion float (bottom-right). Key matches USER_AI_DESKTOP_NOTIFY. */
export const ai_desktop_notify_enabled = "user_ai_desktop_notify";
/**
 * Display order is the order groups are declared below: the first declared
 * group appears first in the settings page's left menu. "User Preferences"
 * is deliberately first so it is the default selection on page load.
 */
export const settinggroupInit: Array<SystemSettingGroupdf> = [
  {
    name: user_preferences,
    description: "user-preferences-group-description",
    items: [
      {
        key: language_preference,
        value: "en",
        description: "language-preference-description",
        type: "select",
      },
      {
        key: ui_font_scale,
        value: "1",
        description: "ui-font-scale-description",
        type: "stepper",
      },
      {
        key: ui_chat_font_size,
        value: "14",
        description: "ui-chat-font-size-description",
        type: "number",
      },
      {
        key: ai_website_analysis_business_info,
        value: JSON.stringify({ business: "" }),
        description: "ai-website-analysis-business-info-description",
        type: "input",
      },
    ],
  },
  {
    // Managed browser + resource cache preferences (PRD §8.9). Both default
    // ON; the separate application release flag
    // (featureFlags.isManagedBrowserReleaseFlagEnabled) can suspend new
    // sessions without rewriting these stored values.
    name: MANAGED_BROWSER_SETTING_KEYS.group,
    description: MANAGED_BROWSER_SETTING_KEYS.groupDescription,
    items: [
      {
        key: MANAGED_BROWSER_SETTING_KEYS.browserEnabled,
        value: "1",
        description: "managed-browser-enabled-description",
        type: "toggle",
      },
      {
        key: MANAGED_BROWSER_SETTING_KEYS.cacheEnabled,
        value: "1",
        description: "managed-browser-cache-enabled-description",
        type: "toggle",
      },
      {
        key: MANAGED_BROWSER_SETTING_KEYS.cacheMaxSizeMb,
        value: "500",
        description: "managed-browser-cache-max-size-description",
        type: "input",
      },
      {
        key: MANAGED_BROWSER_SETTING_KEYS.cacheClearOnExit,
        value: "0",
        description: "managed-browser-cache-clear-on-exit-description",
        type: "toggle",
      },
      {
        // CAPTCHA provider gates (GAP-15): every gate defaults DENY. The
        // token + master toggle reuse the existing 2captcha rows above.
        key: "managed-browser-2captcha-disclosure",
        value: "0",
        description: "managed-browser-2captcha-disclosure-description",
        type: "toggle",
      },
      {
        key: "managed-browser-2captcha-domains",
        value: "",
        description: "managed-browser-2captcha-domains-description",
        type: "input",
      },
      {
        type: "number",
        key: "managed-browser-max-concurrent-sessions",
        value: "3",
        description: "managed-browser-max-concurrent-sessions-description",
      },
      {
        type: "number",
        key: "managed-browser-max-sessions-per-site",
        value: "2",
        description: "managed-browser-max-sessions-per-site-description",
      },
      {
        type: "toggle",
        key: "managed-browser-sign-in-enabled",
        value: "1",
        description: "managed-browser-sign-in-enabled-description",
      },
      {
        type: "toggle",
        key: "managed-browser-site-upsert-enabled",
        value: "1",
        description: "managed-browser-site-upsert-enabled-description",
      },
      {
        type: "toggle",
        key: "managed-browser-proxy-switch-enabled",
        value: "1",
        description: "managed-browser-proxy-switch-enabled-description",
      },
      {
        type: "toggle",
        key: "managed-browser-parallel-agents-enabled",
        value: "1",
        description: "managed-browser-parallel-agents-enabled-description",
      },
      {
        type: "toggle",
        key: "managed-browser-decision-enabled",
        value: "1",
        description: "managed-browser-decision-enabled-description",
      },
      {
        type: "toggle",
        key: MANAGED_BROWSER_SETTING_KEYS.alwaysAllowActions,
        value: "0",
        description: "managed-browser-always-allow-actions-description",
      },
      {
        // P01/E01: the decision-route row is SEEDED - a fresh install
        // must be able to persist the route (and the capability probe
        // flags) without a setting_row_missing failure.
        key: MANAGED_BROWSER_SETTING_KEYS.decisionRoute,
        value: "{\"version\":1,\"mode\":\"follow_chat\",\"chatDecisionModel\":null,\"batchSubAgentModel\":null,\"nativeProfile\":null,\"requestTimeoutMs\":null,\"chatCapabilities\":null}",
        description: "managed-browser-decision-route-description",
        type: "input",
      },
      {
        key: "managed-browser-2captcha-non-login",
        value: "0",
        description: "managed-browser-2captcha-non-login-description",
        type: "toggle",
      },
    ],
  },
  {
    name: twocaptchagroup,
    description: twocaptchadescription,
    items: [
      {
        key: twocaptchatoken,
        value: "",
        description: "2captcha-token-description",
        type: "input",
      },
      {
        key: twocaptcha_enabled,
        value: "0",
        description: "2captcha-enabled-description",
        type: "toggle",
      },
    ],
  },
  {
    name: embedding_group,
    description: embedding_group_description,
    items: [
      {
        key: default_embedding_model,
        value: "",
        description: "default-embedding-model-description",
        type: "select",
      },
    ],
  },
  {
    name: external_system,
    description: "external-system-group-description",
    items: [
      {
        key: "chrome_path",
        value: "",
        description: "chrome-path-description",
        type: "file",
      },
      {
        key: "firefox_path",
        value: "",
        description: "firefox-path-description",
        type: "file",
      },
    ],
  },
  {
    name: ai_preferences,
    description: ai_preferences_description,
    items: [
      {
        // Auto-dream background consolidation. Default-on per product spec;
        // user can disable via the system settings UI toggle.
        key: ai_auto_dream_enabled,
        value: "1",
        description: "ai-auto-dream-description",
        type: "toggle",
      },
      {
        // Durable user memory prompt injection. Default-on.
        key: ai_memory_injection_enabled,
        value: "1",
        description: "ai-memory-injection-description",
        type: "toggle",
      },
      {
        // User-authored static instructions injected into every AI chat
        // request. Empty by default = no injection. Mirrors CLAUDE.md.
        key: ai_custom_context_directive,
        value: "",
        description: "ai-custom-context-directive-description",
        type: "textarea",
      },
      {
        // Workspace memory prompt injection. Default-on.
        key: ai_workspace_memory_injection_enabled,
        value: "1",
        description: "ai-workspace-memory-injection-description",
        type: "toggle",
      },
      {
        // Workspace auto-dream background consolidation. Default-on.
        key: ai_workspace_auto_dream_enabled,
        value: "1",
        description: "ai-workspace-auto-dream-description",
        type: "toggle",
      },
      {
        // Manual workspace memory create/edit/delete. Default-on; disabling
        // does NOT delete stored memories and does NOT disable auto-dream.
        key: ai_workspace_manual_memory_enabled,
        value: "1",
        description: "ai-workspace-manual-memory-description",
        type: "toggle",
      },
      {
        // Bottom-right desktop float when main AI agent completes a turn or
        // a plan is ready for approval (only when main window is unfocused).
        key: ai_desktop_notify_enabled,
        value: "1",
        description: "ai-desktop-notify-description",
        type: "toggle",
      },
    ],
  },
];
