import { createHash } from "crypto";
import { SearchModule } from "@/modules/SearchModule";
import { log } from "@/modules/Logger";
import { turnHostTracker } from "@/service/untrustedContent/UntrustedUrlGuard";
import {
  evaluateFetchProvenance,
  checkRedirectProvenance,
} from "@/service/untrustedContent/UntrustedFetchGuard";
import {
  UntrustedWebReaderService,
} from "@/service/untrustedContent/UntrustedWebReaderService";
import {
  buildEnvelopeMeta,
  wrapUntrustedText,
} from "@/service/untrustedContent/UntrustedContentEnvelope";
import { captureViewerOnlyRaw } from "@/service/untrustedContent/ViewerOnlyCapture";
import { resolveContactsRouting } from "@/service/untrustedContent/DeterministicContactExtractor";
import { resolveReaderProgressText } from "@/service/untrustedContent/ReaderProgressText";
import { SystemSettingController } from "@/controller/SystemSettingController";
import { getSharedLightweightCompletionService } from "@/service/AIChatLightweightCompletionFactory";
import { WebsiteContentScrapeService } from "@/service/WebsiteContentScrapeService";
import { SearchTaskStatus } from "@/model/SearchTask.model";
import { TaskStatus } from "@/entityTypes/commonType";
import { ToolExecutionService } from "@/service/ToolExecutionService";
import { MCPToolService } from "@/service/MCPToolService";
import { normalizeMcpToolOutcome } from "@/service/McpResultNormalizer";
import { getPluginToolPolicyRegistry } from "@/service/PluginToolPolicyRegistry";
import { parseMcpToolName } from "@/service/pluginCompat/McpToolNaming";
import { MCPToolModule } from "@/modules/MCPToolModule";
import { EmailSearchTaskModule } from "@/modules/EmailSearchTaskModule";
import { EmailExtractionTypes } from "@/config/emailextraction";
import { WebsiteAnalysisService } from "@/service/WebsiteAnalysisService";
import { RateLimiter, RateLimitConfig } from "./RateLimiter";
import { AiChatApi, BatchKeywordGenerationRequestItem } from "@/api/aiChatApi";
import { extractContactFromUrls } from "@/main-process/communication/contactExtraction-ipc";
import {
  verifyContactInfoForAi,
  serializeContactVerificationResult,
} from "@/service/ContactVerificationAiTools";
import { ContactVerificationService } from "@/service/contact-verification/ContactVerificationService";
import { EXTRACT_CONTACT_VERIFY_NEXT_STEP } from "@/schemas/contactVerification";
import { DocumentService } from "@/service/DocumentService";
import { FileToolService } from "@/service/FileToolService";
import { getDefaultFilesystemContextService } from "@/service/ConversationFilesystemContextService";
import { FILE_TOOL_RATE_LIMITS } from "@/config/fileToolConfig";
import {
  GOOGLE_MAPS_DEFAULT_MAX_RESULTS,
  GOOGLE_MAPS_HARD_CAP,
} from "@/entityTypes/googleMapsTypes";
import {
  YANDEX_MAPS_DEFAULT_MAX_RESULTS,
  YANDEX_MAPS_HARD_CAP,
} from "@/entityTypes/yandexMapsTypes";
import { GoogleMapsModule } from "@/modules/GoogleMapsModule";
import { YandexMapsModule } from "@/modules/YandexMapsModule";
import path from "path";
import { FileOperationTracker } from "@/service/FileOperationTracker";
import type { FileOperationRecord } from "@/entityTypes/fileOperationTypes";
import type { ModuleExecutionContext } from "@/entityTypes/skillTypes";
import {
  shortErrorStack,
  splitTelemetryMessage,
} from "@/service/ShortErrorStack";

/**
 * Format nested Standard verification as compact preview lines for the
 * extract_contact_info summary. Statuses are a preview; the model must still
 * call verify_contact_info before presenting or exporting.
 */
function formatContactVerificationPreview(
  verification: Record<string, unknown> | undefined
): string {
  if (!verification) {
    return "";
  }
  const groups = verification.contacts;
  if (!Array.isArray(groups) || groups.length === 0) {
    return "";
  }
  const lines: string[] = [];
  for (const group of groups) {
    if (!group || typeof group !== "object") {
      continue;
    }
    const rec = group as Record<string, unknown>;
    const emails = Array.isArray(rec.emails) ? rec.emails : [];
    const phones = Array.isArray(rec.phones) ? rec.phones : [];
    for (const item of emails) {
      const line = formatVerifiedValueLine("Email", item);
      if (line) {
        lines.push(line);
      }
    }
    for (const item of phones) {
      const line = formatVerifiedValueLine("Phone", item);
      if (line) {
        lines.push(line);
      }
    }
  }
  if (lines.length === 0) {
    return "";
  }
  return `   Verification preview:\n${lines.join("\n")}\n`;
}

function formatVerifiedValueLine(kind: string, item: unknown): string | null {
  if (!item || typeof item !== "object") {
    return null;
  }
  const rec = item as Record<string, unknown>;
  const original = typeof rec.original === "string" ? rec.original : "";
  const status = typeof rec.status === "string" ? rec.status : "";
  if (!original) {
    return null;
  }
  return status
    ? `   ${kind} ${original}: ${status}`
    : `   ${kind} ${original}`;
}

/** Human-readable label for SearchTaskStatus numeric values (1–4). */
function searchTaskStatusLabel(status: SearchTaskStatus | null): string {
  switch (status) {
    case SearchTaskStatus.Processing:
      return "Processing";
    case SearchTaskStatus.Complete:
      return "Complete";
    case SearchTaskStatus.Error:
      return "Error";
    case SearchTaskStatus.NotStart:
      return "NotStart";
    default:
      return "unknown";
  }
}

/**
 * Rate limiting configuration for tool execution
 */
const RATE_LIMIT_CONFIG = {
  websiteAnalysis: {
    maxPerMinute: 10,
    maxConcurrent: 3,
    cooldownMs: 1000,
  },
  emailExtraction: {
    maxPerMinute: 20,
    maxConcurrent: 5,
    cooldownMs: 500,
  },
  contactExtraction: {
    maxPerMinute: 10,
    maxConcurrent: 2,
    cooldownMs: 1000,
  },
  contactVerification: {
    maxPerMinute: 20,
    maxConcurrent: 5,
    cooldownMs: 500,
  },
  fileRead: FILE_TOOL_RATE_LIMITS.fileRead,
  fileSearch: FILE_TOOL_RATE_LIMITS.fileSearch,
  fileWrite: FILE_TOOL_RATE_LIMITS.fileWrite,
  mapsBusiness: {
    maxPerMinute: 10,
    maxConcurrent: 2,
    cooldownMs: 2000,
  },
  default: {
    maxPerMinute: 30,
    maxConcurrent: 5,
    cooldownMs: 200,
  },
} as const;

/**
 * Rate limiter instances for different tool types
 */
class RateLimiterManager {
  private static limiters = new Map<string, RateLimiter>();

  static getLimiter(toolName: string): RateLimiter {
    if (!this.limiters.has(toolName)) {
      const config = this.getRateLimitConfig(toolName);
      this.limiters.set(toolName, new RateLimiter(config));
    }
    return this.limiters.get(toolName)!;
  }

  private static getRateLimitConfig(toolName: string): RateLimitConfig {
    if (
      toolName.includes("website") ||
      toolName.includes("analyze") ||
      toolName === "read_url_content"
    ) {
      return RATE_LIMIT_CONFIG.websiteAnalysis;
    } else if (toolName === "extract_contact_info") {
      return RATE_LIMIT_CONFIG.contactExtraction;
    } else if (toolName === "verify_contact_info") {
      return RATE_LIMIT_CONFIG.contactVerification;
    } else if (toolName.includes("email") || toolName.includes("extract")) {
      return RATE_LIMIT_CONFIG.emailExtraction;
    } else if (toolName === "file_read") {
      return RATE_LIMIT_CONFIG.fileRead;
    } else if (toolName === "glob_files" || toolName === "grep_files") {
      return RATE_LIMIT_CONFIG.fileSearch;
    } else if (toolName === "file_write" || toolName === "file_edit") {
      return RATE_LIMIT_CONFIG.fileWrite;
    } else if (toolName === "search_maps_businesses") {
      return RATE_LIMIT_CONFIG.mapsBusiness;
    } else {
      return RATE_LIMIT_CONFIG.default;
    }
  }

  static getStatus(toolName: string) {
    return this.getLimiter(toolName).getStatus();
  }
}

/**
 * Partial snapshot collected by a tool that supports partial results.
 * Stored in the registry so the timeout branch can return whatever data
 * the tool managed to collect before the deadline.
 */
export interface PartialSnapshot {
  collectedCount: number;
  expectedCount: number;
  data: Record<string, unknown>;
}

/**
 * U12: process-shared quarantined reader so its 10-minute scrape/extraction
 * caches actually span tool calls (a fresh instance per call made the
 * caches useless). Mirrors getSharedLightweightCompletionService.
 */
let sharedUntrustedWebReader: UntrustedWebReaderService | null = null;
function getSharedUntrustedWebReader(): UntrustedWebReaderService {
  sharedUntrustedWebReader ??= new UntrustedWebReaderService({
    complete: (completionInput) =>
      getSharedLightweightCompletionService().complete(completionInput),
  });
  return sharedUntrustedWebReader;
}

/**
 * Execute tools called by the AI
 */
export class ToolExecutor {
  // -------------------------------------------------------------------------
  // Partial-snapshot API — used by executeToolWithTimeout to return partial
  // data when a supporting tool hits the timeout ceiling.
  // -------------------------------------------------------------------------

  private static partialSnapshots = new Map<string, PartialSnapshot>();

  /**
   * Register (or replace) the partial snapshot for a given tool call.
   * Worker modules call this continuously as they scrape.
   */
  static updatePartialSnapshot(
    toolCallId: string,
    snapshot: PartialSnapshot
  ): void {
    ToolExecutor.partialSnapshots.set(toolCallId, snapshot);
  }

  /**
   * Retrieve the current partial snapshot for a tool call.
   * Returns null when no snapshot has been registered.
   */
  static async requestPartialSnapshot(
    toolCallId: string
  ): Promise<PartialSnapshot | null> {
    return Promise.resolve(
      ToolExecutor.partialSnapshots.get(toolCallId) ?? null
    );
  }

  /**
   * Remove the partial snapshot entry. Called in the finally block of
   * executeToolWithTimeout so the map does not leak.
   */
  static unregisterPartialSnapshot(toolCallId: string): void {
    ToolExecutor.partialSnapshots.delete(toolCallId);
  }

  // -------------------------------------------------------------------------
  // Error-result helper — trims stacks and splits telemetry-safe messages
  // so that caught errors don't bloat the tool_result context window or
  // leak internal file paths to the model.
  // -------------------------------------------------------------------------

  /**
   * Build a failure `Record<string, unknown>` from a caught error.
   *
   * - `error` is the user-facing message (original, unmodified).
   * - `telemetryMessage` has absolute file paths stripped, safe for logging.
   * - `stack` is the trimmed stack (message + up to 5 frames), or undefined.
   *
   * Callers that need extra fields (e.g. `timedOut`, `cancelled`) can spread
   * the returned object and add their own keys.
   */
  private static toErrorResult(
    err: unknown,
    fallbackMessage: string
  ): Record<string, unknown> {
    const e = err instanceof Error ? err : new Error(String(err));
    const { message, telemetryMessage } = splitTelemetryMessage(e);
    const stack = shortErrorStack(e) ?? undefined;
    return {
      success: false,
      error: message || fallbackMessage,
      telemetryMessage,
      ...(stack !== undefined && { stack }),
    };
  }

  /**
   * Execute a tool by name with rate limiting
   *
   * @param toolName Name of the tool to execute
   * @param toolParams Tool input parameters
   * @param conversationId Conversation ID for context
   * @param context Optional module execution context for progress emission
   *        and partial-snapshot registration. Forwarded only to long-running
   *        browser-tool modules (maps, contact extraction, website analysis).
   */
  static async execute(
    toolName: string,
    toolParams: Record<string, unknown>,
    conversationId: string,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    // Early-abort fast path: if the cancellation signal was already fired
    // before we even started, return immediately without acquiring the rate
    // limiter or doing any work.
    if (context?.signal?.aborted) {
      return {
        success: false,
        error: "Tool call was cancelled before execution",
        cancelled: true,
      };
    }

    const rateLimiter = RateLimiterManager.getLimiter(toolName);

    try {
      // Acquire rate limit slot
      await rateLimiter.acquire();

      // Check rate limit status before execution
      const status = rateLimiter.getStatus();
      log.info(`Executing tool '${toolName}' - Rate limit status:`, status);

      return await this.executeInternal(
        toolName,
        toolParams,
        conversationId,
        context
      );
    } finally {
      // Always release the rate limit slot
      rateLimiter.release();
    }
  }

  /**
   * Internal execution method without rate limiting
   */
  private static async executeInternal(
    toolName: string,
    toolParams: Record<string, unknown>,
    conversationId: string,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    // Check if this is an MCP tool (format: mcp_<serverId>_<toolName>)
    if (toolName.startsWith("mcp_")) {
      return await this.executeMCPTool(toolName, toolParams, context);
    }

    switch (toolName) {
      case "scrape_urls_from_google":
      case "scrape_urls_from_bing":
      case "scrape_urls_from_yandex":
      case "scrape_urls_from_baidu":
      case "scrape_urls_from_search_engine":
        return await this.executeSearchEngineTool(
          toolName,
          toolParams,
          context
        );

      case "extract_emails_from_urls":
        return await this.executeEmailExtraction(toolParams);

      case "analyze_website":
        return await this.executeWebsiteSingleAnalysis(toolParams, conversationId);

      case "analyze_website_batch":
        return await this.executeWebsiteBatchAnalysis(toolParams, conversationId);

      case "analyze_websites":
        return await this.executeWebsiteDirectAnalysis(toolParams, conversationId);

      case "read_url_content":
        return await this.executeReadUrlContent(toolParams, conversationId, context);

      case "generate_keywords":
        return await this.executeGenerateKeywords(toolParams);

      case "extract_contact_info":
        return await this.executeContactExtraction(toolParams, context);

      case "verify_contact_info":
        return await this.executeContactVerification(toolParams, context);

      case "search_maps_businesses":
        return await this.executeMapsSearch(toolParams, context);

      case "read_attachment_content":
        return await this.executeReadAttachmentContent(
          toolParams,
          conversationId
        );

      case "file_read":
      case "file_write":
      case "file_edit":
      case "glob_files":
      case "grep_files":
        return await this.executeFileTool(toolName, toolParams, conversationId);

      default:
        return {
          success: false,
          error: `Unknown tool: ${toolName}`,
        };
    }
  }

  /**
   * Execute MCP tool
   * Tool name formats:
   *   Legacy:  mcp_<serverId>_<toolName>
   *   Plugin:  mcp__<plugin>__<server>__<toolName>
   *
   * Managed-async plugin calls (context carrying a deadline/signal, HOST-03)
   * route through `executeMCPToolContent` + `normalizeMcpToolOutcome` so the
   * plugin's own `success` semantics survive into `ToolExecutionResult`
   * instead of being nested inside an outer `{success: true, result}` wrap
   * (PRD §14.2/§21.7). Foreground calls keep the legacy behavior untouched.
   */
  private static async executeMCPTool(
    toolName: string,
    toolParams: Record<string, unknown>,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    try {
      const mcpService = new MCPToolService();

      if (toolName.startsWith("mcp__")) {
        // Plugin format: mcp__<plugin>__<server>__<toolName>
        const parsed = parseMcpToolName(toolName);
        if (!parsed.ok) {
          return { success: false, error: parsed.error };
        }
        if (parsed.kind !== "plugin") {
          return {
            success: false,
            error: `Expected plugin format MCP tool name: ${toolName}`,
          };
        }

        const module = new MCPToolModule();
        // The scoped server name includes the <plugin>__ prefix.
        const scopedName = `${parsed.pluginName}__${parsed.unscopedServerName}`;
        const server = await module.findPluginMcpByScopedName(
          parsed.pluginName,
          scopedName
        );

        if (!server) {
          return {
            success: false,
            error: `MCP server "${parsed.unscopedServerName}" not found for plugin "${parsed.pluginName}"`,
          };
        }

        const isManagedAsync =
          context?.deadlineEpochMs !== undefined || context?.signal !== undefined;
        // B02: normalization is selected by the REGISTERED result contract,
        // not by any signal/deadline. Only plugin tools with an active
        // registered policy take the versioned domain-envelope path; a
        // deadline on an unregistered tool keeps legacy semantics.
        const contractRegistered =
          getPluginToolPolicyRegistry().resolveByToolName(toolName) !== null;
        if (isManagedAsync && contractRegistered) {
          const outcome = await mcpService.executeMCPToolContent(
            server.id,
            parsed.toolName,
            toolParams,
            {
              deadlineEpochMs: context?.deadlineEpochMs,
              deadlinePerfMs: context?.deadlinePerfMs,
              // H1: one execution id for context, staging, journal, promotion;
              // ledger-authorized recovery rides the host context file, never
              // model arguments.
              executionId: context?.executionId,
              authorizedRecovery: context?.authorizedRecovery,
              signal: context?.signal,
              onProgress: context?.emitProgress
                ? (progress) => {
                    context.emitProgress?.({
                      phase: progress.phase,
                      message: progress.message,
                      progress: progress.progress,
                      partialCount: progress.partialCount,
                      expectedCount: progress.expectedCount,
                    });
                  }
                : undefined,
            }
          );
          const normalized = normalizeMcpToolOutcome(outcome);
          // The normalized success verdict is authoritative; a contradictory
          // nested flag cannot override it (design §10.4).
          return { ...normalized.payload, success: normalized.success };
        }

        const result = await mcpService.executeMCPTool(
          server.id,
          parsed.toolName,
          toolParams
        );
        return { success: true, result };
      }

      // Legacy format: mcp_<serverId>_<toolName>
      const parts = toolName.split("_");
      if (parts.length < 3 || parts[0] !== "mcp") {
        return {
          success: false,
          error: `Invalid MCP tool name format: ${toolName}`,
        };
      }

      const serverId = parseInt(parts[1], 10);
      const actualToolName = parts.slice(2).join("_"); // Handle tool names with underscores

      if (isNaN(serverId)) {
        return {
          success: false,
          error: `Invalid server ID in tool name: ${toolName}`,
        };
      }

      const result = await mcpService.executeMCPTool(
        serverId,
        actualToolName,
        toolParams
      );

      return {
        success: true,
        result,
      };
    } catch (error) {
      log.error("MCP tool execution error:", error);
      return ToolExecutor.toErrorResult(
        error,
        "Unknown error executing MCP tool"
      );
    }
  }

  /**
   * Resolve display engine name for SearchModule (Google, Bing, Yandex, Baidu).
   */
  private static resolveSearchScrapeEngineName(
    toolName: string,
    toolParams: Record<string, unknown>
  ): string {
    const legacyByTool: Record<string, string> = {
      scrape_urls_from_google: "Google",
      scrape_urls_from_bing: "Bing",
      scrape_urls_from_yandex: "Yandex",
      scrape_urls_from_baidu: "Baidu",
    };
    const fromLegacy = legacyByTool[toolName];
    if (fromLegacy !== undefined) {
      return fromLegacy;
    }
    if (toolName === "scrape_urls_from_search_engine") {
      const raw = toolParams.search_engine;
      if (typeof raw !== "string" || !raw.trim()) {
        throw new Error(
          "search_engine is required (google | bing | yandex | baidu)"
        );
      }
      const key = raw.trim().toLowerCase();
      const byParam: Record<string, string> = {
        google: "Google",
        bing: "Bing",
        yandex: "Yandex",
        baidu: "Baidu",
      };
      const resolved = byParam[key];
      if (!resolved) {
        throw new Error(
          `Invalid search_engine "${raw}". Use one of: google, bing, yandex, baidu`
        );
      }
      return resolved;
    }
    throw new Error(`Unexpected search scrape tool: ${toolName}`);
  }

  /**
   * Execute search engine tool (Google, Bing, Yandex, Baidu)
   *
   * Emits a partial snapshot into ToolExecutor.partialSnapshots every
   * ~5s while polling so that, when the outer executeToolWithTimeout
   * races this call against the network timeout ceiling (90s), the
   * loop's partial-result recovery branch can still return whatever
   * the worker has scraped so far instead of a hard `timedOut: true`
   * error. Also forwards progress events for UI visibility.
   */
  private static async executeSearchEngineTool(
    toolName: string,
    toolParams: Record<string, unknown>,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    const searchModule = new SearchModule();
    const query = typeof toolParams.query === "string" ? toolParams.query : "";
    const numResults =
      typeof toolParams.num_results === "number" ? toolParams.num_results : 10;
    const showBrowser =
      typeof toolParams.show_browser === "boolean"
        ? toolParams.show_browser
        : false;

    if (!query) {
      throw new Error("parameter of Query is required");
    }

    const engineName = this.resolveSearchScrapeEngineName(toolName, toolParams);

    // Calculate num_pages based on num_results (assuming ~10 results per page)
    const numPages = Math.ceil(numResults / 10);

    // Resolve optional account selector. When the caller (e.g. the
    // scrape_urls_from_search_engine skill) has already validated an account,
    // forward it so SearchModule uses that specific account instead of falling
    // back to a random one. Coerce robustly — LLMs sometimes send numbers as
    // strings. Invalid/non-positive values are dropped (treated as "no account").
    const rawAccount = toolParams.account;
    const accountNum =
      typeof rawAccount === "number"
        ? rawAccount
        : typeof rawAccount === "string" && rawAccount.trim() !== ""
        ? Number(rawAccount)
        : NaN;
    const accounts =
      Number.isFinite(accountNum) && accountNum > 0 ? [accountNum] : undefined;

    // Execute search (notShowBrowser: true when show_browser is false, i.e. headless by default)
    const taskId = await searchModule.searchByKeywordAndEngine(
      [query],
      engineName,
      {
        num_pages: numPages,
        concurrency: 1,
        notShowBrowser: !showBrowser,
        ...(accounts ? { accounts } : {}),
      }
    );

    // Poll task status until complete or error (max 10 minutes).
    //
    // Every `partialSnapshotInterval` iterations we also query whatever
    // results the worker has produced so far and register them via
    // ToolExecutor.updatePartialSnapshot. The outer timeout race reads
    // this snapshot if the network ceiling fires before the worker
    // finishes, letting the model reason over partial SERP data instead
    // of getting an opaque timedOut error.
    let taskStatus: SearchTaskStatus | null = null;
    const maxWaitTime = 600000; // 10 minutes
    const pollInterval = 1000; // 1 second
    const partialSnapshotInterval = 5; // every ~5s
    // Do not abort the instant status flips to Error — Chrome/Puppeteer
    // stderr used to mark Error while the worker kept scraping and later
    // exited 0 → Complete. Give that race time to resolve.
    const errorGraceMs = 120000; // 2 minutes
    const startTime = Date.now();
    let pollIter = 0;
    let errorObservedAt: number | null = null;

    while (Date.now() - startTime < maxWaitTime) {
      taskStatus = await searchModule.getTaskStatus(taskId);
      if (taskStatus === null) {
        throw new Error(`Task ${taskId} not found`);
      }
      if (taskStatus === SearchTaskStatus.Complete) {
        break;
      }
      if (taskStatus === SearchTaskStatus.Error) {
        if (errorObservedAt === null) {
          errorObservedAt = Date.now();
          console.warn(
            `[ToolExecutor] Search task ${taskId} reported Error; ` +
              `waiting up to ${errorGraceMs}ms for Complete/results before failing`
          );
        } else if (Date.now() - errorObservedAt >= errorGraceMs) {
          break;
        }
      } else {
        errorObservedAt = null;
      }
      if (
        context?.toolCallId &&
        pollIter > 0 &&
        pollIter % partialSnapshotInterval === 0
      ) {
        await this.registerSearchPartialSnapshot(
          taskId,
          query,
          engineName,
          numResults,
          context
        );
      }
      pollIter += 1;
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    // Get search results even when status is not Complete. On Windows,
    // Chrome/Puppeteer stderr used to flip the task to Error while the
    // scraper still saved URLs — recover those results for the model.
    const results = await searchModule.listSearchResult(taskId, 1, numResults);

    if (taskStatus !== SearchTaskStatus.Complete) {
      if (results.length > 0) {
        console.warn(
          `[ToolExecutor] Search task ${taskId} ended with status=${taskStatus} ` +
            `(${searchTaskStatusLabel(taskStatus)}) but ${
              results.length
            } result(s) ` +
            `were saved; returning them as success. query=${JSON.stringify(
              query
            )} engine=${engineName}`
        );
      } else {
        console.error(
          `[ToolExecutor] Search task ${taskId} failed with status=${taskStatus} ` +
            `(${searchTaskStatusLabel(
              taskStatus
            )}), no results. query=${JSON.stringify(query)} ` +
            `engine=${engineName} pollMs=${Date.now() - startTime}`
        );
        throw new Error(
          `Search task ${taskId} did not complete successfully. Status: ${taskStatus} ` +
            `(${searchTaskStatusLabel(taskStatus)})`
        );
      }
    }

    // Extract clean results using service
    const cleanResults = ToolExecutionService.extractCleanResults(results);

    // Format results for LLM consumption (readable list format)
    const formattedResults =
      ToolExecutionService.formatSearchResultsForLLM(cleanResults);

    // Create comprehensive tool result
    return {
      success: true,
      taskId: taskId,
      query: query,
      engine: engineName,
      totalResults: results.length,
      // Formatted summary for LLM
      summary: formattedResults,
      // Clean structured data (no HTML blobs or messy metadata)
      results: cleanResults,
    };
  }

  /**
   * Query whatever the search worker has produced so far and register it
   * as the partial snapshot for the given toolCallId. Called periodically
   * from the executeSearchEngineTool poll loop so the outer timeout race
   * can return partial SERP data on timeout.
   *
   * Failures are swallowed deliberately: partial-snapshot emission is a
   * best-effort UX affordance, not a correctness path. If the worker
   * hasn't populated any rows yet, or the DB query hiccups, we'd rather
   * skip this snapshot than crash the real scrape.
   */
  private static async registerSearchPartialSnapshot(
    taskId: number,
    query: string,
    engineName: string,
    numResults: number,
    context: ModuleExecutionContext
  ): Promise<void> {
    try {
      const searchModule = new SearchModule();
      const partial = await searchModule.listSearchResult(
        taskId,
        1,
        numResults
      );
      if (!partial || partial.length === 0) {
        return;
      }
      const cleanPartial = ToolExecutionService.extractCleanResults(partial);
      if (cleanPartial.length === 0) {
        return;
      }
      ToolExecutor.updatePartialSnapshot(context.toolCallId, {
        collectedCount: cleanPartial.length,
        expectedCount: numResults,
        data: {
          success: true,
          partial: true,
          taskId,
          query,
          engine: engineName,
          collectedCount: cleanPartial.length,
          expectedCount: numResults,
          totalResults: cleanPartial.length,
          summary: ToolExecutionService.formatSearchResultsForLLM(cleanPartial),
          results: cleanPartial,
          message: `Collected ${cleanPartial.length} of ${numResults} results before the timeout ceiling fired.`,
        },
      });
      context.emitProgress?.({
        phase: "extracting",
        message: `Scraping ${engineName} — ${cleanPartial.length} of ${numResults} results collected`,
        progress: Math.min(1, cleanPartial.length / Math.max(1, numResults)),
        partialCount: cleanPartial.length,
        expectedCount: numResults,
      });
    } catch (err) {
      log.warn(
        `[ToolExecutor] partial snapshot for search task ${taskId} failed:`,
        err
      );
    }
  }



  /**
   * Execute email extraction from URLs
   */
  private static async executeEmailExtraction(
    toolParams: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const emailSearchTaskModule = new EmailSearchTaskModule();

    // Extract URLs from parameters
    let urls: string[] = [];

    if (toolParams.urls && Array.isArray(toolParams.urls)) {
      urls = toolParams.urls.filter(
        (url): url is string => typeof url === "string" && url.trim().length > 0
      );
    } else if (toolParams.content && typeof toolParams.content === "string") {
      // For content-based extraction, we would need a different approach
      // For now, we'll return an error suggesting to use URLs
      return {
        success: false,
        error:
          "Content-based email extraction is not yet supported. Please provide URLs instead.",
      };
    }

    if (urls.length === 0) {
      throw new Error(
        "URLs parameter is required and must be a non-empty array of strings"
      );
    }

    // Extract optional configuration parameters.
    // No time limit by default for extract_emails_from_urls - extraction can take a long time.
    const concurrency =
      typeof toolParams.concurrency === "number" ? toolParams.concurrency : 1;
    const processTimeout =
      typeof toolParams.process_timeout === "number"
        ? toolParams.process_timeout
        : 120; // 120 minutes default (no effective limit for tool use)
    const maxPageNumber =
      typeof toolParams.max_page_number === "number"
        ? toolParams.max_page_number
        : 10;
    const notShowBrowser =
      typeof toolParams.not_show_browser === "boolean"
        ? toolParams.not_show_browser
        : true;

    // Create and execute the email extraction task
    const taskId = await emailSearchTaskModule.createAndExecuteTask(urls, {
      type: EmailExtractionTypes.ManualInputUrl,
      concurrency: concurrency,
      processTimeout: processTimeout,
      maxPageNumber: maxPageNumber,
      notShowBrowser: notShowBrowser,
    });

    // Poll task status until complete or error. No time limit - extraction can take a long time.
    let taskStatus: TaskStatus | null = null;
    const pollInterval = 2000; // 2 seconds
    let isPolling = true;

    while (isPolling) {
      const taskDetail = await emailSearchTaskModule.getTaskDetail(taskId);
      if (!taskDetail) {
        throw new Error(`Email extraction task ${taskId} not found`);
      }
      taskStatus = taskDetail.status;

      if (
        taskStatus === TaskStatus.Complete ||
        taskStatus === TaskStatus.Error
      ) {
        isPolling = false;
      } else {
        await new Promise((resolve) => setTimeout(resolve, pollInterval));
      }
    }

    // Check if task completed successfully
    if (taskStatus !== TaskStatus.Complete) {
      const taskDetail = await emailSearchTaskModule.getTaskDetail(taskId);
      const errorMsg =
        taskDetail?.status === TaskStatus.Error
          ? `Email extraction task ${taskId} failed`
          : `Email extraction task ${taskId} did not complete successfully. Status: ${taskStatus}`;
      throw new Error(errorMsg);
    }

    // Get extraction results
    const resultCount = await emailSearchTaskModule.getTaskResultCount(taskId);
    const results = await emailSearchTaskModule.getTaskResult(
      taskId,
      0,
      resultCount
    );

    // Format results for LLM consumption
    const extractedEmails: string[] = [];
    const urlEmailMap: Record<string, string[]> = {};

    for (const result of results) {
      if (result.emails && result.emails.length > 0) {
        extractedEmails.push(...result.emails);
        urlEmailMap[result.url] = result.emails;
      }
    }

    // Remove duplicates
    const uniqueEmails = Array.from(new Set(extractedEmails));

    // Create formatted summary for LLM
    const formattedSummary =
      uniqueEmails.length > 0
        ? `Email Extraction Results:\n\n` +
          `Total unique emails found: ${uniqueEmails.length}\n` +
          `Total URLs processed: ${results.length}\n\n` +
          `Emails by URL:\n${results
            .map(
              (r, idx) =>
                `${idx + 1}. ${r.url}${
                  r.pageTitle ? ` (${r.pageTitle})` : ""
                }\n   Emails: ${
                  r.emails.length > 0 ? r.emails.join(", ") : "None found"
                }`
            )
            .join("\n\n")}\n\n` +
          `All unique emails:\n${uniqueEmails
            .map((email, idx) => `${idx + 1}. ${email}`)
            .join("\n")}`
        : `Email Extraction Results:\n\nNo emails found in ${results.length} processed URL(s).`;

    // Create comprehensive tool result
    return {
      success: true,
      taskId: taskId,
      urlsProcessed: results.length,
      totalUrls: urls.length,
      totalEmailsFound: extractedEmails.length,
      uniqueEmailsFound: uniqueEmails.length,
      // Formatted summary for LLM
      summary: formattedSummary,
      // Clean structured data
      emails: uniqueEmails,
      results: results.map((r) => ({
        url: r.url,
        pageTitle: r.pageTitle,
        emails: r.emails,
        recordTime: r.recordTime,
      })),
      urlEmailMap: urlEmailMap,
    };
  }

  /**
   * Execute single-website analysis for business relevance (no database save).
   */
  private static async executeWebsiteSingleAnalysis(
    toolParams: Record<string, unknown>,
    conversationId?: string
  ): Promise<Record<string, unknown>> {
    const url = typeof toolParams.url === "string" ? toolParams.url.trim() : "";
    const clientBusiness =
      typeof toolParams.client_business === "string"
        ? toolParams.client_business.trim()
        : "";
    const temperature =
      typeof toolParams.temperature === "number"
        ? Math.max(0, Math.min(1, toolParams.temperature))
        : 0.7;

    if (!url) {
      throw new Error(
        "url parameter is required and must be a non-empty string"
      );
    }
    try {
      new URL(url);
    } catch {
      return {
        success: false,
        error: `Invalid URL: ${url}`,
      };
    }
    if (!clientBusiness) {
      throw new Error(
        "client_business parameter is required and must be a non-empty string"
      );
    }

    const results = await WebsiteAnalysisService.analyzeWebsitesDirectly(
      [url],
      clientBusiness,
      temperature,
      conversationId
    );
    const r = results[0];
    if (!r) {
      return {
        success: false,
        error: "No analysis result returned",
      };
    }

    const summary = r.success
      ? `Website Analysis (Business Relevance):\n\nURL: ${r.url}\nIndustry: ${
          r.industry ?? "N/A"
        }\nMatch Score: ${r.match_score?.toFixed(2) ?? "N/A"}\nReasoning: ${
          r.reasoning ?? "N/A"
        }`
      : `Website Analysis Failed:\n\nURL: ${r.url}\nError: ${
          r.error ?? "Unknown error"
        }`;

    return {
      success: r.success,
      url: r.url,
      industry: r.industry,
      match_score: r.match_score,
      reasoning: r.reasoning,
      error: r.error,
      summary,
    };
  }

  /**
   * Execute website batch analysis
   */
  private static async executeWebsiteBatchAnalysis(
    toolParams: Record<string, unknown>,
    conversationId?: string
  ): Promise<Record<string, unknown>> {
    // Extract and validate parameters
    const resultIds = Array.isArray(toolParams.result_ids)
      ? toolParams.result_ids.filter(
          (id): id is number => typeof id === "number" && id > 0
        )
      : [];

    const clientBusiness =
      typeof toolParams.client_business === "string"
        ? toolParams.client_business.trim()
        : "";

    const temperature =
      typeof toolParams.temperature === "number"
        ? Math.max(0, Math.min(1, toolParams.temperature))
        : 0.7;

    if (resultIds.length === 0) {
      throw new Error(
        "result_ids parameter is required and must be a non-empty array of numbers"
      );
    }

    if (!clientBusiness) {
      throw new Error(
        "client_business parameter is required and must be a non-empty string"
      );
    }

    // Start batch analysis
    const batchInfo = await WebsiteAnalysisService.startBatchAnalysis({
      resultIds,
      clientBusiness,
      temperature,
    });

    // Wait for completion (max 10 minutes)
    const results = await WebsiteAnalysisService.waitForBatchCompletion(
      batchInfo.batchId,
      resultIds, // Pass result IDs for status checking
      600000, // 10 minutes
      2000 // 2 seconds polling interval
    );

    // Format results for LLM consumption
    const successful = results.filter((r) => r.success);
    const failed = results.filter((r) => !r.success);

    const formattedSummary =
      results.length > 0
        ? `Website Batch Analysis Results:\n\n` +
          `Total analyzed: ${results.length}\n` +
          `Successful: ${successful.length}\n` +
          `Failed: ${failed.length}\n\n` +
          (successful.length > 0
            ? `Successful Analyses:\n${successful
                .map(
                  (r, idx) =>
                    `${idx + 1}. Result ID ${r.resultId}\n   Industry: ${
                      r.industry || "N/A"
                    }\n   Match Score: ${
                      r.match_score?.toFixed(2) || "N/A"
                    }\n   Reasoning: ${r.reasoning || "N/A"}`
                )
                .join("\n\n")}\n\n`
            : "") +
          (failed.length > 0
            ? `Failed Analyses:\n${failed
                .map(
                  (r, idx) =>
                    `${idx + 1}. Result ID ${r.resultId}: ${
                      r.error || "Unknown error"
                    }`
                )
                .join("\n\n")}`
            : "")
        : "No results to analyze.";

    // Create comprehensive tool result
    return {
      success: true,
      batchId: batchInfo.batchId,
      totalAnalyzed: results.length,
      successful: successful.length,
      failed: failed.length,
      // Formatted summary for LLM
      summary: formattedSummary,
      // Clean structured data
      results: results.map((r) => ({
        resultId: r.resultId,
        success: r.success,
        industry: r.industry,
        match_score: r.match_score,
        reasoning: r.reasoning,
        error: r.error,
      })),
    };
  }

  /**
   * Execute website direct analysis (no database save)
   */
  private static async executeWebsiteDirectAnalysis(
    toolParams: Record<string, unknown>,
    conversationId?: string
  ): Promise<Record<string, unknown>> {
    // Extract and validate parameters
    const urls = Array.isArray(toolParams.urls)
      ? toolParams.urls.filter(
          (url): url is string =>
            typeof url === "string" && url.trim().length > 0
        )
      : [];

    const clientBusiness =
      typeof toolParams.client_business === "string"
        ? toolParams.client_business.trim()
        : "";

    const temperature =
      typeof toolParams.temperature === "number"
        ? Math.max(0, Math.min(1, toolParams.temperature))
        : 0.7;

    if (urls.length === 0) {
      throw new Error(
        "urls parameter is required and must be a non-empty array of strings"
      );
    }

    if (!clientBusiness) {
      throw new Error(
        "client_business parameter is required and must be a non-empty string"
      );
    }

    // Analyze websites directly (no database save)
    const results = await WebsiteAnalysisService.analyzeWebsitesDirectly(
      urls,
      clientBusiness,
      temperature,
      conversationId
    );

    // Format results for LLM consumption
    const successful = results.filter((r) => r.success);
    const failed = results.filter((r) => !r.success);

    const formattedSummary =
      results.length > 0
        ? `Website Analysis Results (Not Saved to Database):\n\n` +
          `Total analyzed: ${results.length}\n` +
          `Successful: ${successful.length}\n` +
          `Failed: ${failed.length}\n\n` +
          (successful.length > 0
            ? `Successful Analyses:\n${successful
                .map(
                  (r, idx) =>
                    `${idx + 1}. ${r.url}\n   Industry: ${
                      r.industry || "N/A"
                    }\n   Match Score: ${
                      r.match_score?.toFixed(2) || "N/A"
                    }\n   Reasoning: ${r.reasoning || "N/A"}`
                )
                .join("\n\n")}\n\n`
            : "") +
          (failed.length > 0
            ? `Failed Analyses:\n${failed
                .map(
                  (r, idx) =>
                    `${idx + 1}. ${r.url}: ${r.error || "Unknown error"}`
                )
                .join("\n\n")}`
            : "")
        : "No URLs to analyze.";

    // Create comprehensive tool result
    return {
      success: true,
      totalAnalyzed: results.length,
      successful: successful.length,
      failed: failed.length,
      // Formatted summary for LLM
      summary: formattedSummary,
      // Clean structured data
      results: results.map((r) => ({
        url: r.url,
        success: r.success,
        industry: r.industry,
        match_score: r.match_score,
        reasoning: r.reasoning,
        error: r.error,
      })),
    };
  }

  /**
   * Execute read_url_content: fetch page by URL and return markdown.
   * §11.1: after conversation taint, URLs must be grounded and must not
   * smuggle data through long/high-entropy/base64 query strings.
   */
  private static async executeReadUrlContent(
    toolParams: Record<string, unknown>,
    conversationId?: string,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    const url = typeof toolParams.url === "string" ? toolParams.url.trim() : "";
    if (!url) {
      throw new Error(
        "url parameter is required and must be a non-empty string"
      );
    }
    try {
      new URL(url);
    } catch {
      return {
        success: false,
        error: `Invalid URL: ${url}`,
      };
    }

    if (conversationId) {
      // U08: shared pre-fetch decision (fail-closed when the ledger is
      // unreadable). Website analysis uses the same helper.
      const decision = await evaluateFetchProvenance({
        url,
        conversationId,
        toolName: "read_url_content",
        toolCallId: context?.toolCallId,
      });
      if (!decision.ok) {
        log.info(
          `[untrusted-url-guard] ${JSON.stringify({
            event: "untrusted_url_guard_blocked",
            conversationIdHash: createHash("sha256")
              .update(conversationId)
              .digest("hex")
              .slice(0, 12),
            targetHost: new URL(url).hostname,
            reason: decision.reason,
            ledgerUnavailable: decision.ledgerUnavailable === true,
          })}`
        );
        return {
          success: false,
          error: "url_not_grounded_after_taint",
          message: decision.message,
        };
      }
    }

    let maxLength: number | undefined;
    if (typeof toolParams.max_length === "number") {
      const clamped = Math.max(1000, Math.min(200_000, toolParams.max_length));
      maxLength = clamped;
    }

    // §7.1: mode dispatch. Default is the quarantined extract path (UCS-01).
    const mode =
      toolParams.mode === "raw" || toolParams.mode === "contacts"
        ? (toolParams.mode as "raw" | "contacts")
        : "extract";

    if (mode !== "raw") {
      return await ToolExecutor.executeReadUrlContentQuarantined({
        url,
        mode,
        toolParams,
        conversationId,
        context,
      });
    }

    try {
      const { content, truncated, links, finalUrl } =
        await WebsiteAnalysisService.getPageContentAsMarkdown(url, {
          ...(maxLength !== undefined ? { maxLength } : {}),
          ...(conversationId ? { conversationId } : {}),
        });

      // §7.1 raw mode: hygiene-processed markdown inside the untrusted
      // envelope; the executeTool seam records HIGH taint from this result.
      let origin = "";
      try {
        origin = new URL(url).hostname;
      } catch {
        origin = "external";
      }
      const { wrapped } = wrapUntrustedText("web_page", origin, content);
      const envelope = buildEnvelopeMeta({
        sourceKind: "web_page",
        sourceOrigin: origin,
        taintLevel: "high",
      });
      // U13: raw mode also captures a viewer-only handle so "View page
      // content" works uniformly across modes. Capture never fails the
      // tool; availability is reported from the actual outcome.
      let viewerOutputId: string | null = null;
      if (conversationId) {
        try {
          const captured = await captureViewerOnlyRaw({
            conversationId,
            text: content,
            toolName: "read_url_content",
            toolCallId: context?.toolCallId ?? "read_url_content",
            turnId: context?.toolCallId,
          });
          viewerOutputId = captured?.outputId ?? null;
        } catch {
          viewerOutputId = null;
        }
      }
      return {
        success: true,
        content: wrapped,
        url,
        envelope,
        taint_level: "high",
        raw_available: viewerOutputId != null,
        ...(viewerOutputId ? { viewer_output_id: viewerOutputId } : {}),
        // U08: sanitized page anchors + the landing URL seed the allowlist.
        discovered_urls: Array.from(
          new Set([url, finalUrl, ...links])
        ).slice(0, 50),
        ...(truncated && { truncated: true }),
      };
    } catch (error) {
      return ToolExecutor.toErrorResult(error, "Failed to read URL content");
    }
  }

  /**
   * §7.3: quarantined extract/contacts path. The page markdown goes ONLY to
   * the tool-less small-model reader; the model receives the structured,
   * grounded extraction (or the deterministic contact result). Raw page
   * markdown is captured viewer-only for the UI "View page content" button.
   */
  private static async executeReadUrlContentQuarantined(input: {
    url: string;
    mode: "extract" | "contacts";
    toolParams: Record<string, unknown>;
    conversationId?: string;
    context?: ModuleExecutionContext;
  }): Promise<Record<string, unknown>> {
    const context = input.context;
    // U17: progress is emitted ONCE per phase (reader owns the emits; the
    // executor only localizes by phase). Locale resolves once per call.
    let progressLocale = "en";
    try {
      const settings = new SystemSettingController();
      await settings.ensureConnection();
      progressLocale = await settings.getLanguagePreference();
    } catch {
      // Fall back to English progress labels.
    }
    const emit = (phase: "fetching" | "extracting", _message?: string): void => {
      try {
        context?.emitProgress?.({
          phase,
          message: resolveReaderProgressText(progressLocale, phase),
          progress: null,
        });
      } catch {
        // progress must never fail the tool
      }
    };

    let origin = "";
    try {
      origin = new URL(input.url).hostname;
    } catch {
      origin = "external";
    }

    let sanitizedLinks: string[] = [];
    let landingUrl = input.url;
    const scrapeProvider = async () => {
      const page = await new WebsiteContentScrapeService().scrapePage(
        input.url
      );
      // U08 redirect policy: a cross-site redirect must not launder an
      // ungrounded destination past the pre-fetch provenance check.
      const redirect = await checkRedirectProvenance({
        requestedUrl: input.url,
        finalUrl: page.finalUrl,
        conversationId: input.conversationId,
        toolName: "read_url_content",
        toolCallId: context?.toolCallId,
      });
      if (!redirect.ok) {
        throw new Error(
          redirect.message ?? "URL redirected to an unverified destination."
        );
      }
      sanitizedLinks = [...page.links];
      landingUrl = page.finalUrl;
      if (input.conversationId) {
        try {
          turnHostTracker.recordFetch(input.conversationId, origin);
          const landingHost = new URL(page.finalUrl).hostname;
          if (landingHost !== origin) {
            turnHostTracker.recordFetch(input.conversationId, landingHost);
          }
        } catch {
          // tracker bookkeeping never fails the tool
        }
      }
      return {
        markdown: page.markdown,
        title: page.title,
        links: [...page.links],
        finalUrl: page.finalUrl,
        hiddenElementsRemoved: page.hiddenElementsRemoved,
      };
    };

    /** U08: sanitized page anchors + requested/landing URLs seed the allowlist. */
    const discoveredUrls = (): string[] =>
      Array.from(new Set([input.url, landingUrl, ...sanitizedLinks])).slice(
        0,
        50
      );

    const captureViewerOnly = input.conversationId
      ? (text: string) =>
          captureViewerOnlyRaw({
            conversationId: input.conversationId!,
            text,
            toolName: "read_url_content",
            toolCallId: context?.toolCallId ?? "read_url_content",
            turnId: context?.toolCallId,
          }).then((r) => r?.outputId ?? null)
      : undefined;

    // §7.1 purpose resolution (shared by both quarantined branches):
    // legacy omitted purpose defaults instead of throwing, with a safe
    // telemetry counter so the default can be tightened later.
    const rawPurpose =
      typeof input.toolParams.purpose === "string"
        ? input.toolParams.purpose.trim()
        : "";
    const purposeDefaulted = rawPurpose.length === 0;
    const purpose = purposeDefaulted
      ? "Summarize the main factual subject, products or services, key details, and contact information on this page."
      : rawPurpose;
    if (purposeDefaulted && input.mode === "extract") {
      log.info(
        `[untrusted-telemetry] ${JSON.stringify({
          event: "read_url_content_purpose_defaulted",
        })}`
      );
    }

    // U11: explicit contacts mode AND extract mode with a contact-only
    // purpose (§7.1 regex) both take the deterministic no-model path.
    if (resolveContactsRouting(input.mode, purpose) === "contacts") {
      // §7.1 backward-compat: contact-intent purposes route deterministically.
      const reader = getSharedUntrustedWebReader();
      const outcome = await reader.extractContacts({
        url: input.url,
        scrapeProvider,
        conversationId: input.conversationId,
        captureViewerOnly,
        onProgress: (event) => emit(event.phase, event.message),
      });
      if (!outcome.success) {
        return {
          success: false,
          error: outcome.error,
          error_detail: outcome.error_detail,
          url: input.url,
          // U13: propagate the reader's actual capture outcome.
          raw_available: outcome.raw_available === true,
          ...(outcome.viewer_output_id
            ? { viewer_output_id: outcome.viewer_output_id }
            : {}),
        };
      }
      return {
        success: true,
        url: input.url,
        contacts: outcome.contacts,
        envelope: buildEnvelopeMeta({
          sourceKind: "web_contacts",
          sourceOrigin: origin,
          taintLevel: "low",
        }),
        taint_level: "low",
        discovered_urls: discoveredUrls(),
        ...(outcome.viewer_output_id
          ? { viewer_output_id: outcome.viewer_output_id }
          : {}),
      };
    }

    // Extract mode (default). `purpose` resolved above (§7.1 defaulting).

    const reader = getSharedUntrustedWebReader();
    const outcome = await reader.extract({
      url: input.url,
      purpose,
      mode: "extract",
      scrapeProvider,
      // U12: forward the parent turn's model as the normal-fallback route.
      normalModel: context?.model,
      conversationId: input.conversationId,
      signal: context?.signal,
      captureViewerOnly,
      onProgress: (event) => emit(event.phase, event.message),
    });

    if (!outcome.success) {
      return {
        success: false,
        error: outcome.error,
        error_detail: outcome.error_detail,
        url: input.url,
        // U13: propagate the reader's actual capture outcome.
        raw_available: outcome.raw_available === true,
        discovered_urls: discoveredUrls(),
        ...(outcome.viewer_output_id
          ? { viewer_output_id: outcome.viewer_output_id }
          : {}),
      };
    }
    return {
      success: true,
      url: input.url,
      extraction: outcome.extraction,
      envelope: buildEnvelopeMeta({
        sourceKind: "web_extract",
        sourceOrigin: origin,
        taintLevel: outcome.taintLevel,
        injectionDetected: outcome.extraction.injection_detected,
        injectionCategory: outcome.extraction.injection_category,
      }),
      taint_level: outcome.taintLevel,
      stats: outcome.stats,
      chunks_sent: outcome.chunksSent,
      repair_attempted: outcome.repairAttempted,
      discovered_urls: discoveredUrls(),
      ...(outcome.viewer_output_id
        ? { viewer_output_id: outcome.viewer_output_id }
        : {}),
    };
  }

  /**
   * Execute generate_keywords: generate related keywords from seed keywords via AI API.
   */
  private static async executeGenerateKeywords(
    toolParams: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const rawSeeds = toolParams.seed_keywords;
    const seedKeywords: string[] = Array.isArray(rawSeeds)
      ? rawSeeds
          .filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0
          )
          .map((s) => s.trim())
      : [];

    if (seedKeywords.length === 0) {
      return {
        success: false,
        error:
          "seed_keywords is required and must be a non-empty array of strings",
      };
    }

    const numKeywords =
      typeof toolParams.num_keywords === "number"
        ? Math.max(1, Math.min(100, Math.round(toolParams.num_keywords)))
        : 15;
    const keywordType =
      typeof toolParams.keyword_type === "string"
        ? toolParams.keyword_type.trim() || "seo"
        : "seo";

    const batchRequests: BatchKeywordGenerationRequestItem[] = seedKeywords.map(
      (seed) => ({
        seed_keywords: [seed],
        config: {
          num_keywords: numKeywords,
          keyword_type: keywordType,
        },
      })
    );

    try {
      const api = new AiChatApi();
      const apiResponse = await api.batchGenerateKeywords(batchRequests);

      if (!apiResponse.status || !apiResponse.data) {
        return {
          success: false,
          error: apiResponse.msg ?? "Failed to generate keywords",
        };
      }

      const keywordItems = apiResponse.data.keywords ?? [];
      const keywords: string[] = Array.from(
        new Set(keywordItems.map((item) => item.keyword))
      );

      return {
        success: true,
        seed_keywords: seedKeywords,
        keywords,
        total_keywords: keywords.length,
        summary: `Generated ${keywords.length} keywords from ${
          seedKeywords.length
        } seed(s): ${seedKeywords.join(", ")}`,
      };
    } catch (error) {
      return ToolExecutor.toErrorResult(error, "Failed to generate keywords");
    }
  }

  /**
   * Execute verify_contact_info: validate/normalize email + phone contacts via
   * the shared AI tool boundary. Delegates to the same `verifyContactInfoForAi`
   * the SkillRegistry uses (design §14.4 — one shared function so behavior
   * cannot diverge). The AI gate runs inside the shared function.
   */
  private static async executeContactVerification(
    toolParams: Record<string, unknown>,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    const result = await verifyContactInfoForAi(toolParams, context);
    if (result.success && result.result) {
      return result.result;
    }
    return {
      success: false,
      error: result.error ?? "Contact verification failed",
    };
  }

  /**
   * Execute extract_contact_info: extract contact info (emails, phones, address, social links) from URLs.
   */
  private static async executeContactExtraction(
    toolParams: Record<string, unknown>,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    const urls = Array.isArray(toolParams.urls)
      ? toolParams.urls.filter(
          (url): url is string =>
            typeof url === "string" && url.trim().length > 0
        )
      : [];

    if (urls.length === 0) {
      throw new Error(
        "urls parameter is required and must be a non-empty array of strings"
      );
    }

    const outcome = await extractContactFromUrls(urls, context);
    const results = outcome.results;
    const expectedTotal = outcome.expectedTotal;
    const successful = results.filter((r) => r.success);
    const failed = results.filter((r) => !r.success);

    // Compose Standard verification for every successful URL result that
    // contains emails or phones BEFORE returning to the model (PRD FR-13,
    // design §8.5/§15.4). Nested verification is a preview; the model must
    // still call verify_contact_info on the compiled list before presenting
    // or exporting (see EXTRACT_CONTACT_VERIFY_NEXT_STEP).
    const formattedResults = await Promise.all(
      results.map(async (r) => {
        const emails = r.data?.emails;
        const phones = r.data?.phones;
        const hasContacts =
          r.success &&
          ((emails && emails.length > 0) || (phones && phones.length > 0));
        const verification = hasContacts
          ? await ToolExecutor.verifyExtractionContacts(r.url, emails, phones)
          : undefined;
        return {
          url: r.url,
          success: r.success,
          emails,
          phones,
          address: r.data?.address,
          socialLinks: r.data?.socialLinks,
          verification,
          error: r.error,
        };
      })
    );

    const anyContacts = formattedResults.some(
      (r) =>
        r.success &&
        ((r.emails && r.emails.length > 0) || (r.phones && r.phones.length > 0))
    );

    const formattedSummary =
      results.length > 0
        ? `Contact Extraction Results:\n\n` +
          `Total URLs: ${expectedTotal}\n` +
          `Processed: ${results.length}\n` +
          `Successful: ${successful.length}\n` +
          `Failed: ${failed.length}\n\n` +
          (successful.length > 0
            ? `Extracted:\n${formattedResults
                .filter((r) => r.success)
                .map((r, idx) => {
                  const preview = formatContactVerificationPreview(
                    r.verification
                  );
                  return (
                    `${idx + 1}. ${r.url}\n` +
                    (r.emails?.length
                      ? `   Emails: ${r.emails.join(", ")}\n`
                      : "") +
                    (r.phones?.length
                      ? `   Phones: ${r.phones.join(", ")}\n`
                      : "") +
                    (r.address ? `   Address: ${r.address}\n` : "") +
                    (r.socialLinks?.length
                      ? `   Social: ${r.socialLinks.join(", ")}\n`
                      : "") +
                    preview
                  );
                })
                .join("\n")}\n\n`
            : "") +
          (failed.length > 0
            ? `Failed:\n${failed
                .map(
                  (r, idx) =>
                    `${idx + 1}. ${r.url}: ${r.error || "Unknown error"}`
                )
                .join("\n")}`
            : "")
        : "No URLs to process.";

    // When the 5-minute ceiling fired mid-batch, surface the partial result
    // (success: true with partial: true) rather than an opaque timeout error.
    // The summary spells out how many URLs were skipped so the model can
    // decide whether to retry the remainder.
    const partialNote = outcome.timedOut
      ? `\n\nNOTE: The extraction timeout was reached after processing ${results.length} of ${expectedTotal} requested URL(s). ` +
        `${
          expectedTotal - results.length
        } URL(s) were not processed; retry extract_contact_info for the remaining URLs if needed.`
      : "";

    const verifyNextStep = anyContacts
      ? `\n\n${EXTRACT_CONTACT_VERIFY_NEXT_STEP}`
      : "";

    return {
      success: true,
      ...(outcome.timedOut && { partial: true, timedOut: true }),
      totalUrls: expectedTotal,
      processedUrls: results.length,
      successful: successful.length,
      failed: failed.length,
      summary: formattedSummary + partialNote + verifyNextStep,
      ...(anyContacts
        ? {
            verification_required: true,
            verification_tool: "verify_contact_info",
          }
        : { verification_required: false }),
      results: formattedResults,
    };
  }

  /**
   * Run the shared verifier on a single URL's extracted emails/phones and
   * return the snake_case verification block (design §15.4 compatibility
   * fallback). Never throws — on unexpected failure, synthesize `unknown`
   * results and mark partial (§15.2). Does NOT use the legacy page-level
   * `address` as strong country evidence (national phones stay ambiguous
   * without per-block evidence).
   */
  private static async verifyExtractionContacts(
    url: string,
    emails: readonly string[] | undefined,
    phones: readonly string[] | undefined
  ): Promise<Record<string, unknown>> {
    const service = new ContactVerificationService();
    try {
      const internal = await service.verify({
        contacts: [
          {
            sourceUrl: url,
            emails: emails ?? [],
            phones: phones ?? [],
            // Intentionally no countryEvidence here — the worker is not
            // capturing per-block evidence in this release, so national
            // phones correctly classify as ambiguous_region (the safe
            // default per design §15.4).
          },
        ],
      });
      return serializeContactVerificationResult(internal);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Synthesize unknown/partial-ambiguous results without raw contacts.
      return ToolExecutor.synthesizePartialVerification(
        message,
        emails,
        phones
      );
    }
  }

  /**
   * Build a partial verification block when the verifier threw unexpectedly
   * (design §15.2). Every email becomes `unknown`, every phone becomes
   * `ambiguous_region`; `partial: true`; the extraction stays `success: true`.
   * The limitation message carries no raw contact values or stack paths.
   */
  private static synthesizePartialVerification(
    _message: string,
    emails: readonly string[] | undefined,
    phones: readonly string[] | undefined
  ): Record<string, unknown> {
    const emailResults = (emails ?? []).map(() => ({
      original: "",
      status: "unknown",
      checks: {
        syntax_valid: false,
        placeholder: false,
        disposable_domain: false,
        suspicious_local_part: false,
        role_based: false,
        domain_resolves: null,
        mail_routing: "not_checked",
      },
      reasons: ["Standard verification could not complete for this contact"],
      checked_at: new Date(0).toISOString(),
      rules_version: "unknown",
    }));
    const phoneResults = (phones ?? []).map(() => ({
      original: "",
      status: "ambiguous_region",
      reasons: ["Standard verification could not complete for this contact"],
      checked_at: new Date(0).toISOString(),
      rules_version: "unknown",
    }));
    return {
      success: true,
      verification_depth: "standard",
      verification_performed: true,
      partial: true,
      limitations: [
        "Standard verification could not complete; contacts were marked uncertain. Mailbox existence and phone line activity were not checked.",
      ],
      summary: {
        input_emails: emails?.length ?? 0,
        input_phones: phones?.length ?? 0,
        unique_emails: emails?.length ?? 0,
        unique_phones: phones?.length ?? 0,
        likely_valid: 0,
        needs_review: (phones?.length ?? 0) + (emails?.length ?? 0),
        invalid: 0,
        unknown: emails?.length ?? 0,
      },
      contacts: [
        { source_url: undefined, emails: emailResults, phones: phoneResults },
      ],
      data_versions: {
        rules: "unknown",
        disposable_domains: "unknown",
        phone_metadata: "unknown",
      },
    };
  }

  /**
   * Execute Google Maps business search using GoogleMapsModule.
   */
  /**
   * Execute Maps business search — dispatches to Google or Yandex based on platform param.
   */
  private static async executeMapsSearch(
    toolParams: Record<string, unknown>,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    const platform =
      typeof toolParams.platform === "string" ? toolParams.platform : "google";

    const query = typeof toolParams.query === "string" ? toolParams.query : "";
    const location =
      typeof toolParams.location === "string" ? toolParams.location : "";

    if (!query.trim()) {
      return {
        success: false,
        error: "query is required and must not be blank",
      };
    }

    if (!location.trim()) {
      return {
        success: false,
        error: "location is required and must not be blank",
      };
    }

    if (platform === "yandex") {
      return this.executeYandexMapsSearch(toolParams, context);
    }
    return this.executeGoogleMapsSearch(toolParams, context);
  }

  private static async executeGoogleMapsSearch(
    toolParams: Record<string, unknown>,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    const query = typeof toolParams.query === "string" ? toolParams.query : "";
    const location =
      typeof toolParams.location === "string" ? toolParams.location : "";
    const maxResults =
      typeof toolParams.max_results === "number"
        ? toolParams.max_results
        : GOOGLE_MAPS_DEFAULT_MAX_RESULTS;

    const clampedMaxResults = Math.min(
      Math.max(1, maxResults),
      GOOGLE_MAPS_HARD_CAP
    );

    try {
      const module = new GoogleMapsModule();
      const result = await module.executeSearch(
        {
          query: query.trim(),
          location: location.trim(),
          max_results: clampedMaxResults,
          include_website:
            typeof toolParams.include_website === "boolean"
              ? toolParams.include_website
              : true,
          include_reviews:
            typeof toolParams.include_reviews === "boolean"
              ? toolParams.include_reviews
              : false,
          show_browser:
            typeof toolParams.show_browser === "boolean"
              ? toolParams.show_browser
              : false,
        },
        undefined, // cookies
        undefined, // proxies
        undefined, // externalRequestId
        context
      );

      return result as unknown as Record<string, unknown>;
    } catch (error) {
      return ToolExecutor.toErrorResult(
        error,
        "Unknown error executing Google Maps search"
      );
    }
  }

  /**
   * Execute Yandex Maps business search.
   * Dispatches to YandexMapsModule which spawns a child process worker
   * for Puppeteer-based Yandex Maps scraping.
   */
  private static async executeYandexMapsSearch(
    toolParams: Record<string, unknown>,
    context?: ModuleExecutionContext
  ): Promise<Record<string, unknown>> {
    const query = typeof toolParams.query === "string" ? toolParams.query : "";
    const location =
      typeof toolParams.location === "string" ? toolParams.location : "";
    const maxResults =
      typeof toolParams.max_results === "number"
        ? toolParams.max_results
        : YANDEX_MAPS_DEFAULT_MAX_RESULTS;

    const clampedMaxResults = Math.min(
      Math.max(1, maxResults),
      YANDEX_MAPS_HARD_CAP
    );

    try {
      const module = new YandexMapsModule();
      const result = await module.executeSearch(
        {
          query: query.trim(),
          location: location.trim(),
          max_results: clampedMaxResults,
          include_website:
            typeof toolParams.include_website === "boolean"
              ? toolParams.include_website
              : true,
          include_reviews:
            typeof toolParams.include_reviews === "boolean"
              ? toolParams.include_reviews
              : false,
          show_browser:
            typeof toolParams.show_browser === "boolean"
              ? toolParams.show_browser
              : false,
          language:
            typeof toolParams.language === "string"
              ? toolParams.language
              : undefined,
          region:
            typeof toolParams.region === "string"
              ? toolParams.region
              : undefined,
        },
        { context }
      );

      return result as unknown as Record<string, unknown>;
    } catch (error) {
      return ToolExecutor.toErrorResult(
        error,
        "Unknown error executing Yandex Maps search"
      );
    }
  }

  /**
   * Execute read_attachment_content: read staged markdown content by attachment_ref.
   */
  private static async executeReadAttachmentContent(
    toolParams: Record<string, unknown>,
    conversationId: string
  ): Promise<Record<string, unknown>> {
    const attachmentRef =
      typeof toolParams.attachment_ref === "string"
        ? toolParams.attachment_ref.trim()
        : "";

    if (!attachmentRef) {
      return {
        success: false,
        error:
          "attachment_ref parameter is required and must be a non-empty string",
      };
    }

    // Staged attachment ids are timestamp-uuid (letters, digits, hyphens).
    // Reject other shapes here so a bad ref does not throw a stack into the
    // model transcript. `out_` ids are saved tool results, not attachments.
    if (!/^[a-zA-Z0-9-]+$/.test(attachmentRef)) {
      const savedOutput = attachmentRef.startsWith("out_");
      return {
        success: false,
        error: savedOutput
          ? "attachment_ref is a saved tool-result id (out_...), not a chat attachment. Call tool_result_read with output_id set to that value."
          : "Invalid attachment reference. Use the attachment_ref from the Attached files block (letters, digits, and hyphens only).",
      };
    }

    const maxLength =
      typeof toolParams.max_length === "number"
        ? Math.max(1000, Math.min(300000, Math.round(toolParams.max_length)))
        : 120000;

    try {
      const documentService = new DocumentService();
      const staged = await documentService.readStagedAttachment(
        conversationId,
        attachmentRef
      );
      const isTruncated = staged.markdown.length > maxLength;
      const content = isTruncated
        ? staged.markdown.slice(0, maxLength)
        : staged.markdown;

      return {
        success: true,
        fileName: staged.fileName,
        content,
        truncated: isTruncated,
      };
    } catch (error) {
      return ToolExecutor.toErrorResult(
        error,
        "Failed to read attachment content"
      );
    }
  }

  /**
   * Per-workspace FileToolService cache, keyed by canonical workspace root
   * path. Each approved workspace gets its own strict-mode service instance,
   * resolved through the shared ConversationFilesystemContextService so file
   * and shell tools can never observe different roots.
   */
  private static fileToolServices: Map<string, FileToolService> = new Map();

  /**
   * Returns a FileToolService scoped to the given canonical workspace root.
   */
  private static getFileToolService(workspaceRoot: string): FileToolService {
    const key = workspaceRoot;
    let service = ToolExecutor.fileToolServices.get(key);
    if (!service) {
      service = new FileToolService({
        workspace: {
          // id is metadata-only; synthesize a stable value from the root.
          id: "resolved:" + key,
          rootPath: key,
        },
      });
      ToolExecutor.fileToolServices.set(key, service);
    }
    return service;
  }

  private static async executeFileTool(
    toolName: string,
    toolParams: Record<string, unknown>,
    conversationId: string
  ): Promise<Record<string, unknown>> {
    // Resolve the SAME shared conversation filesystem scope the shell tool
    // uses (natural-language-skill-installation design §6.2, PRD §15).
    // Missing/unresolvable workspace fails closed — the home directory is
    // never a silent substitute root.
    const resolution = await getDefaultFilesystemContextService().resolve(
      conversationId
    );
    if (!resolution.ok) {
      log.warn(
        `executeFileTool: refusing ${toolName} for conversation ${conversationId}: ` +
          `${resolution.code}`
      );
      return {
        success: false,
        error: resolution.message,
        error_code: resolution.code,
      };
    }
    const workspaceRoot = resolution.context.canonicalWorkspaceRoot;

    const service = ToolExecutor.getFileToolService(workspaceRoot);

    try {
      const result = await service.execute(toolName, toolParams);

      // EXEC-05: Only emit records for mutation tools
      if (toolName === "file_write" || toolName === "file_edit") {
        const rawPath =
          (result.path as string) ?? (toolParams.path as string) ?? "";
        const ws = service.getActiveWorkspace();
        const filePath = path.isAbsolute(rawPath)
          ? rawPath
          : ws?.rootPath
          ? path.resolve(ws.rootPath, rawPath)
          : path.resolve(rawPath);
        const record: Omit<FileOperationRecord, "id" | "timestamp"> = {
          type:
            toolName === "file_write"
              ? result.mode === "created"
                ? "create"
                : "overwrite"
              : "edit",
          filePath,
          success: true,
          conversationId,
          skillName: toolName,
          ...(toolName === "file_edit" && {
            linesChanged: result.replacements as number,
            diff: (
              result as unknown as import("@/entityTypes/fileToolTypes").FileEditResult
            ).diff,
          }),
          ...(toolName === "file_write" && {
            sizeBytes: result.bytesWritten as number,
          }),
          // Workspace metadata — only present in strict mode.
          ...(ws && {
            workspaceId: ws.id,
            workspaceRoot: ws.rootPath,
            relativePath: filePath.startsWith(ws.rootPath)
              ? filePath.slice(ws.rootPath.length).replace(/^[/\\]+/, "")
              : filePath,
          }),
        };
        FileOperationTracker.emit(record);
      }

      return result;
    } catch (error: unknown) {
      // EXEC-04: Emit failure record for mutation tools
      if (toolName === "file_write" || toolName === "file_edit") {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        const rawPath = (toolParams.path as string) ?? "";
        const ws = service.getActiveWorkspace();
        const filePath = path.isAbsolute(rawPath)
          ? rawPath
          : ws?.rootPath
          ? path.resolve(ws.rootPath, rawPath)
          : path.resolve(rawPath);
        FileOperationTracker.emit({
          // Note: On failure we can't know if file_write intended "create" vs "overwrite".
          // Defaulting to "overwrite" is reasonable since the file likely exists already.
          type: toolName === "file_write" ? "overwrite" : "edit",
          filePath,
          success: false,
          conversationId,
          skillName: toolName,
          error: errorMessage,
          // Workspace metadata — only present in strict mode.
          ...(ws && {
            workspaceId: ws.id,
            workspaceRoot: ws.rootPath,
            relativePath: filePath.startsWith(ws.rootPath)
              ? filePath.slice(ws.rootPath.length).replace(/^[/\\]+/, "")
              : filePath,
          }),
        });
      }
      // EXEC-06: Re-throw -- tracking must not swallow errors
      throw error;
    }
  }
}
