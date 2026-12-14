import { SystemSettingModule } from "@/modules/SystemSettingModule";
import { bumpProviderConfigVersion } from "@/service/aiProvider/AIProviderConfigVersion";
import { isManagedBrowserReleaseFlagEnabled } from "@/config/featureFlags";
import {
  MANAGED_BROWSER_CACHE_DEFAULTS,
  MANAGED_BROWSER_MAX_CONCURRENT_SESSIONS_DEFAULT,
  MANAGED_BROWSER_MAX_CONCURRENT_SESSIONS_MAX,
  MANAGED_BROWSER_SETTING_KEYS,
  clampCacheMaxSizeMb,
  parseCacheMaxSizeMb,
  parseStoredToggle,
} from "@/config/managedBrowser";
import type { EffectiveManagedBrowserSettings } from "@/entityTypes/managedBrowserTypes";

/**
 * Managed-browser settings (technical design §7.4; PRD FR-SETTING-001/002).
 *
 * Reads user preferences through `SystemSettingModule` (never a repository)
 * and composes the EFFECTIVE settings with release-flag precedence. The
 * release flag is evaluated separately and can suspend new sessions WITHOUT
 * mutating stored user values. Disabling rejects before cookie decryption or
 * worker creation (enforced by ManagedBrowserModule's start order).
 */

/**
 * N01/design 5.3: parse the stored decision-route settings. The stored
 * value is a version-1 JSON object; unparseable/foreign-version input
 * falls back to `follow_chat` with no profile (never a broken route).
 */
function parseBoundedString(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && value.length <= maxLen ? trimmed : null;
}

function parseNativeProfile(
  mode: "follow_chat" | "native_profile",
  rawProfile: unknown
): EffectiveManagedBrowserSettings["decisionRoute"]["nativeProfile"] {
  if (
    mode !== "native_profile" ||
    typeof rawProfile !== "object" ||
    rawProfile === null
  ) {
    return null;
  }
  const profile = rawProfile as Record<string, unknown>;
  const displayName =
    typeof profile.displayName === "string" &&
    profile.displayName.trim().length > 0
      ? profile.displayName.trim().slice(0, 100)
      : null;
  const baseUrl =
    typeof profile.baseUrl === "string" &&
    /^https:\/\//.test(profile.baseUrl.trim()) &&
    profile.baseUrl.trim().length <= 500
      ? profile.baseUrl.trim()
      : null;
  const model =
    typeof profile.model === "string" && profile.model.trim().length > 0
      ? profile.model.trim().slice(0, 200)
      : null;
  const apiKeyRef =
    profile.apiKeyRef === "chat" || profile.apiKeyRef === "none"
      ? profile.apiKeyRef
      : null;
  return displayName && baseUrl && model && apiKeyRef
    ? { displayName, baseUrl, model, apiKeyRef }
    : null;
}

function parseChatCapabilities(
  rawCaps: unknown
): EffectiveManagedBrowserSettings["decisionRoute"]["chatCapabilities"] {
  if (typeof rawCaps !== "object" || rawCaps === null) {
    return null;
  }
  const caps = rawCaps as Record<string, unknown>;
  if (
    typeof caps.structuredJsonSchema !== "boolean" ||
    typeof caps.forcedToolDecision !== "boolean"
  ) {
    return null;
  }
  return {
    structuredJsonSchema: caps.structuredJsonSchema,
    forcedToolDecision: caps.forcedToolDecision,
    providerRevision:
      typeof caps.providerRevision === "string"
        ? caps.providerRevision.slice(0, 128)
        : null,
  };
}

function parseDecisionRouteRaw(
  raw: string | null
): EffectiveManagedBrowserSettings["decisionRoute"] {
  const fallback: EffectiveManagedBrowserSettings["decisionRoute"] = {
    version: 1,
    mode: "follow_chat",
    chatDecisionModel: null,
    batchSubAgentModel: null,
    nativeProfile: null,
    requestTimeoutMs: null,
    chatCapabilities: null,
  };
  if (raw == null || raw.trim() === "") {
    return fallback;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return fallback;
    }
    const record = parsed as Record<string, unknown>;
    if (record.version !== 1) {
      return fallback;
    }
    const mode =
      record.mode === "native_profile" ? "native_profile" : "follow_chat";
    const requestTimeoutMs =
      typeof record.requestTimeoutMs === "number" &&
      Number.isFinite(record.requestTimeoutMs) &&
      record.requestTimeoutMs > 0
        ? Math.min(Math.floor(record.requestTimeoutMs), 10_000)
        : null;
    return {
      version: 1,
      mode,
      chatDecisionModel: parseBoundedString(record.chatDecisionModel, 200),
      batchSubAgentModel: parseBoundedString(record.batchSubAgentModel, 200),
      nativeProfile: parseNativeProfile(mode, record.nativeProfile),
      requestTimeoutMs,
      chatCapabilities: parseChatCapabilities(record.chatCapabilities),
    };
  } catch {
    return fallback;
  }
}

/** Parse a bounded positive integer setting; null when unset/invalid. */
function parseBoundedInt(raw: string | null, min: number, max: number): number | null {
  if (raw === null || raw.trim() === "") {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return Math.max(min, Math.min(parsed, max));
}

/** Structural reader so tests inject a fake without touching the DB. */
export interface ManagedBrowserSettingReader {
  getSettingValue(key: string): Promise<string | null>;
}

/** Key-based write surface (SystemSettingModule implements both). */
export interface ManagedBrowserSettingWriter {
  getSettingItem(key: string): Promise<{ id: number } | null>;
  updateSystemSetting(
    settingId: number,
    settingValue: string | null
  ): Promise<unknown>;
  /**
   * P01/E01: insert a MISSING setting row (key + value) — a fresh
   * install's managed-browser group rows may not exist yet; a preference
   * write must not fail with setting_row_missing. Optional for legacy
   * writers; when absent a missing row still fails closed.
   */
  insertSettingRow?(key: string, value: string | null): Promise<unknown>;
}

/** User-controllable preference patch for the settings panel. */
export interface ManagedBrowserPreferencePatch {
  readonly browserEnabled?: boolean;
  readonly cacheEnabled?: boolean;
  readonly cacheMaxSizeMb?: number;
  readonly clearCacheOnExit?: boolean;
  /** M-FR-06: concurrent-session cap (clamped 1..5). */
  readonly maxConcurrentSessions?: number;
  /** M-FR-06: per-site session cap (clamped 1..10). */
  readonly maxSessionsPerSite?: number;
  /** T25/T29: per-feature kill switches. */
  readonly signInEnabled?: boolean;
  readonly siteUpsertEnabled?: boolean;
  readonly proxySwitchEnabled?: boolean;
  readonly parallelAgentsEnabled?: boolean;
  readonly browserDecisionEnabled?: boolean;
  readonly alwaysAllowActions?: boolean;
  /**
   * N01/design 5.3: the decision-route patch. Merged into the stored
   * versioned JSON; fields the caller omits keep their stored values.
   */
  readonly decisionRoute?: {
    readonly mode?: "follow_chat" | "native_profile";
    readonly chatDecisionModel?: string | null;
    /** C02/M-FR-12: the batch lane sub-agent model override. */
    readonly batchSubAgentModel?: string | null;
    readonly nativeProfile?: {
      readonly displayName: string;
      readonly baseUrl: string;
      readonly model: string;
      readonly apiKeyRef: "chat" | "none";
    } | null;
    readonly requestTimeoutMs?: number | null;
    /** R01/D-FR-18: probed chat output capabilities (settings probe). */
    readonly chatCapabilities?: {
      readonly structuredJsonSchema: boolean;
      readonly forcedToolDecision: boolean;
      readonly providerRevision?: string | null;
    } | null;
  };
}

export class ManagedBrowserSettingsModule {
  private readonly reader: ManagedBrowserSettingReader;
  private readonly writer: ManagedBrowserSettingWriter | null;
  private readonly releaseFlagEnabled: () => boolean;

  constructor(
    reader: ManagedBrowserSettingReader = new SystemSettingModule(),
    releaseFlagEnabled: () => boolean = isManagedBrowserReleaseFlagEnabled,
    writer: ManagedBrowserSettingWriter | null = reader as Partial<ManagedBrowserSettingWriter> as ManagedBrowserSettingWriter | null
  ) {
    this.reader = reader;
    this.releaseFlagEnabled = releaseFlagEnabled;
    this.writer = writer;
  }

  /**
   * Effective enablement (PRD §8.9):
   *   application release flag AND user managed-browser setting
   */
  public async getEffectiveSettings(): Promise<EffectiveManagedBrowserSettings> {
    const [
      browserRaw,
      cacheRaw,
      cacheMaxRaw,
      clearOnExitRaw,
      maxSessionsRaw,
      perSiteRaw,
      signInRaw,
      siteUpsertRaw,
      proxySwitchRaw,
      parallelRaw,
      decisionRaw,
      alwaysAllowRaw,
    ] =
      await Promise.all([
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.browserEnabled
        ),
        this.reader.getSettingValue(MANAGED_BROWSER_SETTING_KEYS.cacheEnabled),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.cacheMaxSizeMb
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.cacheClearOnExit
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.maxConcurrentSessions
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.maxSessionsPerSite
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.signInEnabled
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.siteUpsertEnabled
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.proxySwitchEnabled
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.parallelAgentsEnabled
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.browserDecisionEnabled
        ),
        this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.alwaysAllowActions
        ),
      ]);

    // User preference defaults ON (FR-SETTING-001 / FR-CACHE-001).
    const userBrowserEnabled = parseStoredToggle(browserRaw, true);
    const cacheEnabled = parseStoredToggle(cacheRaw, true);

    const releaseEnabled = this.releaseFlagEnabled();
    const browserEnabled = releaseEnabled && userBrowserEnabled;
    const disabledReasonCode = browserEnabled
      ? null
      : releaseEnabled
      ? "user_setting_disabled"
      : "release_flag_disabled";

    return {
      browserEnabled,
      cacheEnabled,
      cacheMaxBytes: parseCacheMaxSizeMb(cacheMaxRaw) * 1024 * 1024,
      clearCacheOnExit: parseStoredToggle(clearOnExitRaw, false),
      disabledReasonCode,
      // M-FR-06: configurable caps (defaults when unset).
      maxConcurrentSessions:
        parseBoundedInt(
          maxSessionsRaw,
          1,
          MANAGED_BROWSER_MAX_CONCURRENT_SESSIONS_MAX
        ) ?? MANAGED_BROWSER_MAX_CONCURRENT_SESSIONS_DEFAULT,
      maxSessionsPerSite: parseBoundedInt(perSiteRaw, 1, 10) ?? 2,
      // T25/T29: per-feature switches default ON; "0" turns a feature off.
      signInEnabled: parseStoredToggle(signInRaw, true),
      siteUpsertEnabled: parseStoredToggle(siteUpsertRaw, true),
      proxySwitchEnabled: parseStoredToggle(proxySwitchRaw, true),
      parallelAgentsEnabled: parseStoredToggle(parallelRaw, true),
      browserDecisionEnabled: parseStoredToggle(decisionRaw, true),
      alwaysAllowActions: parseStoredToggle(alwaysAllowRaw, false),
      // N01/design 5.3: the versioned decision-route settings (validated;
      // anything unparseable falls back to follow_chat with no profile).
      decisionRoute: parseDecisionRouteRaw(
        await this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.decisionRoute
        )
      ),
    };
  }

  /** Read the raw stored browser toggle (for the settings UI's active-check). */
  public async getStoredBrowserEnabled(): Promise<boolean> {
    const raw = await this.reader.getSettingValue(
      MANAGED_BROWSER_SETTING_KEYS.browserEnabled
    );
    return parseStoredToggle(raw, true);
  }

  /**
   * Persist a user preference patch (settings panel). Rows are seeded by
   * settinggroupInit; a missing row is a setup error, not a silent default.
   * Returns the refreshed effective settings.
   */
  /**
   * P01: a per-module write mutex — independent preference updates
   * serialize through this chain so two awaited read/merge/write cycles
   * can never interleave (a lost update dropped one caller's changes).
   */
  private preferenceWriteChain: Promise<unknown> = Promise.resolve();

  public async updatePreferences(
    patch: ManagedBrowserPreferencePatch
  ): Promise<EffectiveManagedBrowserSettings> {
    const run = this.preferenceWriteChain.then(() =>
      this.updatePreferencesLocked(patch)
    );
    this.preferenceWriteChain = run.catch(() => undefined);
    return await run;
  }

  private mergeModelOverride(
    patchValue: string | null | undefined,
    currentValue: string | null
  ): string | null {
    if (patchValue === undefined) {
      return currentValue;
    }
    if (patchValue === null) {
      return null;
    }
    return patchValue.trim().slice(0, 200) || null;
  }

  private mergeDecisionRoute(
    current: EffectiveManagedBrowserSettings["decisionRoute"],
    patchRoute: NonNullable<ManagedBrowserPreferencePatch["decisionRoute"]>
  ): EffectiveManagedBrowserSettings["decisionRoute"] {
    const nativeProfile =
      patchRoute.nativeProfile !== undefined
        ? patchRoute.nativeProfile
        : current.nativeProfile;
    return {
      version: 1,
      mode: patchRoute.mode ?? current.mode,
      chatDecisionModel: this.mergeModelOverride(
        patchRoute.chatDecisionModel,
        current.chatDecisionModel
      ),
      batchSubAgentModel: this.mergeModelOverride(
        patchRoute.batchSubAgentModel,
        current.batchSubAgentModel
      ),
      nativeProfile:
        nativeProfile === null
          ? null
          : {
              displayName: nativeProfile.displayName.trim().slice(0, 100),
              baseUrl: nativeProfile.baseUrl.trim(),
              model: nativeProfile.model.trim().slice(0, 200),
              apiKeyRef: nativeProfile.apiKeyRef,
            },
      requestTimeoutMs:
        patchRoute.requestTimeoutMs === undefined
          ? current.requestTimeoutMs
          : patchRoute.requestTimeoutMs === null
            ? null
            : Math.min(Math.floor(patchRoute.requestTimeoutMs), 10_000),
      chatCapabilities:
        patchRoute.chatCapabilities === undefined
          ? current.chatCapabilities
          : patchRoute.chatCapabilities === null
            ? null
            : {
                structuredJsonSchema:
                  patchRoute.chatCapabilities.structuredJsonSchema,
                forcedToolDecision:
                  patchRoute.chatCapabilities.forcedToolDecision,
                providerRevision:
                  patchRoute.chatCapabilities.providerRevision ?? null,
              },
    };
  }

  private isDecisionRelevantChange(
    patch: ManagedBrowserPreferencePatch
  ): boolean {
    const route = patch.decisionRoute;
    const routeChangesBehavior =
      route !== undefined &&
      (route.mode !== undefined ||
        route.chatDecisionModel !== undefined ||
        route.batchSubAgentModel !== undefined ||
        route.nativeProfile !== undefined ||
        route.requestTimeoutMs !== undefined);
    return (
      routeChangesBehavior ||
      patch.browserDecisionEnabled !== undefined ||
      patch.parallelAgentsEnabled !== undefined ||
      patch.maxConcurrentSessions !== undefined ||
      patch.maxSessionsPerSite !== undefined ||
      patch.signInEnabled !== undefined
    );
  }

  private async updatePreferencesLocked(
    patch: ManagedBrowserPreferencePatch
  ): Promise<EffectiveManagedBrowserSettings> {
    if (!this.writer) {
      throw new Error("setting_writer_unavailable");
    }
    const writes: Array<Promise<unknown>> = [];
    const scalarEntries: ReadonlyArray<
      readonly [string, boolean | number | undefined]
    > = [
      [MANAGED_BROWSER_SETTING_KEYS.browserEnabled, patch.browserEnabled],
      [MANAGED_BROWSER_SETTING_KEYS.maxConcurrentSessions, patch.maxConcurrentSessions],
      [MANAGED_BROWSER_SETTING_KEYS.maxSessionsPerSite, patch.maxSessionsPerSite],
      [MANAGED_BROWSER_SETTING_KEYS.signInEnabled, patch.signInEnabled],
      [MANAGED_BROWSER_SETTING_KEYS.siteUpsertEnabled, patch.siteUpsertEnabled],
      [MANAGED_BROWSER_SETTING_KEYS.proxySwitchEnabled, patch.proxySwitchEnabled],
      [MANAGED_BROWSER_SETTING_KEYS.parallelAgentsEnabled, patch.parallelAgentsEnabled],
      [MANAGED_BROWSER_SETTING_KEYS.browserDecisionEnabled, patch.browserDecisionEnabled],
      [MANAGED_BROWSER_SETTING_KEYS.alwaysAllowActions, patch.alwaysAllowActions],
      [MANAGED_BROWSER_SETTING_KEYS.cacheEnabled, patch.cacheEnabled],
      [MANAGED_BROWSER_SETTING_KEYS.cacheClearOnExit, patch.clearCacheOnExit],
    ];
    for (const [key, value] of scalarEntries) {
      if (value !== undefined) {
        writes.push(
          this.writeStoredValue(
            key,
            typeof value === "boolean" ? (value ? "1" : "0") : String(value)
          )
        );
      }
    }
    if (patch.decisionRoute !== undefined) {
      const current = parseDecisionRouteRaw(
        await this.reader.getSettingValue(
          MANAGED_BROWSER_SETTING_KEYS.decisionRoute
        )
      );
      writes.push(
        this.writeStoredValue(
          MANAGED_BROWSER_SETTING_KEYS.decisionRoute,
          JSON.stringify(this.mergeDecisionRoute(current, patch.decisionRoute))
        )
      );
    }
    if (patch.cacheMaxSizeMb !== undefined) {
      writes.push(
        this.writeStoredValue(
          MANAGED_BROWSER_SETTING_KEYS.cacheMaxSizeMb,
          String(clampCacheMaxSizeMb(patch.cacheMaxSizeMb))
        )
      );
    }
    await Promise.all(writes);
    if (this.isDecisionRelevantChange(patch)) {
      bumpProviderConfigVersion();
    }
    return this.getEffectiveSettings();
  }

  private async writeStoredValue(key: string, value: string): Promise<unknown> {
    const writer = this.writer as ManagedBrowserSettingWriter;
    const item = await writer.getSettingItem(key);
    if (!item) {
      // P01/E01: a fresh install may not have seeded the managed-browser
      // group rows yet — create the row instead of failing every first
      // preference write with setting_row_missing.
      if (typeof writer.insertSettingRow !== "function") {
        throw new Error("setting_row_missing");
      }
      await writer.insertSettingRow(key, value);
      const created = await writer.getSettingItem(key);
      if (!created) {
        throw new Error("setting_row_missing");
      }
      return await writer.updateSystemSetting(created.id, value);
    }
    return writer.updateSystemSetting(item.id, value);
  }
}

/** Re-export for callers building the settings UI's size bounds label. */
export const MANAGED_BROWSER_CACHE_LIMITS = {
  minMb: MANAGED_BROWSER_CACHE_DEFAULTS.minMaxSizeMb,
  maxMb: MANAGED_BROWSER_CACHE_DEFAULTS.maxMaxSizeMb,
  defaultMb: MANAGED_BROWSER_CACHE_DEFAULTS.defaultMaxSizeMb,
} as const;
