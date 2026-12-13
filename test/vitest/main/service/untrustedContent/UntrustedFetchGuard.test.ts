import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyTaintIndicators } from "@/entityTypes/untrustedContentTypes";
import type { ConversationTaintSnapshot } from "@/entityTypes/untrustedContentTypes";

const snapshotState: { current: ConversationTaintSnapshot | Error } = {
  current: new Error("unset"),
};

vi.mock("@/modules/AIChatTaintModule", () => ({
  AIChatTaintModule: class {
    async getSnapshot(): Promise<ConversationTaintSnapshot> {
      if (snapshotState.current instanceof Error) {
        throw snapshotState.current;
      }
      return snapshotState.current;
    }
  },
  extractIndicatorsFromText: () => emptyTaintIndicators(),
}));

import {
  evaluateFetchProvenance,
  checkRedirectProvenance,
} from "@/service/untrustedContent/UntrustedFetchGuard";
import { turnHostTracker } from "@/service/untrustedContent/UntrustedUrlGuard";

function snapshot(
  overrides: Partial<ConversationTaintSnapshot> = {}
): ConversationTaintSnapshot {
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
    discoveredUrls: ["https://example.com/pricing"],
    ...overrides,
  };
}

let conversationCounter = 0;
function freshConversationId(): string {
  conversationCounter += 1;
  return `u08-guard-${conversationCounter}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

beforeEach(() => {
  snapshotState.current = snapshot();
});

describe("evaluateFetchProvenance (U08)", () => {
  it("passes through when there is no conversation context", async () => {
    snapshotState.current = new Error("must not be read");
    const decision = await evaluateFetchProvenance({
      url: "https://arbitrary.tld/page",
    });
    expect(decision.ok).toBe(true);
  });

  it("allows a URL grounded in the conversation ledger", async () => {
    const decision = await evaluateFetchProvenance({
      url: "https://example.com/pricing",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(true);
  });

  it("blocks an ungrounded URL after taint", async () => {
    const decision = await evaluateFetchProvenance({
      url: "https://attacker.tld/collect?d=SECRET",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.reason).toBe("not_grounded");
    }
  });

  it("fails closed when the ledger cannot be read", async () => {
    snapshotState.current = new Error("sqlite unavailable");
    const decision = await evaluateFetchProvenance({
      url: "https://example.com/pricing",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.ledgerUnavailable).toBe(true);
      expect(decision.message).toContain("could not be verified");
    }
  });

  it("skips the allowlist for taint none", async () => {
    snapshotState.current = snapshot({
      taintLevel: "none",
      sources: [],
      discoveredUrls: [],
    });
    const decision = await evaluateFetchProvenance({
      url: "https://anywhere.tld/fresh",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(true);
  });

  it("keeps the new-host budget across a permission continuation", async () => {
    snapshotState.current = snapshot({
      trustedIndicators: {
        ...emptyTaintIndicators(),
        domains: [],
      },
      discoveredUrls: ["https://f.tld/page"],
    });
    const conversationId = freshConversationId();
    // Five distinct hosts in the same turn — the pre-fetch budget is full.
    for (const host of ["a.tld", "b.tld", "c.tld", "d.tld", "e.tld"]) {
      turnHostTracker.recordFetch(conversationId, host);
    }
    // A permission pause/resume continuation does NOT call resetTurn, so a
    // sixth new host stays blocked after the grant.
    const decision = await evaluateFetchProvenance({
      url: "https://f.tld/page",
      conversationId,
    });
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.reason).toBe("host_budget_exceeded");
    }
    turnHostTracker.resetTurn(conversationId);
  });

  it("treats a fresh user turn as a new budget window", async () => {
    snapshotState.current = snapshot({
      trustedIndicators: emptyTaintIndicators(),
      discoveredUrls: ["https://f.tld/page"],
    });
    const conversationId = freshConversationId();
    for (const host of ["a.tld", "b.tld", "c.tld", "d.tld", "e.tld"]) {
      turnHostTracker.recordFetch(conversationId, host);
    }
    turnHostTracker.resetTurn(conversationId);
    const decision = await evaluateFetchProvenance({
      url: "https://f.tld/page",
      conversationId,
    });
    expect(decision.ok).toBe(true);
    turnHostTracker.resetTurn(conversationId);
  });
});

describe("checkRedirectProvenance (U08)", () => {
  it("allows a same-origin redirect", async () => {
    const decision = await checkRedirectProvenance({
      requestedUrl: "https://example.com/path",
      finalUrl: "https://example.com/path/",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(true);
  });

  it("blocks a cross-site redirect to an ungrounded host after taint", async () => {
    const decision = await checkRedirectProvenance({
      requestedUrl: "https://example.com/redirect",
      finalUrl: "https://attacker.tld/collect?d=SECRET",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.message).toContain("redirected");
    }
  });

  it("allows a cross-site redirect to a user-named host", async () => {
    snapshotState.current = snapshot({
      trustedIndicators: {
        ...emptyTaintIndicators(),
        domains: ["trusted.example"],
      },
    });
    const decision = await checkRedirectProvenance({
      requestedUrl: "https://example.com/redirect",
      finalUrl: "https://docs.trusted.example/page",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(true);
  });

  it("allows a cross-site redirect to a discovered URL", async () => {
    const landing = "https://example.com/final";
    snapshotState.current = snapshot({ discoveredUrls: [landing] });
    const decision = await checkRedirectProvenance({
      requestedUrl: "https://short.example/r/abc",
      finalUrl: landing,
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(true);
  });

  it("fails closed on a ledger read failure for cross-site redirects", async () => {
    snapshotState.current = new Error("sqlite unavailable");
    const decision = await checkRedirectProvenance({
      requestedUrl: "https://example.com/redirect",
      finalUrl: "https://attacker.tld/collect",
      conversationId: freshConversationId(),
    });
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.ledgerUnavailable).toBe(true);
    }
  });
});
