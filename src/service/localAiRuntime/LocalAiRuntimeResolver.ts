/**
 * Local AI Runtime — resolver.
 *
 * Resolves the active runtime for a capability from on-disk state: reads the
 * active pointer and package manifest, verifies platform/arch/ABI match the
 * running process, and confirms every required file exists beneath the version
 * root (design §15). Returns null for any non-ready condition so callers can
 * reconcile status separately. Never hashes every file on the hot path — the
 * package checksum is verified at install time.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  LOCAL_AI_MODEL_RUNTIME_IDS,
  type LocalAiRuntimeId,
  type LocalAiRuntimePackageManifest,
  type LocalAiRuntimeState,
  type LocalAiRuntimeTarget,
  type InstalledGroundingModelManifest,
  type ResolvedLocalAiRuntime,
} from "@/entityTypes/localAiRuntimeTypes";
import type { LocalAiRuntimePathService } from "./LocalAiRuntimePathService";
import type { LocalAiRuntimeStateStore } from "./LocalAiRuntimeStateStore";

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function isModelRuntime(runtimeId: LocalAiRuntimeId): boolean {
  return (LOCAL_AI_MODEL_RUNTIME_IDS as readonly string[]).includes(runtimeId);
}

export interface RuntimeDiagnosis {
  state: LocalAiRuntimeState;
  installedVersion?: string;
  /** Native runtime record (native ids only). */
  manifest?: LocalAiRuntimePackageManifest;
  /** Grounding model record (model ids only, audit B05). */
  modelManifest?: InstalledGroundingModelManifest;
}

export class LocalAiRuntimeResolver {
  constructor(
    private readonly paths: LocalAiRuntimePathService,
    private readonly state: LocalAiRuntimeStateStore,
    private readonly target: LocalAiRuntimeTarget
  ) {}

  /**
   * Reconcile installed state into a coarse lifecycle state for status
   * reporting, distinguishing `ready`, `incompatible`, and `corrupted`. Does
   * NOT fetch the catalog; the caller upgrades `not_installed` to
   * `download_required` when an update is available.
   */
  async diagnose(runtimeId: LocalAiRuntimeId): Promise<RuntimeDiagnosis> {
    const active = await this.state.readActive(runtimeId);
    if (!active) return { state: "not_installed" };

    // Audit B05: a grounding model has no platform/ABI; its readiness is its
    // own manifest plus every file of its set existing under the version root.
    if (isModelRuntime(runtimeId)) {
      const modelManifest = await this.state.readModelManifest(
        runtimeId,
        active.runtimeVersion
      );
      if (!modelManifest) {
        return { state: "corrupted", installedVersion: active.runtimeVersion };
      }
      const { versionRoot } = this.paths.getRuntimePaths(
        runtimeId,
        active.runtimeVersion
      );
      // Audit R07: readiness is measured, not assumed. A file that is
      // present but truncated (a crash mid-write, a partial copy) is corrupted.
      if (!(await this.modelFilesMatch(versionRoot, modelManifest.files))) {
        return {
          state: "corrupted",
          installedVersion: active.runtimeVersion,
          modelManifest,
        };
      }
      return {
        state: "ready",
        installedVersion: active.runtimeVersion,
        modelManifest,
      };
    }

    const manifest = await this.state.readPackageManifest(
      runtimeId,
      active.runtimeVersion
    );
    if (!manifest) {
      return { state: "corrupted", installedVersion: active.runtimeVersion };
    }

    if (
      manifest.platform !== this.target.platform ||
      manifest.arch !== this.target.arch ||
      manifest.nodeModuleAbi !== this.target.nodeModuleAbi
    ) {
      return {
        state: "incompatible",
        installedVersion: active.runtimeVersion,
        manifest,
      };
    }

    const { versionRoot } = this.paths.getRuntimePaths(
      runtimeId,
      active.runtimeVersion
    );
    for (const requiredFile of manifest.requiredFiles) {
      const present = await pathExists(path.join(versionRoot, requiredFile));
      if (!present) {
        return {
          state: "corrupted",
          installedVersion: active.runtimeVersion,
          manifest,
        };
      }
    }
    return {
      state: "ready",
      installedVersion: active.runtimeVersion,
      manifest,
    };
  }

  async resolve(
    runtimeId: LocalAiRuntimeId
  ): Promise<ResolvedLocalAiRuntime | null> {
    const active = await this.state.readActive(runtimeId);
    if (!active) return null;
    // Audit B05: model ids resolve through their own manifest and file set.
    if (isModelRuntime(runtimeId)) {
      return this.resolveModel(runtimeId, active.runtimeVersion);
    }
    return this.resolveNative(runtimeId, active.runtimeVersion);
  }

  private async resolveModel(
    runtimeId: LocalAiRuntimeId,
    version: string
  ): Promise<ResolvedLocalAiRuntime | null> {
    const modelManifest = await this.state.readModelManifest(runtimeId, version);
    if (!modelManifest) return null;
    const { versionRoot } = this.paths.getRuntimePaths(runtimeId, version);
    // Audit R07: a truncated file is never "ready"; measure the byte length of
    // every file of the set (hashing stays on the install path).
    if (!(await this.modelFilesMatch(versionRoot, modelManifest.files))) return null;
    return { runtimeId, runtimeVersion: version, runtimeRoot: versionRoot, modelManifest };
  }

  private async resolveNative(
    runtimeId: LocalAiRuntimeId,
    version: string
  ): Promise<ResolvedLocalAiRuntime | null> {
    const manifest = await this.state.readPackageManifest(runtimeId, version);
    if (!manifest) return null;
    // Target compatibility: the installed native runtime must match this process.
    if (!this.targetCompatible(manifest)) return null;
    const { versionRoot } = this.paths.getRuntimePaths(runtimeId, version);
    if (!(await this.allFilesPresent(versionRoot, manifest.requiredFiles))) return null;
    // Audit R07: a native runtime that declares an entryModule is loaded via
    // its package.json; without that file it cannot load, so it is not
    // resolvable — the model probe must fail closed, not proceed.
    if (manifest.entryModule && !(await pathExists(path.join(versionRoot, "package.json")))) {
      return null;
    }
    return {
      runtimeId,
      runtimeVersion: version,
      runtimeRoot: versionRoot,
      manifest,
      entryPath: manifest.entryPoint
        ? path.join(versionRoot, manifest.entryPoint)
        : undefined,
      moduleRequirePath: manifest.entryModule
        ? path.join(versionRoot, "package.json")
        : undefined,
    };
  }

  private targetCompatible(manifest: LocalAiRuntimePackageManifest): boolean {
    return (
      manifest.platform === this.target.platform &&
      manifest.arch === this.target.arch &&
      manifest.nodeModuleAbi === this.target.nodeModuleAbi
    );
  }

  private async allFilesPresent(root: string, files: readonly string[]): Promise<boolean> {
    for (const file of files) {
      if (!(await pathExists(path.join(root, file)))) return false;
    }
    return true;
  }

  /** Every file of a grounding model set exists with exactly its recorded size. */
  private async modelFilesMatch(
    root: string,
    files: readonly { path: string; sizeBytes: number }[]
  ): Promise<boolean> {
    for (const file of files) {
      const size = await fs.stat(path.join(root, file.path)).then(
        (stat) => stat.size,
        () => null
      );
      if (size === null || size !== file.sizeBytes) return false;
    }
    return true;
  }
}
