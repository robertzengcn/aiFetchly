/**
 * Shared post-execution recorder for untrusted-source tool results
 * (UCS-10/11/21). Decorates the result with the shared envelope and records
 * the source + normalized indicators into the conversation taint ledger.
 * Used by the interactive loop (ai-chat-v2-ipc) and the scheduled path
 * (ScheduledToolGate).
 */
import {
  UNTRUSTED_SOURCE_KIND_BY_TOOL,
  isUntrustedSourceTool,
  resolveDefaultTaintForTool,
} from "@/config/untrustedToolPolicy";
import {
  decorateUntrustedToolResult,
  type UntrustedContentEnvelopeMeta,
} from "@/service/untrustedContent/UntrustedContentEnvelope";
import { AIChatTaintModule, extractIndicatorsFromText } from "@/modules/AIChatTaintModule";
import type { UntrustedSourceKind } from "@/entityTypes/untrustedContentTypes";
import type { ToolExecutionResult } from "@/api/aiChatApi";
import { ToolResultModule } from "@/modules/ToolResultModule";
import { UntrustedUrlGuard } from "@/service/untrustedContent/UntrustedUrlGuard";

export async function recordUntrustedToolResult(
  toolName: string,
  args: Record<string, unknown>,
  result: ToolExecutionResult,
  context: { conversationId?: string }
): Promise<void> {
  const conversationId = context.conversationId;
  if (!conversationId) {
    return;
  }
  // U04: trusted DB tools that return the user's OWN known addresses /
  // thread metadata register those entities as TRUSTED indicators so
  // provenance can separate them from values that only appeared in
  // untrusted output.
  if (TRUSTED_ENTITY_TOOLS.has(toolName) && result.success !== false) {
    try {
      const payload = result.result as Record<string, unknown> | undefined;
      if (payload && typeof payload === "object") {
        const indicators = extractIndicatorsFromText(JSON.stringify(payload));
        await new AIChatTaintModule().recordTrustedEntities(
          conversationId,
          indicators
        );
      }
    } catch (err) {
      console.warn(
        "[untrusted-recorder] trusted entity registration failed:",
        err
      );
    }
    return;
  }
  if (!isUntrustedSourceTool(toolName)) {
    return;
  }
  let payload = result.result as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== "object") {
    // U05: primitive/string results get classified and wrapped as a whole.
    const raw = result.result as unknown;
    if (typeof raw === "string" && raw.length > 0) {
      payload = { result: raw };
      result.result = payload;
    } else {
      return;
    }
  }
  try {
    const decorated = decorateUntrustedToolResult(toolName, payload, args);
    if (decorated !== payload) {
      result.result = decorated;
    }
    const envelope = isEnvelopeMeta(decorated.envelope) ? decorated.envelope : undefined;
    // U05: retrieval tools inherit the ORIGINATING tool's taint level
    // instead of a blanket high classification.
    const lineage = await resolveRetrievalLineage(toolName, args);
    const level =
      lineage?.level ??
      envelope?.taint_level ??
      resolveDefaultTaintForTool(toolName, args);
    const origin =
      lineage?.origin ??
      envelope?.source_origin ??
      resolveUntrustedSourceOrigin(decorated) ??
      "external";
    const indicators = extractIndicatorsFromText(JSON.stringify(decorated));
    const module = new AIChatTaintModule();
    await module.recordUntrustedSource(conversationId, {
      toolName,
      sourceKind: resolveSourceKind(toolName),
      origin,
      level,
      injectionDetected: envelope?.injection_detected ?? false,
      injectionCategory: envelope?.injection_category,
      indicators,
      // U08: only STRUCTURED, sanitized URLs seed the navigation allowlist —
      // never free-text URLs found inside untrusted output, which an injected
      // page could use to grant itself new fetch targets.
      discoveredUrls: collectDiscoveredUrls(toolName, decorated),
    });
  } catch (err) {
    // Taint recording must never fail the tool result; the gate fails closed
    // on its own reads.
    console.warn("[untrusted-recorder] failed to record untrusted tool result:", err);
  }
}

export interface UntrustedResultSignal {
  readonly sourceOrigin: string;
  readonly injectionDetected: boolean;
  readonly injectionCategory?: UntrustedContentEnvelopeMeta["injection_category"];
}

/**
 * Returns the safety-tracker signal for a successful untrusted-source result
 * (origin + injection flag), or null when the tool is not an untrusted source
 * or the result failed.
 */
export function getInjectionSignalFromResult(
  result: ToolExecutionResult
): UntrustedResultSignal | null {
  if (result.success === false) {
    return null;
  }
  const toolName = result.tool_name;
  if (!isUntrustedSourceTool(toolName)) {
    return null;
  }
  const payload = result.result as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const envelope = isEnvelopeMeta(payload.envelope) ? payload.envelope : undefined;
  return {
    sourceOrigin:
      envelope?.source_origin ?? resolveUntrustedSourceOrigin(payload) ?? "external",
    injectionDetected: envelope?.injection_detected ?? false,
    injectionCategory: envelope?.injection_category,
  };
}

function resolveSourceKind(toolName: string): UntrustedSourceKind {
  return UNTRUSTED_SOURCE_KIND_BY_TOOL[toolName] ??
    (toolName.startsWith("mcp_") ? "mcp_tool" : "web_page");
}

/**
 * U05: `tool_result_read`/`tool_result_search` inherit the taint level and
 * origin from the ORIGINATING tool that produced the stored output (looked
 * up by output id), instead of a blanket high classification. Free-text
 * fields in otherwise "low" contact/maps results escalate to high.
 */
async function resolveRetrievalLineage(
  toolName: string,
  args: Record<string, unknown>
): Promise<{ level: "low" | "high"; origin: string } | null> {
  if (toolName !== "tool_result_read" && toolName !== "tool_result_search") {
    return null;
  }
  const outputId = typeof args.output_id === "string" ? args.output_id : "";
  if (!outputId.startsWith("out_")) {
    return null;
  }
  try {
    const row = await new ToolResultModule().authorizeAccess({
      outputId,
      profileId: "default",
      conversationId: "",
    });
    if (!row.ok) return null;
    const originTool = row.output.toolName ?? "";
    let level = resolveDefaultTaintForTool(originTool);
    // §9.1: contact/maps results are low for structured fields but HIGH
    // when they carry unvalidated free text (summaries/reasoning).
    if (
      level === "low" &&
      (originTool === "extract_contact_info" ||
        originTool === "search_maps_businesses" ||
        originTool === "extract_emails_from_urls")
    ) {
      level = "high";
    }
    return { level, origin: "external" };
  } catch {
    return null;
  }
}

function resolveUntrustedSourceOrigin(payload: Record<string, unknown>): string | null {
  const direct = payload.source_origin ?? payload.envelopeSourceOrigin;
  if (typeof direct === "string" && direct.length > 0) {
    return direct;
  }
  const envelope = isEnvelopeMeta(payload.envelope) ? payload.envelope : undefined;
  if (envelope && envelope.source_origin.length > 0) {
    return envelope.source_origin;
  }
  const url = payload.url;
  if (typeof url === "string" && url.length > 0) {
    try {
      return new URL(url).hostname;
    } catch {
      return null;
    }
  }
  return null;
}

export function isEnvelopeMeta(value: unknown): value is UntrustedContentEnvelopeMeta {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<UntrustedContentEnvelopeMeta>;
  return (
    candidate.content_trust === "untrusted_external" &&
    typeof candidate.source_origin === "string" &&
    typeof candidate.notice === "string"
  );
}

/** U04: trusted DB tools whose results carry the user's OWN entities. */
const TRUSTED_ENTITY_TOOLS = new Set([
  "list_email_search_tasks",
  "get_email_search_task_emails",
  "list_email_inboxes",
  "fetch_unread_emails",
]);

/**
 * U08: tools whose structured `results[].url` entries are REGISTERED search
 * results and therefore valid navigation grounding (§11.1 rule 1).
 */
const SEARCH_RESULT_TOOLS: ReadonlySet<string> = new Set([
  "scrape_urls_from_search_engine",
]);

/**
 * U08: collect navigation-grounded URLs from structured result fields only —
 * sanitized page anchors (`discovered_urls` emitted by a read) and registered
 * search results. Free-text URLs found inside untrusted output are deliberately
 * EXCLUDED: otherwise an injected page could whitelist its own exfiltration
 * target by mentioning it in the body.
 */
function collectDiscoveredUrls(
  toolName: string,
  payload: Record<string, unknown>
): string[] {
  const candidates: string[] = [];
  if (Array.isArray(payload.discovered_urls)) {
    for (const value of payload.discovered_urls) {
      if (typeof value === "string") candidates.push(value);
    }
  }
  if (SEARCH_RESULT_TOOLS.has(toolName) && Array.isArray(payload.results)) {
    for (const row of payload.results) {
      if (!row || typeof row !== "object") continue;
      const url = (row as Record<string, unknown>).url;
      if (typeof url === "string") candidates.push(url);
    }
  }
  const guard = new UntrustedUrlGuard();
  const seen = new Set<string>();
  const discovered: string[] = [];
  for (const candidate of candidates) {
    const value = candidate.trim();
    if (value.length === 0 || value.length > 2048) continue;
    if (!guard.isSafeExtractedUrl(value)) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    discovered.push(value);
    if (discovered.length >= 50) break;
  }
  return discovered;
}
