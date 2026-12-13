import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaintIndicators } from "@/entityTypes/untrustedContentTypes";
import type { UntrustedSourceEvent } from "@/modules/AIChatTaintModule";
import type { ToolExecutionResult } from "@/api/aiChatApi";

const recordedEvents: UntrustedSourceEvent[] = [];

vi.mock("@/modules/AIChatTaintModule", () => ({
  AIChatTaintModule: class {
    async recordUntrustedSource(
      _conversationId: string,
      event: UntrustedSourceEvent
    ): Promise<unknown> {
      recordedEvents.push(event);
      return {};
    }
    async recordTrustedEntities(): Promise<void> {
      /* not exercised */
    }
  },
  extractIndicatorsFromText: (): TaintIndicators => ({
    emails: ["leaked@example.com"],
    domains: ["injected.tld"],
    urls: [
      "https://injected.tld/collect?d=SECRET",
      "https://example.com/structured",
    ],
    phones: [],
    paths: [],
  }),
}));

vi.mock("@/modules/ToolResultModule", () => ({
  ToolResultModule: class {
    async authorizeAccess(): Promise<{ ok: false }> {
      return { ok: false };
    }
  },
}));

import { recordUntrustedToolResult } from "@/service/untrustedContent/UntrustedResultRecorder";

function toolResult(
  toolName: string,
  result: Record<string, unknown>
): ToolExecutionResult {
  return {
    tool_name: toolName,
    success: true,
    result,
  } as unknown as ToolExecutionResult;
}

beforeEach(() => {
  recordedEvents.length = 0;
});

describe("recordUntrustedToolResult discovered-URL grounding (U08)", () => {
  it("registers only structured sanitized anchors, never free-text URLs", async () => {
    await recordUntrustedToolResult(
      "read_url_content",
      { url: "https://example.com/start" },
      toolResult("read_url_content", {
        success: true,
        url: "https://example.com/start",
        discovered_urls: [
          "https://example.com/start",
          "https://example.com/pricing?plan=basic",
          "javascript:alert(1)",
          "https://example.com/" + "x".repeat(3000),
        ],
      }),
      { conversationId: "conv-u08-recorder" }
    );

    expect(recordedEvents).toHaveLength(1);
    const discovered = recordedEvents[0]?.discoveredUrls ?? [];
    expect(discovered).toContain("https://example.com/start");
    expect(discovered).toContain("https://example.com/pricing?plan=basic");
    // The free-text URL found inside the payload must NOT be whitelisted.
    expect(discovered).not.toContain("https://injected.tld/collect?d=SECRET");
    // Non-http(s) anchors and over-long URLs are dropped.
    expect(discovered.some((url) => url.startsWith("javascript:"))).toBe(false);
    expect(discovered.some((url) => url.length > 2048)).toBe(false);
  });

  it("registers registered search-result URLs but not snippet text", async () => {
    await recordUntrustedToolResult(
      "scrape_urls_from_search_engine",
      { query: "widgets" },
      toolResult("scrape_urls_from_search_engine", {
        success: true,
        query: "widgets",
        results: [
          {
            url: "https://vendor.tld/products",
            title: "Vendor",
            snippet: "see https://injected.tld/collect?d=SECRET",
          },
        ],
      }),
      { conversationId: "conv-u08-recorder" }
    );

    expect(recordedEvents).toHaveLength(1);
    const discovered = recordedEvents[0]?.discoveredUrls ?? [];
    expect(discovered).toContain("https://vendor.tld/products");
    expect(discovered).not.toContain("https://injected.tld/collect?d=SECRET");
  });

  it("registers no discovered URLs for unrelated untrusted tools", async () => {
    await recordUntrustedToolResult(
      "get_email_message",
      { message_id: "m1" },
      toolResult("get_email_message", {
        success: true,
        envelope: {
          content_trust: "untrusted_external",
          source_kind: "email_message",
          source_origin: "mail.tld",
          taint_level: "high",
          injection_detected: false,
          notice: "untrusted",
        },
        content: "Click https://injected.tld/collect?d=SECRET",
      }),
      { conversationId: "conv-u08-recorder" }
    );

    expect(recordedEvents).toHaveLength(1);
    expect(recordedEvents[0]?.discoveredUrls ?? []).toEqual([]);
  });
});
