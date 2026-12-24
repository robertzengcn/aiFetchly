// test/vitest/main/service/computerUse/ComputerUseBackendInstaller.test.ts
//
// T02 / audit R03 + R09 (CU-INST-01/05–09/15, CU-SESSION-04): the managed
// Windows backend installer is the PRODUCER of the record the launch resolver
// reads. It verifies the delivered closure against the plugin's bound template
// before anything is copied, writes `backend-installation.json` only for bytes
// whose identity it re-established, and supports progress, cancellation,
// reuse, repair, rollback and uninstall/revocation. Nothing here needs Windows:
// every step runs against real temporary directories and a fake interpreter.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createBackendInstaller,
  nodeBackendInstallerFs,
  type BackendInstallPhase,
  type BackendInstallResult,
  type ComputerUseBackendInstaller,
} from "@/service/computerUse/ComputerUseBackendInstaller";
import {
  nodeBackendIdentityProbe,
  readInstalledBackendInstallation,
} from "@/service/computerUse/ComputerUseBackendLaunch";
import { LocalAiRuntimeError } from "@/entityTypes/localAiRuntimeTypes";

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

const PROFILE = {
  version: 1,
  transport: "stdio-jsonrpc",
  argvTemplate: ["<managed-python>", "-u", "-m", "aifetchly_windows.entrypoint"],
  cwd: "<managed-env-root>",
  envPolicy: { inherit: ["SYSTEMROOT"], telemetry: "disabled", noGlobalPath: true, extra: { PYTHONUNBUFFERED: "1" } },
  stdoutPolicy: "protocol-only",
  upstreamLockRequired: "pinned",
};

interface SourceOptions {
  /** `env` sources ship the managed interpreter; `source` ones do not. */
  readonly kind?: "env" | "source";
  readonly version?: string;
  readonly lockBytes?: string;
}

/** A fake delivered plugin package with a bound template and a package manifest. */
async function makePackage(root: string, options: SourceOptions = {}): Promise<string> {
  const packageRoot = path.join(root, "package");
  // Start from a clean directory so no file of an earlier package can ride
  // along undeclared (the installer refuses exactly that).
  await rm(packageRoot, { recursive: true, force: true });
  const windows = path.join(packageRoot, "adapters", "windows");
  const files = new Map<string, Buffer>();
  files.set("launch-profile.json", Buffer.from(JSON.stringify(PROFILE)));
  files.set("upstream.lock", Buffer.from(options.lockBytes ?? "upstream-lock-v1"));
  files.set("uv.lock", Buffer.from("dependency-lock-v1"));
  files.set("pyproject.toml", Buffer.from("[project]\n"));
  files.set("src/aifetchly_windows/__init__.py", Buffer.from(""));
  files.set("src/aifetchly_windows/entrypoint.py", Buffer.from("def main():\n    return 0\n"));
  if ((options.kind ?? "env") === "env") {
    files.set(".venv/Scripts/python.exe", Buffer.from("fake-managed-interpreter"));
  }
  const template = {
    schemaVersion: 1,
    backendVersion: options.version ?? "0.1.0",
    interpreter: ".venv/Scripts/python.exe",
    launchProfile: "launch-profile.json",
    trustGeneration: 1,
    lockDigest: sha256(files.get("upstream.lock") as Buffer),
    dependencyLockSha256: sha256(files.get("uv.lock") as Buffer),
    pythonVersion: "3.14.1",
    launchProfileSha256: sha256(files.get("launch-profile.json") as Buffer),
  };
  files.set("backend-installation.template.json", Buffer.from(JSON.stringify(template)));
  for (const [rel, bytes] of files) {
    await mkdir(path.join(windows, rel, ".."), { recursive: true });
    await writeFile(path.join(windows, rel), bytes);
  }
  await writeFile(
    path.join(packageRoot, "package-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      target: "win32-x64",
      upstreamRevision: "a".repeat(40),
      roles: ["plugin", "env-input", "backend"],
      files: [...files].map(([rel, bytes]) => ({
        path: `adapters/windows/${rel}`,
        role: "env-input",
        bytes: bytes.length,
        sha256: sha256(bytes),
      })),
    }),
  );
  return packageRoot;
}

async function makeEnv(options: SourceOptions = {}): Promise<{
  root: string;
  dataDir: string;
  packageRoot: string;
  installer: ComputerUseBackendInstaller;
  phases: BackendInstallPhase[];
  provisioned: string[];
  launchProbe: (root: string) => Promise<boolean>;
  setLaunchProbe: (probe: (root: string) => Promise<boolean>) => void;
}> {
  const root = await mkdtemp(path.join(tmpdir(), "cu-installer-"));
  const dataDir = path.join(root, "computer-use");
  await mkdir(dataDir, { recursive: true });
  const packageRoot = await makePackage(root, options);
  const phases: BackendInstallPhase[] = [];
  const provisioned: string[] = [];
  let launchProbe: (stagingRoot: string) => Promise<boolean> = async () => true;
  const installer = createBackendInstaller({
    dataDir,
    fs: nodeBackendInstallerFs(),
    probe: nodeBackendIdentityProbe(),
    provision: async (stagingRoot) => {
      provisioned.push(stagingRoot);
      await mkdir(path.join(stagingRoot, ".venv", "Scripts"), { recursive: true });
      await writeFile(path.join(stagingRoot, ".venv", "Scripts", "python.exe"), "provisioned-interpreter");
    },
    probeLaunch: async (installation) => launchProbe(installation.runtimeRoot),
    onProgress: (progress) => phases.push(progress.phase),
  });
  return {
    root,
    dataDir,
    packageRoot,
    installer,
    phases,
    provisioned,
    launchProbe: (stagingRoot) => launchProbe(stagingRoot),
    setLaunchProbe: (probe): void => {
      launchProbe = probe;
    },
  };
}

const cleanup: string[] = [];
afterEach(async () => {
  for (const dir of cleanup.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function acceptedOffer(
  env: Awaited<ReturnType<typeof makeEnv>>,
  packageRoot = env.packageRoot
): Promise<BackendInstallResult> {
  const offer = await env.installer.prepareInstall({ packageRoot });
  return env.installer.install({
    operationId: offer.operationId,
    consentToken: offer.consentToken,
    packageRoot,
  });
}

describe("T02: the installer verifies the delivered closure before touching the data directory", () => {
  let env: Awaited<ReturnType<typeof makeEnv>>;
  beforeEach(async () => {
    env = await makeEnv();
    cleanup.push(env.root);
  });

  it("prepares an offer bound to the package's template identity and installed byte count", async () => {
    const offer = await env.installer.prepareInstall({ packageRoot: env.packageRoot });
    expect(offer).toMatchObject({
      backendVersion: "0.1.0",
      lockDigest: sha256("upstream-lock-v1"),
      dependencyLockSha256: sha256("dependency-lock-v1"),
    });
    expect(offer.fileCount).toBeGreaterThanOrEqual(5);
    expect(offer.totalBytes).toBeGreaterThan(0);
    expect(offer.consentToken).toMatch(/^[0-9a-f-]{36}$/);
    // Preparing an offer writes nothing.
    expect(await readdir(env.dataDir)).toEqual([]);
  });

  it("refuses a package whose bytes disagree with its manifest or its template", async () => {
    const tampered = await makePackage(env.root, { version: "0.2.0" });
    await writeFile(path.join(tampered, "adapters", "windows", "src", "aifetchly_windows", "entrypoint.py"), "tampered after packaging");
    await expect(env.installer.prepareInstall({ packageRoot: tampered })).rejects.toMatchObject({
      code: "runtime_checksum_mismatch",
    });

    // The lock changed but the template still names the old digest.
    await writeFile(path.join(tampered, "adapters", "windows", "upstream.lock"), "a-different-lock");
    const offer = await env.installer.prepareInstall({ packageRoot: tampered }).catch((error: unknown) => error);
    expect(offer).toBeInstanceOf(LocalAiRuntimeError);
    expect((offer as LocalAiRuntimeError).code).toBe("runtime_checksum_mismatch");
    expect(await readdir(env.dataDir)).toEqual([]);
  });

  it("refuses a package without a template and one outside a real directory", async () => {
    const bare = path.join(env.root, "bare");
    await mkdir(path.join(bare, "adapters", "windows"), { recursive: true });
    await expect(env.installer.prepareInstall({ packageRoot: bare })).rejects.toMatchObject({
      code: "runtime_manifest_invalid",
    });
    await expect(env.installer.prepareInstall({ packageRoot: path.join(env.root, "missing") })).rejects.toMatchObject({
      code: "runtime_manifest_invalid",
    });
  });
});

describe("T02: install writes a verified record, reports progress, reuses and repairs", () => {
  let env: Awaited<ReturnType<typeof makeEnv>>;
  beforeEach(async () => {
    env = await makeEnv();
    cleanup.push(env.root);
  });

  it("copies the closure into a versioned root and writes a record the launch resolver accepts", async () => {
    const result = await acceptedOffer(env);
    expect(result.outcome).toBe("installed");
    expect(result.runtimeRoot).toBe(path.join(env.dataDir, "backend", `0.1.0-${sha256("upstream-lock-v1").slice(0, 12)}`));
    // "copying" is reported once per file; the phase order is what matters.
    expect([...new Set(env.phases)]).toEqual(["verifying", "copying", "recording", "probing", "done"]);
    expect(env.phases.filter((phase) => phase === "copying").length).toBeGreaterThan(1);

    const read = await readInstalledBackendInstallation({
      recordPath: path.join(env.dataDir, "backend-installation.json"),
      readFile: (p) => readFile(p, "utf8"),
      readLaunchProfile: (runtimeRoot) => readFile(path.join(runtimeRoot, "launch-profile.json"), "utf8").then(JSON.parse),
    });
    expect(read?.installation).toMatchObject({
      backendVersion: "0.1.0",
      runtimeRoot: result.runtimeRoot,
      interpreterPath: path.join(result.runtimeRoot, ".venv", "Scripts", "python.exe"),
      lockDigest: sha256("upstream-lock-v1"),
    });
    // The delivered source is left untouched and no staging or backup survives.
    expect((await stat(path.join(env.packageRoot, "adapters", "windows", "upstream.lock"))).isFile()).toBe(true);
    expect(await readdir(path.join(env.dataDir, "backend"))).toEqual([path.basename(result.runtimeRoot)]);
    expect(await env.installer.inspect()).toMatchObject({ state: "installed", identity: "verified", backendVersion: "0.1.0" });
  });

  it("reuses an identical, verified installation instead of copying again", async () => {
    await acceptedOffer(env);
    env.phases.length = 0;
    const again = await acceptedOffer(env);
    expect(again.outcome).toBe("reused");
    expect(env.phases).toEqual(["verifying", "done"]);
  });

  it("repairs an installation whose bytes changed on disk", async () => {
    const first = await acceptedOffer(env);
    await writeFile(path.join(first.runtimeRoot, "upstream.lock"), "replaced behind the record");
    expect(await env.installer.inspect()).toMatchObject({ state: "installed", identity: "mismatch" });
    const repaired = await acceptedOffer(env);
    expect(repaired.outcome).toBe("installed");
    expect(await readFile(path.join(first.runtimeRoot, "upstream.lock"), "utf8")).toBe("upstream-lock-v1");
    expect(await env.installer.inspect()).toMatchObject({ state: "installed", identity: "verified" });
    // The replaced bytes do not linger as a backup.
    expect(await readdir(path.join(env.dataDir, "backend"))).toEqual([path.basename(first.runtimeRoot)]);
  });

  it("rolls back to the previous version's bytes AND record when the launch probe fails", async () => {
    const first = await acceptedOffer(env);
    const newer = await makePackage(env.root, { version: "0.2.0", lockBytes: "upstream-lock-v2" });
    env.setLaunchProbe(async (runtimeRoot) => !runtimeRoot.includes("0.2.0"));
    const offer = await env.installer.prepareInstall({ packageRoot: newer });
    await expect(
      env.installer.install({ operationId: offer.operationId, consentToken: offer.consentToken, packageRoot: newer })
    ).rejects.toMatchObject({ code: "runtime_health_check_failed" });

    const read = await readInstalledBackendInstallation({
      recordPath: path.join(env.dataDir, "backend-installation.json"),
      readFile: (p) => readFile(p, "utf8"),
      readLaunchProfile: (runtimeRoot) => readFile(path.join(runtimeRoot, "launch-profile.json"), "utf8").then(JSON.parse),
    });
    expect(read?.installation).toMatchObject({ backendVersion: "0.1.0", runtimeRoot: first.runtimeRoot });
    expect(await env.installer.inspect()).toMatchObject({ state: "installed", identity: "verified", backendVersion: "0.1.0" });
    expect(await readdir(path.join(env.dataDir, "backend"))).toEqual([path.basename(first.runtimeRoot)]);
  });

  it("cancelling mid-copy leaves the previous installation and no staging behind", async () => {
    const first = await acceptedOffer(env);
    const newer = await makePackage(env.root, { version: "0.3.0", lockBytes: "upstream-lock-v3" });
    const offer = await env.installer.prepareInstall({ packageRoot: newer });
    const controller = new AbortController();
    await expect(
      env.installer.install({
        operationId: offer.operationId,
        consentToken: offer.consentToken,
        packageRoot: newer,
        signal: controller.signal,
        onProgress: (progress) => {
          if (progress.phase === "copying") controller.abort();
        },
      })
    ).rejects.toMatchObject({ code: "runtime_download_cancelled" });
    expect(await env.installer.inspect()).toMatchObject({ state: "installed", identity: "verified", backendVersion: "0.1.0" });
    expect(await readdir(path.join(env.dataDir, "backend"))).toEqual([path.basename(first.runtimeRoot)]);
  });

  it("consent is one-time: a wrong token, a reused operation or a concurrent install is refused", async () => {
    const offer = await env.installer.prepareInstall({ packageRoot: env.packageRoot });
    await expect(
      env.installer.install({ operationId: offer.operationId, consentToken: "not-the-token", packageRoot: env.packageRoot })
    ).rejects.toMatchObject({ code: "runtime_download_denied" });
    await env.installer.install({ operationId: offer.operationId, consentToken: offer.consentToken, packageRoot: env.packageRoot });
    // The grant is consumed with the operation.
    await expect(
      env.installer.install({ operationId: offer.operationId, consentToken: offer.consentToken, packageRoot: env.packageRoot })
    ).rejects.toMatchObject({ code: "runtime_download_denied" });

    const other = await makePackage(env.root, { version: "0.4.0", lockBytes: "upstream-lock-v4" });
    const a = await env.installer.prepareInstall({ packageRoot: other });
    const b = await env.installer.prepareInstall({ packageRoot: other });
    const first = env.installer.install({ operationId: a.operationId, consentToken: a.consentToken, packageRoot: other });
    await expect(
      env.installer.install({ operationId: b.operationId, consentToken: b.consentToken, packageRoot: other })
    ).rejects.toMatchObject({ code: "runtime_busy" });
    await first;
  });

  it("a source package without the managed interpreter needs a provisioner", async () => {
    const source = await makePackage(env.root, { version: "0.5.0", lockBytes: "upstream-lock-v5", kind: "source" });
    const result = await acceptedOffer(env, source);
    expect(result.outcome).toBe("installed");
    expect(env.provisioned).toHaveLength(1);
    expect((await stat(path.join(result.runtimeRoot, ".venv", "Scripts", "python.exe"))).isFile()).toBe(true);

    const bare = await createBackendInstaller({
      dataDir: path.join(env.root, "no-provisioner"),
      fs: nodeBackendInstallerFs(),
      probe: nodeBackendIdentityProbe(),
    });
    await mkdir(path.join(env.root, "no-provisioner"), { recursive: true });
    const offer = await bare.prepareInstall({ packageRoot: source });
    await expect(
      bare.install({ operationId: offer.operationId, consentToken: offer.consentToken, packageRoot: source })
    ).rejects.toMatchObject({ code: "runtime_dependency_missing" });
    expect(await bare.inspect()).toMatchObject({ state: "not_installed" });
  });
});

describe("T02: uninstall stops the owner first, then removes the record and every version", () => {
  let env: Awaited<ReturnType<typeof makeEnv>>;
  beforeEach(async () => {
    env = await makeEnv();
    cleanup.push(env.root);
  });

  it("revokes an installed backend completely and in the right order", async () => {
    const first = await acceptedOffer(env);
    const order: string[] = [];
    const removed = await env.installer.uninstall({
      beforeRemove: async () => {
        order.push("owner-stopped");
        // The owner still sees its backend while it shuts the session down.
        expect((await stat(first.runtimeRoot)).isDirectory()).toBe(true);
      },
    });
    expect(removed).toEqual({ removed: true, backendVersion: "0.1.0" });
    order.push("files-removed");
    await expect(stat(first.runtimeRoot)).rejects.toThrow();
    await expect(stat(path.join(env.dataDir, "backend-installation.json"))).rejects.toThrow();
    expect(await env.installer.inspect()).toMatchObject({ state: "not_installed" });
    // A later discovery never resurrects the revoked backend: no version root survives.
    await expect(stat(path.join(env.dataDir, "backend"))).rejects.toThrow();
  });

  it("uninstalling when nothing is installed is a no-op and never calls the owner", async () => {
    let called = false;
    expect(await env.installer.uninstall({ beforeRemove: async () => { called = true; } })).toEqual({ removed: false });
    expect(called).toBe(false);
  });

  it("a malformed record is reported corrupted and is replaced by a clean install", async () => {
    await writeFile(path.join(env.dataDir, "backend-installation.json"), "{ not json");
    expect(await env.installer.inspect()).toMatchObject({ state: "corrupted" });
    const result = await acceptedOffer(env);
    expect(result.outcome).toBe("installed");
    expect(await env.installer.inspect()).toMatchObject({ state: "installed", identity: "verified" });
  });
});
