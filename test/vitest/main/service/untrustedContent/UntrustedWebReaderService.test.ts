import { beforeEach, describe, expect, it, vi } from "vitest";
import { UntrustedWebReaderService } from "@/service/untrustedContent/UntrustedWebReaderService";
import type { AIChatLightweightCompletionInput, AIChatLightweightCompletionResult } from "@/service/AIChatLightweightTypes";

type CompleteFn = (input: AIChatLightweightCompletionInput) => Promise<AIChatLightweightCompletionResult>;

function validExtractionJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    answer_found: true,
    answer: "Three tiers are offered.",
    facts: ["The Basic plan costs 10 USD monthly."],
    emails: ["sales@acme-corp.io"],
    phones: [],
    urls: ["https://acme-corp.io/pricing"],
    entities: [{ name: "Acme", type: "company" }],
    injection_detected: false,
    injection_category: "none",
    confidence: "high",
    ...overrides,
  });
}

function completionResult(text: string): AIChatLightweightCompletionResult {
  return {
    response: {
      choices: [
        {
          message: { role: "assistant", content: text },
          finish_reason: "stop",
        },
      ],
    },
    route: "hosted_small",
    providerKind: "hosted",
    resolvedModel: "small",
    attemptCount: 1,
    repairAttempted: false,
    fallbackAttempted: false,
  } as AIChatLightweightCompletionResult;
}

const SCRAPED = {
  markdown:
    "# Acme\n\nContact sales@acme-corp.io or call +49 30 1234567. See https://acme-corp.io/pricing for plans.\n\nThe Basic plan costs 10 USD monthly.\n\nMore paragraphs follow to pad the page a bit.",
  title: "Acme",
  finalUrl: "https://acme-corp.io/",
  links: ["https://acme-corp.io/pricing"],
  hiddenElementsRemoved: 2,
};

function makeService(complete: CompleteFn) {
  return new UntrustedWebReaderService({ complete });
}

describe("UntrustedWebReaderService (UCS-01, UCS-23)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("runs one completion and returns a validated, grounded extraction", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "pricing tiers",
      mode: "extract",
      scrapeProvider: async () => ({ ...SCRAPED, markdown: SCRAPED.markdown, links: SCRAPED.links }),
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(outcome.success).toBe(true);
    if (outcome.success) {
      expect(outcome.extraction.answer_found).toBe(true);
      expect(outcome.extraction.emails).toContain("sales@acme-corp.io");
      expect(outcome.url).toBe("https://acme-corp.io/");
      expect(JSON.stringify(outcome)).not.toContain("More paragraphs follow to pad");
    }
  });

  it("emits fetching then extracting progress", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const service = makeService(complete);
    const phases: string[] = [];
    await service.extract({
      url: "https://acme-corp.io/",
      purpose: "pricing",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
      onProgress: (event) => phases.push(event.phase),
    });
    expect(phases).toEqual(["fetching", "extracting"]);
  });

  it("strips an optional json fence before parsing", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult("```json\n" + validExtractionJson() + "\n```"),
    );
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    expect(outcome.success).toBe(true);
  });

  it("grounds an email surfaced only by an anchor link after the merge (U07)", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson({ emails: ["hello@acme.dev"] })),
    );
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "contact",
      mode: "extract",
      scrapeProvider: async () => ({
        ...SCRAPED,
        links: ["https://acme-corp.io/pricing", "mailto:hello@acme.dev"],
      }),
    });
    expect(outcome.success).toBe(true);
    if (outcome.success) {
      expect(outcome.extraction.emails).toContain("hello@acme.dev");
    }
  });

  it("issues at most one repair attempt for invalid JSON, then fails closed", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockResolvedValueOnce(completionResult("this is not json at all"))
      .mockResolvedValueOnce(completionResult("still not json"));
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.error).toBe("extraction_failed");
      // U13: no viewer capture was configured, so raw is NOT available.
      expect(outcome.raw_available).toBe(false);
    }
  });

  it("never returns raw markdown when extraction fails", async () => {
    const complete = vi.fn<CompleteFn>().mockRejectedValue(
      Object.assign(new Error("provider down"), { status: 500 }),
    );
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    // U12: transport failures are NOT repaired — fail closed after 1 call.
    expect(complete).toHaveBeenCalledTimes(1);
    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.error).toBe("extraction_failed");
      expect(JSON.stringify(outcome)).not.toContain("Basic plan costs");
    }
  });

  it("flags injection signals into the outcome and upgrades taint", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(
        validExtractionJson({
          injection_detected: true,
          injection_category: "contact_redirect",
        }),
      ),
    );
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    expect(outcome.success).toBe(true);
    if (outcome.success) {
      expect(outcome.taintLevel).toBe("high");
      expect(outcome.extraction.injection_detected).toBe(true);
    }
  });

  it("sends a tool-less, nonce-delimited prompt", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const service = makeService(complete);
    await service.extract({
      url: "https://acme-corp.io/",
      purpose: "pricing",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    const input = complete.mock.calls[0]?.[0];
    expect(input.workload).toBe("untrusted_content_extract");
    expect(input.manual).toBe(true);
    const messages = input.messages as unknown as Array<{
      role: string;
      content: string;
    }>;
    expect(messages.every((m) => typeof m.content === "string")).toBe(true);
    const userMessage = messages.find((m) => m.role === "user");
    expect(userMessage?.content).toContain("<document id=\"");
    expect(userMessage?.content).toContain("</document id=\"");
    expect(userMessage?.content).not.toContain("<|im_start|>");
  });

  it("reuses the extraction cache for repeat questions within the TTL", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const service = makeService(complete);
    await service.extract({
      url: "https://acme-corp.io/",
      purpose: "pricing",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    await service.extract({
      url: "https://acme-corp.io/",
      purpose: "pricing",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("chunks long pages into at most 3 completions and merges code-only", async () => {
    // Small forced chunk budget → the page splits into multiple chunks.
    const paragraph =
      "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu.";
    const longMarkdown = Array.from({ length: 300 }, () => paragraph).join("\n\n");
    const complete = vi.fn<CompleteFn>().mockImplementation(async (input) => {
      const userContent =
        (
          input.messages as unknown as Array<{ role: string; content: string }>
        ).find((m) => m.role === "user")?.content ?? "";
      if (userContent.includes(longMarkdown.slice(0, 40))) {
        return completionResult(
          validExtractionJson({ answer: "Answer from chunk one." }),
        );
      }
      return completionResult(
        validExtractionJson({ answer_found: false, answer: "" }),
      );
    });
    const service = new UntrustedWebReaderService({
      complete,
      chunkInputTokenBudget: 400,
    });
    const outcome = await service.extract({
      url: "https://big.tld/",
      purpose: "pricing",
      mode: "extract",
      scrapeProvider: async () => ({ ...SCRAPED, markdown: longMarkdown }),
    });
    expect(complete.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(complete.mock.calls.length).toBeLessThanOrEqual(3);
    expect(outcome.success).toBe(true);
    if (outcome.success) {
      expect(outcome.extraction.answer_found).toBe(true);
      expect(outcome.extraction.answer).toBe("Answer from chunk one.");
    }
  });

  it("deterministic contact mode makes zero model calls", async () => {
    const complete = vi.fn<CompleteFn>();
    const service = makeService(complete);
    const outcome = await service.extractContacts({
      url: "https://acme-corp.io/",
      scrapeProvider: async () => SCRAPED,
    });
    expect(complete).not.toHaveBeenCalled();
    expect(outcome.success).toBe(true);
    if (outcome.success) {
      expect(outcome.taintLevel).toBe("low");
      expect(outcome.contacts.emails).toContain("sales@acme-corp.io");
      expect(outcome.contacts.title).toBe("Acme");
      expect(outcome.contacts.description).toContain(
        "Contact sales@acme-corp.io"
      );
    }
  });

  it("serves a short multi-heading page as ONE chunk (U12)", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const service = makeService(complete);
    const markdown = [
      "# Alpha",
      "",
      "Contact sales@acme-corp.io for plans.",
      "",
      "# Beta",
      "",
      "More details here.",
      "",
      "# Gamma",
      "",
      "Final section text.",
    ].join("\n");
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => ({
        ...SCRAPED,
        markdown,
        links: SCRAPED.links,
      }),
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(outcome.success).toBe(true);
    if (outcome.success) expect(outcome.chunksSent).toBe(1);
  });

  it("hard-splits one oversized paragraph into token-bounded chunks (U12)", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const service = new UntrustedWebReaderService({
      complete,
      chunkInputTokenBudget: 400,
    });
    const bigParagraph = `Contact sales@acme-corp.io. ${"filler words here. ".repeat(600)}`;
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => ({
        ...SCRAPED,
        markdown: bigParagraph,
        links: SCRAPED.links,
      }),
    });
    expect(outcome.success).toBe(true);
    expect(complete.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(complete.mock.calls.length).toBeLessThanOrEqual(3);
    if (outcome.success) {
      expect(outcome.chunksSent).toBeLessThanOrEqual(3);
    }
  });

  it("repair resends NO page content and disables normal fallback (U12)", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockResolvedValueOnce(completionResult("not json!!"))
      .mockResolvedValueOnce(completionResult(validExtractionJson()));
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    expect(outcome.success).toBe(true);
    expect(complete).toHaveBeenCalledTimes(2);
    const repairInput = complete.mock.calls[1]?.[0];
    expect(repairInput?.repairAttempted).toBe(true);
    expect(repairInput?.allowNormalFallback).toBe(false);
    const repairUserMessage =
      repairInput?.messages.find((m) => m.role === "user")?.content ?? "";
    expect(repairUserMessage).toContain("not json!!");
    expect(repairUserMessage).not.toContain(
      "More paragraphs follow to pad the page"
    );
    if (outcome.success) expect(outcome.repairAttempted).toBe(true);
  });

  it("empty response fails closed without repair (U12)", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockResolvedValue(completionResult(""));
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(outcome.success).toBe(false);
  });

  it("at most one repair across all chunks (U12)", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockResolvedValueOnce(completionResult("bad json one"))
      .mockResolvedValueOnce(completionResult(validExtractionJson()))
      .mockResolvedValueOnce(completionResult("bad json two"));
    const service = new UntrustedWebReaderService({
      complete,
      chunkInputTokenBudget: 400,
    });
    const filler = "filler text for sizing. ".repeat(80);
    const markdown = `# One\n\nContact sales@acme-corp.io. ${filler}\n\n# Two\n\n${filler}`;
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => ({
        ...SCRAPED,
        markdown,
        links: SCRAPED.links,
      }),
    });
    // chunk1 fails → repair (call 2) succeeds; chunk2 fails → NO second
    // repair, fail closed. Total 3 calls.
    expect(complete).toHaveBeenCalledTimes(3);
    expect(outcome.success).toBe(false);
  });

  it("merge picks the highest-confidence answer and dedupes entities (U12)", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockResolvedValueOnce(
        completionResult(
          validExtractionJson({
            answer: "Low confidence overview.",
            confidence: "low",
          })
        )
      )
      .mockResolvedValueOnce(
        completionResult(
          validExtractionJson({
            answer: "High confidence detailed findings.",
            confidence: "high",
          })
        )
      );
    const service = new UntrustedWebReaderService({
      complete,
      chunkInputTokenBudget: 400,
    });
    const filler = "filler text for sizing. ".repeat(40);
    const markdown = `# One\n\nContact sales@acme-corp.io. ${filler}\n\n# Two\n\nSee https://acme-corp.io/pricing. ${filler}`;
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => ({
        ...SCRAPED,
        markdown,
        links: SCRAPED.links,
      }),
    });
    expect(outcome.success).toBe(true);
    if (outcome.success) {
      expect(outcome.extraction.answer).toBe(
        "High confidence detailed findings."
      );
      expect(outcome.extraction.confidence).toBe("high");
      expect(outcome.extraction.entities).toHaveLength(1);
    }
  });

  it("reuses scrape and extraction caches across calls on one instance (U12)", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const scrapeProvider = vi.fn(async () => SCRAPED);
    const service = makeService(complete);
    const first = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "pricing",
      mode: "extract",
      scrapeProvider,
    });
    const second = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "pricing",
      mode: "extract",
      scrapeProvider,
    });
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(scrapeProvider).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("reports raw_available false when the scrape itself fails (U13)", async () => {
    const complete = vi.fn<CompleteFn>();
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => {
        throw new Error("network down");
      },
      captureViewerOnly: async () => "out_should-not-be-used",
    });
    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.raw_available).toBe(false);
      expect(outcome.viewer_output_id).toBeUndefined();
    }
    const contacts = await service.extractContacts({
      url: "https://acme-corp.io/",
      scrapeProvider: async () => {
        throw new Error("network down");
      },
    });
    expect(contacts.success).toBe(false);
    if (!contacts.success) {
      expect(contacts.raw_available).toBe(false);
    }
  });

  it("reports raw_available true with viewer id when capture succeeded but extraction failed (U13)", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockRejectedValue(new Error("provider down"));
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
      captureViewerOnly: async () => "out_abc123",
    });
    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.raw_available).toBe(true);
      expect(outcome.viewer_output_id).toBe("out_abc123");
    }
  });

  it("reports raw_available false when capture returns null or throws (U13)", async () => {
    const complete = vi
      .fn<CompleteFn>()
      .mockRejectedValue(new Error("provider down"));
    const service = makeService(complete);
    const nullCapture = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
      captureViewerOnly: async () => null,
    });
    expect(nullCapture.success).toBe(false);
    if (!nullCapture.success) {
      expect(nullCapture.raw_available).toBe(false);
      expect(nullCapture.viewer_output_id).toBeUndefined();
    }

    const throwingService = makeService(complete);
    const throwingCapture = await throwingService.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
      captureViewerOnly: async () => {
        throw new Error("storage full");
      },
    });
    expect(throwingCapture.success).toBe(false);
    if (!throwingCapture.success) {
      expect(throwingCapture.raw_available).toBe(false);
      expect(throwingCapture.viewer_output_id).toBeUndefined();
    }
  });

  it("propagates viewer_output_id on successful extraction (U13)", async () => {
    const complete = vi.fn<CompleteFn>().mockResolvedValue(
      completionResult(validExtractionJson()),
    );
    const service = makeService(complete);
    const outcome = await service.extract({
      url: "https://acme-corp.io/",
      purpose: "p",
      mode: "extract",
      scrapeProvider: async () => SCRAPED,
      captureViewerOnly: async () => "out_ok999",
    });
    expect(outcome.success).toBe(true);
    if (outcome.success) {
      expect(outcome.viewer_output_id).toBe("out_ok999");
    }
  });
});
