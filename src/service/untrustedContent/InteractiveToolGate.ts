/**
 * Interactive-path taint gate wrapper (technical design §10.2/§10.3). Wraps
 * UntrustedActionGateService for the live loop's executeTool seam and maps
 * decisions to the loop's result vocabulary. Fail-closed: any evaluation
 * crash synthesizes a one-shot prompt instead of falling through to the
 * normal (auto-approvable) flow.
 */
import { isSinkTool } from "@/config/untrustedToolPolicy";
import {
  UntrustedActionGateService,
  buildArgsPreview,
} from "@/service/untrustedContent/UntrustedActionGateService";
import { UntrustedOneShotRegistry } from "@/service/untrustedContent/UntrustedOneShotRegistry";
import { SkillRegistry } from "@/config/skillsRegistry";
import type { ToolExecutionResult } from "@/api/aiChatApi";
import { log } from "@/modules/Logger";

export interface InteractiveGateContext {
  readonly conversationId?: string;
  readonly toolCallId?: string;
}

export type InteractiveGateOutcome =
  | { action: "delegate" }
  | { action: "blocked"; toolResult: ToolExecutionResult }
  | { action: "prompt"; toolResult: ToolExecutionResult };

/** Synthesizes the permission-prompt result for a taint-escalated call. */
export function taintPromptToolResult(
  toolName: string,
  context: InteractiveGateContext,
  promptPreview?: unknown
): ToolExecutionResult {
  const skill = SkillRegistry.getSkill(toolName);
  return {
    tool_call_id: context.toolCallId ?? toolName,
    tool_name: toolName,
    success: false,
    result: {
      error: "Permission required",
      needsPermissionPrompt: true,
      permissionCategory: skill?.permissionCategory,
      oneShotOnly: true,
      ...(promptPreview
        ? { taintProvenance: promptPreview }
        : {}),
    },
    execution_time_ms: 0,
  };
}

export class InteractiveToolGate {
  private readonly gate: UntrustedActionGateService;

  constructor(gate?: UntrustedActionGateService) {
    this.gate = gate ?? new UntrustedActionGateService();
  }

  async evaluate(
    toolName: string,
    args: Record<string, unknown>,
    context: InteractiveGateContext
  ): Promise<InteractiveGateOutcome> {
    if (!context.conversationId || !isSinkTool(toolName)) {
      return { action: "delegate" };
    }
    let decision;
    try {
      decision = await this.gate.evaluate({
        conversationId: context.conversationId,
        toolName,
        args,
        origin: "interactive",
        toolCallId: context.toolCallId,
      });
    } catch (err) {
      // Fail closed: a gate crash must NOT open the normal auto-approve
      // path — synthesize a one-shot prompt instead.
      log.error(
        "[untrusted-gate] interactive evaluation crashed; forcing one-shot prompt:",
        err
      );
      UntrustedOneShotRegistry.markOneShotPending(
        context.conversationId,
        toolName,
        context.toolCallId
      );
      return {
        action: "prompt",
        toolResult: taintPromptToolResult(toolName, context, {
          taintLevel: "high",
          sourceCount: 0,
          sourceOrigins: [],
          untrustedArgs: [],
          argsPreview: buildArgsPreview(args),
          reason: "Safety check unavailable",
        }),
      };
    }
    if (decision.action === "block") {
      return {
        action: "blocked",
        toolResult: {
          tool_call_id: context.toolCallId ?? toolName,
          tool_name: toolName,
          success: false,
          result: {
            error:
              decision.blockMessage ??
              "Blocked by untrusted-content safety policy.",
            blocked_by_untrusted_gate: true,
            taintDecision: decision.decisionKind,
          },
          execution_time_ms: 0,
        },
      };
    }
    if (decision.action === "prompt") {
      UntrustedOneShotRegistry.markOneShotPending(
        context.conversationId,
        toolName,
        context.toolCallId
      );
      return {
        action: "prompt",
        toolResult: taintPromptToolResult(
          toolName,
          context,
          decision.promptPreview
        ),
      };
    }
    return { action: "delegate" };
  }
}
