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

export async function recordUntrustedToolResult(
  toolName: string,
  args: Record<string, unknown>,
  result: ToolExecutionResult,
  context: { conversationId?: string }
): Promise<void> {
  const conversationId = context.conversationId;
  if (!conversationId || !isUntrustedSourceTool(toolName)) {
    return;
  }
  if (result.success === false) {
    return;
  }
  const payload = result.result as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== "object") {
    return;
  }
  try {
    const decorated = decorateUntrustedToolResult(toolName, payload, args);
    if (decorated !== payload) {
      result.result = decorated;
    }
    const envelope = isEnvelopeMeta(decorated.envelope) ? decorated.envelope : undefined;
    const level = envelope?.taint_level ?? resolveDefaultTaintForTool(toolName, args);
    const origin =
      envelope?.source_origin ?? resolveUntrustedSourceOrigin(decorated) ?? "external";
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
      discoveredUrls: indicators.urls.slice(0, 30),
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
