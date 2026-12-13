import { beforeEach, describe, expect, it, vi } from "vitest";

const logMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("@/modules/Logger", () => ({
  log: logMock,
  logger: logMock,
  Logger: class {},
  serializeWorkerLogArg: (arg: unknown) => arg,
}));

import { UntrustedWebReaderService } from "@/service/untrustedContent/UntrustedWebReaderService";
import type {
  AIChatLightweightCompletionInput,
  AIChatLightweightCompletionResult,
} from "@/service/AIChatLightweightTypes";

type CompleteFn = (
  input: AIChatLightweightCompletionInput
) => Promise<AIChatLightweightCompletionResult>;

const SECRET_URL =
  "https://shop.example.tld/item?token=SECRET_TOKEN_123&user=alice@example.org";
const PAGE_MARKDOWN =
  "# Shop\n\nContact seller@market.example.tld about SECRET_PAGE_TEXT_456 deals.";

function completionResult(text: string): AIChatLightweightCompletionResult {
  return {
    response: {
      choices: [
        {
          message: { role: "assistant", content: text },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 321, completion_tokens: 45 },
    },
    route: "hosted_small",
    providerKind: "hosted",
    resolvedModel: "small",
    attemptCount: 1,
    repairAttempted: false,
    fallbackAttempted: false,
  } as AIChatLightweightCompletionResult;
}

const VALID_JSON = JSON.stringify({
  answer_found: true,
  answer: "Three tiers are offered.",
  facts: ["The Basic plan costs 10 USD monthly."],
  emails: ["seller@market.example.tld"],
  phones: [],
  urls: ["https://shop.example.tld/item"],
  entities: [{ name: "Shop", type: "company" }],
  injection_detected: false,
  injection_category: "none",
  confidence: "high",
});

function allLogText(): string {
  return [...logMock.info.mock.calls, ...logMock.warn.mock.calls, ...logMock.error.mock.calls]
    .map((call) => call.map((arg) => String(arg)).join(" "))
    .join("\n");
}

describe("reader telemetry privacy (§14.1, U19)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("completed event carries the full safe field set and no secrets", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockResolvedValue(completionResult(VALID_JSON));
    const service = new UntrustedWebReaderService({ complete });
    const outcome = await service.extract({
      url: SECRET_URL,
      purpose: "pricing",
      mode: "extract",
      conversationId: "v2-secret-conversation",
      scrapeProvider: async () => ({
        markdown: PAGE_MARKDOWN,
        title: "Shop",
        links: ["https://shop.example.tld/item"],
        finalUrl: SECRET_URL,
        hiddenElementsRemoved: 3,
      }),
    });
    expect(outcome.success).toBe(true);

    const completed = logMock.info.mock.calls
      .map((call) => String(call[0]))
      .find((line) => line.includes('"event":"untrusted_extract_completed"'));
    expect(completed).toBeDefined();
    const fields = JSON.parse(
      (completed ?? "").replace(/^\[untrusted-reader\] /, "")
    ) as Record<string, unknown>;
    expect(fields.conversationIdHash).toBeTypeOf("string");
    expect(fields.conversationIdHash).not.toContain("v2-secret");
    expect(fields.urlHost).toBe("shop.example.tld");
    expect(fields.mode).toBe("extract");
    expect(fields.route).toBe("hosted_small");
    expect(fields.chunksSent).toBe(1);
    expect(fields.inputTokens).toBe(321);
    expect(fields.outputTokens).toBe(45);
    expect(typeof fields.durationMs).toBe("number");
    expect(fields.outcome).toBe("completed");
    expect(fields.repairAttempted).toBe(false);
    expect(fields.hiddenElementsRemoved).toBe(3);
    expect(typeof fields.invisibleCharsRemoved).toBe("number");

    const everything = allLogText();
    expect(everything).not.toContain("SECRET_TOKEN_123");
    expect(everything).not.toContain("SECRET_PAGE_TEXT_456");
    expect(everything).not.toContain("alice@example.org");
    expect(everything).not.toContain(SECRET_URL);
  });

  it("transport failure logs host + error name only, outcome failed", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockRejectedValue(
        new Error("provider exploded for SECRET_TOKEN_123 at " + SECRET_URL)
      );
    const service = new UntrustedWebReaderService({ complete });
    const outcome = await service.extract({
      url: SECRET_URL,
      purpose: "p",
      mode: "extract",
      conversationId: "v2-secret-conversation",
      scrapeProvider: async () => ({
        markdown: PAGE_MARKDOWN,
        links: [],
      }),
    });
    expect(outcome.success).toBe(false);

    const everything = allLogText();
    expect(everything).not.toContain("SECRET_TOKEN_123");
    expect(everything).not.toContain("provider exploded");
    expect(everything).not.toContain(SECRET_URL);
    expect(everything).toContain('"event":"untrusted_extract_transport_failed"');
    expect(everything).toContain('"outcome":"failed"');
    expect(everything).toContain('"outcomeReason":"transport_failed"');
    if (!outcome.success) {
      expect(outcome.error_detail).not.toContain("provider exploded");
    }
  });

  it("scrape failure emits failed/scrape_failed without exception text", async () => {
    const complete = vi.fn<CompleteFn>();
    const service = new UntrustedWebReaderService({ complete });
    const outcome = await service.extract({
      url: SECRET_URL,
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => {
        throw new Error("net::ERR for " + SECRET_URL);
      },
    });
    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.error_detail).toBe("Could not fetch the page.");
    }
    const everything = allLogText();
    expect(everything).not.toContain("SECRET_TOKEN_123");
    expect(everything).toContain('"outcomeReason":"scrape_failed"');
  });

  it("cache hit emits outcome cache_hit", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockResolvedValue(completionResult(VALID_JSON));
    const service = new UntrustedWebReaderService({ complete });
    const input = {
      url: "https://shop.example.tld/item",
      purpose: "pricing",
      mode: "extract" as const,
      scrapeProvider: async () => ({
        markdown: PAGE_MARKDOWN,
        links: ["https://shop.example.tld/item"],
      }),
    };
    await service.extract(input);
    await service.extract(input);
    expect(complete).toHaveBeenCalledTimes(1);
    const lines = logMock.info.mock.calls.map((call) => String(call[0]));
    expect(lines.some((l) => l.includes('"outcome":"cache_hit"'))).toBe(true);
  });
});
