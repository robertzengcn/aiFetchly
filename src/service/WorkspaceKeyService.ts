import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface WorkspaceKeyResolution {
  readonly inputRootPath: string;
  readonly canonicalRootPath: string;
  readonly workspaceKey: string;
  readonly displayName: string;
  readonly gitRootDetected: boolean;
}

/** Resolves a git repository top-level for a real path, or null when unavailable. */
export type GitRootFinder = (realPath: string) => Promise<string | null>;

/** Canonicalizes a path (defaults to fs.realpath). Injectable for tests. */
export type RealpathFn = (inputPath: string) => Promise<string>;

/** Stats a path (defaults to fs.stat). Injectable for tests. */
export type StatFn = (targetPath: string) => Promise<{ isDirectory(): boolean }>;

/**
 * Stable failure codes for a workspace folder that cannot back a STRICT
 * binding (sidebar project actions TODO-02). The IPC handler surfaces the
 * code as the envelope `msg`; the renderer maps it to a localized notice.
 */
export type WorkspaceFolderErrorCode =
  | "project_folder_unavailable"
  | "project_folder_not_found"
  | "project_folder_not_directory"
  | "project_folder_changed";

export class WorkspaceFolderError extends Error {
  readonly code: WorkspaceFolderErrorCode;

  constructor(code: WorkspaceFolderErrorCode, message?: string) {
    super(message ?? code);
    this.name = "WorkspaceFolderError";
    this.code = code;
  }
}

/**
 * Optional injected dependencies for {@link WorkspaceKeyService}. All default
 * to the real main-process implementations; tests pass fakes to avoid touching
 * the filesystem or requiring git.
 */
export interface WorkspaceKeyServiceDeps {
  readonly findGitRoot?: GitRootFinder;
  readonly realpath?: RealpathFn;
  readonly stat?: StatFn;
}

export interface WorkspaceKeyResolveOptions {
  /**
   * Strict mode: the input must be an EXISTING directory before resolution.
   * A missing/unreadable path or a regular file (which `realpath` happily
   * canonicalizes) throws {@link WorkspaceFolderError} instead of resolving.
   */
  readonly requireDirectory?: boolean;
}

function errorCodeForStatFailure(err: unknown): WorkspaceFolderErrorCode {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR"
    ? "project_folder_not_found"
    : "project_folder_unavailable";
}

/**
 * Derives a stable, durable `workspaceKey` for an approved workspace root.
 *
 * Resolution:
 *   1. Canonicalize the input via `fs.realpath`.
 *   2. Prefer the enclosing Git repository root when one exists.
 *   3. Otherwise use the real path itself.
 *   4. Hash the canonical root (sha256, first 32 hex chars) → `ws_<hash>`.
 *
 * The key is the durable workspace identity shared across every conversation
 * that resolves to the same canonical root. Worktrees are keyed by their own
 * real worktree root in v1 (deterministic; common-directory sharing is a later
 * option). `findGitRoot` and `realpath` are injectable so tests need neither
 * git nor a real filesystem.
 */
export class WorkspaceKeyService {
  private readonly findGitRoot: GitRootFinder;
  private readonly realpath: RealpathFn;
  private readonly stat: StatFn;

  constructor(deps: WorkspaceKeyServiceDeps = {}) {
    this.findGitRoot = deps.findGitRoot ?? defaultGitRootFinder;
    this.realpath = deps.realpath ?? ((p) => fs.realpath(p));
    this.stat = deps.stat ?? defaultStat;
  }

  /**
   * Strict pre-check (TODO-02): the folder must exist and be a directory.
   * `realpath` alone is not enough — it succeeds for a regular file that
   * replaced the folder. A later resolution failure in strict mode is also
   * reported as a missing folder rather than a raw ENOENT.
   */
  private async assertResolvableDirectory(rootPath: string): Promise<void> {
    try {
      const stats = await this.stat(rootPath);
      if (!stats.isDirectory()) {
        throw new WorkspaceFolderError("project_folder_not_directory");
      }
    } catch (err) {
      if (err instanceof WorkspaceFolderError) throw err;
      throw new WorkspaceFolderError(errorCodeForStatFailure(err));
    }
  }

  async resolve(
    rootPath: string,
    options: WorkspaceKeyResolveOptions = {}
  ): Promise<WorkspaceKeyResolution> {
    if (options.requireDirectory) {
      await this.assertResolvableDirectory(rootPath);
    }
    let realInput: string;
    try {
      realInput = await this.realpath(rootPath);
    } catch (err) {
      if (!options.requireDirectory) throw err;
      throw new WorkspaceFolderError(errorCodeForStatFailure(err));
    }
    const gitRoot = await this.findGitRoot(realInput);
    const canonicalRootPath = gitRoot ?? realInput;
    const workspaceKey = this.hashWorkspacePath(canonicalRootPath);

    return {
      inputRootPath: realInput,
      canonicalRootPath,
      workspaceKey,
      displayName: path.basename(canonicalRootPath) || canonicalRootPath,
      gitRootDetected: gitRoot !== null,
    };
  }

  hashWorkspacePath(canonicalRootPath: string): string {
    const digest = crypto
      .createHash("sha256")
      .update(canonicalRootPath)
      .digest("hex")
      .slice(0, 32);
    return `ws_${digest}`;
  }
}

/** Default directory probe (fs.stat) for the strict {@link WorkspaceKeyService.resolve} pre-check. */
async function defaultStat(targetPath: string): Promise<{ isDirectory(): boolean }> {
  return fs.stat(targetPath);
}

/**
 * Default git-root finder. Runs `git -C <path> rev-parse --show-toplevel`
 * asynchronously (non-blocking) with a 2s timeout. Treats any failure — non-zero
 * exit, no git binary, timeout — as "no git".
 *
 * Security: never executes a shell string — arguments are passed as an array to
 * execFile. Does not read repository config for memory paths.
 */
export async function defaultGitRootFinder(
  realPath: string
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", realPath, "rev-parse", "--show-toplevel"],
      { encoding: "utf8", timeout: 2000 }
    );
    const out = (stdout ?? "").trim();
    return out.length > 0 ? path.resolve(out) : null;
  } catch {
    return null;
  }
}
