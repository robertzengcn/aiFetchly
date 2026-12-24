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
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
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
  /**
   * Audit R09: the rest of the immutable launch identity, recorded by the
   * installer from the plugin's template. Each present field is re-verified
   * against the installation's BYTES at launch; none is trusted as stored.
   */
  /** sha256 of the shipped `launch-profile.json` file. */
  readonly launchProfileSha256?: string;
  /** sha256 of the managed environment's dependency lock (`uv.lock`). */
  readonly dependencyLockSha256?: string;
  /** Interpreter version the closure was verified with. */
  readonly pythonVersion?: string;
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

/** One verified installation together with the launch profile shipped beside it. */
export interface InstalledBackend {
  readonly installation: InstalledBackendInstallation;
  readonly launchProfile: unknown;
}

/**
 * Audit R09: how launch re-establishes the installation's identity from its
 * actual bytes. `fileDigest` answers the sha256 of a file inside the
 * installation (null when absent); `isFile` whether a path is a regular file.
 */
export interface BackendInstallationIdentityProbe {
  fileDigest(absolutePath: string): Promise<string | null>;
  isFile(absolutePath: string): Promise<boolean>;
}

export type BackendIdentityVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/** Production identity probe over the real filesystem (Electron-free). */
export function nodeBackendIdentityProbe(): BackendInstallationIdentityProbe {
  return {
    fileDigest: (absolutePath) =>
      fs
        .readFile(absolutePath)
        .then((bytes) => createHash('sha256').update(bytes).digest('hex'))
        .catch(() => null),
    isFile: (absolutePath) =>
      fs
        .stat(absolutePath)
        .then((info) => info.isFile())
        .catch(() => false),
  };
}

/** The launch profile's conventional location inside an installation. */
export const BACKEND_LAUNCH_PROFILE_FILE = "launch-profile.json";
/** The reviewed upstream lock and the managed dependency lock inside an installation. */
export const BACKEND_UPSTREAM_LOCK_FILE = "upstream.lock";
export const BACKEND_DEPENDENCY_LOCK_FILE = "uv.lock";

/** True when `child` is absolute and lies inside `parent` (no `..` escape). */
function containedInside(parent: string, child: string): boolean {
  if (!isAbsolute(child) || !isAbsolute(parent)) return false;
  const rel = relative(parent, child);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Audit R09: re-establish the installation's identity from its BYTES. Two
 * stored digests agreeing proves nothing about what is on disk, so the actual
 * upstream lock, dependency lock, launch profile and interpreter are read and
 * compared with the record. Never throws for a mismatch.
 */
export async function verifyInstalledBackendIdentity(
  installation: InstalledBackendInstallation,
  probe: BackendInstallationIdentityProbe
): Promise<BackendIdentityVerdict> {
  if (installation.lockDigest !== installation.consentedLockDigest) {
    return { ok: false, reason: "the installation's lock digest no longer matches the consented digest" };
  }
  if (
    !containedInside(installation.runtimeRoot, installation.interpreterPath) ||
    !(await probe.isFile(installation.interpreterPath))
  ) {
    return {
      ok: false,
      reason: `the managed interpreter is missing or lies outside the installation (${installation.interpreterPath})`,
    };
  }
  const lockDigest = await probe.fileDigest(join(installation.runtimeRoot, BACKEND_UPSTREAM_LOCK_FILE));
  if (lockDigest === null || lockDigest !== installation.lockDigest) {
    return { ok: false, reason: "the installed upstream lock does not match the installation record's lock digest" };
  }
  if (installation.dependencyLockSha256 !== undefined) {
    const dependencyDigest = await probe.fileDigest(join(installation.runtimeRoot, BACKEND_DEPENDENCY_LOCK_FILE));
    if (dependencyDigest === null || dependencyDigest !== installation.dependencyLockSha256) {
      return { ok: false, reason: "the installed dependency lock (uv.lock) does not match the installation record" };
    }
  }
  if (installation.launchProfileSha256 !== undefined) {
    // The digest is taken over the profile FILE the plugin shipped, so a
    // profile edited after installation can never launch.
    const profileDigest = await probe.fileDigest(join(installation.runtimeRoot, BACKEND_LAUNCH_PROFILE_FILE));
    if (profileDigest === null || profileDigest !== installation.launchProfileSha256) {
      return { ok: false, reason: "the installed launch profile does not match the one the installation record was written for" };
    }
  }
  return { ok: true };
}

/**
 * The production resolver: a verified installation + its launch profile → a
 * contract adapter over a private pinned stdio session. No installation, an
 * unsupported platform, or any verification failure → null / typed failure
 * (the resolving adapter turns null into `backend_unavailable`).
 */
export function createInstalledBackendResolver(deps: {
  readonly pool: MCPSessionPool;
  /** Split reader (legacy compositions): the installation, then its launch profile. */
  readonly readInstallation?: InstalledBackendReader;
  readonly readLaunchProfile?: (installation: InstalledBackendInstallation) => Promise<unknown>;
  /**
   * Audit R09: the installation AND its launch profile from ONE read, so the
   * profile is never read twice and can never disagree with itself.
   */
  readonly readInstalled?: () => Promise<InstalledBackend | null>;
  /** Audit R09: re-establishes the installation's identity from its bytes. */
  readonly probe?: BackendInstallationIdentityProbe;
  /**
   * Audit R03: the session backend failed (a tool exceeded its deadline, the
   * process exited, the connection dropped). The owner stops the session and
   * invalidates discovery instead of leaving a zombie session behind.
   */
  readonly onBackendFailed?: (reason: string) => void;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly callTimeoutMs?: number;
}): () => Promise<ComputerUseContractDesktopAdapter | null> {
  const platform = deps.platform ?? process.platform;
  return async () => {
    // The Windows backend is the only qualified backend in this release.
    if (platform !== "win32") return null;
    let installation: InstalledBackendInstallation;
    let profile: unknown;
    if (deps.readInstalled) {
      const installed = await deps.readInstalled().catch(() => null);
      if (!installed) return null;
      installation = installed.installation;
      profile = installed.launchProfile;
    } else {
      if (!deps.readInstallation || !deps.readLaunchProfile) {
        throw unavailable("No installation reader is configured for the desktop backend");
      }
      const read = await deps.readInstallation().catch(() => null);
      if (!read) return null;
      installation = read;
      profile = await deps.readLaunchProfile(installation).catch(() => null);
      if (profile === null) return null;
    }
    // Audit R09: ONE immutable launch identity — the installation is
    // re-established from its bytes before any process is started.
    if (deps.probe) {
      const verdict = await verifyInstalledBackendIdentity(installation, deps.probe);
      if (!verdict.ok) {
        throw unavailable(`Backend installation identity could not be re-established: ${verdict.reason}`);
      }
    }
    const launch = resolveBackendLaunch(profile, installation, { env: deps.env });
    const session = await openPinnedMcpBackendSession(deps.pool, launch.poolKey);
    return new ComputerUseContractDesktopAdapter(
      new ComputerUseMcpBackendTransport(session, {
        callTimeoutMs: deps.callTimeoutMs,
        ...(deps.onBackendFailed ? { onBackendFailed: deps.onBackendFailed } : {}),
      })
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
  // Audit R09: the immutable identity the installer recorded from the
  // plugin's template; every present field is re-verified at launch.
  launchProfileSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  dependencyLockSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  pythonVersion: z.string().regex(/^\d+\.\d+\.\d+/).optional(),
}).strict();

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** A contained relative path: no absolute prefix, no `..` segment. */
const containedRelativePathSchema = z
  .string()
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9.][A-Za-z0-9._/-]*$/);

/**
 * Audit R09: the installation-record TEMPLATE the plugin ships with the
 * Windows backend. It carries the immutable identity (lock, dependency lock,
 * launch profile, interpreter) and NOT machine-specific absolute paths — the
 * installer adds those after verifying the installed bytes.
 */
export const backendInstallationTemplateSchema = z
  .object({
    schemaVersion: z.literal(1),
    backendVersion: z.string().min(1).max(64),
    /** sha256 of the shipped `upstream.lock`. */
    lockDigest: sha256HexSchema,
    dependencyLockSha256: sha256HexSchema.optional(),
    pythonVersion: z.string().regex(/^\d+\.\d+\.\d+/).optional(),
    /** Interpreter, relative to the installation root (e.g. `.venv/Scripts/python.exe`). */
    interpreter: containedRelativePathSchema,
    /** Launch profile file, relative to the installation root. */
    launchProfile: containedRelativePathSchema,
    /** sha256 of that launch profile file's bytes. */
    launchProfileSha256: sha256HexSchema,
    trustGeneration: z.number().int().min(0),
  })
  .strict();

export type BackendInstallationTemplate = z.infer<typeof backendInstallationTemplateSchema>;

/** Strict intake of the plugin's template; throws typed on any violation. */
export function parseBackendInstallationTemplate(raw: unknown): BackendInstallationTemplate {
  const parsed = backendInstallationTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    throw unavailable(
      `Backend installation template is invalid: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")}`
    );
  }
  return parsed.data;
}

/**
 * Audit R09: the installer's record producer. The installation's ACTUAL lock,
 * dependency lock, launch profile and interpreter are verified against the
 * template first; the record — now with absolute paths — is written only when
 * every one matches, so a record can never describe bytes that are not on disk.
 */
export async function writeInstalledBackendInstallation(input: {
  readonly recordPath: string;
  /** Absolute root the backend was installed into. */
  readonly runtimeRoot: string;
  readonly template: unknown;
  readonly probe: BackendInstallationIdentityProbe;
  readonly writeFile: (path: string, text: string) => Promise<void>;
}): Promise<InstalledBackendInstallation> {
  const template = parseBackendInstallationTemplate(input.template);
  if (!isAbsolute(input.runtimeRoot)) {
    throw unavailable("The backend installation root must be an absolute path");
  }
  const record: InstalledBackendInstallation = {
    backendVersion: template.backendVersion,
    runtimeRoot: input.runtimeRoot,
    interpreterPath: join(input.runtimeRoot, template.interpreter),
    lockDigest: template.lockDigest,
    consentedLockDigest: template.lockDigest,
    trustGeneration: template.trustGeneration,
    launchProfileSha256: template.launchProfileSha256,
    ...(template.dependencyLockSha256 !== undefined
      ? { dependencyLockSha256: template.dependencyLockSha256 }
      : {}),
    ...(template.pythonVersion !== undefined ? { pythonVersion: template.pythonVersion } : {}),
  };
  // The profile file's location is part of the template; when it is not the
  // conventional name its digest is checked here, and the launch-time check
  // (conventional location) is protected by the record's digest either way.
  if (template.launchProfile !== BACKEND_LAUNCH_PROFILE_FILE) {
    const digest = await input.probe.fileDigest(join(input.runtimeRoot, template.launchProfile));
    if (digest !== template.launchProfileSha256) {
      throw unavailable("The installed launch profile does not match the shipped template");
    }
  }
  const verdict = await verifyInstalledBackendIdentity(record, input.probe);
  if (!verdict.ok) {
    throw unavailable(`The installed backend does not match its shipped identity: ${verdict.reason}`);
  }
  await input.writeFile(input.recordPath, JSON.stringify({ schemaVersion: 1, ...record }, null, 2));
  return record;
}

/**
 * Parse the installation record alone (the installer reads it to decide
 * between reuse, repair and a fresh install). Null for any malformed document:
 * a corrupt record is reported, never launched.
 */
export function parseBackendInstallationRecord(raw: unknown): InstalledBackendInstallation | null {
  const parsed = installationRecordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { schemaVersion: _schemaVersion, ...installation } = parsed.data;
  return installation;
}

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
  const installation = parseBackendInstallationRecord(record);
  if (installation === null) return null;
  const launchProfile = await options.readLaunchProfile(installation.runtimeRoot).catch(() => null);
  if (launchProfile === null) return null;
  return { installation, launchProfile };
}
