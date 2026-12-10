/**
 * Private Computer Use stdio backend transport (design §3.2, §4, §10.4; T01a).
 *
 * The desktop backend is a PRIVATE stdio MCP server owned by the session
 * (the plugin's reviewed-subset server). This transport is the only way the
 * host talks to it and enforces the design's isolation rules:
 *
 *  - STRICT allowlists on discovery AND invocation: only the reviewed
 *    read-only extensions and the approved input subset are ever named;
 *    everything else the server advertises (shell, registry, filesystem,
 *    process, telemetry) is filtered out and can never be called through
 *    this transport, even by name;
 *  - the backend must prove its protocol version and its CAPABILITY to
 *    capture and dispatch before any call (discovery alone is not readiness);
 *  - every call is deadline-bounded; a hung or exited backend terminates the
 *    owned session (process-tree shutdown is the session owner's);
 *  - every wire document passes the pinned contract normalizers — the
 *    backend never speaks host types directly.
 *
 * Electron-free and SDK-agnostic: the MCP session (official SDK client) is
 * injected, so framing, CJK text and result blocks are exercised by the
 * session implementation's own tests.
 */
import { z } from "zod";
import {
  ComputerUseError,
  type ComputerUseObserveContext,
} from "@/entityTypes/computerUseTypes";
import {
  ComputerUseContractDesktopAdapter,
  normalizeObservation,
  normalizeOutcome,
  normalizeWindows,
  normalizeWireError,
  type ContractDesktopAdapterOptions,
  type DesktopBackendTransport,
  type DesktopDispatchContext,
  type WireActionOutcome,
  type WireError,
  type WireObservation,
  type WireTypedAction,
  type WireWindowRecord,
} from "@/service/computerUse/ComputerUseContractDesktopAdapter";

/** The plugin's pinned protocol version (contracts/desktop/capabilities-v1). */
export const COMPUTER_USE_BACKEND_PROTOCOL_VERSION = "2025-06-18";

/** Reviewed read-only extensions the host may call (discovery allowlist). */
export const COMPUTER_USE_READONLY_TOOLS = [
  "backend_readiness",
  "process_integrity",
  "window_at_point",
  "list_windows",
  "display_state",
  "screenshot",
] as const;

/** Approved input subset (invocation allowlist), by wire action kind. */
export const COMPUTER_USE_INPUT_TOOLS = {
  click: "click",
  type: "type_text",
  scroll: "scroll",
  move: "move_to",
  drag: "drag",
  keys: "press_key",
} as const;

/** Approved safety/control tools (teardown held-input release, audit R03). */
export const COMPUTER_USE_CONTROL_TOOLS = ["release_held_input"] as const;

const DISCOVERY_ALLOWLIST: ReadonlySet<string> = new Set<string>([
  ...COMPUTER_USE_READONLY_TOOLS,
  ...COMPUTER_USE_CONTROL_TOOLS,
  ...Object.values(COMPUTER_USE_INPUT_TOOLS),
]);

export const COMPUTER_USE_CALL_TIMEOUT_MS = 15_000;
export const COMPUTER_USE_CLOSE_TIMEOUT_MS = 2_000;
const MAX_RESULT_CHARS = 16 * 1024 * 1024;

/** The narrow MCP session surface this transport needs (production: the official SDK client). */
export interface McpBackendSession {
  connect(): Promise<void>;
  listTools(): Promise<readonly { readonly name: string }[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options: { readonly timeoutMs: number; readonly signal: AbortSignal }
  ): Promise<{
    readonly content: readonly { readonly type: string; readonly text?: string }[];
    readonly isError?: boolean;
  }>;
  /** Terminate the owned session (process tree) and release it. Idempotent. */
  close(): Promise<void>;
}

export interface McpBackendTransportOptions {
  readonly callTimeoutMs?: number;
  readonly closeTimeoutMs?: number;
  readonly expectedProtocolVersion?: string;
  /** Audit R03: invoked when a tool call times out or the backend disconnects. */
  readonly onBackendFailed?: (reason: string) => void;
}

/** Action kinds the transport can map to a reviewed tool. */
export const COMPUTER_USE_WIRE_ACTION_KINDS = ["click", "type", "scroll", "move", "drag", "keys"] as const;

/**
 * Strict contract schema for `capabilities-v1` (public capability reporting).
 * Rejects unknown contractVersion and unknown action kinds.
 */
const backendCapabilitiesSchema = z
  .object({
    backendVersion: z.string().min(1).max(64),
    protocolVersion: z.string().min(1).max(32),
    contractVersion: z.literal(1),
    supportedActions: z
      .array(z.enum(COMPUTER_USE_WIRE_ACTION_KINDS))
      .min(1)
      .max(16)
      .refine((actions) => new Set(actions).size === actions.length, {
        message: "supportedActions must not contain duplicates",
      }),
    permissions: z
      .object({
        accessibility: z.enum(["granted", "denied", "not_determined", "unsupported_platform"]),
        screenRecording: z.enum(["granted", "denied", "not_determined", "unsupported_platform"]),
        inputMonitoring: z.enum(["granted", "denied", "not_determined", "unsupported_platform"]),
      })
      .strict(),
    plannerMode: z.enum(["local_only", "visual_planner"]),
    displaySupport: z.object({ multiMonitor: z.boolean(), mixedDpi: z.boolean() }).strict(),
    grounder: z
      .object({
        state: z.enum(["not_installed", "installing", "ready", "unavailable"]),
        provider: z.string().max(128),
      })
      .strict()
      .optional(),
  })
  .strict();

export type BackendCapabilitiesDocument = z.infer<typeof backendCapabilitiesSchema>;

/** Strict intake of a `capabilities-v1` document; throws typed on violation. */
export function parseBackendCapabilities(value: unknown): BackendCapabilitiesDocument {
  const parsed = backendCapabilitiesSchema.safeParse(value);
  if (!parsed.success) {
    throw backendUnavailable(
      `Backend capabilities violate capabilities-v1: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`
    );
  }
  return parsed.data;
}

/**
 * Strict wire readiness document returned by the private `backend_readiness`
 * tool (audit R03): requires contractVersion === 1, explicit `capture` and
 * `dispatch` flags, and a consistent `supportedActions` list derived from
 * callable tools.
 */
const backendReadinessSchema = z
  .object({
    ok: z.literal(true).optional(),
    backendVersion: z.string().min(1).max(64),
    protocolVersion: z.string().min(1).max(32),
    contractVersion: z.literal(1),
    discovery: z.boolean().optional(),
    capture: z.boolean(),
    dispatch: z.boolean(),
    supportedActions: z
      .array(z.enum(COMPUTER_USE_WIRE_ACTION_KINDS))
      .max(16)
      .refine((actions) => new Set(actions).size === actions.length, {
        message: "supportedActions must not contain duplicates",
      }),
    wiredTools: z.array(z.string().min(1).max(64)).max(64).optional(),
    unwiredUpstreamTools: z.array(z.string().min(1).max(64)).max(64).optional(),
    pin: z.record(z.string(), z.unknown()).nullable().optional(),
    permissions: z.record(z.string(), z.string()).optional(),
    displaySupport: z.object({ multiMonitor: z.boolean(), mixedDpi: z.boolean() }).strict().optional(),
    grounder: z.object({ state: z.string(), provider: z.string() }).strict().optional(),
    plannerMode: z.enum(["local_only", "visual_planner"]).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.dispatch && data.supportedActions.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["supportedActions"],
        message: "dispatch=true requires at least one supportedAction",
      });
    }
    if (!data.dispatch && data.supportedActions.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["supportedActions"],
        message: "dispatch=false must report an empty supportedActions list",
      });
    }
  });

export type BackendReadiness = z.infer<typeof backendReadinessSchema>;

/** Strict intake of a `backend_readiness` document; throws typed on violation. */
export function parseBackendReadiness(value: unknown): BackendReadiness {
  const parsed = backendReadinessSchema.safeParse(value);
  if (!parsed.success) {
    throw backendUnavailable(
      `Backend readiness violates capabilities-v1: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`
    );
  }
  return parsed.data;
}

function backendUnavailable(message: string): ComputerUseError {
  return new ComputerUseError("backend_unavailable", message);
}

/** The single text block of a tool result, bounded; JSON parsed. */
function parseJsonContent(
  content: readonly { readonly type: string; readonly text?: string }[],
  what: string
): unknown {
  const text = content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("");
  if (text.length === 0) throw backendUnavailable(`Backend returned no text for ${what}`);
  if (text.length > MAX_RESULT_CHARS) throw backendUnavailable(`Backend ${what} exceeds the size bound`);
  try {
    return JSON.parse(text);
  } catch {
    throw backendUnavailable(`Backend ${what} is not JSON`);
  }
}

/** Tool arguments for a typed action: the wire action minus its kind (the tool name carries it). */
function argsForAction(action: WireTypedAction): Record<string, unknown> {
  const { kind: _kind, ...rest } = action;
  return rest;
}

/**
 * Audit R05: the private correlation + checked-target context of one dispatch.
 * Opaque host handles travel together with the host-resolved, checked geometry
 * so the native side never has to trust a handle it cannot map.
 */
function wireDispatchContext(context: DesktopDispatchContext): Record<string, unknown> {
  return {
    context: {
      sessionId: context.sessionId,
      sessionGeneration: context.sessionGeneration,
      actionId: context.actionId,
      ...(context.resolvedTarget
        ? {
            resolvedTarget: {
              observationId: context.resolvedTarget.observationId,
              point: { x: context.resolvedTarget.capturePoint.x, y: context.resolvedTarget.capturePoint.y },
              region: { ...context.resolvedTarget.region },
            },
          }
        : {}),
      ...(context.resolvedDestinationTarget
        ? {
            resolvedDestination: {
              observationId: context.resolvedDestinationTarget.observationId,
              point: {
                x: context.resolvedDestinationTarget.capturePoint.x,
                y: context.resolvedDestinationTarget.capturePoint.y,
              },
              region: { ...context.resolvedDestinationTarget.region },
            },
          }
        : {}),
    },
  };
}

export class ComputerUseMcpBackendTransport implements DesktopBackendTransport {
  private readonly callTimeoutMs: number;
  private readonly closeTimeoutMs: number;
  private readonly expectedProtocolVersion: string;
  private readonly onBackendFailed: ((reason: string) => void) | undefined;
  private readiness: BackendReadiness | null = null;
  /** Tool names the backend advertises AND the host may call. */
  private discoveredAllowlisted: ReadonlySet<string> = new Set();
  private terminated = false;

  constructor(
    private readonly session: McpBackendSession,
    options: McpBackendTransportOptions = {}
  ) {
    this.callTimeoutMs = options.callTimeoutMs ?? COMPUTER_USE_CALL_TIMEOUT_MS;
    this.closeTimeoutMs = options.closeTimeoutMs ?? COMPUTER_USE_CLOSE_TIMEOUT_MS;
    this.expectedProtocolVersion =
      options.expectedProtocolVersion ?? COMPUTER_USE_BACKEND_PROTOCOL_VERSION;
    this.onBackendFailed = options.onBackendFailed;
  }

  /** The reviewed subset this backend actually advertises (diagnostics). */
  get allowlistedTools(): readonly string[] {
    return [...this.discoveredAllowlisted].sort();
  }

  async capabilities(): Promise<BackendReadiness> {
    if (this.readiness) return this.readiness;
    await this.ensureConnected();
    const readiness = parseBackendReadiness(await this.callJson("backend_readiness", {}, "readiness"));
    if (typeof readiness.protocolVersion !== "string" || readiness.protocolVersion !== this.expectedProtocolVersion) {
      // Negotiated protocol mismatch: never talk a protocol the host was not
      // reviewed against (protocol_mismatch).
      await this.terminate();
      throw new ComputerUseError(
        "backend_unavailable",
        `Backend protocol ${String(readiness.protocolVersion)} does not match the pinned ${this.expectedProtocolVersion} [protocol_mismatch]`
      );
    }
    this.readiness = readiness;
    return readiness;
  }

  async listWindows(): Promise<readonly WireWindowRecord[]> {
    // Audit R03: prove protocol + contract readiness BEFORE calling list_windows.
    const readiness = await this.capabilities();
    if (readiness.wiredTools && !readiness.wiredTools.includes("list_windows")) {
      throw backendUnavailable("Backend readiness reports list_windows is not wired");
    }
    const wire = await this.callJson("list_windows", {}, "list_windows") as { windows?: unknown };
    if (!wire || typeof wire !== "object" || !Array.isArray(wire.windows)) {
      throw backendUnavailable("Backend list_windows returned no window list");
    }
    // Validate through the pinned contract; the adapter normalizes again
    // from the same wire bytes, so the transport returns the wire document.
    normalizeWindows(wire.windows);
    return wire.windows as WireWindowRecord[];
  }

  async observe(
    request: {
      readonly targetWindowId: string;
      readonly sessionId?: string;
      readonly sessionGeneration?: number;
      readonly requestId?: string;
    }
  ): Promise<WireObservation> {
    const targetWindowId = request.targetWindowId;
    await this.ensureConnected();
    await this.requireCapability("capture", "observe");
    const context: ComputerUseObserveContext | undefined =
      request.sessionId !== undefined && request.sessionGeneration !== undefined
        ? {
            sessionId: request.sessionId,
            generation: request.sessionGeneration,
            requestId: request.requestId ?? "",
          }
        : undefined;
    const wire = await this.callJson(
      "display_state",
      {
        target_window_id: targetWindowId,
        ...(request.sessionId !== undefined ? { session_id: request.sessionId } : {}),
        ...(request.sessionGeneration !== undefined ? { session_generation: request.sessionGeneration } : {}),
        ...(request.requestId !== undefined ? { request_id: request.requestId } : {}),
      },
      "display_state"
    );
    // The backend answers with the pinned observation document; correlation
    // (generation, request id, window) is enforced here before the adapter
    // normalizes the same wire document for the supervisor.
    normalizeObservation(wire, {
      expectedWindowId: targetWindowId,
      expectedGeneration: context?.generation,
      requestId: request.requestId,
    });
    return wire as WireObservation;
  }

  async dispatch(
    action: WireTypedAction,
    context?: DesktopDispatchContext
  ): Promise<WireActionOutcome> {
    await this.ensureConnected();
    const readiness = await this.requireCapability("dispatch", "dispatch");
    // Audit R03: match the exact action kind against readiness.supportedActions.
    if (!readiness.supportedActions.includes(action.kind)) {
      throw backendUnavailable(
        `Backend readiness does not support action kind '${action.kind}'`
      );
    }
    const tool = COMPUTER_USE_INPUT_TOOLS[action.kind];
    if (!this.discoveredAllowlisted.has(tool)) {
      throw backendUnavailable(`Backend does not advertise the reviewed tool '${tool}'`);
    }
    const args = context
      ? { ...argsForAction(action), ...wireDispatchContext(context) }
      : argsForAction(action);
    const wire = await this.callJson(tool, args, tool);
    // Validate as an outcome (typed failure for not_dispatched/failed); the
    // outcome must answer THIS action's id (audit R05).
    normalizeOutcome(wire, context?.actionId);
    return wire as WireActionOutcome;
  }

  async releaseHeldInput(): Promise<void> {
    if (this.terminated) return;
    if (!this.discoveredAllowlisted.has("release_held_input")) return;
    const controller = new AbortController();
    await this.withDeadline(
      this.session.callTool("release_held_input", {}, { timeoutMs: this.callTimeoutMs, signal: controller.signal }),
      "release_held_input",
      controller
    );
  }

  async dispose(): Promise<void> {
    await this.terminate();
  }

  /* --------------------------------- plumbing --------------------------------- */

  private async ensureConnected(): Promise<void> {
    if (this.terminated) {
      throw backendUnavailable("Backend session was terminated");
    }
    if (this.discoveredAllowlisted.size > 0) return;
    try {
      await this.session.connect();
      const tools = await this.session.listTools();
      // Discovery allowlist: the host only ever sees — and can only call —
      // the reviewed subset, whatever else the server advertises.
      this.discoveredAllowlisted = new Set(
        tools.map((tool) => tool.name).filter((name) => DISCOVERY_ALLOWLIST.has(name))
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.terminate();
      this.onBackendFailed?.(`connect: ${message}`);
      throw backendUnavailable(`Backend connect failed: ${message}`);
    }
  }

  private async requireCapability(capability: "capture" | "dispatch", operation: string): Promise<BackendReadiness> {
    const readiness: BackendReadiness = await this.capabilities();
    if (readiness[capability] !== true) {
      throw backendUnavailable(
        `Backend reports no ${capability} capability — ${operation} is not available (discovery only)`
      );
    }
    return readiness;
  }

  private async callJson(tool: string, args: Record<string, unknown>, what: string): Promise<unknown> {
    if (!this.discoveredAllowlisted.has(tool)) {
      throw backendUnavailable(`Backend does not advertise the reviewed tool '${tool}'`);
    }
    let result: Awaited<ReturnType<McpBackendSession["callTool"]>>;
    try {
      // The transport bounds the call itself AND aborts the signal on deadline;
      // a session that ignores its deadline can never hold the host hostage.
      const controller = new AbortController();
      result = await this.withDeadline(
        this.session.callTool(tool, args, { timeoutMs: this.callTimeoutMs, signal: controller.signal }),
        what,
        controller
      );
    } catch (error) {
      // A hung, crashed or disconnected backend is terminated (with bounded close);
      // the host never keeps talking to a process it cannot account for.
      const message = error instanceof Error ? error.message : String(error);
      await this.terminate();
      this.onBackendFailed?.(`${what}: ${message}`);
      throw backendUnavailable(`Backend ${what} failed: ${message}`);
    }
    if (result.isError) {
      const wire = parseJsonContent(result.content, `${what} error`);
      throw normalizeWireError(wire as WireError);
    }
    return parseJsonContent(result.content, what);
  }

  private async withDeadline<T>(
    call: Promise<T>,
    what: string,
    controller?: AbortController,
    timeoutMs = this.callTimeoutMs
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(new Error(`${what} exceeded the ${timeoutMs} ms call deadline`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([call, deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async terminate(): Promise<void> {
    if (this.terminated) return;
    this.terminated = true;
    try {
      // Audit R03: bound close() so a hung backend process can never stall a
      // timed-out tool call or session Stop.
      await this.withDeadline(this.session.close(), "close", undefined, this.closeTimeoutMs);
    } catch {
      /* the owner's exit confirmation is the authority on termination */
    }
  }
}

/** Convenience: a contract adapter bound to a private backend transport. */
export function createContractDesktopAdapter(
  session: McpBackendSession,
  options?: McpBackendTransportOptions,
  adapterOptions?: ContractDesktopAdapterOptions
): ComputerUseContractDesktopAdapter {
  return new ComputerUseContractDesktopAdapter(
    new ComputerUseMcpBackendTransport(session, options),
    adapterOptions
  );
}
