import { describe, expect, it } from "vitest";
import { resolveScheduledLoopNotificationText } from "@/service/untrustedContent/ScheduledLoopNotificationText";

describe("ScheduledLoopNotificationText", () => {
  it("resolves the English permission text and interpolates the tool name", () => {
    const text = resolveScheduledLoopNotificationText(
      "en",
      "permission_required",
      "send_email"
    );
    expect(text.title).toContain("permission required");
    expect(text.body).toContain("send_email");
    expect(text.body).not.toContain("{tool}");
  });

  it("resolves the circuit-breaker text in the active locale", () => {
    const zhText = resolveScheduledLoopNotificationText("zh", "circuit_breaker");
    const enText = resolveScheduledLoopNotificationText(
      "en",
      "circuit_breaker"
    );
    expect(zhText.title).toContain("暂停");
    expect(enText.title).toContain("paused");
    expect(zhText.body).not.toBe(enText.body);
  });

  it("falls back to English for unknown locales", () => {
    const text = resolveScheduledLoopNotificationText("xx", "circuit_breaker");
    const enText = resolveScheduledLoopNotificationText(
      "en",
      "circuit_breaker"
    );
    expect(text).toEqual(enText);
  });

  it("tolerates region-tagged locales and a missing tool name", () => {
    const text = resolveScheduledLoopNotificationText(
      "de-DE",
      "permission_required"
    );
    expect(text.title).toContain("Berechtigung");
    expect(text.body).not.toContain("{tool}");
  });
});
