/**
 * Verified backend launch (design §4.2, §6.1, §10.2; T01a).
 *
 * A session backend is launched ONLY from a verified installation and its
 * shipped launch profile, resolved to ABSOLUTE paths:
 *
 *  - the installation's lock digest must equal the consented digest (an
 *    update or revocation underneath the host is `backend_unavailable`, never
 *    a silent switch), and the profile must itself demand a pinned lock;
 *  - every template placeholder is substituted with an absolute path from the
 *    installation — an unresolved placeholder or a relative path is refused;
 *  - the environment is built ONLY from the profile's inherit allowlist plus
 *    its explicit extras (no global PATH, no PYTHONPATH), so the private
 *    launch never resolves or downloads anything;
 *  - the connection is owned by one session: pinned in the MCP session pool
 *    for the backend's lifetime and removed on close (process-tree shutdown).
 *
 * Electron-free.
 */
import { isAbsolute } from "node:path";
import { z } from "zod";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import type { MCPClientConfig } from "@/modules/MCPClient";
import { MCPSessionPool, type McpSessionKey } from "@/service/MCPSessionPool";
import {
  ComputerUseContractDesktopAdapter,
} from "@/service/computerUse/ComputerUseContractDesktopAdapter";
import {
  ComputerUseMcpBackendTransport,
  type McpBackendSession,
} from "@/service/computerUse/ComputerUseMcpBackendTransport";

/* ------------------------------ launch profile ------------------------------ */

const PLACEHOLDER_PATTERN = /<([a-z0-9-]+)>/g;

const launchProfileSchema = z.object({
  version: z.literal(1),
  transport: z.literal("stdio-jsonrpc"),
  argvTemplate: z.array(z.string().min(1)).min(1),
  cwd: z.string().min(1),
  envPolicy: z.object({
    inherit: z.array(z.string().min(1)),
    telemetry: z.literal("disabled"),
    noGlobalPath: z.literal(true),
    extra: z.record(z.string(), z.string()),
  }).strict(),
  stdoutPolicy: z.literal("protocol-only"),
  upstreamLockRequired: z.literal("pinned"),
}).strict();

export type VerifiedLaunchProfile = z.infer<typeof launchProfileSchema>;

/** A verified installation of the desktop backend (absolute paths, immutable identity). */
export interface InstalledBackendInstallation {
  readonly backendVersion: string;
  /** Absolute root of the installed backend environment. */
  readonly runtimeRoot: string;
  /** Absolute path of the managed interpreter the profile launches. */
  readonly interpreterPath: string;
  /** sha256 of the shipped upstream lock (immutable identity). */
  readonly lockDigest: string;
  /** The lock digest the host consented to at install time. */
  readonly consentedLockDigest: string;
  /** Trust generation; a bump invalidates every pooled session. */
  readonly trustGeneration: number;
}

export interface BackendLaunch {
  readonly config: MCPClientConfig;
  readonly poolKey: McpSessionKey;
  readonly identity: { readonly backendVersion: string; readonly lockDigest: string };
}

export const COMPUTER_USE_BACKEND_OWNER_ID = "computer-use-backend";

function unavailable(message: string): ComputerUseError {
  return new ComputerUseError("backend_unavailable", message);
}

/**
 * Validate the shipped profile against the installation and resolve it to a
 * launch configuration. Every refusal is typed `backend_unavailable`.
 */
export function resolveBackendLaunch(
  profile: unknown,
  installation: InstalledBackendInstallation,
  options: { readonly env?: NodeJS.ProcessEnv; readonly timeoutMs?: number } = {}
): BackendLaunch {
  if (installation.lockDigest !== installation.consentedLockDigest) {
    throw unavailable(
      "Backend installation changed since consent (lock digest mismatch) — reinstall before starting a session"
    );
  }
  const parsed = launchProfileSchema.safeParse(profile);
  if (!parsed.success) {
    throw unavailable(`Backend launch profile is invalid: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
  }
  const verified = parsed.data;
  for (const path of [installation.runtimeRoot, installation.interpreterPath]) {
    if (!isAbsolute(path)) {
      throw unavailable("Backend installation paths must be absolute");
    }
  }
  const substitutions: Record<string, string> = {
    "managed-python": installation.interpreterPath,
    "managed-env-root": installation.runtimeRoot,
  };
  const substitute = (value: string, what: string): string => {
    const resolved = value.replace(PLACEHOLDER_PATTERN, (whole, name: string) => {
      const replacement = substitutions[name.toLowerCase()];
      if (replacement === undefined) throw unavailable(`Backend launch profile has an unresolved placeholder ${whole} in ${what}`);
      return replacement;
    });
    if (resolved.includes("<") || resolved.includes(">")) {
      throw unavailable(`Backend launch profile ${what} still carries a placeholder`);
    }
    return resolved;
  };
  const [command, ...args] = verified.argvTemplate.map((part, index) => substitute(part, index === 0 ? "argvTemplate[0]" : "argvTemplate"));
  if (!isAbsolute(command)) {
    throw unavailable("Backend launch command must resolve to an absolute path");
  }
  const cwd = substitute(verified.cwd, "cwd");
  if (!isAbsolute(cwd)) {
    throw unavailable("Backend launch cwd must resolve to an absolute path");
  }
  // Environment: ONLY the profile's inherit allowlist (case-insensitive on
  // Windows) plus its extras. PATH is never inherited (noGlobalPath).
  const source = options.env ?? process.env;
  const env: Record<string, string> = {};
  for (const name of verified.envPolicy.inherit) {
    if (name.toUpperCase() === "PATH") {
      throw unavailable("Backend launch profile may not inherit PATH");
    }
    const match = Object.keys(source).find((key) => key.toUpperCase() === name.toUpperCase());
    const value = match !== undefined ? source[match] : undefined;
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, verified.envPolicy.extra);
  const config: MCPClientConfig = {
    transport: "stdio",
    command,
    args,
    env,
    cwd,
    ownerId: COMPUTER_USE_BACKEND_OWNER_ID,
    timeout: options.timeoutMs,
  };
  return {
    config,
    poolKey: {
      serverId: COMPUTER_USE_BACKEND_OWNER_ID,
      launchConfig: config,
      trustGeneration: installation.trustGeneration,
    },
    identity: { backendVersion: installation.backendVersion, lockDigest: installation.lockDigest },
  };
}

/* ------------------------------ MCP session ------------------------------ */

/** Open the official-SDK client through the pool, pinned for the owner's lifetime. */
export async function openPinnedMcpBackendSession(
  pool: MCPSessionPool,
  key: McpSessionKey
): Promise<McpBackendSession> {
  const pinned = await pool.pinSession(key);
  const client = pinned.client;
  let closed = false;
  return {
    // The pool connects the client on acquire/pin; connecting again would
    // be a second handshake on the same process.
    connect: async () => undefined,
    listTools: async () => (await client.listTools()).map((tool) => ({ name: tool.name })),
    callTool: async (name, args, callOptions): Promise<{ readonly content: readonly { readonly type: string; readonly text?: string }[]; readonly isError: boolean }> => {
      const result = await client.callToolContent(name, args, {
        timeoutMs: callOptions.timeoutMs,
        signal: callOptions.signal,
        resetTimeoutOnProgress: false,
      });
      return {
        content: result.content.map((block) =>
          block.type === "text" ? { type: "text", text: block.text } : { type: block.type }
        ),
        isError: result.isError,
      };
    },
    close: async (): Promise<void> => {
      if (closed) return;
      closed = true;
      // Owned process tree: unpin, then evict — the pool disconnects its
      // client and drops the session so nothing reuses a terminated backend.
      pool.releasePinned(key);
      await pool.remove(key);
    },
  };
}

export interface InstalledBackendReader {
  (): Promise<InstalledBackendInstallation | null>;
}

/**
 * The production resolver: a verified installation + its launch profile → a
 * contract adapter over a private pinned stdio session. No installation, an
 * unsupported platform, or any verification failure → null / typed failure
 * (the resolving adapter turns null into `backend_unavailable`).
 */
export function createInstalledBackendResolver(deps: {
  readonly pool: MCPSessionPool;
  readonly readInstallation: InstalledBackendReader;
  readonly readLaunchProfile: (installation: InstalledBackendInstallation) => Promise<unknown>;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly callTimeoutMs?: number;
}): () => Promise<ComputerUseContractDesktopAdapter | null> {
  const platform = deps.platform ?? process.platform;
  return async () => {
    // The Windows backend is the only qualified backend in this release.
    if (platform !== "win32") return null;
    const installation = await deps.readInstallation().catch(() => null);
    if (!installation) return null;
    const profile = await deps.readLaunchProfile(installation).catch(() => null);
    if (!profile) return null;
    const launch = resolveBackendLaunch(profile, installation, { env: deps.env });
    const session = await openPinnedMcpBackendSession(deps.pool, launch.poolKey);
    return new ComputerUseContractDesktopAdapter(
      new ComputerUseMcpBackendTransport(session, { callTimeoutMs: deps.callTimeoutMs })
    );
  };
}

/* ------------------------------ installation record ------------------------------ */

const installationRecordSchema = z.object({
  schemaVersion: z.literal(1),
  backendVersion: z.string().min(1).max(64),
  runtimeRoot: z.string().min(1),
  interpreterPath: z.string().min(1),
  lockDigest: z.string().regex(/^[0-9a-f]{64}$/),
  consentedLockDigest: z.string().regex(/^[0-9a-f]{64}$/),
  trustGeneration: z.number().int().min(0),
}).strict();

/**
 * Read the installation record T02's installer writes beside the backend
 * (`<userData>/computer-use/backend-installation.json`) and the launch
 * profile shipped inside the installation. Absent or malformed → null: no
 * session starts on an unverifiable installation.
 */
export async function readInstalledBackendInstallation(options: {
  readonly recordPath: string;
  readonly readFile: (path: string) => Promise<string>;
  readonly readLaunchProfile: (runtimeRoot: string) => Promise<unknown>;
}): Promise<{ readonly installation: InstalledBackendInstallation; readonly launchProfile: unknown } | null> {
  let raw: string;
  try {
    raw = await options.readFile(options.recordPath);
  } catch {
    return null;
  }
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    return null; // corrupt record: never launch on a half-written installation
  }
  const parsed = installationRecordSchema.safeParse(record);
  if (!parsed.success) return null;
  const { schemaVersion: _schemaVersion, ...installation } = parsed.data;
  const launchProfile = await options.readLaunchProfile(installation.runtimeRoot).catch(() => null);
  if (launchProfile === null) return null;
  return { installation, launchProfile };
}
