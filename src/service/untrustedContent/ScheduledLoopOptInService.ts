/**
 * Scheduled-loop untrusted opt-in lifecycle (technical design §12.2, UCS-15/16).
 * The opt-in is user-only: it can only be set from the renderer approval
 * dialog / task editor, the binding hash is always computed in the main
 * process, and it is invalidated automatically whenever the loop's prompt or
 * capability set changes.
 */
import { createHash } from "crypto";
import {
  ESCALATION_TOOLS,
  OPT_IN_CONFIRMATION_PHRASES,
  SINK_TOOLS,
  isUntrustedSourceTool,
} from "@/config/untrustedToolPolicy";
import type { UntrustedSinkOptInRecord } from "@/entityTypes/untrustedContentTypes";

export interface OptInBindingInput {
  readonly prompt: string;
  readonly allowedTools: readonly string[];
  readonly allowSkills: boolean;
  readonly allowMcp: boolean;
  readonly allowSubagents: boolean;
}

export function computeOptInBindingHash(input: OptInBindingInput): string {
  const normalizedSinks = [...new Set(input.allowedTools)]
    .filter((t) => SINK_TOOLS.has(t) && !ESCALATION_TOOLS.has(t))
    .sort();
  const normalizedSources = [...new Set(input.allowedTools)]
    .filter((t) => isUntrustedSourceTool(t))
    .sort();
  const canonical = JSON.stringify({
    prompt: input.prompt.trim(),
    sinkTools: normalizedSinks,
    sourceTools: normalizedSources,
    allowSkills: input.allowSkills,
    allowMcp: input.allowMcp,
    allowSubagents: input.allowSubagents,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/** True when the loop needs the typed opt-in: ≥1 untrusted source AND ≥1 non-escalation sink. */
export function needsUntrustedOptIn(
  allowedTools: readonly string[],
  allowMcp: boolean,
  allowSkills: boolean,
): boolean {
  const hasSource =
    allowedTools.some((t) => isUntrustedSourceTool(t)) || allowMcp === true;
  const hasNonEscalationSink = allowedTools.some(
    (t) => SINK_TOOLS.has(t) && !ESCALATION_TOOLS.has(t),
  );
  return hasSource && hasNonEscalationSink;
}

export type OptInValidationError =
  | "phrase_mismatch"
  | "escalation_tool"
  | "tool_not_allowed";

export function validateOptInRequest(input: {
  confirmedPhrase: string;
  sinkTools: readonly string[];
  allowedTools: readonly string[];
}): { ok: true } | { ok: false; reason: OptInValidationError } {
  const normalizedPhrase = input.confirmedPhrase.trim();
  const phraseMatches = OPT_IN_CONFIRMATION_PHRASES.some(
    (phrase) => phrase.toLowerCase() === normalizedPhrase.toLowerCase(),
  );
  if (!phraseMatches) {
    return { ok: false, reason: "phrase_mismatch" };
  }
  const allowed = new Set(input.allowedTools);
  for (const tool of input.sinkTools) {
    if (ESCALATION_TOOLS.has(tool)) {
      return { ok: false, reason: "escalation_tool" };
    }
    if (!allowed.has(tool)) {
      return { ok: false, reason: "tool_not_allowed" };
    }
  }
  return { ok: true };
}

export function buildOptInRecord(input: {
  confirmedPhrase: string;
  sinkTools: readonly string[];
  allowedTools: readonly string[];
  prompt: string;
  allowSkills: boolean;
  allowMcp: boolean;
  allowSubagents: boolean;
}): UntrustedSinkOptInRecord {
  const normalizedSinks = [...new Set(input.sinkTools)]
    .filter((t) => SINK_TOOLS.has(t) && !ESCALATION_TOOLS.has(t))
    .sort();
  const sourceTools = [...new Set(input.allowedTools)]
    .filter((t) => isUntrustedSourceTool(t))
    .sort();
  return {
    version: 1,
    confirmedAt: new Date().toISOString(),
    confirmedPhrase: input.confirmedPhrase.trim(),
    sinkTools: normalizedSinks,
    sourceTools: [
      ...sourceTools,
      ...(input.allowMcp === true && sourceTools.length === 0 ? ["allow_mcp_global"] : []),
    ],
    bindingHash: computeOptInBindingHash(input),
  };
}

/**
 * Runtime verification (design §12.2 rule 4): re-computes the binding hash
 * against the live task row and verifies membership. Any tamper or stale
 * edit fails closed to "no opt-in".
 */
export function isOptInValidForTool(
  record: UntrustedSinkOptInRecord | null,
  task: {
    message: string;
    allowedTools: readonly string[];
    allowSkills: boolean;
    allowMcp: boolean;
    allowSubagents: boolean;
  },
  toolName: string,
): boolean {
  if (!record || record.version !== 1) {
    return false;
  }
  if (ESCALATION_TOOLS.has(toolName)) {
    return false;
  }
  if (!record.sinkTools.includes(toolName)) {
    return false;
  }
  const expectedHash = computeOptInBindingHash({
    prompt: task.message,
    allowedTools: task.allowedTools,
    allowSkills: task.allowSkills,
    allowMcp: task.allowMcp,
    allowSubagents: task.allowSubagents,
  });
  return record.bindingHash === expectedHash;
}

/** Marker tool name recorded when MCP is the only untrusted source. */
export const ALLOW_MCP_GLOBAL_MARKER = "allow_mcp_global";
