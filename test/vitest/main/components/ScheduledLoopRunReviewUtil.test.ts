import { describe, expect, it } from "vitest";
import { toScheduledLoopRunReviewItem } from "@/views/components/aiChatV2/scheduledLoopRunReview";

describe("toScheduledLoopRunReviewItem", () => {
  it("maps a flagged run row with its safety digest counts", () => {
    const item = toScheduledLoopRunReviewItem({
      id: 7,
      status: "completed",
      started_at: "2026-12-13T10:00:00.000Z",
      had_untrusted_security_signal: true,
      safety_digest_json: JSON.stringify({
        sourcesRead: 3,
        injectionWarnings: 2,
        sinksExecuted: { emailActions: 1, fileWrites: 2, other: 0 },
        sinksBlocked: ["a"],
        sinksPaused: ["b", "c"],
      }),
    });
    expect(item).toEqual({
      id: 7,
      status: "completed",
      startedAt: "2026-12-13T10:00:00.000Z",
      flagged: true,
      sourcesRead: 3,
      injectionWarnings: 2,
      executed: 3,
      blocked: 3,
    });
  });

  it("treats numeric/string signal flags as flagged and absence as clean", () => {
    expect(
      toScheduledLoopRunReviewItem({ id: 1, had_untrusted_security_signal: 1 })
        ?.flagged
    ).toBe(true);
    expect(
      toScheduledLoopRunReviewItem({
        id: 2,
        had_untrusted_security_signal: "true",
      })?.flagged
    ).toBe(true);
    expect(
      toScheduledLoopRunReviewItem({ id: 3, had_untrusted_security_signal: 0 })
        ?.flagged
    ).toBe(false);
    expect(toScheduledLoopRunReviewItem({ id: 4 })?.flagged).toBe(false);
  });

  it("keeps counts at zero for a malformed digest but preserves the flag", () => {
    const item = toScheduledLoopRunReviewItem({
      id: 5,
      had_untrusted_security_signal: true,
      safety_digest_json: "{not-json",
    });
    expect(item?.flagged).toBe(true);
    expect(item?.sourcesRead).toBe(0);
    expect(item?.injectionWarnings).toBe(0);
    expect(item?.executed).toBe(0);
    expect(item?.blocked).toBe(0);
  });

  it("normalizes numeric started_at and defaults unknown status", () => {
    const item = toScheduledLoopRunReviewItem({
      id: 6,
      started_at: Date.parse("2026-12-13T11:00:00.000Z"),
    });
    expect(item?.startedAt).toBe("2026-12-13T11:00:00.000Z");
    expect(item?.status).toBe("unknown");
  });

  it("rejects rows without a finite id", () => {
    expect(toScheduledLoopRunReviewItem(null)).toBeNull();
    expect(toScheduledLoopRunReviewItem("row")).toBeNull();
    expect(toScheduledLoopRunReviewItem({ id: "abc" })).toBeNull();
    expect(toScheduledLoopRunReviewItem({})).toBeNull();
  });
});
