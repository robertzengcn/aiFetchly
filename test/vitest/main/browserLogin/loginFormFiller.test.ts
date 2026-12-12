import { describe, expect, it } from "vitest";
import { LoginFormFiller } from "@/childprocess/managed-browser/LoginFormFiller";

/**
 * PRD §6.8 / A-FR-16..21: password-field safety. Layer A hard rules and
 * Layer B read-back/tamper checks, exercised through scripted page doubles.
 */

type PageScript = (script: string, arg?: unknown) => Promise<unknown>;

interface FakeDom {
  protocol: string;
  hostname: string;
  isTopFrame: boolean;
  /** First password field state. */
  passwordType: string;
  passwordDisabled: boolean;
  passwordReadonly: boolean;
  passwordVisible: boolean;
  visiblePasswordCount: number;
  usernameVisible: boolean;
  /** Outcome probe results after submit (R-PROBE-01: form-scoped error). */
  probe: {
    passwordStillVisible: boolean;
    onLoginPath: boolean;
    formErrorText: string;
    url: string;
  };
}

function makePage(
  dom: FakeDom
): import("@/childprocess/managed-browser/LoginFormFiller").LoginFillPageLike & {
  calls: { submitted: boolean; filled: number };
} {
  const calls = { submitted: false, filled: 0 };
  const evaluate: PageScript = async (script, arg) => {
    if ((arg as { probeSiteVerification?: boolean } | undefined)?.probeSiteVerification) {
      return { ok: false, reasonCode: null };
    }
    const source = String(script);
    if (source.includes("passwordStillVisible")) {
      return dom.probe;
    }
    if (source.includes("requestSubmit")) {
      // The main fill script — emulate the in-page rules deterministically.
      if (dom.protocol !== "https:") {
        return { ok: false, reasonCode: "insecure_page" };
      }
      if (dom.passwordType !== "password") {
        return { ok: false, reasonCode: "password_field_unsafe" };
      }
      if (dom.visiblePasswordCount !== 1) {
        return { ok: false, reasonCode: "ambiguous_password_field" };
      }
      if (dom.passwordDisabled || dom.passwordReadonly) {
        return { ok: false, reasonCode: "password_field_unsafe" };
      }
      if (!dom.usernameVisible) {
        return { ok: false, reasonCode: "form_not_found" };
      }
      calls.filled += 1;
      calls.submitted = true;
      return { ok: true, reasonCode: null, stamps: ["user", "pass"] };
    }
    return null;
  };
  return {
    url: () => `${dom.protocol}://${dom.hostname}/login`,
    evaluate,
    calls,
  } as unknown as import("@/childprocess/managed-browser/LoginFormFiller").LoginFillPageLike & {
    calls: { submitted: boolean; filled: number };
  };
}

const TARGET = {
  mode: "login" as const,
  allowedDomainSuffixes: ["example.test"],
  recipeStep: null,
  username: "user@example.test",
  password: "sentinel-password-123",
};

describe("LoginFormFiller Layer A/B (A-FR-16..21)", () => {
  it("refuses HTTP pages before typing anything", async () => {
    const page = makePage({ ...freshDom(), protocol: "http:" });
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(result.outcome).toBe("unknown");
    expect(result.reasonCode).toBe("insecure_page");
    expect(page.calls.filled).toBe(0);
  });

  it("refuses a password input toggled to type=text (show-password)", async () => {
    const page = makePage({ ...freshDom(), passwordType: "text" });
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(result.reasonCode).toBe("password_field_unsafe");
    expect(page.calls.filled).toBe(0);
  });

  it("refuses two visible password inputs in login mode", async () => {
    const page = makePage({ ...freshDom(), visiblePasswordCount: 2 });
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(result.reasonCode).toBe("ambiguous_password_field");
    expect(page.calls.filled).toBe(0);
  });

  it("refuses when no username input shares the form", async () => {
    const page = makePage({ ...freshDom(), usernameVisible: false });
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(result.reasonCode).toBe("form_not_found");
  });

  it("fills once and reports stamps without the password", async () => {
    const dom = freshDom();
    const page = makePage(dom);
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(page.calls.filled).toBe(1);
    expect(result.filledFieldStamps).toEqual(["user", "pass"]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("sentinel-password-123");
  });

  it("classifies a form-scoped error region as wrong_credential", async () => {
    const dom = freshDom();
    dom.probe = {
      passwordStillVisible: true,
      onLoginPath: true,
      formErrorText: "Incorrect password",
      url: "https://example.test/login",
    };
    const page = makePage(dom);
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(result.outcome).toBe("wrong_credential");
    expect(result.reasonCode).toBe("wrong_password");
  });

  it("classifies leaving the form on an auth path as a 2FA challenge", async () => {
    const dom = freshDom();
    dom.probe = {
      passwordStillVisible: false,
      onLoginPath: true,
      formErrorText: "",
      url: "https://example.test/login/verify",
    };
    const page = makePage(dom);
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(result.outcome).toBe("challenge");
    expect(result.reasonCode).toBe("challenge_2fa");
  });

  // R-PROBE-01: the destination page's OWN banners/alerts (beyond the
  // form's container) must never block success — the probe only consults
  // error text while the password field is still visible.
  it("reports success when the password field is gone and the URL left the login path", async () => {
    const dom = freshDom();
    dom.probe = {
      passwordStillVisible: false,
      onLoginPath: false,
      formErrorText: "",
      url: "https://example.test/feed",
    };
    const page = makePage(dom);
    const result = await new LoginFormFiller().fill(page, TARGET);
    expect(result.outcome).toBe("success");
  });
});

function freshDom(): FakeDom {
  return {
    protocol: "https:",
    hostname: "www.example.test",
    isTopFrame: true,
    passwordType: "password",
    passwordDisabled: false,
    passwordReadonly: false,
    passwordVisible: true,
    visiblePasswordCount: 1,
    usernameVisible: true,
    probe: {
      passwordStillVisible: false,
      onLoginPath: false,
      formErrorText: "",
      url: "https://example.test/feed",
    },
  };
}

// ---------------------------------------------------------------------------
// F10: a mid-fill takeover aborts further credential rounds
// ---------------------------------------------------------------------------

describe("F10: takeover aborts a multi-round fill", () => {
  it("stops before the second round when the takeover flag trips", async () => {
    // Round 0 emulates a username-only page; a takeover then trips the
    // abort hook, so the password round must never run.
    let round = 0;
    const filler = new LoginFormFiller();
    const page = {
      url: (): string => "https://www.example.test/login",
      evaluate: async (script: unknown, arg?: unknown): Promise<unknown> => {
        void script;
        if ((arg as { probeSiteVerification?: boolean } | undefined)?.probeSiteVerification) {
          return { ok: false, reasonCode: null };
        }
        round += 1;
        if (round === 1) {
          return { ok: true, reasonCode: null, stamps: ["user"], usernameOnlySubmitted: true };
        }
        return {
          ok: true,
          reasonCode: null,
          stamps: ["user", "pass"],
        };
      },
    };
    const result = await filler.fill(page as Parameters<LoginFormFiller["fill"]>[0], {
      mode: "login",
      allowedDomainSuffixes: ["example.test"],
      recipeStep: null,
      username: "user@example.test",
      password: "sentinel-password-123",
      shouldAbort: () => round >= 1,
    });
    expect(result.outcome).toBe("unknown");
    expect(result.reasonCode).toBe("fill_aborted_user_control");
    expect(result.filledFieldStamps).toEqual([]);
    // Only the first (username-only) round ever executed.
    expect(round).toBe(1);
  });

  it("runs all rounds when no takeover happens", async () => {
    let round = 0;
    const filler = new LoginFormFiller();
    const page = {
      url: (): string => "https://www.example.test/login",
      evaluate: async (script: unknown, arg?: unknown): Promise<unknown> => {
        void script;
        if ((arg as { probeSiteVerification?: boolean } | undefined)?.probeSiteVerification) {
          return { ok: false, reasonCode: null };
        }
        round += 1;
        if (round === 1) {
          return { ok: true, reasonCode: null, stamps: ["user"], usernameOnlySubmitted: true };
        }
        return {
          ok: true,
          reasonCode: null,
          stamps: ["user", "pass"],
        };
      },
    };
    const result = await filler.fill(page as Parameters<LoginFormFiller["fill"]>[0], {
      mode: "login",
      allowedDomainSuffixes: ["example.test"],
      recipeStep: null,
      username: "user@example.test",
      password: "sentinel-password-123",
      shouldAbort: () => false,
    });
    // Outcome detection probes after the fill; the probe double returns
    // null which keeps the outcome unknown — that is fine here: the
    // assertion is that BOTH rounds ran.
    expect(round).toBeGreaterThanOrEqual(2);
    void result;
  });
});
