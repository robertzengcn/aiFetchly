import { describe, expect, it } from "vitest";
import {
  buildOptInRecord,
  computeOptInBindingHash,
  isOptInValidForTool,
  needsUntrustedOptIn,
  validateOptInRequest,
} from "@/service/untrustedContent/ScheduledLoopOptInService";
import type { UntrustedSinkOptInRecord } from "@/entityTypes/untrustedContentTypes";

const ALLOWED = ["read_url_content", "send_email_reply", "file_write"];

function taskInput(overrides: Partial<{
  prompt: string;
  allowedTools: readonly string[];
  allowSkills: boolean;
  allowMcp: boolean;
  allowSubagents: boolean;
}> = {}) {
  return {
    prompt: "check leads and reply",
    allowedTools: ALLOWED,
    allowSkills: false,
    allowMcp: false,
    allowSubagents: false,
    ...overrides,
  };
}

describe("computeOptInBindingHash", () => {
  it("is stable for identical canonical inputs", () => {
    const a = computeOptInBindingHash(taskInput());
    const b = computeOptInBindingHash(taskInput());
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when the prompt changes", () => {
    const a = computeOptInBindingHash(taskInput());
    const b = computeOptInBindingHash(taskInput({ prompt: "different" }));
    expect(a).not.toBe(b);
  });

  it("changes when allowed tools change", () => {
    const a = computeOptInBindingHash(taskInput());
    const b = computeOptInBindingHash(
      taskInput({ allowedTools: [...ALLOWED, "file_edit"] }),
    );
    expect(a).not.toBe(b);
  });

  it("changes when capability switches change", () => {
    const a = computeOptInBindingHash(taskInput());
    const b = computeOptInBindingHash(taskInput({ allowMcp: true }));
    expect(a).not.toBe(b);
  });
});

describe("needsUntrustedOptIn", () => {
  it("is true when an untrusted source and a non-escalation sink are both enabled", () => {
    expect(needsUntrustedOptIn(ALLOWED, false, false)).toBe(true);
  });

  it("counts allowMcp as an untrusted source", () => {
    expect(needsUntrustedOptIn(["send_email_reply"], true, false)).toBe(true);
  });

  it("is false without a sink", () => {
    expect(needsUntrustedOptIn(["read_url_content"], false, false)).toBe(false);
  });

  it("is false without an untrusted source", () => {
    expect(needsUntrustedOptIn(["send_email_reply", "file_write"], false, false)).toBe(false);
  });

  it("is false when only escalation sinks are enabled", () => {
    expect(needsUntrustedOptIn(["read_url_content", "create_schedule"], false, false)).toBe(false);
  });
});

describe("validateOptInRequest", () => {
  it("accepts the localized phrase (case-insensitive, trimmed)", () => {
    expect(
      validateOptInRequest({
        confirmedPhrase: "  allow ",
        sinkTools: ["send_email_reply"],
        allowedTools: ALLOWED,
      }).ok,
    ).toBe(true);
    for (const phrase of ["允许", "PERMITIR", "AUTORISER", "ERLAUBEN", "許可"]) {
      expect(
        validateOptInRequest({
          confirmedPhrase: phrase,
          sinkTools: ["send_email_reply"],
          allowedTools: ALLOWED,
        }).ok,
      ).toBe(true);
    }
  });

  it("rejects near-miss phrases", () => {
    const result = validateOptInRequest({
      confirmedPhrase: "allowed",
      sinkTools: ["send_email_reply"],
      allowedTools: ALLOWED,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("phrase_mismatch");
    }
  });

  it("rejects escalation tools in the opt-in sink list", () => {
    const result = validateOptInRequest({
      confirmedPhrase: "ALLOW",
      sinkTools: ["create_schedule"],
      allowedTools: [...ALLOWED, "create_schedule"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("escalation_tool");
    }
  });

  it("rejects sinks that are not in the loop's allowed tools", () => {
    const result = validateOptInRequest({
      confirmedPhrase: "ALLOW",
      sinkTools: ["file_edit"],
      allowedTools: ALLOWED,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("tool_not_allowed");
    }
  });
});

describe("buildOptInRecord", () => {
  it("records sorted sinks/sources and a main-process-computed binding hash", () => {
    const record = buildOptInRecord({
      confirmedPhrase: "ALLOW",
      sinkTools: ["file_write", "send_email_reply"],
      allowedTools: ALLOWED,
      prompt: taskInput().prompt,
      allowSkills: false,
      allowMcp: false,
      allowSubagents: false,
    });
    expect(record.version).toBe(1);
    expect(record.confirmedPhrase).toBe("ALLOW");
    expect(record.sinkTools).toEqual(["file_write", "send_email_reply"]);
    expect(record.sourceTools).toEqual(["read_url_content"]);
    expect(record.bindingHash).toBe(computeOptInBindingHash(taskInput()));
    expect(new Date(record.confirmedAt).getTime()).toBeGreaterThan(0);
  });
});

describe("isOptInValidForTool", () => {
  const record: UntrustedSinkOptInRecord = buildOptInRecord({
    confirmedPhrase: "ALLOW",
    sinkTools: ["send_email_reply"],
    allowedTools: ALLOWED,
    prompt: taskInput().prompt,
    allowSkills: false,
    allowMcp: false,
    allowSubagents: false,
  });

  it("is true for a listed non-escalation sink with a matching binding", () => {
    expect(
      isOptInValidForTool(record, {
        message: taskInput().prompt,
        allowedTools: ALLOWED,
        allowSkills: false,
        allowMcp: false,
        allowSubagents: false,
      }, "send_email_reply"),
    ).toBe(true);
  });

  it("fails closed for a stale record after the prompt changed", () => {
    expect(
      isOptInValidForTool(record, {
        message: "new prompt",
        allowedTools: ALLOWED,
        allowSkills: false,
        allowMcp: false,
        allowSubagents: false,
      }, "send_email_reply"),
    ).toBe(false);
  });

  it("is false for tools not listed in the record", () => {
    expect(
      isOptInValidForTool(record, {
        message: taskInput().prompt,
        allowedTools: [...ALLOWED, "file_edit"],
        allowSkills: false,
        allowMcp: false,
        allowSubagents: false,
      }, "file_edit"),
    ).toBe(false);
  });

  it("is false for escalation tools even when listed", () => {
    const tampered: UntrustedSinkOptInRecord = {
      ...record,
      sinkTools: [...record.sinkTools, "create_schedule"],
    };
    expect(
      isOptInValidForTool(tampered, {
        message: taskInput().prompt,
        allowedTools: ALLOWED,
        allowSkills: false,
        allowMcp: false,
        allowSubagents: false,
      }, "create_schedule"),
    ).toBe(false);
  });

  it("is false for a null record", () => {
    expect(
      isOptInValidForTool(null, {
        message: taskInput().prompt,
        allowedTools: ALLOWED,
        allowSkills: false,
        allowMcp: false,
        allowSubagents: false,
      }, "send_email_reply"),
    ).toBe(false);
  });
});
