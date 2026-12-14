import { describe, expect, it } from "vitest";

import {
  BrowserActionRiskClassifier,
} from "@/service/BrowserActionRiskClassifier";

/**
 * Deterministic risk classification (design §15.4, §17): read/reversible
 * stay session-level; consequential writes ALWAYS require approval;
 * credential/security flows ALWAYS hand off; model assertions can only
 * RAISE a classification, never lower it.
 */

const classifier = new BrowserActionRiskClassifier();

function classify(
  context: Parameters<BrowserActionRiskClassifier["classify"]>[0]
): ReturnType<BrowserActionRiskClassifier["classify"]> {
  return classifier.classify(context);
}

describe("BrowserActionRiskClassifier matrix", () => {
  it("classifies reads as auto", () => {
    // P0-4: press_key moved OUT of reads — Enter submits forms, so it
    // is consequential (approved via the focused-element check).
    for (const actionType of [
      "observe",
      "extract",
      "screenshot",
      "wait_for",
      "scroll",
      "get_status",
    ]) {
      const result = classify({ actionType });
      expect(result.riskClass, actionType).toBe("read");
      expect(result.requiresApproval).toBe(false);
      expect(result.routing).toBe("auto");
    }
  });

  it("allows navigating to plain sign-in/signup pages for automated browser_sign_in while keeping security challenge URLs as handoff", () => {
    expect(classify({ actionType: "navigate", url: "https://www.youtube.com/watch?v=1" }).routing).toBe("auto");
    expect(
      classify({ actionType: "navigate", url: "https://accounts.google.com/login" }).routing
    ).toBe("auto");
    expect(
      classify({ actionType: "navigate", url: "https://x.com/signin" }).routing
    ).toBe("auto");
    expect(
      classify({ actionType: "navigate", url: "https://example.com/log-in" }).routing
    ).toBe("auto");
    expect(
      classify({ actionType: "navigate", url: "https://x.com/settings/password" })
    ).toMatchObject({
      riskClass: "credential_or_security",
      routing: "handoff",
      requiresApproval: true,
    });
    expect(
      classify({ actionType: "navigate", url: "https://example.com/2fa" }).routing
    ).toBe("handoff");
    expect(
      classify({ actionType: "navigate", url: "https://example.com/recover" }).routing
    ).toBe("handoff");
    expect(
      classify({ actionType: "navigate", url: "https://dev.to/signup" }).routing
    ).toBe("auto");
    expect(
      classify({
        actionType: "navigate",
        url: "https://accounts.google.com/signup",
      }).routing
    ).toBe("auto");
    expect(
      classify({
        actionType: "navigate",
        url: "https://example.com/users/sign-up",
      }).routing
    ).toBe("auto");
    expect(
      classify({
        actionType: "navigate",
        url: "https://example.com/signup/reset-password",
      }).routing
    ).toBe("handoff");
  });

  it("classifies ordinary form interactions as reversible writes (session-level)", () => {
    expect(
      classify({ actionType: "fill", targetName: "Search", targetRole: "textbox" })
    ).toMatchObject({ riskClass: "reversible_write", routing: "auto" });
    expect(
      classify({ actionType: "click", targetName: "Next", targetRole: "button" })
    ).toMatchObject({ riskClass: "reversible_write", routing: "auto" });
    expect(
      classify({ actionType: "select", targetName: "Language", targetRole: "combobox" })
        .routing
    ).toBe("auto");
  });

  it("uses the URL route and parameter names to identify credential navigation", (): void => {
    expect(classify({
      actionType: "navigate",
      url: "https://links.example.test/ls/click?upn=fixture2FAvalue",
    }).routing).toBe("auto");
    expect(classify({
      actionType: "navigate",
      url: "https://example.test/continue?otp=fixture",
    }).routing).toBe("handoff");
    expect(classify({
      actionType: "navigate",
      url: "https://example.test/signup?next=%2Fsettings%2Freset-password",
    }).routing).toBe("handoff");
  });

  it("classifies credential fields as handoff regardless of phrasing", () => {
    expect(
      classify({ actionType: "fill", targetName: "Password", targetRole: "textbox" })
    ).toMatchObject({ riskClass: "credential_or_security", routing: "handoff" });
    expect(
      classify({ actionType: "fill", targetName: "Comment", targetRole: "password" })
        .routing
    ).toBe("handoff");
    expect(
      classify({ actionType: "fill", targetName: "One-time code", targetRole: "textbox" })
        .routing
    ).toBe("handoff");
  });

  it("classifies consequential descriptors as always-approve", () => {
    for (const name of [
      "Publish video",
      "Send message",
      "Delete comment",
      "Follow user",
      "Upload file",
      "Submit order",
      "Post reply",
      "Subscribe",
    ]) {
      expect(classify({ actionType: "click", targetName: name }), name).toMatchObject(
        {
          riskClass: "consequential_write",
          routing: "approval",
          requiresApproval: true,
        }
      );
    }
    expect(
      classify({ actionType: "fill", targetName: "Post title" }).routing
    ).toBe("approval");
  });

  it("classifies cache clears as local data deletion (approval)", () => {
    expect(classify({ actionType: "clear_cache" })).toMatchObject({
      riskClass: "local_data_delete",
      routing: "approval",
      requiresApproval: true,
    });
  });

  it("model assertions can RAISE but never LOWER the class", () => {
    // Raise: model says a plain click is consequential — honored.
    expect(
      classify({
        actionType: "click",
        targetName: "Next",
        modelAssertedRiskClass: "consequential_write",
      })
    ).toMatchObject({ riskClass: "consequential_write", routing: "approval" });

    // Lower attempt: model says Publish is just reversible — REFUSED.
    expect(
      classify({
        actionType: "click",
        targetName: "Publish video",
        modelAssertedRiskClass: "reversible_write",
      })
    ).toMatchObject({ riskClass: "consequential_write", routing: "approval" });

    // Lower attempt on a credential challenge URL — REFUSED.
    expect(
      classify({
        actionType: "navigate",
        url: "https://x.com/settings/password",
        modelAssertedRiskClass: "read",
      })
    ).toMatchObject({ riskClass: "credential_or_security", routing: "handoff" });
  });

  it("never assigns privileged_script on its own but honors a model raise to it", () => {
    expect(classify({ actionType: "click", targetName: "Anything" }).riskClass).not.toBe(
      "privileged_script"
    );
    expect(
      classify({
        actionType: "click",
        targetName: "Anything",
        modelAssertedRiskClass: "privileged_script",
      }).riskClass
    ).toBe("privileged_script");
  });
});

describe("classifyProgram", () => {
  it("aggregates to the most severe step", () => {
    const result = classifier.classifyProgram([
      { type: "navigate", url: "https://www.youtube.com/upload" },
      { type: "fill", targetName: "Title" },
      { type: "click", targetName: "Publish" },
    ]);
    expect(result).toMatchObject({
      riskClass: "consequential_write",
      routing: "approval",
      requiresApproval: true,
    });
  });

  it("stays session-level for an ordinary program", () => {
    const result = classifier.classifyProgram([
      { type: "navigate", url: "https://www.youtube.com/results?search_query=cats" },
      { type: "extract" },
      { type: "scroll" },
    ]);
    expect(result.routing).toBe("auto");
    expect(result.requiresApproval).toBe(false);
  });

  it("a credential step anywhere forces the whole program to handoff", () => {
    const result = classifier.classifyProgram([
      { type: "navigate", url: "https://www.youtube.com/feed" },
      { type: "fill", targetName: "Password" },
    ]);
    expect(result.routing).toBe("handoff");
    expect(result.riskClass).toBe("credential_or_security");
  });
});

// ---------------------------------------------------------------------------
// TODO-MSB-012: adapter-owned effect descriptors
// ---------------------------------------------------------------------------

describe("TODO-MSB-012 adapter effect descriptors", () => {
  const withEffects = new BrowserActionRiskClassifier([
    {
      effectId: "custom.do_thing",
      targetNameMarkers: ["frobnicate"],
      maxPerSession: 2,
      previewKey: "managedBrowser.effects.custom",
    },
  ]);

  it("an adapter marker match is consequential even without generic heuristics", () => {
    // "Frobnicate" matches no consequential word in the generic pattern —
    // only the injected adapter descriptor catches it.
    const result = withEffects.classify({
      actionType: "click",
      targetName: "Frobnicate the widget",
    });
    expect(result).toMatchObject({
      riskClass: "consequential_write",
      routing: "approval",
      reasonCode: "adapter_effect",
    });
  });

  it("default pilot set classifies YouTube effects", () => {
    for (const name of [
      "Publish video",
      "Upload file",
      "Comment",
      "Reply",
      "Delete comment",
      "Subscribe to channel",
    ]) {
      expect(
        classifier.classify({ actionType: "click", targetName: name }),
        name
      ).toMatchObject({ riskClass: "consequential_write" });
    }
  });

  it("matchAdapterEffect returns the effect identity for approval previews", () => {
    expect(classifier.matchAdapterEffect("Publish video")).toEqual({
      effectId: "youtube.publish_video",
      previewKey: "managedBrowser.effects.publish_video",
    });
    expect(classifier.matchAdapterEffect("Play next video")).toBeNull();
  });
});
