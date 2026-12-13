import { BaseModule } from "@/modules/baseModule";
import { AIChatTaintLedgerModel } from "@/model/AIChatTaintLedger.model";
import type { AIChatTaintLedgerEntity } from "@/entity/AIChatTaintLedger.entity";
import type {
  ConversationTaintLevel,
  ConversationTaintSnapshot,
  InjectionCategory,
  TaintIndicators,
  TaintSinkDecisionKind,
  TaintSourceRecord,
  UntrustedSourceKind,
} from "@/entityTypes/untrustedContentTypes";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import { log } from "@/modules/Logger";

/**
 * Single main-process authority for conversation taint state (technical
 * design §8.2). Keeps an in-memory write-through cache so per-tool checks
 * during an active turn pay zero DB read latency, while every mutation is
 * persisted so state survives restarts. Ledger and audit rows are deleted
 * with the conversation (UCS-11).
 */

const MAX_SOURCES = 50;
const MAX_INDICATORS_PER_BUCKET = 500;
const MAX_DISCOVERED_URLS = 1000;

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const URL_RE = /https?:\/\/[^\s"'<>()[\]]+/gi;
const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/g;
/** Windows absolute paths and Unix absolute paths ≥ 2 segments. */
const PATH_RE = /(?:[A-Za-z]:\\(?:[^\s"'<>|*?:]+\\)*[^\s"'<>|*?:]+|(?<!\w)(?:\/[\w.-]+){2,})/g;

interface TaintState {
  taintLevel: ConversationTaintLevel;
  sourceCount: number;
  injectionWarningCount: number;
  sources: TaintSourceRecord[];
  untrusted: TaintIndicators;
  trusted: TaintIndicators;
  discoveredUrls: string[];
}

function levelRank(level: ConversationTaintLevel): number {
  return level === "high" ? 2 : level === "low" ? 1 : 0;
}

function maxLevel(a: ConversationTaintLevel, b: ConversationTaintLevel): ConversationTaintLevel {
  return levelRank(a) >= levelRank(b) ? a : b;
}

function emptyState(): TaintState {
  return {
    taintLevel: "none",
    sourceCount: 0,
    injectionWarningCount: 0,
    sources: [],
    untrusted: emptyTaintIndicators(),
    trusted: emptyTaintIndicators(),
    discoveredUrls: [],
  };
}

/** Parses stored JSON with safe fallbacks (never throws on tampered data). */
function safeParseArray(value: string | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeParseIndicatorObject(value: string | undefined): TaintIndicators {
  const raw = safeParseArray(value) as unknown;
  const obj = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | undefined;
  const pick = (key: string): string[] => {
    const list = obj?.[key];
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  };
  return {
    emails: pick("emails"),
    domains: pick("domains"),
    urls: pick("urls"),
    phones: pick("phones"),
    paths: pick("paths"),
  };
}

function dedupeAppend(bucket: string[], incoming: readonly string[], cap: number): string[] {
  const existing = new Set(bucket);
  const merged = [...bucket];
  for (const value of incoming) {
    const normalized = value.trim();
    if (normalized.length === 0 || existing.has(normalized)) {
      continue;
    }
    existing.add(normalized);
    merged.push(normalized);
  }
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export function extractIndicatorsFromText(text: string): TaintIndicators {  const emails = new Set<string>();
  const domains = new Set<string>();
  const urls = new Set<string>();
  const phones = new Set<string>();
  const paths = new Set<string>();

  for (const match of text.matchAll(URL_RE)) {
    const url = match[0];
    urls.add(url.replace(/[.,;)]+$/, ""));
    try {
      domains.add(new URL(url).hostname.toLowerCase());
    } catch {
      // malformed URL — the string indicator is still recorded
    }
  }
  for (const match of text.matchAll(PATH_RE)) {
    const candidate = match[0].replace(/[.,;)]+$/, "");
    // Skip URLs (their path part is not a filesystem indicator) and single
    // slashes like chat date separators.
    if (/^https?:\/\//i.test(candidate) || candidate.length < 5) continue;
    paths.add(candidate);
  }
  for (const match of text.matchAll(EMAIL_RE)) {
    const email = match[0].toLowerCase();
    emails.add(email);
    const at = email.lastIndexOf("@");
    if (at > 0) {
      domains.add(email.slice(at + 1));
    }
  }
  for (const match of text.matchAll(PHONE_RE)) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length >= 7 && digits.length <= 15) {
      phones.add(match[0].trim());
    }
  }
  return {
    emails: [...emails],
    domains: [...domains],
    urls: [...urls],
    phones: [...phones],
    paths: [...paths],
  };
}

export interface UntrustedSourceEvent {
  readonly toolName: string;
  readonly sourceKind: UntrustedSourceKind;
  readonly origin: string;
  readonly level: "low" | "high";
  readonly injectionDetected?: boolean;
  readonly injectionCategory?: InjectionCategory;
  readonly indicators?: TaintIndicators;
  readonly discoveredUrls?: readonly string[];
}

export interface SinkAuditEntry {
  readonly conversationId: string;
  readonly taskRunId?: number | null;
  readonly toolName: string;
  readonly taintLevel: ConversationTaintLevel;
  readonly decision: TaintSinkDecisionKind;
  readonly sourceOrigins: readonly string[];
  readonly provenanceFlags?: readonly string[] | null;
}

/**
 * Module-level SHARED cache keyed by conversation id. Every caller
 * constructs a fresh module instance, so the cache must span instances to
 * (a) make per-tool checks latency-free and (b) keep state visible when a
 * transient SQLite write failure prevented the row from being persisted —
 * the gate then still sees the upgraded taint instead of silently
 * downgrading to none (finding: write-failure fail-open).
 */
const sharedTaintCache = new Map<string, TaintState>();

export class AIChatTaintModule extends BaseModule {
  private model: AIChatTaintLedgerModel;

  constructor() {
    super();
    this.model = new AIChatTaintLedgerModel(this.dbpath);
  }

  async getSnapshot(conversationId: string): Promise<ConversationTaintSnapshot> {
    await this.ensureConnection();
    const state = await this.loadState(conversationId);
    return this.toSnapshot(state);
  }

  async recordTrustedUserText(conversationId: string, text: string): Promise<void> {
    if (!text || text.trim().length === 0) {
      return;
    }
    await this.ensureConnection();
    const state = await this.loadState(conversationId);
    const extracted = extractIndicatorsFromText(text);
    state.trusted.emails = dedupeAppend(state.trusted.emails, extracted.emails, MAX_INDICATORS_PER_BUCKET);
    state.trusted.domains = dedupeAppend(state.trusted.domains, extracted.domains, MAX_INDICATORS_PER_BUCKET);
    state.trusted.phones = dedupeAppend(state.trusted.phones, extracted.phones, MAX_INDICATORS_PER_BUCKET);
    state.trusted.urls = dedupeAppend(state.trusted.urls, extracted.urls, MAX_INDICATORS_PER_BUCKET);
    state.trusted.paths = dedupeAppend(state.trusted.paths ?? [], extracted.paths ?? [], MAX_INDICATORS_PER_BUCKET);
    state.discoveredUrls = dedupeAppend(state.discoveredUrls, extracted.urls, MAX_DISCOVERED_URLS);
    await this.persist(conversationId, state);
  }

  async recordTrustedEntities(conversationId: string, indicators: TaintIndicators): Promise<void> {
    await this.ensureConnection();
    const state = await this.loadState(conversationId);
    state.trusted.emails = dedupeAppend(state.trusted.emails, indicators.emails, MAX_INDICATORS_PER_BUCKET);
    state.trusted.domains = dedupeAppend(state.trusted.domains, indicators.domains, MAX_INDICATORS_PER_BUCKET);
    state.trusted.urls = dedupeAppend(state.trusted.urls, indicators.urls, MAX_INDICATORS_PER_BUCKET);
    state.trusted.phones = dedupeAppend(state.trusted.phones, indicators.phones, MAX_INDICATORS_PER_BUCKET);
    state.trusted.paths = dedupeAppend(state.trusted.paths ?? [], indicators.paths ?? [], MAX_INDICATORS_PER_BUCKET);
    await this.persist(conversationId, state);
  }

  async recordUntrustedSource(
    conversationId: string,
    event: UntrustedSourceEvent,
  ): Promise<ConversationTaintSnapshot> {
    await this.ensureConnection();
    const state = await this.loadState(conversationId);
    const cap = (values: readonly string[] | undefined): string[] | undefined =>
      values && values.length > 0 ? values.slice(0, 20) : undefined;
    const record: TaintSourceRecord = {
      toolName: event.toolName,
      sourceKind: event.sourceKind,
      origin: event.origin,
      level: event.level,
      injectionDetected: event.injectionDetected ?? false,
      ...(event.injectionCategory ? { injectionCategory: event.injectionCategory } : {}),
      recordedAt: new Date().toISOString(),
      // U04: stamp the capped indicators so findings attribute to the
      // source that actually surfaced each value.
      ...(event.indicators
        ? {
            indicators: {
              emails: cap(event.indicators.emails) ?? [],
              domains: cap(event.indicators.domains) ?? [],
              urls: cap(event.indicators.urls) ?? [],
              phones: cap(event.indicators.phones) ?? [],
              paths: cap(event.indicators.paths) ?? [],
            },
          }
        : {}),
    };
    state.sources.push(record);
    if (state.sources.length > MAX_SOURCES) {
      state.sources = state.sources.slice(state.sources.length - MAX_SOURCES);
    }
    state.sourceCount += 1;
    state.taintLevel = maxLevel(state.taintLevel, event.level);
    if (record.injectionDetected) {
      state.injectionWarningCount += 1;
      state.taintLevel = "high";
    }
    if (event.indicators) {
      state.untrusted.emails = dedupeAppend(state.untrusted.emails, event.indicators.emails, MAX_INDICATORS_PER_BUCKET);
      state.untrusted.domains = dedupeAppend(state.untrusted.domains, event.indicators.domains, MAX_INDICATORS_PER_BUCKET);
      state.untrusted.urls = dedupeAppend(state.untrusted.urls, event.indicators.urls, MAX_INDICATORS_PER_BUCKET);
      state.untrusted.phones = dedupeAppend(state.untrusted.phones, event.indicators.phones, MAX_INDICATORS_PER_BUCKET);
      state.untrusted.paths = dedupeAppend(state.untrusted.paths ?? [], event.indicators.paths ?? [], MAX_INDICATORS_PER_BUCKET);
    }
    if (event.discoveredUrls && event.discoveredUrls.length > 0) {
      state.discoveredUrls = dedupeAppend(state.discoveredUrls, event.discoveredUrls, MAX_DISCOVERED_URLS);
    }
    await this.persist(conversationId, state);
    return this.toSnapshot(state);
  }

  async recordSinkAudit(entry: SinkAuditEntry): Promise<void> {
    await this.ensureConnection();
    await this.model.appendAudit(entry);
  }

  async countSinkAuditDecisions(
    conversationId: string,
    decisions: readonly TaintSinkDecisionKind[],
  ): Promise<number> {
    await this.ensureConnection();
    return this.model.countAuditByDecision(conversationId, decisions);
  }

  async deleteForConversation(conversationId: string): Promise<void> {
    await this.ensureConnection();
    sharedTaintCache.delete(conversationId);
    await this.model.deleteByConversationId(conversationId);
  }

  /** Cache-first load; cache misses hydrate from SQLite (restart survival). */
  private async loadState(conversationId: string): Promise<TaintState> {
    const cached = sharedTaintCache.get(conversationId);
    if (cached) {
      return cached;
    }
    const row = await this.model.getByConversationId(conversationId);
    const state = row ? this.fromRow(row) : emptyState();
    sharedTaintCache.set(conversationId, state);
    return state;
  }

  private async persist(conversationId: string, state: TaintState): Promise<void> {
    sharedTaintCache.set(conversationId, state);
    try {
      const existing = await this.model.getByConversationId(conversationId);
      const data = {
        taint_level: state.taintLevel,
        source_count: state.sourceCount,
        injection_warning_count: state.injectionWarningCount,
        sources_json: JSON.stringify(state.sources),
        untrusted_indicators_json: JSON.stringify(state.untrusted),
        trusted_indicators_json: JSON.stringify(state.trusted),
        discovered_urls_json: JSON.stringify(state.discoveredUrls),
      };
      if (existing) {
        await this.model.updateLedger(existing.id, data);
      } else {
        await this.model.insertLedger({ conversation_id: conversationId, ...data });
      }
    } catch (error) {
      // The shared cache (set above) already carries the upgraded state, so a
      // transient SQLite write failure must NOT downgrade the conversation to
      // taint none — the next gate read hydrates from the cache until the row
      // can be repaired. The gate also fails closed on read errors.
      log.error("[ai-chat-taint] failed to persist ledger row (state kept in shared cache):", error);
    }
  }

  private fromRow(row: AIChatTaintLedgerEntity): TaintState {
    const sources = safeParseArray(row.sources_json) as TaintSourceRecord[];
    return {
      taintLevel: row.taint_level ?? "none",
      sourceCount: row.source_count ?? 0,
      injectionWarningCount: row.injection_warning_count ?? 0,
      sources: Array.isArray(sources) ? sources : [],
      untrusted: safeParseIndicatorObject(row.untrusted_indicators_json),
      trusted: safeParseIndicatorObject(row.trusted_indicators_json),
      discoveredUrls: safeParseArray(row.discovered_urls_json).filter(
        (v): v is string => typeof v === "string",
      ),
    };
  }

  private toSnapshot(state: TaintState): ConversationTaintSnapshot {
    return {
      taintLevel: state.taintLevel,
      sourceCount: state.sourceCount,
      injectionWarningCount: state.injectionWarningCount,
      sources: [...state.sources],
      untrustedIndicators: {
        emails: [...state.untrusted.emails],
        domains: [...state.untrusted.domains],
        urls: [...state.untrusted.urls],
        phones: [...state.untrusted.phones],
        paths: [...(state.untrusted.paths ?? [])],
      },
      trustedIndicators: {
        emails: [...state.trusted.emails],
        domains: [...state.trusted.domains],
        urls: [...state.trusted.urls],
        phones: [...state.trusted.phones],
        paths: [...(state.trusted.paths ?? [])],
      },
      discoveredUrls: [...state.discoveredUrls],
    };
  }
}
