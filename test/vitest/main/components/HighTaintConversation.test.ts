import { describe, expect, it } from "vitest";
import { hasHighTaintConversation } from "@/views/components/aiChatV2/highTaintConversation";

describe("hasHighTaintConversation (U17)", () => {
  it("detects high taint from persisted envelope metadata", () => {
    expect(
      hasHighTaintConversation([
        { metadata: { envelope: { taint_level: "low" } } },
        { metadata: { envelope: { taint_level: "high" } } },
      ])
    ).toBe(true);
  });

  it("detects high taint from a taint provenance preview", () => {
    expect(
      hasHighTaintConversation([
        { metadata: { taintProvenance: { taintLevel: "high" } } },
      ])
    ).toBe(true);
  });

  it("is false for clean or metadata-less histories", () => {
    expect(hasHighTaintConversation([])).toBe(false);
    expect(hasHighTaintConversation([{ metadata: null }, {}])).toBe(false);
    expect(
      hasHighTaintConversation([
        { metadata: { envelope: { taint_level: "low" } } },
        { metadata: { taintProvenance: { taintLevel: "low" } } },
      ])
    ).toBe(false);
  });
});
