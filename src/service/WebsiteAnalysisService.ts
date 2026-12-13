import { WebsiteAnalysisQueue } from "@/modules/WebsiteAnalysisQueue";
import { log } from "@/modules/Logger";
import { SearchResultModule } from "@/modules/SearchResultModule";
import { AiChatApi, WebsiteAnalysisRequest } from "@/api/aiChatApi";
import { v4 as uuidv4 } from "uuid";
import { UrlGuard } from "@/service/UrlGuard";
import { WebsiteContentScrapeService } from "@/service/WebsiteContentScrapeService";
import { evaluateFetchProvenance, checkRedirectProvenance } from "@/service/untrustedContent/UntrustedFetchGuard";
import { turnHostTracker } from "@/service/untrustedContent/UntrustedUrlGuard";

/**
 * Configuration constants for website analysis
 */
const ANALYSIS_CONFIG = {
  // Timeouts
  SCRAPING_TIMEOUT: 600000, // 10 minutes
  BATCH_COMPLETION_TIMEOUT: 600000, // 10 minutes
  POLL_INTERVAL: 2000, // 2 seconds

  // Limits
  MAX_BATCH_SIZE: 100,
  MAX_URL_LENGTH: 2048,
  READ_URL_DEFAULT_MAX_LENGTH: 80_000,

  // Default values
  DEFAULT_TEMPERATURE: 0.7,
} as const;

interface AnalysisJob {
  id: string;
  resultId: number;
  url: string;
  clientBusiness: string;
  temperature?: number;
}

interface QueueProgress {
  completed: number;
  total: number;
  current?: string;
}

interface BatchAnalysisOptions {
  resultIds: number[];
  clientBusiness: string;
  temperature?: number;
  onProgress?: (progress: QueueProgress) => void;
}

interface BatchAnalysisResult {
  batchId: string;
  total: number;
  validItems: number;
}

/**
 * Service for batch website analysis
 * Handles the core logic that can be used by both IPC handlers and tool executors
 */
export class WebsiteAnalysisService {
  /**
   * Start batch website analysis
   * @param options Analysis options including result IDs, client business, and optional callbacks
   * @returns Batch ID and analysis information
   */
  static async startBatchAnalysis(
    options: BatchAnalysisOptions
  ): Promise<BatchAnalysisResult> {
    const { resultIds, clientBusiness, temperature, onProgress } = options;

    // Validate input
    if (!resultIds || !Array.isArray(resultIds) || resultIds.length === 0) {
      throw new Error("Missing or empty resultIds array");
    }

    if (!clientBusiness || clientBusiness.trim().length === 0) {
      throw new Error("Missing required field: clientBusiness");
    }

    // Get search results by IDs
    const searchResultModule = new SearchResultModule();
    const searchResults = await searchResultModule.getSearchResultsByIds(
      resultIds
    );

    if (searchResults.length === 0) {
      throw new Error("No search results found for the provided IDs");
    }

    // Validate URLs and create jobs
    const validItems: Array<{ resultId: number; url: string }> = [];
    for (const result of searchResults) {
      if (!result.id || !result.link) {
        continue;
      }
      try {
        new URL(result.link);
        validItems.push({
          resultId: result.id,
          url: result.link,
        });
      } catch {
        // Invalid URL, skip
        continue;
      }
    }

    if (validItems.length === 0) {
      throw new Error("No valid URLs found in search results");
    }

    // Create jobs for queue
    const jobs: AnalysisJob[] = validItems.map((item) => ({
      id: uuidv4(),
      resultId: item.resultId,
      url: item.url,
      clientBusiness: clientBusiness,
      temperature: temperature ?? 0.7,
    }));

    // Get queue instance
    const queue = WebsiteAnalysisQueue.getInstance();

    // Generate batch ID
    const batchId = `batch-${uuidv4()}`;

    // Set status to 'analyzing' for all items when batch starts
    const resultIdsToUpdate = validItems.map((item) => item.resultId);
    try {
      await searchResultModule.updateAiAnalysisStatusBatch(
        resultIdsToUpdate,
        "analyzing"
      );
    } catch (error) {
      log.error("Failed to update status to analyzing:", error);
      // Continue even if status update fails
    }

    // Set up progress callback if provided
    const progressCallback = onProgress
      ? (progress: QueueProgress) => {
          onProgress(progress);
        }
      : undefined;

    // Add batch to queue
    await queue.addBatch(jobs, progressCallback);

    return {
      batchId,
      total: validItems.length,
      validItems: validItems.length,
    };
  }

  /**
   * Wait for batch analysis to complete
   * @param batchId Batch ID to wait for
   * @param resultIds Array of result IDs that were part of the batch
   * @param maxWaitTime Maximum time to wait in milliseconds (default: 10 minutes)
   * @param pollInterval Polling interval in milliseconds (default: 2 seconds)
   * @returns Analysis results
   */
  static async waitForBatchCompletion(
    batchId: string,
    resultIds: number[],
    maxWaitTime: number = ANALYSIS_CONFIG.BATCH_COMPLETION_TIMEOUT,
    pollInterval: number = ANALYSIS_CONFIG.POLL_INTERVAL
  ): Promise<
    Array<{
      resultId: number;
      success: boolean;
      industry?: string;
      match_score?: number;
      reasoning?: string;
      error?: string;
    }>
  > {
    const searchResultModule = new SearchResultModule();
    const startTime = Date.now();

    while (Date.now() - startTime < maxWaitTime) {
      // Check database status for all result IDs
      const searchResults = await searchResultModule.getSearchResultsByIds(
        resultIds
      );

      // Check if all have completed status (completed or failed)
      const allComplete = searchResults.every(
        (result) =>
          result.ai_analysis_status === "completed" ||
          result.ai_analysis_status === "failed"
      );

      if (allComplete) {
        // Return formatted results (filter out any without IDs)
        return searchResults
          .filter(
            (result): result is typeof result & { id: number } =>
              result.id !== undefined && result.id !== null
          )
          .map((result) => ({
            resultId: result.id,
            success: result.ai_analysis_status === "completed",
            industry: result.ai_industry ?? undefined,
            match_score: result.ai_match_score ?? undefined,
            reasoning: result.ai_reasoning ?? undefined,
            error:
              result.ai_analysis_status === "failed"
                ? "Analysis failed"
                : undefined,
          }));
      }

      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    // Timeout - return current status (filter out any without IDs)
    const searchResults = await searchResultModule.getSearchResultsByIds(
      resultIds
    );
    return searchResults
      .filter(
        (result): result is typeof result & { id: number } =>
          result.id !== undefined && result.id !== null
      )
      .map((result) => ({
        resultId: result.id,
        success: result.ai_analysis_status === "completed",
        industry: result.ai_industry ?? undefined,
        match_score: result.ai_match_score ?? undefined,
        reasoning: result.ai_reasoning ?? undefined,
        error:
          result.ai_analysis_status === "failed"
            ? "Analysis failed"
            : result.ai_analysis_status === "analyzing"
            ? "Analysis timeout"
            : undefined,
      }));
  }

  /**
   * Scrape website content using the shared websiteContentScraper child process.
   * Delegates to WebsiteContentScrapeService, which owns the fork + IPC handshake
   * so website analysis and knowledge-library import share one scrape path.
   * @param url Website URL to scrape
   * @returns Markdown content of the website
   */
  private static async scrapeWebsite(
    url: string
  ): Promise<{ markdown: string; links: readonly string[]; finalUrl: string }> {
    const service = new WebsiteContentScrapeService();
    const result = await service.scrapePage(url);
    return {
      markdown: result.markdown,
      links: result.links,
      finalUrl: result.finalUrl,
    };
  }

  /**
   * Fetch a web page by URL and return its content as markdown.
   * Uses the same child process and scraping pipeline as batch analysis.
   * @param url Page URL to read (must be valid HTTP/HTTPS)
   * @param options Optional maxLength to truncate content for context limits
   * @returns Content as markdown and whether it was truncated
   */
  static async getPageContentAsMarkdown(
    url: string,
    options?: { maxLength?: number; conversationId?: string }
  ): Promise<{
    content: string;
    truncated: boolean;
    links: readonly string[];
    finalUrl: string;
  }> {
    const trimmed = typeof url === "string" ? url.trim() : "";
    if (!trimmed) {
      throw new Error("url is required and must be a non-empty string");
    }
    // U08/§11.1: the designated conversation provenance decision runs before
    // DNS validation so every model-initiated navigation shares one gate.
    const provenance = await evaluateFetchProvenance({
      url: trimmed,
      conversationId: options?.conversationId,
      toolName: "analyze_website",
    });
    if (!provenance.ok) {
      throw new Error(
        provenance.message ??
          "URL provenance could not be verified after external content was read."
      );
    }
    // F3 fix — fail-closed at the service boundary before reaching the worker.
    // The worker re-validates, but blocking here means we never spawn a
    // Puppeteer navigation for an unsafe destination.
    const urlCheck = await UrlGuard.validateWithDns(trimmed);
    if (!urlCheck.safe) {
      throw new Error(`URL rejected by SSRF guard: ${urlCheck.error}`);
    }

    const page = await this.scrapeWebsite(urlCheck.normalizedUrl!);
    // U08 redirect policy: a cross-site redirect must not launder an ungrounded
    // destination past the pre-fetch check.
    const redirect = await checkRedirectProvenance({
      requestedUrl: urlCheck.normalizedUrl!,
      finalUrl: page.finalUrl,
      conversationId: options?.conversationId,
      toolName: "analyze_website",
    });
    if (!redirect.ok) {
      throw new Error(
        redirect.message ?? "URL redirected to an unverified destination."
      );
    }
    if (options?.conversationId) {
      try {
        turnHostTracker.recordFetch(
          options.conversationId,
          new URL(urlCheck.normalizedUrl!).hostname
        );
        const landingHost = new URL(page.finalUrl).hostname;
        if (landingHost !== new URL(urlCheck.normalizedUrl!).hostname) {
          turnHostTracker.recordFetch(options.conversationId, landingHost);
        }
      } catch {
        // tracker bookkeeping never fails the fetch
      }
    }
    const markdown = page.markdown;
    const maxLength =
      options?.maxLength ?? ANALYSIS_CONFIG.READ_URL_DEFAULT_MAX_LENGTH;
    const truncated = markdown.length > maxLength;
    const content = truncated
      ? markdown.slice(0, maxLength) +
        "\n\n[Content truncated due to length limit.]"
      : markdown;

    return {
      content,
      truncated,
      links: page.links,
      finalUrl: page.finalUrl,
    };
  }

  /**
   * Analyze websites directly from URLs without saving to database
   * @param urls Array of URLs to analyze
   * @param clientBusiness Client business description
   * @param temperature Optional temperature for AI analysis
   * @returns Analysis results for each URL
   */
  static async analyzeWebsitesDirectly(
    urls: string[],
    clientBusiness: string,
    temperature: number = ANALYSIS_CONFIG.DEFAULT_TEMPERATURE,
    conversationId?: string
  ): Promise<
    Array<{
      url: string;
      success: boolean;
      industry?: string;
      match_score?: number;
      reasoning?: string;
      error?: string;
    }>
  > {
    // Validate input
    if (!urls || !Array.isArray(urls) || urls.length === 0) {
      throw new Error("Missing or empty urls array");
    }

    if (!clientBusiness || clientBusiness.trim().length === 0) {
      throw new Error("Missing required field: clientBusiness");
    }

    // Validate URLs
    const validUrls: string[] = [];
    for (const url of urls) {
      if (typeof url !== "string" || url.trim().length === 0) {
        continue;
      }
      try {
        new URL(url);
        validUrls.push(url);
      } catch {
        // Invalid URL, skip
        continue;
      }
    }

    if (validUrls.length === 0) {
      throw new Error("No valid URLs found in urls array");
    }

    // Analyze each URL
    const results: Array<{
      url: string;
      success: boolean;
      industry?: string;
      match_score?: number;
      reasoning?: string;
      error?: string;
    }> = [];

    const aiChatApi = new AiChatApi();

    for (const url of validUrls) {
      try {
        // U08/§11.1: website analysis is a designated fetch entry point and
        // shares the post-taint provenance decision before scraping.
        const provenance = await evaluateFetchProvenance({
          url,
          conversationId,
          toolName: "analyze_website_batch",
        });
        if (!provenance.ok) {
          results.push({
            url,
            success: false,
            error: "url_not_grounded_after_taint",
            reasoning: provenance.message,
          });
          continue;
        }
        // Scrape website content
        const page = await this.scrapeWebsite(url);
        // U08 redirect policy: refuse a cross-site redirect to an
        // ungrounded destination.
        const redirect = await checkRedirectProvenance({
          requestedUrl: url,
          finalUrl: page.finalUrl,
          conversationId,
          toolName: "analyze_website_batch",
        });
        if (!redirect.ok) {
          results.push({
            url,
            success: false,
            error: "url_not_grounded_after_taint",
            reasoning: redirect.message,
          });
          continue;
        }
        if (conversationId) {
          try {
            turnHostTracker.recordFetch(conversationId, new URL(url).hostname);
            const landingHost = new URL(page.finalUrl).hostname;
            if (landingHost !== new URL(url).hostname) {
              turnHostTracker.recordFetch(conversationId, landingHost);
            }
          } catch {
            // tracker bookkeeping never fails the fetch
          }
        }
        const markdown = page.markdown;

        if (!markdown) {
          results.push({
            url,
            success: false,
            error: "No content extracted from website",
          });
          continue;
        }

        // Call AI analysis API
        const analysisRequest: WebsiteAnalysisRequest = {
          website_content: markdown,
          client_business: clientBusiness,
          temperature: temperature,
        };

        const response = await aiChatApi.analyzeWebsite(analysisRequest);

        if (!response.status || !response.data) {
          results.push({
            url,
            success: false,
            error: response.msg || "AI analysis failed",
          });
          continue;
        }

        // Return result without saving to database
        results.push({
          url,
          success: true,
          industry: response.data.industry,
          match_score: response.data.match_score,
          reasoning: response.data.reasoning,
        });
      } catch (error) {
        results.push({
          url,
          success: false,
          error:
            error instanceof Error ? error.message : "Unknown error occurred",
        });
      }
    }

    return results;
  }
}
