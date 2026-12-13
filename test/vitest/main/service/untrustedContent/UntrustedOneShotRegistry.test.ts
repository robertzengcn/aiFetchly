import { afterEach, describe, expect, it, vi } from "vitest";
import { UntrustedOneShotRegistry } from "@/service/untrustedContent/UntrustedOneShotRegistry";

describe("UntrustedOneShotRegistry exact binding (U15)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("binds pending state to the exact (conversation, toolCallId) tuple", () => {
    UntrustedOneShotRegistry.markOneShotPending("conv-a", "send_email_reply", "call-1");
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-a",
        "send_email_reply",
        "call-1"
      )
    ).toBe(true);
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-a",
        "send_email_reply",
        "call-2"
      )
    ).toBe(false);
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-b",
        "send_email_reply",
        "call-1"
      )
    ).toBe(false);
  });

  it("clearing one exact call leaves a sibling pending call intact", () => {
    UntrustedOneShotRegistry.markOneShotPending("conv-a", "send_email_reply", "call-1");
    UntrustedOneShotRegistry.markOneShotPending("conv-a", "send_email_reply", "call-2");
    UntrustedOneShotRegistry.clearOneShotPending(
      "conv-a",
      "send_email_reply",
      "call-1"
    );
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-a",
        "send_email_reply",
        "call-1"
      )
    ).toBe(false);
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-a",
        "send_email_reply",
        "call-2"
      )
    ).toBe(true);
  });

  it("legacy per-tool entries still clear and query by conversation", () => {
    UntrustedOneShotRegistry.markOneShotPending("conv-a", "file_write");
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation("conv-a", "file_write")
    ).toBe(true);
    expect(UntrustedOneShotRegistry.hasActive("file_write")).toBe(true);
    UntrustedOneShotRegistry.clearOneShotPending("conv-a", "file_write");
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation("conv-a", "file_write")
    ).toBe(false);
  });

  it("clearForConversation removes only that conversation's entries", () => {
    UntrustedOneShotRegistry.markOneShotPending("conv-a", "send_email_reply", "c1");
    UntrustedOneShotRegistry.markOneShotPending("conv-b", "send_email_reply", "c2");
    UntrustedOneShotRegistry.clearForConversation("conv-a");
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-a",
        "send_email_reply",
        "c1"
      )
    ).toBe(false);
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-b",
        "send_email_reply",
        "c2"
      )
    ).toBe(true);
  });

  it("entries outlive the old 5-minute TTL but eventually expire", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    UntrustedOneShotRegistry.markOneShotPending("conv-a", "send_email_reply", "call-ttl");
    // 30 minutes later (past the legacy 5-minute TTL): still protected.
    vi.setSystemTime(new Date("2026-01-01T00:30:00Z"));
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-a",
        "send_email_reply",
        "call-ttl"
      )
    ).toBe(true);
    // Beyond the 2h TTL: swept.
    vi.setSystemTime(new Date("2026-01-01T02:00:01Z"));
    expect(
      UntrustedOneShotRegistry.hasActiveForConversation(
        "conv-a",
        "send_email_reply",
        "call-ttl"
      )
    ).toBe(false);
  });
});
