import { randomUUID } from "crypto";
import { MCPToolEntity } from "@/entity/MCPTool.entity";
import { log } from "@/modules/Logger";
import { MCPToolModule } from "@/modules/MCPToolModule";
import { MCPClient, type MCPToolCallContent } from "@/modules/MCPClient";
import { MCPSessionPool } from "@/service/MCPSessionPool";
import { PluginOptionsStore } from "@/service/pluginCompat/PluginOptionsStore";
import {
  buildPluginToolName,
  buildLegacyToolName,
  unscopeServerName,
} from "@/service/pluginCompat/McpToolNaming";
import { MCP_CALL_TIMEOUT_MS } from "@/config/mcpConfig";
import { MCPTimeoutError, MCPPartialAbuseError } from "@/service/MCPTimeoutError";
import { sanitizeMcpToolMetadata } from "@/service/ToolSchemaSanitizer";
import { TOOL_CATALOG_DEFAULTS } from "@/config/toolCatalogConfig";
import { toolCatalogCounters } from "@/service/ToolCatalogCounters";
import { getDefaultToolJobRegistry } from "@/service/ToolJobRegistry";
import { PluginPartialGate } from "@/modules/mcp/pluginPartial";
import {
  ProgressRateLimiter,
  redactProgressText,
} from "@/modules/mcp/progressCoalescing";
import type { ToolFunction } from "@/api/aiChatApi";
import {
  mcpServerConfigSchema,
  mcpServerConfigUpdateSchema,
} from "@/schemas/config/mcpServer";
import { Token } from "@/modules/token";
import { getPluginInstallRoot } from "@/service/pluginPaths";
import { getPluginBrowserCapabilityService } from "@/service/PluginBrowserCapabilityService";
import { PluginMcpOwnershipChecker } from "@/service/PluginMcpOwnershipChecker";
import { getPluginToolPolicyRegistry } from "@/service/PluginToolPolicyRegistry";
import {
  readRuntimeDescriptorFromMetadata,
  HOST_CLEANUP_RESERVE_MS,
  type PluginToolExecutionOptions,
  type HostAuthorizedRecoveryV1,
} from "@/entityTypes/pluginExecutionTypes";
import { getPluginFileArtifactService } from "@/service/PluginFileArtifactService";

/**
 * Build a sanitized `toolSchemas` map (toolName -> { description, inputSchema })
 * from raw discovered tools, capping descriptions and pruning oversized
 * schemas before they are persisted to server metadata.
 *
 * Pure and exported so the discover-time cap (AC-6) can be unit-tested without
 * a live MCP connection.
 */
export function buildSanitizedToolSchemas(
  tools: ReadonlyArray<{
    readonly name: string;
    readonly description?: string;
    readonly inputSchema?: Record<string, unknown>;
  }>,
  onSanitized?: (result: {
    readonly name: string;
    readonly descriptionTruncated: boolean;
    readonly schemaChanged: boolean;
  }) => void
): Record<
  string,
  { description?: string; inputSchema?: Record<string, unknown> }
> {
  const out: Record<
    string,
    {
      description?: string;
      inputSchema?: Record<string, unknown>;
    }
  > = {};
  for (const tool of tools) {
    const sanitized = sanitizeMcpToolMetadata({
      description: tool.description,
      inputSchema: tool.inputSchema,
      descriptionMaxChars: TOOL_CATALOG_DEFAULTS.mcpDescriptionChars,
      schemaMaxChars: TOOL_CATALOG_DEFAULTS.schemaMaxChars,
    });
    out[tool.name] = {
      description: sanitized.description,
      inputSchema: sanitized.schema,
    };
    onSanitized?.({
      name: tool.name,
      descriptionTruncated: sanitized.descriptionTruncated,
      schemaChanged: sanitized.schemaChanged,
    });
  }
  return out;
}

export interface MCPServerConfig {
  serverName: string;
  host: string;
  port?: number;
  transport: "stdio" | "sse" | "websocket";
  enabled?: boolean;
  authType?: "none" | "api_key" | "bearer_token" | "custom";
  authConfig?: Record<string, unknown>;
  timeout?: number;
  metadata?: Record<string, unknown>;
}

export interface MCPToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  enabled?: boolean;
  customConfig?: Record<string, unknown>;
}

export interface MCPToolWithServer {
  serverId: number;
  serverName: string;
  toolName: string;
  toolInfo: MCPToolInfo;
  /** Origin — "plugin" enables dual-format tool naming (PRD AC-6). */
  origin?: "manual" | "plugin";
  /** Plugin owner; required when origin === "plugin". */
  pluginName?: string;
}

/**
 * Build an MCPClient config from a persisted MCPToolEntity. Plugin-owned stdio
 * servers store command/args/env in dedicated columns; legacy manual servers
 * store the space-separated command in `host`. (Design §9.2, §9.3)
 *
 * The validated host-runtime descriptor is injected by the caller after the
 * launch-time ownership contract (B13) has passed: buildClientConfig itself
 * never authorizes a launch. Exported for B11 capability-gating tests.
 */
export function buildClientConfig(
  server: MCPToolEntity,
  hostRuntime?: { entry: string; pluginVersion: string }
): {
  host?: string;
  port?: number;
  transport: "stdio" | "sse" | "websocket";
  authType: "none" | "api_key" | "bearer_token" | "custom";
  authConfig?: Record<string, unknown>;
  timeout: number;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  hostRuntime?: {
    pluginName: string;
    entry: string;
    pluginVersion?: string;
    context?: {
      mode: "execute";
      executionId: string;
      outputDirectory?: string;
      browser?: {
        executablePath: string;
        version: string;
      };
      deadlineEpochMs?: number;
      authorizedRecovery?: HostAuthorizedRecoveryV1;
    };
  };
} {
  const base: {
    host?: string;
    port?: number;
    transport: "stdio" | "sse" | "websocket";
    authType: "none" | "api_key" | "bearer_token" | "custom";
    authConfig?: Record<string, unknown>;
    timeout: number;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    hostRuntime?: {
      pluginName: string;
      entry: string;
      pluginVersion?: string;
      context?: {
        mode: "execute";
        executionId: string;
        outputDirectory?: string;
        browser?: {
          executablePath: string;
          version: string;
        };
        deadlineEpochMs?: number;
        authorizedRecovery?: HostAuthorizedRecoveryV1;
      };
    };
  } = {
    transport: server.transport,
    authType: server.authType,
    authConfig: server.authConfig
      ? safeJsonParse(server.authConfig)
      : undefined,
    timeout: server.timeout,
  };

  // Host-managed runtime branch (plugin PRD §19.5): a validated runtime
  // descriptor in host-owned metadata wins over any command — the MCPClient
  // resolves the trusted launch (process.execPath + entry + host context)
  // and ignores command-style spawning for this server. The descriptor is
  // injected by the caller AFTER the B13 ownership contract passes; a
  // present descriptor without a validated descriptor from the caller is an
  // internal error (never launch on metadata alone).
  if (server.transport === "stdio" && server.pluginName) {
    const descriptor = readRuntimeDescriptorFromMetadata(
      safeJsonParse(server.metadata ?? "")
    );
    if (descriptor) {
      if (!hostRuntime) {
        throw new Error(
          "Host runtime descriptor present but ownership validation did not run; refusing to build a launch config."
        );
      }
      base.hostRuntime = {
        pluginName: server.pluginName,
        entry: hostRuntime.entry,
        pluginVersion: hostRuntime.pluginVersion,
      };
      return base;
    }
  }

  if (server.transport === "stdio" && server.command) {
    // Plugin-owned stdio server — use explicit fields.
    base.command = server.command;
    base.args = server.argsJson
      ? safeJsonParseStringArray(server.argsJson)
      : [];
    base.env = server.envJson ? safeJsonParseRecord(server.envJson) : undefined;
    // Set working directory to the plugin install root so relative paths
    // in command args (e.g., "servers/echo.js") resolve correctly.
    if (server.pluginName && server.origin === "plugin") {
      base.cwd = getPluginInstallRoot(server.pluginName);
    }
    // Plugin-owned MCP servers may declare ${VAR} placeholders in env.
    // Resolve them against the per-plugin options store before spawn.
    if (base.env && server.pluginName && server.origin === "plugin") {
      const scopedName = server.serverName;
      const resolved = PluginOptionsStore.resolveEnv(
        server.pluginName,
        scopedName,
        base.env
      );
      if (resolved.ok) {
        base.env = resolved.env;
      } else {
        // Unresolved placeholders — leave them in place; the spawn will
        // surface a clear error. The Plugin Manager UI renders the
        // missing vars so the user can supply values.
        log.warn(
          `[MCPToolService] plugin "${server.pluginName}" server ` +
            `"${scopedName}" has unresolved env placeholders: ` +
            `${resolved.missing.join(", ")}`
        );
      }
    }
  } else {
    // Legacy manual server or network transport.
    if (server.host) base.host = server.host;
    if (server.port !== undefined && server.port !== null) {
      base.port = server.port;
    }
    if (server.transport === "stdio" && server.url) {
      base.host = server.url;
    }
  }

  return base;
}

function safeJsonParse(value: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function safeJsonParseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

function safeJsonParseRecord(
  value: string
): Record<string, string> | undefined {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // ignore
  }
  return undefined;
}

/**
 * Service for managing MCP tools and servers
 */
let sharedMcpSessionPool: MCPSessionPool | null = null;

/**
 * T01: the process-wide session pool every production construction shares.
 * Created lazily; `MCPToolService.useSessionPool(null)` opts a service out
 * (tests that need the per-call spawn behaviour).
 */
export function getSharedMcpSessionPool(): MCPSessionPool {
  if (!sharedMcpSessionPool) sharedMcpSessionPool = new MCPSessionPool();
  return sharedMcpSessionPool;
}

export class MCPToolService {
  private mcpToolModule: MCPToolModule;
  private readonly ownershipChecker: PluginMcpOwnershipChecker;
  /**
   * T01: production pooling for validated stdio servers. Keyed by the exact
   * validated launch configuration plus the server's trust generation, so a
   * changed command/args/env or a trust bump can never reuse a stale session.
   * Per-execution calls (hostRuntime.context) stay per-call. `undefined`
   * means the shared production pool; `null` disables pooling.
   */
  private sessionPool: MCPSessionPool | null | undefined;
  private readonly trustGenerations = new Map<number, number>();

  /**
   * @param mcpToolModule Optional injected module for unit testing. Production
   * callers omit it and get a real MCPToolModule instance.
   */
  constructor(
    mcpToolModule?: MCPToolModule,
    ownershipChecker?: PluginMcpOwnershipChecker
  ) {
    this.mcpToolModule = mcpToolModule ?? new MCPToolModule();
    this.ownershipChecker = ownershipChecker ?? new PluginMcpOwnershipChecker();
  }

  /** Route validated stdio servers through a session pool (null disables). */
  useSessionPool(pool: MCPSessionPool | null): void {
    this.sessionPool = pool;
  }

  private pool(): MCPSessionPool | null {
    return this.sessionPool === undefined ? getSharedMcpSessionPool() : this.sessionPool;
  }

  /**
   * Bump the server's trust generation and drop its pooled sessions. Call
   * whenever a server's launch configuration or trust decision changes.
   */
  async invalidateMcpSessions(serverId: number): Promise<void> {
    this.trustGenerations.set(
      serverId,
      (this.trustGenerations.get(serverId) ?? 0) + 1
    );
    await this.pool()?.invalidateServer(`server:${serverId}`);
  }

  /**
   * A connected client for one unit of work. Pooled when possible (the
   * borrower releases it back); otherwise a fresh per-call process.
   */
  private async openSession(
    server: MCPToolEntity,
    executeContext?: {
      readonly executionId: string;
      readonly deadlineEpochMs?: number;
      readonly deadlinePerfMs?: number;
      readonly authorizedRecovery?: HostAuthorizedRecoveryV1;
    }
  ): Promise<{ client: MCPClient; close: () => Promise<void> }> {
    const pool = this.pool();
    if (!executeContext && pool && server.transport === "stdio") {
      const hostRuntime = await this.resolveValidatedHostRuntime(server);
      const launchConfig = buildClientConfig(server, hostRuntime ?? undefined);
      const pooled = await pool.acquire({
        serverId: `server:${server.id}`,
        launchConfig,
        trustGeneration: this.trustGenerations.get(server.id) ?? 0,
      });
      return { client: pooled.client, close: async () => pooled.release() };
    }
    const client = await this.createClientForServer(server, executeContext);
    await client.connect();
    return {
      client,
      close: async () => {
        await client.disconnect().catch(() => undefined);
      },
    };
  }

  /**
   * B13 launch-time ownership contract: a hostManaged runtime row is only
   * launchable when (a) its metadata carries a valid descriptor, (b) the
   * owning plugin row exists, is enabled and healthy, and (c) the descriptor
   * entry still matches the CURRENT on-disk manifest declaration. Returns
   * null when the row is not a host runtime row; throws when it is one and
   * the contract fails, so a stale/forged descriptor never spawns.
   */
  private async resolveValidatedHostRuntime(
    server: MCPToolEntity
  ): Promise<{ entry: string; pluginVersion: string } | null> {
    if (server.transport !== "stdio" || !server.pluginName) return null;
    const descriptor = readRuntimeDescriptorFromMetadata(
      safeJsonParse(server.metadata ?? "")
    );
    if (!descriptor) return null;
    const ownership = await this.ownershipChecker.check({
      pluginName: server.pluginName,
      rowServerName: server.serverName,
      rowMetadata: server.metadata ?? undefined,
    });
    if (!ownership.ok) {
      throw new Error(`[plugin-runtime] ${ownership.error}`);
    }
    return { entry: descriptor.entry, pluginVersion: ownership.pluginVersion };
  }

  private async createClientForServer(
    server: MCPToolEntity,
    executeContext?: {
      readonly executionId: string;
      readonly deadlineEpochMs?: number;
      readonly deadlinePerfMs?: number;
      /** Recovery attempt the ledger authorized for this call (H1/H3). */
      readonly authorizedRecovery?: HostAuthorizedRecoveryV1;
    }
  ): Promise<MCPClient> {
    const hostRuntime = await this.resolveValidatedHostRuntime(server);
    const config = buildClientConfig(server, hostRuntime ?? undefined);
    // Execute-mode host context (design §6.2/§6.3): plugin runtime servers
    // receive the host-approved browser descriptor (capability-gated, no
    // application settings exposure), the authoritative deadline, the
    // host-provisioned staging directory, and the ledger-authorized recovery
    // through the trusted context file — never through model-visible
    // arguments.
    if (config.hostRuntime && executeContext) {
      // H1 (§2): provision the per-job staging directory under the SAME
      // execution id BEFORE tools/call, so the plugin can finalize
      // candidates into it and the host can promote them after exit.
      // B11/HOST-15: grants are checked against the plugin's DECLARED
      // capabilities — a tool without the fileArtifacts grant gets no
      // staging directory and never triggers require-artifacts semantics
      // (its promotion is generic, not artifact-graded).
      const declaresArtifacts =
        getPluginToolPolicyRegistry()
          .getPluginArtifactFormats(config.hostRuntime.pluginName)
          .length > 0;
      const outputDirectory = declaresArtifacts
        ? getPluginFileArtifactService().provisionStaging(
            executeContext.executionId
          )
        : null;
      // B11: the browser descriptor leaks no filesystem state into the
      // context and is granted ONLY to plugins whose manifest declares
      // browser execution; a missing/older browser resolves to no context
      // browser entry plus a typed dependency diagnostic at scrape time.
      const browser = getPluginBrowserCapabilityService().describe();
      const browserGranted =
        browser !== null &&
        getPluginToolPolicyRegistry().pluginDeclaresBrowserExecution(
          config.hostRuntime.pluginName
        );
      config.hostRuntime = {
        ...config.hostRuntime,
        context: {
          mode: "execute" as const,
          executionId: executeContext.executionId,
          deadlineEpochMs: executeContext.deadlineEpochMs,
          ...(outputDirectory ? { outputDirectory } : {}),
          ...(browserGranted
            ? {
                browser: {
                  executablePath: browser.path,
                  version: browser.version,
                },
              }
            : {}),
          ...(executeContext.authorizedRecovery
            ? {
                authorizedRecovery: executeContext.authorizedRecovery,
              }
            : {}),
        },
      };
    }
    return new MCPClient(config);
  }

  /**
   * F1 fix — stdio MCP servers execute arbitrary local commands via
   * child_process.spawn. Treat them like shell-tool invocations: refuse to
   * spawn until the user has explicitly trusted the server. Transport
   * 'sse' / 'websocket' is unaffected (they open outbound sockets, not
   * local processes).
   *
   * Trust is stored as a Token flag `MCP_TRUST_<id>` = "true". The
   * frontend grants it through the MCP_TOOL_TRUST IPC handler. Plugin-
   * imported servers start untrusted and must be explicitly approved
   * before discovery / execution.
   */
  private assertStdioTrusted(server: MCPToolEntity): void {
    if (server.transport !== "stdio") return;
    if (server.id === undefined || server.id === null) {
      throw new Error(
        "MCP stdio server has no id; cannot verify trust status."
      );
    }
    let trusted: string | undefined;
    try {
      trusted = new Token().getValue(`MCP_TRUST_${server.id}`);
    } catch {
      // Token service unreachable → fail-closed.
      throw new Error(
        `Unable to verify trust for MCP stdio server "${server.serverName}". Token service unavailable.`
      );
    }
    if (trusted !== "true") {
      throw new Error(
        `MCP stdio server "${server.serverName}" requires explicit trust approval before it can spawn a local process.`
      );
    }
  }

  /** Grant or revoke trust for an MCP server (idempotent). */
  setTrust(serverId: number, trusted: boolean): void {
    const token = new Token();
    token.setValue(`MCP_TRUST_${serverId}`, trusted ? "true" : "");
  }

  /** Returns true when the given stdio server has been explicitly trusted. */
  isTrusted(serverId: number): boolean {
    try {
      return new Token().getValue(`MCP_TRUST_${serverId}`) === "true";
    } catch {
      return false;
    }
  }

  /**
   * Returns the human-readable server name for a given id, or null when the
   * server does not exist. Used by the trust-approval IPC handler to label
   * the native confirmation dialog with the exact server being approved.
   */
  async getServerName(serverId: number): Promise<string | null> {
    const server = await this.mcpToolModule.getMCPToolById(serverId);
    return server?.serverName ?? null;
  }

  /**
   * Get all MCP servers with their tools
   */
  async getAllMCPTools(): Promise<MCPToolEntity[]> {
    return await this.mcpToolModule.getAllMCPTools();
  }

  /**
   * Get only enabled servers and their enabled tools.
   *
   * Effective enablement for plugin-owned MCP servers: a server with
   * pluginName set is only included when its owning plugin is enabled.
   * (Design §9.4)
   */
  async getEnabledMCPTools(): Promise<MCPToolWithServer[]> {
    const enabledServers = await this.mcpToolModule.getEnabledMCPTools();

    // Resolve enabled plugin names for plugin-state filtering.
    let enabledPluginNames: Set<string> | null = null;
    const hasPluginOwned = enabledServers.some((s) => !!s.pluginName);
    if (hasPluginOwned) {
      try {
        const { PluginManagementModule } = await import(
          "@/modules/PluginManagementModule"
        );
        const mod = new PluginManagementModule();
        const enabledPlugins = await mod.listEnabledPlugins();
        enabledPluginNames = new Set(enabledPlugins.map((p) => p.name));
      } catch {
        enabledPluginNames = new Set();
      }
    }

    const enabledTools: MCPToolWithServer[] = [];

    for (const server of enabledServers) {
      // Skip plugin-owned servers whose owning plugin is disabled.
      if (
        server.pluginName &&
        enabledPluginNames &&
        !enabledPluginNames.has(server.pluginName)
      ) {
        continue;
      }
      if (!server.tools) continue;

      try {
        const toolNames: string[] = JSON.parse(server.tools);
        const toolConfig: Record<
          string,
          { enabled?: boolean; customConfig?: Record<string, unknown> }
        > = server.toolConfig ? JSON.parse(server.toolConfig) : {};

        // Parse tool schemas from metadata
        let toolSchemas: Record<
          string,
          { description?: string; inputSchema?: Record<string, unknown> }
        > = {};
        if (server.metadata) {
          try {
            const metadata = JSON.parse(server.metadata);
            toolSchemas =
              (metadata.toolSchemas as Record<
                string,
                { description?: string; inputSchema?: Record<string, unknown> }
              >) || {};
          } catch (error) {
            log.error(
              `Failed to parse metadata for server ${server.id}:`,
              error
            );
          }
        }

        for (const toolName of toolNames) {
          const config = toolConfig[toolName] || {};
          // Tool is enabled by default if not explicitly disabled
          if (config.enabled !== false) {
            const schema = toolSchemas[toolName] || {};
            enabledTools.push({
              serverId: server.id,
              serverName: server.serverName,
              toolName,
              toolInfo: {
                name: toolName,
                description: schema.description,
                inputSchema: schema.inputSchema,
                enabled: true,
                customConfig: config.customConfig,
              },
              origin: server.origin,
              pluginName: server.pluginName,
            });
          }
        }
      } catch (error) {
        log.error(`Failed to parse tools for server ${server.id}:`, error);
      }
    }

    return enabledTools;
  }

  /**
   * Convert enabled MCP tools to ToolFunction format for AI
   * Tool schemas are loaded from metadata stored during tool discovery
   */
  async getEnabledMCPToolsAsFunctions(): Promise<ToolFunction[]> {
    const enabledTools = await this.getEnabledMCPTools();
    const toolFunctions: ToolFunction[] = [];

    for (const tool of enabledTools) {
      // Plugin-owned tools use the mcp__<plugin>__<server>__<tool> format
      // (PRD AC-6); legacy/manual tools keep the mcp_<serverId>_<tool> format.
      const name =
        tool.origin === "plugin" && tool.pluginName
          ? buildPluginToolName(
              tool.pluginName,
              unscopeServerName(tool.pluginName, tool.serverName),
              tool.toolName
            )
          : buildLegacyToolName(tool.serverId, tool.toolName);
      const rawDescription =
        tool.toolInfo.description ||
        `MCP tool ${tool.toolName} from ${tool.serverName}`;
      const rawSchema = tool.toolInfo.inputSchema || {
        type: "object",
        properties: {},
        required: [],
      };
      // Defense in depth: re-cap descriptions and prune schemas even for old
      // DB rows whose metadata predates discover-time capping (AC-6).
      const sanitized = sanitizeMcpToolMetadata({
        description: rawDescription,
        inputSchema: rawSchema,
        descriptionMaxChars: TOOL_CATALOG_DEFAULTS.mcpDescriptionChars,
        schemaMaxChars: TOOL_CATALOG_DEFAULTS.schemaMaxChars,
      });
      toolFunctions.push({
        type: "function",
        name,
        description: sanitized.description,
        parameters: sanitized.schema,
      });
    }

    return toolFunctions;
  }

  /**
   * Add new MCP server configuration.
   *
   * Validates the config against mcpServerConfigSchema at the service
   * boundary. Callers (e.g. plugin-ipc PLUGIN_IMPORT) already do their
   * own higher-level checks; this is the last line of defense before
   * persistence.
   */
  async addMCPServer(config: MCPServerConfig): Promise<number> {
    const parsed = mcpServerConfigSchema().safeParse(config);
    if (!parsed.success) {
      throw new Error(
        `Invalid MCP server config: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`
      );
    }
    const c = parsed.data;
    const entity = new MCPToolEntity();
    entity.serverName = c.serverName;
    entity.host = c.host;
    entity.port = c.port;
    entity.transport = c.transport;
    entity.enabled = c.enabled ?? true;
    entity.authType = c.authType ?? "none";
    entity.authConfig = c.authConfig ? JSON.stringify(c.authConfig) : undefined;
    entity.timeout = c.timeout ?? 30000;
    entity.metadata = c.metadata ? JSON.stringify(c.metadata) : undefined;

    return await this.mcpToolModule.saveMCPTool(entity);
  }

  /**
   * Update existing MCP server configuration
   */
  async updateMCPServer(
    id: number,
    config: Partial<MCPServerConfig>
  ): Promise<void> {
    // Validate partial config — rejects bad enum values / wrong port ranges
    // even when only a single field is being updated.
    const parsed = mcpServerConfigUpdateSchema().safeParse(config);
    if (!parsed.success) {
      throw new Error(
        `Invalid MCP server update config: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`
      );
    }
    const c = parsed.data;
    const updateData: Partial<MCPToolEntity> = {};

    if (c.serverName !== undefined) updateData.serverName = c.serverName;
    if (c.host !== undefined) updateData.host = c.host;
    if (c.port !== undefined) updateData.port = c.port;
    if (c.transport !== undefined) updateData.transport = c.transport;
    if (c.enabled !== undefined) updateData.enabled = c.enabled;
    if (c.authType !== undefined) updateData.authType = c.authType;
    if (c.authConfig !== undefined) {
      updateData.authConfig = c.authConfig
        ? JSON.stringify(c.authConfig)
        : undefined;
    }
    if (c.timeout !== undefined) updateData.timeout = c.timeout;
    if (c.metadata !== undefined) {
      updateData.metadata = c.metadata ? JSON.stringify(c.metadata) : undefined;
    }

    await this.mcpToolModule.updateMCPTool(id, updateData);
  }

  /**
   * Delete MCP server
   */
  async deleteMCPServer(id: number): Promise<void> {
    await this.mcpToolModule.deleteMCPTool(id);
  }

  /**
   * Connect to MCP server and discover available tools
   */
  async discoverTools(serverId: number): Promise<MCPToolInfo[]> {
    const server = await this.mcpToolModule.getMCPToolById(serverId);

    if (!server) {
      throw new Error(`MCP server with id ${serverId} not found`);
    }

    this.assertStdioTrusted(server);

    const session = await this.openSession(server);
    const client = session.client;

    try {
      const tools = await client.listTools();

      // Update server with discovered tools
      const toolNames = tools.map((t) => t.name);
      server.tools = JSON.stringify(toolNames);

      // Store tool schemas in metadata for later use
      let metadata: Record<string, unknown> = {};
      if (server.metadata) {
        try {
          metadata = JSON.parse(server.metadata);
        } catch (e) {
          log.warn("Failed to parse existing metadata, initializing new");
        }
      }

      // Store tool schemas: toolName -> { description, inputSchema }.
      // Cap descriptions and prune oversized schemas before persistence so
      // pathological MCP metadata never bloats the tools payload (AC-6).
      const toolSchemas = buildSanitizedToolSchemas(tools, (r) => {
        if (r.descriptionTruncated) {
          toolCatalogCounters.increment("mcp_description_truncated_count");
        }
        if (r.schemaChanged) {
          toolCatalogCounters.increment("mcp_schema_pruned_count");
        }
      });
      metadata.toolSchemas = toolSchemas;
      server.metadata = JSON.stringify(metadata);

      // Initialize tool config if not exists
      let toolConfig: Record<
        string,
        { enabled?: boolean; customConfig?: Record<string, unknown> }
      > = {};
      if (server.toolConfig) {
        try {
          toolConfig = JSON.parse(server.toolConfig);
        } catch (e) {
          log.warn("Failed to parse existing toolConfig, initializing new");
        }
      }

      // Add new tools with default enabled state
      for (const tool of tools) {
        if (!toolConfig[tool.name]) {
          toolConfig[tool.name] = { enabled: true };
        }
      }

      server.toolConfig = JSON.stringify(toolConfig);
      await this.mcpToolModule.updateMCPTool(serverId, {
        tools: server.tools,
        metadata: server.metadata,
        toolConfig: server.toolConfig,
      });

      return tools;
    } finally {
      await session.close();
    }
  }

  /**
   * Enable/disable entire server
   */
  async toggleServerEnabled(id: number, enabled: boolean): Promise<void> {
    await this.mcpToolModule.toggleServerEnabled(id, enabled);
  }

  /**
   * Enable/disable specific tool
   */
  async toggleToolEnabled(
    serverId: number,
    toolName: string,
    enabled: boolean
  ): Promise<void> {
    const server = await this.mcpToolModule.getMCPToolById(serverId);

    if (!server) {
      throw new Error(`MCP server with id ${serverId} not found`);
    }

    let toolConfig: Record<
      string,
      { enabled?: boolean; customConfig?: Record<string, unknown> }
    > = {};
    if (server.toolConfig) {
      try {
        toolConfig = JSON.parse(server.toolConfig);
      } catch (e) {
        log.warn("Failed to parse toolConfig");
      }
    }

    if (!toolConfig[toolName]) {
      toolConfig[toolName] = {};
    }
    toolConfig[toolName].enabled = enabled;

    await this.mcpToolModule.updateMCPTool(serverId, {
      toolConfig: JSON.stringify(toolConfig),
    });
  }

  /**
   * Execute a tool call on MCP server.
   *
   * Race-protects the call with `MCP_CALL_TIMEOUT_MS` so a stalled server
   * cannot hang the AI tool loop forever. The timeout throws
   * `MCPTimeoutError` (telemetry-safe); any other error propagates as-is.
   * `client.disconnect()` always runs in the finally block.
   */
  async executeMCPTool(
    serverId: number,
    toolName: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const server = await this.mcpToolModule.getMCPToolById(serverId);

    if (!server) {
      throw new Error(`MCP server with id ${serverId} not found`);
    }

    if (!server.enabled) {
      throw new Error(`MCP server ${server.serverName} is disabled`);
    }

    this.assertToolEnabled(server, toolName);
    this.assertStdioTrusted(server);

    const client = await this.createClientForServer(server);
    const callTimeoutMs = MCP_CALL_TIMEOUT_MS;

    try {
      await client.connect();

      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new MCPTimeoutError(toolName, server.serverName, callTimeoutMs)
          );
        }, callTimeoutMs);
      });

      try {
        const result = await Promise.race([
          client.callTool(toolName, params),
          timeoutPromise,
        ]);
        return result;
      } finally {
        if (timer) clearTimeout(timer);
      }
      // All errors (including MCPTimeoutError) propagate unchanged.
      // MCPTimeoutError must NOT be wrapped — callers use instanceof for
      // telemetry-safe classification.
    } finally {
      await client.disconnect().catch(() => {
        /* best-effort disconnect */
      });
    }
  }

  /**
   * Managed-async execution (plugin PRD §11.8 / design §9.1, HOST-03/04/07).
   *
   * Unlike the foreground method above, the call is NOT raced against the
   * fixed 240 s ceiling. Every inner timeout derives from the single
   * authoritative deadline:
   *   - reject without spawning when the remaining budget is at or below the
   *     cleanup reserve;
   *   - SDK `timeout` and `maxTotalTimeout` both use the remaining budget;
   *   - `resetTimeoutOnProgress: false` — progress never extends lifetime;
   *   - the registry-owned signal propagates to the SDK request;
   *   - progress notifications flow to `options.onProgress`.
   *
   * Returns the COMPLETE content union (`callToolContent`) so the executor
   * can apply domain-envelope normalization (isError vs transport) instead
   * of the throwing `callTool` compatibility shape.
   */
  async executeMCPToolContent(
    serverId: number,
    toolName: string,
    params: Record<string, unknown>,
    options: PluginToolExecutionOptions
  ): Promise<MCPToolCallContent> {
    const server = await this.mcpToolModule.getMCPToolById(serverId);

    if (!server) {
      throw new Error(`MCP server with id ${serverId} not found`);
    }
    if (!server.enabled) {
      throw new Error(`MCP server ${server.serverName} is disabled`);
    }
    if (options.signal?.aborted) {
      throw new Error(`Tool ${toolName} was cancelled before execution`);
    }

    this.assertToolEnabled(server, toolName);
    this.assertStdioTrusted(server);

    // B07: the deadline is recomputed before EVERY awaited step — browser /
    // context setup, connect() and tools/call each take a FRESH remaining
    // budget, so a slow earlier step can never silently consume or extend
    // the whole plan.
    const remainingMsNow = (): number =>
      options.deadlinePerfMs !== undefined
        ? // H5: monotonic-clock budget when the caller anchored one.
          Math.max(0, options.deadlinePerfMs - performance.now())
        : options.deadlineEpochMs !== undefined
          ? Math.max(0, options.deadlineEpochMs - Date.now())
          : Number.POSITIVE_INFINITY;
    if (remainingMsNow() <= HOST_CLEANUP_RESERVE_MS) {
      throw new MCPTimeoutError(
        toolName,
        server.serverName,
        Math.max(0, remainingMsNow())
      );
    }

    // H1: the caller (job registry) owns the execution id so the context
    // file, staging directory, journal, and promotion share ONE id. Only a
    // caller with no id at all falls back to an untracked one.
    const executionId = options.executionId ?? randomUUID();
    const client = await this.createClientForServer(server, {
      executionId,
      deadlineEpochMs: options.deadlineEpochMs,
      authorizedRecovery: options.authorizedRecovery,
    });

    // H5: the plugin-partial gate — snapshots are validated against THIS
    // call's execution id, monotonic sequence, byte cap, and the live job,
    // then mapped onto the registry tool record and the renderer
    // tool_progress stream (phase included). Set BEFORE connect so the
    // notification route is bound in time.
    const jobRegistry = getDefaultToolJobRegistry();
    const gate = new PluginPartialGate(executionId, () =>
      jobRegistry.isJobActive(executionId)
    );
    // G02: partial updates are coalesced to one per second and abuse is
    // remembered so the transport-failure path reports the SAFE error.
    const partialLimiter = new ProgressRateLimiter();
    let partialAbuseSeen = false;
    client.setPluginPartialSink?.((raw) => {
      const outcome = gate.observe(raw);
      const mapping = outcome.mapping;
      if (outcome.accept && mapping !== undefined) {
        // Bounded counts only — full records never enter the registry.
        jobRegistry.updatePartial(executionId, {
          data: mapping,
          collectedCount: mapping.partialCount,
          expectedCount: mapping.expectedCount,
        });
        partialLimiter.schedule(() => {
          options.onProgress?.(mapping);
        });
      }
      if (outcome.terminateCall) {
        partialAbuseSeen = true;
      }
      return outcome;
    });
    // B07: connect() is bounded by the SAME remaining budget — a delayed
    // handshake or slow capability resolution cannot extend the plan.
    const connectBudgetMs = remainingMsNow();
    if (connectBudgetMs <= HOST_CLEANUP_RESERVE_MS) {
      throw new MCPTimeoutError(
        toolName,
        server.serverName,
        connectBudgetMs
      );
    }
    try {
      await this.raceDeadlineStep(
        () => client.connect(),
        connectBudgetMs,
        toolName,
        server.serverName
      );

      // B07: recompute AFTER connect, then SUBTRACT the cleanup reserve —
      // `tools/call` can never consume the five seconds the shutdown needs.
      const callBudgetMs = remainingMsNow() - HOST_CLEANUP_RESERVE_MS;
      if (callBudgetMs <= 0) {
        throw new MCPTimeoutError(
          toolName,
          server.serverName,
          remainingMsNow()
        );
      }

      let result: MCPToolCallContent | undefined;
      let callError: unknown = undefined;
      // G02: standard-MCP progress coalescing — at most 4 events/second,
      // trailing-latest preserved; redaction + clamping below.
      const progressLimiter = new ProgressRateLimiter();
      try {
        result = await this.raceDeadlineStep(
          () =>
            client.callToolContent(toolName, params, {
              timeoutMs: callBudgetMs,
              maxTotalTimeoutMs: callBudgetMs,
              signal: options.signal,
              resetTimeoutOnProgress: false,
              onprogress: options.onProgress
                ? (notification: {
                    readonly progress: number;
                    readonly total?: number;
                    readonly message?: string;
                  }): void => {
                    // Design §9.2: units are collected records, not
                    // elapsed-time percentage. `total` is omitted by
                    // servers that cannot know it (unknown stays null — a
                    // missing estimate is never zero).
                    const total =
                      notification.total !== undefined &&
                      Number.isFinite(notification.total) &&
                      notification.total > 0
                        ? notification.total
                        : null;
                    // G02: `progress > total` is normalized, not forwarded
                    // — the renderer never sees an impossible fraction.
                    const bounded = Math.max(
                      0,
                      Number.isFinite(notification.progress)
                        ? notification.progress
                        : 0
                    );
                    const clamped =
                      total !== null ? Math.min(bounded, total) : bounded;
                    const message =
                      typeof notification.message === "string" &&
                      notification.message.length > 0
                        ? redactProgressText(notification.message)
                        : total !== null
                          ? `Collected ${clamped} of ${total} records`
                          : `Collected ${clamped} records`;
                    progressLimiter.schedule(() => {
                      options.onProgress?.({
                        phase: "extracting",
                        message,
                        progress:
                          total !== null && total > 0
                            ? clamped / total
                            : null,
                        partialCount: clamped,
                        expectedCount: total,
                      });
                    });
                  }
                : undefined,
            }),
          callBudgetMs,
          toolName,
          server.serverName
        );
      } catch (e) {
        callError = e;
      } finally {
        // The call is over (or raced away): a pending trailing progress
        // update must not fire after settlement.
        progressLimiter.dispose();
        partialLimiter.dispose();
      }

      // G02 (abuse): when partial-abuse terminated the transport, the
      // surfaced error must be the SAFE classification, not the raw
      // transport failure.

      // B07: cleanup is awaited (bounded by the reserve) BEFORE classifying
      // the outcome. An unconfirmed shutdown is never reported as a definite
      // stop: the deadline error carries `cleanupPending`.
      let cleanupConfirmed = true;
      try {
        cleanupConfirmed = await Promise.race([
          client.disconnect(),
          new Promise<boolean>((resolve) => {
            setTimeout(() => resolve(false), HOST_CLEANUP_RESERVE_MS);
          }),
        ]);
      } catch {
        cleanupConfirmed = false;
      }
      if (callError !== undefined || result === undefined) {
        const failure =
          callError !== undefined
            ? callError
            : new Error(`MCP tool ${toolName} produced no result`);
        // G02 (abuse): the transport died because the plugin exceeded the
        // partial-snapshot abuse threshold — surface the telemetry-safe
        // abuse error instead of the raw transport failure.
        if (partialAbuseSeen && !(failure instanceof MCPTimeoutError)) {
          throw new MCPPartialAbuseError(toolName, server.serverName);
        }
        if (
          failure instanceof MCPTimeoutError &&
          !cleanupConfirmed
        ) {
          failure.cleanupPending = true;
        }
        throw failure;
      }
      return result;
    } finally {
      // The classify-with-cleanup flow above already awaited disconnect in
      // every path; this belt-and-suspenders call is a no-op then — except
      // when it is not (no-op early return path), so stay bounded here too:
      // a hung shutdown must never hang the caller.
      await Promise.race([
        client.disconnect().catch(() => undefined),
        new Promise<undefined>((resolve) => {
          setTimeout(() => resolve(undefined), HOST_CLEANUP_RESERVE_MS);
        }),
      ]);
    }
  }

  /**
   * B07: race one awaited MCP step (connect / tools/call) against the given
   * deadline budget. A slow step aborts with MCPTimeoutError instead of
   * extending the plan; a result that arrives in time resolves normally.
   */
  private async raceDeadlineStep<T>(
    op: () => Promise<T>,
    budgetMs: number,
    toolName: string,
    serverName: string
  ): Promise<T> {
    if (!Number.isFinite(budgetMs)) {
      return await op();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new MCPTimeoutError(toolName, serverName, budgetMs));
      }, budgetMs);
    });
    try {
      return await Promise.race([op(), timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Assert that an individual tool is not disabled in the server's toolConfig.
   * Throws if the tool is explicitly disabled. Silently skips the check when
   * toolConfig is missing or unparseable (backward compatibility).
   */
  private assertToolEnabled(server: MCPToolEntity, toolName: string): void {
    if (!server.toolConfig) return;
    let toolConfig: Record<string, { enabled?: boolean }>;
    try {
      toolConfig = JSON.parse(server.toolConfig);
    } catch {
      log.warn("Failed to parse toolConfig for tool check");
      return;
    }
    if (toolConfig[toolName]?.enabled === false) {
      throw new Error(`Tool ${toolName} is disabled`);
    }
  }

  /**
   * Test connectivity to MCP server
   */
  async testConnection(serverId: number): Promise<boolean> {
    const server = await this.mcpToolModule.getMCPToolById(serverId);

    if (!server) {
      throw new Error(`MCP server with id ${serverId} not found`);
    }

    this.assertStdioTrusted(server);

    try {
      const session = await this.openSession(server);
      await session.close();
      return true;
    } catch {
      return false;
    }
  }
}
