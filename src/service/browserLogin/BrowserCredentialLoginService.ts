/**
 * Saved-account credential sign-in (PRD §6.7; technical design §13).
 *
 * A privileged MAIN-process service triggered by the credential-free
 * `browser_sign_in` tool. The LLM may see usernames (A-FR-04); passwords
 * never reach any LLM, tool result, transcript, log, or crash report —
 * they travel renderer→main over a single-use Zod-validated IPC channel
 * (A-FR-06) and worker→page inside one FILL_LOGIN_FORM request (A-FR-08).
 */
import { getDefaultManagedBrowserModule } from "@/modules/ManagedBrowserModule";
import {
  getDefaultBrowserSiteModule,
  type SiteMatch,
} from "@/modules/BrowserSiteModule";
import { createHash } from "node:crypto";
import { getDefaultAgentTaskControlService } from "@/service/browserAgents/AgentTaskControlService";
import { getDefaultToolJobRegistry } from "@/service/ToolJobRegistry";
import { SocialAccountModule } from "@/modules/socialAccountModule";
import { pageIsLoginWall } from "@/service/browserLogin/loginWall";
import { registerIdleSessionBlocker } from "@/modules/ManagedBrowserSessionIdleTracker";
import {
  getDefaultBrowserVerificationVisualCheckService,
  type VisualVerificationCheckInput,
  type VisualVerificationCheckResult,
} from "@/service/BrowserVerificationVisualCheckService";

export interface BrowserSignInInput {
  readonly sessionId: string;
  readonly conversationId: string;
  /**
   * B01/M-FR-08: the DISPLAY conversation (the ROOT/parent chat). Every
   * user-visible card — credential, account picker, site-confirm — is
   * published on this id and its submit channel is bound to the SAME id;
   * a child-routed card never renders (the parent chat filters requests
   * by the open conversation) and the in-job wait sits until TTL.
   */
  readonly rootConversationId?: string;
  /**
   * B02/D-FR-10a/C-FR-09: the OWNING control task id — the card waits
   * begin an intervention on it so the lane's active clock freezes, the
   * batch watchdog sees the wait, and the parent poll's deadline
   * extends. Cleared on resolve, cancel and handoff.
   */
  readonly controlTaskId?: string;
  /** C-FR-09: managed-async job id for the user-wait freeze. */
  readonly jobId?: string;
  /** T16: Stop while the card is open resolves the wait as cancelled. */
  readonly signal?: AbortSignal;
  readonly intent: "login" | "register" | "update";
  readonly accountId?: number;
  readonly usernameHint?: string; readonly reason?: string;
}

/**
 * B02/D-FR-10a/C-FR-09: the card/picker wait freezes the lane's active
 * clock (control intervention → waiting_for_user, which the batch
 * watchdog samples) and the parent poll's deadline (job user-wait).
 */
function beginCardUserWait(
  input: Pick<BrowserSignInInput, "jobId" | "controlTaskId">,
  reason: string
): void {
  const jobId = input.jobId ?? null;
  if (jobId) {
    getDefaultToolJobRegistry().setUserWait(jobId, true, reason);
  }
  if (input.controlTaskId) {
    getDefaultAgentTaskControlService().beginIntervention(
      input.controlTaskId,
      reason
    );
  }
}

function endCardUserWait(
  input: Pick<BrowserSignInInput, "jobId" | "controlTaskId">,
  _reason: string
): void {
  const jobId = input.jobId ?? null;
  if (jobId) {
    getDefaultToolJobRegistry().setUserWait(jobId, false);
  }
  if (input.controlTaskId) {
    const control = getDefaultAgentTaskControlService();
    control.endIntervention(input.controlTaskId);
    // B02/D-FR-10a: a credential/picker reply is a NORMAL wait release —
    // the accelerated runner's gate reopens WITHOUT the resume-generation
    // bump (only an actual user takeover invalidates pre-wait proposals).
    // An explicit user pause stays paused; terminal states are untouched.
    control.releaseWaitForUser(input.controlTaskId);
  }
}

/**
 * B01/M-FR-08: the conversation every user-visible card is published on
 * and submitted from — the ROOT chat when one is wired.
 */
export function displayConversationOf(
  input: Pick<BrowserSignInInput, "conversationId" | "rootConversationId">
): string {
  return input.rootConversationId ?? input.conversationId;
}

export interface BrowserSignInResult {
  readonly status:
    | "signed_in"
    | "already_signed_in"
    | "awaiting_user_credentials"
    | "handoff_required"
    | "failed";
  readonly accountId?: number;
  readonly username?: string;
  readonly siteId?: number;
  readonly reasonCode?: string;
}

/** A pending credential card (renderer submits via the secure channel). */
export interface PendingCredentialRequest {
  readonly requestId: string;
  readonly conversationId: string;
  readonly sessionId: string;
  readonly siteId: number | null;
  readonly siteDomain: string;
  readonly mode: "login" | "register" | "update";
  readonly prefillUsername: string | null; readonly reason?: string | null;
  /**
   * A-FR-05/N03: TRUE for a saved username-only account — the card asks
   * for the PASSWORD only (the username is fixed by the account).
   */
  readonly passwordOnly: boolean;
  readonly resolve: (input: {
    username: string; email: string;
    password: string;
    save: boolean;
    cancelled: boolean;
  }) => void;
  readonly createdAt: number;
}

const PENDING_TTL_MS = 10 * 60_000;

type CredentialCardSubmission = {
  username: string;
  email: string;
  password: string;
  save: boolean;
  cancelled: boolean;
};

/** Check whether any pending request in a wait registry belongs to `sessionId`. */
function hasPendingSession(
  pending: ReadonlyMap<string, { readonly sessionId: string }>,
  sessionId: string
): boolean {
  for (const entry of pending.values()) {
    if (entry.sessionId === sessionId) {
      return true;
    }
  }
  return false;
}

class CredentialCardWaitRegistry {
  private readonly pending = new Map<string, PendingCredentialRequest>();
  /** The promise the first card created, so a later sign-in can wait on it. */
  private readonly promises = new Map<string, Promise<CredentialCardSubmission>>();
  /** Cards a sign-in tool took over. The password-field offer must not also fill. */
  private readonly adopted = new Set<string>();
  private sink: ((request: PendingCredentialRequest) => void) | null = null;

  /** Main-process wiring: push card requests to the renderer. */
  public setSink(sink: (request: PendingCredentialRequest) => void): void {
    this.sink = sink;
  }

  /** True when browser_sign_in joined this card and will fill the page itself. */
  public wasAdopted(requestId: string): boolean {
    return this.adopted.has(requestId);
  }

  /**
   * One card per browser session. A later sign-in waits on the card the
   * user already sees instead of posting a second one.
   */
  private existingCard(sessionId: string, conversationId: string): {
    request: PendingCredentialRequest;
    promise: Promise<CredentialCardSubmission>;
  } | null {
    for (const entry of this.pending.values()) {
      if (entry.sessionId !== sessionId || entry.conversationId !== conversationId) {
        continue;
      }
      const promise = this.promises.get(entry.requestId);
      if (!promise) return null;
      this.adopted.add(entry.requestId);
      console.log(
        `[browser-sign-in-card] credential request reused id=${entry.requestId} session=${sessionId} mode=${entry.mode}`
      );
      return { request: entry, promise };
    }
    return null;
  }

  public create(input: {
    readonly conversationId: string;
    readonly sessionId: string;
    readonly siteId: number | null;
    readonly siteDomain: string;
    readonly mode: "login" | "register" | "update";
    readonly prefillUsername: string | null; readonly reason?: string | null;
    readonly passwordOnly?: boolean;
  }): {
    readonly request: PendingCredentialRequest;
    readonly promise: Promise<CredentialCardSubmission>;
  } {
    const existing = this.existingCard(input.sessionId, displayConversationOf(input));
    if (existing) return existing;
    let resolve!: PendingCredentialRequest["resolve"];
    const promise = new Promise<{
      username: string; email: string;
      password: string;
      save: boolean;
      cancelled: boolean;
    }>((res) => {
      resolve = res;
    });
    const requestId = `cred_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const request: PendingCredentialRequest = {
      requestId,
      conversationId: displayConversationOf(input),
      sessionId: input.sessionId,
      siteId: input.siteId,
      siteDomain: input.siteDomain,
      mode: input.mode,
      prefillUsername: input.prefillUsername, reason: input.reason ?? null,
      passwordOnly: input.passwordOnly ?? false,
      resolve,
      createdAt: Date.now(),
    };
    this.pending.set(requestId, request);
    this.promises.set(requestId, promise);
    console.log(
      `[browser-sign-in-card] credential request created id=${requestId} conversation=${request.conversationId} domain=${request.siteDomain} mode=${request.mode} sink=${this.sink === null ? "missing" : "set"}`
    );
    this.sink?.(request);
    setTimeout(() => {
      const entry = this.pending.get(requestId);
      if (entry) {
        this.pending.delete(requestId);
        entry.resolve({ username: "", email: "", password: "", save: false, cancelled: true });
      }
    }, PENDING_TTL_MS).unref?.();
    return { request, promise };
  }

  /**
   * A-FR-06: consume a submitted credential. The request id is SINGLE-USE
   * and bound to the owner conversation; a mismatch is rejected.
   */
  public consume(input: {
    readonly requestId: string;
    readonly conversationId: string;
  }): PendingCredentialRequest | null {
    const entry = this.pending.get(input.requestId);
    if (!entry || entry.conversationId !== displayConversationOf(input)) {
      return null;
    }
    this.pending.delete(input.requestId);
    return entry;
  }

  public listForConversation(conversationId: string): readonly PendingCredentialRequest[] {
    return [...this.pending.values()].filter(
      (entry) => entry.conversationId === conversationId
    );
  }

  public hasSession(sessionId: string): boolean {
    return hasPendingSession(this.pending, sessionId);
  }
}

const registry = new CredentialCardWaitRegistry();

/** Renderer-facing accessor for the credential card IPC handler. */
export function getCredentialCardWaitRegistry(): CredentialCardWaitRegistry {
  return registry;
}

/** A pending account-picker card (B02/A-FR-03: the user picks the account). */
export interface PendingAccountPickerRequest {
  readonly requestId: string;
  readonly conversationId: string;
  readonly sessionId: string;
  readonly siteDomain: string;
  readonly candidates: ReadonlyArray<{ id: number; user: string; name: string }>;
  readonly resolve: (input: {
    accountId: number | null;
    cancelled: boolean;
  }) => void;
  readonly createdAt: number;
}

class AccountPickerWaitRegistry {
  private readonly pending = new Map<string, PendingAccountPickerRequest>();
  private sink: ((request: PendingAccountPickerRequest) => void) | null = null;

  public setSink(sink: (request: PendingAccountPickerRequest) => void): void {
    this.sink = sink;
  }

  public hasSession(sessionId: string): boolean {
    return hasPendingSession(this.pending, sessionId);
  }

  public create(input: {
    readonly conversationId: string;
    readonly sessionId: string;
    readonly siteDomain: string;
    readonly candidates: ReadonlyArray<{ id: number; user: string; name: string }>;
  }): {
    readonly request: PendingAccountPickerRequest;
    readonly promise: Promise<{ accountId: number | null; cancelled: boolean }>;
  } {
    let resolve!: PendingAccountPickerRequest["resolve"];
    const promise = new Promise<{ accountId: number | null; cancelled: boolean }>(
      (res) => {
        resolve = res;
      }
    );
    const requestId = `pick_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const request: PendingAccountPickerRequest = {
      requestId,
      conversationId: displayConversationOf(input),
      sessionId: input.sessionId,
      siteDomain: input.siteDomain,
      candidates: input.candidates,
      resolve,
      createdAt: Date.now(),
    };
    this.pending.set(requestId, request);
    console.log(
      `[browser-sign-in-card] account picker created id=${requestId} conversation=${request.conversationId} domain=${request.siteDomain} accounts=${request.candidates.length} sink=${this.sink === null ? "missing" : "set"}`
    );
    this.sink?.(request);
    setTimeout(() => {
      const entry = this.pending.get(requestId);
      if (entry) {
        this.pending.delete(requestId);
        entry.resolve({ accountId: null, cancelled: true });
      }
    }, PENDING_TTL_MS).unref?.();
    return { request, promise };
  }

  /** Single-use, owner-conversation-bound consume (mirrors the credential card). */
  public consume(input: {
    readonly requestId: string;
    readonly conversationId: string;
  }): PendingAccountPickerRequest | null {
    const entry = this.pending.get(input.requestId);
    if (!entry || entry.conversationId !== displayConversationOf(input)) {
      return null;
    }
    this.pending.delete(input.requestId);
    return entry;
  }
}

const pickerRegistry = new AccountPickerWaitRegistry();

/** Renderer-facing accessor for the account-picker IPC handler. */
export function getAccountPickerWaitRegistry(): AccountPickerWaitRegistry {
  return pickerRegistry;
}

/**
 * B03/S-FR-04: a pending extra-domain confirmation card. The proposal
 * (domains + token) is minted from the session's AUTHORITATIVE redirect
 * ledger; the renderer card answers with a domain subset only — the
 * confirmation token never leaves the main process.
 */
export interface PendingSiteConfirmRequest {
  readonly requestId: string;
  readonly conversationId: string;
  readonly sessionId: string;
  readonly siteId: number;
  readonly registrableDomain: string;
  readonly proposedDomains: readonly string[];
  /** Main-process-only; applyAdditionalDomains consumes it. */
  readonly token: string;
  readonly resolve: (input: {
    applied: boolean;
    domains: readonly string[];
    cancelled: boolean;
  }) => void;
  readonly createdAt: number;
}

class SiteConfirmWaitRegistry {
  private readonly pending = new Map<string, PendingSiteConfirmRequest>();
  private sink: ((request: PendingSiteConfirmRequest) => void) | null = null;

  public setSink(sink: (request: PendingSiteConfirmRequest) => void): void {
    this.sink = sink;
  }

  public hasSession(sessionId: string): boolean {
    return hasPendingSession(this.pending, sessionId);
  }

  public create(input: {
    readonly conversationId: string;
    readonly sessionId: string;
    readonly siteId: number;
    readonly registrableDomain: string;
    readonly proposedDomains: readonly string[];
    readonly token: string;
  }): {
    readonly request: PendingSiteConfirmRequest;
    readonly promise: Promise<{
      applied: boolean;
      domains: readonly string[];
      cancelled: boolean;
    }>;
  } {
    let resolve!: PendingSiteConfirmRequest["resolve"];
    const promise = new Promise<{
      applied: boolean;
      domains: readonly string[];
      cancelled: boolean;
    }>((res) => {
      resolve = res;
    });
    const requestId = `site_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const request: PendingSiteConfirmRequest = {
      requestId,
      conversationId: displayConversationOf(input),
      sessionId: input.sessionId,
      siteId: input.siteId,
      registrableDomain: input.registrableDomain,
      proposedDomains: input.proposedDomains,
      token: input.token,
      resolve,
      createdAt: Date.now(),
    };
    this.pending.set(requestId, request);
    this.sink?.(request);
    setTimeout(() => {
      const entry = this.pending.get(requestId);
      if (entry) {
        this.pending.delete(requestId);
        entry.resolve({ applied: false, domains: [], cancelled: true });
      }
    }, PENDING_TTL_MS).unref?.();
    return { request, promise };
  }

  /** Single-use, owner-conversation-bound consume. */
  public consume(input: {
    readonly requestId: string;
    readonly conversationId: string;
  }): PendingSiteConfirmRequest | null {
    const entry = this.pending.get(input.requestId);
    if (!entry || entry.conversationId !== displayConversationOf(input)) {
      return null;
    }
    this.pending.delete(input.requestId);
    return entry;
  }
}

const siteConfirmRegistry = new SiteConfirmWaitRegistry();

/** Renderer-facing accessor for the site-confirm IPC handler. */
export function getSiteConfirmWaitRegistry(): SiteConfirmWaitRegistry {
  return siteConfirmRegistry;
}

/** True while any login credential, account-picker, or site-confirm card is waiting on the session. */
export function hasPendingBrowserUserCard(sessionId: string): boolean {
  return (
    registry.hasSession(sessionId) ||
    pickerRegistry.hasSession(sessionId) ||
    siteConfirmRegistry.hasSession(sessionId)
  );
}

registerIdleSessionBlocker(hasPendingBrowserUserCard);

export interface BrowserCredentialLoginServiceDeps {
  readonly verifyVisualChallenge?: (
    input: VisualVerificationCheckInput
  ) => Promise<VisualVerificationCheckResult>;
}

export class BrowserCredentialLoginService {
  private readonly verifyVisualChallenge: (
    input: VisualVerificationCheckInput
  ) => Promise<VisualVerificationCheckResult>;

  constructor(deps: BrowserCredentialLoginServiceDeps = {}) {
    this.verifyVisualChallenge =
      deps.verifyVisualChallenge ??
      ((input: VisualVerificationCheckInput): Promise<VisualVerificationCheckResult> =>
        getDefaultBrowserVerificationVisualCheckService().check(input));
  }
  /**
   * A-FR-10/F12: one automated attempt per account (and per session for
   * one-time/new card credentials) at a time. Keys are reserved
   * SYNCHRONOUSLY before any awaited check — the old has→await→add
   * window admitted concurrent callers.
   */
  private readonly inFlightAccounts = new Set<string>();

  private static accountAttemptKey(accountId: number): string {
    return `account:${accountId}`;
  }

  private static sessionAttemptKey(sessionId: string): string {
    return `session:${sessionId}`;
  }

  private readonly passwordCardInFlight = new Set<string>();

  /**
   * A visible password field posts a chat card even when the model has
   * not called browser_sign_in. Submitting the card saves the social
   * account and fills the browser.
   */
  public async offerPasswordCard(input: {
    readonly sessionId: string;
    readonly conversationId: string;
    readonly origin: string;
  }): Promise<void> {
    if (!input.conversationId || !input.origin.startsWith("https://")) {
      console.log(
        `[browser-sign-in-card] offer skipped session=${input.sessionId} conversation=${input.conversationId || "none"} https=${String(input.origin.startsWith("https://"))}`
      );
      return;
    }
    if (
      this.passwordCardInFlight.has(input.sessionId) ||
      registry.hasSession(input.sessionId)
    ) {
      console.log(
        `[browser-sign-in-card] offer already pending session=${input.sessionId}`
      );
      return;
    }
    let domain = "";
    try {
      domain = new URL(input.origin).hostname;
    } catch {
      console.log(
        `[browser-sign-in-card] offer skipped session=${input.sessionId} reason=bad_origin`
      );
      return;
    }
    this.passwordCardInFlight.add(input.sessionId);
    if ((await hasSavedAccountsForOrigin(input.origin)) || registry.hasSession(input.sessionId)) {
      this.passwordCardInFlight.delete(input.sessionId); return;
    }
    const created = registry.create({
      conversationId: input.conversationId,
      sessionId: input.sessionId,
      siteId: null,
      siteDomain: domain,
      mode: "login",
      prefillUsername: null,
    });
    void created.promise
      .then((submitted) =>
        this.finishOfferedCredential(input, created.request.requestId, submitted)
      )
      .catch((error: unknown): void => {
        const message =
          error instanceof Error ? error.message : String(error);
        console.warn(
          `[browser-sign-in-card] offered credential completion failed session=${input.sessionId}: ${message}`
        );
      })
      .finally(() => {
        this.passwordCardInFlight.delete(input.sessionId);
      });
  }

  public async signIn(input: BrowserSignInInput): Promise<BrowserSignInResult> {
    const browserModule = getDefaultManagedBrowserModule();
    const status = browserModule.getStatus(input.sessionId);
    if (!status) {
      return { status: "failed", reasonCode: "no_active_session" };
    }
    // A signup/login page used to be handed off as a captcha. Take control
    // back so the credential card can be posted and the form filled.
    await this.resumeHandoffBeforeFill(input.sessionId);
    // A-FR-02: site identity comes from the LIVE page URL, never the LLM.
    // Refresh the observation first so the origin reflects the page NOW,
    // not a stale snapshot from before a redirect.
    const observation = await browserModule.observe(input.sessionId).catch(() => undefined);
    const refreshed = browserModule.getStatus(input.sessionId);
    const origin = refreshed?.currentOrigin ?? status.currentOrigin;
    const gated = gateSignInPage(input, origin, observation);
    if (!gated.ok) {
      return gated.result;
    }
    const hasVisibleCredentialField = observation?.notices.some(
      (notice) => notice.code === "sensitive_field_visible"
    ) ?? false;
    const prepared = await this.prepareSignInSite(
      input,
      gated.origin,
      hasVisibleCredentialField
    );
    if ("result" in prepared) {
      return prepared.result;
    }
    const site = prepared.site;

    console.log(
      `[browser-sign-in-card] signIn conversation=${displayConversationOf(input)} session=${input.sessionId} domain=${site.registrableDomain} intent=${input.intent}`
    );
    const accountModule = new SocialAccountModule();
    const candidates = await accountModule.getAccountsForSite(site.siteId, {
      requireAiOptIn: true,
      platformId: site.siteId,
    });
    console.log(
      `[browser-sign-in-card] accounts=${candidates.length} conversation=${displayConversationOf(input)} domain=${site.registrableDomain}`
    );

    const preferred = preferredLoginAccount(input, refreshed?.accountId ?? status.accountId, candidates);
    let chosen: { id: number; user: string } | null = null;
    if (preferred) {
      chosen = preferred;
    } else if (input.accountId) {
      return { status: "failed", reasonCode: "account_not_eligible" };
    } else if (candidates.length === 0) {
      // A-FR-03/05: post a credential card and wait INSIDE the job.
      const { request, promise } = registry.create({
        conversationId: displayConversationOf(input),
        sessionId: input.sessionId,
        siteId: site.siteId,
        siteDomain: site.registrableDomain,
        mode: input.intent,
        prefillUsername: input.usernameHint ?? null,
      });
      // The renderer renders the card from the browser notice channel; the
      // request itself is delivered through MANAGED_BROWSER_CREDENTIAL_REQUEST.
      void request;
      // C-FR-09: the job is waiting for the user — freeze the parent's
      // poll deadline for the duration of the card wait. T16: Stop while
      // the card is open resolves the wait immediately as cancelled.
      // B02: the wait freezes the lane clock + the parent poll.
      beginCardUserWait(input, "credential_card");
      const onAbort = (): void => {
        registry.consume({ requestId: request.requestId, conversationId: displayConversationOf(input) })
          ?.resolve({ username: "", email: "", password: "", save: false, cancelled: true });
      };
      input.signal?.addEventListener("abort", onAbort, { once: true });
      let submitted: {
        username: string; email: string;
        password: string;
        save: boolean;
        cancelled: boolean;
      };
      try {
        submitted = await promise;
      } finally {
        input.signal?.removeEventListener("abort", onAbort);
        // B02: the lane clock and the parent poll resume.
        endCardUserWait(input, "credential_card");
      }
      if (submitted.cancelled) {
        if (input.signal?.aborted) {
          // F12: a STOP (job abort) terminates — it never opens a handoff.
          return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
        }
        // T16: 'I'll sign in myself'/cancel opens the handoff dialog so
        // the user can complete sign-in manually (C-FR-13).
        await browserModule
          .requestHandoff(input.sessionId, "user_requested")
          .catch(() => undefined);
        return { status: "handoff_required", reasonCode: "user_cancelled", siteId: site.siteId };
      }
      if (input.signal?.aborted) {
        // F12: a STOP terminates the sign-in — never a handoff.
        return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
      }
      if (!submitted.save) {
        // One-time in-memory credential (never persisted, never logged).
        return this.fillWithSessionReservation(input, site, {
          username: submitted.username,
          password: submitted.password,
          email: submitted.email,
          accountId: null,
        });
      }
      const newAccountId = await accountModule.saveSubmittedCredential({
        siteId: site.siteId,
        platformId: site.siteId,
        username: submitted.username, email: submitted.email,
        password: submitted.password,
        save: true,
      });
      return this.fillWithSessionReservation(input, site, {
        username: submitted.username,
        password: submitted.password,
        email: submitted.email,
        accountId: newAccountId,
      });
    } else {
      // B02/A-FR-03: several matches — the LLM may choose by account_id; it
      // did not, so the USER picks. Post the picker card and wait INSIDE
      // the job (like the credential card) instead of returning a
      // picker-required stub the user can never see.
      const { request, promise } = pickerRegistry.create({
        conversationId: displayConversationOf(input),
        sessionId: input.sessionId,
        siteDomain: site.registrableDomain,
        candidates: candidates.map((c) => ({
          id: c.id,
          user: c.user,
          name: c.user,
        })),
      });
      void request;
      // B02: the picker wait freezes the lane clock + the parent poll.
      beginCardUserWait(input, "account_picker");
      const onAbort = (): void => {
        pickerRegistry
          .consume({
            requestId: request.requestId,
            conversationId: displayConversationOf(input),
          })
          ?.resolve({ accountId: null, cancelled: true });
      };
      input.signal?.addEventListener("abort", onAbort, { once: true });
      let choice: { accountId: number | null; cancelled: boolean };
      try {
        choice = await promise;
      } finally {
        input.signal?.removeEventListener("abort", onAbort);
        endCardUserWait(input, "account_picker");
      }
      if (choice.cancelled || choice.accountId === null) {
        if (input.signal?.aborted) {
          // F12: a STOP terminates — never a handoff.
          return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
        }
        // Cancel / "use another account" opens the handoff dialog
        // (C-FR-13) — the credential card then takes over if wanted.
        await browserModule
          .requestHandoff(input.sessionId, "user_requested")
          .catch(() => undefined);
        return {
          status: "handoff_required",
          siteId: site.siteId,
          reasonCode: "user_cancelled",
        };
      }
      if (input.signal?.aborted) {
        return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
      }
      const picked = candidates.find((c) => c.id === choice.accountId);
      if (!picked) {
        return {
          status: "failed",
          siteId: site.siteId,
          reasonCode: "account_not_eligible",
        };
      }
      chosen = picked;
    }

    // A-FR-10/N05: reserve FIRST (synchronously) — BOTH the account and
    // the SESSION — then the awaited cooldown check. Two calls on one
    // session with different accounts would otherwise run concurrent
    // FILL_LOGIN_FORM on one page.
    const attemptKey = BrowserCredentialLoginService.accountAttemptKey(
      chosen.id
    );
    const sessionKey = BrowserCredentialLoginService.sessionAttemptKey(
      input.sessionId
    );
    if (
      this.inFlightAccounts.has(attemptKey) ||
      this.inFlightAccounts.has(sessionKey)
    ) {
      return {
        status: "failed",
        accountId: chosen.id,
        siteId: site.siteId,
        reasonCode: "cooldown",
      };
    }
    this.inFlightAccounts.add(attemptKey);
    this.inFlightAccounts.add(sessionKey);
    try {
      if (await accountModule.isSignInCoolingDown(chosen.id, { siteId: site.siteId })) {
        return {
          status: "failed",
          accountId: chosen.id,
          siteId: site.siteId,
          reasonCode: "cooldown",
        };
      }
      return await this.attemptCredentialSignIn(
        input,
        site,
        accountModule,
        chosen,
        candidates
      );
    } finally {
      this.inFlightAccounts.delete(attemptKey);
      this.inFlightAccounts.delete(sessionKey);
    }
  }

  /**
   * Resolve the live page to a site. Registration of an unknown host
   * upserts a site limited to that registrable domain, then always
   * returns the create-account card result so signIn stays on the
   * login path.
   */
  private async prepareSignInSite(
    input: BrowserSignInInput,
    origin: string,
    hasVisibleCredentialField: boolean
  ): Promise<{ site: SiteMatch } | { result: BrowserSignInResult }> {
    // Registration starts at the credential form. Entry pages may only
    // offer links to the site's sign-in methods.
    if (input.intent === "register" && !hasVisibleCredentialField) {
      return { result: { status: "failed", reasonCode: "form_not_found" } };
    }
    const siteModule = getDefaultBrowserSiteModule();
    let site: SiteMatch | null = await siteModule.matchByUrl(origin);
    if (!site && (input.intent === "register" || input.intent === "update")) {
      const created = await this.upsertRegistrationSite(siteModule, input, origin);
      if ("result" in created) return created;
      site = created.site;
    }
    if (!site) {
      return { result: { status: "failed", reasonCode: "origin_mismatch" } };
    }
    if (input.intent === "register" || input.intent === "update") {
      return { result: await this.createAccountWithCard(input, site) };
    }
    return { site };
  }

  private async upsertRegistrationSite(
    siteModule: ReturnType<typeof getDefaultBrowserSiteModule>,
    input: BrowserSignInInput,
    origin: string
  ): Promise<{ site: SiteMatch | null } | { result: BrowserSignInResult }> {
    try {
      const hostname = new URL(origin).hostname;
      await siteModule.upsertSite({
        name: hostname,
        url: origin,
        source: "ai",
        createdInConversationId: displayConversationOf(input),
      });
      return { site: await siteModule.matchByUrl(origin) };
    } catch (error: unknown) {
      const reason =
        error instanceof Error && error.message.length > 0
          ? error.message
          : "site_upsert_failed";
      return { result: { status: "failed", reasonCode: reason } };
    }
  }

  private shouldRestoreCookies(
    credential: { readonly accountId: number | null },
    input: BrowserSignInInput
  ): credential is { readonly accountId: number } {
    return credential.accountId !== null && input.intent === "login";
  }

  private async resumeHandoffBeforeFill(sessionId: string): Promise<void> {
    const browserModule = getDefaultManagedBrowserModule();
    const beforeFill = browserModule.getStatus(sessionId);
    if (beforeFill?.state === "handoff") {
      await browserModule.resumeAfterHandoff(sessionId).catch(() => undefined);
    }
  }

  private accountCreatedReason(
    input: BrowserSignInInput
  ): { readonly reasonCode: "account_created" } | Record<string, never> {
    if (input.intent === "register") {
      return { reasonCode: "account_created" };
    }
    return {};
  }

  /**
   * Account creation. The user types the email and password into the
   * chat card. The password stays on the secure channel and the worker
   * fills the registration form. A saved account is never used here.
   */
  private async createAccountWithCard(
    input: BrowserSignInInput,
    site: SiteMatch
  ): Promise<BrowserSignInResult> {
    const browserModule = getDefaultManagedBrowserModule();
    const accountModule = new SocialAccountModule();
    const { request, promise } = registry.create({
      conversationId: displayConversationOf(input),
      sessionId: input.sessionId,
      siteId: site.siteId,
      siteDomain: site.registrableDomain,
      mode: input.intent === "update" ? "update" : "register",
      prefillUsername: input.usernameHint ?? null, reason: input.reason ?? null,
    });
    void request;
    beginCardUserWait(input, "credential_card");
    const onAbort = (): void => {
      registry
        .consume({
          requestId: request.requestId,
          conversationId: displayConversationOf(input),
        })
        ?.resolve({
          username: "", email: "",
          password: "",
          save: false,
          cancelled: true,
        });
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    let submitted: {
      username: string; email: string;
      password: string;
      save: boolean;
      cancelled: boolean;
    };
    try {
      submitted = await promise;
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
      endCardUserWait(input, "credential_card");
    }
    if (submitted.cancelled) {
      if (input.signal?.aborted) {
        return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
      }
      await browserModule
        .requestHandoff(input.sessionId, "user_requested")
        .catch(() => undefined);
      return {
        status: "handoff_required",
        reasonCode: "user_cancelled",
        siteId: site.siteId,
      };
    }
    if (input.signal?.aborted) {
      return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
    }
    if (!submitted.save) {
      return this.fillWithSessionReservation(input, site, {
        username: submitted.username,
        password: submitted.password,
        email: submitted.email,
        accountId: null,
      });
    }
    const newAccountId = await accountModule.saveSubmittedCredential({
      siteId: site.siteId,
      platformId: site.siteId,
      username: submitted.username, email: submitted.email,
      password: submitted.password,
      save: true,
    });
    return this.fillWithSessionReservation(input, site, {
      username: submitted.username,
      password: submitted.password,
      email: submitted.email,
      accountId: newAccountId,
    });
  }

  /**
   * The password-field card was submitted outside browser_sign_in.
   * Save the social account, then fill the open browser.
   */
  private async applyOfferedCredential(
    input: {
      readonly sessionId: string;
      readonly conversationId: string;
      readonly origin: string;
    },
    submitted: {
      readonly username: string;
      readonly email: string;
      readonly password: string;
      readonly save: boolean;
      readonly cancelled: boolean;
    }
  ): Promise<void> {
    if (submitted.cancelled || submitted.username.trim().length === 0) {
      console.log(
        `[browser-sign-in-card] offer closed session=${input.sessionId} cancelled=${String(submitted.cancelled)}`
      );
      return;
    }
    const site = await this.siteForOffer(input.origin, input.conversationId);
    if (!site) {
      console.log(
        `[browser-sign-in-card] offer has no site session=${input.sessionId}`
      );
      return;
    }
    let accountId: number | null = null;
    if (submitted.save) {
      try {
        accountId = await new SocialAccountModule().saveSubmittedCredential({
          siteId: site.siteId,
          platformId: site.siteId,
          username: submitted.username.trim(), email: submitted.email,
          password: submitted.password,
          save: true,
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "save_failed";
        console.log(
          `[browser-sign-in-card] offer save failed session=${input.sessionId} error=${message}`
        );
      }
    }
    const result = await this.fillAndAssess(
      {
        sessionId: input.sessionId,
        conversationId: input.conversationId,
        intent: "login",
      },
      site,
      {
        username: submitted.username.trim(),
        password: submitted.password,
        email: submitted.email,
        accountId,
        fromStoredCredential: accountId !== null,
      }
    );
    console.log(
      `[browser-sign-in-card] offer filled session=${input.sessionId} status=${result.status} reason=${result.reasonCode ?? ""}`
    );
  }

  private async siteForOffer(
    origin: string,
    conversationId: string
  ): Promise<SiteMatch | null> {
    const siteModule = getDefaultBrowserSiteModule();
    const matched = await siteModule.matchByUrl(origin);
    if (matched) {
      return matched;
    }
    try {
      const hostname = new URL(origin).hostname;
      await siteModule.upsertSite({
        name: hostname,
        url: origin,
        source: "user",
        createdInConversationId: conversationId,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "site_upsert_failed";
      console.log(
        `[browser-sign-in-card] offer site failed error=${message}`
      );
      return null;
    }
    return siteModule.matchByUrl(origin);
  }

  /**
   * F12: one-time and new-card credential attempts reserve the SESSION —
   * the account+site attempt window applies to every automated path, not
   * only chosen saved accounts.
   */
  private async fillWithSessionReservation(
    input: BrowserSignInInput,
    site: SiteMatch,
    credential: {
      readonly username: string;
      readonly password: string;
      readonly email?: string;
      readonly accountId: number | null;
    }
  ): Promise<BrowserSignInResult> {
    const sessionKey = BrowserCredentialLoginService.sessionAttemptKey(
      input.sessionId
    );
    if (this.inFlightAccounts.has(sessionKey)) {
      return {
        status: "failed",
        ...(credential.accountId !== null
          ? { accountId: credential.accountId }
          : {}),
        siteId: site.siteId,
        reasonCode: "cooldown",
      };
    }
    this.inFlightAccounts.add(sessionKey);
    try {
      // R08: the saved path fills the STORED credential.
      return await this.fillAndAssess(input, site, {
        ...credential,
        fromStoredCredential: true,
      });
    } finally {
      this.inFlightAccounts.delete(sessionKey);
    }
  }

  private async attemptCredentialSignIn(
    input: BrowserSignInInput,
    site: SiteMatch,
    accountModule: SocialAccountModule,
    chosen: { id: number; user: string },
    candidates: ReadonlyArray<{ id: number; user: string }>
  ): Promise<BrowserSignInResult> {

    // F12: a Stop that landed before dispatch terminates — no fill.
    if (input.signal?.aborted) {
      return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
    }
    // A-FR-07: the ONLY decrypting read, gated on the LIVE page
    // hostname (X1: the DB record's registrable domain made the gate
    // tautological and broke host-specific allowlists).
    // X1: the LIVE page origin, re-read from the session status at the
    // moment of the read — never the DB record's registrable domain.
    const liveOrigin =
      getDefaultManagedBrowserModule().getStatus(input.sessionId)
        ?.currentOrigin ?? "";
    const liveHostname = (() => {
      try {
        return new URL(liveOrigin).hostname;
      } catch {
        return "";
      }
    })();
    const credentialResult = await accountModule.getCredentialForLogin(
      chosen.id,
      liveHostname || site.registrableDomain
    );
    if (!credentialResult.ok) {
      // F12: domain refusal / missing account / missing site are
      // REFUSALS — never a password card (only a username-only account
      // legitimately asks for its password).
      if (credentialResult.reason !== "credential_unavailable") {
        return {
          status: "failed",
          accountId: chosen.id,
          siteId: site.siteId,
          reasonCode: credentialResult.reason,
        };
      }
      // T16: a username-only account (saved without a password) asks for
      // the password through the card instead of failing.
      const { request, promise: cardPromise } = registry.create({
        conversationId: displayConversationOf(input),
        sessionId: input.sessionId,
        siteId: site.siteId,
        siteDomain: site.registrableDomain,
        mode: "login",
        prefillUsername: chosen.user,
        // A-FR-05: a saved username-only account asks for its password.
        passwordOnly: true,
      });
      void request;
      const onCardAbort = (): void => {
        registry
          .consume({ requestId: request.requestId, conversationId: displayConversationOf(input) })
          ?.resolve({ username: "", email: "", password: "", save: false, cancelled: true });
      };
      input.signal?.addEventListener("abort", onCardAbort, { once: true });
      // B02: the wait freezes the lane clock + the parent poll.
      beginCardUserWait(input, "credential_card");
      let submitted: {
        username: string; email: string;
        password: string;
        save: boolean;
        cancelled: boolean;
      };
      try {
        submitted = await cardPromise;
      } finally {
        input.signal?.removeEventListener("abort", onCardAbort);
        endCardUserWait(input, "credential_card");
      }
      if (submitted.cancelled) {
        if (input.signal?.aborted) {
          // F12: a STOP terminates — never a handoff.
          return { status: "failed", siteId: site.siteId, reasonCode: "cancelled" };
        }
        await getDefaultManagedBrowserModule()
          .requestHandoff(input.sessionId, "user_requested")
          .catch(() => undefined);
        return {
          status: "handoff_required",
          accountId: chosen.id,
          siteId: site.siteId,
          reasonCode: "user_cancelled",
        };
      }
      // F12: the password-only card may EDIT the username — persisting
      // or binding against chosen.id would mix account identities.
      // Re-resolve the account by the submitted username; with no match,
      // fill WITHOUT saving or binding.
      if (submitted.username !== chosen.user) {
        const edited = candidates.find((c) => c.user === submitted.username);
        if (!edited) {
          return this.fillWithSessionReservation(input, site, {
            username: submitted.username,
            password: submitted.password,
            email: submitted.email,
            accountId: null,
          });
        }
        chosen = { id: edited.id, user: edited.user };
        // N05: the reservation and cooldown checked the ORIGINAL account —
        // re-reserve the switched account synchronously and re-check its
        // cooldown; a held or cooling new account refuses the attempt.
        const editedKey = BrowserCredentialLoginService.accountAttemptKey(
          chosen.id
        );
        if (this.inFlightAccounts.has(editedKey)) {
          return {
            status: "failed",
            accountId: chosen.id,
            siteId: site.siteId,
            reasonCode: "cooldown",
          };
        }
        // B14/A-FR-10: the switched account's reservation is released on
        // EVERY return below — including the cooldown refusal. The old
        // code returned `cooldown` after `add` without the delete, so the
        // account stayed locked in `inFlightAccounts` until restart.
        try {
          this.inFlightAccounts.add(editedKey);
          if (
            await accountModule.isSignInCoolingDown(chosen.id, {
              siteId: site.siteId,
            })
          ) {
            return {
              status: "failed",
              accountId: chosen.id,
              siteId: site.siteId,
              reasonCode: "cooldown",
            };
          }
          if (submitted.save) {
            // R21: update the EXISTING account's password, not a new row.
            await accountModule.updatePasswordForAccount(
              chosen.id,
              submitted.password, submitted.email
            );
          }
          return this.fillAndAssess(input, site, {
            username: submitted.username,
            password: submitted.password,
            email: submitted.email,
            accountId: chosen.id,
            // R08: the card value was just SAVED as the stored credential
            // (updatePasswordForAccount above) — its rejection marks it.
            fromStoredCredential: true,
          });
        } finally {
          this.inFlightAccounts.delete(editedKey);
        }
      }
      // B14: the switched account's reservation is handled by the
      // try/finally INSIDE the edited-username branch above; the
      // non-edited path holds no extra account key.
      if (submitted.save) {
        // R21: update the EXISTING account's password, not a new row.
        await accountModule.updatePasswordForAccount(
          chosen.id,
          submitted.password, submitted.email
        );
      }
      return this.fillAndAssess(input, site, {
        username: submitted.username,
        password: submitted.password,
        email: submitted.email,
        accountId: chosen.id,
        // R08 + P03/A-FR-10: the card value counts as the STORED
        // credential ONLY when it was actually saved — a ONE-TIME
        // submission's rejection marks nothing (the stored credential is
        // innocent; the old flag marked it with a one-time value's
        // verifier and blocked the wrong credential).
        fromStoredCredential: submitted.save === true,
      });
    }
    return this.fillAndAssess(input, site, {
      username: credentialResult.username,
      email: credentialResult.email,
      password: credentialResult.password,
      accountId: chosen.id,
      // R08: the decrypted saved credential — rejections mark its ledger.
      fromStoredCredential: true,
    });
  }

  /**
   * A-FR-10: which fill outcomes start the attempt cooldown. form_not_found
   * (the site's layout defeated us, not the credential), the challenge
   * handoff (2FA/CAPTCHA is not a credential failure), and an unsolved
   * human-verification widget in the form (the credentials were filled
   * and the form is still waiting for submission) never start one.
   */
  private static readonly SKIP_COOLDOWN_REASONS = new Set([
    "form_not_found",
    "ambiguous_password_field",
    "captcha_in_form",
    "cancelled",
    "verification_unconfirmed",
    "login_outcome_unconfirmed",
  ]);

  private fillOutcomeStartsCooldown(result: {
    readonly outcome: string;
    readonly reasonCode: string | null;
  }): boolean {
    const failureReason = result.reasonCode ?? result.outcome;
    return (
      result.outcome !== "challenge" &&
      !BrowserCredentialLoginService.SKIP_COOLDOWN_REASONS.has(failureReason)
    );
  }

  /**
   * R08/A-FR-10: TRUE only when the REJECTED value is the account's
   * STORED credential — a one-time (non-stored) value's rejection marks
   * nothing (the stored credential is innocent).
   */
  private isRejectedSavedCredential(
    credential: { readonly fromStoredCredential?: boolean },
    result: { readonly outcome: string; readonly reasonCode: string | null }
  ): boolean {
    return (
      credential.fromStoredCredential === true &&
      (result.outcome === "wrong_credential" ||
        result.reasonCode === "wrong_password")
    );
  }

  /** Only visually confirmed challenges reach this handoff branch. */
  private static handoffReasonForFill(result: {
    readonly outcome: string;
    readonly reasonCode: string | null;
  }): "login_required" | "captcha_sensitive_flow" | "mfa_prompt" {
    if (result.reasonCode === "challenge_2fa" || result.reasonCode === "otp") {
      return "mfa_prompt";
    }
    return result.reasonCode === "captcha_in_form" || result.outcome === "challenge"
      ? "captcha_sensitive_flow"
      : "login_required";
  }

  /**
   * B03/D-15/D-16: post the extra-domain confirmation card after a
   * successful sign-in. The proposal comes ONLY from the session's
   * redirect ledger (`proposeExtraDomainsFromSession`); the card's apply
   * is consumed through the single-use token minted with the proposal.
   */
  private async postSiteDomainConfirmation(
    input: BrowserSignInInput,
    site: SiteMatch
  ): Promise<void> {
    const confirmation = await getDefaultManagedBrowserModule()
      .proposeExtraDomainsFromSession(input.sessionId, site.siteId)
      .catch(() => null);
    if (!confirmation || confirmation.proposedDomains.length === 0) {
      return;
    }
    const { request, promise } = siteConfirmRegistry.create({
      conversationId: displayConversationOf(input),
      sessionId: input.sessionId,
      siteId: site.siteId,
      registrableDomain: site.registrableDomain,
      proposedDomains: confirmation.proposedDomains,
      token: confirmation.token,
    });
    void request;
    const choice = await promise;
    if (choice.cancelled || choice.domains.length === 0) {
      return;
    }
    await getDefaultBrowserSiteModule().applyAdditionalDomains({
      siteId: site.siteId,
      domains: choice.domains,
      token: request.token,
    });
  }

  private async fillLoginWithVisualCheck(
    input: BrowserSignInInput,
    site: SiteMatch,
    recipe: ReturnType<typeof safeParseRecipe>,
    credential: {
      readonly username: string;
      readonly password: string;
      readonly email?: string;
    }
  ): Promise<{
    outcome: "success" | "wrong_credential" | "challenge" | "unknown";
    reasonCode: string | null;
    filledFieldStamps: string[];
    recipe: { formAction: string | null; usernameField: string; passwordField: string } | null;
  }> {
    const browserModule = getDefaultManagedBrowserModule();
    const basePayload = {
      mode: fillModeOf(input.intent),
      allowedDomainSuffixes: [...site.allowedDomainSuffixes],
      recipe,
      username: credential.username,
      password: credential.password,
      ...(credential.email && credential.email.trim().length > 0
        ? { email: credential.email }
        : {}),
    };
    let result = await browserModule.fillLoginForm(input.sessionId, basePayload);
    let retried = false;
    while (result.reasonCode === "captcha_in_form" || result.outcome === "challenge") {
      const check = await this.verifyVisualChallenge({
        sessionId: input.sessionId,
        reason: result.reasonCode,
        challengeKind: result.reasonCode,
        signal: input.signal,
      }).catch((): VisualVerificationCheckResult => ({ verdict: "inconclusive" }));
      if (input.signal?.aborted) {
        return { ...result, outcome: "unknown", reasonCode: "cancelled" };
      }
      if (check.verdict === "inconclusive") {
        return { ...result, outcome: "unknown", reasonCode: "verification_unconfirmed" };
      }
      if (check.verdict === "confirmed") return result;
      // Retry only the pre-submit widget check. Any subsequent challenge
      // needs its own screenshot and can never trigger a second submission.
      if (retried || result.reasonCode !== "captcha_in_form") {
        return { ...result, outcome: "unknown", reasonCode: "login_outcome_unconfirmed" };
      }
      retried = true;
      result = await browserModule.fillLoginForm(input.sessionId, {
        ...basePayload,
        skipSiteVerificationCheck: true,
      });
    }
    return result;
  }

  /**
   * A-FR-08/09: fill via the worker, wipe the local copy, then classify the
   * outcome. Failure paths hand off with a clear reason and never retry.
   */
  private async fillAndAssess(
    input: BrowserSignInInput,
    site: SiteMatch,
    credential: {
      readonly username: string;
      readonly password: string;
      readonly email?: string;
      readonly accountId: number | null;
      /**
       * R08/A-FR-10: TRUE only when the typed password IS the account's
       * STORED credential (the decrypted saved password or a card
       * submission that was just saved). A rejection of a one-time value
       * must never mark the stored credential's rejection ledger.
       */
      readonly fromStoredCredential?: boolean;
    }
  ): Promise<BrowserSignInResult> {
    const browserModule = getDefaultManagedBrowserModule();
    const accountModule = new SocialAccountModule();
    const recipe = site.loginRecipe ? safeParseRecipe(site.loginRecipe) : null;
    try {
      // E16/A-FR-03/A-FR-11: restore the account's cookie snapshot and
      // re-observe FIRST — a still-valid cookie session reaches
      // authenticated WITHOUT typing the password (saving the 15-minute
      // attempt budget). An expired snapshot still fills the form once.
      if (this.shouldRestoreCookies(credential, input) && credential.accountId !== null) {
        const restoreAccountId: number = credential.accountId;
        try {
          const restored = await browserModule.restoreAccountCookies?.(
            input.sessionId,
            restoreAccountId
          );
          if (restored?.applied) {
            const postStatus = browserModule.getStatus(input.sessionId);
            if (postStatus?.authenticated === true) {
              if (credential.accountId !== null) {
                await accountModule.recordLoginFailureClear(credential.accountId);
              }
              // E16: the session is authenticated through the snapshot.
              void this.postSiteDomainConfirmation(input, site).catch(() => undefined);
              return {
                status: "signed_in",
                ...(credential.accountId !== null ? { accountId: credential.accountId } : {}),
                username: credential.username,
                siteId: site.siteId,
                reasonCode: "cookie_snapshot",
              };
            }
          }
        } catch {
          // Cookie restore is best-effort — the fill proceeds normally.
        }
      }
      // A credential card is the user choosing automated fill. A session
      // left in handoff would reject FILL_LOGIN_FORM, so resume first.
      await this.resumeHandoffBeforeFill(input.sessionId);
      const result = await this.fillLoginWithVisualCheck(
        input,
        site,
        recipe,
        credential
      );
      // R-VERIFY-01 (worker-side): the worker re-checks an unclassified
      // outcome with the site adapter before reporting — see
      // WorkerSession.fillLoginForm. A verified authentication arrives
      // here as a normal success; a still-unknown result keeps the old
      // failed + cooldown bookkeeping below.
      if (result.outcome === "success") {
        await getDefaultBrowserSiteModule().markVerified(site.siteId);
        // T21: save the learned login recipe (fingerprints only).
        if (result.recipe) {
          await getDefaultBrowserSiteModule()
            .saveLoginRecipe(site.siteId, {
              version: 1,
              formAction: result.recipe.formAction,
              steps: [
                {
                  usernameField: result.recipe.usernameField,
                  passwordField: result.recipe.passwordField,
                  submitVia: "form" as const,
                },
              ],
            })
            .catch(() => undefined);
        }
        // T21/A-FR-11: persist refreshed cookies for the account through
        // the existing cookie path (captureAndSend already flowed via the
        // worker; binding the account keeps the session authoritative).
        if (credential.accountId !== null) {
          await accountModule.recordLoginFailureClear(credential.accountId);
        }
        // E10/P-FR-03: capture the proxy the session actually used NOW
        // (before the lease transfer changes the record) — a public
        // session that signs in also remembers its proxy.
        const preBindStatus = getDefaultManagedBrowserModule().getStatus(
          input.sessionId
        );
        const usedProxyId = preBindStatus?.effectiveProxyId ?? null;
        if (credential.accountId !== null) {
          try {
            await getDefaultManagedBrowserModule().bindAccountToSession(
              input.sessionId,
              credential.accountId
            );
          } catch (error) {
            // F03: a failed lease transfer means NO account-backed
            // session — never report signed_in. The fill itself
                // succeeded; hand off with the transfer reason.
            return {
              status: "handoff_required",
              accountId: credential.accountId,
              siteId: site.siteId,
              reasonCode: `account_bind_failed:${
                error instanceof Error ? error.message : "unknown"
              }`,
            };
          }
          // E10/P-FR-03: link the used proxy to the account AFTER the
          // bind — works for public sessions that signed in, too.
          if (usedProxyId !== null) {
            await accountModule
              .linkProxyToAccount(credential.accountId, usedProxyId)
              .catch(() => undefined);
          }
        }
        // B03/S-FR-04: after a successful sign-in, propose the extra
        // domains the session ACTUALLY visited (redirect ledger) through
        // the confirmation card. Non-blocking — the sign-in result returns
        // while the user reviews the proposal; the apply is token-gated.
        void this.postSiteDomainConfirmation(input, site).catch(() => undefined);
        return {
          status: "signed_in",
          ...(credential.accountId !== null ? { accountId: credential.accountId } : {}),
          username: credential.username,
          siteId: site.siteId,
          ...this.accountCreatedReason(input),
        };
      }
      // A-FR-10: record the failure with a reason (cooldown + UI) — but
      // NOT for reasons that must never start a cooldown: form_not_found
      // (the site's layout defeated us, not the credential), the
      // challenge handoff (2FA/CAPTCHA is not a credential failure), and
      // an unsolved human-verification widget in the form (the site has
      // yet to receive and check the credentials).
      const failureReason = result.reasonCode ?? result.outcome;
      const startsCooldown = this.fillOutcomeStartsCooldown(result);
      if (credential.accountId !== null && startsCooldown) {
        // R08/A-FR-10: a REJECTED STORED credential records the dedicated
        // marker bound to the EXACT rejected value's digest — a later
        // result for a PRIOR value can never mark a newer credential,
        // and a credential replacement automatically unblocks (the
        // digest no longer matches). A one-time (non-stored) value's
        // rejection marks NOTHING: the stored credential is innocent.
        const isRejectedSavedCredential = this.isRejectedSavedCredential(
          credential,
          result
        );
        if (isRejectedSavedCredential) {
          // P03: the KEYED verifier (HMAC over the value with the
          // account encryption key) — never a bare unkeyed, truncated
          // password hash an attacker with DB access could brute-force.
          const rejectedDigest =
            await SocialAccountModule.credentialVerifierDigest(
              credential.password
            );
          await accountModule.recordLoginFailure(
            credential.accountId,
            `${SocialAccountModule.WRONG_CREDENTIAL_SAVED_REASON}:${rejectedDigest}`,
            { siteId: site.siteId }
          );
        } else if (
          result.outcome === "wrong_credential" ||
          result.reasonCode === "wrong_password"
        ) {
          // A one-time value was rejected — no ledger entry at all.
        } else {
          await accountModule.recordLoginFailure(
            credential.accountId,
            failureReason,
            { siteId: site.siteId }
          );
        }
      }
      // A-FR-16: safety failures in the password-field family NEVER
      // return as a plain `failed` — the user takes over via handoff.
      const SAFETY_FAILURE_REASONS = new Set([
        "password_field_unsafe",
        "password_field_visible",
        "password_field_mutated",
        "ambiguous_password_field",
        "sensitive_field_visible",
        "insecure_page",
        "unexpected_field_change",
        "challenge_2fa",
        "wrong_password",
        "captcha_in_form",
      ]);
      if (
        result.outcome === "wrong_credential" ||
        result.outcome === "challenge" ||
        (result.reasonCode != null &&
          SAFETY_FAILURE_REASONS.has(result.reasonCode))
      ) {
        // A-FR-09: hand off with a clear reason; never retry automatically.
        // E18/A-FR-09: the dialog reason matches the failure.
        const handoffReason = BrowserCredentialLoginService.handoffReasonForFill(
          result
        );
        await browserModule
          .requestHandoff(input.sessionId, handoffReason)
          .catch(() => undefined);
        return {
          status: "handoff_required",
          ...(credential.accountId !== null ? { accountId: credential.accountId } : {}),
          siteId: site.siteId,
          reasonCode: result.reasonCode ?? undefined,
        };
      }
      return {
        status: "failed",
        siteId: site.siteId,
        reasonCode: result.reasonCode ?? "login_outcome_unknown",
      };
    } finally {
      // The credential copy in this frame dies with the call; nothing is
      // captured, logged, or persisted along the way.
    }
  }

  /**
   * Fill from the password-field card only when no sign-in tool joined it.
   * The tool fills once, with its own intent (login or register).
   */
  private finishOfferedCredential(
    input: {
      readonly sessionId: string;
      readonly conversationId: string;
      readonly origin: string;
    },
    requestId: string,
    submitted: CredentialCardSubmission
  ): Promise<void> {
    if (registry.wasAdopted(requestId)) {
      console.log(
        `[browser-sign-in-card] offer handed to sign-in session=${input.sessionId}`
      );
      return Promise.resolve();
    }
    return this.applyOfferedCredential(input, submitted);
  }
}

function safeParseRecipe(raw: string): {
  version: 1;
  formAction: string | null;
  steps: Array<{
    usernameField: string | null;
    passwordField: string | null;
    submitVia: "form" | "enter";
  }>;
} | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as { steps?: unknown }).steps)
    ) {
      return parsed as {
        version: 1;
        formAction: string | null;
        steps: Array<{
          usernameField: string | null;
          passwordField: string | null;
          submitVia: "form" | "enter";
        }>;
      };
    }
    return null;
  } catch {
    return null;
  }
}

type SignInPageGate =
  | { readonly ok: false; readonly result: BrowserSignInResult }
  | { readonly ok: true; readonly origin: string };

/**
 * Refuse sign-in before any card is posted. An insecure page fails closed.
 * A page that is not a login or registration form is already signed in.
 */
function gateSignInPage(
  input: BrowserSignInInput,
  origin: string | null | undefined,
  observation: {
    readonly url?: string;
    readonly notices?: ReadonlyArray<{ readonly code: string }>;
  } | undefined
): SignInPageGate {
  if (!origin || !origin.startsWith("https://")) {
    return { ok: false, result: { status: "failed", reasonCode: "insecure_page" } };
  }
  if (!observation) {
    return { ok: false, result: { status: "failed", reasonCode: "observation_unavailable" } };
  }
  const pageUrl = observation.url ?? origin;
  const page = URL.parse(pageUrl);
  const route = page?.hash.startsWith("#/") ? page.hash.slice(1) : page?.pathname ?? "";
  if (input.intent === "login" && /(?:^|\/)(?:sign[-_]?up|register|create[-_]?account)\/?$/i.test(route)) {
    return { ok: false, result: { status: "failed", reasonCode: "form_not_found" } };
  }
  if (
    input.intent !== "register" &&
    !pageIsLoginWall({ url: pageUrl, notices: observation?.notices })
  ) {
    console.log(
      `[browser-sign-in-card] skipped already signed in session=${input.sessionId} url=${pageUrl}`
    );
    return {
      ok: false,
      result: { status: "already_signed_in", reasonCode: "already_signed_in" },
    };
  }
  return { ok: true, origin };
}

let defaultService: BrowserCredentialLoginService | null = null;

export function getDefaultBrowserCredentialLoginService(): BrowserCredentialLoginService {
  if (!defaultService) {
    defaultService = new BrowserCredentialLoginService();
  }
  return defaultService;
}

async function hasSavedAccountsForOrigin(origin: string): Promise<boolean> {
  const matchedSite = await Promise.resolve(
    getDefaultBrowserSiteModule().matchByUrl(origin)
  ).catch(() => null);
  if (!matchedSite) {
    return false;
  }
  const accounts = await new SocialAccountModule()
    .getAccountsForSite(matchedSite.siteId, {
      requireAiOptIn: true,
      platformId: matchedSite.siteId,
    })
    .catch(() => []);
  return accounts.length > 0;
}

function fillModeOf(intent: BrowserSignInInput["intent"]): "login" | "register" {
  return intent === "login" ? "login" : "register";
}

/** Never switch a bound session or override a conflicting username implicitly. */
function preferredLoginAccount(
  input: BrowserSignInInput,
  boundId: number,
  candidates: readonly { id: number; user: string }[]
): { id: number; user: string } | undefined {
  if (input.accountId) {
    return candidates.find((candidate): boolean => candidate.id === input.accountId);
  }
  const preferred = boundId
    ? candidates.find((candidate): boolean => candidate.id === boundId)
    : candidates.length === 1 ? candidates[0] : undefined;
  const hint = input.usernameHint?.trim();
  return hint && hint !== preferred?.user ? undefined : preferred;
}
