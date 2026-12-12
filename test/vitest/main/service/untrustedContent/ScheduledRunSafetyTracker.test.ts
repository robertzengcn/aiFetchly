import { describe, expect, it } from "vitest";
import { ScheduledRunSafetyTracker } from "@/service/untrustedContent/ScheduledRunSafetyTracker";

describe("ScheduledRunSafetyTracker", () => {
  it("blocks email sinks at the cap (20) and counts executions", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    for (let i = 0; i < 20; i += 1) {
      expect(tracker.canRunEmailSink()).toBe(true);
      tracker.recordSinkExecuted("emailActions");
    }
    expect(tracker.canRunEmailSink()).toBe(false);
    const digest = tracker.buildDigest();
    expect(digest.sinksExecuted.emailActions).toBe(20);
  });

  it("blocks file sinks at the file cap independently", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 2 });
    tracker.recordSinkExecuted("fileWrites");
    expect(tracker.canRunFileSink()).toBe(true);
    tracker.recordSinkExecuted("fileWrites");
    expect(tracker.canRunFileSink()).toBe(false);
    expect(tracker.canRunEmailSink()).toBe(true);
  });

  it("counts sources read with distinct origins", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    tracker.recordSourceRead("evil.tld");
    tracker.recordSourceRead("evil.tld");
    tracker.recordSourceRead("example.com");
    const digest = tracker.buildDigest();
    expect(digest.sourcesRead).toBe(3);
    expect(digest.sourceOrigins).toEqual(["evil.tld", "example.com"]);
  });

  it("records injection warnings with categories", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    tracker.recordInjectionWarning("contact_redirect");
    tracker.recordInjectionWarning("instruction_override");
    const digest = tracker.buildDigest();
    expect(digest.injectionWarnings).toBe(2);
    expect(digest.injectionCategories).toEqual([
      "contact_redirect",
      "instruction_override",
    ]);
  });

  it("records blocked and paused sinks", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    tracker.recordSinkBlocked("send_email_reply", "provenance");
    tracker.recordSinkPaused("file_write", "no_opt_in");
    const digest = tracker.buildDigest();
    expect(digest.sinksBlocked).toEqual([{ toolName: "send_email_reply", reason: "provenance" }]);
    expect(digest.sinksPaused).toEqual([{ toolName: "file_write", reason: "no_opt_in" }]);
  });

  it("flags a security signal on injection warning or provenance block only", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    expect(tracker.hadSecuritySignal()).toBe(false);
    tracker.recordSinkExecuted("other");
    expect(tracker.hadSecuritySignal()).toBe(false);
    tracker.recordInjectionWarning("other");
    expect(tracker.hadSecuritySignal()).toBe(true);
  });

  it("flags a security signal on provenance block", () => {
    const tracker = new ScheduledRunSafetyTracker({ emailCap: 20, fileCap: 20 });
    tracker.recordSinkBlocked("send_email_reply", "provenance");
    expect(tracker.hadSecuritySignal()).toBe(true);
  });
});
