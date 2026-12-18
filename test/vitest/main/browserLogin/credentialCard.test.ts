import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  getCredentialCardWaitRegistry,
  getAccountPickerWaitRegistry,
  getSiteConfirmWaitRegistry,
  hasPendingBrowserUserCard,
  BrowserCredentialLoginService,
} from "@/service/browserLogin/BrowserCredentialLoginService";
import { displayConversationOf } from "@/service/browserLogin/BrowserCredentialLoginService";

/**
 * PRD A-FR-05/06: the credential card wait registry (single-use,
 * conversation-bound) and the sign-in service's no-account card path
 * (A-AC-05: the submitted password reaches only encrypted storage).
 */

const fillLoginFormMock = vi.fn().mockResolvedValue({
  outcome: "success",
  reasonCode: null,
  filledFieldStamps: ["user", "pass"],
});

// R-CAPTCHA-01: the handoff call must be observable from the service test.
const requestHandoffMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({})
);

const observation = {
  observationId: "obs-live",
  pageRevision: 1,
  url: "https://www.example.test/login",
  origin: "https://www.example.test",
  title: "Example",
  state: "ready",
  elements: [],
  visibleText: "",
  notices: [{ code: "sensitive_field_visible" }],
  truncated: false,
};
const observeMock = vi.fn().mockResolvedValue(observation);

vi.mock("@/modules/ManagedBrowserModule", () => ({
  getDefaultManagedBrowserModule: () => ({
    observe: (...args: unknown[]): ReturnType<typeof observeMock> =>
      observeMock(...args),
    getStatus: () => ({
      sessionId: "mb_signin0001",
      accountId: 0,
      platformId: 2,
      state: "ready",
      currentOrigin: "https://www.example.test/login",
      ownerConversationId: "conv-1",
    }),
    fillLoginForm: (
      ...args: unknown[]
    ): ReturnType<typeof fillLoginFormMock> => fillLoginFormMock(...args),
    requestHandoff: requestHandoffMock,
    bindAccountToSession: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@/modules/BrowserSiteModule", () => ({
  getDefaultBrowserSiteModule: () => ({
    matchByUrl: () => ({
      siteId: 42,
      name: "Example",
      registrableDomain: "example.test",
      allowedDomainSuffixes: ["example.test"],
      requiredDomainSuffixes: [],
      loginUrl: "https://www.example.test/login",
      verificationUrl: null,
      loginRecipe: null,
      source: "ai",
      status: "unverified",
    }),
    markVerified: vi.fn().mockResolvedValue(true),
  }),
}));

vi.mock("@/modules/socialAccountModule", () => {
  return {
    SocialAccountModule: class {
      async getAccountsForSite() {
        return fakeAccounts;
      }
      async isSignInCoolingDown(accountId?: number) {
        return fakeCoolingDown(accountId);
      }
      async getCredentialForLogin() {
        return fakeCredential;
      }
      async saveSubmittedCredential(input: { username: string; password: string }) {
        savedCredentials.push(input);
        return 777;
      }
      async recordLoginFailure() {
        failures.push("recorded");
      }
      async recordLoginFailureClear() {
        /* no-op */
      }
    },
  };
});

const savedCredentials: Array<{ username: string; password: string }> = [];
const failures: string[] = [];
// F12: per-test fixture state read lazily by the mocked module class.
const fakeAccounts: Array<{ id: number; user: string }> = [];
let fakeCredential: unknown = {
  ok: false as const,
  reason: "credential_unavailable" as const,
};
let fakeCoolingDown: (accountId?: number) => boolean | Promise<boolean> = () => false;

describe("credential card wait registry (A-FR-05/06)", () => {
  it("creates a request bound to the conversation and consumes it once", async () => {
    const reg = getCredentialCardWaitRegistry();
    const { request, promise } = reg.create({
      conversationId: "conv-1",
      sessionId: "mb_signin0001",
      siteId: 42,
      siteDomain: "example.test",
      mode: "login",
      prefillUsername: "user@example.test",
    });
    expect(request.prefillUsername).toBe("user@example.test");
    expect(request.siteDomain).toBe("example.test");
    const pending = reg.listForConversation("conv-1");
    expect(pending).toHaveLength(1);

    const submit = reg.consume({ requestId: request.requestId, conversationId: "conv-1" });
    expect(submit).not.toBeNull();
    submit!.resolve({ username: "u", email: "", password: "p", save: true, cancelled: false });
    await expect(promise).resolves.toEqual({
      username: "u",
      email: "",
      password: "p",
      save: true,
      cancelled: false,
    });

    // Single use: the same request id no longer resolves.
    expect(
      reg.consume({ requestId: request.requestId, conversationId: "conv-1" })
    ).toBeNull();
  });

  it("rejects a submission from a different conversation", () => {
    const reg = getCredentialCardWaitRegistry();
    const { request } = reg.create({
      conversationId: "conv-2",
      sessionId: "mb_signin0001",
      siteId: 42,
      siteDomain: "example.test",
      mode: "login",
      prefillUsername: null,
    });
    expect(
      reg.consume({ requestId: request.requestId, conversationId: "conv-OTHER" })
    ).toBeNull();
  });
});

describe("BrowserCredentialLoginService B01 root-routed cards", () => {
  it("publishes the credential card on the ROOT conversation and binds the submit to it (B01/M-FR-08)", async () => {
    const reg = getCredentialCardWaitRegistry();
    // Simulate the service's publish path with BOTH ids present: the
    // hidden child conversation and the display root.
    const input = {
      sessionId: "mb_b01root00001",
      conversationId: "agent-hidden-child",
      rootConversationId: "conv-root",
      siteId: 1,
      siteDomain: "example.test",
      mode: "login" as const,
      prefillUsername: null,
    };
    const { request } = reg.create({
      // The service publishes on the DISPLAY conversation.
      conversationId: displayConversationOf(input),
      sessionId: input.sessionId,
      siteId: input.siteId,
      siteDomain: input.siteDomain,
      mode: input.mode,
      prefillUsername: input.prefillUsername,
    });
    // The card is listed under the ROOT — the conversation the parent
    // chat renders.
    expect(reg.listForConversation("conv-root")).toHaveLength(1);
    expect(reg.listForConversation("agent-hidden-child")).toHaveLength(0);
    // The submit channel is bound to the SAME (root) id: a submit from
    // the root resolves; a submit from the hidden child is refused.
    const resolved = reg.consume({
      requestId: request.requestId,
      conversationId: "conv-root",
    });
    expect(resolved).not.toBeNull();
    expect(
      reg.consume({
        requestId: request.requestId,
        conversationId: "conv-root",
      })
    ).toBeNull();
  });
});

describe("BrowserCredentialLoginService no-account path (A-AC-05)", () => {
  it("waits for the card, saves through the encrypted path, and signs in", async () => {
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-card",
      intent: "login",
    });
    // Let the service reach the card wait, then submit through the registry.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-card");
    expect(pending).toHaveLength(1);
    const consumed = reg.consume({
      requestId: pending[0]!.requestId,
      conversationId: "conv-card",
    });
    consumed!.resolve({
      username: "newuser@example.test",
      email: "newuser@example.test",
      password: "sentinel-card-password",
      save: true,
      cancelled: false,
    });
    const result = await pendingPromise;
    expect(result.status).toBe("signed_in");
    expect(result.username).toBe("newuser@example.test");
    // A-AC-05: the password reached the (mocked) encrypted storage path and
    // appears nowhere in the result object.
    expect(savedCredentials).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("sentinel-card-password");
  });

  it("surfaces a cancelled card as handoff_required", async () => {
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-cancel",
      intent: "login",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-cancel");
    const consumed = reg.consume({
      requestId: pending[0]!.requestId,
      conversationId: "conv-cancel",
    });
    consumed!.resolve({ username: "", email: "", password: "", save: false, cancelled: true });
    const result = await pendingPromise;
    expect(result.status).toBe("handoff_required");
    expect(result.reasonCode).toBe("user_cancelled");
    expect(failures).toHaveLength(0);
  });

  it("does not ask for a password when the live page is already signed in", async () => {
    const reg = getCredentialCardWaitRegistry();
    requestHandoffMock.mockClear();
    observeMock.mockResolvedValueOnce({
      ...observation,
      url: "https://www.example.test/feed",
      notices: [{ code: "untrusted_content" }],
    });
    const service = new BrowserCredentialLoginService();
    const result = await service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-already",
      intent: "login",
    });
    expect(result).toMatchObject({
      status: "already_signed_in",
      reasonCode: "already_signed_in",
    });
    expect(reg.listForConversation("conv-already")).toHaveLength(0);
    expect(requestHandoffMock).not.toHaveBeenCalled();
  });
});

describe("account creation card", () => {
  beforeEach(() => {
    fakeAccounts.length = 0;
  });

  it("returns form_not_found before asking for credentials on a signup entry page", async (): Promise<void> => {
    const conversationId = "conv-signup-entry";
    const registry = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const cardPosted = new Promise<"card_posted">((resolve) => {
      registry.setSink(() => resolve("card_posted"));
    });
    observeMock.mockResolvedValueOnce({
      ...observation,
      url: "https://www.example.test/enter",
      notices: [{ code: "untrusted_content" }],
    });

    const controller = new AbortController();
    const signIn = service.signIn({
      sessionId: "mb_signupentry",
      conversationId,
      intent: "register",
      signal: controller.signal,
    });
    try {
      expect(await Promise.race([signIn, cardPosted])).toMatchObject({
        status: "failed",
        reasonCode: "form_not_found",
      });
    } finally {
      controller.abort();
      await signIn;
      registry.setSink(() => undefined);
    }
  });

  it("asks for email and password on a register card, then fills the signup form", async (): Promise<void> => {
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-register",
      intent: "register",
      usernameHint: "david@aiagentlnc.com",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-register");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.mode).toBe("register");
    expect(pending[0]!.prefillUsername).toBe("david@aiagentlnc.com");
    const consumed = reg.consume({
      requestId: pending[0]!.requestId,
      conversationId: "conv-register",
    });
    consumed!.resolve({
      username: "david@aiagentlnc.com",
      email: "david@aiagentlnc.com",
      password: "sentinel-register-password",
      save: true,
      cancelled: false,
    });
    const result = await pendingPromise;
    expect(result.status).toBe("signed_in");
    expect(result.reasonCode).toBe("account_created");
    expect(result.username).toBe("david@aiagentlnc.com");
    expect(JSON.stringify(result)).not.toContain("sentinel-register-password");
    expect(fillLoginFormMock).toHaveBeenCalledWith(
      "mb_signin0001",
      expect.objectContaining({
        mode: "register",
        username: "david@aiagentlnc.com",
      })
    );
  });

  it("shows the create-account card even when a saved login with password exists", async (): Promise<void> => {
    fakeAccounts.push(
      { id: 101, user: "saved@example.test" },
      { id: 102, user: "second@example.test" }
    );
    fakeCredential = {
      ok: true,
      username: "saved@example.test",
      password: "saved-password",
    };
    const reg = getCredentialCardWaitRegistry();
    const pickerReg = getAccountPickerWaitRegistry();
    const pickerSeen: unknown[] = [];
    pickerReg.setSink((req) => pickerSeen.push(req));
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-register-saved",
      intent: "register",
    });
    await vi.waitFor(() =>
      expect(reg.listForConversation("conv-register-saved")).toHaveLength(1)
    );
    expect(pickerSeen).toHaveLength(0);
    const pending = reg.listForConversation("conv-register-saved");
    expect(pending[0]!.mode).toBe("register");
    const consumed = reg.consume({
      requestId: pending[0]!.requestId,
      conversationId: "conv-register-saved",
    });
    consumed!.resolve({
      username: "",
      email: "",
      password: "",
      save: false,
      cancelled: true,
    });
    const result = await pendingPromise;
    expect(result.status).toBe("handoff_required");
    expect(result.reasonCode).toBe("user_cancelled");
  });

  it("shows the Secure credentials store card with reason in update mode even when saved accounts exist", async (): Promise<void> => {
    fakeAccounts.push({ id: 101, user: "bad@example.test" });
    savedCredentials.length = 0;
    fillLoginFormMock.mockClear();
    const reg = getCredentialCardWaitRegistry();
    const pickerReg = getAccountPickerWaitRegistry();
    const pickerSeen: unknown[] = [];
    pickerReg.setSink((req) => pickerSeen.push(req));
    const reason =
      "Email addresses are not valid usernames. Usernames can only contain letters, digits, dashes and underscores.";
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-update-cred",
      intent: "update",
      reason,
    });
    await vi.waitFor(() =>
      expect(reg.listForConversation("conv-update-cred")).toHaveLength(1)
    );
    expect(pickerSeen).toHaveLength(0);
    const pending = reg.listForConversation("conv-update-cred")[0]!;
    expect(pending.mode).toBe("update");
    expect(pending.reason).toBe(reason);
    reg
      .consume({ requestId: pending.requestId, conversationId: "conv-update-cred" })!
      .resolve({
        username: "valid_user_12",
        email: "bad@example.test",
        password: "sentinel-updated-pw",
        save: true,
        cancelled: false,
      });
    const result = await pendingPromise;
    expect(result.status).toBe("signed_in");
    expect(savedCredentials.map((c) => c.username)).toContain("valid_user_12");
    expect(fillLoginFormMock).toHaveBeenCalledWith(
      "mb_signin0001",
      expect.objectContaining({
        mode: "register",
        username: "valid_user_12",
        email: "bad@example.test",
      })
    );
  });

  it("sends the card's companion email to the fill (R-REG-01)", async (): Promise<void> => {
    fillLoginFormMock.mockClear();
    savedCredentials.length = 0;
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-register-email",
      intent: "register",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-register-email");
    expect(pending).toHaveLength(1);
    getCredentialCardWaitRegistry()
      .consume({
        requestId: pending[0]!.requestId,
        conversationId: "conv-register-email",
      })!
      .resolve({
        username: "aifetchly",
        email: "david@aiagentlnc.com",
        password: "sentinel-email-password",
        save: false,
        cancelled: false,
      });
    const result = await pendingPromise;
    expect(result.status).toBe("signed_in");
    // R-REG-01: the email value reaches the WORKER fill request so the
    // page function can place it in its own field — the username alone
    // corrupts email-only fields (autocomplete="email" outranks a bare
    // Username input, so the username used to land in the email box).
    expect(fillLoginFormMock).toHaveBeenCalledWith(
      "mb_signin0001",
      expect.objectContaining({
        mode: "register",
        username: "aifetchly",
        email: "david@aiagentlnc.com",
      })
    );
    expect(savedCredentials).toHaveLength(0);
  });

  it.each(["confirmed", "inconclusive"] as const)(
    "only opens the CAPTCHA dialog for a confirmed form challenge (%s)", async (verdict): Promise<void> => {
    fillLoginFormMock.mockClear();
    fillLoginFormMock.mockResolvedValueOnce({
      outcome: "unknown",
      reasonCode: "captcha_in_form",
      filledFieldStamps: ["username", "password"],
      recipe: null,
    });
    savedCredentials.length = 0;
    failures.length = 0;
    requestHandoffMock.mockClear();
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService({
      verifyVisualChallenge: async (): Promise<{ verdict: typeof verdict }> => ({ verdict }),
    });
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-captcha",
      intent: "login",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-captcha");
    getCredentialCardWaitRegistry()
      .consume({
        requestId: pending[0]!.requestId,
        conversationId: "conv-captcha",
      })!
      .resolve({
        username: "human@example.test",
        email: "",
        password: "sentinel-captcha-password",
        save: false,
        cancelled: false,
      });
    const result = await pendingPromise;
    // The widget blocks submission, so the credential has yet to be verified.
    if (verdict === "inconclusive") {
      expect(result).toMatchObject({ status: "failed", reasonCode: "verification_unconfirmed" });
      expect(requestHandoffMock).not.toHaveBeenCalled();
      expect(fillLoginFormMock).toHaveBeenCalledTimes(1);
      expect(failures).toHaveLength(0);
      return;
    }
    expect(result.status).toBe("handoff_required");
    expect(result.reasonCode).toBe("captcha_in_form");
    expect(requestHandoffMock).toHaveBeenCalledWith(
      "mb_signin0001",
      "captcha_sensitive_flow"
    );
    expect(failures).toHaveLength(0);
  });
});

describe("F12 attempt reservation, stop-vs-cancel, refusal reasons", () => {
  beforeEach(() => {
    fakeAccounts.length = 0;
    fakeCredential = { ok: false as const, reason: "credential_unavailable" as const };
    fakeCoolingDown = () => false;
  });

  it("reuses the email saved alongside a newly registered account for normal sign-in", async (): Promise<void> => {
    fakeAccounts.push({ id: 101, user: "fixture-user" });
    fakeCredential = {
      ok: true,
      username: "fixture-user",
      email: "fixture@example.test",
      password: "fixture-password",
    };
    fillLoginFormMock.mockClear();
    requestHandoffMock.mockClear();
    const service = new BrowserCredentialLoginService();
    const result = await service.signIn({
      sessionId: "mb_post_register",
      conversationId: "conv-post-register",
      intent: "login",
      accountId: 101,
    });

    expect(result).toMatchObject({ status: "signed_in", accountId: 101 });
    expect(fillLoginFormMock).toHaveBeenCalledExactlyOnceWith(
      "mb_post_register",
      expect.objectContaining({ mode: "login", email: "fixture@example.test" })
    );
    expect(requestHandoffMock).not.toHaveBeenCalled();
  });

  it("reserves the account BEFORE the awaited cooldown check (no TOCTOU)", async () => {
    fakeAccounts.push({ id: 101, user: "user@example.test" });
    fakeCredential = {
      ok: true as const,
      username: "user@example.test",
      password: "sentinel-f12-password",
    };
    // The cooldown check awaits — a concurrent caller must already see the
    // reservation.
    let coolingChecks = 0;
    fakeCoolingDown = () => {
      coolingChecks++;
      // An awaited (non-settled) cooldown check: the first attempt parks
      // here, so the reservation is genuinely held when the second
      // concurrent call arrives.
      return new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(false), 150)
      );
    };
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const first = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-race",
      intent: "login",
      accountId: 101,
    });
    // Give the first attempt time to reserve and reach the cooldown await —
    // poll (bounded) instead of a fixed sleep so CI load cannot flake it.
    for (
      let waited = 0;
      coolingChecks === 0 && waited < 5_000;
      waited += 25
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(coolingChecks).toBeGreaterThan(0);
    // The second concurrent attempt hits the SYNCHRONOUS reservation.
    const second = await service.signIn({
      sessionId: "mb_signin0002",
      conversationId: "conv-race-2",
      intent: "login",
      accountId: 101,
    });
    expect(second.status).toBe("failed");
    expect(second.reasonCode).toBe("cooldown");
    // Let the first attempt finish (username-only card would block; the
    // credential is complete so it fills directly).
    const firstResult = await first;
    expect(firstResult.status).toBe("signed_in");
    void reg;
  });

  it("a domain refusal is a failed sign-in — never a password card", async () => {
    fakeAccounts.push({ id: 101, user: "user@example.test" });
    fakeCredential = { ok: false as const, reason: "domain_mismatch" as const };
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const result = await service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-domain",
      intent: "login",
      accountId: 101,
    });
    expect(result.status).toBe("failed");
    expect(result.reasonCode).toBe("domain_mismatch");
    // No card was posted for the session.
    expect(reg.listForConversation("conv-domain")).toHaveLength(0);
  });

  it("a STOP during the card wait terminates without opening a handoff", async () => {
    requestHandoffMock.mockClear();
    const reg = getCredentialCardWaitRegistry();
    const service = new BrowserCredentialLoginService();
    const controller = new AbortController();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-stop",
      intent: "login",
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-stop");
    expect(pending).toHaveLength(1);
    controller.abort(); // Stop resolves the card wait as cancelled
    const result = await pendingPromise;
    expect(result.status).toBe("failed");
    expect(result.reasonCode).toBe("cancelled");
    // A Stop never opens the handoff dialog.
    expect(requestHandoffMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B02: the account-picker wait registry and the blocking multi-account path.
// ---------------------------------------------------------------------------

describe("account picker wait registry (B02/A-FR-03)", () => {
  it("creates a picker bound to the conversation and resolves the choice once", async () => {
    const reg = getAccountPickerWaitRegistry();
    const seen: Array<{
      requestId: string;
      conversationId: string;
      candidates: unknown;
    }> = [];
    reg.setSink((request) => seen.push(request));
    const { request, promise } = reg.create({
      conversationId: "conv-pick",
      sessionId: "mb_signin0001",
      siteDomain: "example.test",
      candidates: [
        { id: 1, user: "alice", name: "alice" },
        { id: 2, user: "bob", name: "bob" },
      ],
    });
    // The sink received the request WITH its owner conversation (B01 parity).
    expect(seen).toHaveLength(1);
    expect(seen[0]!.conversationId).toBe("conv-pick");
    expect(seen[0]!.candidates).toHaveLength(2);
    const consume = reg.consume({
      requestId: request.requestId,
      conversationId: "conv-pick",
    });
    expect(consume).not.toBeNull();
    consume!.resolve({ accountId: 2, cancelled: false });
    await expect(promise).resolves.toEqual({ accountId: 2, cancelled: false });
    // Single use.
    expect(
      reg.consume({ requestId: request.requestId, conversationId: "conv-pick" })
    ).toBeNull();
  });

  it("rejects a pick from a different conversation", () => {
    const reg = getAccountPickerWaitRegistry();
    const { request } = reg.create({
      conversationId: "conv-pick-2",
      sessionId: "mb_signin0001",
      siteDomain: "example.test",
      candidates: [{ id: 1, user: "alice", name: "alice" }],
    });
    expect(
      reg.consume({ requestId: request.requestId, conversationId: "conv-OTHER" })
    ).toBeNull();
  });
});

describe("BrowserCredentialLoginService multi-account picker path (B02)", () => {
  beforeEach(() => {
    fakeAccounts.length = 0;
    fakeCredential = { ok: false as const, reason: "credential_unavailable" as const };
    fakeCoolingDown = () => false;
  });

  it("blocks inside signIn until the user picks, then signs in with that account", async () => {
    fakeAccounts.push(
      { id: 201, user: "alice@example.test" },
      { id: 202, user: "bob@example.test" }
    );
    fakeCredential = {
      ok: true as const,
      username: "bob@example.test",
      password: "sentinel-picker-password",
    };
    const reg = getAccountPickerWaitRegistry();
    const seen: Array<{ requestId: string; conversationId: string; candidates: unknown }> = [];
    reg.setSink((request) => seen.push(request));
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-picker",
      intent: "login",
    });
    // The picker card is posted while the job waits INSIDE signIn.
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]!.conversationId).toBe("conv-picker");
    expect(seen[0]!.candidates).toHaveLength(2);
    const consume = reg.consume({
      requestId: seen[0]!.requestId,
      conversationId: "conv-picker",
    });
    expect(consume).not.toBeNull();
    consume!.resolve({ accountId: 202, cancelled: false });
    const result = await pendingPromise;
    expect(result.status).toBe("signed_in");
    expect(result.accountId).toBe(202);
    expect(result.username).toBe("bob@example.test");
    // The password never appears in the tool result.
    expect(JSON.stringify(result)).not.toContain("sentinel-picker-password");
  });

  it("uses the only eligible account without a picker or manual takeover", async (): Promise<void> => {
    fakeAccounts.push({ id: 205, user: "solo@example.test" });
    fakeCredential = {
      ok: true,
      username: "solo@example.test",
      password: "sentinel-solo-password",
    };
    const picker = getAccountPickerWaitRegistry();
    const offered = vi.fn();
    picker.setSink((request): void => {
      offered();
      picker.consume(request)?.resolve({ accountId: null, cancelled: true });
    });
    requestHandoffMock.mockClear();
    const result = await new BrowserCredentialLoginService().signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-picker-single",
      intent: "login",
    });
    expect(result).toMatchObject({ status: "signed_in", accountId: 205 });
    expect(offered).not.toHaveBeenCalled();
    expect(requestHandoffMock).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("sentinel-solo-password");
  });

  it("asks before using a sole account that conflicts with the requested username", async (): Promise<void> => {
    fakeAccounts.push({ id: 205, user: "solo@example.test" });
    const picker = getAccountPickerWaitRegistry();
    picker.setSink((request): void => {
      picker.consume(request)?.resolve({ accountId: null, cancelled: true });
    });
    const result = await new BrowserCredentialLoginService().signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-picker-conflict",
      usernameHint: "other@example.test",
      intent: "login",
    });
    expect(result.reasonCode).toBe("user_cancelled");
  });

  it.each(["confirmed", "not_present"] as const)(
    "checks inferred post-submit 2FA without submitting twice (%s)", async (verdict): Promise<void> => {
      fakeAccounts.push({ id: 205, user: "solo@example.test" });
      fakeCredential = { ok: true, username: "solo@example.test", password: "test-value" };
      fillLoginFormMock.mockClear().mockResolvedValueOnce({
        outcome: "challenge", reasonCode: "challenge_2fa", filledFieldStamps: ["password"], recipe: null,
      });
      requestHandoffMock.mockClear();
      const service = new BrowserCredentialLoginService({
        verifyVisualChallenge: async (): Promise<{ verdict: typeof verdict }> => ({ verdict }),
      });
      const result = await service.signIn({
        sessionId: "mb_signin0001", conversationId: "conv-2fa", intent: "login",
      });
      expect(fillLoginFormMock).toHaveBeenCalledTimes(1);
      if (verdict === "confirmed") {
        expect(requestHandoffMock).toHaveBeenCalledWith("mb_signin0001", "mfa_prompt");
      } else {
        expect(result).toMatchObject({ status: "failed", reasonCode: "login_outcome_unconfirmed" });
        expect(requestHandoffMock).not.toHaveBeenCalled();
      }
    }
  );

  it("does not silently use a saved password on a registration page", async (): Promise<void> => {
    fakeAccounts.push({ id: 205, user: "solo@example.test" });
    fakeCredential = { ok: true, username: "solo@example.test", password: "test-value" };
    observeMock.mockResolvedValueOnce({ ...observation, url: "https://www.example.test/signup" });
    fillLoginFormMock.mockClear();
    const result = await new BrowserCredentialLoginService().signIn({
      sessionId: "mb_signin0001", conversationId: "conv-signup", intent: "login",
    });
    expect(result).toMatchObject({ status: "failed", reasonCode: "form_not_found" });
    expect(fillLoginFormMock).not.toHaveBeenCalled();
  });

  it("never interprets a failed observation as proof of authentication", async (): Promise<void> => {
    observeMock.mockRejectedValueOnce(new Error("observation_timeout"));
    const result = await new BrowserCredentialLoginService().signIn({
      sessionId: "mb_signin0001", conversationId: "conv-observe", intent: "login",
    });
    expect(result).toMatchObject({ status: "failed", reasonCode: "observation_unavailable" });
  });

  it("rechecks a new post-submit challenge after a passive badge without replaying login", async (): Promise<void> => {
    fakeAccounts.push({ id: 205, user: "solo@example.test" });
    fakeCredential = { ok: true, username: "solo@example.test", password: "test-value" };
    fillLoginFormMock.mockClear()
      .mockResolvedValueOnce({ outcome: "unknown", reasonCode: "captcha_in_form" })
      .mockResolvedValueOnce({ outcome: "challenge", reasonCode: "challenge_2fa" });
    const verifyVisualChallenge = vi.fn()
      .mockResolvedValueOnce({ verdict: "not_present" })
      .mockResolvedValueOnce({ verdict: "inconclusive" });
    requestHandoffMock.mockClear();
    const result = await new BrowserCredentialLoginService({ verifyVisualChallenge }).signIn({
      sessionId: "mb_signin0001", conversationId: "conv-after-badge", intent: "login",
    });
    expect(result).toMatchObject({ status: "failed", reasonCode: "verification_unconfirmed" });
    expect(verifyVisualChallenge).toHaveBeenCalledTimes(2);
    expect(fillLoginFormMock).toHaveBeenCalledTimes(2);
    expect(requestHandoffMock).not.toHaveBeenCalled();
  });

  it("a cancelled picker opens the handoff instead of signing in", async () => {
    fakeAccounts.push(
      { id: 211, user: "alice@example.test" },
      { id: 212, user: "bob@example.test" }
    );
    const reg = getAccountPickerWaitRegistry();
    const seen: Array<{ requestId: string; conversationId: string }> = [];
    reg.setSink((request) => seen.push(request));
    const service = new BrowserCredentialLoginService();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-picker-cancel",
      intent: "login",
    });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    reg.consume({
      requestId: seen[0]!.requestId,
      conversationId: "conv-picker-cancel",
    })!.resolve({ accountId: null, cancelled: true });
    const result = await pendingPromise;
    expect(result.status).toBe("handoff_required");
    expect(result.reasonCode).toBe("user_cancelled");
  });
});

// ---------------------------------------------------------------------------
// B14: an edited username that lands in cooldown must NOT leak the
// inFlightAccounts reservation (previously locked until restart).
// ---------------------------------------------------------------------------

describe("edited-username cooldown reservation release (B14)", () => {
  beforeEach(() => {
    fakeAccounts.length = 0;
    fakeCredential = { ok: false as const, reason: "credential_unavailable" as const };
    fakeCoolingDown = () => false;
  });

  it("releases the switched account's lock after a cooldown refusal", async () => {
    fakeAccounts.push(
      { id: 301, user: "carol@example.test" },
      { id: 302, user: "dave@example.test" }
    );
    // The first attempt: account carol (username-only) — the card comes
    // back EDITED to dave, whose cooldown is active.
    fakeCredential = { ok: false as const, reason: "credential_unavailable" as const };
    fakeCoolingDown = (accountId?: number) => accountId === 302;
    const credReg = getCredentialCardWaitRegistry();
    const seen: Array<{ requestId: string; conversationId: string }> = [];
    credReg.setSink((request) => seen.push(request));
    const service = new BrowserCredentialLoginService();

    const first = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-b14",
      intent: "login",
      accountId: 301,
    });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    credReg
      .consume({
        requestId: seen[0]!.requestId,
        conversationId: "conv-b14",
      })!
      .resolve({
        username: "dave@example.test",
        email: "dave@example.test",
        password: "sentinel-b14-password",
        save: false,
        cancelled: false,
      });
    const firstResult = await first;
    expect(firstResult.status).toBe("failed");
    expect(firstResult.reasonCode).toBe("cooldown");

    // The cooldown clears; a DIRECT attempt on dave must NOT be refused by
    // a leaked in-flight reservation — it signs in.
    fakeCoolingDown = () => false;
    fakeCredential = {
      ok: true as const,
      username: "dave@example.test",
      password: "sentinel-b14-password",
    };
    const second = await service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-b14",
      intent: "login",
      accountId: 302,
    });
    expect(second.status).toBe("signed_in");
    expect(second.accountId).toBe(302);
  });
});

describe("password-field sign-in card", () => {
  beforeEach(() => {
    fakeAccounts.length = 0;
  });

  it("skips the automatic sign-in card when saved accounts already exist for the site", async (): Promise<void> => {
    fakeAccounts.push({ id: 401, user: "existing@example.test" });
    const service = new BrowserCredentialLoginService();
    await service.offerPasswordCard({
      sessionId: "mb_offer_existing_1",
      conversationId: "conv-offer-existing",
      origin: "https://www.example.test/login",
    });
    expect(
      getCredentialCardWaitRegistry().listForConversation("conv-offer-existing")
    ).toHaveLength(0);
  });

  it("posts a card, saves the social account, and fills the browser", async (): Promise<void> => {
    savedCredentials.length = 0;
    fillLoginFormMock.mockClear();
    const service = new BrowserCredentialLoginService();
    await service.offerPasswordCard({
      sessionId: "mb_offer0000001",
      conversationId: "conv-offer",
      origin: "https://www.example.test/login",
    });
    const pending = getCredentialCardWaitRegistry().listForConversation("conv-offer");
    expect(pending).toHaveLength(1);
    expect(pending[0]?.siteDomain).toBe("www.example.test");
    const consumed = getCredentialCardWaitRegistry().consume({
      requestId: pending[0]!.requestId,
      conversationId: "conv-offer",
    });
    consumed!.resolve({
      username: "ada@example.test",
      email: "ada@example.test",
      password: "sentinel-offer-password",
      save: true,
      cancelled: false,
    });
    await new Promise((resolve: (value: void) => void) => setTimeout(resolve, 20));
    expect(savedCredentials.map((item) => item.username)).toContain("ada@example.test");
    expect(fillLoginFormMock).toHaveBeenCalledWith(
      "mb_offer0000001",
      expect.objectContaining({
        mode: "login",
        username: "ada@example.test",
      })
    );
    expect(JSON.stringify(fillLoginFormMock.mock.calls)).toContain("sentinel-offer-password");
  });

  it("reuses the open card so sign-in fills the page once", async (): Promise<void> => {
    savedCredentials.length = 0;
    fillLoginFormMock.mockClear();
    const service = new BrowserCredentialLoginService();
    const registry = getCredentialCardWaitRegistry();
    await service.offerPasswordCard({
      sessionId: "mb_reuse0000001",
      conversationId: "conv-reuse",
      origin: "https://www.example.test/login",
    });
    const offered = registry.listForConversation("conv-reuse");
    expect(offered).toHaveLength(1);
    const requestId = offered[0]!.requestId;
    const signIn = service.signIn({
      sessionId: "mb_reuse0000001",
      conversationId: "conv-reuse",
      intent: "register",
    });
    await vi.waitFor((): void => {
      expect(registry.wasAdopted(requestId)).toBe(true);
    });
    expect(registry.listForConversation("conv-reuse")).toHaveLength(1);
    const consumed = registry.consume({
      requestId,
      conversationId: "conv-reuse",
    });
    consumed!.resolve({
      username: "ada@example.test",
      email: "ada@example.test",
      password: "sentinel-offer-password",
      save: true,
      cancelled: false,
    });
    const result = await signIn;
    expect(result.status).toBe("signed_in");
    const modes = fillLoginFormMock.mock.calls.map(
      (call): string => (call[1] as { mode: string }).mode
    );
    expect(modes).toEqual(["register"]);
  });

  it("reports pending account picker and site confirm cards via hasSession and hasPendingBrowserUserCard", (): void => {
    const pickerRegistry = getAccountPickerWaitRegistry();
    const picker = pickerRegistry.create({
      conversationId: "conv-picker-has-session",
      sessionId: "mb_picker_has_session_1",
      siteDomain: "example.test",
      candidates: [{ id: 1, user: "a@example.test", name: "a@example.test" }],
    });
    expect(pickerRegistry.hasSession("mb_picker_has_session_1")).toBe(true);
    expect(hasPendingBrowserUserCard("mb_picker_has_session_1")).toBe(true);
    pickerRegistry.consume({
      requestId: picker.request.requestId,
      conversationId: "conv-picker-has-session",
    });
    expect(pickerRegistry.hasSession("mb_picker_has_session_1")).toBe(false);
    expect(hasPendingBrowserUserCard("mb_picker_has_session_1")).toBe(false);

    const confirmRegistry = getSiteConfirmWaitRegistry();
    const confirm = confirmRegistry.create({
      conversationId: "conv-confirm-has-session",
      sessionId: "mb_confirm_has_session_1",
      siteId: 42,
      registrableDomain: "example.test",
      proposedDomains: ["example.test"],
      token: "tok-1",
    });
    expect(confirmRegistry.hasSession("mb_confirm_has_session_1")).toBe(true);
    expect(hasPendingBrowserUserCard("mb_confirm_has_session_1")).toBe(true);
    confirmRegistry.consume({
      requestId: confirm.request.requestId,
      conversationId: "conv-confirm-has-session",
    });
    expect(confirmRegistry.hasSession("mb_confirm_has_session_1")).toBe(false);
    expect(hasPendingBrowserUserCard("mb_confirm_has_session_1")).toBe(false);
  });

  it("swallows worker_exited rejection if the session closes before offerPasswordCard fills", async (): Promise<void> => {
    savedCredentials.length = 0;
    fillLoginFormMock.mockReset();
    fillLoginFormMock.mockRejectedValueOnce(new Error("worker_exited"));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const service = new BrowserCredentialLoginService();
      await service.offerPasswordCard({
        sessionId: "mb_offer_closed_1",
        conversationId: "conv-offer-closed",
        origin: "https://www.example.test/login",
      });
      const pending = getCredentialCardWaitRegistry().listForConversation(
        "conv-offer-closed"
      );
      expect(pending).toHaveLength(1);
      const consumed = getCredentialCardWaitRegistry().consume({
        requestId: pending[0]!.requestId,
        conversationId: "conv-offer-closed",
      });
      consumed!.resolve({
        username: "ada@example.test",
        email: "ada@example.test",
        password: "sentinel-offer-password",
        save: true,
        cancelled: false,
      });
      await new Promise((resolve: (value: void) => void) => setTimeout(resolve, 30));
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      fillLoginFormMock.mockResolvedValue({
        outcome: "success",
        reasonCode: null,
        filledFieldStamps: ["user", "pass"],
      });
    }
  });

  it("retries login submission with skipSiteVerificationCheck when visual screenshot check sees no verification", async (): Promise<void> => {
    fillLoginFormMock.mockReset();
    fillLoginFormMock
      .mockResolvedValueOnce({
        outcome: "unknown",
        reasonCode: "captcha_in_form",
        filledFieldStamps: ["username", "password"],
        recipe: null,
      })
      .mockResolvedValueOnce({
        outcome: "success",
        reasonCode: null,
        filledFieldStamps: ["username", "password"],
        recipe: null,
      });
    requestHandoffMock.mockClear();
    const verifyVisualChallenge = vi.fn(async () => ({
      verdict: "not_present" as const,
      detail: "no visible captcha",
    }));
    const service = new BrowserCredentialLoginService({ verifyVisualChallenge });
    const reg = getCredentialCardWaitRegistry();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-visual-skip",
      intent: "login",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-visual-skip");
    reg
      .consume({
        requestId: pending[0]!.requestId,
        conversationId: "conv-visual-skip",
      })!
      .resolve({
        username: "human@example.test",
        email: "",
        password: "sentinel-visual-password",
        save: false,
        cancelled: false,
      });
    const result = await pendingPromise;
    expect(result.status).toBe("signed_in");
    expect(verifyVisualChallenge).toHaveBeenCalledTimes(1);
    expect(fillLoginFormMock).toHaveBeenCalledTimes(2);
    expect(fillLoginFormMock.mock.calls[1]![1]).toMatchObject({
      skipSiteVerificationCheck: true,
    });
    expect(requestHandoffMock).not.toHaveBeenCalled();
  });

  it("maps non-captcha form safety handoffs to login_required instead of captcha_sensitive_flow", async (): Promise<void> => {
    fillLoginFormMock.mockReset();
    fillLoginFormMock.mockResolvedValueOnce({
      outcome: "unknown",
      reasonCode: "password_field_unsafe",
      filledFieldStamps: [],
      recipe: null,
    });
    requestHandoffMock.mockClear();
    const service = new BrowserCredentialLoginService();
    const reg = getCredentialCardWaitRegistry();
    const pendingPromise = service.signIn({
      sessionId: "mb_signin0001",
      conversationId: "conv-safety-login",
      intent: "login",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = reg.listForConversation("conv-safety-login");
    reg
      .consume({
        requestId: pending[0]!.requestId,
        conversationId: "conv-safety-login",
      })!
      .resolve({
        username: "human@example.test",
        email: "",
        password: "sentinel-safety-password",
        save: false,
        cancelled: false,
      });
    const result = await pendingPromise;
    expect(result.status).toBe("handoff_required");
    expect(result.reasonCode).toBe("password_field_unsafe");
    expect(requestHandoffMock).toHaveBeenCalledWith(
      "mb_signin0001",
      "login_required"
    );
  });
});
