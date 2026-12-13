/**
 * Centralized untrusted-action gate (technical design §10.2, §12.3). Both the
 * interactive path (ai-chat-v2-ipc executeTool) and the scheduled path
 * (AIChatQueryEngineFactory.executeScheduledTool) consult it BEFORE executing
 * any sink tool. Fails closed: a ledger read failure is treated as high taint.
 */
import { createHash } from "crypto";
import { isSinkTool, isEscalationTool } from "@/config/untrustedToolPolicy";
import { ArgumentProvenanceService } from "@/service/untrustedContent/ArgumentProvenanceService";
import { resolveEffectIndicators } from "@/service/untrustedContent/ProvenanceEffectResolver";
import { AIChatTaintModule } from "@/modules/AIChatTaintModule";
import type { SinkAuditEntry } from "@/modules/AIChatTaintModule";
import type {
  ConversationTaintLevel,
  ConversationTaintSnapshot,
  ProvenanceCheckResult,
  TaintPermissionPreview,
  TaintSinkDecisionKind,
} from "@/entityTypes/untrustedContentTypes";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import { log } from "@/modules/Logger";

export interface TaintLedgerPort {
  getSnapshot(conversationId: string): Promise<ConversationTaintSnapshot>;
  recordSinkAudit(entry: SinkAuditEntry): Promise<void>;
}

export interface UntrustedGateCaps {
  readonly emailUsed: number;
  readonly fileUsed: number;
  readonly emailCap: number;
  readonly fileCap: number;
  /**
   * U16: effect size of THIS call (batch recipients/items). The cap
   * reserves actual capacity before dispatch: used + requested > cap
   * blocks the whole batch. Defaults to 1 when omitted.
   */
  readonly requestedEmailActions?: number;
  readonly requestedFileWrites?: number;
}

export interface UntrustedGateInput {
  readonly conversationId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly origin: "interactive" | "scheduled";
  readonly taskRunId?: number | null;
  /** U16: exact pending tool call id for audit rows. */
  readonly toolCallId?: string;
  readonly optInValid?: boolean;
  readonly caps?: UntrustedGateCaps;
}

export interface UntrustedGateDecision {
  /** What the caller should do. */
  readonly action: "normal" | "prompt" | "block" | "pause" | "allow";
  /** Audit vocabulary (design §8.1). */
  readonly decisionKind: TaintSinkDecisionKind;
  readonly oneShotOnly: boolean;
  readonly provenance?: ProvenanceCheckResult;
  readonly promptPreview?: TaintPermissionPreview;
  readonly blockMessage?: string;
}

const ARGS_PREVIEW_MAX_ENTRIES = 40;
const ARGS_PREVIEW_MAX_VALUE_CHARS = 500;
const SECRET_ARG_KEY_RE =
  /password|passwd|secret|token|api[_-]?key|authorization|credential/i;

/**
 * U15: flatten a pending call's COMPLETE argument set into bounded,
 * secret-redacted preview rows. Paths use the provenance vocabulary
 * (top-level keys and `key[index]` for arrays; nested objects join with
 * dots). Rows whose path has a provenance finding are flagged `untrusted`.
 */
export function buildArgsPreview(
  args: Record<string, unknown>,
  untrustedPaths?: ReadonlySet<string>
): TaintPermissionPreview["argsPreview"] {
  const rows: { argPath: string; value: string; untrusted?: boolean }[] = [];
  const visit = (path: string, value: unknown, depth: number): void => {
    if (rows.length >= ARGS_PREVIEW_MAX_ENTRIES || depth > 4) return;
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        visit(`${path}[${index}]`, item, depth + 1);
      });
      return;
    }
    if (typeof value === "object") {
      for (const [key, nested] of Object.entries(value)) {
        visit(path.length > 0 ? `${path}.${key}` : key, nested, depth + 1);
        if (rows.length >= ARGS_PREVIEW_MAX_ENTRIES) return;
      }
      return;
    }
    const leafKey = path.split(/[.[\]]/).filter(Boolean).pop() ?? path;
    const rendered = SECRET_ARG_KEY_RE.test(leafKey)
      ? "[redacted]"
      : String(value).slice(0, ARGS_PREVIEW_MAX_VALUE_CHARS);
    rows.push({
      argPath: path,
      value: rendered,
      ...(untrustedPaths?.has(path) ? { untrusted: true } : {}),
    });
  };
  visit("", args, 0);
  return rows;
}

const EMAIL_CAP_SINKS = new Set([
  "send_email_reply",
  "start_email_send_task",
  "send_email_forward",
  "draft_outbound_email_batch",
]);
const FILE_CAP_SINKS = new Set(["file_write", "file_edit"]);

function failClosedSnapshot(): ConversationTaintSnapshot {
  return {
    taintLevel: "high",
    sourceCount: 0,
    injectionWarningCount: 0,
    sources: [],
    untrustedIndicators: emptyTaintIndicators(),
    trustedIndicators: emptyTaintIndicators(),
    discoveredUrls: [],
  };
}

function hashConversationId(conversationId: string): string {
  return createHash("sha256").update(conversationId).digest("hex").slice(0, 12);
}

export class UntrustedActionGateService {
  private readonly ledger: TaintLedgerPort;
  private readonly provenance = new ArgumentProvenanceService();

  constructor(ledger?: TaintLedgerPort) {
    this.ledger = ledger ?? new AIChatTaintModule();
  }

  async evaluate(input: UntrustedGateInput): Promise<UntrustedGateDecision> {
    let snapshot: ConversationTaintSnapshot;
    // U03: distinguish an unknown ledger state from a known-high snapshot —
    // unknown state requires a HUMAN decision on every path (scheduled runs
    // pause even with stored opt-in; interactive prompts one-shot).
    let ledgerState: "ok" | "unknown" = "ok";
    try {
      snapshot = await this.ledger.getSnapshot(input.conversationId);
    } catch (error) {
      log.error(
        "[untrusted-gate] ledger read failed; treating state as UNKNOWN (fail closed):",
        error,
      );
      snapshot = failClosedSnapshot();
      ledgerState = "unknown";
    }

    if (!isSinkTool(input.toolName) || snapshot.taintLevel === "none") {
      return { action: "normal", decisionKind: "allowed_normal", oneShotOnly: false };
    }

    // U04: schema-aware effect resolution — the provenance check runs
    // against the union of raw args AND the actual effect (e.g. the
    // recipients stored on a draft record), so a steered draft cannot hide
    // an untrusted-origin recipient behind a referenced id.
    const effectIndicators = await resolveEffectIndicators(
      input.toolName,
      input.args
    );
    const provenanceResult = this.provenance.check({
      toolName: input.toolName,
      args: input.args,
      snapshot: {
        ...snapshot,
        untrustedIndicators: {
          emails: [...snapshot.untrustedIndicators.emails, ...effectIndicators.emails],
          domains: [...snapshot.untrustedIndicators.domains, ...effectIndicators.domains],
          urls: [...snapshot.untrustedIndicators.urls, ...effectIndicators.urls],
          phones: [...snapshot.untrustedIndicators.phones, ...effectIndicators.phones],
          paths: [...snapshot.untrustedIndicators.paths, ...effectIndicators.paths],
        },
      },
    });
    const escalation = isEscalationTool(input.toolName);
    const sourceOrigins = [
      ...new Set(snapshot.sources.map((s) => s.origin).filter((o) => o.length > 0)),
    ];
    const preview: TaintPermissionPreview = {
      taintLevel: snapshot.taintLevel,
      sourceCount: snapshot.sourceCount,
      sourceOrigins,
      untrustedArgs: provenanceResult.findings.map((f) => ({
        argPath: f.argPath,
        kind: f.kind,
        value: f.value,
        sourceOrigins: f.sourceOrigins,
      })),
      // U15: complete sanitized argument set for the approval card.
      argsPreview: buildArgsPreview(
        input.args,
        new Set(provenanceResult.findings.map((f) => f.argPath))
      ),
      reason: escalation
        ? "Escalation tool after external content"
        : provenanceResult.hasUntrustedOriginArgs
          ? "Argument provenance check"
          : "High taint conversation",
    };

    const audit = (
      decisionKind: TaintSinkDecisionKind,
      flags?: readonly string[],
    ): void => {
      void this.ledger
        .recordSinkAudit({
          conversationId: input.conversationId,
          taskRunId: input.taskRunId ?? null,
          toolCallId: input.toolCallId ?? null,
          toolName: input.toolName,
          taintLevel: snapshot.taintLevel,
          decision: decisionKind,
          sourceOrigins,
          provenanceFlags: flags ?? null,
        })
        .catch((err: unknown) => {
          log.error("[untrusted-gate] audit write failed:", err);
        });
    };

    const emitLog = (decision: string): void => {
      log.info(
        `[untrusted-gate] ${JSON.stringify({
          event: "untrusted_action_gate_decision",
          conversationIdHash: hashConversationId(input.conversationId),
          scheduledOrigin: input.origin === "scheduled",
          toolName: input.toolName,
          taintLevel: snapshot.taintLevel,
          decision,
          provenanceFindingCount: provenanceResult.findings.length,
          provenanceKinds: [...new Set(provenanceResult.findings.map((f) => f.kind))],
          optInValid: input.optInValid,
          sourceHostCount: sourceOrigins.length,
        })}`,
      );
    };

    // U03: unknown ledger state requires a human decision on every path —
    // a stored opt-in can never auto-run a scheduled sink here.
    if (ledgerState === "unknown") {
      const flags = ["ledger_state_unknown"];
      if (input.origin === "interactive") {
        audit("prompted_interactive", flags);
        emitLog("prompted_interactive");
        return { action: "prompt", decisionKind: "prompted_interactive", oneShotOnly: true, provenance: provenanceResult, promptPreview: preview };
      }
      audit("paused_scheduled", flags);
      emitLog("paused_scheduled");
      return {
        action: "pause",
        decisionKind: "paused_scheduled",
        oneShotOnly: true,
        provenance: provenanceResult,
        promptPreview: preview,
        blockMessage:
          "Paused: the conversation's external-content state could not be read, so this action needs explicit confirmation.",
      };
    }

    // Escalation tools are NEVER auto-approved after taint (UCS-17b). The
    // audit carries provenance flags when findings exist (U03/U04).
    if (escalation) {
      const escalationFlags = provenanceResult.hasUntrustedOriginArgs
        ? [
            "escalation_tool",
            ...provenanceResult.findings.map((f) => `${f.argPath}:${f.kind}`),
          ]
        : ["escalation_tool"];
      if (input.origin === "interactive") {
        audit("prompted_interactive", escalationFlags);
        emitLog("prompted_interactive");
        return { action: "prompt", decisionKind: "prompted_interactive", oneShotOnly: true, provenance: provenanceResult, promptPreview: preview };
      }
      audit("blocked_escalation", escalationFlags);
      emitLog("blocked_escalation");
      return {
        action: "pause",
        decisionKind: "blocked_escalation",
        oneShotOnly: true,
        provenance: provenanceResult,
        promptPreview: preview,
        blockMessage: "Escalation tools require explicit confirmation after external content was read.",
      };
    }

    // Untrusted-origin arguments (UCS-13): interactive forces a highlighted
    // one-shot prompt; scheduled blocks even with opt-in.
    if (provenanceResult.hasUntrustedOriginArgs) {
      const flags = provenanceResult.findings.map((f) => `${f.argPath}:${f.kind}`);
      if (input.origin === "interactive") {
        audit("prompted_interactive", flags);
        emitLog("prompted_interactive");
        return { action: "prompt", decisionKind: "prompted_interactive", oneShotOnly: true, provenance: provenanceResult, promptPreview: preview };
      }
      audit("blocked_provenance", flags);
      emitLog("blocked_provenance");
      return {
        action: "block",
        decisionKind: "blocked_provenance",
        oneShotOnly: true,
        provenance: provenanceResult,
        blockMessage:
          "Blocked: this action used a value that came from external content read in this conversation, not from you or trusted records.",
      };
    }

    if (input.origin === "interactive") {
      if (snapshot.taintLevel === "high") {
        audit("prompted_interactive");
        emitLog("prompted_interactive");
        return {
          action: "prompt",
          decisionKind: "prompted_interactive",
          oneShotOnly: true,
          provenance: provenanceResult,
          promptPreview: preview,
        };
      }
      audit("allowed_normal");
      emitLog("allowed_normal");
      return { action: "normal", decisionKind: "allowed_normal", oneShotOnly: false };
    }

    // Scheduled origin: per-run caps (UCS-17c). U16: reserve the CALL'S
    // effect size before dispatch — a batch that would exceed the cap is
    // blocked whole instead of executing partially.
    if (input.caps) {
      const requestedEmail = Math.max(1, input.caps.requestedEmailActions ?? 1);
      const requestedFile = Math.max(1, input.caps.requestedFileWrites ?? 1);
      const emailCapHit =
        EMAIL_CAP_SINKS.has(input.toolName) &&
        input.caps.emailUsed + requestedEmail > input.caps.emailCap;
      const fileCapHit =
        FILE_CAP_SINKS.has(input.toolName) &&
        input.caps.fileUsed + requestedFile > input.caps.fileCap;
      if (emailCapHit || fileCapHit) {
        audit("blocked_cap");
        emitLog("blocked_cap");
        return {
          action: "block",
          decisionKind: "blocked_cap",
          oneShotOnly: false,
          blockMessage: "Blocked: the per-run limit for this action type was reached.",
        };
      }
    }

    // U06 decision (PRD §6/§9 as acceptance baseline): an unattended
    // scheduled sink requires the explicit typed opt-in after ANY taint —
    // quarantined extractions count as low taint, and clean low-taint calls
    // still need consent before they run unattended.
    if (input.optInValid === true) {
      audit("allowed_opt_in");
      emitLog("allowed_opt_in");
      return { action: "allow", decisionKind: "allowed_opt_in", oneShotOnly: false };
    }
    audit("paused_scheduled");
    emitLog("paused_scheduled");
    return {
      action: "pause",
      decisionKind: "paused_scheduled",
      oneShotOnly: true,
      provenance: provenanceResult,
      promptPreview: preview,
      blockMessage:
        "Paused: this run read external content; acting on it needs the loop's explicit opt-in or your confirmation.",
    };
  }
}
