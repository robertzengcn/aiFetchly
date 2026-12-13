/**
 * Localized scheduled-loop notification text (UCS-18/UCS-25).
 *
 * Notifications are emitted from the Electron main process, where vue-i18n is
 * unavailable. This resolver mirrors the established offline pattern used by
 * email tooling: import the six renderer message tables and read the active
 * locale's strings directly. The runner supplies the locale from the system
 * setting store; extraction stays pure so it can be unit tested.
 */
import enMessages from "@/views/lang/en";
import zhMessages from "@/views/lang/zh";
import esMessages from "@/views/lang/es";
import frMessages from "@/views/lang/fr";
import deMessages from "@/views/lang/de";
import jaMessages from "@/views/lang/ja";

export type ScheduledLoopNotificationKind =
  | "permission_required"
  | "circuit_breaker";

export interface ScheduledLoopNotificationText {
  readonly title: string;
  readonly body: string;
}

const LOCALE_TABLES: Record<string, unknown> = {
  en: enMessages,
  zh: zhMessages,
  es: esMessages,
  fr: frMessages,
  de: deMessages,
  ja: jaMessages,
};

const KIND_KEYS: Record<
  ScheduledLoopNotificationKind,
  { title: string; body: string }
> = {
  permission_required: {
    title: "permissionRequiredTitle",
    body: "permissionRequiredBody",
  },
  circuit_breaker: {
    title: "pausedTitle",
    body: "pausedBody",
  },
};

interface NotificationSection {
  readonly notifications?: Record<string, unknown>;
}

function notificationSection(
  root: unknown
): NotificationSection | undefined {
  return (
    root as
      | {
          aiChatV2?: { scheduledLoop?: NotificationSection };
        }
      | undefined
  )?.aiChatV2?.scheduledLoop;
}

function readString(
  section: NotificationSection | undefined,
  key: string
): string | undefined {
  const value = section?.notifications?.[key];
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

/**
 * Resolve the notification title/body for the active (or fallback English)
 * locale. `{tool}` is interpolated when a tool name is supplied.
 */
export function resolveScheduledLoopNotificationText(
  locale: string,
  kind: ScheduledLoopNotificationKind,
  toolName?: string
): ScheduledLoopNotificationText {
  const keys = KIND_KEYS[kind];
  const table =
    notificationSection(
      LOCALE_TABLES[locale.slice(0, 2).toLowerCase()]
    ) ?? undefined;
  const fallback = notificationSection(LOCALE_TABLES.en);
  const title =
    readString(table, keys.title) ?? readString(fallback, keys.title) ?? "";
  const bodyTemplate =
    readString(table, keys.body) ?? readString(fallback, keys.body) ?? "";
  const body = toolName
    ? bodyTemplate.split("{tool}").join(toolName)
    : bodyTemplate.split("{tool}").join("");
  return { title, body };
}
