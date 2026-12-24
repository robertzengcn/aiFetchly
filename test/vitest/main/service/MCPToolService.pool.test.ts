import { describe, it, expect, vi, beforeEach } from "vitest";

const { instances, FakeClient } = vi.hoisted(() => {
  interface FakeClientShape {
    connects: number;
    disconnects: number;
    config: unknown;
  }
  const instances: FakeClientShape[] = [];
  class FakeClient {
    connects = 0;
    disconnects = 0;
    constructor(public config: unknown) {
      instances.push(this);
    }
    async connect(): Promise<void> {
      this.connects++;
    }
    async disconnect(): Promise<void> {
      this.disconnects++;
    }
    async listTools(): Promise<{ name: string; description: string; inputSchema: { type: string; }; }[]> {
      return [{ name: "tool_a", description: "d", inputSchema: { type: "object" } }];
    }
  }
  return { instances, FakeClient };
});

vi.mock("@/modules/MCPClient", () => ({ MCPClient: FakeClient }));
vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(): string {
      return "true";
    }
    setValue(): void {}
  },
}));

import { MCPToolService, getSharedMcpSessionPool } from "@/service/MCPToolService";
import { MCPSessionPool } from "@/service/MCPSessionPool";
import type { MCPClient, MCPClientConfig } from "@/modules/MCPClient";

function stdioServer(overrides: Record<string, unknown> = {}): { id: number; serverName: string; transport: string; command: string; argsJson: string; envJson: string; metadata: string; } {
  return {
    id: 7,
    serverName: "plugin-server",
    transport: "stdio",
    command: "node",
    argsJson: "[]",
    envJson: "{}",
    metadata: "{}",
    ...overrides,
  };
}

function serviceFor(server: unknown): MCPToolService {
  const module = {
    getMCPToolById: async (id: number): Promise<typeof server | null> => (id === (server as { id: number }).id ? server : null),
    updateMCPTool: async (): Promise<void> => undefined,
  };
  const ownership = { check: async (): Promise<{ ok: boolean; pluginVersion: string }> => ({ ok: true, pluginVersion: "1.0.0" }) };
  return new MCPToolService(module as never, ownership as never);
}

describe("T01: MCPToolService session pooling", () => {
  let pool: MCPSessionPool;
  beforeEach(() : void => {
    instances.length = 0;
    pool = new MCPSessionPool({
      clientFactory: (config: MCPClientConfig): MCPClient => new FakeClient(config) as never,
    });
  });

  it("the default is the shared production pool", () => {
    const service = serviceFor(stdioServer());
    // Reach the private pool through the public opt-out semantics: an
    // untouched service reports the shared instance.
    expect((service as unknown as { pool(): MCPSessionPool | null }).pool()).toBe(getSharedMcpSessionPool());
  });

  it("a second call reuses the live session instead of spawning again", async () => {
    const service = serviceFor(stdioServer());
    service.useSessionPool(pool);
    expect(await service.testConnection(7)).toBe(true);
    expect(await service.testConnection(7)).toBe(true);
    expect(await service.testConnection(7)).toBe(true);
    expect(instances).toHaveLength(1);
    expect(instances[0].connects).toBe(1);
    expect(pool.size).toBe(1);
  });

  it("a trust bump drops the pooled session; the next call spawns a fresh one", async () => {
    const service = serviceFor(stdioServer());
    service.useSessionPool(pool);
    await service.testConnection(7);
    await service.invalidateMcpSessions(7);
    expect(pool.size).toBe(0);
    await service.testConnection(7);
    expect(instances).toHaveLength(2);
  });

  it("a changed launch configuration never reuses the stale session", async () => {
    const service = serviceFor(stdioServer());
    service.useSessionPool(pool);
    await service.testConnection(7);
    const other = serviceFor(stdioServer({ argsJson: '["--new"]' }));
    other.useSessionPool(pool);
    await other.testConnection(7);
    expect(instances).toHaveLength(2);
  });

  it("opting out restores the per-call spawn", async () => {
    const service = serviceFor(stdioServer());
    service.useSessionPool(null);
    await service.testConnection(7);
    await service.testConnection(7);
    expect(instances).toHaveLength(2);
    expect(instances[0].disconnects).toBe(1);
  });

  it("discovery borrows the pooled client and releases it afterwards", async () => {
    const service = serviceFor(stdioServer());
    service.useSessionPool(pool);
    await service.discoverTools(7);
    await service.discoverTools(7);
    expect(instances).toHaveLength(1);
    expect(instances[0].connects).toBe(1);
    expect(instances[0].disconnects).toBe(0);
  });
});
