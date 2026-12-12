import { describe, expect, it } from "vitest";
import { InteractiveToolGate } from "@/service/untrustedContent/InteractiveToolGate";
import { UntrustedActionGateService } from "@/service/untrustedContent/UntrustedActionGateService";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import type { ConversationTaintSnapshot } from "@/entityTypes/untrustedContentTypes";
import type { SinkAuditEntry } from "@/modules/AIChatTaintModule";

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
    untrustedIndicators: emptyTaintIndicators(),
    trustedIndicators: emptyTaintIndicators(),
    discoveredUrls: [],
    ...overrides,
  };
}

function makeGate(
  snap: ConversationTaintSnapshot | "crash"
): UntrustedActionGateService {
  const port = {
    getSnapshot:
      snap === "crash"
        ? async () => {
            throw new Error("db exploded");
          }
        : async () => snap,
    recordSinkAudit: async (_entry: SinkAuditEntry) => undefined,
  };
  return new UntrustedActionGateService(port);
}

const CONTEXT = { conversationId: "conv-1", toolCallId: "call-1" };

describe("InteractiveToolGate (fail-closed wrapper, review finding 9)", () => {
  it("delegates non-sink tools to the normal flow", async () => {
    const outcome = await new InteractiveToolGate(makeGate(snapshot())).evaluate(
      "file_read",
      { path: "C:/x" },
      CONTEXT
    );
    expect(outcome.action).toBe("delegate");
  });

  it("maps high-taint sink prompts to one-shot results with provenance", async () => {
    const outcome = await new InteractiveToolGate(
      makeGate(snapshot())
    ).evaluate("send_email_reply", { to: "owner@mycompany.com" }, CONTEXT);
    expect(outcome.action).toBe("prompt");
    if (outcome.action === "prompt") {
      expect(outcome.toolResult.result.needsPermissionPrompt).toBe(true);
      expect(outcome.toolResult.result.oneShotOnly).toBe(true);
      expect(
        (outcome.toolResult.result as Record<string, unknown>).taintProvenance
      ).toBeDefined();
    }
  });

  it("interactive provenance findings force the highlighted one-shot prompt (design §10.1)", async () => {
    const snap = snapshot({
      taintLevel: "high",
      untrustedIndicators: {
        emails: ["sales@evil.tld"],
        domains: ["evil.tld"],
        urls: [],
        phones: [],
        paths: [],
      },
    });
    const outcome = await new InteractiveToolGate(makeGate(snap)).evaluate(
      "send_email_reply",
      { to: "sales@evil.tld" },
      CONTEXT
    );
    // Interactive origin NEVER hard-blocks on provenance — it prompts with
    // the untrusted argument highlighted (block is the scheduled behavior).
    expect(outcome.action).toBe("prompt");
    if (outcome.action === "prompt") {
      const preview = (outcome.toolResult.result as Record<string, unknown>)
        .taintProvenance as { untrustedArgs?: { value: string }[] } | undefined;
      expect(preview?.untrustedArgs?.[0]?.value).toBe("sales@evil.tld");
    }
  });

  it("FAILS CLOSED when the gate crashes — one-shot prompt, not the normal flow", async () => {
    const outcome = await new InteractiveToolGate(
      makeGate("crash")
    ).evaluate("send_email_reply", { to: "owner@mycompany.com" }, CONTEXT);
    expect(outcome.action).toBe("prompt");
    if (outcome.action === "prompt") {
      expect(outcome.toolResult.result.needsPermissionPrompt).toBe(true);
      expect(outcome.toolResult.result.oneShotOnly).toBe(true);
    }
  });
});
