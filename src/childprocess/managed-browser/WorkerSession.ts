import * as crypto from "node:crypto";
import * as fs from "node:fs";
import type { z } from "zod";
import {
  MANAGED_BROWSER_PROTOCOL_VERSION,
  MANAGED_BROWSER_SCREENSHOT_POLICY,
  MANAGED_BROWSER_TIMEOUTS,
} from "@/config/managedBrowser";
import type {
  AuthenticationAssessment,
  BrowserObservation,
  ManagedBrowserErrorCode,
  ManagedBrowserSessionState,
} from "@/entityTypes/managedBrowserTypes";
import type {
  BrowserActionProgram,
  ManagedBrowserInboundMessage,
  WorkerLoginRecipe,
  ManagedBrowserOutboundMessage,
} from "@/schemas/worker/managedBrowser";
import { authenticationAssessmentSchema } from "@/schemas/worker/managedBrowser";
import {
  buildDefaultLaunchPolicy,
  composeLaunchArgs,
  validateFingerprint,
} from "@/childprocess/managed-browser/BrowserFingerprintPolicy";
import type { FingerprintSelfTestEvidence } from "@/entityTypes/managedBrowserTypes";
import {
  convertCookieBatch,
  fromCapturedCookies,
  matchesDomainSuffix,
  type CapturedBrowserCookie,
} from "@/childprocess/managed-browser/cookieTransfer";
import {
  assertCommandAllowed,
  ManagedBrowserRuntime,
} from "@/childprocess/managed-browser/ManagedBrowserRuntime";
import {
  buildObservation,
  type ObservationPageLike,
} from "@/childprocess/managed-browser/BrowserObservationService";
import { PageReferenceRegistry } from "@/childprocess/managed-browser/PageReferenceRegistry";
import { LoginFormFiller } from "@/childprocess/managed-browser/LoginFormFiller";

import type {
  ExecutorElementHandle,
  ExecutorPageLike,
} from "@/childprocess/managed-browser/BrowserActionExecutor";
import { BrowserActionExecutor } from "@/childprocess/managed-browser/BrowserActionExecutor";
import { YouTubeBrowserAdapter } from "@/childprocess/managed-browser/adapters/YouTubeBrowserAdapter";
import { PublicBrowserAdapter } from "@/childprocess/managed-browser/adapters/PublicBrowserAdapter";
import { GenericSignInAdapter } from "@/childprocess/managed-browser/adapters/GenericSignInAdapter";
import type {
  DetectedChallenge,
  PlatformBrowserAdapter,
} from "@/childprocess/managed-browser/adapters/PlatformBrowserAdapter";
import {
  clearTrustedSecrets,
  redactSecrets,
  registerTrustedSecret,
  sanitizeScriptResult,
  sanitizeWorkerText,
  toSafeErrorMessage,
  truncateText,
} from "@/childprocess/managed-browser/ResultSanitizer";
import { windowTitleMarkerScript } from "@/childprocess/managed-browser/WindowTitleMarker";
import {
  revealManagedBrowserWindow,
  revealWindowsProcessWindow,
  type RevealWindowOptions,
} from "@/childprocess/managed-browser/BrowserWindowReveal";

/**
 * Managed-browser worker session (technical design §4 worker column).
 *
 * ONE session per disposable utility process. Owns the Puppeteer Browser, its
 * single controlled page, the reference registry, and the runtime state
 * machine. NEVER imports a Model/Module, Electron `app`, or `safeStorage`;
 * never touches the database; never decides approvals.
 *
 * Cookie payloads exist only inside START_SESSION handling and the private
 * REFRESHED_COOKIES send — never in logs or errors.
 */

// Structural Puppeteer types (kept local so tests can fake them).

/** Structural Puppeteer Frame: enough to identify the MAIN frame. */
export interface PuppeteerFrameLike {
  /** Main frame returns null; sub-frames return their parent. */
  parentFrame?(): PuppeteerFrameLike | null;
}

export interface PuppeteerDialogLike {
  dismiss(): Promise<void>;
}

export interface PuppeteerPopupLike {
  close(): Promise<void>;
}

export interface PuppeteerDownloadLike {
  cancel(): Promise<void>;
}

export interface PuppeteerPageLike
  extends ObservationPageLike,
    ExecutorPageLike {
  /**
   * R05/M-FR-13: an early init script (the AI window-title marker
   * re-applies on every document load). Optional — the real Puppeteer
   * page provides it; fakes may omit it.
   */
  evaluateOnNewDocument?: (script: string) => Promise<unknown>;
  /** Main-frame + sub-frame navigation events (used to invalidate refs). */
  on(
    event: "framenavigated",
    listener: (frame: PuppeteerFrameLike) => void
  ): unknown;
  /** Browser-created states (GAP-13): deny-by-default policies. */
  on(event: "dialog", listener: (dialog: PuppeteerDialogLike) => void): unknown;
  on(event: "popup", listener: (popup: PuppeteerPopupLike) => void): unknown;
  on(
    event: "download",
    listener: (download: PuppeteerDownloadLike) => void
  ): unknown;
  screenshot(options?: {
    type?: "jpeg" | "png";
    quality?: number;
  }): Promise<Uint8Array>;
  authenticate?(credentials: {
    username: string;
    password: string;
  }): Promise<void>;
  close(): Promise<void>;
  bringToFront(): Promise<void>;
  /** Present on real Puppeteer pages; fakes may omit it. */
  createCDPSession?: () => Promise<{
    send(method: string, params?: Record<string, unknown>): Promise<unknown>;
    detach(): Promise<void>;
  }>;
}

export interface PuppeteerContextLike {
  setCookie(cookie: Record<string, unknown>): Promise<void>;
  cookies(): Promise<CapturedBrowserCookie[]>;
  close(): Promise<void>;
}

export interface PuppeteerBrowserLike {
  /** Chrome process crash/close notification (GAP-06 containment). */
  on(event: "disconnected", listener: () => void): unknown;
  newPage(): Promise<PuppeteerPageLike>;
  pages(): Promise<PuppeteerPageLike[]>;
  close(): Promise<void>;
  defaultBrowserContext(): PuppeteerContextLike;
  process(): { pid: number | undefined } | null;
}

export interface LaunchBrowserOptions {
  readonly executablePath: string;
  readonly headless: false;
  readonly userDataDir: string;
  readonly args: readonly string[];
  readonly defaultViewport: { readonly width: number; readonly height: number };
  readonly env?: Record<string, string>;
}

export type LaunchBrowserFn = (
  options: LaunchBrowserOptions
) => Promise<PuppeteerBrowserLike>;

export interface WorkerSessionDeps {
  readonly sessionId: string;
  readonly sessionNonce: string;
  readonly send: (message: ManagedBrowserOutboundMessage) => void;
  readonly launchBrowser?: LaunchBrowserFn;
  readonly now?: () => number;
  /**
   * Shared monotonic sequence allocator (§8.4). Heartbeats and session
   * replies MUST draw from ONE counter: the client drops any message whose
   * sequence is ≤ the last observed value, so split counters race with the
   * heartbeat timer and genuine replies get discarded as stale.
   */
  readonly nextSequence?: () => number;
}

type StartSessionPayload = Extract<
  ManagedBrowserInboundMessage,
  { type: "START_SESSION" }
>;

export class WorkerSession {
  public readonly sessionId: string;
  private readonly sessionNonce: string;
  private readonly send: (message: ManagedBrowserOutboundMessage) => void;
  private readonly launch: LaunchBrowserFn | undefined;
  private readonly now: () => number;
  private readonly nextSequence: (() => number) | undefined;
  private readonly runtime: ManagedBrowserRuntime;
  private readonly registry =
    new PageReferenceRegistry<ExecutorElementHandle>();
  private readonly executor = new BrowserActionExecutor();
  private readonly loginFiller = new LoginFormFiller();
  private adapter: PlatformBrowserAdapter =
    new YouTubeBrowserAdapter();

  private browser: PuppeteerBrowserLike | null = null;
  private page: PuppeteerPageLike | null = null;
  private platformDefinition: StartSessionPayload["platform"] | null = null;
  private storagePolicy: StartSessionPayload["storagePolicy"] | null = null;
  private executableVersion = "";
  private cancelled = false;
  private currentRunActionsAbort: AbortController | null = null;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private sequence = 0;
  /** GAP-05: redirect storms emit ONE challenge — dedupe by kind+origin. */
  private lastChallengeKey: string | null = null;
  private lastChallengeAtEpochMs = 0;
  /**
   * False-positive challenge detections dismissed after visual screenshot check,
   * keyed by `${kind}|${origin}${pathname}` -> expiry epoch ms (60s TTL).
   */
  private readonly dismissedChallenges = new Map<string, number>();
  private startChallengePending = false;
  /**
   * E13/D-FR-16: URL keys (origin+path+query+fragment) observed as link
   * hrefs since the last navigation — the worker-side navigation gate
   * authorizes a goto only against these, the current page, or the same
   * key.
   */
  private observedUrlKeys = new Set<string>();
  /** E15/D-FR-26: input-dispatch state of the IN-FLIGHT program. */
  private currentDispatchFlag: { inputDispatched: boolean } | null = null;

  constructor(deps: WorkerSessionDeps) {
    this.sessionId = deps.sessionId;
    this.sessionNonce = deps.sessionNonce;
    this.send = deps.send;
    this.nextSequence = deps.nextSequence;
    this.launch = deps.launchBrowser;
    this.now = deps.now ?? Date.now;
    this.runtime = new ManagedBrowserRuntime("starting");
    this.adapter = this.withChallengeSuppression(this.adapter);
  }

  public get state(): ManagedBrowserSessionState {
    return this.runtime.getState();
  }

  // -----------------------------------------------------------------------
  // START_SESSION
  // -----------------------------------------------------------------------

  public async startSession(payload: StartSessionPayload): Promise<void> {
    if (this.browser) {
      this.emitError(
        payload.requestId,
        "action_not_allowed",
        "session already started"
      );
      return;
    }
    this.platformDefinition = payload.platform;
    this.adapter = this.createAdapterForPlatform(payload.platform);
    this.storagePolicy = payload.storagePolicy;
    this.executableVersion = payload.executable.version;
    try {
      this.runtime.transition("validating_fingerprint");

      const { launchPolicy, proxy, storagePolicy } = payload;
      const proxyServer =
        proxy && proxy.mode !== "direct"
          ? `${proxy.mode}://${proxy.host}:${proxy.port}`
          : null;
      const diskCacheDir = storagePolicy.persistentCache.enabled
        ? storagePolicy.persistentCache.cachePath
        : null;
      const args = composeLaunchArgs(launchPolicy, {
        userDataDir: storagePolicy.temporaryProfilePath,
        diskCacheDir,
        proxyServer,
        // R05/M-FR-13: concurrent sessions tile/offset.
        ...(payload.windowLayout
          ? { windowPosition: payload.windowLayout.position }
          : {}),
      });
      const launch = this.launch ?? defaultLaunchBrowser;
      const browser = await launch({
        executablePath: payload.executable.path,
        headless: false,
        userDataDir: storagePolicy.temporaryProfilePath,
        args,
        defaultViewport: {
          width: launchPolicy.viewport.width,
          height: launchPolicy.viewport.height,
        },
        env: launchPolicy.timezoneId
          ? { ...envRecord(), TZ: launchPolicy.timezoneId }
          : envRecord(),
      });
      this.browser = browser;
      browser.on("disconnected", () => {
        void this.handleChromeDisconnected();
      });

      const pages = await browser.pages();
      this.page = pages[0] ?? (await browser.newPage());
      this.watchPageNavigations(this.page);
      // Headed Chrome can come up with no visible window (Windows
      // SW_HIDE from the launcher). Show it without stealing focus;
      // handoff and "Open browser" raise it.
      await this.revealBrowserWindow(this.page, false);
      // R05/M-FR-13: the OS window title names the AI controller. The
      // marker re-applies on every document load (the page's own scripts
      // can overwrite it afterwards — a best-effort label, not a
      // security control).
      if (payload.windowLayout?.aiWindowTitle && this.page.evaluateOnNewDocument) {
        // C04/M-FR-13: the marker is IDEMPOTENT — the old plain
        // concatenation grew "[AI] [AI] ..." on every document load, and
        // the marker never left the title after a takeover.
        const markerScript = windowTitleMarkerScript("[AI]");
        await this.page.evaluateOnNewDocument(markerScript);
        await this.page.evaluate(markerScript).catch(() => undefined);
      }
      if (
        proxy &&
        proxy.mode !== "direct" &&
        proxy.username &&
        this.page.authenticate
      ) {
        // Proxy credentials go through CDP auth — never argv (design §12.1).
        await this.page.authenticate({
          username: proxy.username,
          password: proxy.password ?? "",
        });
      }
      // C-FR-10/R04: the worker NEVER steals focus — a launch must not
      // yank the user's foreground window. The user focuses the task
      // window deliberately (BROWSER_TASK_FOCUS_WINDOW request path).

      if (storagePolicy.persistentCache.enabled) {
        this.send({
          ...this.base(`evt-cache-open-${this.sessionNonce}`),
          type: "CACHE_OPENED",
          scopeToken: storagePolicy.persistentCache.scopeToken,
          namespace: storagePolicy.persistentCache.namespace,
        });
      }

      // --- Fingerprint self-test BEFORE any platform navigation (§11.2) ---
      const evidence = await this.collectSelfTestEvidence();
      const validation = validateFingerprint({
        descriptor: payload.executable,
        launchPolicy,
        evidence,
        composedArgs: args,
      });
      if (validation.result !== "pass") {
        await this.dispose("fingerprint_mismatch");
        this.emitError(
          payload.requestId,
          "fingerprint_mismatch",
          validation.reasonCodes.join(",")
        );
        return;
      }

      // --- Apply cookies BEFORE first platform navigation (FR-COOKIE-012) ---
      this.runtime.transition("applying_session");
      const batch = convertCookieBatch(payload.cookies);
      const context = this.browser.defaultBrowserContext();
      let appliedCount = 0;
      let rejectedCount = batch.rejectedCount;
      for (const cookie of batch.accepted) {
        try {
          await context.setCookie(cookie as unknown as Record<string, unknown>);
          appliedCount++;
        } catch {
          rejectedCount++;
        }
      }

      // --- Navigate to the platform verification URL ---
      this.runtime.transition("verifying_login");
      await this.page.goto(this.adapter.verificationUrl, {
        /**
         * Puppeteer's option key is `timeout` — `timeoutMs` is ignored and
         * the (smaller) page default would win. A no-cookie fresh Chrome
         * profile against the real platform can take longer than 30s, and
         * the rejected navigation used to be misclassified (see catch) as
         * browser_dependency_missing, failing the whole start (R09-family
         * parity gap caught by the AIFETCHLY_MB_E2E journey).
         */
        timeout: MANAGED_BROWSER_TIMEOUTS.initialVerificationMs,
        waitUntil: "domcontentloaded",
      });
      const assessment = await this.adapter.assessAuthentication(this.page);

      switch (assessment.state) {
        case "authenticated": {
          await this.captureAndSendRefreshedCookies(payload.requestId);
          this.runtime.transition("ready");
          // P0-5: bump from the REGISTRY's own revision — runtime.pageRevision
      // never advances, so the old form reused revisions after handoffs.
      this.registry.reset(this.registry.currentRevision + 1);
          this.send({
            ...this.base(payload.requestId),
            type: "SESSION_READY",
            fingerprintResult: "pass",
            fingerprintReasonCodes: [],
            appliedCookieCount: appliedCount,
            rejectedCookieCount: rejectedCount,
            assessment: toTransportAssessment(assessment),
            identity: {
              sessionId: this.sessionId,
              sessionNonce: this.sessionNonce,
              workerPid: process.pid,
              browserPid: this.browser.process()?.pid ?? 0,
              executableSha256: this.computeExecutableFingerprint(
                payload.executable.path
              ),
              executableVersion: payload.executable.version,
              launchedAtEpochMs: this.now(),
            },
          });
          return;
        }
        case "unauthenticated":
        case "unknown": {
          // Same-context manual login handoff (FR-HANDOFF-001).
          // F10: stay in login_required (non-user-control) so the
          // automated sign-in flow (browser_sign_in) can run.
          this.runtime.transition("login_required");
          this.send({
            ...this.base(payload.requestId),
            type: "LOGIN_REQUIRED",
            reasonCode:
              assessment.state === "unauthenticated"
                ? "unauthenticated"
                : "verification_unknown",
          });
          return;
        }
        case "challenge": {
          this.startChallengePending = true;
          this.runtime.transition("challenge_detected");
          const challengeId = `ch_${crypto.randomUUID().slice(0, 12)}`;
          this.send({
            ...this.base(`evt-challenge-${challengeId}`),
            type: "CHALLENGE_DETECTED",
            challengeId,
            origin: new URL(this.page.url()).origin,
            kind: assessment.challenge,
            flowClassification: "login",
            evidenceCodes: ["login_challenge_assessment"],
            providerInputAvailable: false,
          });
          this.runtime.transition("handoff");
          this.send({
            ...this.base(payload.requestId),
            type: "HANDOFF_REQUIRED",
            reason: "captcha_sensitive_flow",
            challenge: {
              challengeId,
              kind: assessment.challenge,
              evidenceCodes: ["login_challenge_assessment"],
            },
          });
          return;
        }
        default:
          await this.dispose("verification_failed");
          this.emitError(payload.requestId, "internal_error", "bad assessment");
      }
    } catch (error) {
      await this.dispose("start_failed");
      this.emitError(
        payload.requestId,
        "browser_dependency_missing",
        toSafeErrorMessage(error)
      );
    }
  }

  // -----------------------------------------------------------------------
  // Commands
  // -----------------------------------------------------------------------

  public async observe(requestId: string): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    try {
      const observation = await this.buildObservation(page);
      this.send({
        ...this.base(requestId),
        type: "OBSERVATION_RESULT",
        observation: {
          ...observation,
          elements: [...observation.elements],
          notices: [...observation.notices],
        },
      });
    } catch (error) {
      this.emitError(requestId, "internal_error", toSafeErrorMessage(error));
    }
  }

  public async runActions(
    requestId: string,
    program: BrowserActionProgram
  ): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    this.startChallengePending = false;
    if (this.runtime.getState() === "ready") {
      this.runtime.transition("running");
    }
    const abort = new AbortController();
    this.currentRunActionsAbort = abort;
    try {
      const dispatchFlag = { inputDispatched: false };
      this.currentDispatchFlag = dispatchFlag;
      let dispatchedSteps = 0;
      const outcome = await this.executor.executeProgram(program, {
        page,
        registry: this.registry,
        navigation: {
          publicBrowsing: this.platformDefinition?.platformId === 0,
          // E01/F23: the E2E launch permits the loopback HTTP fixtures
          // (the network guard already constrains the app to loopback);
          // production/dev builds never define AIFETCHLY_E2E.
          allowLoopbackFixtures: process.env.AIFETCHLY_E2E === "1",
          allowedOrigins: [
            ...this.adapter.allowedOrigins,
            ...this.adapter.loginOrigins,
          ],
        },
        dispatchFlag,
        onLeaf: (info) => {
          // E15/D-FR-26: stream dispatch state so the module's step-timeout
          // path can classify known no-effect vs unknown.
          dispatchedSteps++;
          this.send({
            ...this.base(`evt-progress-${this.now()}`),
            type: "ACTION_PROGRESS",
            phase: "acting",
            completedSteps: dispatchedSteps,
            totalSteps: null,
            messageCode: 'e15-dispatch',
            inputDispatched: info.inputDispatched,
          });
        },
        // E13/D-FR-16: once an observation has harvested links, the
        // worker-side gate authorizes a goto only against observed link URLs
        // and the current page. Before any links have been observed (e.g. the
        // initial startSession navigation to requestedStartUrl), the allowlist
        // check in evaluateNavigationTarget governs.
        observedUrlKeys: this.activeObservedUrlKeys(),
        currentPageKey: ((): string | null => {
          try {
            const u = new URL(page.url());
            return `${u.origin}${u.pathname}${u.search}${u.hash}`;
          } catch {
            return null;
          }
        })(),
        shouldCancel: () => this.cancelled || abort.signal.aborted,
        now: this.now,
      });
      // B06/D-FR-11 (design 7.1): the challenge probe runs BEFORE the
      // next-step observation is built. A challenge landing after a
      // normal action must be delivered as a HANDOFF-state observation —
      // never as a ready page the runner could choose another action on.
      const challenge =
        outcome.stopCode === "handoff_required"
          ? null
          : await this.adapter.detectChallenge(page).catch(() => null);
      let observation: BrowserObservation | null = null;
      if (
        outcome.stopCode === null || outcome.stopCode === "completed"
      ) {
        try {
          observation = await this.buildObservation(
            page,
            challenge ? "handoff" : "ready"
          );
        } catch {
          observation = null;
        }
      }
      // E13/D-FR-16: harvest observed link URLs for the worker-side gate.
      if (observation) {
        if (this.observedUrlKeys.size > 500) {
          this.observedUrlKeys.clear();
        }
        for (const el of observation.elements) {
          const href = el.href_full;
          if (href) {
            try {
              const u = new URL(href);
              this.observedUrlKeys.add(
                `${u.origin}${u.pathname}${u.search}${u.hash}`
              );
            } catch {
              /* unparsable hrefs are skipped */
            }
          }
        }
      }
      // F07: the dispatched action's evidence is NEVER lost — the
      // ACTION_RESULT (effect, per-step results, stopCode, extracted)
      // is emitted BEFORE the challenge early-return, so a challenge
      // that appears afterwards cannot swallow the outcome.
      this.send({
        ...this.base(requestId),
        type: "ACTION_RESULT",
        effect: outcome.effect,
        pageRevision: outcome.pageRevision,
        results: [...outcome.results],
        stopCode: outcome.stopCode,
        ...(outcome.extracted.length > 0
          ? { extracted: [...outcome.extracted] }
          : {}),
        observation: observation
          ? {
              ...observation,
              elements: [...observation.elements],
              notices: [...observation.notices],
            }
          : null,
      });
      // GAP-05: the challenge EVENTS follow the ACTION_RESULT (the
      // outcome is never swallowed), but the probe already ran BEFORE the
      // observation — the result's observation state is "handoff" and the
      // session does NOT go ready (the early-return skips that).
      if (
        outcome.stopCode !== "handoff_required" &&
        (await this.detectAndReportChallenge(challenge))
      ) {
        return;
      }
      if (outcome.stopCode === "handoff_required") {
        this.runtime.transition("handoff");
        this.send({
          ...this.base(requestId),
          type: "HANDOFF_REQUIRED",
          // Structured reason from the triggering action (review fix: was
          // hardcoded to password_field for every handoff path).
          reason:
            (outcome.handoffReason as "password_field") ?? "password_field",
          challenge: null,
        });
      } else if (this.runtime.getState() === "running") {
        this.runtime.transition("ready");
      }
    } catch (error) {
      this.emitError(requestId, "internal_error", toSafeErrorMessage(error));
    } finally {
      this.currentRunActionsAbort = null;
        this.currentDispatchFlag = null;
    }
  }

  private activeObservedUrlKeys(): ReadonlySet<string> | undefined {
    return this.observedUrlKeys.size > 0 ? this.observedUrlKeys : undefined;
  }

  /**
   * GAP-12 (design §16): privileged page-context script execution.
   * The source runs as PAGE JavaScript ONLY (page.evaluate) — Node,
   * Electron, filesystem, and Puppeteer APIs are structurally
   * unreachable. Bounded window, redacted + budgeted result, and every
   * reference invalidated afterwards (the script may mutate the DOM).
   */
  public async evaluateScript(
    requestId: string,
    source: string,
    timeoutMs: number
  ): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    const state = this.runtime.getState();
    if (state !== "ready" && state !== "running") {
      this.emitError(
        requestId,
        "action_not_allowed",
        "script requires a ready session"
      );
      return;
    }
    const startedAt = this.now();
    try {
      const result = await Promise.race([
        page.evaluate<unknown>(source),
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), timeoutMs).unref?.()
        ),
      ]);
      if (result === null && this.now() - startedAt >= timeoutMs) {
        // TODO-MSB-009: a timed-out script may STILL be running in the page.
        // Invalidate every reference and mark the page revision so nothing
        // stale executes against a mutated DOM afterwards.
        this.registry.reset(this.registry.currentRevision + 1);
        this.send({
          ...this.base(requestId),
          type: "EVALUATE_SCRIPT_RESULT",
          ok: false,
          resultSummary: null,
          resultBytes: 0,
          truncated: false,
        });
        return;
      }
      // TODO-MSB-009: storage/cookie/token-typed results are REJECTED,
      // and the shape is depth/array bounded before any redaction.
      const shaped = sanitizeScriptResult(result);
      if (!shaped.ok) {
        this.emitError(requestId, "result_too_large", shaped.reasonCode);
        return;
      }
      const redacted = redactSecrets(shaped.value);
      let serialized: string;
      try {
        serialized = JSON.stringify(redacted) ?? "null";
      } catch {
        serialized = "[unserializable]";
      }
      const budget = truncateText(serialized, 4_096);
      this.registry.reset(this.registry.currentRevision + 1);
      this.send({
        ...this.base(requestId),
        type: "EVALUATE_SCRIPT_RESULT",
        ok: true,
        resultSummary: budget.text,
        resultBytes: serialized.length,
        truncated: budget.truncated,
      });
    } catch (error) {
      this.emitError(requestId, "internal_error", toSafeErrorMessage(error));
    }
  }

  public async captureScreenshot(requestId: string): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    try {
      const buffer = await page.screenshot({
        type: MANAGED_BROWSER_SCREENSHOT_POLICY.format,
        quality: MANAGED_BROWSER_SCREENSHOT_POLICY.quality,
      });
      this.send({
        ...this.base(requestId),
        type: "SCREENSHOT_RESULT",
        mimeType: `image/${MANAGED_BROWSER_SCREENSHOT_POLICY.format}`,
        // Puppeteer returns a Uint8Array. Calling toString("base64") on
        // that uses the array's comma-separated toString, which atob rejects.
        base64: Buffer.from(buffer).toString("base64").slice(0, 12_000_000),
      });
    } catch (error) {
      this.emitError(requestId, "internal_error", toSafeErrorMessage(error));
    }
  }

  public async beginHandoff(requestId: string, reason: string): Promise<void> {
    if (!this.runtime.transition("handoff", reason)) {
      this.emitError(requestId, "action_not_allowed", "cannot begin handoff");
      return;
    }
    // The dialog tells the user they control the window. Raise it now —
    // launch leaves the window unfocused, and a SW_HIDE Chrome has no
    // taskbar button until something shows it.
    if (this.page) {
      await this.revealBrowserWindow(this.page, true);
    }
    this.send({
      ...this.base(requestId),
      type: "SESSION_STATE_CHANGED",
      state: "handoff",
      reasonCode: reason,
    });
  }

  public async resumeFromHandoff(requestId: string): Promise<void> {
    if (this.runtime.getState() !== "handoff") {
      this.emitError(requestId, "action_not_allowed", "not in handoff");
      return;
    }
    this.runtime.transition("verifying_login");
    const assessment = await this.assess();
    if (assessment.state === "authenticated") {
      this.startChallengePending = false;
      this.runtime.transition("ready");
      // P0-5: bump from the REGISTRY's own revision — runtime.pageRevision
      // never advances, so the old form reused revisions after handoffs.
      this.registry.reset(this.registry.currentRevision + 1);
      this.send({
        ...this.base(requestId),
        type: "SESSION_STATE_CHANGED",
        state: "ready",
        reasonCode: "handoff_resumed",
      });
    } else {
      this.runtime.transition("handoff");
      this.send({
        ...this.base(requestId),
        type: "HANDOFF_REQUIRED",
        reason: "login_expired",
        challenge: null,
      });
    }
  }

  /**
   * Clear a heuristic challenge after visual screenshot confirmation found no
   * verification widget on screen, suppressing repeat triggers on the same page
   * for 60s and restoring ready (or re-running start auth assessment).
   */
  public async dismissFalseChallenge(
    requestId: string,
    challengeKind: string | null
  ): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    const guard = assertCommandAllowed(
      this.runtime.getState(),
      "DISMISS_FALSE_CHALLENGE"
    );
    if (!guard.ok) {
      this.emitError(requestId, guard.errorCode, "cannot dismiss challenge in current state");
      return;
    }
    this.recordDismissedChallenge(challengeKind ?? "*", page.url());
    this.lastChallengeKey = null;
    this.lastChallengeAtEpochMs = 0;

    if (this.startChallengePending) {
      this.startChallengePending = false;
      this.runtime.transition("verifying_login");
      const assessment = await this.assess();
      if (assessment.state === "authenticated") {
        await this.captureAndSendRefreshedCookies(requestId);
        this.runtime.transition("ready");
        this.registry.reset(this.registry.currentRevision + 1);
        this.send({
          ...this.base(requestId),
          type: "SESSION_STATE_CHANGED",
          state: "ready",
          reasonCode: "false_challenge_cleared",
        });
        return;
      }
      this.runtime.transition("login_required");
      this.send({
        ...this.base(requestId),
        type: "LOGIN_REQUIRED",
        reasonCode:
          assessment.state === "unauthenticated"
            ? "unauthenticated"
            : "verification_unknown",
      });
      return;
    }

    this.runtime.transition("ready");
    this.registry.reset(this.registry.currentRevision + 1);
    this.send({
      ...this.base(requestId),
      type: "SESSION_STATE_CHANGED",
      state: "ready",
      reasonCode: "false_challenge_cleared",
    });
  }

  /**
   * Manual-login verification (§13.2): NEVER a blind resume — the adapter
   * must confirm authentication; success captures + returns refreshed
   * cookies before AI control resumes.
   */
  public async verifyManualLogin(requestId: string): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    const prior = this.runtime.getState();
    const guard = assertCommandAllowed(prior, "VERIFY_MANUAL_LOGIN");
    if (!guard.ok) {
      this.emitError(requestId, "action_not_allowed", "not in manual login");
      return;
    }
    if (!this.runtime.transition("verifying_manual_login")) {
      this.emitError(requestId, "action_not_allowed", "not in manual login");
      return;
    }
    const assessment = await this.assess();
    if (assessment.state === "authenticated") {
      this.startChallengePending = false;
      await this.captureAndSendRefreshedCookies(requestId);
      this.runtime.transition("ready");
      // P0-5: bump from the REGISTRY's own revision — runtime.pageRevision
      // never advances, so the old form reused revisions after handoffs.
      this.registry.reset(this.registry.currentRevision + 1);
      this.send({
        ...this.base(requestId),
        type: "SESSION_STATE_CHANGED",
        state: "ready",
        reasonCode: "manual_login_verified",
      });
      return;
    }
    // not_verified / challenge / unknown → user keeps control in the
    // state they confirmed from (manual login or handoff).
    const restore: ManagedBrowserSessionState =
      prior === "handoff" || prior === "login_required"
        ? prior
        : "user_login_in_progress";
    this.runtime.transition(restore);
    this.send({
      ...this.base(requestId),
      type: "SESSION_STATE_CHANGED",
      state: restore,
      reasonCode:
        assessment.state === "unauthenticated"
          ? "not_verified"
          : assessment.state === "challenge"
          ? "challenge"
          : "verification_unknown",
    });
  }

  /**
   * PRD A-FR-08/16..21: privileged credential fill. The password exists
   * only inside this call; the result carries outcome + field stamps and
   * NEVER a value. Returns through LOGIN_FORM_RESULT.
   */
  public async fillLoginForm(
    requestId: string,
    input: {
      mode: "login" | "register";
      allowedDomainSuffixes: string[];
      recipe: WorkerLoginRecipe | null;
      username: string;
      password: string;
      email?: string;
      skipSiteVerificationCheck?: boolean;
    }
  ): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    // F10: the worker enforces the SAME command matrix as main — a
    // main-only pre-request guard does not protect an already accepted
    // multi-round login against a takeover.
    const guard = assertCommandAllowed(
      this.runtime.getState(),
      "FILL_LOGIN_FORM"
    );
    if (!guard.ok) {
      this.emitError(requestId, guard.errorCode, "fill blocked by session state");
      return;
    }
    try {
      // B09/A-FR-15: the ACTUAL filled credential is registered with the
      // worker's sanitizer BEFORE any fill — every observation, action
      // result, extraction, and log line this worker produces from now on
      // redacts the exact value (pattern checks cannot catch an ordinary
      // synthetic credential embedded in page text). Bounded FIFO: old
      // values age out after later fills.
      registerTrustedSecret(input.password);
      const firstStep = input.recipe?.steps[0] ?? null;
      const result = await this.loginFiller.fill(page, {
        mode: input.mode,
        allowedDomainSuffixes: input.allowedDomainSuffixes,
        recipeStep: firstStep,
        // T21: field fingerprints flow into the page function.
        usernameField: firstStep?.usernameField ?? null,
        passwordField: firstStep?.passwordField ?? null,
        username: input.username,
        password: input.password,
        // R-REG-01: the card's companion email (never logged).
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.skipSiteVerificationCheck === true
          ? { skipSiteVerificationCheck: true }
          : {}),
        // F10: every round re-checks the command matrix so a user
        // takeover mid-fill stops further credential rounds.
        shouldAbort: () =>
          !assertCommandAllowed(
            this.runtime.getState(),
            "FILL_LOGIN_FORM"
          ).ok,
      });
      // R-VERIFY-01: the bounded probe could not classify the outcome —
      // slow/proxied POST→redirect→render exceeds its window, and the
      // old behavior reported `failed` + cooldown, so the assistant
      // handed the browser to the user for a MANUAL sign-in with a
      // credential that had very likely just WORKED. Ask the SITE
      // ADAPTER before giving up: an authenticated assessment IS the
      // signed-in outcome (its cookie capture also persists the fresh
      // session exactly like the manual-login verification does).
      const verifiedResult =
        result.outcome === "unknown" &&
        result.reasonCode === "login_outcome_unknown"
          ? await this.assessFillOutcomeAfterUnknown(requestId, result)
          : result;
      this.send({
        ...this.base(requestId),
        type: "LOGIN_FORM_RESULT",
        outcome: verifiedResult.outcome,
        reasonCode: verifiedResult.reasonCode ?? null,
        // B04/A-FR-15: field-history stamps carry PAGE-AUTHORED field
        // names/ids — the same outbound scrubbing invariant (a planted
        // name never survives as-is); the 128-char wire cap is
        // re-enforced after redaction.
        filledFieldStamps: result.filledFieldStamps
          .map((stamp) => sanitizeWorkerText(stamp, 128))
          .slice(0, 16),
        // R03: recipe metadata (form action, field fingerprints) is
        // page-authored and rides the standard deep redaction before
        // emission — the same invariant as every other outbound field.
        recipe:
          result.recipe != null
            ? (redactSecrets(result.recipe) as typeof result.recipe)
            : null,
      });
    } finally {
      // A-FR-08: wipe local references to the credential.
      // E19/A-FR-08 (honest version): JavaScript strings are immutable —
      // `input.password = ""` does NOT write over the previous bytes, it
      // only drops the reference; the old string survives until GC (and
      // in a crash dump until then). The documented best-effort wipe is:
      // (1) drop EVERY reference promptly (below, plus the local copies
      // inside the fill call dying at its end), (2) never log, persist,
      // or transmit the value, and (3) prefer zero-copy credential paths
      // (CDP/autofill) where the worker never materializes the secret at
      // all. No comment here may claim byte-level overwrite — the
      // runtime cannot provide it.
      input.password = "";
      input.username = "";
      // R-REG-01: the companion email is wiped with the credential.
      if (input.email !== undefined) {
        input.email = "";
      }
    }
  }

  /**
   * R-VERIFY-01: re-classify an unclassified fill outcome with the SITE
   * ADAPTER before the main process reports a failure. Only a confirmed
   * `authenticated` assessment upgrades the result (the fresh cookies are
   * captured + sent like the manual-login verification does); challenge
   * and unauthenticated keep the original unknown outcome so the normal
   * failure bookkeeping (cooldown + honest reason) runs unchanged.
   */
  private async assessFillOutcomeAfterUnknown(
    requestId: string,
    result: Awaited<ReturnType<LoginFormFiller["fill"]>>
  ): Promise<Awaited<ReturnType<LoginFormFiller["fill"]>>> {
    if (!this.page) {
      return result;
    }
    const assessment = await this.assess().catch(() => null);
    if (assessment?.state !== "authenticated") {
      return result;
    }
    await this.captureAndSendRefreshedCookies(requestId);
    return {
      outcome: "success",
      reasonCode: "adapter_verified",
      filledFieldStamps: result.filledFieldStamps,
      ...(result.recipe != null ? { recipe: result.recipe } : {}),
    };
  }

  /**
   * F11: adopt a platform definition after a public→account bind. The
   * adapter re-targets (public → generic/account), and when requested a
   * cookie capture flows immediately — a signed_in result must carry a
   * persistent account session, not a still-public worker.
   */
  public async bindPlatform(
    requestId: string,
    payload: {
      platform: StartSessionPayload["platform"];
      captureCookies: boolean;
    }
  ): Promise<void> {
    const page = this.requirePage(requestId);
    if (!page) {
      return;
    }
    this.platformDefinition = payload.platform;
    if (
      payload.platform.platformId !== 0 &&
      payload.platform.platformId !== 2
    ) {
      this.adapter = this.withChallengeSuppression(
        new GenericSignInAdapter({
          platformId: payload.platform.platformId,
          key: payload.platform.platformName,
          allowedOrigins: payload.platform.allowedDomainSuffixes,
          loginUrl: payload.platform.loginUrl,
          verificationUrl: payload.platform.verificationUrl,
        })
      );
    }
    this.send({
      ...this.base(requestId),
      type: "SESSION_STATE_CHANGED",
      state: this.runtime.getState(),
      reasonCode: "platform_bound",
    });
    if (payload.captureCookies) {
      await this.captureAndSendRefreshedCookies(requestId);
    }
  }

  /** PRD D-FR-15a: pin/unpin an observation epoch (pending approvals). */
  public pinObservation(observationId: string): boolean {
    return this.registry.pinObservation(observationId);
  }

  public unpinObservation(observationId: string): boolean {
    return this.registry.unpinObservation(observationId);
  }

  public cancelCurrent(): void {
    // Review fix: cancelling the CURRENT request must not permanently set
    // the terminal `cancelled` flag — that bricked every later program
    // (Pause AI, CANCEL_REQUEST). Terminal cancellation stays exclusive to
    // stop(); here we only abort the in-flight run.
    this.currentRunActionsAbort?.abort();
  }

  /**
   * T24/C-FR-05: user Pause. Same safe-point abort as cancel (the program
   * stops BETWEEN actions with results of executed actions preserved), but
   * the reason travels so the module can move the session to user control
   * without ending it. Executed-but-unreported actions keep their
   * results; an action in flight when the abort lands follows D-FR-26.
   */
  public pauseCurrent(): void {
    this.currentRunActionsAbort?.abort();
  }

  /**
   * R01/C-FR-10: EXPLICIT user-requested window focus ("Open browser" on
   * the session card). The ONLY sanctioned bringToFront path — launches
   * never steal focus (C-FR-10); this exists because the user asked.
   * Best-effort: a headless page (no window) resolves silently.
   */
  public async focusWindow(): Promise<boolean> {
    // N08: the caller distinguishes a raised window from a headless/
    // closed one — false is an honest failure the IPC surfaces.
    if (!this.page) {
      return false;
    }
    return this.revealBrowserWindow(this.page, true);
  }

  /**
   * Show the headed window. Injected launchers (tests) skip the OS
   * ShowWindow call so a fake pid is never touched.
   */
  private revealBrowserWindow(
    page: PuppeteerPageLike,
    focus: boolean
  ): Promise<boolean> {
    return revealManagedBrowserWindow(page, this.revealOptions(focus));
  }

  private revealOptions(focus: boolean): RevealWindowOptions {
    const pid = this.browser?.process()?.pid;
    if (this.launch || typeof pid !== "number" || pid <= 0) {
      return { focus };
    }
    return {
      focus,
      browserPid: pid,
      osReveal: revealWindowsProcessWindow,
    };
  }

  /**
   * C04/M-FR-13: the OS-window title marker, IDEMPOTENTLY applied — the
   * script strips ANY existing marker prefix before applying the wanted
   * one, so document reloads never grow "[AI] [AI] ..." and a takeover
   * actually renames the window to the user marker. Only document.title
   * is touched (never page content).
   */
  /**
   * C04/M-FR-13: RETITLE_WINDOW — best-effort; a headless page (no
   * window) resolves silently.
   */
  public async retitleWindow(prefix: "ai" | "user"): Promise<boolean> {
    if (!this.page) {
      return false;
    }
    const marker = prefix === "user" ? "[You]" : "[AI]";
    try {
      await this.page.evaluate(
        windowTitleMarkerScript(marker)
      );
      // The in-page override re-applies "[AI] ..." on every load; a
      // takeover marker must survive navigations, so re-register it.
      if (this.page.evaluateOnNewDocument) {
        await this.page.evaluateOnNewDocument(
          windowTitleMarkerScript(marker)
        );
      }
      return true;
    } catch {
      return false;
    }
  }

  /** E15/D-FR-26: was input dispatched by the IN-FLIGHT program? */
  public isInputDispatched(): boolean {
    return this.currentDispatchFlag?.inputDispatched === true;
  }

  /**
   * E16/A-FR-03: apply an account's cookie snapshot on the LIVE session
   * (before a password fill) so a still-valid cookie session reaches
   * authenticated WITHOUT typing the password.
   */
  public async setCookies(
    requestId: string,
    cookies: readonly { domain: string; name: string; value: string; expires?: number; httpOnly?: boolean; secure?: boolean; path?: string }[]
  ): Promise<void> {
    const page = this.page;
    if (!page) {
      this.emitError(requestId, "worker_exited", "no active page");
      return;
    }
    try {
      const context = this.browser?.defaultBrowserContext();
      if (!context) {
        this.emitError(requestId, "internal_error", "no browser context");
        return;
      }
      const batch = convertCookieBatch(cookies as never);
      let applied = 0;
      for (const cookie of batch.accepted) {
        try {
          await context.setCookie(cookie as unknown as Record<string, unknown>);
          applied++;
        } catch {
          /* per-cookie failure is non-fatal */
        }
      }
      await page.goto("about:blank", { waitUntil: "load" }).catch(() => undefined);
      // Re-navigate to the verification URL so the refreshed cookie state
      // is visible (a reload of about:blank would not carry cookies).
      await page.goto(this.adapter.verificationUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      this.send({
        ...this.base(requestId),
        type: "SESSION_STATE_CHANGED",
        state: this.runtime.getState(),
        reasonCode: `cookies_applied:${applied}`,
      });
    } catch (error) {
      this.emitError(requestId, "internal_error", toSafeErrorMessage(error));
    }
  }

  public async stop(requestId: string, reason: string): Promise<void> {
    // Stop is idempotent in every state. N07/A-FR-08: the page/session
    // lifetime is over — the registered filled credentials are dropped
    // (plaintext references released).
    clearTrustedSecrets();
    this.runtime.transition("stopping", reason);
    // Orderly close: capture refreshed cookies when safe (FR-COOKIE-016).
    try {
      if (this.browser && this.page && !this.cancelled) {
        await this.captureAndSendRefreshedCookies(requestId);
      }
    } catch {
      // Cookie-capture failure must not keep Chrome alive (§8.8).
    }
    const terminal =
      reason === "cancelled"
        ? "cancelled"
        : reason === "error"
        ? "failed"
        : "completed";
    await this.dispose(reason);
    this.runtime.transition("stopped");
    this.send({
      ...this.base(requestId),
      type: "SESSION_STOPPED",
      terminalState: terminal,
      reasonCode: reason,
    });
  }

  /** Idempotent cleanup — every terminal path converges here (§8.5). */
  public async dispose(cause: string): Promise<void> {
    if (this.disposed) {
      return this.disposePromise ?? Promise.resolve();
    }
    this.disposed = true;
    this.disposePromise = this.doDispose(cause);
    return this.disposePromise;
  }

  private async doDispose(cause: string): Promise<void> {
    this.cancelCurrent();
    try {
      await this.page?.close().catch(() => undefined);
      await this.browser?.close().catch(() => undefined);
    } catch {
      /* best-effort close */
    }
    const cachePolicy = this.storagePolicy?.persistentCache;
    if (cachePolicy && cachePolicy.enabled) {
      this.send({
        ...this.base(`evt-cache-release-${cause}`),
        type: "CACHE_RELEASED",
        scopeToken: cachePolicy.scopeToken,
        namespace: cachePolicy.namespace,
      });
    }
    if (this.storagePolicy) {
      await fs.promises
        .rm(this.storagePolicy.temporaryProfilePath, {
          recursive: true,
          force: true,
        })
        .catch(() => undefined);
    }
    this.page = null;
    this.browser = null;
  }

  // -----------------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------------

  /**
   * TODO-MSB-013: privately extract the challenge site key from the live
   * page (reCAPTCHA-shaped attributes). Bounded, best-effort, and only
   * ever sent to the main process alongside CHALLENGE_DETECTED.
   */
  private async extractChallengeSiteKey(): Promise<string | null> {
    const page = this.page;
    if (!page) {
      return null;
    }
    try {
      const key = await page.evaluate<string | null>(
        `(() => {
          const el =
            document.querySelector('.g-recaptcha[data-sitekey]') ||
            document.querySelector('[data-sitekey]');
          if (!el) return null;
          const extracted = el.getAttribute('data-sitekey');
          return extracted ? extracted.slice(0, 128) : null;
        })()`
      );
      // B06 hardening: a page script that returns undefined must never
      // crash the challenge path downstream (`siteKey.length`).
      return typeof key === "string" ? key : null;
    } catch {
      return null;
    }
  }

  /**
   * GAP-05: run the adapter's challenge probe on the current page. A NEW
   * challenge (kind+origin key differs from the last report, or the dedupe
   * window lapsed) emits CHALLENGE_DETECTED + enters same-context handoff
   * and invalidates every reference; a repeat within the window (redirect
   * storm) stays silent so the user sees ONE notice.
   */
  private async detectAndReportChallenge(
    // B06: a pre-computed probe result (runActions probes BEFORE building
    // the next-step observation); omit to probe the live page.
    precomputed?: DetectedChallenge | null
  ): Promise<boolean> {
    const page = this.page;
    if (!page) {
      return false;
    }
    const detection =
      precomputed !== undefined
        ? precomputed
        : await this.adapter.detectChallenge(page).catch(() => null);
    if (!detection) {
      return false;
    }
    // TODO-MSB-013: extract the provider input (site key) PRIVATELY in the
    // worker — it never enters prompts, logs, or renderer payloads; only
    // the boolean providerInputAvailable has traveled so far, and the key
    // rides the CHALLENGE_DETECTED event as an optional private field.
    const siteKey = await this.extractChallengeSiteKey();
    const origin = extractPageOrigin(page.url());
    const key = `${detection.kind}|${origin}`;
    if (
      key === this.lastChallengeKey &&
      this.now() - this.lastChallengeAtEpochMs < 30_000
    ) {
      return true; // still challenged — no duplicate event
    }
    this.lastChallengeKey = key;
    this.lastChallengeAtEpochMs = this.now();
    const challengeId = `ch_${crypto.randomUUID().slice(0, 12)}`;
    this.registry.reset(this.registry.currentRevision + 1);
    this.runtime.transition("challenge_detected");
    this.send({
      ...this.base(`evt-challenge-${challengeId}`),
      type: "CHALLENGE_DETECTED",
      challengeId,
      origin,
      kind: detection.kind,
      flowClassification: detection.flow,
      evidenceCodes: [...detection.evidenceCodes],
      // Invariant (schema-level intent, enforced here): provider input is
      // available ONLY when a real site key was extracted — never true
      // with an empty key.
      providerInputAvailable: siteKey !== null && siteKey.length >= 8,
      ...(siteKey ? { siteKey } : {}),
    });
    this.runtime.transition("handoff");
    this.send({
      ...this.base(`evt-challenge-handoff-${challengeId}`),
      type: "HANDOFF_REQUIRED",
      reason: "captcha_sensitive_flow",
      challenge: {
        challengeId,
        kind: detection.kind,
        evidenceCodes: [...detection.evidenceCodes],
      },
    });
    return true;
  }

  /**
   * GAP-06: Chrome crashed or was closed outside our control. Report the
   * sanitized terminal state and dispose — the main process converges
   * through the supervisor's terminal path with verified orphan cleanup.
   */
  private async handleChromeDisconnected(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposePromise = this.doDispose("chrome_disconnected");
    await this.disposePromise;
    this.runtime.transition("failed");
    this.send({
      ...this.base(`evt-chrome-disconnected-${this.sessionNonce}`),
      type: "SESSION_STOPPED",
      terminalState: "failed",
      reasonCode: "chrome_disconnected",
    });
  }

  /**
   * GAP-03: renderer-driven navigations (redirects, reloads, link clicks,
   * SPA route changes that replace the document) invalidate every element
   * reference. Programmatic goto already resets the registry in the
   * executor; this watcher covers everything the model did NOT navigate.
   */
  private watchPageNavigations(page: PuppeteerPageLike): void {
    try {
      page.on("framenavigated", (frame) => {
        if (frame.parentFrame?.() != null) {
          return; // sub-frame swap: refs are main-frame scoped
        }
        this.registry.reset(this.registry.currentRevision + 1);
      });
    } catch {
      // Structural fakes without the event — nothing to watch.
    }
    // TODO-MSB-011: browser-created states are DENY-by-default AND
    // OBSERVABLE — every handled state advances a bounded counter and
    // notifies the main process so the user sees what was blocked (never a
    // silent accept of a prompt the AI did not open).
    try {
      page.on("dialog", (dialog) => {
        this.boundedStateCounts.dialog += 1;
        this.reportBoundedState("dialog");
        void dialog.dismiss().catch(() => undefined);
      });
    } catch {
      /* structural fake */
    }
    try {
      page.on("popup", (popup) => {
        this.boundedStateCounts.popup += 1;
        this.reportBoundedState("popup");
        void popup.close().catch(() => undefined);
      });
    } catch {
      /* structural fake */
    }
    try {
      page.on("download", (download) => {
        this.boundedStateCounts.download += 1;
        this.reportBoundedState("download");
        void download.cancel().catch(() => undefined);
      });
    } catch {
      /* structural fake */
    }
  }

  /** Bounded per-kind counters for the controlled-state report. */
  private readonly boundedStateCounts = {
    dialog: 0,
    popup: 0,
    download: 0,
  };
  private lastBoundedStateReportAt = 0;

  /**
   * TODO-MSB-011: surface a handled browser-created state to the main
   * process as a sanitized SESSION_STATE_CHANGED (rate-limited to 1/s so a
   * dialog storm cannot flood the channel). Counts never leave the worker;
   * only the state name + reason code travel.
   */
  private reportBoundedState(kind: "dialog" | "popup" | "download"): void {
    const now = this.now();
    if (now - this.lastBoundedStateReportAt < 1_000) {
      return;
    }
    this.lastBoundedStateReportAt = now;
    this.send({
      ...this.base(`evt-bounded-state-${kind}-${now}`),
      type: "SESSION_STATE_CHANGED",
      state: this.runtime.getState(),
      reasonCode: `browser_${kind}_blocked`,
    });
  }

  private async buildObservation(
    page: PuppeteerPageLike,
    // B06: a challenge observed on the page is delivered as "handoff",
    // never as a ready page (D-FR-11: the runner must not act on it).
    state: BrowserObservation["state"] = "ready"
  ): Promise<BrowserObservation> {
    return buildObservation({
      page,
      sessionId: this.sessionId,
      registry: this.registry,
      state,
    });
  }

  private requirePage(requestId: string): PuppeteerPageLike | null {
    if (!this.page) {
      this.emitError(requestId, "worker_exited", "no active page");
      return null;
    }
    return this.page;
  }

  private createAdapterForPlatform(
    platform: StartSessionPayload["platform"]
  ): PlatformBrowserAdapter {
    if (platform.platformId === 0) {
      return this.withChallengeSuppression(new PublicBrowserAdapter());
    }
    if (platform.platformId === 2) {
      return this.withChallengeSuppression(new YouTubeBrowserAdapter());
    }
    return this.withChallengeSuppression(
      new GenericSignInAdapter({
        platformId: platform.platformId,
        key: platform.platformName,
        allowedOrigins: platform.allowedDomainSuffixes,
        loginUrl: platform.loginUrl,
        verificationUrl: platform.verificationUrl,
      })
    );
  }

  private withChallengeSuppression(
    adapter: PlatformBrowserAdapter
  ): PlatformBrowserAdapter {
    const rawDetect = adapter.detectChallenge.bind(adapter);
    adapter.detectChallenge = async (
      page: Parameters<PlatformBrowserAdapter["detectChallenge"]>[0]
    ): Promise<DetectedChallenge | null> => {
      const detected = await rawDetect(page);
      if (detected && this.isChallengeDismissed(detected.kind, page.url())) {
        return null;
      }
      return detected;
    };
    return adapter;
  }

  private dismissedChallengeKey(kind: string, url: string): string {
    try {
      const parsed = new URL(url);
      return `${kind}|${parsed.origin}${parsed.pathname}`;
    } catch {
      return `${kind}|${url}`;
    }
  }

  private recordDismissedChallenge(kind: string, url: string): void {
    const expiresAt = this.now() + 60_000;
    const key = this.dismissedChallengeKey(kind, url);
    if (this.dismissedChallenges.size >= 32) {
      const oldest = this.dismissedChallenges.keys().next().value;
      if (oldest !== undefined) {
        this.dismissedChallenges.delete(oldest);
      }
    }
    this.dismissedChallenges.set(key, expiresAt);
  }

  private isChallengeDismissed(kind: string, url: string): boolean {
    const now = this.now();
    const specificKey = this.dismissedChallengeKey(kind, url);
    const wildcardKey = this.dismissedChallengeKey("*", url);
    const specificExpiry = this.dismissedChallenges.get(specificKey);
    if (specificExpiry !== undefined) {
      if (now < specificExpiry) return true;
      this.dismissedChallenges.delete(specificKey);
    }
    const wildcardExpiry = this.dismissedChallenges.get(wildcardKey);
    if (wildcardExpiry !== undefined) {
      if (now < wildcardExpiry) return true;
      this.dismissedChallenges.delete(wildcardKey);
    }
    return false;
  }

  private async assess(): Promise<AuthenticationAssessment> {
    if (!this.page) {
      return { state: "unknown", reasonCode: "no_page" };
    }
    return this.adapter.assessAuthentication(this.page);
  }

  private async collectSelfTestEvidence(): Promise<FingerprintSelfTestEvidence> {
    const page = this.page;
    if (!page) {
      throw new Error("no page for self-test");
    }
    await page
      .goto("about:blank", { timeout: 5_000, waitUntil: "load" })
      .catch(() => undefined);
    return page.evaluate<FingerprintSelfTestEvidence>(
      `(() => {
        const ua = navigator.userAgent;
        const chromeMatch = /Chrome\\/(\\d+)/.exec(ua);
        return {
          browserVersion: (navigator.appVersion || '').trim(),
          browserMajor: chromeMatch ? Number(chromeMatch[1]) : 0,
          userAgent: ua,
          userAgentMajor: chromeMatch ? Number(chromeMatch[1]) : null,
          platform: navigator.platform || '',
          language: navigator.language || '',
          languages: Array.from(navigator.languages || []),
          timezone: (Intl.DateTimeFormat().resolvedOptions().timeZone || ''),
          viewport: { width: window.innerWidth, height: window.innerHeight },
          screen: { width: screen.width, height: screen.height },
          webdriver: navigator.webdriver === undefined ? null : navigator.webdriver,
        };
      })()`
    );
  }

  /**
   * Capture context cookies, filter to the immutable platform definition,
   * and send the private REFRESHED_COOKIES message (§13.3).
   */
  private async captureAndSendRefreshedCookies(
    requestId: string
  ): Promise<void> {
    if (this.platformDefinition?.platformId === 0) return;
    const browser = this.browser;
    const allowedSuffixes = this.platformDefinition?.allowedDomainSuffixes;
    if (!browser || !allowedSuffixes) {
      return;
    }
    const cookies = await browser.defaultBrowserContext().cookies();
    const filtered = fromCapturedCookies(cookies).filter((cookie) =>
      matchesDomainSuffix(cookie.domain, allowedSuffixes)
    );
    if (filtered.length === 0) {
      // Empty refresh never replaces a valid snapshot — send nothing; the
      // main process keeps the last valid snapshot (FR-COOKIE-019).
      return;
    }
    this.send({
      ...this.base(`evt-refresh-${requestId}`),
      type: "REFRESHED_COOKIES",
      cookies: filtered,
    });
  }

  /**
   * Executable fingerprint: sha256 over identity metadata (path, resolved
   * version, size, mtime). A full binary hash of a ~150 MB Chrome is too
   * slow inside session start; this remains verifiable by the main process
   * against the descriptor it supplied (FR-RUNTIME-013 identity check).
   */
  private computeExecutableFingerprint(executablePath: string): string {
    try {
      const stat = fs.statSync(executablePath);
      const material = `${executablePath}|${this.executableVersion}|${stat.size}|${stat.mtimeMs}`;
      return crypto.createHash("sha256").update(material).digest("hex");
    } catch {
      return crypto.createHash("sha256").update(executablePath).digest("hex");
    }
  }

  private emitError(
    requestId: string,
    code: ManagedBrowserErrorCode,
    message: string
  ): void {
    this.send({
      ...this.base(requestId),
      type: "WORKER_ERROR",
      code,
      message: message.slice(0, 300),
    });
  }

  private base(requestId: string): {
    protocolVersion: typeof MANAGED_BROWSER_PROTOCOL_VERSION;
    sessionId: string;
    requestId: string;
    sequence: number;
  } {
    this.sequence = this.nextSequence ? this.nextSequence() : this.sequence + 1;
    return {
      protocolVersion: MANAGED_BROWSER_PROTOCOL_VERSION,
      sessionId: this.sessionId,
      requestId,
      sequence: this.sequence,
    };
  }
}

/** Default headed launch via puppeteer-extra + reviewed stealth allowlist. */
async function defaultLaunchBrowser(
  options: LaunchBrowserOptions
): Promise<PuppeteerBrowserLike> {
  const puppeteerExtra = (await import("puppeteer-extra")).default;
  const stealthFactory = (await import("puppeteer-extra-plugin-stealth"))
    .default;
  const policy = buildDefaultLaunchPolicy();
  const stealthPlugin = stealthFactory();
  // Restrict evasions to the reviewed allowlist (design §11.3).
  (
    stealthPlugin as unknown as { enabledEvasions: Set<string> }
  ).enabledEvasions = new Set(policy.enabledStealthEvasions);
  puppeteerExtra.use(stealthPlugin);
  return (await puppeteerExtra.launch({
    executablePath: options.executablePath,
    headless: options.headless,
    userDataDir: options.userDataDir,
    args: [...options.args],
    defaultViewport: options.defaultViewport,
    env: options.env,
  })) as unknown as PuppeteerBrowserLike;
}

function extractPageOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function envRecord(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
}

/** Copy a readonly domain assessment into the mutable transport shape. */
function toTransportAssessment(
  assessment: AuthenticationAssessment
): z.infer<typeof authenticationAssessmentSchema> {
  if (assessment.state === "authenticated") {
    return {
      state: "authenticated",
      evidenceCodes: [...assessment.evidenceCodes],
    };
  }
  if (assessment.state === "unauthenticated") {
    return {
      state: "unauthenticated",
      evidenceCodes: [...assessment.evidenceCodes],
    };
  }
  return { ...assessment };
}
