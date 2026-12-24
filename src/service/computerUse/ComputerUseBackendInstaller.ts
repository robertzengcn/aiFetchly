/**
 * Managed Windows backend installer (T02; CU-INST-01/05–09/15; design §§4.2,
 * 7.8–7.9, 14.4) — the PRODUCER of `backend-installation.json`.
 *
 * The launch resolver only starts a backend from a verified installation
 * record. Until this module existed nothing wrote that record, so no real
 * session could ever start. The installer closes the loop:
 *
 *  - `prepareInstall` verifies the DELIVERED closure against the plugin's
 *    bound template (upstream lock, dependency lock, launch profile and — when
 *    the package ships one — every file of its package manifest) and returns a
 *    one-time consent offer bound to that identity;
 *  - `install` copies the closure into a versioned root, provisions the managed
 *    interpreter when the source does not ship one, writes the record only for
 *    bytes whose identity was re-established, and rolls back to the previous
 *    version's bytes AND record on any failure — including a failed launch
 *    probe or a cancellation;
 *  - an identical, verified installation is reused (never copied again) and a
 *    corrupted one is repaired from the source;
 *  - `uninstall` stops the owner FIRST (sessions and the backend process must
 *    release their handles before Windows lets files go), then removes the
 *    record and every version directory: a revoked backend cannot come back
 *    through a later discovery.
 *
 * Filesystem and probing seams are injected; `nodeBackendInstallerFs` is the
 * production adapter. Electron-free.
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { LocalAiRuntimeError } from "@/entityTypes/localAiRuntimeTypes";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import {
  BACKEND_DEPENDENCY_LOCK_FILE,
  BACKEND_UPSTREAM_LOCK_FILE,
  parseBackendInstallationRecord,
  parseBackendInstallationTemplate,
  verifyInstalledBackendIdentity,
  writeInstalledBackendInstallation,
  type BackendInstallationIdentityProbe,
  type BackendInstallationTemplate,
  type InstalledBackendInstallation,
} from "@/service/computerUse/ComputerUseBackendLaunch";

/** The backend's files inside a delivered plugin package. */
export const BACKEND_PACKAGE_DIR = path.join("adapters", "windows");
/** The bound template package:build emits (R09). */
export const BACKEND_TEMPLATE_FILE = "backend-installation.template.json";
const PACKAGE_MANIFEST_FILE = "package-manifest.json";
/** Consent offers are deliberately short-lived. */
export const BACKEND_CONSENT_TTL_MS = 5 * 60_000;

export type BackendInstallPhase = "verifying" | "copying" | "recording" | "probing" | "done";

export interface BackendInstallProgress {
  readonly phase: BackendInstallPhase;
  readonly operationId: string;
  readonly filesCopied?: number;
  readonly totalFiles?: number;
}

/** Filesystem seam (production: `nodeBackendInstallerFs`). */
export interface BackendInstallerFs {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, bytes: Buffer): Promise<void>;
  stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; size: number }>;
  readdir(path: string): Promise<readonly { name: string; isFile(): boolean; isDirectory(): boolean; isSymbolicLink?(): boolean }[]>;
  /** Recursive; never throws when the directory exists. */
  mkdir(path: string): Promise<void>;
  /** Recursive and forced; never throws when absent. */
  rm(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
}

export function nodeBackendInstallerFs(): BackendInstallerFs {
  return {
    readFile: (target) => fs.readFile(target),
    writeFile: async (target, bytes): Promise<void> => {
      await fs.writeFile(target, bytes);
    },
    stat: (target) => fs.stat(target),
    readdir: (target) => fs.readdir(target, { withFileTypes: true }),
    mkdir: async (target): Promise<void> => {
      await fs.mkdir(target, { recursive: true });
    },
    rm: (target) => fs.rm(target, { recursive: true, force: true }),
    rename: (from, to) => fs.rename(from, to),
    copyFile: (from, to) => fs.copyFile(from, to),
  };
}

export type BackendInspectState =
  | { readonly state: "not_installed" }
  | { readonly state: "corrupted"; readonly detail: string }
  | {
      readonly state: "installed";
      readonly backendVersion: string;
      readonly lockDigest: string;
      readonly runtimeRoot: string;
      readonly identity: "verified" | "mismatch";
      readonly detail?: string;
    };

export interface BackendInstallOffer {
  readonly operationId: string;
  readonly consentToken: string;
  readonly expiresAt: string;
  readonly backendVersion: string;
  readonly lockDigest: string;
  readonly dependencyLockSha256?: string;
  readonly pythonVersion?: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  /** True when the package ships no managed interpreter and a provisioner must create it. */
  readonly requiresProvisioning: boolean;
}

export interface BackendInstallResult {
  readonly outcome: "installed" | "reused";
  readonly backendVersion: string;
  readonly lockDigest: string;
  readonly runtimeRoot: string;
}

export interface ComputerUseBackendInstaller {
  /** Verify the delivered closure and mint a one-time consent offer. */
  prepareInstall(input: { readonly packageRoot: string }): Promise<BackendInstallOffer>;
  /** Install under a consented offer. Reuses a verified identical installation. */
  install(input: {
    readonly operationId: string;
    readonly consentToken: string;
    readonly packageRoot: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: BackendInstallProgress) => void;
  }): Promise<BackendInstallResult>;
  /** What is installed right now, from the record and the actual bytes. */
  inspect(): Promise<BackendInspectState>;
  /** Stop the owner, then remove the record and every version directory. */
  uninstall(input?: { readonly beforeRemove?: () => Promise<void> }): Promise<{ readonly removed: boolean; readonly backendVersion?: string }>;
}

export interface BackendInstallerDeps {
  /** `<userData>/computer-use` — the record and `backend/` live beneath it. */
  readonly dataDir: string;
  readonly fs: BackendInstallerFs;
  readonly probe: BackendInstallationIdentityProbe;
  /** Creates the managed interpreter inside a staged copy when the source ships none. */
  readonly provision?: (stagingRoot: string, signal?: AbortSignal) => Promise<void>;
  /** Launches the installed backend once and reports whether it answered readiness. */
  readonly probeLaunch?: (installation: InstalledBackendInstallation) => Promise<boolean>;
  readonly onProgress?: (progress: BackendInstallProgress) => void;
  readonly now?: () => number;
}

interface ConsentGrant {
  readonly consentToken: string;
  readonly expiresAt: number;
  readonly packageRoot: string;
  readonly template: BackendInstallationTemplate;
}

interface PackageClosure {
  readonly template: BackendInstallationTemplate;
  /** Relative paths (package-root based) and digests of every backend file. */
  readonly files: readonly { readonly relative: string; readonly sha256: string; readonly bytes: number }[];
  readonly totalBytes: number;
  readonly hasInterpreter: boolean;
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function runtimeError(
  code: LocalAiRuntimeError["code"],
  message: string,
  recoverable = false
): LocalAiRuntimeError {
  return new LocalAiRuntimeError(code, message, recoverable);
}

/** The installer speaks the local-runtime error vocabulary; map the launch module's errors into it. */
function toRuntimeError(error: unknown, fallback: LocalAiRuntimeError["code"]): LocalAiRuntimeError {
  if (error instanceof LocalAiRuntimeError) return error;
  if (error instanceof ComputerUseError) {
    return runtimeError(
      error.code === "backend_unavailable" ? fallback : "runtime_unknown_error",
      error.message
    );
  }
  return runtimeError("runtime_unknown_error", error instanceof Error ? error.message : String(error));
}

function throwIfAborted(signal: AbortSignal | undefined, operationId: string): void {
  if (signal?.aborted) {
    throw runtimeError("runtime_download_cancelled", `Backend install ${operationId} was cancelled.`);
  }
}

/** True for a package-relative path that cannot escape the package root. */
function isContainedRelative(value: string): boolean {
  return (
    value.length > 0 &&
    !path.isAbsolute(value) &&
    !value.split("/").includes("..") &&
    !value.split("\\").includes("..") &&
    !/^[A-Za-z]:/.test(value)
  );
}

export function createBackendInstaller(deps: BackendInstallerDeps): ComputerUseBackendInstaller {
  const recordPath = path.join(deps.dataDir, "backend-installation.json");
  const backendsRoot = path.join(deps.dataDir, "backend");
  const now = deps.now ?? ((): number => Date.now());
  const grants = new Map<string, ConsentGrant>();
  let busy: string | null = null;

  /** Installer-level progress plus the caller's own per-operation sink. */
  const reporter = (
    operationId: string,
    onProgress: ((progress: BackendInstallProgress) => void) | undefined
  ): ((phase: BackendInstallPhase, extra?: { filesCopied?: number; totalFiles?: number }) => void) =>
    (phase, extra) => {
      const progress = { phase, operationId, ...extra };
      deps.onProgress?.(progress);
      onProgress?.(progress);
    };

  const digestOf = async (absolutePath: string): Promise<string | null> => deps.probe.fileDigest(absolutePath);

  /** Read and strictly parse the plugin's bound template from the package. */
  const loadTemplate = async (packageRoot: string): Promise<BackendInstallationTemplate> => {
    const windowsRoot = path.join(packageRoot, BACKEND_PACKAGE_DIR);
    const root = await deps.fs.stat(windowsRoot).catch(() => undefined);
    if (root === undefined || !root.isDirectory()) {
      throw runtimeError(
        "runtime_manifest_invalid",
        `The package has no ${BACKEND_PACKAGE_DIR.replace(/\\/g, "/")} directory: ${packageRoot}`
      );
    }
    let raw: Buffer;
    try {
      raw = await deps.fs.readFile(path.join(windowsRoot, BACKEND_TEMPLATE_FILE));
    } catch {
      throw runtimeError(
        "runtime_manifest_invalid",
        `The package ships no ${BACKEND_TEMPLATE_FILE}: the Windows backend must carry its launch identity`
      );
    }
    try {
      return parseBackendInstallationTemplate(JSON.parse(raw.toString("utf8")));
    } catch (error) {
      throw toRuntimeError(error, "runtime_manifest_invalid");
    }
  };

  /**
   * Verify the delivered closure against the template. Every digest is taken
   * from the bytes in the package — a template that disagrees with its own
   * package is refused before anything is copied.
   */
  const verifyClosure = async (packageRoot: string, template: BackendInstallationTemplate): Promise<PackageClosure> => {
    const windowsRoot = path.join(packageRoot, BACKEND_PACKAGE_DIR);
    const expectDigest = async (relativeFile: string, expected: string | undefined, what: string): Promise<void> => {
      if (expected === undefined) return;
      const actual = await digestOf(path.join(windowsRoot, relativeFile));
      if (actual === null) {
        throw runtimeError("runtime_checksum_mismatch", `The package does not ship its ${what} (${relativeFile})`);
      }
      if (actual !== expected) {
        throw runtimeError(
          "runtime_checksum_mismatch",
          `The package's ${what} does not match the digest recorded in its template (${relativeFile})`
        );
      }
    };
    await expectDigest(BACKEND_UPSTREAM_LOCK_FILE, template.lockDigest, "upstream lock");
    await expectDigest(BACKEND_DEPENDENCY_LOCK_FILE, template.dependencyLockSha256, "dependency lock");
    await expectDigest(template.launchProfile, template.launchProfileSha256, "launch profile");

    // Enumerate the backend tree.
    const files: PackageClosure["files"][number][] = [];
    const walk = async (relativeDir: string): Promise<void> => {
      const entries = await deps.fs.readdir(path.join(windowsRoot, relativeDir));
      for (const entry of entries) {
        const relative = relativeDir.length === 0 ? entry.name : `${relativeDir}/${entry.name}`;
        if (entry.isSymbolicLink?.()) {
          throw runtimeError("runtime_archive_unsafe", `Symlinks are not delivered: adapters/windows/${relative}`);
        }
        if (entry.isDirectory()) {
          await walk(relative);
          continue;
        }
        if (!entry.isFile()) continue;
        const bytes = await deps.fs.readFile(path.join(windowsRoot, relative));
        files.push({ relative: `${BACKEND_PACKAGE_DIR.replace(/\\/g, "/")}/${relative}`, sha256: sha256(bytes), bytes: bytes.length });
      }
    };
    await walk("");
    files.sort((a, b) => a.relative.localeCompare(b.relative));

    // When the package ships a manifest, every backend file it declares must
    // match and nothing undeclared may ride along (design §7.9).
    const manifestPath = path.join(packageRoot, PACKAGE_MANIFEST_FILE);
    const manifestStat = await deps.fs.stat(manifestPath).catch(() => undefined);
    if (manifestStat !== undefined && manifestStat.isFile()) {
      let manifest: { files?: unknown };
      try {
        manifest = JSON.parse((await deps.fs.readFile(manifestPath)).toString("utf8")) as { files?: unknown };
      } catch {
        throw runtimeError("runtime_manifest_invalid", `${PACKAGE_MANIFEST_FILE} is not valid JSON`);
      }
      if (!Array.isArray(manifest.files)) {
        throw runtimeError("runtime_manifest_invalid", `${PACKAGE_MANIFEST_FILE} declares no files array`);
      }
      const declared = new Map<string, { bytes: number; sha256: string }>();
      for (const entry of manifest.files) {
        const record = entry as { path?: unknown; bytes?: unknown; sha256?: unknown } | null;
        if (typeof record?.path !== "string" || !record.path.startsWith(`${BACKEND_PACKAGE_DIR.replace(/\\/g, "/")}/`)) continue;
        if (!isContainedRelative(record.path) || typeof record.bytes !== "number" || typeof record.sha256 !== "string") {
          throw runtimeError("runtime_manifest_invalid", `${PACKAGE_MANIFEST_FILE} has a malformed backend entry: ${String(record.path)}`);
        }
        declared.set(record.path, { bytes: record.bytes, sha256: record.sha256 });
      }
      const templateRel = `${BACKEND_PACKAGE_DIR.replace(/\\/g, "/")}/${BACKEND_TEMPLATE_FILE}`;
      if (!declared.has(templateRel)) {
        throw runtimeError("runtime_manifest_invalid", `${PACKAGE_MANIFEST_FILE} does not declare ${templateRel}`);
      }
      for (const file of files) {
        const expected = declared.get(file.relative);
        if (expected === undefined) {
          throw runtimeError("runtime_checksum_mismatch", `Backend file is not declared in ${PACKAGE_MANIFEST_FILE}: ${file.relative}`);
        }
        if (expected.bytes !== file.bytes || expected.sha256 !== file.sha256) {
          throw runtimeError("runtime_checksum_mismatch", `Backend file differs from ${PACKAGE_MANIFEST_FILE}: ${file.relative}`);
        }
      }
      for (const relative of declared.keys()) {
        if (!files.some((file) => file.relative === relative)) {
          throw runtimeError("runtime_checksum_mismatch", `File declared in ${PACKAGE_MANIFEST_FILE} is missing from the package: ${relative}`);
        }
      }
    }

    return {
      template,
      files,
      totalBytes: files.reduce((total, file) => total + file.bytes, 0),
      hasInterpreter: (await deps.probe.isFile(path.join(windowsRoot, template.interpreter))),
    };
  };

  const readRecord = async (): Promise<{ readonly record: InstalledBackendInstallation; readonly corrupted: boolean }> => {
    let raw: Buffer;
    try {
      raw = await deps.fs.readFile(recordPath);
    } catch {
      return { record: null as unknown as InstalledBackendInstallation, corrupted: false };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      return { record: null as unknown as InstalledBackendInstallation, corrupted: true };
    }
    const record = parseBackendInstallationRecord(parsed);
    if (record === null) return { record: null as unknown as InstalledBackendInstallation, corrupted: true };
    return { record, corrupted: false };
  };

  const installedRoot = (template: BackendInstallationTemplate): string =>
    path.join(backendsRoot, `${template.backendVersion}-${template.lockDigest.slice(0, 12)}`);

  return {
    async prepareInstall(input): Promise<BackendInstallOffer> {
      const template = await loadTemplate(input.packageRoot);
      const closure = await verifyClosure(input.packageRoot, template);
      const operationId = randomUUID();
      const consentToken = randomUUID();
      const expiresAt = now() + BACKEND_CONSENT_TTL_MS;
      grants.set(operationId, { consentToken, expiresAt, packageRoot: input.packageRoot, template });
      return {
        operationId,
        consentToken,
        expiresAt: new Date(expiresAt).toISOString(),
        backendVersion: template.backendVersion,
        lockDigest: template.lockDigest,
        ...(template.dependencyLockSha256 !== undefined ? { dependencyLockSha256: template.dependencyLockSha256 } : {}),
        ...(template.pythonVersion !== undefined ? { pythonVersion: template.pythonVersion } : {}),
        fileCount: closure.files.length,
        totalBytes: closure.totalBytes,
        requiresProvisioning: !closure.hasInterpreter,
      };
    },

    async install(input): Promise<BackendInstallResult> {
      const grant = grants.get(input.operationId);
      if (grant === undefined || grant.consentToken !== input.consentToken || grant.packageRoot !== input.packageRoot) {
        throw runtimeError("runtime_download_denied", "Unknown or mismatched backend install offer.");
      }
      if (now() > grant.expiresAt) {
        grants.delete(input.operationId);
        throw runtimeError("runtime_download_denied", "Backend install offer expired.");
      }
      // The offer is single-use whichever way the install ends.
      grants.delete(input.operationId);
      if (busy !== null) {
        throw runtimeError("runtime_busy", "Another backend install operation is already in progress.", true);
      }
      busy = input.operationId;
      const { signal, packageRoot, onProgress } = input;
      const progress = reporter(input.operationId, onProgress);
      try {
        progress("verifying");
        throwIfAborted(signal, input.operationId);
        const template = await loadTemplate(packageRoot);
        if (
          template.backendVersion !== grant.template.backendVersion ||
          template.lockDigest !== grant.template.lockDigest ||
          template.launchProfileSha256 !== grant.template.launchProfileSha256
        ) {
          throw runtimeError("runtime_manifest_invalid", "The package changed between consent and install.");
        }
        const closure = await verifyClosure(packageRoot, template);

        // Reuse: an identical version whose bytes still match its record.
        const current = await readRecord();
        if (!current.corrupted && current.record !== null) {
          const sameVersion =
            current.record.backendVersion === template.backendVersion &&
            current.record.lockDigest === template.lockDigest;
          if (sameVersion && (await verifyInstalledBackendIdentity(current.record, deps.probe)).ok) {
            progress("done");
            return {
              outcome: "reused",
              backendVersion: template.backendVersion,
              lockDigest: template.lockDigest,
              runtimeRoot: current.record.runtimeRoot,
            };
          }
        }

        const targetRoot = installedRoot(template);
        const stagingRoot = `${targetRoot}.staging-${input.operationId}`;
        const backupRoot = `${targetRoot}.backup-${input.operationId}`;
        const recordBackup = `${recordPath}.backup-${input.operationId}`;
        await deps.fs.rm(stagingRoot);
        await deps.fs.rm(backupRoot);
        await deps.fs.mkdir(backendsRoot);

        let targetReplaced = false;
        let recordBackedUp = false;
        // Undo only what THIS operation changed: a cancellation before the
        // record was moved aside must leave the previous record untouched.
        const rollback = async (): Promise<void> => {
          await deps.fs.rm(stagingRoot);
          await deps.fs.rm(targetRoot);
          if (targetReplaced) await deps.fs.rename(backupRoot, targetRoot);
          if (recordBackedUp) {
            // A half-written record never survives the restore.
            await deps.fs.rm(recordPath);
            await deps.fs.rename(recordBackup, recordPath);
          }
        };

        try {
          // Copy the verified closure into staging.
          progress("copying", { filesCopied: 0, totalFiles: closure.files.length });
          const windowsRoot = path.join(packageRoot, BACKEND_PACKAGE_DIR);
          const backendPrefix = `${BACKEND_PACKAGE_DIR.replace(/\\/g, "/")}/`;
          let copied = 0;
          for (const file of closure.files) {
            throwIfAborted(signal, input.operationId);
            const relative = file.relative.slice(backendPrefix.length);
            await deps.fs.mkdir(path.join(stagingRoot, relative, ".."));
            await deps.fs.copyFile(path.join(windowsRoot, relative), path.join(stagingRoot, relative));
            copied += 1;
            progress("copying", { filesCopied: copied, totalFiles: closure.files.length });
          }
          // Staged bytes are re-verified: a copy is not trusted because its
          // source verified.
          for (const file of closure.files) {
            const relative = file.relative.slice(backendPrefix.length);
            const staged = await deps.fs.readFile(path.join(stagingRoot, relative));
            if (staged.length !== file.bytes || sha256(staged) !== file.sha256) {
              throw runtimeError("runtime_checksum_mismatch", `Staged backend file differs from the verified source: ${file.relative}`);
            }
          }
          throwIfAborted(signal, input.operationId);
          if (!closure.hasInterpreter) {
            if (deps.provision === undefined) {
              throw runtimeError(
                "runtime_dependency_missing",
                "The package ships no managed interpreter and this build has no backend provisioner — deliver a prepared environment package"
              );
            }
            await deps.provision(stagingRoot, signal);
          }
          throwIfAborted(signal, input.operationId);

          // Swap the version root (the previous bytes are moved aside, never deleted first).
          if (await deps.fs.stat(targetRoot).catch(() => undefined)) {
            await deps.fs.rename(targetRoot, backupRoot);
            targetReplaced = true;
          }
          await deps.fs.rename(stagingRoot, targetRoot);

          // Record the identity — only for bytes that verify on disk.
          progress("recording");
          if (await deps.fs.stat(recordPath).catch(() => undefined)) {
            await deps.fs.rename(recordPath, recordBackup);
            recordBackedUp = true;
          }
          let record: InstalledBackendInstallation;
          try {
            record = await writeInstalledBackendInstallation({
              recordPath,
              runtimeRoot: targetRoot,
              template,
              probe: deps.probe,
              writeFile: async (target, text) => deps.fs.writeFile(target, Buffer.from(text, "utf8")),
            });
          } catch (error) {
            throw toRuntimeError(error, "runtime_checksum_mismatch");
          }

          // Launch probe: the installed backend must answer before it is kept.
          if (deps.probeLaunch !== undefined) {
            progress("probing");
            throwIfAborted(signal, input.operationId);
            let ok = false;
            try {
              ok = await deps.probeLaunch(record);
            } catch {
              ok = false;
            }
            if (!ok) {
              throw runtimeError("runtime_health_check_failed", "The installed backend did not answer its launch probe.");
            }
          }
        } catch (error) {
          await rollback();
          throw error;
        }

        await deps.fs.rm(backupRoot);
        await deps.fs.rm(recordBackup);
        progress("done");
        return {
          outcome: "installed",
          backendVersion: template.backendVersion,
          lockDigest: template.lockDigest,
          runtimeRoot: targetRoot,
        };
      } catch (error) {
        throw toRuntimeError(error, "runtime_unknown_error");
      } finally {
        busy = null;
      }
    },

    async inspect(): Promise<BackendInspectState> {
      const current = await readRecord();
      if (current.corrupted) {
        return { state: "corrupted", detail: "The backend installation record is not a valid record" };
      }
      if (current.record === null) return { state: "not_installed" };
      const verdict = await verifyInstalledBackendIdentity(current.record, deps.probe);
      return {
        state: "installed",
        backendVersion: current.record.backendVersion,
        lockDigest: current.record.lockDigest,
        runtimeRoot: current.record.runtimeRoot,
        identity: verdict.ok ? "verified" : "mismatch",
        ...(verdict.ok ? {} : { detail: verdict.reason }),
      };
    },

    async uninstall(input = {}): Promise<{ readonly removed: boolean; readonly backendVersion?: string }> {
      if (busy !== null) {
        throw runtimeError("runtime_busy", "Another backend install operation is in progress.", true);
      }
      const current = await readRecord();
      const rootExists = (await deps.fs.stat(backendsRoot).catch(() => undefined)) !== undefined;
      if (current.record === null && !current.corrupted && !rootExists) {
        return { removed: false };
      }
      // The owner stops its sessions and disposes the backend process BEFORE
      // any file is removed: a running backend holds its own files on Windows.
      await input.beforeRemove?.();
      await deps.fs.rm(recordPath);
      await deps.fs.rm(backendsRoot);
      return {
        removed: true,
        ...(current.record !== null ? { backendVersion: current.record.backendVersion } : {}),
      };
    },
  };
}
