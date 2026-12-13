import { describe, expect, it, vi } from "vitest";
import { UntrustedActionGateService } from "@/service/untrustedContent/UntrustedActionGateService";
import type { SinkAuditEntry } from "@/modules/AIChatTaintModule";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import type { ConversationTaintSnapshot, TaintSinkDecisionKind } from "@/entityTypes/untrustedContentTypes";

interface PortShape {
  getSnapshot: (conversationId: string) => Promise<ConversationTaintSnapshot>;
  recordSinkAudit: (entry: SinkAuditEntry) => Promise<void>;
}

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
      urls: ["https://evil.tld/x"],
      phones: [],
      paths: [],
    },
    trustedIndicators: emptyTaintIndicators(),
    discoveredUrls: [],
    ...overrides,
  };
}

function makePort(snap: ConversationTaintSnapshot, fail = false): {
  port: PortShape;
  audits: SinkAuditEntry[];
} {
  const audits: SinkAuditEntry[] = [];
  return {
    audits,
    port: {
      getSnapshot: fail
        ? async () => {
            throw new Error("ledger read failed");
          }
        : async () => snap,
      recordSinkAudit: async (entry) => {
        audits.push(entry);
      },
    },
  };
}

const CLEAN_ARGS = { to: "owner@mycompany.com" };
const CAPS = { emailUsed: 0, fileUsed: 0, emailCap: 20, fileCap: 20 };

async function decide(
  port: PortShape,
  input: Partial<Parameters<UntrustedActionGateService["evaluate"]>[0]>,
): Promise<Awaited<ReturnType<UntrustedActionGateService["evaluate"]>>> {
  const service = new UntrustedActionGateService(port);
  return service.evaluate({
    conversationId: `conv-${(counter += 1)}`,
    toolName: "send_email_reply",
    args: CLEAN_ARGS,
    origin: "interactive",
    ...input,
  });
}

describe("UntrustedActionGateService — interactive", () => {
  it("taint none: sink follows the normal approval flow without audit", async () => {
    const { port, audits } = makePort(
      snapshot({ taintLevel: "none", sources: [], untrustedIndicators: emptyTaintIndicators() }),
    );
    const decision = await decide(port, { origin: "interactive" });
    expect(decision.action).toBe("normal");
    expect(decision.oneShotOnly).toBe(false);
    expect(audits).toHaveLength(0);
  });

  it("high taint: sink forces one-shot prompt regardless of approval mode", async () => {
    const { port, audits } = makePort(snapshot());
    const decision = await decide(port, { origin: "interactive" });
    expect(decision.action).toBe("prompt");
    expect(decision.oneShotOnly).toBe(true);
    expect(decision.promptPreview?.taintLevel).toBe("high");
    expect(decision.promptPreview?.sourceOrigins).toContain("evil.tld");
    expect(audits).toHaveLength(1);
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("prompted_interactive");
  });

  it("low taint: clean sink follows normal flow (still audited per UCS-17d)", async () => {
    const { port, audits } = makePort(
      snapshot({ taintLevel: "low", untrustedIndicators: emptyTaintIndicators() }),
    );
    const decision = await decide(port, { origin: "interactive" });
    expect(decision.action).toBe("normal");
    expect(audits).toHaveLength(1);
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("allowed_normal");
  });

  it("low taint: sink with untrusted-origin argument forces one-shot prompt highlighting it", async () => {
    const { port } = makePort(
      snapshot({ taintLevel: "low" }),
    );
    const decision = await decide(port, {
      origin: "interactive",
      args: { to: "sales@evil.tld" },
    });
    expect(decision.action).toBe("prompt");
    expect(decision.oneShotOnly).toBe(true);
    expect(decision.promptPreview?.untrustedArgs[0]?.value).toBe("sales@evil.tld");
  });

  it("prompt preview carries the COMPLETE sanitized args with untrusted flags (U15)", async () => {
    const { port } = makePort(snapshot({ taintLevel: "low" }));
    const decision = await decide(port, {
      origin: "interactive",
      args: {
        to: ["sales@evil.tld", "owner@mycompany.com"],
        subject: "Quarterly report",
        api_token: "tok-super-secret-value",
        meta: { retries: 2, note: "hello" },
      },
    });
    expect(decision.action).toBe("prompt");
    const preview = decision.promptPreview?.argsPreview ?? [];
    const byPath = new Map(preview.map((row) => [row.argPath, row]));
    expect(byPath.get("to[0]")?.value).toBe("sales@evil.tld");
    expect(byPath.get("to[0]")?.untrusted).toBe(true);
    expect(byPath.get("to[1]")?.value).toBe("owner@mycompany.com");
    expect(byPath.get("to[1]")?.untrusted).toBeUndefined();
    expect(byPath.get("subject")?.value).toBe("Quarterly report");
    expect(byPath.get("api_token")?.value).toBe("[redacted]");
    expect(byPath.get("meta.retries")?.value).toBe("2");
    expect(byPath.get("meta.note")?.value).toBe("hello");
  });

  it("escalation tool after taint forces one-shot prompt even at low taint", async () => {
    const { port, audits } = makePort(snapshot({ taintLevel: "low" }));
    const decision = await decide(port, {
      origin: "interactive",
      toolName: "run_skill_script",
      args: { script_name: "x" },
    });
    expect(decision.action).toBe("prompt");
    expect(decision.oneShotOnly).toBe(true);
    expect(audits[0]?.toolName).toBe("run_skill_script");
  });

  it("high taint: non-sink tool follows normal flow", async () => {
    const { port } = makePort(snapshot());
    const decision = await decide(port, {
      origin: "interactive",
      toolName: "file_read",
      args: { path: "C:/work/x.md" },
    });
    expect(decision.action).toBe("normal");
    expect(decision.oneShotOnly).toBe(false);
  });

  it("ledger read failure fails closed to high-taint behavior", async () => {
    const { port } = makePort(snapshot(), true);
    const decision = await decide(port, { origin: "interactive" });
    expect(decision.action).toBe("prompt");
    expect(decision.oneShotOnly).toBe(true);
  });
});

describe("UntrustedActionGateService — scheduled", () => {
  it("no opt-in + high taint: sink pauses for permission card", async () => {
    const { port, audits } = makePort(snapshot());
    const decision = await decide(port, { origin: "scheduled", optInValid: false, caps: CAPS });
    expect(decision.action).toBe("pause");
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("paused_scheduled");
  });

  it("opt-in + untrusted-origin argument: blocked even with opt-in", async () => {
    const { port, audits } = makePort(snapshot());
    const decision = await decide(port, {
      origin: "scheduled",
      optInValid: true,
      caps: CAPS,
      args: { to: "sales@evil.tld" },
    });
    expect(decision.action).toBe("block");
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("blocked_provenance");
    expect(decision.blockMessage).toContain("external content");
  });

  it("opt-in + clean args: allowed with audit allowed_opt_in", async () => {
    const { port, audits } = makePort(snapshot());
    const decision = await decide(port, { origin: "scheduled", optInValid: true, caps: CAPS });
    expect(decision.action).toBe("allow");
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("allowed_opt_in");
  });

  it("email sink cap exceeded: blocked", async () => {
    const { port, audits } = makePort(snapshot());
    const decision = await decide(port, {
      origin: "scheduled",
      optInValid: true,
      caps: { emailUsed: 20, fileUsed: 0, emailCap: 20, fileCap: 20 },
    });
    expect(decision.action).toBe("block");
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("blocked_cap");
  });

  it("file sink cap counts file_write and file_edit", async () => {
    const { port } = makePort(snapshot());
    const decision = await decide(port, {
      origin: "scheduled",
      optInValid: true,
      caps: { emailUsed: 0, fileUsed: 20, emailCap: 20, fileCap: 20 },
      toolName: "file_edit",
      args: { path: "C:/work/x.md" },
    });
    expect(decision.action).toBe("block");
  });

  it("escalation tool after taint pauses even with opt-in (never auto-approved)", async () => {
    const { port, audits } = makePort(snapshot());
    const decision = await decide(port, {
      origin: "scheduled",
      optInValid: true,
      caps: CAPS,
      toolName: "create_ai_message_task",
      args: { message: "x" },
    });
    expect(decision.action).toBe("pause");
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("blocked_escalation");
  });

  it("low taint scheduled: clean sink pauses without opt-in (U06 decision — PRD §9 baseline)", async () => {
    const { port, audits } = makePort(
      snapshot({ taintLevel: "low", untrustedIndicators: emptyTaintIndicators() }),
    );
    const decision = await decide(port, { origin: "scheduled", optInValid: false, caps: CAPS });
    // U06: PRD §6/§9 require explicit opt-in for unattended sinks after ANY
    // taint — quarantined extractions count as low taint.
    expect(decision.action).toBe("pause");
    expect(decision.promptPreview).toBeDefined();
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("paused_scheduled");
  });

  it("low taint scheduled: clean sink executes WITH opt-in (allowed_opt_in)", async () => {
    const { port, audits } = makePort(
      snapshot({ taintLevel: "low", untrustedIndicators: emptyTaintIndicators() }),
    );
    const decision = await decide(port, { origin: "scheduled", optInValid: true, caps: CAPS });
    expect(decision.action).toBe("allow");
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("allowed_opt_in");
  });

  it("unknown ledger state on scheduled origin pauses even WITH opt-in (U03)", async () => {
    const { port, audits } = makePort(snapshot(), true);
    const decision = await decide(port, { origin: "scheduled", optInValid: true, caps: CAPS });
    expect(decision.action).toBe("pause");
    expect(audits[0]?.decision satisfies TaintSinkDecisionKind).toBe("paused_scheduled");
    expect(audits[0]?.provenanceFlags).toContain("ledger_state_unknown");
  });

  it("unknown ledger state on interactive origin prompts (U03)", async () => {
    const { port } = makePort(snapshot(), true);
    const decision = await decide(port, { origin: "interactive" });
    expect(decision.action).toBe("prompt");
    expect(decision.oneShotOnly).toBe(true);
  });

  it("audit rows never contain raw provenance values", async () => {
    const { port, audits } = makePort(snapshot());
    await decide(port, {
      origin: "scheduled",
      optInValid: true,
      caps: CAPS,
      args: { to: "sales@evil.tld" },
    });
    const json = JSON.stringify(audits);
    expect(json).not.toContain("sales@evil.tld");
    expect(json).toContain("blocked_provenance");
  });
});
