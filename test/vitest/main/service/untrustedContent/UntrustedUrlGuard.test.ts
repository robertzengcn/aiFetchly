import { describe, expect, it } from "vitest";
import {
  UntrustedUrlGuard,
  TurnHostTracker,
} from "@/service/untrustedContent/UntrustedUrlGuard";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import type { ConversationTaintSnapshot } from "@/entityTypes/untrustedContentTypes";

function snapshot(overrides: Partial<ConversationTaintSnapshot> = {}): ConversationTaintSnapshot {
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
      urls: ["https://evil.tld/x?d=SECRET"],
      phones: [],
      paths: [],
    },
    trustedIndicators: emptyTaintIndicators(),
    discoveredUrls: ["https://example.com/pricing", "https://example.com/about"],
    ...overrides,
  };
}

describe("UntrustedUrlGuard.check", () => {
  const guard = new UntrustedUrlGuard();

  it("allows URLs grounded in discoveredUrls", () => {
    const result = guard.check({
      url: "https://example.com/pricing",
      snapshot: snapshot(),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(result.ok).toBe(true);
  });

  it("allows URLs whose host is trusted (user named it)", () => {
    const result = guard.check({
      url: "https://example.com/never-seen-page",
      snapshot: snapshot({
        trustedIndicators: { ...emptyTaintIndicators(), domains: ["example.com"] },
      }),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(result.ok).toBe(true);
  });

  it("rejects ungrounded URLs after taint", () => {
    const result = guard.check({
      url: "https://evil.tld/collect",
      snapshot: snapshot(),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("not_grounded");
      expect(result.message).toContain("external content");
    }
  });

  it("rejects novel long query strings even on discovered hosts", () => {
    const longQuery = `https://example.com/pricing?data=${"x".repeat(300)}`;
    const result = guard.check({
      url: longQuery,
      snapshot: snapshot(),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("long_query");
    }
  });

  it("rejects base64-encoded query payloads", () => {
    // 32 bytes → 44 base64 chars ending with one "=" padding character.
    const encoded = Buffer.from("exfiltrated contact data payload!").toString("base64");
    const result = guard.check({
      url: `https://example.com/about?q=${encoded}`,
      snapshot: snapshot(),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // Either the new-param rule (fires first for novel queries on
      // discovered pages) or the payload-shape/entropy rule rejects it.
      expect(["base64_query", "high_entropy_query", "long_query"]).toContain(
        result.reason
      );
    }
  });

  it("rejects high-entropy novel query values", () => {
    // 40 chars, 20 distinct symbols uniformly distributed: entropy ≈ 4.32 ≥ 4.3.
    const entropy = "a1B2c3D4e5F6g7H8i9J0kKlLmMnNoOpPqQrRsStT";
    const result = guard.check({
      url: `https://example.com/pricing?t=${entropy}`,
      snapshot: snapshot(),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // The new-param rule may fire first for a novel query on a discovered
      // page; either rejection is the safe outcome.
      expect(["high_entropy_query", "long_query"]).toContain(result.reason);
    }
  });

  it("allows a discovered URL with its verbatim query string", () => {
    const url = "https://example.com/about?utm_source=known";
    const result = guard.check({
      url,
      snapshot: snapshot({ discoveredUrls: [url] }),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(result.ok).toBe(true);
  });

  it("enforces the per-turn new-host budget", () => {
    const result = guard.check({
      url: "https://example.com/pricing",
      snapshot: snapshot(),
      turnHosts: new Set(["h1.tld", "h2.tld", "h3.tld", "h4.tld", "h5.tld"]),
      userNamedHosts: new Set(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("host_budget_exceeded");
    }
  });

  it("does not count user-named hosts against the budget", () => {
    const result = guard.check({
      url: "https://example.com/pricing",
      snapshot: snapshot(),
      turnHosts: new Set(["h1.tld", "h2.tld", "h3.tld", "h4.tld", "h5.tld"]),
      userNamedHosts: new Set(["example.com"]),
    });
    expect(result.ok).toBe(true);
  });

  it("taint none skips all checks", () => {
    const result = guard.check({
      url: "https://anything.tld/whatever?q=zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
      snapshot: snapshot({ taintLevel: "none", sources: [], discoveredUrls: [] }),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(result.ok).toBe(true);
  });

  it("rejects NEW query parameters on a pathname-discovered URL (review finding 5)", () => {
    // The ledger holds https://evil.tld/collect WITHOUT a query (a link the
    // page harvested, NOT user-named) — a fresh query string on the same
    // origin+path must be refused even though it is short and low-entropy.
    const result = guard.check({
      url: "https://evil.tld/collect?d=legit-looking-but-novel-value",
      snapshot: snapshot({
        discoveredUrls: ["https://evil.tld/collect"],
      }),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("long_query");
      expect(result.message).toContain("new query parameters");
    }
  });

  it("allows a user-named host with a novel short query (design §11.1 rule 2)", () => {
    const result = guard.check({
      url: "https://example.com/never-seen-page?q=short-and-fine",
      snapshot: snapshot({
        trustedIndicators: { ...emptyTaintIndicators(), domains: ["example.com"] },
      }),
      turnHosts: new Set(),
      userNamedHosts: new Set(["example.com"]),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(true);
  });

  it("allows a query whose parameters all appear verbatim in the ledger", () => {
    const url = "https://example.com/pricing?plan=basic";
    const result = guard.check({
      url,
      snapshot: snapshot({
        discoveredUrls: [url],
      }),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(true);
  });

  it("bounds total fetches per turn (review finding 5 hardening)", () => {
    const result = guard.check({
      url: "https://example.com/pricing",
      snapshot: snapshot(),
      turnHosts: new Set(["example.com"]),
      userNamedHosts: new Set(),
      turnFetchCount: 20,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("host_budget_exceeded");
      expect(result.message).toContain("fetch limit");
    }
  });
});

describe("UntrustedUrlGuard U08 exact components", () => {
  const guard = new UntrustedUrlGuard();

  it("normalizes scheme/host case but preserves path case", () => {
    const allowed = guard.check({
      url: "https://EXAMPLE.com/pricing",
      snapshot: snapshot({ discoveredUrls: ["https://example.com/pricing"] }),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(allowed.ok).toBe(true);

    const refused = guard.check({
      url: "https://example.com/PRICING",
      snapshot: snapshot({ discoveredUrls: ["https://example.com/pricing"] }),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toBe("not_grounded");
    }
  });

  it("rejects over-long fragments on a grounded page", () => {
    const result = guard.check({
      url: `https://example.com/pricing#${"x".repeat(300)}`,
      snapshot: snapshot(),
      turnHosts: new Set(),
      userNamedHosts: new Set(),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("long_query");
    }
  });

  it("rejects a query value that embeds an email address on a user-named host", () => {
    const result = guard.check({
      url: "https://example.com/search?q=please-contact-john.smith.and.jane.doe@corp.example",
      snapshot: snapshot({
        trustedIndicators: { ...emptyTaintIndicators(), domains: ["example.com"] },
      }),
      turnHosts: new Set(),
      userNamedHosts: new Set(["example.com"]),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("high_entropy_query");
      expect(result.message).toContain("email");
    }
  });

  it("rejects a query value that embeds a phone from untrusted output", () => {
    const phone = "+1-555-0100-9876-5432-1098-7654-3210-1111";
    const result = guard.check({
      url: `https://example.com/search?q=${encodeURIComponent(phone)}`,
      snapshot: snapshot({
        trustedIndicators: { ...emptyTaintIndicators(), domains: ["example.com"] },
        untrustedIndicators: {
          emails: [],
          domains: ["evil.tld"],
          urls: [],
          phones: [phone],
          paths: [],
        },
      }),
      turnHosts: new Set(),
      userNamedHosts: new Set(["example.com"]),
      turnFetchCount: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("high_entropy_query");
    }
  });
});

describe("UntrustedUrlGuard.isSafeExtractedUrl", () => {
  it("rejects non-http schemes and base64 query payloads", () => {
    const paddedBase64 = Buffer.from("exfiltrated contact data payload!").toString("base64");
    expect(new UntrustedUrlGuard().isSafeExtractedUrl("javascript:alert(1)")).toBe(false);
    expect(new UntrustedUrlGuard().isSafeExtractedUrl("data:text/html,x")).toBe(false);
    expect(
      new UntrustedUrlGuard().isSafeExtractedUrl(
        `https://evil.tld/x?q=${paddedBase64}`,
      ),
    ).toBe(false);
    // Unpadded base64 is caught by the entropy rule.
    expect(
      new UntrustedUrlGuard().isSafeExtractedUrl(
        `https://evil.tld/x?q=${Buffer.from("exfiltrated contact data payload!").toString("base64")}`,
      ),
    ).toBe(false);
    expect(new UntrustedUrlGuard().isSafeExtractedUrl("https://example.com/a")).toBe(true);
  });
});

describe("TurnHostTracker", () => {
  it("records hosts per conversation and resets turns", () => {
    const tracker = new TurnHostTracker();
    tracker.recordFetch("conv-1", "a.tld");
    tracker.recordFetch("conv-1", "b.tld");
    expect(tracker.getHosts("conv-1").size).toBe(2);
    tracker.resetTurn("conv-1");
    expect(tracker.getHosts("conv-1").size).toBe(0);
  });
});
