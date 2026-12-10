// T01a (design §4.2, §6.1, §10.2; CU-SESSION-03, CU-INST-06): a session backend
// launches only from a verified installation and its shipped profile, resolved
// to absolute paths with a consented lock identity; the environment carries
// only the profile's allowlist; the connection is pinned per session and
// removed from the pool on close.
import { describe, it, expect } from "vitest";
import {
  COMPUTER_USE_BACKEND_OWNER_ID,
  createInstalledBackendResolver,
  openPinnedMcpBackendSession,
  resolveBackendLaunch,
  readInstalledBackendInstallation,
  type InstalledBackendInstallation,
} from "@/service/computerUse/ComputerUseBackendLaunch";
import { MCPSessionPool, type McpSessionKey } from "@/service/MCPSessionPool";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import type { MCPClient, MCPClientConfig } from "@/modules/MCPClient";

const PROFILE = {
  version: 1,
  transport: "stdio-jsonrpc",
  argvTemplate: ["<managed-python>", "-u", "-m", "aifetchly_windows.entrypoint"],
  cwd: "<managed-env-root>",
  envPolicy: {
    inherit: ["SYSTEMROOT", "TEMP", "TMP"],
    telemetry: "disabled",
    noGlobalPath: true,
    extra: { PYTHONUNBUFFERED: "1" },
  },
  stdoutPolicy: "protocol-only",
  upstreamLockRequired: "pinned",
};

const INSTALLATION: InstalledBackendInstallation = {
  backendVersion: "0.1.0",
  runtimeRoot: "/abs/env/root",
  interpreterPath: "/abs/env/root/python/python.exe",
  lockDigest: "a".repeat(64),
  consentedLockDigest: "a".repeat(64),
  trustGeneration: 1,
};

const HOST_ENV = {
  PATH: "/usr/bin:/bin",
  SystemRoot: "C:\\Windows",
  TEMP: "C:\\Temp",
  TMP: "C:\\Temp",
  PYTHONPATH: "/leak",
  USERPROFILE: "C:\\Users\\someone",
} as NodeJS.ProcessEnv;

describe("T01a: resolveBackendLaunch", () => {
  it("resolves every placeholder to the installation's absolute paths and builds a private environment", () => {
    const launch = resolveBackendLaunch(PROFILE, INSTALLATION, { env: HOST_ENV });
    expect(launch.config).toMatchObject({
      transport: "stdio",
      command: "/abs/env/root/python/python.exe",
      args: ["-u", "-m", "aifetchly_windows.entrypoint"],
      cwd: "/abs/env/root",
      ownerId: COMPUTER_USE_BACKEND_OWNER_ID,
    });
    // Only the allowlisted names (case-insensitive) plus extras; never PATH or PYTHONPATH.
    expect(launch.config.env).toEqual({ SYSTEMROOT: "C:\\Windows", TEMP: "C:\\Temp", TMP: "C:\\Temp", PYTHONUNBUFFERED: "1" });
    expect(launch.poolKey).toMatchObject({ serverId: COMPUTER_USE_BACKEND_OWNER_ID, trustGeneration: 1 });
    expect(launch.identity).toEqual({ backendVersion: "0.1.0", lockDigest: "a".repeat(64) });
  });

  it("D01/D07 analogue: an installation whose lock changed since consent is refused", () => {
    expect(() =>
      resolveBackendLaunch(PROFILE, { ...INSTALLATION, lockDigest: "b".repeat(64) }, { env: HOST_ENV })
    ).toThrow(/lock digest mismatch/);
  });

  it("refuses a profile that does not demand a pinned lock or has an unknown shape", () => {
    expect(() => resolveBackendLaunch({ ...PROFILE, upstreamLockRequired: "any" }, INSTALLATION)).toThrow(ComputerUseError);
    expect(() => resolveBackendLaunch({ ...PROFILE, extra: true }, INSTALLATION)).toThrow(ComputerUseError);
    expect(() => resolveBackendLaunch({ ...PROFILE, envPolicy: { ...PROFILE.envPolicy, telemetry: "enabled" } }, INSTALLATION)).toThrow(ComputerUseError);
  });

  it("refuses unresolved placeholders and relative installation paths", () => {
    expect(() => resolveBackendLaunch({ ...PROFILE, cwd: "<somewhere-else>" }, INSTALLATION)).toThrow(/unresolved placeholder/);
    expect(() => resolveBackendLaunch(PROFILE, { ...INSTALLATION, interpreterPath: "python.exe" })).toThrow(/absolute/);
    expect(() => resolveBackendLaunch(PROFILE, { ...INSTALLATION, runtimeRoot: "env" })).toThrow(/absolute/);
  });

  it("refuses a profile that tries to inherit PATH", () => {
    expect(() => resolveBackendLaunch({ ...PROFILE, envPolicy: { ...PROFILE.envPolicy, inherit: ["PATH"] } }, INSTALLATION)).toThrow(/PATH/);
  });
});

describe("T01a: pinned MCP session", () => {
  function fakeClientFactory(): { state: { connectCalls: number; disconnectCalls: number; }; clientFactory: () => MCPClient; } {
    const state = { connectCalls: 0, disconnectCalls: 0 };
    const clientFactory = () : MCPClient =>
      ({
        connect: async () => {
          state.connectCalls++;
        },
        listTools: async () => [{ name: "backend_readiness" }],
        callToolContent: async () => ({ content: [{ type: "text", text: "{}" }], isError: false }),
        disconnect: async () => {
          state.disconnectCalls++;
          return true;
        },
      }) as unknown as MCPClient;
    return { state, clientFactory };
  }

  it("pins for the owner's lifetime and removes the session on close", async () => {
    const fake = fakeClientFactory();
    const pool = new MCPSessionPool({ clientFactory: fake.clientFactory });
    const key: McpSessionKey = {
      serverId: COMPUTER_USE_BACKEND_OWNER_ID,
      launchConfig: { transport: "stdio", command: "/abs/python", args: [], env: {}, cwd: "/abs" },
      trustGeneration: 1,
    };
    const session = await openPinnedMcpBackendSession(pool, key);
    expect(pool.size).toBe(1);
    // The pool performed the handshake; the wrapper never reconnects.
    const handshakes = fake.state.connectCalls;
    expect(handshakes).toBeGreaterThan(0);
    await session.connect();
    await session.connect();
    expect(fake.state.connectCalls).toBe(handshakes);
    await session.close();
    expect(pool.size).toBe(0);
    expect(fake.state.disconnectCalls).toBe(1);
    await session.close(); // idempotent
    expect(fake.state.disconnectCalls).toBe(1);
  });
});

describe("T01a: createInstalledBackendResolver", () => {
  function fakeClientFactory(): { created: MCPClientConfig[]; clientFactory: (config: MCPClientConfig) => MCPClient; } {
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

  it("no verified installation → null (the resolving adapter reports backend_unavailable)", async () => {
    const fake = fakeClientFactory();
    const resolve = createInstalledBackendResolver({
      pool: new MCPSessionPool({ clientFactory: fake.clientFactory }),
      readInstallation: async () => null,
      readLaunchProfile: async () => PROFILE,
      platform: "win32",
      env: HOST_ENV,
    });
    expect(await resolve()).toBeNull();
    expect(fake.created).toHaveLength(0);
  });

  it("a non-Windows host never launches the Windows backend", async () => {
    const fake = fakeClientFactory();
    const resolve = createInstalledBackendResolver({
      pool: new MCPSessionPool({ clientFactory: fake.clientFactory }),
      readInstallation: async () => INSTALLATION,
      readLaunchProfile: async () => PROFILE,
      platform: "linux",
      env: HOST_ENV,
    });
    expect(await resolve()).toBeNull();
  });

  it("a verified installation opens a private pinned session per resolve", async () => {
    const fake = fakeClientFactory();
    const pool = new MCPSessionPool({ clientFactory: fake.clientFactory });
    const resolve = createInstalledBackendResolver({
      pool,
      readInstallation: async () => INSTALLATION,
      readLaunchProfile: async () => PROFILE,
      platform: "win32",
      env: HOST_ENV,
    });
    const adapter = await resolve();
    expect(adapter).not.toBeNull();
    expect(pool.size).toBe(1);
    expect(fake.created[0]).toMatchObject({ command: "/abs/env/root/python/python.exe", ownerId: COMPUTER_USE_BACKEND_OWNER_ID });
    // Disposing the adapter (session teardown) closes the owned session.
    await adapter!.dispose();
    expect(pool.size).toBe(0);
    const again = await resolve();
    expect(again).not.toBeNull();
    expect(pool.size).toBe(1);
    await again!.dispose();
  });

  it("a changed installation is a typed failure, never a silent switch", async () => {
    const fake = fakeClientFactory();
    const resolve = createInstalledBackendResolver({
      pool: new MCPSessionPool({ clientFactory: fake.clientFactory }),
      readInstallation: async () => ({ ...INSTALLATION, lockDigest: "c".repeat(64) }),
      readLaunchProfile: async () => PROFILE,
      platform: "win32",
      env: HOST_ENV,
    });
    await expect(resolve()).rejects.toMatchObject({ code: "backend_unavailable" });
    expect(fake.created).toHaveLength(0);
  });
});

describe("T01a: readInstalledBackendInstallation", () => {
  const RECORD = {
    schemaVersion: 1,
    backendVersion: "0.1.0",
    runtimeRoot: "/abs/env/root",
    interpreterPath: "/abs/env/root/python/python.exe",
    lockDigest: "a".repeat(64),
    consentedLockDigest: "a".repeat(64),
    trustGeneration: 1,
  };

  it("reads the installer's record and the shipped launch profile", async () => {
    const result = await readInstalledBackendInstallation({
      recordPath: "/userData/computer-use/backend-installation.json",
      readFile: async () => JSON.stringify(RECORD),
      readLaunchProfile: async (root) => ({ ...PROFILE, cwd: root }),
    });
    expect(result?.installation).toEqual({ ...INSTALLATION });
    expect(result?.launchProfile).toMatchObject({ version: 1, cwd: "/abs/env/root" });
  });

  it("is null for a missing, malformed or truncated record", async () => {
    for (const text of ["", "{", JSON.stringify({ ...RECORD, lockDigest: "abc" }), JSON.stringify({ schemaVersion: 1 })]) {
      expect(
        await readInstalledBackendInstallation({
          recordPath: "/x.json",
          readFile: async () => text,
          readLaunchProfile: async () => PROFILE,
        })
      ).toBeNull();
    }
    expect(
      await readInstalledBackendInstallation({
        recordPath: "/missing.json",
        readFile: async () => {
          throw new Error("ENOENT");
        },
        readLaunchProfile: async () => PROFILE,
      })
    ).toBeNull();
    // A record whose installation ships no launch profile is not launchable.
    expect(
      await readInstalledBackendInstallation({
        recordPath: "/x.json",
        readFile: async () => JSON.stringify(RECORD),
        readLaunchProfile: async () => {
          throw new Error("ENOENT");
        },
      })
    ).toBeNull();
  });
});
