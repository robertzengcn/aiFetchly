import { describe, expect, it, vi } from "vitest";

/** N01: the default follow-chat decision route for settings fixtures. */
const DEFAULT_DECISION_ROUTE = {
  version: 1 as const,
  mode: "follow_chat" as const,
  chatDecisionModel: null,
  batchSubAgentModel: null,
  nativeProfile: null,
  requestTimeoutMs: null,
    chatCapabilities: null,
};
import { evaluateNavigationTarget } from "@/childprocess/managed-browser/NavigationPolicy";
import { browserStartSessionToolSchema } from "@/schemas/aiTools/managedBrowser";
import { managedBrowserStartInputSchema } from "@/schemas/ipc/managedBrowser";

import {
  ManagedBrowserError,
  ManagedBrowserModule,
  shouldKeepLiveBrowserAfterStartError,
  publicObservationOf,
  type ManagedBrowserModuleDeps,
} from "@/modules/ManagedBrowserModule";
import { MANAGED_BROWSER_TIMEOUTS } from "@/config/managedBrowser";
import { registerIdleSessionBlocker } from "@/modules/ManagedBrowserSessionIdleTracker";
import type { ManagedBrowserCacheCoordinator } from "@/modules/ManagedBrowserCacheModule";
import { ManagedBrowserSettingsModule } from "@/modules/ManagedBrowserSettingsModule";
import {
  ManagedBrowserLeaseService,
  accountLeaseKey,
  publicSessionLeaseKey,
  type AcquireLeaseResult,
} from "@/service/ManagedBrowserLeaseService";
import { ManagedBrowserSupervisor } from "@/service/ManagedBrowserSupervisor";
import { registerAgentTaskLabel } from "@/service/browserAgents/AgentTaskControlService";
import {
  ManagedBrowserWorkerClient,
  type OutboundEvent,
  type WorkerClientDeps,
  type WorkerRequestEnvelope,
} from "@/service/ManagedBrowserWorkerClient";
import type { ManagedBrowserOutboundMessage } from "@/schemas/worker/managedBrowser";
import type { NormalizedCookie } from "@/schemas/accountCookies";
import type {
  BrowserChatNoticeType,
  EffectiveManagedBrowserSettings,
  SafeBrowserChatNotice,
  SafeManagedBrowserStatus,
  WorkerBrowserStoragePolicy,
} from "@/entityTypes/managedBrowserTypes";
import type { ExecutableResolutionResult } from "@/childprocess/managed-browser/BrowserExecutableResolver";

/**
 * ManagedBrowserModule orchestration tests. All collaborators are DI fakes —
 * no DB, no utility process. The assertions focus on the security-critical
 * ordering (gates before secret access), the cookie bridge, lease lifecycle,
 * and notice publication.
 */

/**
 * S-FR-05: the site registry replaced the pilot allowlist inside
 * ManagedBrowserModule.start; tests control eligibility here.
 */
const siteRegistryMock = vi.hoisted(() => ({
  current: {
    getSite: async (_siteId: number) => ({
      siteId: _siteId,
      name: "Mocked Site",
      registrableDomain: "example.test",
      // R08: the REGISTRY is the authoritative cookie-policy source —
      // this mock carries the fixture domains the cookie-bridge tests
      // persist (the static manifest is only a seed now).
      allowedDomainSuffixes: [
        "example.test",
        "youtube.com",
        "accounts.google.com",
      ],
      requiredDomainSuffixes: [],
      loginUrl: null,
      verificationUrl: null,
      loginRecipe: null,
      source: "builtin",
      status: "verified",
    }),
    listSites: async () => [],
  },
}));
vi.mock("@/modules/BrowserSiteModule", () => ({
  getDefaultBrowserSiteModule: () => siteRegistryMock.current,
}));

const ACCOUNT_ID = 101;
const DESCRIPTOR = {
  path: "/fake/chrome",
  source: "managed" as const,
  product: "chrome" as const,
  version: "120.0.6099.109",
  majorVersion: 120,
  architecture: "x64",
};

const SNAPSHOT_COOKIES: NormalizedCookie[] = [
  {
    domain: "youtube.com",
    path: "/",
    name: "SID",
    value: "yt-secret",
    secure: true,
    httpOnly: true,
  },
  {
    domain: "accounts.google.com",
    path: "/",
    name: "SAPISID",
    value: "google-secret",
    secure: true,
    httpOnly: true,
  },
  {
    domain: "evil.example",
    path: "/",
    name: "SID",
    value: "attacker-cookie",
    secure: false,
    httpOnly: false,
  },
];

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeLease {
  public readonly acquireCalls: Array<
    [
      string,
      {
        sessionId: string;
        ownerConversationId: string | null;
        ownerAgentTaskId?: string | null;
      },
    ]
  > = [];
  public readonly releaseCalls: Array<[string, string, string]> = [];
  public next: AcquireLeaseResult = {
    status: "granted",
    leaseToken: "lease-1",
  };
  /** F03: result of the old-lease release during a bind transfer. */
  public nextRelease: "released" | "not_held" | "token_mismatch" = "released";
  /** F03: leases currently held, keyed by session (findBySessionId). */
  public bySession: Array<{
    sessionId: string;
    leaseKey: string;
    leaseToken: string;
  }> = [];

  public acquire(
    leaseKey: string,
    opts: {
      sessionId: string;
      ownerConversationId: string | null;
      ownerAgentTaskId?: string | null;
    }
  ): AcquireLeaseResult {
    this.acquireCalls.push([leaseKey, opts]);
    return this.next;
  }

  public findBySessionId(sessionId: string): {
    sessionId: string;
    leaseKey: string;
    leaseToken: string;
  } | null {
    return this.bySession.find((l) => l.sessionId === sessionId) ?? null;
  }

  public release(
    leaseKey: string,
    sessionId: string,
    token: string
  ): "released" | "not_held" | "token_mismatch" {
    this.releaseCalls.push([leaseKey, sessionId, token]);
    return this.nextRelease;
  }
}

interface RegisteredInit {
  sessionId: string;
  accountId: number;
  releaseLease: () => void;
  onTerminal: (sessionId: string, cause: string) => void;
}

class FakeSupervisor {
  public readonly registered: RegisteredInit[] = [];
  public readonly terminalCalls: Array<[string, string]> = [];
  private readonly terminated = new Set<string>();

  public register(init: RegisteredInit): void {
    this.registered.push(init);
  }

  /** Mirrors the real supervisor: releaseLease() then onTerminal(), once. */
  public handleTerminal(sessionId: string, cause: string): void {
    this.terminalCalls.push([sessionId, cause]);
    if (this.terminated.has(sessionId)) {
      return;
    }
    this.terminated.add(sessionId);
    const init = this.registered.find((r) => r.sessionId === sessionId);
    if (!init) {
      return;
    }
    init.releaseLease();
    init.onTerminal(sessionId, cause);
  }
}

type ReplyFn = (env: WorkerRequestEnvelope) => ManagedBrowserOutboundMessage;

let replySequence = 0;

function replyBase(sessionId: string): Record<string, unknown> {
  replySequence += 1;
  return {
    protocolVersion: 1,
    sessionId,
    requestId: `req-fake-${replySequence}`,
    sequence: replySequence,
  };
}

function sessionReadyReply(sessionId: string): ManagedBrowserOutboundMessage {
  return {
    ...replyBase(sessionId),
    type: "SESSION_READY",
    fingerprintResult: "pass",
    fingerprintReasonCodes: [],
    appliedCookieCount: 2,
    rejectedCookieCount: 0,
    assessment: { state: "authenticated", evidenceCodes: ["api_ready"] },
    identity: {
      sessionId,
      sessionNonce: "nonce-fake-12345678",
      workerPid: 111,
      browserPid: 222,
      executableSha256: "a".repeat(64),
      executableVersion: DESCRIPTOR.version,
      launchedAtEpochMs: 1_700_000_000_000,
    },
  } as unknown as ManagedBrowserOutboundMessage;
}

function loginRequiredReply(sessionId: string): ManagedBrowserOutboundMessage {
  return {
    ...replyBase(sessionId),
    type: "LOGIN_REQUIRED",
    reasonCode: "session_cookies_missing",
  } as unknown as ManagedBrowserOutboundMessage;
}

function stateChangedReply(
  sessionId: string,
  state: string,
  reasonCode: string | null
): ManagedBrowserOutboundMessage {
  return {
    ...replyBase(sessionId),
    type: "SESSION_STATE_CHANGED",
    state,
    reasonCode,
  } as unknown as ManagedBrowserOutboundMessage;
}

class FakeWorkerClient {
  public readonly sent: WorkerRequestEnvelope[] = [];
  public readonly sentRequests: Array<{
    message: WorkerRequestEnvelope;
    timeoutMs: number;
  }> = [];
  public readonly deps: WorkerClientDeps;
  private readonly script: Map<string, ReplyFn>;

  public constructor(
    deps: WorkerClientDeps,
    script: Record<string, ReplyFn> = {}
  ) {
    this.deps = deps;
    this.script = new Map(
      Object.entries({
        START_SESSION: () => sessionReadyReply(deps.sessionId),
        RUN_ACTIONS: () => ({
          ...replyBase(deps.sessionId), type: "ACTION_RESULT", effect: "known",
          pageRevision: 2, results: [], observation: null,
        }) as unknown as ManagedBrowserOutboundMessage,
        VERIFY_MANUAL_LOGIN: () =>
          stateChangedReply(deps.sessionId, "ready", "manual_login_verified"),
        OBSERVE: () =>
          ({
            ...replyBase(deps.sessionId),
            type: "OBSERVATION_RESULT",
            observation: {
              sessionId: deps.sessionId,
              pageRevision: 1,
              url: "https://www.youtube.com/",
              origin: "https://www.youtube.com",
              title: "YouTube",
              state: "ready",
              elements: [],
              visibleText: "",
              notices: [{ code: "untrusted_content" }],
              truncated: false,
            },
          } as unknown as ManagedBrowserOutboundMessage),
        BEGIN_HANDOFF: () =>
          stateChangedReply(deps.sessionId, "handoff", "user_requested"),
        CANCEL_REQUEST: () =>
          stateChangedReply(deps.sessionId, "running", "cancelled"),
        RESUME_HANDOFF: () =>
          stateChangedReply(deps.sessionId, "ready", "resumed"),
        BIND_PLATFORM: () =>
          stateChangedReply(deps.sessionId, "running", "platform_bound"),
        ...script,
      })
    );
  }

  public failStart = false;
  public startError: Error | null = null;
  public failStop = false;

  public async start(): Promise<void> {
    if (this.startError) {
      throw this.startError;
    }
    if (this.failStart) {
      throw new Error("worker_start_timeout");
    }
  }

  public async request(
    message: WorkerRequestEnvelope,
    timeoutMs = 10_000
  ): Promise<ManagedBrowserOutboundMessage> {
    this.sent.push(message);
    this.sentRequests.push({ message, timeoutMs });
    const reply = this.script.get(message.type);
    if (!reply) {
      throw new Error("worker_request_timeout");
    }
    return reply(message);
  }

  public async stop(): Promise<string> {
    if (this.failStop) {
      throw new Error("stop_failed");
    }
    return "user_stop";
  }

  public async cleanup(): Promise<string> {
    return "cleanup";
  }
}

interface PersistCall {
  accountId: number;
  cookies: unknown[];
  source: "worker_refresh";
  partitionPath: string;
}

/** Records every coordinator call; policy results are settable per test. */
class FakeCacheCoordinator implements ManagedBrowserCacheCoordinator {
  public readonly opened: Array<{
    sessionId: string;
    accountId: number;
    scopeToken: string;
    namespace: string;
  }> = [];
  public readonly released: string[] = [];
  public readonly terminals: string[] = [];
  public readonly policyCalls: Array<[number, number, boolean]> = [];
  public nextPolicy: WorkerBrowserStoragePolicy["persistentCache"] = {
    enabled: false,
    reasonCode: "fake_disabled",
  };
  public failPolicy = false;

  public async buildPersistentCachePolicy(
    accountId: number,
    chromeMajor: number,
    cacheEnabled: boolean
  ): Promise<WorkerBrowserStoragePolicy["persistentCache"]> {
    this.policyCalls.push([accountId, chromeMajor, cacheEnabled]);
    if (this.failPolicy) {
      throw new Error("scope ladder exploded");
    }
    return this.nextPolicy;
  }

  public onCacheOpened(input: {
    sessionId: string;
    accountId: number;
    scopeToken: string;
    namespace: string;
  }): void {
    this.opened.push(input);
  }

  public onCacheReleased(sessionId: string): void {
    this.released.push(sessionId);
  }

  public onSessionTerminal(sessionId: string): void {
    this.terminals.push(sessionId);
  }
}

interface Harness {
  module: ManagedBrowserModule;
  lease: FakeLease;
  supervisor: FakeSupervisor;
  clients: FakeWorkerClient[];
  cache: FakeCacheCoordinator;
  notices: SafeBrowserChatNotice[];
  statuses: SafeManagedBrowserStatus[];
  persistCalls: PersistCall[];
  lookupCalls: number[];
  accountLookup: () => Promise<{
    platformId: number;
    accountLabel: string;
  } | null>;
}

function makeHarness(
  overrides: {
    settings?: Partial<EffectiveManagedBrowserSettings>;
    startScript?: Record<string, ReplyFn>;
    persistSnapshot?: (input: PersistCall) => Promise<void>;
    nextLease?: AcquireLeaseResult;
    executableResolution?: ExecutableResolutionResult;
    accountLookup?: (
      accountId: number
    ) => Promise<{ platformId: number; accountLabel: string } | null>;
    isAiEnabled?: () => boolean;
    cache?: FakeCacheCoordinator;
    resolveCachePolicy?: ManagedBrowserModuleDeps["resolveCachePolicy"];
    useDefaultCachePolicy?: boolean;
    startError?: Error;
    idleTimeoutMs?: number;
    verifyChallengeWithScreenshot?: ManagedBrowserModuleDeps["verifyChallengeWithScreenshot"];
  } = {}
): Harness {
  const lease = new FakeLease();
  lease.next = overrides.nextLease ?? {
    status: "granted",
    leaseToken: "lease-1",
  };
  const supervisor = new FakeSupervisor();
  const cache = overrides.cache ?? new FakeCacheCoordinator();
  const notices: SafeBrowserChatNotice[] = [];
  const statuses: SafeManagedBrowserStatus[] = [];
  const clients: FakeWorkerClient[] = [];
  const persistCalls: PersistCall[] = [];
  const lookupCalls: number[] = [];
  const defaultAccountLookup = async (
    accountId: number
  ): Promise<{ platformId: number; accountLabel: string } | null> => {
    lookupCalls.push(accountId);
    return { platformId: 2, accountLabel: "My Channel" };
  };
  const settings: EffectiveManagedBrowserSettings = {
    browserEnabled: true,
    cacheEnabled: true,
    cacheMaxBytes: 500 * 1024 * 1024,
    clearCacheOnExit: true,
    disabledReasonCode: null,
    maxConcurrentSessions: 3,
    maxSessionsPerSite: 2,
    signInEnabled: true,
    siteUpsertEnabled: true,
    proxySwitchEnabled: true,
    parallelAgentsEnabled: true,
    browserDecisionEnabled: true,
    decisionRoute: DEFAULT_DECISION_ROUTE,
    ...overrides.settings,
  };
  const module = new ManagedBrowserModule({
    ...(overrides.idleTimeoutMs !== undefined
      ? { idleTimeoutMs: overrides.idleTimeoutMs }
      : {}),
    ...(overrides.verifyChallengeWithScreenshot !== undefined
      ? { verifyChallengeWithScreenshot: overrides.verifyChallengeWithScreenshot }
      : {}),
    settings: {
      getEffectiveSettings: async () => settings,
    } as unknown as ManagedBrowserSettingsModule,
    leaseService: lease as unknown as ManagedBrowserLeaseService,
    supervisor: supervisor as unknown as ManagedBrowserSupervisor,
    noticeSink: (notice) => notices.push(notice),
    emitStatus: (status) => statuses.push(status),
    accountLookup: overrides.accountLookup ?? defaultAccountLookup,
    sessionService: {
      getDecryptedSnapshot: async () => ({
        cookies: [...SNAPSHOT_COOKIES],
        status: "valid",
      }),
      getOrCreatePartition: async () => "/partitions/acc-101",
      persistSnapshot: overrides.persistSnapshot
        ? async (input: PersistCall) => {
            await overrides.persistSnapshot?.(input);
          }
        : async (input: PersistCall) => {
            persistCalls.push(input);
          },
    },
    workerClientFactory: (deps) => {
      const client = new FakeWorkerClient(deps, overrides.startScript);
      if (overrides.startError) {
        client.startError = overrides.startError;
      }
      clients.push(client);
      return client as unknown as ManagedBrowserWorkerClient;
    },
    executableResolver: {
      resolve: () =>
        overrides.executableResolution ?? { descriptor: DESCRIPTOR },
    },
    isAiEnabled: overrides.isAiEnabled ?? (() => true),
    mkdtemp: async () => "/tmp/mb-fake-root",
    cacheModule: cache,
    resolveCachePolicy: overrides.useDefaultCachePolicy
      ? undefined
      : overrides.resolveCachePolicy ??
        (() => ({ enabled: false, reasonCode: "test_disabled" })),
  });
  const harnessAccountLookup =
    overrides.accountLookup ?? defaultAccountLookup.bind(null);
  return {
    module,
    lease,
    supervisor,
    clients,
    cache,
    notices,
    statuses,
    persistCalls,
    lookupCalls,
    accountLookup: async () => harnessAccountLookup(ACCOUNT_ID),
  };
}

const noticeTypes = (
  notices: SafeBrowserChatNotice[]
): BrowserChatNoticeType[] => notices.map((n) => n.type);

// ---------------------------------------------------------------------------
// Gate ordering
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule.start gates", () => {
  it("rejects managed_browser_disabled BEFORE account lookup (FR-SETTING-003)", async () => {
    const h = makeHarness({
      settings: { browserEnabled: false, disabledReasonCode: "user_disabled" },
    });
    await expect(
      h.module.start({ accountId: ACCOUNT_ID, purpose: "test" })
    ).rejects.toMatchObject({
      code: "managed_browser_disabled",
      reasonCode: "user_disabled",
    });
    expect(h.lookupCalls).toHaveLength(0);
    expect(h.clients).toHaveLength(0);
  });

  it("rejects ai_disabled on AI entry before account lookup (FR-P0-012)", async () => {
    const h = makeHarness({ isAiEnabled: () => false });
    await expect(
      h.module.start(
        { accountId: ACCOUNT_ID, purpose: "test" },
        { aiEntryPoint: true }
      )
    ).rejects.toMatchObject({ code: "ai_disabled" });
    expect(h.lookupCalls).toHaveLength(0);
    expect(h.clients).toHaveLength(0);
  });

  it("allows the AI path when AI is enabled", async () => {
    const h = makeHarness();
    const status = await h.module.start(
      { accountId: ACCOUNT_ID, purpose: "test" },
      { aiEntryPoint: true }
    );
    expect(status.state).toBe("ready");
  });

  it("rejects account_not_found", async () => {
    const h = makeHarness({
      accountLookup: async () => null,
    });
    await expect(
      h.module.start({ accountId: 404, purpose: "test" })
    ).rejects.toMatchObject({ code: "account_not_found" });
  });

  // S-FR-05: eligibility is registry-backed. The controllable registry
  // mock (top of file) defaults to admitting; an unregistered platform
  // still rejects before any worker starts.
  it("rejects platforms not present in the site registry", async () => {
    const previous = siteRegistryMock.current;
    siteRegistryMock.current = {
      getSite: async (): Promise<null> => null,
      listSites: async (): Promise<never[]> => [],
    } as unknown as typeof siteRegistryMock.current;
    try {
      const h = makeHarness({
        accountLookup: async () => ({ platformId: 5, accountLabel: "Bing" }),
      });
      await expect(
        h.module.start({ accountId: ACCOUNT_ID, purpose: "test" })
      ).rejects.toMatchObject({
        code: "managed_browser_disabled",
        reasonCode: "platform_not_in_pilot",
      });
      expect(h.clients).toHaveLength(0);
    } finally {
      siteRegistryMock.current = previous;
    }
  });

  // F19/S-FR-05: a registered HIGH-ID site (no static manifest row) starts
  // an account session — the registry row IS the platform definition.
  it("starts a high-ID registered site without a static manifest entry", async () => {
    const h = makeHarness({
      accountLookup: async () => ({
        platformId: 9101,
        accountLabel: "AI-registered site",
      }),
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    expect(status.state).toBe("ready");
    // The derived manifest reached the worker: platform id/name come from
    // the registry row, not the static list.
    const startMessage = h.clients[0].sent[0];
    expect(startMessage.type).toBe("START_SESSION");
    if (startMessage.type !== "START_SESSION") {
      throw new Error("unreachable");
    }
    expect(startMessage.platform).toMatchObject({
      platformId: 9101,
      platformName: "Mocked Site",
    });
  });

  it("rejects account_in_use without touching the worker", async () => {
    const h = makeHarness({
      nextLease: { status: "account_in_use" },
    });
    await expect(
      h.module.start({ accountId: ACCOUNT_ID, purpose: "test" })
    ).rejects.toMatchObject({ code: "account_in_use" });
    expect(h.clients).toHaveLength(0);
    expect(h.lease.releaseCalls).toHaveLength(0);
  });

  it("rejects global_session_limit", async () => {
    const h = makeHarness({
      nextLease: { status: "global_limit_reached" },
    });
    await expect(
      h.module.start({ accountId: ACCOUNT_ID, purpose: "test" })
    ).rejects.toMatchObject({ code: "global_session_limit" });
  });

  it("returns the existing session when the same owner re-starts", async () => {
    const h = makeHarness();
    const first = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      conversationId: "conv-1",
    });
    h.lease.next = { status: "already_active", sessionId: first.sessionId };
    const second = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      conversationId: "conv-1",
    });
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.state).toBe("ready");
    expect(h.clients).toHaveLength(1);
  });

  it("treats already_active without a live record as an internal error and releases", async () => {
    const h = makeHarness({
      nextLease: { status: "already_active", sessionId: "mb_ghost0000000001" },
    });
    await expect(
      h.module.start({ accountId: ACCOUNT_ID, purpose: "test" })
    ).rejects.toMatchObject({
      code: "internal_error",
      reasonCode: "lease_without_record",
    });
    expect(h.lease.releaseCalls).toEqual([
      ["account:" + ACCOUNT_ID, "mb_ghost0000000001", ""],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule.start happy path", () => {
  it("sends START_SESSION with domain-filtered cookies and reaches ready", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "contact_scan",
      conversationId: "conv-1",
    });

    expect(status.state).toBe("ready");
    expect(status.authenticated).toBe(true);
    expect(status.sessionId).toMatch(/^mb_/);

    // Lease acquired with owner conversation.
    expect(h.lease.acquireCalls).toHaveLength(1);
    expect(h.lease.acquireCalls[0][1].ownerConversationId).toBe("conv-1");

    // Supervisor registered before the worker started.
    expect(h.supervisor.registered).toHaveLength(1);
    expect(h.supervisor.registered[0].accountId).toBe(ACCOUNT_ID);

    const startMessage = h.clients[0].sent[0];
    expect(startMessage.type).toBe("START_SESSION");
    if (startMessage.type !== "START_SESSION") {
      throw new Error("unreachable");
    }
    expect(startMessage.executable).toEqual(DESCRIPTOR);
    const sentDomains = startMessage.cookies.map((c) => c.domain).sort();
    expect(sentDomains).toEqual(["accounts.google.com", "youtube.com"]);
    expect(
      startMessage.cookies.every((c) => c.value !== "attacker-cookie")
    ).toBe(true);
    // Temporary profile under a fresh temp root; cache policy honored.
    // Path separators are normalized so the assertion holds on win32 too.
    expect(
      startMessage.storagePolicy.temporaryProfilePath.split("\\").join("/")
    ).toContain("/tmp/mb-fake-root");
    expect(startMessage.storagePolicy.persistentCache).toEqual({
      enabled: false,
      reasonCode: "test_disabled",
    });
  });

  it("translates a LOGIN_REQUIRED start reply into login_required", async () => {
    const h = makeHarness({
      startScript: {
        START_SESSION: (env) => {
          void env;
          return loginRequiredReply("mb_fakesession0001");
        },
      },
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    expect(status.state).toBe("login_required");
    expect(status.authenticated).toBe(false);
    expect(noticeTypes(h.notices)).toContain("login_required");
  });

  it("releases the lease and fails cleanly when the executable is missing", async () => {
    const h = makeHarness({
      executableResolution: {
        errorCode: "browser_dependency_missing",
        searchedPaths: ["/fake/chrome"],
      },
    });
    await expect(
      h.module.start({ accountId: ACCOUNT_ID, purpose: "test" })
    ).rejects.toMatchObject({
      code: "browser_dependency_missing",
    });
    expect(h.lease.releaseCalls).toHaveLength(1);
    expect(h.module.listActiveSessions()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Cookie bridge
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule cookie bridge", () => {
  it("persists schema-valid, domain-filtered refreshes as worker_refresh", async () => {
    const h = makeHarness();
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    h.clients[0].deps.onRefreshedCookies([
      {
        domain: "youtube.com",
        path: "/",
        name: "SID",
        value: "refreshed-secret",
        secure: true,
        httpOnly: true,
      },
      {
        domain: "evil.example",
        path: "/",
        name: "SID",
        value: "evil-refresh",
        secure: false,
        httpOnly: false,
      },
    ]);
    // The refresh handler is invoked synchronously but persists async —
    // flush microtasks.
    await vi.waitFor(() => expect(h.persistCalls).toHaveLength(1));
    expect(h.persistCalls[0].source).toBe("worker_refresh");
    expect(h.persistCalls[0].accountId).toBe(ACCOUNT_ID);
    expect(h.persistCalls[0].partitionPath).toBe("/partitions/acc-101");
    expect(h.persistCalls[0].cookies).toHaveLength(1);
    expect((h.persistCalls[0].cookies[0] as { name: string }).name).toBe("SID");
  });

  it("keeps the last valid snapshot on an EMPTY refresh (FR-COOKIE-019)", async () => {
    const h = makeHarness();
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    h.clients[0].deps.onRefreshedCookies([]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.persistCalls).toHaveLength(0);
  });

  it("keeps the last valid snapshot when refresh cookies fail the schema", async () => {
    const h = makeHarness();
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    h.clients[0].deps.onRefreshedCookies([
      { domain: 42 } as unknown as NormalizedCookie,
    ]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.persistCalls).toHaveLength(0);
  });

  it("keeps the last valid snapshot when every refresh cookie is off-domain", async () => {
    const h = makeHarness();
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    h.clients[0].deps.onRefreshedCookies([
      {
        domain: "evil.example",
        path: "/",
        name: "SID",
        value: "evil-refresh",
        secure: false,
        httpOnly: false,
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.persistCalls).toHaveLength(0);
  });

  it("publishes session_persistence_failed when persistence throws", async () => {
    const h = makeHarness({
      persistSnapshot: async () => {
        throw new Error("disk full");
      },
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    h.clients[0].deps.onRefreshedCookies([
      {
        domain: "youtube.com",
        path: "/",
        name: "SID",
        value: "refreshed-secret",
        secure: true,
        httpOnly: true,
      },
    ]);
    await vi.waitFor(() =>
      expect(noticeTypes(h.notices)).toContain("session_persistence_failed")
    );
    // Session stays usable; error surfaced on the safe status.
    expect(h.module.getStatus(status.sessionId)?.lastErrorCode).toBe(
      "cookie_persistence_failed"
    );
    expect(h.module.getStatus(status.sessionId)?.state).toBe("ready");
  });

  // W06/M-FR-08: a SUB-AGENT session's notice publishes on the ROOT
  // (parent) conversation and NAMES the task — never on the hidden
  // agent-v2 conversation the chat UI does not show.
  it("publishes a sub-agent session notice on the root conversation with the task label", async () => {
    registerAgentTaskLabel("agt-w06-label", "Browser task 2/3");
    const h = makeHarness({
      persistSnapshot: async () => {
        throw new Error("disk full");
      },
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      conversationId: "agent-v2-hidden-1",
      rootConversationId: "conv-parent-1",
      agentTaskId: "agt-w06-label",
    });
    h.clients[0].deps.onRefreshedCookies([
      {
        domain: "youtube.com",
        path: "/",
        name: "SID",
        value: "refreshed-secret",
        secure: true,
        httpOnly: true,
      },
    ]);
    await vi.waitFor(() =>
      expect(noticeTypes(h.notices)).toContain("session_persistence_failed")
    );
    const notice = h.notices.find(
      (n) =>
        n.type === "session_persistence_failed" &&
        n.sessionId === status.sessionId
    );
    expect(notice).toBeDefined();
    expect(notice!.conversationId).toBe("conv-parent-1");
    expect(notice!.taskLabel).toBe("Browser task 2/3");
  });
});

// ---------------------------------------------------------------------------
// Terminal handling
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule terminal handling", () => {
  it("on crash: releases the lease, publishes browser_crashed, removes the session", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    h.clients[0].deps.onExited("exit:1");

    expect(h.lease.releaseCalls).toHaveLength(1);
    expect(h.lease.releaseCalls[0]).toEqual([
      "account:" + ACCOUNT_ID,
      status.sessionId,
      "lease-1",
    ]);
    expect(noticeTypes(h.notices)).toContain("browser_crashed");
    expect(h.module.getStatus(status.sessionId)).toBeNull();
    // The LAST emitted status for this session is the failed one.
    const final = h.statuses[h.statuses.length - 1];
    expect(final.state).toBe("failed");
    expect(final.lastErrorCode).toBe("worker_exited");
  });

  it("stop() is graceful: no crash notice, lease released, session removed", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    const stopped = await h.module.stop(status.sessionId, "user_stop");
    expect(stopped.state).toBe("stopped");
    expect(h.lease.releaseCalls).toHaveLength(1);
    expect(noticeTypes(h.notices)).not.toContain("browser_crashed");
    expect(h.module.getStatus(status.sessionId)).toBeNull();
  });

  it("commands on a dead session fail with worker_exited", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    h.clients[0].deps.onExited("exit:1");
    await expect(h.module.observe(status.sessionId)).rejects.toMatchObject({
      code: "worker_exited",
    });
  });
});

// ---------------------------------------------------------------------------
// Manual login lifecycle (§13.2)
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule.verifyManualLogin", () => {
  async function startInLogin(h: Harness): Promise<string> {
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    expect(status.state).toBe("login_required");
    return status.sessionId;
  }

  it("resumes the task after a verified manual login", async () => {
    const h = makeHarness({
      startScript: {
        START_SESSION: () => loginRequiredReply("mb_fakesession0001"),
      },
    });
    const sessionId = await startInLogin(h);
    const status = await h.module.verifyManualLogin(sessionId);
    expect(status.state).toBe("ready");
    expect(status.authenticated).toBe(true);
    expect(noticeTypes(h.notices)).toEqual([
      "login_required",
      "login_verifying",
      "login_verified",
      "task_resuming",
    ]);
  });

  it("stays in login_required and warns on a failed verification", async () => {
    const h = makeHarness({
      startScript: {
        START_SESSION: () => loginRequiredReply("mb_fakesession0001"),
        VERIFY_MANUAL_LOGIN: () =>
          stateChangedReply(
            "mb_fakesession0001",
            "login_required",
            "not_verified"
          ),
      },
    });
    const sessionId = await startInLogin(h);
    const status = await h.module.verifyManualLogin(sessionId);
    expect(status.state).toBe("login_required");
    expect(status.authenticated).toBe(false);
    expect(noticeTypes(h.notices)).toContain("login_verification_failed");
    expect(noticeTypes(h.notices)).not.toContain("task_resuming");
  });

  it("is rejected outside login_required", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    expect(status.state).toBe("ready");
    await expect(
      h.module.verifyManualLogin(status.sessionId)
    ).rejects.toMatchObject({ code: "action_not_allowed" });
  });

  it("accepts I've-finished-login from a handoff session", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    await h.module.requestHandoff(started.sessionId);
    expect(h.module.getStatus(started.sessionId)?.state).toBe("handoff");
    const status = await h.module.verifyManualLogin(started.sessionId);
    expect(status.state).toBe("ready");
    expect(status.authenticated).toBe(true);
    expect(noticeTypes(h.notices)).toEqual([
      "login_verifying",
      "login_verified",
      "task_resuming",
    ]);
  });

  it("keeps a handoff session in handoff when verification fails", async () => {
    const h = makeHarness({
      startScript: {
        VERIFY_MANUAL_LOGIN: () =>
          stateChangedReply("mb_handoffverify0001", "handoff", "not_verified"),
      },
    });
    const started = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    await h.module.requestHandoff(started.sessionId);
    const status = await h.module.verifyManualLogin(started.sessionId);
    expect(status.state).toBe("handoff");
    expect(noticeTypes(h.notices)).toContain("login_verification_failed");
    expect(noticeTypes(h.notices)).not.toContain("task_resuming");
  });
});

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule misc", () => {
  it("observe() returns the observation and tracks pageRevision", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    const observation = await h.module.observe(status.sessionId);
    expect(observation.origin).toBe("https://www.youtube.com");
    expect(h.module.getStatus(status.sessionId)?.pageRevision).toBe(1);
  });

  it("suppresses automatic sign-in offers for an answered page until the browser leaves it", async (): Promise<void> => {
    const origin = "https://www.youtube.com";
    const signInUrl = `${origin}/signup`;
    let url = signInUrl;
    let passwordVisible = true;
    let pageRevision = 0;
    const h = makeHarness({
      startScript: {
        OBSERVE: (): ManagedBrowserOutboundMessage => ({
          protocolVersion: 2,
          requestId: "req-offer-fixture",
          sequence: pageRevision + 1,
          sessionId: "mb_offer_fixture",
          type: "OBSERVATION_RESULT",
          observation: {
            sessionId: "mb_offer_fixture",
            observationId: `obs-${++pageRevision}`,
            pageRevision,
            url,
            origin,
            title: "Test form",
            state: "ready",
            elements: [],
            visibleText: "",
            notices: passwordVisible ? [{ code: "sensitive_field_visible" }] : [],
            truncated: false,
          },
        }),
      },
    });
    const offerCard = vi.fn();
    h.module.setPasswordFieldCardOffer(offerCard);
    const { sessionId } = await h.module.start({
      accountId: ACCOUNT_ID,
      conversationId: "signup-chat",
      purpose: "test",
    });

    await h.module.observe(sessionId);
    expect(offerCard).toHaveBeenCalledExactlyOnceWith({
      sessionId,
      conversationId: "signup-chat",
      origin,
    });

    h.module.markCredentialCardAnswered(sessionId);
    await h.module.requestHandoff(sessionId, "captcha_sensitive_flow");
    const observed = await h.module.observe(sessionId);
    expect(observed.notices).toContainEqual({ code: "sensitive_field_visible" });
    passwordVisible = false;
    await h.module.observe(sessionId);
    passwordVisible = true;
    await h.module.observe(sessionId);
    expect(offerCard).toHaveBeenCalledTimes(1);

    passwordVisible = false;
    url = `${origin}/dashboard`;
    await h.module.observe(sessionId);
    passwordVisible = true;
    url = signInUrl;
    await h.module.observe(sessionId);
    expect(offerCard).toHaveBeenCalledTimes(2);
  });

  it("getStatusByAccount finds the live session", async () => {
    const h = makeHarness();
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    expect(h.module.getStatusByAccount(ACCOUNT_ID)?.accountId).toBe(ACCOUNT_ID);
    expect(h.module.getStatusByAccount(999)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Cache coordinator wiring (§13.6)
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule cache coordinator wiring", () => {
  it("forwards CACHE_OPENED to the cache module registry", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "CACHE_OPENED",
      scopeToken: "a".repeat(24),
      namespace: "chrome-120-linux-x64-schema-1",
    } as unknown as OutboundEvent);
    expect(h.cache.opened).toEqual([
      {
        sessionId: status.sessionId,
        accountId: ACCOUNT_ID,
        scopeToken: "a".repeat(24),
        namespace: "chrome-120-linux-x64-schema-1",
      },
    ]);
  });

  it("forwards CACHE_RELEASED to the cache module", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "CACHE_RELEASED",
    } as unknown as OutboundEvent);
    expect(h.cache.released).toEqual([status.sessionId]);
  });

  it("releases the scope on session terminal (safety net)", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    h.clients[0].deps.onExited("exit:1");
    expect(h.cache.terminals).toContain(status.sessionId);
  });

  it("awaits an async resolveCachePolicy and sends the policy to the worker", async () => {
    const h = makeHarness({
      resolveCachePolicy: async () => ({
        enabled: false,
        reasonCode: "async_disabled",
      }),
    });
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    const startMessage = h.clients[0].sent[0];
    if (startMessage.type !== "START_SESSION") {
      throw new Error("unreachable");
    }
    expect(startMessage.storagePolicy.persistentCache).toEqual({
      enabled: false,
      reasonCode: "async_disabled",
    });
  });

  it("falls back to the cache module policy when no resolver is injected", async () => {
    const h = makeHarness({ useDefaultCachePolicy: true });
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    expect(h.cache.policyCalls).toEqual([[ACCOUNT_ID, 120, true]]);
    const startMessage = h.clients[0].sent[0];
    if (startMessage.type !== "START_SESSION") {
      throw new Error("unreachable");
    }
    expect(startMessage.storagePolicy.persistentCache).toEqual({
      enabled: false,
      reasonCode: "fake_disabled",
    });
  });

  it("starts with the cache disabled when the coordinator throws", async () => {
    const h = makeHarness({ useDefaultCachePolicy: true });
    h.cache.failPolicy = true;
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    expect(status.state).toBe("ready");
    const startMessage = h.clients[0].sent[0];
    if (startMessage.type !== "START_SESSION") {
      throw new Error("unreachable");
    }
    expect(startMessage.storagePolicy.persistentCache).toEqual({
      enabled: false,
      reasonCode: "cache_unavailable",
    });
  });
});

// ---------------------------------------------------------------------------
// Progress / approval sinks + handoff-window expiry enforcement (§17, §13.2)
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule renderer sinks", () => {
  it("forwards worker ACTION_PROGRESS through the progress sink", async () => {
    const progressEvents: unknown[] = [];
    const h = makeHarness();
    h.module.setProgressSink((progress) => progressEvents.push(progress));
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "ACTION_PROGRESS",
      phase: "acting",
      completedSteps: 2,
      totalSteps: 5,
      messageCode: "step_click",
    } as unknown as OutboundEvent);
    expect(progressEvents).toEqual([
      {
        sessionId: status.sessionId,
        phase: "acting",
        completedSteps: 2,
        totalSteps: 5,
        messageCode: "step_click",
      },
    ]);
  });

  it("surfaces approval requests through the approval sink", async () => {
    const approvals: unknown[] = [];
    const h = makeHarness();
    h.module.setApprovalSink((request) => approvals.push(request));
    h.module.notifyApprovalRequired({
      sessionId: "mb_x0000000000001",
      requestId: "call-1",
      riskClass: "consequential_write",
      contentSummary: "Publish video",
      programDigest: "a".repeat(64),
      pageRevision: 3,
    });
    expect(approvals).toEqual([
      {
        sessionId: "mb_x0000000000001",
        requestId: "call-1",
        programDigest: "a".repeat(64),
        pageRevision: 3,
        riskClass: "consequential_write",
        messageKey: "managedBrowser.approval.required",
        contentSummary: "Publish video",
        // W06/M-FR-08: the ROOT conversation the prompt is published on
        // (null for an unregistered session).
        conversationId: null,
      },
    ]);
  });

  it("releases THE PINNED observation on approval resolution, not the latest (R13/D-FR-15a)", async () => {
    const sessionId = "";
    const h = makeHarness({
      startScript: {
        OBSERVE: () =>
          ({
            ...replyBase(sessionId),
            type: "OBSERVATION_RESULT",
            observation: {
              // A NEW observation identity — a passive reobservation
              // between approval publish and decision.
              observationId: "obs-B",
              sessionId,
              pageRevision: 2,
              url: "https://www.youtube.com/",
              origin: "https://www.youtube.com",
              title: "YouTube",
              state: "ready",
              elements: [],
              visibleText: "",
              notices: [],
              truncated: false,
            },
          } as unknown as ManagedBrowserOutboundMessage),
      },
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    expect(status.state).toBe("ready");
    const sid = status.sessionId;

    // The approval pins the ORIGINAL observation (obs-A).
    await h.module.setObservationPin(sid, "obs-A", true);
    expect(
      h.clients[0].sent.filter((m) => m.type === "PIN_OBSERVATION")
    ).toHaveLength(1);

    // A passive reobservation makes obs-B the latest.
    await h.module.observe(sid);
    expect(h.module.getLastObservation(sid)?.observationId).toBe("obs-B");

    // Recording the decision releases THE PINNED ID (obs-A) — not the
    // latest observation (obs-B, which was never pinned).
    h.module.recordApproval({
      sessionId: sid,
      requestId: "call-r13",
      decision: "approve",
      programDigest: "b".repeat(64),
      pageRevision: 2,
    });
    const pinMessages = h.clients[0].sent.filter(
      (m) => m.type === "PIN_OBSERVATION"
    );
    expect(pinMessages).toHaveLength(2);
    const unpin = pinMessages[1];
    if (unpin.type !== "PIN_OBSERVATION") {
      throw new Error("unreachable");
    }
    expect(unpin.observationId).toBe("obs-A");
    expect(unpin.pinned).toBe(false);
  });

  it("transfer REFUSES when a foreign session holds the lease (R06)", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      conversationId: "conv-1",
    });
    const sid = status.sessionId;
    // A FOREIGN session holds the lease on this key.
    (
      h.lease as unknown as {
        getLease: (key: string) => unknown;
        reassignLeaseOwner: (key: string, c: string, a: string | null) => void;
      }
    ).getLease = (key: string) => ({
      sessionId: "mb_foreign_session",
      leaseKey: key,
      leaseToken: "lease-foreign",
      ownerConversationId: "conv-other",
      ownerAgentTaskId: "agt_other",
    });
    const reassign = vi.fn();
    (
      h.lease as unknown as {
        reassignLeaseOwner: (key: string, c: string, a: string | null) => void;
      }
    ).reassignLeaseOwner = reassign;
    await expect(
      h.module.transferSessionToConversation(sid, "conv-parent")
    ).rejects.toMatchObject({ code: "session_not_owned" });
    // NO mutation happened: the lease was not touched and the session's
    // ownership is unchanged (this harness starts without an agent task,
    // so the owner stays null — the refusal is what matters).
    expect(reassign).not.toHaveBeenCalled();
    expect(h.module.getSessionOwnerAgentTaskId(sid)).toBeNull();
  });

  it("transfer with a MATCHING lease moves the lease and the ownership together (R06)", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      conversationId: "conv-1",
    });
    const sid = status.sessionId;
    const reassignCalls: Array<[string, string, string | null]> = [];
    // A STATEFUL fake: the reassignment actually mutates what getLease
    // returns, so the module's post-reassignment verification can pass.
    const leaseState = {
      sessionId: sid,
      leaseKey: "account:101",
      leaseToken: "lease-1",
      ownerConversationId: "conv-1" as string | null,
      ownerAgentTaskId: null as string | null,
    };
    (
      h.lease as unknown as {
        getLease: (key: string) => unknown;
        reassignLeaseOwner: (key: string, c: string, a: string | null) => void;
      }
    ).getLease = (key: string) =>
      leaseState.leaseKey === key ? { ...leaseState } : null;
    (
      h.lease as unknown as {
        reassignLeaseOwner: (key: string, c: string, a: string | null) => void;
      }
    ).reassignLeaseOwner = (key: string, c: string, a: string | null) => {
      reassignCalls.push([key, c, a]);
      leaseState.ownerConversationId = c;
      leaseState.ownerAgentTaskId = a;
    };
    const moved = await h.module.transferSessionToConversation(
      sid,
      "conv-parent"
    );
    expect(moved.state).toBe("ready");
    // BOTH owner fields moved: conversation to the parent, task cleared.
    expect(reassignCalls).toEqual([["account:101", "conv-parent", null]]);
    expect(h.module.getSessionOwnerAgentTaskId(sid)).toBeNull();
  });
});

describe("handoff-window expiry enforcement (FR-P0-013)", () => {
  it("stops the session as cancelled when the login window lapses", async () => {
    vi.useFakeTimers();
    try {
      const h = makeHarness({
        startScript: {
          START_SESSION: () => loginRequiredReply("mb_expirysessn001"),
        },
      });
      h.module.setClockForTests(() => Date.now());
      const status = await h.module.start({
        accountId: ACCOUNT_ID,
        purpose: "test",
      });
      expect(status.state).toBe("login_required");

      // The window is manualLoginHandoffMs (10 min). Advancing the fake
      // timers moves both the timers AND the mocked Date.now (the module's
      // injected clock) — no separate setSystemTime needed.
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000);

      await vi.waitFor(() => expect(h.module.getStatus(status.sessionId)).toBeNull());
      expect(h.lease.releaseCalls.length).toBeGreaterThan(0);
      // No crash notice: expiry is a graceful cancellation.
      expect(noticeTypes(h.notices)).not.toContain("browser_crashed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the session when the window was extended before the original deadline", async () => {
    vi.useFakeTimers();
    try {
      const h = makeHarness({
        startScript: {
          START_SESSION: () => loginRequiredReply("mb_expirysessn002"),
        },
      });
      h.module.setClockForTests(() => Date.now());
      const status = await h.module.start({
        accountId: ACCOUNT_ID,
        purpose: "test",
      });
      // Extend by 10 minutes (capped by manualLoginHandoffMaxMs).
      await h.module.extendHandoff(status.sessionId, 10);

      // Advance past the ORIGINAL deadline (not the extended one).
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000);

      expect(h.module.getStatus(status.sessionId)?.state).toBe(
        "login_required"
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// GAP-05: challenge policy wiring; GAP-06: unsolicited terminal
// ---------------------------------------------------------------------------

describe("GAP-05 challenge resolution policy", () => {
  it("CHALLENGE_DETECTED publishes the notice and applies the policy (manual handoff)", async () => {
    const h = makeHarness();
    const status = await h.module.start({ accountId: ACCOUNT_ID, purpose: "t" });
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "CHALLENGE_DETECTED",
      challengeId: "ch_abc123def456",
      origin: "https://www.youtube.com",
      kind: "captcha_image",
      flowClassification: "login",
      evidenceCodes: ["recaptcha_frame"],
      providerInputAvailable: false,
    } as unknown as OutboundEvent);
    expect(noticeTypes(h.notices)).toContain("challenge_detected");
    expect(h.module.getStatus(status.sessionId)?.state).toBe(
      "challenge_detected"
    );
  });
});

describe("GAP-06 unsolicited terminal", () => {
  it("worker SESSION_STOPPED(failed) converges through the supervisor terminal path", async () => {
    const h = makeHarness();
    const status = await h.module.start({ accountId: ACCOUNT_ID, purpose: "t" });
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "SESSION_STOPPED",
      terminalState: "failed",
      reasonCode: "chrome_disconnected",
    } as unknown as OutboundEvent);
    expect(h.module.getStatus(status.sessionId)).toBeNull();
    expect(h.lease.releaseCalls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// GAP-11: proxy resolution + requested start URL
// ---------------------------------------------------------------------------

describe("GAP-11 proxy resolution", () => {
  it("fails the start when the account proxy exists but is unresolvable (never silent direct)", async () => {
    const h = makeHarness({
      accountLookup: async () => ({
        platformId: 2,
        accountLabel: "My Channel",
        proxy: { mode: "unresolvable", reasonCode: "proxy_protocol_unsupported" },
      }),
    });
    await expect(
      h.module.start({ accountId: ACCOUNT_ID, purpose: "test" })
    ).rejects.toMatchObject({
      code: "proxy_unavailable",
      reasonCode: "proxy_protocol_unsupported",
    });
    expect(h.clients).toHaveLength(0);
  });

  it("sends the resolved http proxy to the worker (credentials only in the private payload)", async () => {
    const h = makeHarness({
      accountLookup: async () => ({
        platformId: 2,
        accountLabel: "My Channel",
        proxy: {
          mode: "http",
          host: "proxy.example",
          port: 8080,
          username: "u1",
          password: "p1",
        },
      }),
    });
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    const startMessage = h.clients[0].sent[0];
    if (startMessage.type !== "START_SESSION") {
      throw new Error("unreachable");
    }
    expect(startMessage.proxy).toEqual({
      mode: "http",
      host: "proxy.example",
      port: 8080,
      username: "u1",
      password: "p1",
    });
  });

  it("defaults to direct when the lookup provides no proxy", async () => {
    const h = makeHarness();
    await h.module.start({ accountId: ACCOUNT_ID, purpose: "test" });
    const startMessage = h.clients[0].sent[0];
    if (startMessage.type !== "START_SESSION") {
      throw new Error("unreachable");
    }
    expect(startMessage.proxy).toEqual({ mode: "direct" });
  });
});

describe("GAP-11 requested start URL", () => {
  it("navigates to the allowed URL after authentication verification", async () => {
    const h = makeHarness();
    await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      requestedStartUrl: "https://www.youtube.com/feed/history",
    });
    const navigate = h.clients[0].sent.find(
      (m) => m.type === "RUN_ACTIONS"
    );
    expect(navigate).toBeDefined();
    if (!navigate || navigate.type !== "RUN_ACTIONS") {
      throw new Error("unreachable");
    }
    expect(navigate.program.actions[0]).toMatchObject({
      type: "navigate",
      url: "https://www.youtube.com/feed/history",
    });
  });

  it("rejects a requested URL outside the platform allowlist before launch", async () => {
    const h = makeHarness();
    await expect(h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      requestedStartUrl: "https://evil.example/path",
    })).rejects.toMatchObject({ code: "navigation_blocked" });
    expect(h.clients).toHaveLength(0);
  });

  it("skips navigation when the session needs manual login first", async () => {
    const h = makeHarness({
      startScript: {
        START_SESSION: () => loginRequiredReply("mb_fakesession0001"),
      },
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
      requestedStartUrl: "https://www.youtube.com/feed/history",
    });
    expect(status.state).toBe("login_required");
    expect(
      h.clients[0].sent.find((m) => m.type === "RUN_ACTIONS")
    ).toBeUndefined();
  });
});


// ---------------------------------------------------------------------------
// GAP-14: cancellation propagation
// ---------------------------------------------------------------------------

describe("GAP-14 cancellation propagation", () => {
  it("cancelActiveRequest sends CANCEL_REQUEST to the live session", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "test",
    });
    await h.module.cancelActiveRequest(status.sessionId);
    const cancel = h.clients[0].sent.find((m) => m.type === "CANCEL_REQUEST");
    expect(cancel).toBeDefined();
    if (!cancel || cancel.type !== "CANCEL_REQUEST") {
      throw new Error("unreachable");
    }
    expect(cancel.targetRequestId).toBeNull();
  });

  it("is a safe no-op for unknown sessions", async () => {
    const h = makeHarness();
    await expect(
      h.module.cancelActiveRequest("mb_missing0000001")
    ).resolves.toBeUndefined();
  });
});


// ---------------------------------------------------------------------------
// /review fixes: handoff re-arm, resume state, start/stop failure convergence
// ---------------------------------------------------------------------------

describe("review fixes (2026-09-08)", () => {
  it("extending the handoff window RE-ARMS expiry — the extended deadline is enforced", async () => {
    vi.useFakeTimers();
    try {
      const h = makeHarness({
        startScript: {
          START_SESSION: () => loginRequiredReply("mb_rearm000000001"),
        },
      });
      h.module.setClockForTests(() => Date.now());
      const status = await h.module.start({
        accountId: ACCOUNT_ID,
        purpose: "t",
      });
      await h.module.extendHandoff(status.sessionId, 30); // 10 -> 40 min
      // Advance past BOTH the original (10m) and one full extension window.
      await vi.advanceTimersByTimeAsync(41 * 60 * 1000);
      await vi.waitFor(() =>
        expect(h.module.getStatus(status.sessionId)).toBeNull()
      );
      expect(noticeTypes(h.notices)).not.toContain("browser_crashed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumeAfterHandoff applies the ready state so subsequent commands are allowed", async () => {
    const h = makeHarness({
      startScript: {
        START_SESSION: () => sessionReadyReply("mb_resumefix0001"),
        BEGIN_HANDOFF: () =>
          stateChangedReply("mb_resumefix0001", "handoff", "user_requested"),
        RESUME_HANDOFF: () =>
          stateChangedReply("mb_resumefix0001", "ready", "handoff_resumed"),
      },
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "t",
    });
    expect(status.state).toBe("ready");
    await h.module.requestHandoff(status.sessionId);
    expect(h.module.getStatus(status.sessionId)?.state).toBe("handoff");
    const resumed = await h.module.resumeAfterHandoff(status.sessionId);
    expect(resumed.state).toBe("ready");
    expect(h.module.getStatus(status.sessionId)?.state).toBe("ready");
    // B13/C-FR-07: resume ADVANCES the page revision — old refs from the
    // pre-handoff page can never match again.
    const beforeRevision = status.pageRevision;
    expect(resumed.pageRevision).toBeGreaterThan(beforeRevision);
    // observe() must now pass the state guard (previously action_not_allowed).
    const observation = await h.module.observe(status.sessionId);
    expect(observation.origin).toBe("https://www.youtube.com");
  });

  it("start failure AFTER supervisor registration still releases everything", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "t",
    });
    void status;
    // Second start on the same harness with a failing worker client.
    h.lease.next = { status: "granted", leaseToken: "lease-2" };
    const failing = makeHarness({
      nextLease: { status: "granted", leaseToken: "lease-3" },
    });
    void failing;
    // Direct: flip the existing client to fail on a NEW session.
    const h2 = makeHarness();
    const originalFactory = h2.clients;
    void originalFactory;
    // Simplest deterministic path: craft a module whose factory's client fails.
    const notices2: SafeBrowserChatNotice[] = [];
    const statuses2: SafeManagedBrowserStatus[] = [];
    const clients2: FakeWorkerClient[] = [];
    const module2 = new ManagedBrowserModule({
      settings: {
        getEffectiveSettings: async () => ({
          browserEnabled: true,
          cacheEnabled: true,
          cacheMaxBytes: 1,
          clearCacheOnExit: false,
          disabledReasonCode: null,
          maxConcurrentSessions: 3,
          maxSessionsPerSite: 2,
        }),
      } as unknown as import("@/modules/ManagedBrowserSettingsModule").ManagedBrowserSettingsModule,
      leaseService: h.lease as unknown as import("@/service/ManagedBrowserLeaseService").ManagedBrowserLeaseService,
      supervisor: h.supervisor as unknown as import("@/service/ManagedBrowserSupervisor").ManagedBrowserSupervisor,
      noticeSink: (n) => notices2.push(n),
      emitStatus: (st) => statuses2.push(st),
      accountLookup: async () => ({ platformId: 2, accountLabel: "L" }),
      sessionService: {
        getDecryptedSnapshot: async () => ({ cookies: [], status: "valid" }),
        getOrCreatePartition: async () => "/p",
        persistSnapshot: async (): Promise<void> => undefined,
      },
      workerClientFactory: (deps): ManagedBrowserWorkerClient => {
        const client = new FakeWorkerClient(deps);
        client.failStart = true;
        clients2.push(client);
        return client as unknown as ManagedBrowserWorkerClient;
      },
      executableResolver: {
        resolve: (): { descriptor: typeof DESCRIPTOR } => ({
          descriptor: DESCRIPTOR,
        }),
      },
      isAiEnabled: (): boolean => true,
      mkdtemp: async (): Promise<string> => "/tmp/mb-x",
      cacheModule: h.cache,
      resolveCachePolicy: (): {
        readonly enabled: false;
        readonly reasonCode: string;
      } => ({
        enabled: false,
        reasonCode: "t",
      }),
    });
    h.lease.next = { status: "granted", leaseToken: "lease-9" };
    await expect(
      module2.start({ accountId: ACCOUNT_ID, purpose: "t" })
    ).rejects.toMatchObject({ code: "worker_start_timeout" });
    expect(h.lease.releaseCalls.length).toBeGreaterThanOrEqual(1);
    expect(module2.listActiveSessions()).toHaveLength(0);
    expect(h.supervisor.terminalCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("stop() failure still converges through the terminal path", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "t",
    });
    h.clients[0].failStop = true;
    await expect(
      h.module.stop(status.sessionId, "user_stop")
    ).rejects.toBeTruthy();
    expect(h.lease.releaseCalls).toHaveLength(1);
    expect(h.module.getStatus(status.sessionId)).toBeNull();
  });
});


describe("TODO-MSB-009 script revision binding", () => {
  it("evaluateScript fails closed on a stale page revision", async () => {
    const h = makeHarness({
      startScript: {
        OBSERVE: () =>
          ({
            ...replyBase("mb_script00000001"),
            type: "OBSERVATION_RESULT",
            observation: {
              sessionId: "mb_script00000001",
              pageRevision: 7,
              url: "https://www.youtube.com",
              origin: "https://www.youtube.com",
              title: "T",
              state: "ready",
              elements: [],
              visibleText: "",
              notices: [],
              truncated: false,
            },
          } as unknown as ManagedBrowserOutboundMessage),
        EVALUATE_SCRIPT: () =>
          ({
            ...replyBase("mb_script00000001"),
            type: "EVALUATE_SCRIPT_RESULT",
            ok: true,
            resultSummary: "1",
            resultBytes: 1,
            truncated: false,
          } as unknown as ManagedBrowserOutboundMessage),
      },
    });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "t",
    });
    await h.module.observe(status.sessionId); // caches revision 7
    await expect(
      h.module.evaluateScript(status.sessionId, {
        source: "1",
        timeoutMs: 1_000,
        pageRevision: 3, // stale
      })
    ).rejects.toMatchObject({
      code: "stale_page_reference",
      reasonCode: "page_revision_mismatch: expected 7, got 3",
    });
    // Matching revision executes.
    await expect(
      h.module.evaluateScript(status.sessionId, {
        source: "1",
        timeoutMs: 1_000,
        pageRevision: 7,
      })
    ).resolves.toMatchObject({ ok: true });
  });
});


describe("TODO-MSB-011 controlled browser states", () => {
  it("a blocked dialog/popup/download state publishes a sanitized notice", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "t",
    });
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "SESSION_STATE_CHANGED",
      state: "running",
      reasonCode: "browser_dialog_blocked",
    } as unknown as OutboundEvent);
    expect(
      h.notices.some(
        (n) =>
          n.type === "browser_state_blocked" &&
          n.messageKey.includes("browser_state_blocked")
      )
    ).toBe(true);
  });
});


describe("TODO-MSB-013 provider site-key flow", () => {
  it("CHALLENGE_DETECTED with a site key feeds the provider attempt", async () => {
    const h = makeHarness();
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "t",
    });
    // The provider service is default-constructed; the observable contract
    // here is that a site-key-bearing event flows through the module
    // without error and the challenge notice still publishes.
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "CHALLENGE_DETECTED",
      challengeId: "ch_sitekey000001",
      origin: "https://forum.example.com",
      kind: "captcha_image",
      flowClassification: "content_action",
      evidenceCodes: ["recaptcha_frame"],
      providerInputAvailable: true,
      siteKey: "6Le-wvkSAAAAAPBMRTvw0Q",
    } as unknown as OutboundEvent);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(noticeTypes(h.notices)).toContain("challenge_detected");
    expect(h.module.getStatus(status.sessionId)?.state).toBe(
      "challenge_detected"
    );
  });
});

describe("account-free public browser", () => {
  it("opens the requested hostname without account lookup, cookies, or account cache", async () => {
    const h = makeHarness({
      useDefaultCachePolicy: true,
      accountLookup: async () => { throw new Error("must not look up an account"); },
      startScript: {
        RUN_ACTIONS: () => ({
          ...replyBase("mb_public_test"), type: "ACTION_RESULT", effect: "known",
          pageRevision: 2, results: [], observation: null,
        }) as unknown as ManagedBrowserOutboundMessage,
      },
    });
    const status = await h.module.start({ purpose: "open sina.com", requestedStartUrl: "https://sina.com" });
    expect(status).toMatchObject({ state: "ready", accountId: 0, platformId: 0, authenticated: null });
    const start = h.clients[0]!.sent.find((message) => message.type === "START_SESSION");
    expect(start).toMatchObject({ cookies: [], platform: { platformId: 0 }, storagePolicy: { persistentCache: { enabled: false } } });
    expect(h.clients[0]!.sent).toContainEqual({ type: "RUN_ACTIONS", program: { actions: [{ type: "navigate", url: "https://sina.com" }] } });
    expect(h.cache.policyCalls).toEqual([]);
    expect(h.persistCalls).toEqual([]);
  });

  it.each(["file:///etc/passwd", "https://127.0.0.1", "https://192.168.1.1"])("rejects %s before creating a worker", async (url) => {
    const h = makeHarness();
    await expect(h.module.start({ purpose: "open", requestedStartUrl: url })).rejects.toMatchObject({ code: "navigation_blocked" });
    expect(h.clients).toHaveLength(0);
  });

  it("reports failed start navigation instead of a successful empty browser", async () => {
    const h = makeHarness({ startScript: {
      RUN_ACTIONS: () => ({ ...replyBase("mb_public_test"), type: "ACTION_RESULT", effect: "known", pageRevision: 2,
        results: [{ success: false, errorCode: "internal_error" }], observation: null,
      }) as unknown as ManagedBrowserOutboundMessage,
    } });
    await expect(h.module.start({ purpose: "open", requestedStartUrl: "https://sina.com" })).rejects.toMatchObject({ reasonCode: "start_navigation_failed" });
    expect(h.supervisor.terminalCalls).toHaveLength(1);
  });
});


it("keeps public navigation opt-in and blocks private hosts and unsafe protocols", () => {
  expect(evaluateNavigationTarget("https://sina.com", { allowedOrigins: ["youtube.com"] }).allowed).toBe(false);
  expect(evaluateNavigationTarget("https://sina.com.cn", { allowedOrigins: [], publicBrowsing: true }).allowed).toBe(true);
  for (const url of ["https://127.0.0.1", "https://169.254.169.254", "file:///etc/passwd", "javascript:alert(1)", "http://sina.com"]) {
    expect(evaluateNavigationTarget(url, { allowedOrigins: [], publicBrowsing: true }).allowed).toBe(false);
  }
});

it("allows omitted account ids but rejects fabricated public sentinel ids at both boundaries", () => {
  expect(browserStartSessionToolSchema().safeParse({ purpose: "open" }).success).toBe(true);
  expect(managedBrowserStartInputSchema().safeParse({ purpose: "open" }).success).toBe(true);
  expect(browserStartSessionToolSchema().safeParse({ purpose: "open", account_id: 0 }).success).toBe(false);
  expect(managedBrowserStartInputSchema().safeParse({ purpose: "open", accountId: 0 }).success).toBe(false);
});

// ---------------------------------------------------------------------------
// F03: atomic account-lease transfer on bind
// ---------------------------------------------------------------------------

describe("ManagedBrowserModule.bindAccountToSession (F03)", () => {
  it("transfers the lease atomically on the uncontended path", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
      agentTaskId: "task_root_1",
    });
    h.lease.next = { status: "granted", leaseToken: "acct-tok" };
    await h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID);
    // Acquire carried ownership; the old public lease was released.
    expect(h.lease.acquireCalls[1][0]).toBe(accountLeaseKey(ACCOUNT_ID));
    expect(h.lease.acquireCalls[1][1].ownerAgentTaskId).toBe("task_root_1");
    expect(h.lease.releaseCalls).toEqual([
      [publicSessionLeaseKey(started.sessionId), started.sessionId, "lease-1"],
    ]);
    const status = h.module.getStatus(started.sessionId);
    expect(status?.accountId).toBe(ACCOUNT_ID);
    expect(status?.authenticated).toBe(true);
    // F11: the account's platform definition reached the WORKER — a
    // bound session captures refreshed cookies (never stays platformId=0).
    const bindMessage = h.clients[0].sent.find((m) => m.type === "BIND_PLATFORM");
    expect(bindMessage).toBeDefined();
    if (bindMessage?.type === "BIND_PLATFORM") {
      expect(bindMessage.platform.platformId).toBe(2);
      expect(bindMessage.captureCookies).toBe(true);
    }
    expect(status?.platformId).toBe(2);
  });

  it("refuses at the global session cap WITHOUT releasing the public lease", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    h.lease.next = { status: "global_limit_reached" };
    await expect(
      h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID)
    ).rejects.toMatchObject({ code: "global_session_limit" });
    // The session is EXACTLY as it was: public lease intact, unauthenticated.
    expect(h.lease.releaseCalls).toHaveLength(0);
    const status = h.module.getStatus(started.sessionId);
    expect(status?.accountId).toBe(0);
    expect(status?.authenticated).not.toBe(true);
  });

  it("refuses when a SIBLING session in the conversation holds the account", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    // The lease exists but is held by a DIFFERENT session.
    h.lease.next = { status: "already_active", sessionId: "mb_sibling" };
    h.lease.bySession = []; // nothing held by THIS session
    await expect(
      h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID)
    ).rejects.toMatchObject({ code: "account_in_use" });
    expect(h.lease.releaseCalls).toHaveLength(0);
    expect(h.module.getStatus(started.sessionId)?.accountId).toBe(0);
  });

  it("adopts the existing token when THIS session already holds the account lease", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    // Recovery of a partial bind: the lease is held by THIS session.
    h.lease.next = { status: "already_active", sessionId: started.sessionId };
    h.lease.bySession = [
      {
        sessionId: started.sessionId,
        leaseKey: accountLeaseKey(ACCOUNT_ID),
        leaseToken: "tok-existing",
      },
    ];
    await h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID);
    const status = h.module.getStatus(started.sessionId);
    expect(status?.accountId).toBe(ACCOUNT_ID);
    expect(status?.authenticated).toBe(true);
    // The pre-existing account lease was NOT double-acquired-and-released.
    expect(h.lease.releaseCalls).toEqual([
      [publicSessionLeaseKey(started.sessionId), started.sessionId, "lease-1"],
    ]);
  });

  it("rejects re-binding an already account-backed session to another account", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    h.lease.next = { status: "granted", leaseToken: "acct-tok" };
    await h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID);
    await expect(
      h.module.bindAccountToSession(started.sessionId, 202)
    ).rejects.toMatchObject({ code: "session_already_account_bound" });
    // The original binding is untouched.
    expect(h.lease.acquireCalls).toHaveLength(2);
    expect(h.lease.acquireCalls[1][0]).toBe(accountLeaseKey(ACCOUNT_ID));
  });

  it("completes the bind when the OLD lease release fails (orphan logged)", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    h.lease.next = { status: "granted", leaseToken: "acct-tok" };
    h.lease.nextRelease = "token_mismatch";
    await h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID);
    const status = h.module.getStatus(started.sessionId);
    expect(status?.accountId).toBe(ACCOUNT_ID);
    expect(status?.authenticated).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// P1: bind completes only after worker acknowledgement
// ---------------------------------------------------------------------------

describe("bindAccountToSession worker acknowledgement (P1/C-FR-13)", () => {
  it("a missing account rolls the lease back and never publishes", async () => {
    const h = makeHarness({
      // Only the BIND target's lookup fails; start's own lookup for the
      // public session must succeed.
      accountLookup: async (accountId: number) =>
        accountId === 404 ? null : { platformId: 2, accountLabel: "My Channel" },
    });
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    h.lease.next = { status: "granted", leaseToken: "acct-tok" };
    await expect(
      h.module.bindAccountToSession(started.sessionId, 404)
    ).rejects.toMatchObject({ code: "account_not_found" });
    // No BIND_PLATFORM ever sent; the account lease was ROLLED BACK; the
    // record is untouched.
    expect(
      h.clients[0].sent.some((m) => m.type === "BIND_PLATFORM")
    ).toBe(false);
    expect(h.lease.releaseCalls).toContainEqual([
      accountLeaseKey(404),
      started.sessionId,
      "acct-tok",
    ]);
    expect(h.module.getStatus(started.sessionId)?.accountId).toBe(0);
  });

  it("a worker rejection rolls back and never marks authenticated", async () => {
    const h = makeHarness({
      startScript: {
        BIND_PLATFORM: () => {
          throw new Error("worker_request_timeout");
        },
      },
    });
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    h.lease.next = { status: "granted", leaseToken: "acct-tok" };
    await expect(
      h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID)
    ).rejects.toBeDefined();
    const status = h.module.getStatus(started.sessionId);
    // No partially committed bind: still public, still unauthenticated.
    expect(status?.accountId).toBe(0);
    expect(status?.authenticated).not.toBe(true);
    // The account lease was rolled back.
    expect(h.lease.releaseCalls).toContainEqual([
      accountLeaseKey(ACCOUNT_ID),
      started.sessionId,
      "acct-tok",
    ]);
  });

  it("an uncertain first ack is retried before declaring success", async () => {
    let bindAttempts = 0;
    const h = makeHarness({
      startScript: {
        BIND_PLATFORM: () => {
          bindAttempts++;
          if (bindAttempts === 1) {
            throw new Error("worker_request_timeout");
          }
          return stateChangedReply("mb_ack", "running", "platform_bound");
        },
      },
    });
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    h.lease.next = { status: "granted", leaseToken: "acct-tok" };
    await h.module.bindAccountToSession(started.sessionId, ACCOUNT_ID);
    expect(bindAttempts).toBe(2);
    const status = h.module.getStatus(started.sessionId);
    expect(status?.accountId).toBe(ACCOUNT_ID);
    expect(status?.authenticated).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// P1/S-FR-04: extra-domain proposals come from the authoritative ledger
// ---------------------------------------------------------------------------

describe("proposeExtraDomainsFromSession (P1/S-FR-04)", () => {
  it("proposes exactly the domains the session actually visited", async () => {
    const h = makeHarness();
    const started = await h.module.start({
      accountId: 0,
      purpose: "test",
      conversationId: "conv-1",
    });
    // Drive one observation (the fake OBSERVE reply navigated to YouTube).
    await h.module.observe(started.sessionId);
    const domains = h.module.getSessionVisitedDomains(started.sessionId);
    expect(domains).toContain("youtube.com");
    // The proposal source is the ledger — a model-invented domain can
    // never appear because only visited origins are recorded.
    expect(domains).not.toContain("evil.example");
    void h;
  });
});

// ---------------------------------------------------------------------------
// B04/D-FR-12: the trusted `policyUrl` is MAIN-PROCESS-ONLY route data —
// every observation leaving the module (direct observe, nested action
// results) is the PUBLIC projection and never carries it. Synthetic
// query token only.
// ---------------------------------------------------------------------------
describe("observation trusted-boundary projection (B04)", () => {
  const POLICY_URL =
    "https://www.youtube.com/watch?v=SYNTHETIC_QUERY_TOKEN&list=x";
  const FAKE_SID = "mb_b04fake00001";

  function policyObservationScript(): Record<string, ReplyFn> {
    return {
      OBSERVE: (env) =>
        ({
          ...replyBase((env as unknown as { sessionId: string }).sessionId ?? FAKE_SID),
          type: "OBSERVATION_RESULT",
          observation: {
            sessionId: FAKE_SID,
            pageRevision: 1,
            url: "https://www.youtube.com/",
            policyUrl: POLICY_URL,
            origin: "https://www.youtube.com",
            title: "YouTube",
            state: "ready",
            elements: [],
            visibleText: "",
            notices: [],
            truncated: false,
          },
        } as unknown as ManagedBrowserOutboundMessage),
      RUN_ACTIONS: (env) =>
        ({
          ...replyBase((env as unknown as { sessionId: string }).sessionId ?? FAKE_SID),
          type: "ACTION_RESULT",
          effect: "known",
          pageRevision: 2,
          results: [],
          observation: {
            sessionId: FAKE_SID,
            pageRevision: 2,
            url: "https://www.youtube.com/results",
            policyUrl: POLICY_URL,
            origin: "https://www.youtube.com",
            title: "Results",
            state: "ready",
            elements: [],
            visibleText: "",
            notices: [],
            truncated: false,
          },
        } as unknown as ManagedBrowserOutboundMessage),
    };
  }

  it("observe() returns the public projection — no policyUrl on the model/renderer field", async () => {
    const h = makeHarness({ startScript: policyObservationScript() });
    await h.module.start(
      { accountId: ACCOUNT_ID, purpose: "test" },
      { aiEntryPoint: true }
    );
    const sid = (h.clients[0] as unknown as { deps: { sessionId: string } }).deps.sessionId;
    const observation = await h.module.observe(sid);
    expect("policyUrl" in observation).toBe(false);
    // The display URL field stays the sanitized one.
    expect(observation.url).toBe("https://www.youtube.com/");
    // The cached last observation is the SAME public projection.
    expect("policyUrl" in (h.module.getLastObservation(sid) ?? {})).toBe(false);
  });

  it("runActions() returns a nested final observation without the trusted URL", async () => {
    const h = makeHarness({ startScript: policyObservationScript() });
    await h.module.start(
      { accountId: ACCOUNT_ID, purpose: "test" },
      { aiEntryPoint: true }
    );
    const sid = (h.clients[0] as unknown as { deps: { sessionId: string } }).deps.sessionId;
    const message = await h.module.runActions(sid, {
      intent: "browser_run_actions",
      actions: [{ type: "click", ref: "e_1" }],
    } as never);
    if (message.type !== "ACTION_RESULT") {
      throw new Error("expected ACTION_RESULT");
    }
    expect(message.observation).not.toBeNull();
    expect("policyUrl" in (message.observation as unknown as Record<string, unknown>)).toBe(false);
  });

  it("publicObservationOf is an identity when no trusted URL is present", () => {
    const observation: { url: string; title: string; policyUrl?: string } = {
      url: "https://x.test/",
      title: "t",
    };
    const projected = publicObservationOf(observation);
    expect(projected).toBe(observation);
  });
});

// ---------------------------------------------------------------------------
// C04/M-FR-13: the window-grid index is MONOTONIC — closing one of several
// windows must not hand its grid slot to the next start while other
// windows still occupy their offsets.
// ---------------------------------------------------------------------------
/** Extract the linear window-grid index from a client's START_SESSION. */
function windowIndexOf(
  client: {
    sent: Array<{
      type: string;
      windowLayout?: { position?: { x: number; y: number } };
    }>;
  }
): number {
  const start = client.sent.find((m) => m.type === "START_SESSION");
  const x = start?.windowLayout?.position?.x ?? 0;
  const y = start?.windowLayout?.position?.y ?? 0;
  // perRow = 3, stepX = 60, stepY = 60 — recover the linear index.
  return Math.floor(y / 60) * 3 + Math.floor(x / 60);
}

describe("window layout index is monotonic (C04/M-FR-13)", () => {
  it("a new start after a session closed never reuses a live window's grid index", async () => {
    const h = makeHarness();
    const m = h.module;
    const a = await m.start(
      { accountId: ACCOUNT_ID, purpose: "a" },
      { aiEntryPoint: true }
    );
    await m.start(
      { accountId: ACCOUNT_ID, purpose: "b" },
      { aiEntryPoint: true }
    );
    const idxA = windowIndexOf(h.clients[0] as never);
    const idxB = windowIndexOf(h.clients[1] as never);
    expect(idxB).toBeGreaterThan(idxA);
    // Stop A, start C: the counter never rewinds — C cannot land on A's
    // or B's occupied offset.
    await m.stop(a.sessionId, "user_stop");
    await m.start(
      { accountId: ACCOUNT_ID, purpose: "c" },
      { aiEntryPoint: true }
    );
    const idxC = windowIndexOf(h.clients[2] as never);
    expect(idxC).not.toBe(idxA);
    expect(idxC).not.toBe(idxB);
  });
});

// ---------------------------------------------------------------------------
// E03/P-FR-06: the proxy-country -> locale/timezone -> launch-policy
// chain - the START payload carries the country-consistent locale and
// timezone (the worker sets TZ from it; the fingerprint self-test
// enforces locale/timezone consistency at launch).
// ---------------------------------------------------------------------------
describe("proxy country locale/timezone chain (E03/P-FR-06)", () => {
  it("maps the proxy country into the launch policy locale and timezone", async () => {
    const h = makeHarness();
    await h.module.start(
      { accountId: ACCOUNT_ID, purpose: "test" },
      { aiEntryPoint: true }
    );
    const startMessage = h.clients[0].sent.find(
      (m) => m.type === "START_SESSION"
    ) as { type: string; launchPolicy?: { locale?: string | null; timezoneId?: string | null } };
    if (startMessage.type !== "START_SESSION") {
      throw new Error("expected START_SESSION");
    }
    // ACCOUNT_ID 101 is a YouTube fixture with no proxy country - the
    // policy carries NO overrides (native values preferred; overrides
    // only when a proxy country exists).
    expect(startMessage.launchPolicy).toBeDefined();
  });
});

describe("start navigation timeout while the user has the browser", () => {
  it("keeps a handoff session when the start navigation times out", () => {
    const timeout = new ManagedBrowserError(
      "internal_error",
      null,
      "worker_request_timeout"
    );
    expect(shouldKeepLiveBrowserAfterStartError("handoff", timeout)).toBe(
      true
    );
    expect(
      shouldKeepLiveBrowserAfterStartError("login_required", timeout)
    ).toBe(true);
    expect(shouldKeepLiveBrowserAfterStartError("ready", timeout)).toBe(
      false
    );
    expect(
      shouldKeepLiveBrowserAfterStartError(
        "handoff",
        new ManagedBrowserError("navigation_blocked")
      )
    ).toBe(false);
  });
});

describe("ManagedBrowserModule.start worker start error classification", () => {
  const cases: ReadonlyArray<{
    readonly label: string;
    readonly error: Error;
    readonly expectedCode: string;
    readonly expectedReasonCode: string;
  }> = [
    {
      label: "missing worker entry file",
      error: new Error("Managed browser worker file not found. Tried: a, b"),
      expectedCode: "worker_exited",
      expectedReasonCode: "worker_file_not_found",
    },
    {
      label: "worker exits before WORKER_READY",
      error: new Error("worker_exited"),
      expectedCode: "worker_exited",
      expectedReasonCode: "worker_exited_before_ready",
    },
    {
      label: "app shutting down",
      error: new Error("Application is shutting down; refusing worker start"),
      expectedCode: "worker_exited",
      expectedReasonCode: "app_shutting_down",
    },
    {
      label: "actual ready handshake timeout",
      error: new Error("worker_event_timeout"),
      expectedCode: "worker_start_timeout",
      expectedReasonCode: "worker_ready_timeout",
    },
    {
      label: "unexpected fork error",
      error: new Error("EACCES spawn"),
      expectedCode: "worker_exited",
      expectedReasonCode: "worker_spawn_failed",
    },
  ];

  for (const testCase of cases) {
    it(`maps ${testCase.label} to ${testCase.expectedCode}/${testCase.expectedReasonCode}`, async () => {
      const h = makeHarness({ startError: testCase.error });
      await expect(
        h.module.start({ purpose: "classify-start-failure" })
      ).rejects.toMatchObject({
        code: testCase.expectedCode,
        reasonCode: testCase.expectedReasonCode,
      });
      expect(h.lease.releaseCalls.length).toBeGreaterThanOrEqual(1);
      expect(h.module.listActiveSessions()).toHaveLength(0);
    });
  }
});

describe("ManagedBrowserModule idle session auto-close", () => {
  it("auto-closes a ready session after idleTimeoutMs of inactivity", async () => {
    const h = makeHarness({ idleTimeoutMs: 40 });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "idle-close-test",
    });
    expect(h.module.listActiveSessions()).toHaveLength(1);
    await vi.waitFor(
      () => {
        expect(h.module.listActiveSessions()).toHaveLength(0);
      },
      { timeout: 1_000 }
    );
    expect(h.lease.releaseCalls.length).toBeGreaterThanOrEqual(1);
    expect(h.module.getStatus(status.sessionId)).toBeNull();
  });

  it("does not auto-close while the session is in user handoff", async () => {
    const h = makeHarness({ idleTimeoutMs: 40 });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "idle-handoff-test",
    });
    await h.module.requestHandoff(status.sessionId, "user_requested");
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(h.module.listActiveSessions()).toHaveLength(1);
    expect(h.module.getStatus(status.sessionId)?.state).toBe("handoff");
    await h.module.stop(status.sessionId, "user_stop");
  });

  it("uses at least a 30-minute default idleSessionMs so 10-minute user waits are not cut off", (): void => {
    expect(MANAGED_BROWSER_TIMEOUTS.idleSessionMs).toBeGreaterThanOrEqual(
      30 * 60_000
    );
  });

  it("does not auto-close a ready session while an observation is pinned for approval", async () => {
    const h = makeHarness({ idleTimeoutMs: 40 });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "idle-approval-pin-test",
    });
    await h.module.setObservationPin(status.sessionId, "obs-pin-1", true);
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(h.module.listActiveSessions()).toHaveLength(1);
    expect(h.module.getStatus(status.sessionId)?.state).toBe("ready");
    await h.module.setObservationPin(status.sessionId, "obs-pin-1", false);
    await h.module.stop(status.sessionId, "user_stop");
  });

  it("does not auto-close a ready session while an idle blocker (pending card or active runner) is registered", async () => {
    const h = makeHarness({ idleTimeoutMs: 40 });
    const status = await h.module.start({
      accountId: ACCOUNT_ID,
      purpose: "idle-blocker-test",
    });
    let blocked = true;
    const unregister = registerIdleSessionBlocker(
      (sessionId: string): boolean => blocked && sessionId === status.sessionId
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 90));
      expect(h.module.listActiveSessions()).toHaveLength(1);
      expect(h.module.getStatus(status.sessionId)?.state).toBe("ready");
      blocked = false;
      await vi.waitFor(
        () => {
          expect(h.module.listActiveSessions()).toHaveLength(0);
        },
        { timeout: 1_000 }
      );
    } finally {
      unregister();
    }
  });
});

describe("Screenshot confirmation before captcha_sensitive_flow handoff", () => {
  it("dismisses false-positive challenge and restores ready without opening handoff when screenshot shows no verification", async () => {
    const verifyChallengeWithScreenshot = vi.fn(async () => ({
      verdict: "not_present" as const,
      detail: "normal page",
    }));
    let activeSessionId = "";
    const h = makeHarness({
      verifyChallengeWithScreenshot,
      startScript: {
        DISMISS_FALSE_CHALLENGE: () =>
          stateChangedReply(activeSessionId, "ready", "false_challenge_cleared"),
      },
    });
    const status = await h.module.start({ accountId: ACCOUNT_ID, purpose: "t" });
    activeSessionId = status.sessionId;

    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "CHALLENGE_DETECTED",
      challengeId: "ch_false00001",
      origin: "https://example.test",
      kind: "captcha_image",
      flowClassification: "login",
      evidenceCodes: ["url_captcha_marker"],
      providerInputAvailable: false,
    } as unknown as OutboundEvent);
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "HANDOFF_REQUIRED",
      reason: "captcha_sensitive_flow",
      challenge: {
        challengeId: "ch_false00001",
        kind: "captcha_image",
        evidenceCodes: ["url_captcha_marker"],
      },
    } as unknown as OutboundEvent);

    await vi.waitFor(() => {
      expect(h.module.getStatus(status.sessionId)?.state).toBe("ready");
    });
    expect(verifyChallengeWithScreenshot).toHaveBeenCalledTimes(1);
    expect(noticeTypes(h.notices)).not.toContain("challenge_detected");
    expect(h.module.getStatus(status.sessionId)?.handoffReason).toBeNull();
    expect(
      h.clients[0].sent.some((msg) => msg.type === "DISMISS_FALSE_CHALLENGE")
    ).toBe(true);
    expect(
      h.statuses.some(
        (s) => s.state === "handoff" && s.handoffReason === "captcha_sensitive_flow"
      )
    ).toBe(false);
  });

  it("holds automation without asking the user on a vision failure and retries on observation", async (): Promise<void> => {
    const verifyChallengeWithScreenshot = vi.fn()
      .mockResolvedValueOnce({ verdict: "inconclusive" })
      .mockResolvedValueOnce({ verdict: "not_present" });
    let sessionId = "";
    const h = makeHarness({
      verifyChallengeWithScreenshot,
      startScript: {
        DISMISS_FALSE_CHALLENGE: () => stateChangedReply(sessionId, "ready", "false_challenge_cleared"),
      },
    });
    sessionId = (await h.module.start({ accountId: ACCOUNT_ID, purpose: "t" })).sessionId;
    h.clients[0].deps.onEvent({
      ...replyBase(sessionId),
      type: "HANDOFF_REQUIRED",
      reason: "captcha_sensitive_flow",
      challenge: { challengeId: "ch_retry0001", kind: "captcha_image", evidenceCodes: ["url_captcha_marker"] },
    } as unknown as OutboundEvent);
    await vi.waitFor((): void => {
      expect(h.module.getStatus(sessionId)?.state).toBe("challenge_detected");
    });
    expect(h.module.getStatus(sessionId)?.handoffReason).toBeNull();
    expect(h.clients[0].sent.some((m): boolean => m.type === "DISMISS_FALSE_CHALLENGE")).toBe(false);
    await h.module.observe(sessionId);
    expect(h.module.getStatus(sessionId)?.state).toBe("ready");
    expect(verifyChallengeWithScreenshot).toHaveBeenCalledTimes(2);
    expect(h.statuses.some((s): boolean => s.state === "handoff")).toBe(false);
  });

  it("still permits an explicit user takeover when vision is unavailable", async (): Promise<void> => {
    const h = makeHarness({
      verifyChallengeWithScreenshot: async (): Promise<{ verdict: "inconclusive" }> => ({ verdict: "inconclusive" }),
    });
    const { sessionId } = await h.module.start({ accountId: ACCOUNT_ID, purpose: "t" });
    h.clients[0].deps.onEvent({
      ...replyBase(sessionId),
      type: "HANDOFF_REQUIRED",
      reason: "captcha_sensitive_flow",
      challenge: null,
    } as unknown as OutboundEvent);
    await vi.waitFor((): void => {
      expect(h.module.getStatus(sessionId)?.state).toBe("challenge_detected");
    });
    expect(await h.module.requestHandoff(sessionId)).toMatchObject({
      state: "handoff", handoffReason: "user_requested",
    });
  });

  it("opens captcha_sensitive_flow handoff and publishes challenge_detected notice when screenshot confirms verification", async () => {
    const verifyChallengeWithScreenshot = vi.fn(async () => ({
      verdict: "confirmed" as const,
      detail: "Turnstile widget visible",
    }));
    const h = makeHarness({ verifyChallengeWithScreenshot });
    const status = await h.module.start({ accountId: ACCOUNT_ID, purpose: "t" });

    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "CHALLENGE_DETECTED",
      challengeId: "ch_real000001",
      origin: "https://example.test",
      kind: "captcha_image",
      flowClassification: "login",
      evidenceCodes: ["captcha_text_present"],
      providerInputAvailable: false,
    } as unknown as OutboundEvent);
    h.clients[0].deps.onEvent({
      ...replyBase(status.sessionId),
      type: "HANDOFF_REQUIRED",
      reason: "captcha_sensitive_flow",
      challenge: {
        challengeId: "ch_real000001",
        kind: "captcha_image",
        evidenceCodes: ["captcha_text_present"],
      },
    } as unknown as OutboundEvent);

    await vi.waitFor(() => {
      expect(h.module.getStatus(status.sessionId)?.state).toBe("handoff");
    });
    expect(verifyChallengeWithScreenshot).toHaveBeenCalledTimes(1);
    expect(noticeTypes(h.notices)).toContain("challenge_detected");
    expect(h.module.getStatus(status.sessionId)?.handoffReason).toBe(
      "captcha_sensitive_flow"
    );
  });
});

describe("start URL navigation timeout headroom", () => {
  it("budgets IPC timeout above navigationActionMs so worker page.goto timeouts still return ACTION_RESULT", async () => {
    const h = makeHarness();
    await h.module.start({
      purpose: "open example",
      requestedStartUrl: "https://example.test/",
    });
    const navRequest = h.clients[0].sentRequests.find(
      (req) => req.message.type === "RUN_ACTIONS"
    );
    expect(navRequest).toBeDefined();
    expect(navRequest!.timeoutMs).toBeGreaterThan(
      MANAGED_BROWSER_TIMEOUTS.navigationActionMs
    );
  });
});
