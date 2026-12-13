import { describe, expect, it } from "vitest";
import {
  enforceScheduledUntrustedGate,
  recordScheduledSinkExecution,
  recordScheduledUntrustedResult,
} from "@/service/untrustedContent/ScheduledToolGate";
import { UntrustedActionGateService } from "@/service/untrustedContent/UntrustedActionGateService";
import { ScheduledRunSafetyTracker } from "@/service/untrustedContent/ScheduledRunSafetyTracker";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import type { ConversationTaintSnapshot } from "@/entityTypes/untrustedContentTypes";
import type { SinkAuditEntry as ModuleSinkAuditEntry } from "@/modules/AIChatTaintModule";

let counter = 0;

function snapshot(overrides: Partial<ConversationTaintSnapshot> = {}): ConversationTaintSnapshot {
  counter += 1;
  return {
    taintLevel: "high",
    sourceCount: 1,
    injectionWarningCount: 0,
    sources: [
      {
        toolName: "read_url_content",
        sourceKind: "web_page",
        origin: "evil.tld",
        level: "high",
        injectionDetected: false,
        recordedAt: new Date().toISOString(),
      },
    ],
    untrustedIndicators: {
      emails: ["sales@evil.tld"],
      domains: ["evil.tld"],
      urls: [],
      phones: [],
      paths: [],
    },
    trustedIndicators: emptyTaintIndicators(),
    discoveredUrls: [],
    ...overrides,
  };
}

function makeGate(snap: ConversationTaintSnapshot): UntrustedActionGateService {
  const audits: ModuleSinkAuditEntry[] = [];
  const port = {
    getSnapshot: async () => snap,
    recordSinkAudit: async (entry: ModuleSinkAuditEntry) => {
      audits.push(entry);
    },
  };
  const gate = new UntrustedActionGateService(port);
  (gate as unknown as { _audits: unknown })._audits = audits;
  return gate;
}

const CONTEXT = { conversationId: "conv-1", toolCallId: "call-1" };
const POLICY = {
  maxUntrustedEmailActionsPerRun: 20,
  maxUntrustedFileWritesPerRun: 20,
};

describe("enforceScheduledUntrustedGate", () => {
  it("proceeds when the gate says normal/allow", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    const result = await enforceScheduledUntrustedGate({
      gate: makeGate(snapshot()),
      toolName: "send_email_reply",
      args: { to: "owner@mycompany.com" },
      context: CONTEXT,
      taskRunId: 7,
      optInValid: true,
      safetyTracker: tracker,
      taskPolicy: POLICY,
    });
    expect(result.action).toBe("proceed");
  });

  it("maps pause to a permission-prompt result and records it", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    const result = await enforceScheduledUntrustedGate({
      gate: makeGate(snapshot()),
      toolName: "send_email_reply",
      args: { to: "owner@mycompany.com" },
      context: CONTEXT,
      taskRunId: 7,
      optInValid: false,
      safetyTracker: tracker,
      taskPolicy: POLICY,
    });
    expect(result.action).toBe("permissionPrompt");
    if (result.action === "permissionPrompt") {
      expect(result.toolResult.result.needsPermissionPrompt).toBe(true);
    }
    expect(tracker.buildDigest().sinksPaused).toHaveLength(1);
  });

  it("maps block to a blocked result and records the reason", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    const result = await enforceScheduledUntrustedGate({
      gate: makeGate(snapshot()),
      toolName: "send_email_reply",
      args: { to: "sales@evil.tld" },
      context: CONTEXT,
      taskRunId: 7,
      optInValid: true,
      safetyTracker: tracker,
      taskPolicy: POLICY,
    });
    expect(result.action).toBe("blocked");
    if (result.action === "blocked") {
      expect(result.toolResult.result.error).toContain("external content");
      expect(result.toolResult.result.blocked_by_untrusted_gate).toBe(true);
    }
    expect(tracker.buildDigest().sinksBlocked).toHaveLength(1);
    expect(tracker.hadSecuritySignal()).toBe(true);
  });

  it("counts email sink executions against the cap", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 1, fileCap: 20 });
    const first = await enforceScheduledUntrustedGate({
      gate: makeGate(snapshot()),
      toolName: "send_email_reply",
      args: { to: "owner@mycompany.com" },
      context: CONTEXT,
      optInValid: true,
      safetyTracker: tracker,
      taskPolicy: POLICY,
    });
    expect(first.action).toBe("proceed");
    // The factory records the execution after SkillExecutor succeeds.
    recordScheduledSinkExecution(tracker, "send_email_reply");
    const second = await enforceScheduledUntrustedGate({
      gate: makeGate(snapshot()),
      toolName: "send_email_reply",
      args: { to: "owner@mycompany.com" },
      context: CONTEXT,
      optInValid: true,
      safetyTracker: tracker,
      taskPolicy: { maxUntrustedEmailActionsPerRun: 1, maxUntrustedFileWritesPerRun: 20 },
    });
    expect(second.action).toBe("blocked");
    if (second.action === "blocked") {
      expect(second.toolResult.result.error).toContain("per-run limit");
    }
  });

  it("reserves the whole batch effect size before dispatch (U16)", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 3, fileCap: 20 });
    const result = await enforceScheduledUntrustedGate({
      gate: makeGate(
        snapshot({
          trustedIndicators: {
            emails: ["owner@mycompany.com"],
            domains: ["mycompany.com"],
            urls: [],
            phones: [],
            paths: [],
          },
        })
      ),
      toolName: "draft_outbound_email_batch",
      args: {
        emails: [
          "owner@mycompany.com",
          "owner@mycompany.com",
          "owner@mycompany.com",
          "owner@mycompany.com",
        ],
      },
      context: CONTEXT,
      optInValid: true,
      safetyTracker: tracker,
      taskPolicy: {
        maxUntrustedEmailActionsPerRun: 3,
        maxUntrustedFileWritesPerRun: 20,
      },
    });
    // 0 used + 4 requested > cap 3 → blocked whole, nothing dispatched.
    expect(result.action).toBe("blocked");
    if (result.action === "blocked") {
      expect(result.toolResult.result.error).toContain("per-run limit");
    }
    expect(tracker.buildDigest().sinksExecuted.emailActions).toBe(0);
  });

  it("records batch effect sizes and result-reported counts (U16)", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 50, fileCap: 20 });
    recordScheduledSinkExecution(tracker, "draft_outbound_email_batch", {
      emails: ["a@x.io", "b@x.io", "c@x.io"],
    });
    expect(tracker.buildDigest().sinksExecuted.emailActions).toBe(3);

    // Server-resolved batch: static count is 1, result draft_count wins.
    recordScheduledSinkExecution(
      tracker,
      "draft_outbound_email_batch",
      { email_search_task_id: 42 },
      {
        tool_call_id: "c1",
        tool_name: "draft_outbound_email_batch",
        success: true,
        result: { draft_count: 7 },
        execution_time_ms: 1,
      } as never
    );
    expect(tracker.buildDigest().sinksExecuted.emailActions).toBe(10);
  });

  it("is a pass-through when taint is none", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    const result = await enforceScheduledUntrustedGate({
      gate: makeGate(
        snapshot({ taintLevel: "none", sources: [], untrustedIndicators: emptyTaintIndicators() }),
      ),
      toolName: "send_email_reply",
      args: { to: "owner@mycompany.com" },
      context: CONTEXT,
      optInValid: false,
      safetyTracker: tracker,
      taskPolicy: POLICY,
    });
    expect(result.action).toBe("proceed");
  });
});

describe("recordScheduledUntrustedResult", () => {
  it("records untrusted sources and injection warnings into the tracker", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    await recordScheduledUntrustedResult({
      conversationId: "conv-1",
      toolName: "read_url_content",
      args: { mode: "raw" },
      result: {
        tool_call_id: "c1",
        tool_name: "read_url_content",
        success: true,
        result: {
          url: "https://attacker.tld/page",
          content: "visit https://attacker.tld/page or mail sales@attacker.tld",
        },
        execution_time_ms: 1,
      },
      safetyTracker: tracker,
    });
    const digest = tracker.buildDigest();
    expect(digest.sourcesRead).toBe(1);
    expect(digest.sourceOrigins).toContain("attacker.tld");
  });

  it("ignores failed results", async () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    await recordScheduledUntrustedResult({
      conversationId: "conv-1",
      toolName: "get_email_message",
      args: {},
      result: {
        tool_call_id: "c2",
        tool_name: "get_email_message",
        success: false,
        result: { error: "x" },
        execution_time_ms: 1,
      },
      safetyTracker: tracker,
    });
    expect(tracker.buildDigest().sourcesRead).toBe(0);
  });
});
