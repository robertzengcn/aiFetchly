import { BaseModule } from "@/modules/baseModule";
import { AIChatTaintLedgerModel } from "@/model/AIChatTaintLedger.model";
import { AIChatMessageModel } from "@/model/AIChatMessage.model";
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
import {
  INJECTION_CATEGORIES,
  emptyTaintIndicators,
} from "@/entityTypes/untrustedContentTypes";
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

/** Minimal message shape for ledger rebuilds (U14). */
export interface LedgerRebuildMessage {
  readonly content: string;
  readonly metadata?: unknown;
}

const SOURCE_KINDS: ReadonlySet<string> = new Set([
  "web_page",
  "web_extract",
  "web_contacts",
  "search_results",
  "email_message",
  "attachment",
  "knowledge_document",
  "browser_observation",
  "mcp_tool",
]);

interface EnvelopeFacts {
  readonly toolName: string;
  readonly sourceKind: UntrustedSourceKind;
  readonly origin: string;
  readonly level: "low" | "high";
  readonly injectionDetected: boolean;
  readonly injectionCategory?: InjectionCategory;
}

/** Extract untrusted-envelope facts from one persisted message, or null. */
function envelopeFactsFromMessage(
  message: LedgerRebuildMessage
): EnvelopeFacts | null {
  let metadata: unknown = message.metadata;
  if (typeof metadata === "string") {
    try {
      metadata = JSON.parse(metadata) as unknown;
    } catch {
      return null;
    }
  }
  if (!metadata || typeof metadata !== "object") return null;
  const record = metadata as Record<string, unknown>;
  const envelope = record.envelope as Record<string, unknown> | undefined;
  if (!envelope || envelope.content_trust !== "untrusted_external") {
    return null;
  }
  const sourceKindRaw = envelope.source_kind;
  const sourceKind: UntrustedSourceKind =
    typeof sourceKindRaw === "string" && SOURCE_KINDS.has(sourceKindRaw)
      ? (sourceKindRaw as UntrustedSourceKind)
      : "web_page";
  const originRaw = envelope.source_origin;
  const origin =
    typeof originRaw === "string" && originRaw.trim().length > 0
      ? originRaw.slice(0, 200)
      : "external";
  const injectionDetected = envelope.injection_detected === true;
  const level: "low" | "high" =
    envelope.taint_level === "high" || injectionDetected ? "high" : "low";
  const categoryRaw = envelope.injection_category;
  const injectionCategory = (
    INJECTION_CATEGORIES as readonly string[]
  ).includes(categoryRaw as string)
    ? (categoryRaw as InjectionCategory)
    : undefined;
  const toolNameRaw = record.toolName;
  return {
    toolName:
      typeof toolNameRaw === "string" && toolNameRaw.length > 0
        ? toolNameRaw
        : "unknown_tool",
    sourceKind,
    origin,
    level,
    injectionDetected,
    injectionCategory:
      injectionCategory && injectionCategory !== "none"
        ? injectionCategory
        : undefined,
  };
}

function discoveredUrlsFromMessage(message: LedgerRebuildMessage): string[] {
  let metadata: unknown = message.metadata;
  if (typeof metadata === "string") {
    try {
      metadata = JSON.parse(metadata) as unknown;
    } catch {
      return [];
    }
  }
  if (!metadata || typeof metadata !== "object") return [];
  const record = metadata as Record<string, unknown>;
  const collect = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((v): v is string => typeof v === "string")
      : [];
  const toolResult = record.toolResult as Record<string, unknown> | undefined;
  return [
    ...collect(record.discovered_urls),
    ...(toolResult ? collect(toolResult.discovered_urls) : []),
  ];
}

/**
 * U14: rebuild taint state purely from persisted message envelopes.
 * Distinct (tool, kind, origin, level, injection) tuples become one source
 * record each; indicators are re-extracted from message content.
 */
function buildStateFromMessages(
  messages: readonly LedgerRebuildMessage[]
): TaintState {
  interface Accum {
    facts: EnvelopeFacts;
    indicators: TaintIndicators;
  }
  const tuples = new Map<string, Accum>();
  let discoveredUrls: string[] = [];
  for (const message of messages) {
    if (typeof message.content !== "string") continue;
    const facts = envelopeFactsFromMessage(message);
    if (!facts) continue;
    const key = [
      facts.toolName,
      facts.sourceKind,
      facts.origin,
      facts.level,
      facts.injectionDetected ? facts.injectionCategory ?? "injection" : "",
    ].join("|");
    const indicators = extractIndicatorsFromText(message.content);
    const existing = tuples.get(key);
    if (existing) {
      existing.indicators.emails = dedupeAppend(
        existing.indicators.emails,
        indicators.emails,
        MAX_INDICATORS_PER_BUCKET
      );
      existing.indicators.domains = dedupeAppend(
        existing.indicators.domains,
        indicators.domains,
        MAX_INDICATORS_PER_BUCKET
      );
      existing.indicators.urls = dedupeAppend(
        existing.indicators.urls,
        indicators.urls,
        MAX_INDICATORS_PER_BUCKET
      );
      existing.indicators.phones = dedupeAppend(
        existing.indicators.phones,
        indicators.phones,
        MAX_INDICATORS_PER_BUCKET
      );
      existing.indicators.paths = dedupeAppend(
        existing.indicators.paths ?? [],
        indicators.paths ?? [],
        MAX_INDICATORS_PER_BUCKET
      );
    } else {
      tuples.set(key, { facts, indicators });
    }
    discoveredUrls = dedupeAppend(
      discoveredUrls,
      discoveredUrlsFromMessage(message),
      MAX_DISCOVERED_URLS
    );
  }

  const state = emptyState();
  const now = new Date().toISOString();
  for (const { facts, indicators } of tuples.values()) {
    state.sources.push({
      toolName: facts.toolName,
      sourceKind: facts.sourceKind,
      origin: facts.origin,
      level: facts.level,
      injectionDetected: facts.injectionDetected,
      ...(facts.injectionCategory
        ? { injectionCategory: facts.injectionCategory }
        : {}),
      recordedAt: now,
      indicators: {
        emails: indicators.emails.slice(0, 20),
        domains: indicators.domains.slice(0, 20),
        urls: indicators.urls.slice(0, 20),
        phones: indicators.phones.slice(0, 20),
        paths: (indicators.paths ?? []).slice(0, 20),
      },
    });
    state.sourceCount += 1;
    state.taintLevel = maxLevel(state.taintLevel, facts.level);
    if (facts.injectionDetected) {
      state.injectionWarningCount += 1;
      state.taintLevel = "high";
    }
    state.untrusted.emails = dedupeAppend(
      state.untrusted.emails,
      indicators.emails,
      MAX_INDICATORS_PER_BUCKET
    );
    state.untrusted.domains = dedupeAppend(
      state.untrusted.domains,
      indicators.domains,
      MAX_INDICATORS_PER_BUCKET
    );
    state.untrusted.urls = dedupeAppend(
      state.untrusted.urls,
      indicators.urls,
      MAX_INDICATORS_PER_BUCKET
    );
    state.untrusted.phones = dedupeAppend(
      state.untrusted.phones,
      indicators.phones,
      MAX_INDICATORS_PER_BUCKET
    );
    state.untrusted.paths = dedupeAppend(
      state.untrusted.paths ?? [],
      indicators.paths ?? [],
      MAX_INDICATORS_PER_BUCKET
    );
  }
  if (state.sources.length > MAX_SOURCES) {
    state.sources = state.sources.slice(state.sources.length - MAX_SOURCES);
  }
  state.discoveredUrls = discoveredUrls;
  return state;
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
  /** U16: exact pending tool call this decision belongs to, when known. */
  readonly toolCallId?: string | null;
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

  /**
   * U14 duplication restore: deep-copy a conversation's ledger (state,
   * sources, both indicator buckets, discovered URLs) to a new conversation
   * id. Returns false when the source has no durable/cached state at all
   * (caller then rebuilds from copied message envelopes).
   */
  async copyLedgerToConversation(
    sourceConversationId: string,
    targetConversationId: string
  ): Promise<boolean> {
    await this.ensureConnection();
    const cached = sharedTaintCache.get(sourceConversationId);
    let state: TaintState | null = null;
    if (cached) {
      state = cached;
    } else {
      const row = await this.model.getByConversationId(sourceConversationId);
      if (row) state = this.fromRow(row);
    }
    if (!state) return false;
    const copy = JSON.parse(JSON.stringify(state)) as TaintState;
    sharedTaintCache.set(targetConversationId, copy);
    await this.persist(targetConversationId, copy);
    return true;
  }

  /**
   * U14 restoration: rebuild ledger state from persisted message envelopes
   * (legacy pre-ledger history, duplication without a source ledger, or a
   * ledger write lost across restart). Distinct envelope tuples become one
   * source record each; indicators are re-extracted from message content.
   * Persists the rebuilt state (best-effort via the cache-first persist).
   */
  async rebuildLedgerFromMessages(
    conversationId: string,
    messages: readonly LedgerRebuildMessage[]
  ): Promise<ConversationTaintSnapshot> {
    await this.ensureConnection();
    const state = buildStateFromMessages(messages);
    sharedTaintCache.set(conversationId, state);
    await this.persist(conversationId, state);
    return this.toSnapshot(state);
  }

  /** Cache-first load; cache misses hydrate from SQLite (restart survival). */
  private async loadState(conversationId: string): Promise<TaintState> {
    const cached = sharedTaintCache.get(conversationId);
    if (cached) {
      return cached;
    }
    const row = await this.model.getByConversationId(conversationId);
    if (row) {
      const state = this.fromRow(row);
      sharedTaintCache.set(conversationId, state);
      return state;
    }
    // U14: no durable row (legacy history, or a ledger write that only ever
    // reached the shared cache before a restart). Rebuild from persisted
    // message envelopes instead of silently reporting taint none. Query
    // failures PROPAGATE so gates fail closed on an unknown ledger.
    const messages = await new AIChatMessageModel(this.dbpath)
      .getMessagesByConversation(conversationId, 1000)
      .catch((error: unknown) => {
        throw error;
      });
    const rebuilt = buildStateFromMessages(
      messages.map((message) => ({
        content: message.content,
        metadata: message.metadata,
      }))
    );
    sharedTaintCache.set(conversationId, rebuilt);
    if (rebuilt.sourceCount > 0) {
      await this.persist(conversationId, rebuilt);
    }
    return rebuilt;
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
