/**
 * Localized reader progress text (U17). Progress events are emitted from
 * the main process, where vue-i18n is unavailable; this mirrors the
 * offline message-table pattern used by scheduled-loop notifications.
 * The executor localizes by PHASE (single emit per phase — reader and
 * executor no longer double-emit "fetching").
 */
import enMessages from "@/views/lang/en";
import zhMessages from "@/views/lang/zh";
import esMessages from "@/views/lang/es";
import frMessages from "@/views/lang/fr";
import deMessages from "@/views/lang/de";
import jaMessages from "@/views/lang/ja";

export type ReaderProgressPhase = "fetching" | "extracting";

const LOCALE_TABLES: Record<string, unknown> = {
  en: enMessages,
  zh: zhMessages,
  es: esMessages,
  fr: frMessages,
  de: deMessages,
  ja: jaMessages,
};

const FALLBACKS: Record<ReaderProgressPhase, string> = {
  fetching: "Fetching page…",
  extracting: "Extracting safely…",
};

function progressSection(root: unknown): Record<string, unknown> | undefined {
  return (
    root as
      | {
          untrustedContent?: { progress?: Record<string, unknown> };
        }
      | undefined
  )?.untrustedContent?.progress;
}

/** Resolve the localized progress label for a phase (English fallback). */
export function resolveReaderProgressText(
  locale: string,
  phase: ReaderProgressPhase
): string {
  const table = progressSection(
    LOCALE_TABLES[locale.slice(0, 2).toLowerCase()]
  );
  const value = table?.[phase];
  if (typeof value === "string" && value.trim().length > 0) return value;
  const fallback = progressSection(LOCALE_TABLES.en)?.[phase];
  if (typeof fallback === "string" && fallback.trim().length > 0) {
    return fallback;
  }
  return FALLBACKS[phase];
}
