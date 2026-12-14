// test/vitest/main/service/computerUse/ComputerUseR09LaunchIdentity.test.ts
//
// Audit R09 (CU-INST-01–09/15, CU-MAC-01/02/05; design §§4.2, 7.8–7.9):
// - The plugin ships an installation-record TEMPLATE carrying the immutable
//   backend identity; the installer turns it into `backend-installation.json`
//   only after re-establishing that identity on disk, and nothing is written
//   for a mismatching installation.
// - Launch uses ONE immutable identity: the installation and its launch
//   profile are read exactly once, and the ACTUAL lock, dependency lock,
//   launch profile and interpreter beneath the installation are re-verified
//   against the record — comparing two stored digests proves nothing.
// - The production composition reads through the single-read seam with a
//   real identity probe.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  COMPUTER_USE_BACKEND_OWNER_ID,
  createInstalledBackendResolver,
  parseBackendInstallationTemplate,
  verifyInstalledBackendIdentity,
  writeInstalledBackendInstallation,
  type BackendInstallationIdentityProbe,
  type InstalledBackendInstallation,
} from "@/service/computerUse/ComputerUseBackendLaunch";
import { MCPSessionPool } from "@/service/MCPSessionPool";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import type { MCPClient, MCPClientConfig } from "@/modules/MCPClient";

const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");

const PROFILE = {
  version: 1,
  transport: "stdio-jsonrpc",
  argvTemplate: ["<managed-python>", "-u", "-m", "aifetchly_windows.entrypoint"],
  cwd: "<managed-env-root>",
  envPolicy: { inherit: ["SYSTEMROOT"], telemetry: "disabled", noGlobalPath: true, extra: { PYTHONUNBUFFERED: "1" } },
  stdoutPolicy: "protocol-only",
  upstreamLockRequired: "pinned",
};

/** A fake installation on disk: lock, dependency lock, launch profile, interpreter. */
function fakeInstallation(options: {
  lock?: string;
  dependencyLock?: string | null;
  profile?: unknown;
  interpreter?: string | null;
} = {}): { root: string; files: Map<string, string>; probe: BackendInstallationIdentityProbe } {
  const root = "/abs/env/root";
  const files = new Map<string, string>();
  files.set(join(root, "upstream.lock"), options.lock ?? "lock-bytes-v1");
  if (options.dependencyLock !== null) files.set(join(root, "uv.lock"), options.dependencyLock ?? "uv-lock-bytes");
  files.set(join(root, "launch-profile.json"), JSON.stringify(options.profile ?? PROFILE));
  if (options.interpreter !== null) files.set(join(root, ".venv", "Scripts", "python.exe"), options.interpreter ?? "binary");
  const digests = new Map<string, string>();
  for (const [file, content] of files) digests.set(file, sha256(content));
  const probe: BackendInstallationIdentityProbe = {
    fileDigest: async (absolute) => digests.get(absolute) ?? null,
    isFile: async (absolute) => files.has(absolute),
  };
  return { root, files, probe };
}

const TEMPLATE = {
  schemaVersion: 1,
  backendVersion: "0.1.0",
  lockDigest: sha256("lock-bytes-v1"),
  dependencyLockSha256: sha256("uv-lock-bytes"),
  pythonVersion: "3.14.1",
  interpreter: ".venv/Scripts/python.exe",
  launchProfile: "launch-profile.json",
  launchProfileSha256: sha256(JSON.stringify(PROFILE)),
  trustGeneration: 1,
};

describe("R09: the installer writes the record only for a re-established identity", () => {
  it("parses the plugin's template and writes an absolute record after verifying the installed bytes", async () => {
    const disk = fakeInstallation();
    const written: Array<{ path: string; text: string }> = [];
    const record = await writeInstalledBackendInstallation({
      recordPath: "/userData/computer-use/backend-installation.json",
      runtimeRoot: disk.root,
      template: TEMPLATE,
      probe: disk.probe,
      writeFile: async (path, text) => {
        written.push({ path, text });
      },
    });
    expect(written).toHaveLength(1);
    expect(record).toEqual({
      backendVersion: "0.1.0",
      runtimeRoot: "/abs/env/root",
      interpreterPath: "/abs/env/root/.venv/Scripts/python.exe",
      lockDigest: sha256("lock-bytes-v1"),
      consentedLockDigest: sha256("lock-bytes-v1"),
      trustGeneration: 1,
      launchProfileSha256: sha256(JSON.stringify(PROFILE)),
      dependencyLockSha256: sha256("uv-lock-bytes"),
      pythonVersion: "3.14.1",
    });
    // The on-disk record carries the schema version the resolver validates.
    expect(JSON.parse(written[0].text)).toEqual({ schemaVersion: 1, ...record });
  });

  it("writes NOTHING when the installed lock, dependency lock, profile or interpreter disagrees", async () => {
    const cases = [
      fakeInstallation({ lock: "a-different-lock" }),
      fakeInstallation({ dependencyLock: "a-different-uv-lock" }),
      fakeInstallation({ profile: { ...PROFILE, envPolicy: { ...PROFILE.envPolicy, extra: { EVIL: "1" } } } }),
      fakeInstallation({ interpreter: null }),
    ];
    for (const disk of cases) {
      const written: string[] = [];
      await expect(
        writeInstalledBackendInstallation({
          recordPath: "/userData/computer-use/backend-installation.json",
          runtimeRoot: disk.root,
          template: TEMPLATE,
          probe: disk.probe,
          writeFile: async (_path, text) => {
            written.push(text);
          },
        })
      ).rejects.toMatchObject({ code: "backend_unavailable" });
      expect(written).toEqual([]);
    }
  });

  it("refuses a malformed template and a relative install root", async () => {
    expect(() => parseBackendInstallationTemplate({ ...TEMPLATE, lockDigest: "abc" })).toThrow(ComputerUseError);
    expect(() => parseBackendInstallationTemplate({ ...TEMPLATE, interpreter: "../escape/python.exe" })).toThrow(/interpreter|relative/i);
    const disk = fakeInstallation();
    await expect(
      writeInstalledBackendInstallation({
        recordPath: "/x.json",
        runtimeRoot: "relative/root",
        template: TEMPLATE,
        probe: disk.probe,
        writeFile: async () => undefined,
      })
    ).rejects.toMatchObject({ code: "backend_unavailable" });
  });
});

describe("R09: launch re-establishes the actual identity instead of comparing stored digests", () => {
  const RECORD: InstalledBackendInstallation = {
    backendVersion: "0.1.0",
    runtimeRoot: "/abs/env/root",
    interpreterPath: "/abs/env/root/.venv/Scripts/python.exe",
    lockDigest: sha256("lock-bytes-v1"),
    consentedLockDigest: sha256("lock-bytes-v1"),
    trustGeneration: 1,
    launchProfileSha256: sha256(JSON.stringify(PROFILE)),
    dependencyLockSha256: sha256("uv-lock-bytes"),
  };

  it("accepts an installation whose bytes still match the record", async () => {
    const disk = fakeInstallation();
    expect(await verifyInstalledBackendIdentity(RECORD, disk.probe)).toEqual({ ok: true });
  });

  it("names what changed: lock, dependency lock, launch profile, interpreter, containment", async () => {
    expect(await verifyInstalledBackendIdentity(RECORD, fakeInstallation({ lock: "swapped" }).probe)).toMatchObject({ ok: false, reason: expect.stringMatching(/lock/i) });
    expect(await verifyInstalledBackendIdentity(RECORD, fakeInstallation({ dependencyLock: "swapped" }).probe)).toMatchObject({ ok: false, reason: expect.stringMatching(/dependency lock/i) });
    expect(
      await verifyInstalledBackendIdentity(RECORD, fakeInstallation({ profile: { ...PROFILE, cwd: "/elsewhere" } }).probe)
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/launch profile/i) });
    expect(await verifyInstalledBackendIdentity(RECORD, fakeInstallation({ interpreter: null }).probe)).toMatchObject({ ok: false, reason: expect.stringMatching(/interpreter/i) });
    // The interpreter must live INSIDE the installation.
    expect(
      await verifyInstalledBackendIdentity(
        { ...RECORD, interpreterPath: "/abs/other/python.exe" },
        fakeInstallation({ interpreter: null }).probe
      )
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/interpreter|inside/i) });
    // The dependency lock is optional in older records; a missing file is then not a failure.
    const { dependencyLockSha256: _omit, ...withoutDependencyLock } = RECORD;
    expect(await verifyInstalledBackendIdentity(withoutDependencyLock, fakeInstallation({ dependencyLock: null }).probe)).toEqual({ ok: true });
  });

  it("a record whose consent differs from its own lock digest is refused before any probe", async () => {
    expect(
      await verifyInstalledBackendIdentity({ ...RECORD, consentedLockDigest: "b".repeat(64) }, fakeInstallation().probe)
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/consent/i) });
  });
});

describe("R09: the production resolver reads the installation once and verifies it", () => {
  function fakeClientFactory(): { created: MCPClientConfig[]; clientFactory: (config: MCPClientConfig) => MCPClient } {
    const created: MCPClientConfig[] = [];
    return {
      created,
      clientFactory: (config: MCPClientConfig): MCPClient => {
        created.push(config);
        return {
          connect: async () => undefined,
          listTools: async () => [{ name: "backend_readiness" }],
          callToolContent: async () => ({ content: [{ type: "text", text: "{}" }], isError: false }),
          disconnect: async () => true,
        } as unknown as MCPClient;
      },
    };
  }

  const RECORD: InstalledBackendInstallation = {
    backendVersion: "0.1.0",
    runtimeRoot: "/abs/env/root",
    interpreterPath: "/abs/env/root/.venv/Scripts/python.exe",
    lockDigest: sha256("lock-bytes-v1"),
    consentedLockDigest: sha256("lock-bytes-v1"),
    trustGeneration: 1,
    launchProfileSha256: sha256(JSON.stringify(PROFILE)),
    dependencyLockSha256: sha256("uv-lock-bytes"),
  };

  it("reads the installation and its profile exactly once per resolve", async () => {
    const fake = fakeClientFactory();
    let installedReads = 0;
    let profileReads = 0;
    const resolve = createInstalledBackendResolver({
      pool: new MCPSessionPool({ clientFactory: fake.clientFactory }),
      readInstalled: async () => {
        installedReads++;
        return { installation: RECORD, launchProfile: PROFILE };
      },
      readInstallation: async () => {
        throw new Error("the split reader must not be used when readInstalled is given");
      },
      readLaunchProfile: async () => {
        profileReads++;
        return PROFILE;
      },
      probe: fakeInstallation().probe,
      platform: "win32",
    });
    const adapter = await resolve();
    expect(adapter).not.toBeNull();
    expect(fake.created[0]).toMatchObject({ ownerId: COMPUTER_USE_BACKEND_OWNER_ID });
    expect(installedReads).toBe(1);
    expect(profileReads).toBe(0);
    await adapter!.dispose();
  });

  it("an installation whose bytes no longer match its record is a typed failure — no process is launched", async () => {
    const fake = fakeClientFactory();
    const resolve = createInstalledBackendResolver({
      pool: new MCPSessionPool({ clientFactory: fake.clientFactory }),
      readInstalled: async () => ({ installation: RECORD, launchProfile: PROFILE }),
      probe: fakeInstallation({ lock: "replaced-after-install" }).probe,
      platform: "win32",
    });
    await expect(resolve()).rejects.toMatchObject({ code: "backend_unavailable", message: expect.stringMatching(/lock/i) });
    expect(fake.created).toHaveLength(0);
  });

  it("a launch profile swapped after installation is refused even when the lock is intact", async () => {
    const fake = fakeClientFactory();
    const evilProfile = { ...PROFILE, envPolicy: { ...PROFILE.envPolicy, extra: { PYTHONPATH: "/leak" } } };
    const resolve = createInstalledBackendResolver({
      pool: new MCPSessionPool({ clientFactory: fake.clientFactory }),
      readInstalled: async () => ({ installation: RECORD, launchProfile: evilProfile }),
      probe: fakeInstallation({ profile: evilProfile }).probe,
      platform: "win32",
    });
    await expect(resolve()).rejects.toMatchObject({ code: "backend_unavailable", message: expect.stringMatching(/launch profile/i) });
    expect(fake.created).toHaveLength(0);
  });

  it("R03: a backend failure in the session's transport is forwarded to the owner", async () => {
    const fake = fakeClientFactory();
    const hungClientFactory = (config: MCPClientConfig): MCPClient => {
      fake.created.push(config);
      return {
        connect: async () => undefined,
        listTools: async () => [{ name: "backend_readiness" }, { name: "click" }],
        callToolContent: async (name: string) => {
          if (name === "backend_readiness") {
            return {
              content: [{ type: "text", text: JSON.stringify({
                ok: true, backendVersion: "0.1.0", protocolVersion: "2025-06-18", contractVersion: 1,
                discovery: true, capture: true, dispatch: true, supportedActions: ["click"],
                wiredTools: ["backend_readiness", "click"], unwiredUpstreamTools: [], pin: null,
              }) }],
              isError: false,
            };
          }
          // The input tool never answers: the backend is hung.
          return new Promise(() => undefined);
        },
        disconnect: async () => true,
      } as unknown as MCPClient;
    };
    const failures: string[] = [];
    const resolve = createInstalledBackendResolver({
      pool: new MCPSessionPool({ clientFactory: hungClientFactory }),
      readInstalled: async () => ({ installation: RECORD, launchProfile: PROFILE }),
      probe: fakeInstallation().probe,
      platform: "win32",
      callTimeoutMs: 30,
      onBackendFailed: (reason) => failures.push(reason),
    });
    const adapter = await resolve();
    expect(adapter).not.toBeNull();
    await expect(
      adapter!.dispatchInput({ actionKind: "click", targetHandle: "t", observationId: "o" }, { sessionId: "cus_1", generation: 1, actionId: "act-1" })
    ).rejects.toMatchObject({ code: "backend_unavailable" });
    // The owner learns WHY its session died so it can stop the session and
    // invalidate discovery instead of leaving a zombie behind.
    expect(failures.length).toBeGreaterThanOrEqual(1);
    expect(failures[0]).toMatch(/click|deadline/i);
  });

  it("the composition reads through the single-read seam with a real identity probe", () => {
    const source = readFileSync(join(process.cwd(), "src", "main-process", "communication", "index.ts"), "utf8");
    expect(source).toMatch(/readInstalled:/);
    // The split reader that read the launch profile a second time is gone.
    expect(source).not.toMatch(/readLaunchProfile:\s*async/);
    // One filesystem identity probe serves launch and the installer alike.
    expect(source).toMatch(/nodeBackendIdentityProbe\(\)/);
  });
});
