"use strict";
import { HttpClient, type NoReplayRequestInit } from "@/modules/lib/httpclient";
import { HttpResponseError } from "@/modules/lib/httpResponseError";
import {
  CommonApiresp,
  ChatApiResponse,
  LLMImageAttachmentPayload,
} from "@/entityTypes/commonType";
import { USER_AI_ENABLED } from "@/config/usersetting";
import type { AIEmailTemplateRequest } from "@/entityTypes/emailmarketingType";
import type { AIRecoveryRequest } from "@/entityTypes/processMessage-type";
import {
  batchKeywordGenerationResponseSchema,
  chatApiResponseSchema,
} from "@/schemas/api/aiChat";
import type { AIProviderResolver } from "@/service/aiProvider/AIProviderResolver";
import { OpenAICompatibleProviderClient } from "@/service/aiProvider/OpenAICompatibleProviderClient";
import { isSmallModelAlias } from "@/service/aiProvider/SmallModelAlias";
import type { LocalAIProviderConfig } from "@/entityTypes/aiProviderTypes";
import type { ModelArtifact } from "@/entityTypes/aiImageAttachmentToolTypes";
import { type AIChatRecoveryReason } from "@/service/AIChatRecoveryTypes";
import { AIChatRecoveryClassifier } from "@/service/AIChatRecoveryClassifier";
import {
  AI_CHAT_RECOVERY_DEFAULTS,
  AIChatRetryPolicy,
  type AIChatRecoveryProfile,
  type AIChatRetryProfile,
} from "@/service/AIChatRetryPolicy";
import { describeErrorDetail } from "@/service/AIChatErrorMapper";
import type {
  ChatProviderIterationOptions,
  ChatProviderStreamEvent,
} from "@/service/aiProvider/ChatProviderClient";

/**
 * Chat request interface
 */
export interface ChatRequest {
  message: string;
  conversationId?: string;
  model?: string;
  systemPrompt?: string;
  useRAG?: boolean;
  ragLimit?: number;
  functions?: ToolFunction[];
  // Image-only multimodal attachments. Document attachments are staged locally
  // and referenced in message text for tool-based retrieval.
  attachments?: LLMImageAttachmentPayload[];
}

/**
 * Internal request data format for API calls.
 * RAG is applied on the client; server receives the (possibly enhanced) message only.
 */
interface ChatApiRequestData {
  message: string;
  conversation_id?: string;
  model?: string;
  system_prompt?: string;
  client_tools?: ToolFunction[];
  // Image-only payload for server multimodal support.
  attachments?: LLMImageAttachmentPayload[];
}

/**
 * Tool/function definition for AI server
 */
export interface ToolFunction {
  type: string;
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

export type SlashCommandName = "/skills";

export interface SlashCommandDefinition {
  name: SlashCommandName;
  description: string;
  usage: string;
  examples: readonly string[];
}

export const AI_CHAT_SLASH_COMMANDS: readonly SlashCommandDefinition[] = [
  {
    name: "/skills",
    description: "List currently available AI skills/tools in this system.",
    usage: "/skills",
    examples: ["/skills"],
  },
] as const;

export function formatSkillsAsChatMarkdown(skills: ToolFunction[]): string {
  if (skills.length === 0) {
    return "No skills are currently available.";
  }

  const header = `Available skills (${skills.length}):`;
  const lines = skills.map((skill, index) => {
    const desc = skill.description?.trim()
      ? skill.description.trim()
      : "No description";
    return `${index + 1}. \`${skill.name}\` - ${desc}`;
  });
  return `${header}\n\n${lines.join("\n")}`;
}

/**
 * Tool execution result payload item
 */
export interface ToolExecutionResult {
  tool_call_id: string;
  tool_name: string;
  success: boolean;
  result: Record<string, unknown>;
  execution_time_ms: number;
  /** True when the result contains partial data returned after a timeout. */
  readonly partial?: boolean;
  /** How many items the tool collected before returning (partial context). */
  readonly collectedCount?: number;
  /** How many items the tool was aiming for (partial context). */
  readonly expectedCount?: number;
  /** Timeout ceiling that fired, in ms, when partial === true. */
  readonly timedOutAfterMs?: number;
  /**
   * Transient model artifacts (e.g. prepared images) for the next AI request
   * round. A SIBLING of `result`, so metadata-only serializers that spread
   * only `result` (normalizeToolResult, hooks, persistence, renderer events)
   * naturally exclude it. The query loop consumes this to append a model-only
   * multimodal handoff message. Never persisted, logged, or emitted to the
   * renderer.
   */
  readonly modelArtifacts?: readonly ModelArtifact[];
  /**
   * Transient prompt-skill instruction block (natural-language-skill-
   * installation design §10.5). Same non-persistence contract as
   * modelArtifacts: the query loop consumes it to append a model-only
   * handoff message with the verified skill instructions.
   */
  readonly promptSkillContext?: import("../entityTypes/promptSkillTypes").PromptSkillContextAttachment;
}

/**
 * Response data from POST /api/ai/puppeteer/recovery (AI recovery API).
 */
export interface PuppeteerRecoveryResponseData {
  request_id: string;
  success: boolean;
  actions: Array<{
    type: string;
    selector?: string;
    selector_type?: string;
    value?: string;
    key?: string;
    timeout?: number;
    reason: string;
  }>;
  confidence: number;
  reasoning: string;
  error?: string;
}

/**
 * Continue request data format for sending tool results
 */
interface ContinueRequestData {
  conversation_id: string;
  tool_results: ToolExecutionResult[];
  client_tools?: ToolFunction[];
  thread_id?: string;
}

/**
 * Chat stream response interface
 */
export interface ChatStreamResponse {
  chunk: string;
  isComplete: boolean;
  messageId?: string;
  conversationId?: string;
}

/**
 * Convert Python-style dict string to valid JSON string
 * Handles: single quotes -> double quotes, None -> null, True -> true, False -> false
 */
function pythonDictToJson(pythonStr: string): string {
  return (
    pythonStr
      // Replace None with null
      .replace(/:\s*None\b/g, ": null")
      .replace(/\bNone\s*,/g, "null,")
      // Replace True with true
      .replace(/:\s*True\b/g, ": true")
      .replace(/\bTrue\s*,/g, "true,")
      // Replace False with false
      .replace(/:\s*False\b/g, ": false")
      .replace(/\bFalse\s*,/g, "false,")
      // Replace single quotes with double quotes (simple approach)
      // This handles the common case but may not work for all edge cases with nested quotes
      .replace(/'/g, '"')
  );
}

/**
 * Stream event types from AI server
 */
export enum StreamEventType {
  TOKEN = "token", // Individual response tokens
  TOOL_CALL = "tool_call", // Tool execution requests
  TOOL_RESULT = "tool_result", // Tool execution results
  ERROR = "error", // Error conditions
  DONE = "done", // Response completion
  /** Alias for stream end when the wire format uses `complete` instead of `done` */
  COMPLETE = "complete",
  CONVERSATION_START = "conversation_start", // Session initialization
  CONVERSATION_END = "conversation_end", // Conversation termination
  PONG = "pong", // Keep alive
  // Plan execute agent events
  PLAN_CREATED = "plan_created", // Plan has been created
  PLAN_STEP_START = "plan_step_start", // A plan step has started
  PLAN_STEP_COMPLETE = "plan_step_complete", // A plan step has completed
  PLAN_EXECUTE_PAUSE = "plan_execute_pause", // Plan execution paused
  PLAN_EXECUTE_RESUME = "plan_execute_resume", // Plan execution resumed
}

/**
 * Tool call data structure (nested within data.data for tool_call events)
 */
export interface ToolCallData {
  name: string;
  id: string;
  arguments: Record<string, unknown>;
}

/**
 * Stream event format from /api/ai/ask/stream
 */
export interface StreamEvent {
  event: StreamEventType | string;
  data: {
    content: Record<string, unknown> | string;
    timestamp: string;
    // Nested data structure for tool_call events
    data?: ToolCallData;
    // Legacy fields for backwards compatibility
    // toolName?: string;
    // toolParams?: Record<string, unknown>;
    // errorMessage?: string;
    // conversationId?: string;
  };
}

/**
 * Available chat models response
 */
export interface AvailableChatModelsResponse {
  models: {
    [key: string]: {
      name: string;
      description: string;
      maxTokens: number;
      supportsStreaming: boolean;
    };
  };
  default_model: string;
  total_models: number;
}

/**
 * Keyword generation configuration
 */
export interface KeywordGenerationConfig {
  num_keywords: number;
  keyword_type: string;
}

/**
 * Single batch keyword generation request item
 */
export interface BatchKeywordGenerationRequestItem {
  seed_keywords: string[];
  config: KeywordGenerationConfig;
}

/**
 * Single keyword item with category
 */
export interface KeywordItem {
  category: string;
  keyword: string;
}

/**
 * Batch keyword generation response
 * Matches the actual server response structure
 */
export interface BatchKeywordGenerationResponse {
  keywords: KeywordItem[];
  seed_keywords: string[];
  total_keywords: number;
}

/**
 * Contact extraction request interface
 */
export interface ContactExtractionRequest {
  page_content: string;
  url: string;
  entity_name?: string;
  screenshot?: string;
}

/**
 * Contact extraction response interface
 */
export interface ContactExtractionResponse {
  emails: string[];
  phones: string[];
  address?: string;
  socialLinks?: string[];
  /** Server may return snake_case depending on proxy/serializer */
  social_links?: string[];
  confidence?: number;
  businessName?: string;
  business_name?: string;
  website?: string;
  description?: string;
}

/** Response from screenshot upload (POST /api/ai/scrape/screenshot/upload) */
export interface ScreenshotUploadResponse {
  screenshot_id: string;
  ttl_seconds: number;
}

/**
 * Scrape assist request - sent to AI server for step guidance
 */
export interface ScrapeAssistRequest {
  page_content: string;
  page_url: string;
  screenshot?: string;
  screenshot_id?: string;
  step_context: string;
  error_info: string;
  platform_name: string;
  selectors_tried: Record<string, string>;
}

/**
 * Scrape assist response - AI guidance for failed scraping steps
 */
export interface ScrapeAssistResponse {
  suggestedSelectors: Record<string, string>;
  suggestedActions: string[];
  shouldSkip: boolean;
  explanation: string;
}

/** Single executable action for observe-execute (snake_case for server) */
export interface ExecutableAction {
  action_id: string;
  type: string;
  selector?: string;
  selector_type?: string;
  value?: string;
  key?: string;
  timeout?: number;
  description?: string;
}

/** Result of executing one action (snake_case for server) */
export interface ActionResult {
  action_id: string;
  success: boolean;
  error?: string;
  element_found?: boolean;
  screenshot_after?: string;
}

/** Observe request body (snake_case for server) */
export interface ObserveRequest {
  session_id?: string | null;
  page_content: string;
  page_url: string;
  screenshot?: string;
  screenshot_id?: string;
  goal: string;
  platform_name?: string;
  selectors_available?: Record<string, string>;
  previous_action_results?: ActionResult[];
  iteration?: number;
  max_iterations?: number;
  goal_context?: string;
  step_context?: string;
  error_info?: string;
}

/** Observe response from server */
export interface ObserveResponse {
  session_id: string;
  status: "actions_needed" | "goal_achieved" | "give_up";
  actions: ExecutableAction[];
  explanation: string;
  confidence: number;
  should_retry: boolean;
  max_iterations_remaining: number;
  model_used?: string;
  processing_time?: number;
}

// ==================== OpenAI-Compatible API Types ====================

/** OpenAI-compatible message role */
export type OpenAIMessageRole =
  | "system"
  | "user"
  | "assistant"
  | "function"
  | "tool";

/** OpenAI-compatible tool function definition */
export interface OpenAIToolFunction {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

/** OpenAI-compatible tool definition */
export interface OpenAITool {
  type: "function";
  function: OpenAIToolFunction;
}

/** OpenAI-compatible tool call function */
export interface OpenAIToolCallFunction {
  name: string;
  arguments: string;
}

/** OpenAI-compatible tool call in assistant message */
export interface OpenAIToolCall {
  id: string;
  type: "function";
  function: OpenAIToolCallFunction;
}

/** Non-standard image payload returned by aiFetchly's OpenAI-compatible chat endpoint. */
export interface OpenAIChatImage {
  type: "image";
  delivery?: "provider_url" | "base64" | string;
  url?: string;
  original_url?: string;
  local_path?: string;
  file_name?: string;
  b64_json?: string;
  expires_at?: string;
  download_required?: boolean;
  mime_type?: string;
  width?: number | null;
  height?: number | null;
  metadata?: Record<string, unknown>;
}

/** OpenAI-compatible streaming tool call delta */
export interface OpenAIStreamToolCallDelta {
  index: number;
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

/** OpenAI-compatible text content part */
export type OpenAITextContentPart = {
  type: "text";
  text: string;
};

/** OpenAI-compatible image URL content part */
export type OpenAIImageUrlContentPart = {
  type: "image_url";
  image_url: {
    url: string;
    detail?: "auto" | "low" | "high";
  };
};

/** OpenAI-compatible message content: string (text-only) or content parts array (multimodal). */
export type OpenAIMessageContent =
  | string
  | Array<OpenAITextContentPart | OpenAIImageUrlContentPart>;

/** OpenAI-compatible chat message */
export interface OpenAIChatMessage {
  role: OpenAIMessageRole;
  content: OpenAIMessageContent | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
  images?: OpenAIChatImage[];
  /**
   * Provider refusal text (OpenAI-compatible `message.refusal`). When non-empty
   * the model declined to answer; the content must NOT be accepted as a draft
   * regardless of `finish_reason` (FR-027/B05). Some providers return a refusal
   * with `finish_reason: "stop"` or no finish reason at all.
   */
  refusal?: string | null;
}

/** Safely convert OpenAIMessageContent to a display string. */
export function openAIContentToString(
  content: OpenAIMessageContent | null | undefined
): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content
    .map((part) =>
      part.type === "text"
        ? part.text
        : `[Image: ${part.image_url.url.slice(0, 60)}...]`
    )
    .join("\n");
}

/** OpenAI-compatible tool choice */
export type OpenAIToolChoice =
  | "auto"
  | "none"
  | { type: "function"; function: { name: string } };

/** Reasoning effort/summary request option for reasoning-capable models. */
export type OpenAIReasoningEffort = "low" | "medium" | "high";
export type OpenAIReasoningSummary = "auto" | "concise" | "detailed";

export interface OpenAIReasoningOptions {
  enabled: boolean;
  effort?: OpenAIReasoningEffort;
  summary?: OpenAIReasoningSummary;
}

/** OpenAI-compatible chat completion request */
export interface OpenAIChatCompletionRequest {
  messages: OpenAIChatMessage[];
  model?: string;
  /**
   * Desktop-internal fallback model for `SMALL_MODEL_ALIAS` requests. Never
   * serialized on the wire: every payload builder copies explicit fields
   * only. When the hosted server has no small row flagged (HTTP 404
   * `small_model_unavailable`), the request is retried once with this model,
   * or with no model (server default) when absent.
   */
  fallbackModel?: string;
  /**
   * Desktop-internal small-model fallback policy (chat-titles design §8.2).
   * Never serialized on the wire. `"forbid"` disables the alias-404 fallback
   * retry entirely: every failure propagates to the caller — the request
   * class (automatic chat titles) must never spend a dispatch on the default
   * model. Default `"allow"` preserves existing small-model callers.
   */
  smallModelFallbackPolicy?: "allow" | "forbid";
  /**
   * Desktop-internal request purpose tag (chat-titles design §8.5). Never
   * serialized on the wire. `"chat_title"` suppresses content in debug
   * request logging (title prompts are conversation excerpts — metadata
   * only, PRD §8).
   */
  requestPurpose?: string;
  /**
   * Desktop-internal literal-model resolution flag (chat-titles design
   * §8.3). Never serialized on the wire. When true, `model` is sent
   * verbatim to custom providers — even a model literally named
   * "small"/"haiku" is NOT rewritten to the configured default. Title
   * requests require an explicitly configured model; silent alias mapping
   * would spend the dispatch on an unintended model.
   */
  literalModel?: boolean;
  /**
   * Desktop-internal per-call deadline budget in milliseconds (FR-035 /
   * B13). Never serialized on the wire: every payload builder copies
   * explicit fields only. When set, the local and hosted completion
   * clients bound both the response-headers phase AND the response-body
   * phase against this budget (one AbortController spans both so a
   * provider that sends headers then stalls mid-body still aborts). A
   * missing value leaves the default per-phase timeouts in effect. The
   * generation service passes `min(remainingInvocationBudget,
   * MODEL_CALL_CAP_MS)` so each model call is bounded to 120 s or the
   * smaller remaining aggregate budget, whichever is less.
   */
  callBudgetMs?: number;
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  reasoning?: OpenAIReasoningOptions;
  tools?: OpenAITool[];
  tool_choice?: OpenAIToolChoice;
  stop?: string | string[];
  user?: string;
  /**
   * Optional response-format hint (FR-026). When set to `{ type: "json_object" }`
   * the provider is asked to emit valid JSON only — used by the strict-reply
   * generation path so the model is less likely to wrap JSON in prose. Servers
   * that ignore `response_format` simply disregard it; local strict parsing
   * remains authoritative regardless of this hint. R01/D-FR-18: the decision
   * route may request a VERIFIED JSON SCHEMA (`json_schema`) when the probe
   * reported the provider supports it.
   */
  response_format?:
    | { readonly type: "json_object" | "text" }
    | {
        readonly type: "json_schema";
        readonly json_schema: {
          readonly name: string;
          readonly strict?: boolean;
          readonly schema: Record<string, unknown>;
        };
      };
}

/** OpenAI-compatible model object */
export interface OpenAIModel {
  id: string;
  object: string;
  created: number;
  owned_by: string;
  supports_reasoning?: boolean | null;
  /** Whether the hosted server accepts an effort setting for this model. */
  supports_reasoning_effort?: boolean;
  /** Optional context window size in tokens (OpenAI-compatible servers). */
  context_window?: number;
  /** Alias some servers use for context_window. */
  context_length?: number;
  /**
   * Context window size in tokens, as reported by the AI server's
   * `/api/ai/v1/models` endpoint (new format). Preferred source for the
   * context-usage badge because the server's response uses this field name.
   */
  context_size?: number;
  /** Max output tokens, when reported by the server. */
  max_tokens?: number;
  /**
   * Whether the model is free to use (no input/output cost). Reported by the
   * AI server's `/api/ai/v1/models` endpoint as `is_free`.
   */
  is_free?: boolean;
}

/**
 * Capability metadata for the hosted virtual `small` model route. All fields
 * are optional except `available`; malformed values are ignored by
 * `normalizeModelsResponse` rather than rejecting the whole model list.
 */
export interface OpenAISmallModelCapability {
  /** Whether a small model is configured and healthy in the current environment. */
  readonly available: boolean;
  /** The real model id that the `small`/`haiku` alias currently resolves to. */
  readonly resolved_model?: string;
  /** Usable input-plus-output context window for the resolved model. */
  readonly context_size?: number;
  /** Maximum supported output tokens for the resolved model. */
  readonly max_tokens?: number;
}

/** OpenAI-compatible models list response */
export interface OpenAIModelsResponse {
  object: string;
  data: OpenAIModel[];
  /**
   * Server's recommended default model id, when reported. The AI server's
   * `/api/ai/v1/models` endpoint returns this alongside the models list;
   * the frontend uses it to seed the model selector on first use.
   */
  default_model?: string;
  /**
   * Hosted AiFetchly small-model route capability, when reported by the
   * server's `/api/ai/v1/models` endpoint. The `small`/`haiku` alias is a
   * virtual route resolved server-side to the best healthy small setting;
   * this metadata lets AiFetchly budget lightweight background workloads
   * against the resolved model's real context window before sending.
   * Absent on older servers and on local/custom providers.
   */
  small_model?: OpenAISmallModelCapability;
}

/** OpenAI-compatible chat completion choice (non-streaming) */
export interface OpenAIChatCompletionChoice {
  index: number;
  message: OpenAIChatMessage;
  finish_reason: string | null;
}

/** OpenAI-compatible usage info */
export interface OpenAIUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

/** OpenAI-compatible chat completion response (non-streaming) */
export interface OpenAIChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: OpenAIChatCompletionChoice[];
  usage: OpenAIUsage;
}

/** OpenAI-compatible streaming chunk delta */
export interface OpenAIStreamDelta {
  role?: string;
  content?: string | null;
  reasoning_content?: string | null;
  reasoning_summary?: string | null;
  reasoning_delta?: string | null;
  /** OpenRouter / some hosted models emit a plain `reasoning` string. */
  reasoning?: string | null;
  /** Ollama / Qwen thinking models. */
  thinking?: string | null;
  thought?: string | null;
  /** OpenRouter structured reasoning parts. */
  reasoning_details?: unknown;
  tool_calls?: OpenAIStreamToolCallDelta[];
  images?: OpenAIChatImage[];
}

/** OpenAI-compatible streaming chunk choice */
export interface OpenAIStreamChoice {
  index: number;
  delta: OpenAIStreamDelta;
  finish_reason: string | null;
}

/** OpenAI-compatible streaming chunk */
export interface OpenAIChatCompletionChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: OpenAIStreamChoice[];
  /**
   * Stream-level error payload, present on the terminal chunk when the
   * server ends the stream with finish_reason="error" (e.g. upstream
   * context_window_exceeded). Consumers map it separately from transport
   * failures.
   */
  error?: { message: string; type?: string; code?: string };
  /** Present on the final chunk when stream_options.include_usage is true. */
  usage?: OpenAIUsage;
}

// ==================== Rerank API Types ====================

/** Rerank document - can be a plain string or a JSON object with text field */
export type RerankDocument = string | { text: string; [key: string]: unknown };

/** Rerank request interface matching the /v1/rerank endpoint */
export interface RerankRequest {
  query: string;
  documents: RerankDocument[];
  model?: string;
  top_n?: number;
  return_documents?: boolean;
}

/** Single rerank result item */
export interface RerankResultItem {
  index: number;
  relevance_score: number;
  document?: { text: string };
}

/** Rerank response interface matching the /v1/rerank endpoint */
export interface RerankResponse {
  id: string;
  results: RerankResultItem[];
  model: string;
  usage: { prompt_tokens: number; total_tokens: number };
}

// ==================== End Rerank API Types ====================

/**
 * Website analysis request interface
 */
export interface WebsiteAnalysisRequest {
  website_content: string;
  client_business: string;
  temperature?: number;
}

/**
 * Website analysis response interface
 * Matches the actual server response structure
 */
export interface WebsiteAnalysisResponse {
  industry: string;
  match_score: number;
  reasoning: string;
}

/**
 * API client for AI Chat management
 *
 * Handles communication with remote AI chat service to send messages,
 * receive responses, and manage conversations.
 *
 * Follows the same pattern as RagConfigApi for consistency.
 *
 * @example
 * ```typescript
 * const api = new AiChatApi();
 * const response = await api.sendMessage('Hello, how are you?');
 * if (response.status) {
 *   console.log('AI Response:', response.data.message);
 * }
 * ```
 */
/**
 * Maximum total request body size in bytes for scrape/observe endpoints.
 * Kept under typical proxy limits (e.g. nginx client_max_body_size 1m) to avoid 413.
 */
const MAX_SCRAPE_REQUEST_BODY_BYTES = 800 * 1024; // 800KB
/** Extra bytes to reserve for JSON keys and other fields when estimating body size */
const SCRAPE_BODY_OVERHEAD_BYTES = 2048;

/**
 * Validation configuration for AI API requests
 */
interface AiValidationConfig {
  /** Maximum page content size in bytes (default: 50KB) */
  maxPageSize: number;
  /** Maximum error info length in characters (default: 1000) */
  maxErrorLength: number;
}

/**
 * Default validation configuration
 */
const DEFAULT_VALIDATION_CONFIG: AiValidationConfig = {
  maxPageSize: 50 * 1024, // 50KB
  maxErrorLength: 1000,
};

/**
 * Information passed to the onRetry callback when a streaming connection
 * attempt fails and will be retried.
 */
export interface StreamRetryInfo {
  /** Current retry attempt number (1-based). */
  attempt: number;
  /** Maximum number of retry attempts allowed. */
  maxAttempts: number;
  /** Delay in milliseconds before the next attempt. */
  delayMs: number;
  /** Human-readable error that triggered the retry. */
  error: string;
}

/**
 * Information passed to the onRecoveryStatus callback when a classified
 * failure has been processed by the recovery policy and the API layer is
 * about to retry or escalate. Mirrors AIChatQueryRecoveryStatusEvent at
 * the API boundary.
 */
export interface StreamRecoveryInfo {
  /** Layer reporting (Layer 1: api_retry, Layer 2: overload_retry). */
  layer: "api_retry" | "overload_retry";
  /** Classified reason for the failure. */
  reason: AIChatRecoveryReason;
  /** 1-based retry attempt within this layer. */
  attempt: number;
  /** Max retry attempts for this layer's profile. */
  maxAttempts: number;
  /** Delay (ms) before the next attempt. */
  delayMs: number;
  /** Cumulative consecutive 529 count (overload escalation tracker). */
  consecutiveOverloadCount?: number;
  /** Classified error message (redacted of user content). */
  message: string;
}

/**
 * Base delay in milliseconds for the first retry. Subsequent delays use
 * exponential backoff: base * 2^attempt (1s, 2s, 4s).
 */
const STREAM_RETRY_BASE_DELAY_MS = 1000;
const MODEL_LIST_RETRY_MAX_ATTEMPTS = 3;
const MODEL_LIST_RETRY_BASE_DELAY_MS = 500;
/**
 * Bounded auto-retry for the hosted NON-streaming completion on pure
 * connection failures (no response was ever received — e.g. "fetch failed",
 * ECONNREFUSED). Without this, a transiently unreachable AI server surfaces
 * "Could not connect to the AI server." to the user on the first attempt,
 * while the streaming path already auto-retries the same condition
 * (openAIChatCompletionStreamEventsHosted). Initial attempt plus 2 retries.
 */
const COMPLETION_CONNECT_RETRY_MAX_ATTEMPTS = 3;
const COMPLETION_CONNECT_RETRY_BASE_DELAY_MS = 1000;
const COMPLETION_CONNECT_RETRY_MAX_DELAY_MS = 8000;

/**
 * True when `err` is an HTTP 404 surfaced by `HttpClient` (`postJson`
 * discards the response body, so only the numeric status is observable).
 *
 * Uses duck-typing in addition to `instanceof` so mirrored test doubles
 * (same `name`/`status` shape, different class identity after module
 * mocking) are still recognized as 404s.
 */
function isHttpNotFoundError(err: unknown): boolean {
  if (err instanceof HttpResponseError && err.status === 404) {
    return true;
  }
  if (typeof err === "object" && err !== null) {
    const status = (err as { status?: unknown }).status;
    const name = (err as { name?: unknown }).name;
    if (status === 404 && name === "HttpResponseError") {
      return true;
    }
  }
  return false;
}

/**
 * True when `err` is a pure CONNECTION failure on the hosted path — the
 * request never received a response (DNS/connect/socket failure). Uses the
 * shared recovery classifier so the definition matches the streaming retry
 * layer exactly, and never retries HTTP status envelopes (they carry a
 * numeric `status`, which the classifier mounts as server_error /
 * rate_limit / model_unavailable / ...), auth, quota, aborts, or timeouts.
 */
function isRetryableConnectFailure(err: unknown): boolean {
  const classifier = new AIChatRecoveryClassifier();
  try {
    return classifier.classifyThrown(err).reason === "network";
  } catch {
    // Never let classification errors change the failure semantics.
    return false;
  }
}

/** Backoff before the next hosted-completion connect retry (1s, 2s, capped). */
function computeCompletionConnectRetryDelayMs(attempt: number): number {
  const raw =
    COMPLETION_CONNECT_RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
  return Math.min(raw, COMPLETION_CONNECT_RETRY_MAX_DELAY_MS);
}

export class AiChatApi {
  private _httpClient: HttpClient;
  private validationConfig: AiValidationConfig;
  private _providerResolver?: AIProviderResolver;

  /**
   * Creates a new AiChatApi instance
   * Initializes the HTTP client for remote communication
   */
  constructor(validationConfig?: Partial<AiValidationConfig>) {
    this._httpClient = new HttpClient();
    this.validationConfig = {
      ...DEFAULT_VALIDATION_CONFIG,
      ...validationConfig,
    };
  }

  /**
   * Lazy chat-availability resolver. Constructed on first use so creating an
   * AiChatApi (e.g. in worker processes) does not touch encrypted storage
   * until a chat call actually happens.
   */
  private async getProviderResolver(): Promise<AIProviderResolver> {
    if (!this._providerResolver) {
      const { AIProviderResolver } = await import(
        "@/service/aiProvider/AIProviderResolver"
      );
      this._providerResolver = new AIProviderResolver();
    }
    return this._providerResolver;
  }

  /**
   * Build a one-off OpenAI-compatible client for a resolved local provider.
   * Never cached — provider settings may change while the app is open.
   */
  private localClient(
    config: LocalAIProviderConfig,
    apiKey: string
  ): OpenAICompatibleProviderClient {
    return new OpenAICompatibleProviderClient(config, apiKey);
  }

  /**
   * Validate page content size
   * @throws {Error} When page content exceeds maximum size
   */
  private validatePageSize(pageContent: string): void {
    if (pageContent.length > this.validationConfig.maxPageSize) {
      throw new Error(
        `Page content too large: ${pageContent.length} bytes ` +
          `(maximum: ${this.validationConfig.maxPageSize} bytes)`
      );
    }
  }

  /**
   * Validate screenshot format
   * @throws {Error} When screenshot format is invalid
   */
  private validateScreenshot(screenshot: string): void {
    if (screenshot.startsWith("data:")) {
      // Must be a valid data URI for an image
      if (!/^data:image\/[a-z]+;base64,/.test(screenshot)) {
        throw new Error(
          "Invalid screenshot format. Must be a base64-encoded image data URI."
        );
      }
    }
    // Raw base64 is accepted (will be wrapped by the caller)
  }

  /**
   * Sanitize error info to remove sensitive information
   * - Removes stack traces
   * - Truncates to max length
   * - Removes file paths
   */
  private sanitizeErrorInfo(errorInfo: string): string {
    // Remove common stack trace patterns
    let sanitized = errorInfo
      .replace(/at\s+.*?\s+\(.*?\)/g, "") // Remove "at function (file:line)"
      .replace(/at\s+.*?:(\d+):(\d+)/g, "") // Remove "at file:line:col"
      .replace(/\/[^\s]+\.js:\d+:\d+/g, "") // Remove file paths
      .replace(/Error:\s*/g, "") // Remove "Error:" prefix
      .trim();

    // Truncate if too long
    if (sanitized.length > this.validationConfig.maxErrorLength) {
      sanitized =
        sanitized.substring(0, this.validationConfig.maxErrorLength) + "...";
    }

    return sanitized;
  }

  /**
   * Check if AI features are enabled for the current user.
   * Throws an error if AI is not enabled, preventing the API call.
   *
   * In worker processes, checks WORKER_AI_ENABLED env var instead of
   * Token/ElectronStoreService (which require Electron APIs unavailable in workers).
   *
   * @throws {Error} When AI features are not enabled for the user
   */
  private async ensureAIEnabled(): Promise<void> {
    // Worker processes cannot access ElectronStoreService/Token,
    // so use env var passed from main process instead.
    if (process.env.WORKER_TYPE) {
      const aiEnabled = process.env.WORKER_AI_ENABLED;
      if (aiEnabled !== "true") {
        throw new Error(
          "AI features are not enabled. Please upgrade your plan to access AI features."
        );
      }
      return;
    }

    const { Token } = await import("@/modules/token");
    const tokenService = new Token();
    const aiEnabled = tokenService.getValue(USER_AI_ENABLED);
    if (aiEnabled !== "true") {
      throw new Error(
        "AI features are not enabled. Please upgrade your plan to access AI features."
      );
    }
  }

  /**
   * When the AICHAT_DEBUG_REQUEST env var is set (e.g. "1" or "true"), log
   * the request endpoint and payload being sent to the AI server. Sensitive
   * fields (attachments / screenshots) are truncated to keep logs readable.
   * Enabled via launch.json env block for debugging only.
   */
  private _debugLogRequest(
    endpoint: string,
    data: unknown,
    options?: { purpose?: string }
  ): void {
    if (
      process.env.AICHAT_DEBUG_REQUEST !== "true" &&
      process.env.AICHAT_DEBUG_REQUEST !== "1"
    ) {
      return;
    }
    // Chat-title requests carry conversation excerpts: log metadata only,
    // never prompt/response content (chat-titles PRD §8).
    if (options?.purpose === "chat_title") {
      console.log(`[ai-chat-debug] -> ${endpoint} (chat_title: content suppressed)`);
      return;
    }
    try {
      const safe = this._redactDebugPayload(data);
      console.log(
        `[ai-chat-debug] -> ${endpoint}\n` + JSON.stringify(safe, null, 2)
      );
    } catch (err) {
      console.warn(
        `[ai-chat-debug] failed to serialize payload for ${endpoint}`,
        err
      );
    }
  }

  /**
   * Return a copy of the payload with large base64 fields and secrets replaced
   * by placeholders so request logs stay readable and never leak credentials.
   * Does not mutate the original request payload (immutability rule).
   */
  private _redactDebugPayload(data: unknown): unknown {
    if (data === null || typeof data !== "object") {
      if (typeof data === "string" && data.startsWith("data:image/")) {
        return `<image data url len=${data.length}>`;
      }
      return data;
    }
    if (Array.isArray(data)) {
      return data.map((item) => this._redactDebugPayload(item));
    }
    const redacted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(
      data as Record<string, unknown>
    )) {
      const lcKey = key.toLowerCase();
      if (
        lcKey === "authorization" ||
        lcKey === "api_key" ||
        lcKey === "apikey" ||
        lcKey === "user_local_ai_provider_api_key"
      ) {
        redacted[key] = "<redacted>";
      } else if (typeof value === "string" && value.startsWith("data:image/")) {
        redacted[key] = `<image data url len=${value.length}>`;
      } else if (
        (key === "screenshot" || key === "attachments") &&
        typeof value === "string" &&
        value.length > 200
      ) {
        redacted[key] = `<base64 len=${value.length}>`;
      } else if (typeof value === "string" && value.length > 4096) {
        redacted[key] = `<string len=${value.length}> ${value.slice(
          0,
          120
        )}...`;
      } else if (value !== null && typeof value === "object") {
        redacted[key] = this._redactDebugPayload(value);
      } else {
        redacted[key] = value;
      }
    }
    return redacted;
  }

  /**
   * Send a chat message to the remote AI service
   *
   * @param request - Chat request containing message and optional parameters
   * @returns Promise resolving to chat response
   * @throws {Error} When network request fails
   *
   * @example
   * ```typescript
   * const response = await api.sendMessage({
   *   message: 'What is TypeScript?',
   *   conversationId: 'conv-123'
   * });
   * ```
   */
  async sendMessage(
    request: ChatRequest
  ): Promise<CommonApiresp<ChatApiResponse>> {
    await this.ensureAIEnabled();
    const data: ChatApiRequestData = {
      message: request.message,
      conversation_id: request.conversationId,
      system_prompt: request.systemPrompt,
      attachments: request.attachments,
    };

    // Only include model if specified
    if (request.model) {
      data.model = request.model;
    }

    this._debugLogRequest("/api/ai/chat/message", data);
    const raw = await this._httpClient.postJson<CommonApiresp<ChatApiResponse>>(
      "/api/ai/chat/message",
      data
    );

    // Phase 5: validate + strip unknown fields at the API boundary.
    if (raw.status && raw.data) {
      const parsed = chatApiResponseSchema().safeParse(raw.data);
      if (parsed.success) {
        return {
          status: true,
          msg: raw.msg,
          data: parsed.data as ChatApiResponse,
          code: raw.code,
        };
      }
      return {
        status: false,
        msg: `Backend chat response schema invalid: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
        data: undefined,
        code: raw.code,
      };
    }
    return raw;
  }

  /**
   * Stream a chat message to the remote AI service
   *
   * This endpoint returns streaming events in the format:
   * { event: string, data: { content: {}, timestamp: string } }
   *
   * @param request - Chat request containing message and optional parameters
   * @param onEvent - Callback function to handle each stream event
   * @param options - Optional abort signal to cancel the stream
   * @returns Promise resolving when stream completes (rejects with AbortError when aborted)
   *
   * @example
   * ```typescript
   * await api.streamMessage(
   *   {
   *     message: 'Explain quantum computing',
   *     conversationId: 'conv-123'
   *   },
   *   (event) => {
   *     console.log('Event:', event.event, 'Data:', event.data);
   *   },
   *   { signal: abortController.signal }
   * );
   * ```
   */
  async streamMessage(
    request: ChatRequest,
    onEvent: (event: StreamEvent) => void,
    options?: { signal?: AbortSignal }
  ): Promise<void> {
    await this.ensureAIEnabled();
    const data: ChatApiRequestData = {
      message: request.message,
      conversation_id: request.conversationId,
      system_prompt: request.systemPrompt,
      client_tools: request.functions,
      attachments: request.attachments,
    };

    // Only include model if specified
    if (request.model) {
      data.model = request.model;
    }

    const fetchOptions: RequestInit = {};
    if (options?.signal) {
      fetchOptions.signal = options.signal;
    }

    this._debugLogRequest("/api/ai/ask/stream", data);
    const response = await this._httpClient.postStream(
      "/api/ai/ask/stream",
      data,
      fetchOptions
    );

    if (!response.ok || response.status !== 200) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`Server returned ${response.status}: ${errorText}`);
    }

    if (!response.body) {
      throw new Error("Response body is null");
    }

    await this._consumeStreamResponse(response, onEvent);
  }

  /**
   * Stream AI-generated email template content (dedicated API for email template, not generic chat).
   * Uses the same backend stream as chat but with email-template-specific system prompt and request shape.
   *
   * @param request - AI email template request (prompt, tone, templateType; RAG is applied on client, pass messageOverride when enhanced)
   * @param onEvent - Callback for each stream event (token, done, error)
   * @param options - Optional messageOverride when caller has already enhanced the prompt (e.g. with RAG context)
   * @returns Promise that resolves when the stream ends
   */
  /**
   * Stream AI-generated email template content from the dedicated email-template API.
   * Calls POST /api/ai/email-template/stream (not the generic ask/stream).
   */
  async streamEmailTemplateGeneration(
    request: AIEmailTemplateRequest,
    onEvent: (event: StreamEvent) => void,
    options?: { messageOverride?: string }
  ): Promise<void> {
    await this.ensureAIEnabled();
    const body = {
      prompt: request.prompt,
      tone: request.tone,
      templateType: request.templateType,
      messageOverride: options?.messageOverride ?? undefined,
    };
    this._debugLogRequest("/api/ai/email-template/stream", body);
    const response = await this._httpClient.postStream(
      "/api/ai/email-template/stream",
      body
    );
    if (!response.ok || response.status !== 200) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`Server returned ${response.status}: ${errorText}`);
    }
    if (!response.body) {
      throw new Error("Response body is null");
    }
    await this._consumeStreamResponse(response, onEvent);
  }

  /**
   * Consume an SSE stream response and invoke onEvent for each parsed event.
   * Shared by streamMessage and streamEmailTemplateGeneration.
   * Aborting the signal the stream fetch was created with makes reader.read()
   * reject with AbortError; this method itself needs no signal reference.
   */
  private async _consumeStreamResponse(
    response: Response,
    onEvent: (event: StreamEvent) => void
  ): Promise<void> {
    for await (const event of this._iterateStreamEvents(response)) {
      onEvent(event);
    }
  }

  /**
   * Stage B §7: native iteration of the legacy SSE event stream. Cancelling
   * iteration cancels the owned body and releases the reader lock.
   */
  private async *_iterateStreamEvents(
    response: Response
  ): AsyncGenerator<StreamEvent, void, void> {
    if (!response.body) {
      throw new Error("Response body is null");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent: Partial<StreamEvent> = {};

    try {
      let streamActive = true;
      while (streamActive) {
        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await reader.read();
        } catch (readError: unknown) {
          if (
            readError instanceof Error &&
            (readError.name === "AbortError" ||
              (readError instanceof DOMException &&
                readError.name === "AbortError"))
          ) {
            streamActive = false;
            throw readError;
          }
          throw readError;
        }
        const { done, value } = result;
        if (done) {
          streamActive = false;
          continue;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmedLine = line.trim();
          // Blank line terminates one SSE message; emit every complete event in
          // this chunk (do not cap at one per read — that dropped tool_call etc.
          // after plan_created when the server flushed multiple events together).
          if (!trimmedLine) {
            if (currentEvent.event && currentEvent.data) {
              yield {
                event: currentEvent.event,
                data: currentEvent.data,
              } as StreamEvent;
              currentEvent = {};
            }
            continue;
          }
          if (trimmedLine.startsWith("{")) {
            try {
              const jsonStr = trimmedLine.includes("'")
                ? pythonDictToJson(trimmedLine)
                : trimmedLine;
              const event: StreamEvent = JSON.parse(jsonStr);
              yield event;
              continue;
            } catch {
              // fall through to SSE parsing
            }
          }
          if (trimmedLine.startsWith("event:")) {
            const eventType = trimmedLine.substring(6).trim();
            currentEvent.event = eventType as StreamEventType;
          } else if (trimmedLine.startsWith("data:")) {
            const dataStr = trimmedLine.substring(5).trim();
            if (
              dataStr === "pong" ||
              (!dataStr.startsWith("{") && !dataStr.startsWith("["))
            ) {
              continue;
            }
            try {
              currentEvent.data = JSON.parse(dataStr);
            } catch (error) {
              try {
                const jsonStr =
                  dataStr.startsWith("{") && dataStr.includes("'")
                    ? pythonDictToJson(dataStr)
                    : dataStr;
                currentEvent.data = JSON.parse(jsonStr);
              } catch {
                // ignore parse errors
              }
            }
          }
        }
      }
      if (currentEvent.event && currentEvent.data) {
        yield currentEvent as StreamEvent;
      }
      if (buffer.trim() && buffer.trim().startsWith("{")) {
        try {
          const bufferStr = buffer.trim();
          const jsonStr = bufferStr.includes("'")
            ? pythonDictToJson(bufferStr)
            : bufferStr;
          const event: StreamEvent = JSON.parse(jsonStr);
          yield event;
        } catch {
          // ignore
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Get available chat models from remote server
   *
   * @returns Promise resolving to available models response
   * @throws {Error} When network request fails
   *
   * @example
   * ```typescript
   * const models = await api.getAvailableModels();
   * if (models.status) {
   *   console.log('Available models:', models.data.models);
   *   console.log('Default model:', models.data.default_model);
   * }
   * ```
   */
  async getAvailableModels(): Promise<
    CommonApiresp<AvailableChatModelsResponse>
  > {
    return this._httpClient.get("/api/ai/chat/models");
  }

  /**
   * Test connection to remote AI chat service
   *
   * @returns Promise resolving to boolean indicating service availability
   * @throws {Error} When network request fails
   *
   * @example
   * ```typescript
   * const isOnline = await api.testConnection();
   * if (isOnline.status) {
   *   console.log('AI chat service is available');
   * }
   * ```
   */
  async testConnection(): Promise<CommonApiresp<boolean>> {
    return this._httpClient.get("/api/ai/chat/healthcheck");
  }

  /**
   * Batch generate keywords from seed keywords
   *
   * Sends multiple keyword generation requests in a single batch to the remote server.
   * Each request item contains seed keywords and configuration for keyword generation.
   *
   * @param requests - Array of keyword generation requests
   * @returns Promise resolving to batch keyword generation response
   * @throws {Error} When network request fails
   *
   * @example
   * ```typescript
   * const response = await api.batchGenerateKeywords([
   *   {
   *     seed_keywords: ["cloud storage"],
   *     config: {
   *       num_keywords: 15,
   *       keyword_type: "seo"
   *     }
   *   },
   *   {
   *     seed_keywords: ["file sharing"],
   *     config: {
   *       num_keywords: 15,
   *       keyword_type: "seo"
   *     }
   *   }
   * ]);
   * if (response.status && response.data) {
   *   console.log('Generated keywords:', response.data.keywords);
   *   console.log('Seed keywords:', response.data.seed_keywords);
   *   console.log('Total keywords:', response.data.total_keywords);
   * }
   * ```
   */
  async batchGenerateKeywords(
    requests: BatchKeywordGenerationRequestItem[]
  ): Promise<CommonApiresp<BatchKeywordGenerationResponse>> {
    await this.ensureAIEnabled();
    this._debugLogRequest("/api/ai/keywords/generate/batch", requests);
    const raw = await this._httpClient.postJson<
      CommonApiresp<BatchKeywordGenerationResponse>
    >("/api/ai/keywords/generate/batch", requests);

    // Phase 5: validate + strip unknown fields at the API boundary.
    if (raw.status && raw.data) {
      const parsed = batchKeywordGenerationResponseSchema().safeParse(raw.data);
      if (parsed.success) {
        return {
          status: true,
          msg: raw.msg,
          data: parsed.data as BatchKeywordGenerationResponse,
          code: raw.code,
        };
      }
      return {
        status: false,
        msg: `Backend response schema invalid: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
        data: undefined,
        code: raw.code,
      };
    }
    return raw;
  }

  /**
   * Analyze whether a website is a target customer
   *
   * Analyzes website content against client business description to determine
   * if the website represents a potential target customer.
   *
   * @param request - Website analysis request containing website content, client business, and optional temperature
   * @returns Promise resolving to website analysis response
   * @throws {Error} When network request fails
   *
   * @example
   * ```typescript
   * const response = await api.analyzeWebsite({
   *   website_content: "# TechInsights - Technology Blog\n\n## Mission\n...",
   *   client_business: "We are a content marketing agency...",
   *   temperature: 0.7
   * });
   * if (response.status && response.data) {
   *   console.log('Industry:', response.data.industry);
   *   console.log('Match score:', response.data.match_score);
   *   console.log('Reasoning:', response.data.reasoning);
   * }
   * ```
   */
  async analyzeWebsite(
    request: WebsiteAnalysisRequest
  ): Promise<CommonApiresp<WebsiteAnalysisResponse>> {
    await this.ensureAIEnabled();
    const data: WebsiteAnalysisRequest = {
      website_content: request.website_content,
      client_business: request.client_business,
    };

    // Only include temperature if specified
    if (request.temperature !== undefined) {
      data.temperature = request.temperature;
    }

    this._debugLogRequest("/api/ai/website/analyze", data);
    return this._httpClient.postJson("/api/ai/website/analyze", data);
  }

  /**
   * Send tool execution results to continue the AI response (SSE)
   *
   * Sends results of previously requested tool calls to the AI server and
   * streams the assistant's continued response as SSE.
   *
   * @param conversationId - Conversation identifier to continue
   * @param toolResults - Array of tool execution results
   * @param onEvent - Callback to receive parsed SSE events
   * @param clientTools - Optional client tool definitions to include
   * @param threadId - Optional thread ID for plan execution
   * @param options - Optional abort signal to cancel the stream
   */
  async streamContinueWithToolResults(
    conversationId: string,
    toolResults: ToolExecutionResult[],
    onEvent: (event: StreamEvent) => void,
    clientTools?: ToolFunction[],
    threadId?: string,
    options?: { signal?: AbortSignal }
  ): Promise<void> {
    await this.ensureAIEnabled();
    const data: ContinueRequestData = {
      conversation_id: conversationId,
      tool_results: toolResults,
    };
    if (clientTools && clientTools.length > 0) {
      data.client_tools = clientTools;
    }
    if (threadId) {
      data.thread_id = threadId;
    }

    const fetchOptions: RequestInit = {};
    if (options?.signal) {
      fetchOptions.signal = options.signal;
    }

    this._debugLogRequest("/api/ai/ask/continue", data);
    const response = await this._httpClient.postStream(
      "/api/ai/ask/continue",
      data,
      fetchOptions
    );

    if (!response.ok || response.status !== 200) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`Server returned ${response.status}: ${errorText}`);
    }
    if (!response.body) {
      throw new Error("Response body is null");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent: Partial<StreamEvent> = {};

    try {
      let streamActive = true;
      while (streamActive) {
        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await reader.read();
        } catch (readError: unknown) {
          if (
            readError instanceof Error &&
            (readError.name === "AbortError" ||
              (readError instanceof DOMException &&
                readError.name === "AbortError"))
          ) {
            throw readError;
          }
          throw readError;
        }
        const { done, value } = result;
        if (done) {
          streamActive = false;
          continue;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmedLine = line.trim();
          if (!trimmedLine) {
            if (currentEvent.event && currentEvent.data) {
              onEvent(currentEvent as StreamEvent);
              currentEvent = {};
            }
            continue;
          }

          if (trimmedLine.startsWith("{")) {
            try {
              const jsonStr = trimmedLine.includes("'")
                ? pythonDictToJson(trimmedLine)
                : trimmedLine;
              const event: StreamEvent = JSON.parse(jsonStr);
              onEvent(event);
              continue;
            } catch {
              // fall through to SSE parsing
            }
          }

          if (trimmedLine.startsWith("event:")) {
            const eventType = trimmedLine.substring(6).trim();
            currentEvent.event = eventType as StreamEventType;
          } else if (trimmedLine.startsWith("data:")) {
            const dataStr = trimmedLine.substring(5).trim();
            if (
              dataStr === "pong" ||
              (!dataStr.startsWith("{") && !dataStr.startsWith("["))
            ) {
              continue;
            }
            try {
              currentEvent.data = JSON.parse(dataStr);
            } catch (error) {
              console.error(
                "Error parsing event data:",
                error,
                "Data:",
                dataStr
              );
              try {
                const jsonStr =
                  dataStr.startsWith("{") && dataStr.includes("'")
                    ? pythonDictToJson(dataStr)
                    : dataStr;
                currentEvent.data = JSON.parse(jsonStr);
              } catch (err) {
                console.error(
                  "Error parsing event data:",
                  err,
                  "Data:",
                  dataStr
                );
              }
            }
          }
        }
      }

      if (currentEvent.event && currentEvent.data) {
        onEvent(currentEvent as StreamEvent);
      }

      if (buffer.trim() && buffer.trim().startsWith("{")) {
        try {
          const bufferStr = buffer.trim();
          const jsonStr = bufferStr.includes("'")
            ? pythonDictToJson(bufferStr)
            : bufferStr;
          const event: StreamEvent = JSON.parse(jsonStr);
          onEvent(event);
        } catch (error) {
          console.error("Error parsing final stream event:", error);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Extract contact information from web page content using AI
   *
   * Sends page content, URL, entity name, and screenshot to the remote AI server
   * which handles the prompt and extraction logic server-side.
   *
   * @param pageContent - Text content of the web page
   * @param url - URL of the web page
   * @param entityName - Optional name of the entity/company
   * @param screenshot - Optional base64-encoded screenshot of the page for visual context.
   *   Accepts either a raw base64-encoded string (auto-wrapped as PNG data URI)
   *   or a full data URI (e.g., 'data:image/png;base64,...').
   * @returns Promise resolving to extracted contact information
   * @throws {Error} When network request fails
   *
   * @example
   * ```typescript
   * // With raw base64 string (auto-wrapped as data:image/png;base64,...)
   * const response = await api.extractContactInfo(
   *   'Company Name\nEmail: info@example.com\nPhone: 555-1234',
   *   'https://example.com/contact',
   *   'Example Company',
   *   'iVBORw0KGgo...'
   * );
   *
   * // With full data URI
   * const response2 = await api.extractContactInfo(
   *   'Company Name\nEmail: info@example.com\nPhone: 555-1234',
   *   'https://example.com/contact',
   *   'Example Company',
   *   'data:image/png;base64,iVBORw0KGgo...'
   * );
   * if (response.status && response.data) {
   *   console.log('Emails:', response.data.emails);
   *   console.log('Phones:', response.data.phones);
   *   console.log('Address:', response.data.address);
   * }
   * ```
   */
  async extractContactInfo(
    pageContent: string,
    url: string,
    entityName?: string,
    screenshot?: string
  ): Promise<CommonApiresp<ContactExtractionResponse>> {
    await this.ensureAIEnabled();

    // Validate page content size
    this.validatePageSize(pageContent);

    // Validate screenshot format if provided
    if (screenshot) {
      this.validateScreenshot(screenshot);
    }

    let content = pageContent;
    let screen: string | undefined = screenshot;
    let estimated =
      content.length +
      (screen ? screen.length : 0) +
      SCRAPE_BODY_OVERHEAD_BYTES;
    if (estimated > MAX_SCRAPE_REQUEST_BODY_BYTES) {
      screen = undefined;
      estimated = content.length + SCRAPE_BODY_OVERHEAD_BYTES;
    }
    if (estimated > MAX_SCRAPE_REQUEST_BODY_BYTES) {
      const maxPage =
        MAX_SCRAPE_REQUEST_BODY_BYTES - SCRAPE_BODY_OVERHEAD_BYTES;
      if (maxPage > 0 && content.length > maxPage) {
        content = content.substring(0, maxPage - 20) + "\n<!-- truncated -->";
      }
    }

    const data: ContactExtractionRequest = {
      page_content: content,
      url: url,
    };

    if (entityName) {
      data.entity_name = entityName;
    }

    if (screen) {
      // Auto-wrap raw base64-encoded string as PNG data URI
      data.screenshot = screen.startsWith("data:")
        ? screen
        : `data:image/png;base64,${screen}`;
    }

    this._debugLogRequest("/api/ai/contact/extract", data);
    return this._httpClient.postJson("/api/ai/contact/extract", data);
  }

  /**
   * Upload a screenshot for scrape assist/observe. Returns screenshot_id to pass to scrapeAssist/scrapeObserve.
   * Use this when the screenshot is large to avoid oversized request bodies.
   */
  async uploadScrapeScreenshot(
    screenshot: string,
    ttlSeconds?: number
  ): Promise<CommonApiresp<ScreenshotUploadResponse>> {
    await this.ensureAIEnabled();
    if (screenshot) {
      this.validateScreenshot(screenshot);
    }
    const body: { screenshot: string; ttl_seconds?: number } = {
      screenshot: screenshot.startsWith("data:")
        ? screenshot
        : `data:image/png;base64,${screenshot}`,
    };
    if (ttlSeconds != null) {
      body.ttl_seconds = ttlSeconds;
    }
    this._debugLogRequest("/api/ai/scrape/screenshot/upload", body);
    return this._httpClient.postJson("/api/ai/scrape/screenshot/upload", body);
  }

  /**
   * Request AI-powered scraping guidance when a scraping step fails.
   * The AI server analyzes the page and suggests alternative selectors or actions.
   * Pass screenshotId when screenshot was uploaded via uploadScrapeScreenshot to avoid large body.
   */
  async scrapeAssist(params: {
    pageContent: string;
    pageUrl: string;
    screenshot?: string;
    screenshotId?: string;
    stepContext: string;
    errorInfo: string;
    platformName: string;
    selectorsTried: Record<string, string>;
  }): Promise<CommonApiresp<ScrapeAssistResponse>> {
    await this.ensureAIEnabled();

    // Validate page content size
    this.validatePageSize(params.pageContent);

    // Validate screenshot format if provided (and not using screenshotId)
    if (params.screenshot && !params.screenshotId) {
      this.validateScreenshot(params.screenshot);
    }

    // Sanitize error info to remove sensitive information
    const sanitizedErrorInfo = this.sanitizeErrorInfo(params.errorInfo);

    let pageContent = params.pageContent;
    let screenshot: string | undefined = params.screenshotId
      ? undefined
      : params.screenshot;
    let estimated =
      pageContent.length +
      (screenshot ? screenshot.length : 0) +
      SCRAPE_BODY_OVERHEAD_BYTES;
    if (estimated > MAX_SCRAPE_REQUEST_BODY_BYTES) {
      screenshot = undefined;
      estimated = pageContent.length + SCRAPE_BODY_OVERHEAD_BYTES;
    }
    if (estimated > MAX_SCRAPE_REQUEST_BODY_BYTES) {
      const maxPage =
        MAX_SCRAPE_REQUEST_BODY_BYTES - SCRAPE_BODY_OVERHEAD_BYTES;
      if (maxPage > 0 && pageContent.length > maxPage) {
        pageContent =
          pageContent.substring(0, maxPage - 20) + "\n<!-- truncated -->";
      }
    }

    const data: ScrapeAssistRequest = {
      page_content: pageContent,
      page_url: params.pageUrl,
      step_context: params.stepContext,
      error_info: sanitizedErrorInfo,
      platform_name: params.platformName,
      selectors_tried: params.selectorsTried,
    };

    if (params.screenshotId) {
      data.screenshot_id = params.screenshotId;
    } else if (screenshot) {
      data.screenshot = screenshot.startsWith("data:")
        ? screenshot
        : `data:image/png;base64,${screenshot}`;
    }

    this._debugLogRequest("/api/ai/scrape/assist", data);
    return this._httpClient.postJson("/api/ai/scrape/assist", data);
  }

  /**
   * Observe-and-plan: get executable actions or status (goal_achieved / give_up) for the observe-execute loop.
   * Pass screenshotId when screenshot was uploaded via uploadScrapeScreenshot to avoid large body.
   */
  async scrapeObserve(params: {
    sessionId?: string | null;
    pageContent: string;
    pageUrl: string;
    screenshot?: string;
    screenshotId?: string;
    goal: string;
    platformName?: string;
    selectorsAvailable?: Record<string, string>;
    previousActionResults?: ActionResult[];
    iteration?: number;
    maxIterations?: number;
    goalContext?: string;
    stepContext?: string;
    errorInfo?: string;
  }): Promise<CommonApiresp<ObserveResponse>> {
    await this.ensureAIEnabled();
    this.validatePageSize(params.pageContent);
    if (params.screenshot && !params.screenshotId) {
      this.validateScreenshot(params.screenshot);
    }

    let pageContent = params.pageContent;
    let screenshot: string | undefined = params.screenshotId
      ? undefined
      : params.screenshot;
    let estimated =
      pageContent.length +
      (screenshot ? screenshot.length : 0) +
      SCRAPE_BODY_OVERHEAD_BYTES;
    if (estimated > MAX_SCRAPE_REQUEST_BODY_BYTES) {
      screenshot = undefined;
      estimated = pageContent.length + SCRAPE_BODY_OVERHEAD_BYTES;
    }
    if (estimated > MAX_SCRAPE_REQUEST_BODY_BYTES) {
      const maxPage =
        MAX_SCRAPE_REQUEST_BODY_BYTES - SCRAPE_BODY_OVERHEAD_BYTES;
      if (maxPage > 0 && pageContent.length > maxPage) {
        pageContent =
          pageContent.substring(0, maxPage - 20) + "\n<!-- truncated -->";
      }
    }

    const data: ObserveRequest = {
      page_content: pageContent,
      page_url: params.pageUrl,
      goal: params.goal,
      platform_name: params.platformName,
      selectors_available: params.selectorsAvailable,
      previous_action_results: params.previousActionResults,
      iteration: params.iteration ?? 0,
    };
    if (params.sessionId != null && params.sessionId !== "") {
      data.session_id = params.sessionId;
    }
    if (params.screenshotId) {
      data.screenshot_id = params.screenshotId;
    } else if (screenshot) {
      data.screenshot = screenshot.startsWith("data:")
        ? screenshot
        : `data:image/png;base64,${screenshot}`;
    }
    if (params.maxIterations != null) {
      data.max_iterations = params.maxIterations;
    }
    if (params.goalContext != null && params.goalContext !== "") {
      data.goal_context = params.goalContext;
    }
    if (params.stepContext != null && params.stepContext !== "") {
      data.step_context = params.stepContext;
    }
    if (params.errorInfo != null && params.errorInfo !== "") {
      data.error_info = params.errorInfo;
    }
    this._debugLogRequest("/api/ai/scrape/observe", data);
    return this._httpClient.postJson("/api/ai/scrape/observe", data);
  }

  /**
   * Mark an observe-execute session complete (clear server-side session).
   */
  async scrapeComplete(
    sessionId: string,
    success = true
  ): Promise<CommonApiresp<unknown>> {
    await this.ensureAIEnabled();
    const payload = { session_id: sessionId, success };
    this._debugLogRequest("/api/ai/scrape/complete", payload);
    return this._httpClient.postJson("/api/ai/scrape/complete", payload);
  }

  /**
   * Call the AI server's Puppeteer recovery API (POST /api/ai/puppeteer/recovery) to get suggested recovery actions.
   * Sends page state (HTML, error, optional screenshot, etc.) and returns structured actions.
   */
  async sendPuppeteerRecovery(
    request: AIRecoveryRequest
  ): Promise<CommonApiresp<PuppeteerRecoveryResponseData>> {
    await this.ensureAIEnabled();

    const data: Record<string, unknown> = {
      request_id: request.requestId,
      operation: request.operation,
      search_engine: request.searchEngine,
      current_url: request.currentUrl,
      page_title: request.pageTitle ?? "",
      error_message: request.errorMessage,
      attempted_selectors: request.attemptedSelectors ?? [],
      html_sample: request.htmlSample,
    };

    if (request.accessibilityTree) {
      data.accessibility_tree = request.accessibilityTree;
    }
    if (request.keyword) {
      data.keyword = request.keyword;
    }
    if (request.screenshot) {
      data.screenshot = request.screenshot.startsWith("data:")
        ? request.screenshot
        : `data:image/png;base64,${request.screenshot}`;
    }

    this._debugLogRequest("/api/ai/puppeteer/recovery", { data });
    return this._httpClient.postJson("/api/ai/puppeteer/recovery", {
      data,
    });
  }

  // ==================== OpenAI-Compatible API Methods ====================

  /**
   * List available models from the AI server.
   * GET /api/ai/v1/models
   *
   * The server returns a custom shape:
   * `{ models: [{ name, available, max_tokens, context_size, description }], default_model, total_count }`
   * which we normalize into the OpenAI-compatible `OpenAIModelsResponse`
   * so the rest of the app can keep treating `data[].id` as the model id and
   * read context-window size from `context_size`/`context_window`/`context_length`.
   *
   * Falls back to the legacy `/api/ai/chat/models` endpoint when the primary
   * endpoint is not found (e.g. older server builds).
   *
   * @returns Promise resolving to models list in OpenAI format
   */
  async listOpenAIModels(): Promise<OpenAIModelsResponse> {
    if (!process.env.WORKER_TYPE) {
      const resolved = (await this.getProviderResolver()).resolveForChat();
      // Narrow to the success union first — ChatProviderDenial has no `kind`.
      if (resolved.canUse && resolved.kind === "local") {
        return this.localClient(resolved.config, resolved.apiKey).listModels();
      }
      return this.listOpenAIModelsHosted();
    }
    return this.listOpenAIModelsHosted();
  }

  /**
   * N01 (design §9.2): probe the hosted decision capability endpoint
   * (`GET /api/ai/v1/decision-models`). A 404 means an older server
   * WITHOUT the decision contract — hosted acceleration is honestly
   * unavailable (D-AC-11); any other transport failure THROWS so the
   * caller can distinguish.
   */
  async probeDecisionModels(options?: {
    signal?: AbortSignal;
  }): Promise<{
    advertised: boolean;
    operations?: string[];
    maxCandidates?: number;
    deadlineDefaultMs?: number;
    deadlineHardMs?: number;
    templateRevision?: string | null;
  }> {
    try {
      const raw = await this._httpClient.get<Record<string, unknown>>(
        "/api/ai/v1/decision-models",
        { signal: options?.signal }
      );
      const rawOps = (raw as { operations?: unknown }).operations;
      const operations = Array.isArray(rawOps)
        ? (rawOps.filter((o) => typeof o === "string") as string[])
        : undefined;
      const record = raw as Record<string, unknown>;
      return {
        advertised: true,
        ...(operations ? { operations } : {}),
        ...(typeof record.max_candidates === "number"
          ? { maxCandidates: record.max_candidates }
          : {}),
        ...(typeof record.deadline_default_ms === "number"
          ? { deadlineDefaultMs: record.deadline_default_ms }
          : {}),
        ...(typeof record.deadline_hard_ms === "number"
          ? { deadlineHardMs: record.deadline_hard_ms }
          : {}),
        ...(typeof record.template_revision === "string"
          ? { templateRevision: record.template_revision }
          : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/\b404\b|not[_ ]found/i.test(message)) {
        return { advertised: false };
      }
      throw error;
    }
  }

  /**
   * N01 (design §9.2): submit a canonical v1 decision envelope to
   * `/api/ai/v1/decisions` over the existing authenticated transport.
   */
  async postDecisionEnvelope(
    body: unknown,
    options?: { signal?: AbortSignal }
  ): Promise<unknown> {
    return await this._httpClient.postJson("/api/ai/v1/decisions", body, {
      signal: options?.signal,
    });
  }

  /** Hosted aiFetchly model listing, wrapped in dev's model-list retry policy. */
  private async listOpenAIModelsHosted(): Promise<OpenAIModelsResponse> {
    return this.withModelListRetry(async () => {
      try {
        const raw = await this._httpClient.get("/api/ai/v1/models");
        return this.normalizeModelsResponse(raw);
      } catch (error) {
        if (!this.isNotFoundError(error)) {
          throw error;
        }
        const legacyModels = await this._httpClient.get("/api/ai/chat/models");
        return this.normalizeLegacyModelsResponse(legacyModels);
      }
    });
  }

  private async withModelListRetry<T>(operation: () => Promise<T>): Promise<T> {
    let attempt = 1;
    try {
      return await operation();
    } catch (error) {
      let lastError: unknown = error;
      while (
        attempt < MODEL_LIST_RETRY_MAX_ATTEMPTS &&
        this.isRetryableModelListError(lastError)
      ) {
        await this.sleepWithAbort(this.computeModelListRetryDelay(attempt));
        attempt += 1;
        try {
          return await operation();
        } catch (retryError) {
          lastError = retryError;
        }
      }
      throw lastError;
    }
  }

  private computeModelListRetryDelay(attempt: number): number {
    return MODEL_LIST_RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
  }

  private isRetryableModelListError(error: unknown): boolean {
    if (this.isNotFoundError(error)) {
      return false;
    }

    const status = this.getErrorStatus(error);
    if (typeof status === "number") {
      return status === 0 || status === 429 || (status >= 500 && status < 600);
    }

    if (!(error instanceof Error)) {
      return false;
    }

    const text = `${error.name} ${error.message}`.toLowerCase();
    return (
      text.includes("network") ||
      text.includes("fetch failed") ||
      text.includes("failed to fetch") ||
      text.includes("timeout") ||
      text.includes("timed out") ||
      text.includes("econnrefused") ||
      text.includes("econnreset") ||
      text.includes("enotfound") ||
      text.includes("etimedout") ||
      text.includes("socket hang up") ||
      text.includes("too many requests") ||
      text.includes("internal server error") ||
      text.includes("bad gateway") ||
      text.includes("service unavailable") ||
      text.includes("gateway timeout")
    );
  }

  private getErrorStatus(error: unknown): number | undefined {
    if (!this.isRecord(error)) {
      return undefined;
    }
    const status = error.status ?? error.statusCode;
    return typeof status === "number" ? status : undefined;
  }

  /**
   * Normalize the AI server's model-listing response into the canonical
   * OpenAI-compatible shape. Handles three input shapes defensively:
   *   1. New server format: `{ models: [...], default_model, total_count }`
   *      where each entry has `name` and `context_size`.
   *   2. OpenAI format (pass-through): `{ object, data: [...] }`.
   *   3. Anything else → empty list.
   *
   * `name` becomes `id` because the server uses `name` as the model identifier
   * in chat-completion requests. `context_size` is preserved so the frontend
   * context-usage badge can read it directly.
   */
  private normalizeModelsResponse(response: unknown): OpenAIModelsResponse {
    if (!this.isRecord(response)) {
      return { object: "list", data: [] };
    }
    // Pass-through when already OpenAI-shaped.
    if (Array.isArray((response as { data?: unknown }).data)) {
      const obj = response as { object?: unknown; data: unknown[] };
      const passthrough: OpenAIModelsResponse = {
        object: typeof obj.object === "string" ? obj.object : "list",
        data: (obj.data as OpenAIModel[]).map((model) => {
          if (!model || typeof model.id !== "string") return model;
          if (typeof model.supports_reasoning_effort === "boolean") return model;
          const id = model.id.toLowerCase();
          return {
            ...model,
            // Infer capability only for older servers that omit the field.
            supports_reasoning_effort:
              model.supports_reasoning !== false &&
              ["openai", "modelscope", "bailian", "custom"].includes(model.owned_by) &&
              /(?:^|\/)(?:gpt-5|o[1-4])(?:[.-]|$)/.test(id) &&
              !/deepseek|reasoner/.test(id),
          };
        }),
      };
      const defaultModel = this.getStringField(response, "default_model");
      if (defaultModel) {
        passthrough.default_model = defaultModel;
      }
      const smallModel = this.extractSmallModelCapability(response);
      if (smallModel) {
        passthrough.small_model = smallModel;
      }
      return passthrough;
    }
    const modelsRaw = (response as { models?: unknown }).models;
    if (!Array.isArray(modelsRaw)) {
      return { object: "list", data: [] };
    }
    const data: OpenAIModel[] = [];
    for (const entry of modelsRaw) {
      if (!this.isRecord(entry)) continue;
      const name = this.getStringField(entry, "name");
      if (!name) continue;
      const contextSize = this.getNumberField(entry, "context_size");
      const maxTokens = this.getNumberField(entry, "max_tokens");
      const model: OpenAIModel = {
        id: name,
        object: "model",
        created: 0,
        owned_by: "ai-server",
      };
      if (typeof contextSize === "number" && contextSize > 0) {
        model.context_size = contextSize;
      }
      if (typeof maxTokens === "number" && maxTokens > 0) {
        model.max_tokens = maxTokens;
      }
      const isFreeRaw = (entry as { is_free?: unknown }).is_free;
      if (typeof isFreeRaw === "boolean") {
        model.is_free = isFreeRaw;
      }
      data.push(model);
    }
    const defaultModel = this.getStringField(response, "default_model");
    const result: OpenAIModelsResponse = { object: "list", data };
    if (defaultModel) {
      result.default_model = defaultModel;
    }
    const smallModel = this.extractSmallModelCapability(response);
    if (smallModel) {
      result.small_model = smallModel;
    }
    return result;
  }

  /**
   * Validate the optional `small_model` capability metadata. Malformed
   * payloads (non-boolean `available`, non-numeric sizes) are dropped
   * entirely so downstream routing never trusts a half-parsed capability.
   */
  private extractSmallModelCapability(
    response: Record<string, unknown>
  ): OpenAISmallModelCapability | undefined {
    const raw = response.small_model;
    if (!this.isRecord(raw)) return undefined;
    if (typeof raw.available !== "boolean") return undefined;
    return {
      available: raw.available,
      ...(typeof raw.resolved_model === "string" && raw.resolved_model
        ? { resolved_model: raw.resolved_model }
        : {}),
      ...(typeof raw.context_size === "number" &&
      Number.isFinite(raw.context_size) &&
      raw.context_size > 0
        ? { context_size: raw.context_size }
        : {}),
      ...(typeof raw.max_tokens === "number" &&
      Number.isFinite(raw.max_tokens) &&
      raw.max_tokens > 0
        ? { max_tokens: raw.max_tokens }
        : {}),
    };
  }

  /**
   * Titles B04 (design §8.3): hosted-PINNED completion. Entitlement is
   * verified here and the request goes directly to the hosted transport —
   * the global provider is never re-resolved, so a concurrent mode switch
   * cannot reroute an in-flight title request to a custom endpoint (where
   * the "small" alias would silently become that provider's default model).
   */
  async openAIChatCompletionHostedPinned(
    request: OpenAIChatCompletionRequest,
    options?: { signal?: AbortSignal }
  ): Promise<OpenAIChatCompletionResponse> {
    (await this.getProviderResolver()).ensureHostedAIEnabled();
    return this.openAIChatCompletionHosted(request, options);
  }

  /**
   * Non-streaming chat completion using the OpenAI-compatible API.
   * POST /v1/chat/completions (stream: false or omitted)
   *
   * T04 (NFR-02/04, AC-24): `options.signal` is the caller's abort handle.
   * The checker dispatch (QualitativeEvaluator) threads a per-dispatch
   * AbortController linked to the turn/run signal + a checker deadline
   * through this param so a Stop or a hanging provider stall cannot hold the
   * verification gate. The signal propagates to the local provider's
   * `fetchWithResponseTimeout` (caller-abort preserved) and to the hosted
   * `postJson` fetch. Entitlement is re-checked at the start of every call
   * (including retries) via `resolveForChat()` / `ensureAIEnabled()` (NFR-04).
   *
   * @param request - Chat completion request with messages and optional parameters
   * @param options - Optional abort signal for cancellation/deadline propagation
   * @returns Promise resolving to chat completion response
   */
  async openAIChatCompletion(
    request: OpenAIChatCompletionRequest,
    options?: { signal?: AbortSignal }
  ): Promise<OpenAIChatCompletionResponse> {
    if (!process.env.WORKER_TYPE) {
      const resolved = (await this.getProviderResolver()).resolveForChat();
      if (!resolved.canUse) {
        throw new Error(resolved.message);
      }
      if (resolved.kind === "local") {
        return this.localClient(resolved.config, resolved.apiKey).complete(
          request,
          { signal: options?.signal }
        );
      }
      return this.openAIChatCompletionHosted(request, options);
    }
    await this.ensureAIEnabled();
    return this.openAIChatCompletionHosted(request, options);
  }

  /**
   * Copy the opt-in reasoning request onto a hosted payload. Local providers
   * omit this field (strict OpenAI-compatible servers 400 on it). The hosted
   * server uses it as the gate for emitting reasoning_delta / reasoning_content.
   */
  private copyEnabledReasoningOption(
    request: OpenAIChatCompletionRequest,
    data: OpenAIChatCompletionRequest
  ): void {
    if (!request.reasoning?.enabled) {
      return;
    }
    data.reasoning = {
      enabled: true,
      ...(request.reasoning.effort
        ? { effort: request.reasoning.effort }
        : {}),
      ...(request.reasoning.summary || !request.reasoning.effort
        ? { summary: request.reasoning.summary ?? "auto" }
        : {}),
    };
  }

  /**
   * Hosted aiFetchly non-streaming completion. T04: `options.signal`
   * propagates to both `postJson` calls (initial + small-model 404 retry)
   * so a caller abort (Stop / checker deadline) cancels the in-flight fetch.
   */
  private async openAIChatCompletionHosted(
    request: OpenAIChatCompletionRequest,
    options?: { signal?: AbortSignal }
  ): Promise<OpenAIChatCompletionResponse> {
    const data: OpenAIChatCompletionRequest = {
      messages: request.messages,
      stream: false,
    };
    if (request.model) {
      data.model = request.model;
    }
    if (request.temperature !== undefined) {
      data.temperature = request.temperature;
    }
    if (request.max_tokens !== undefined) {
      data.max_tokens = request.max_tokens;
    }
    if (request.tools && request.tools.length > 0) {
      data.tools = request.tools;
    }
    if (request.tool_choice !== undefined) {
      data.tool_choice = request.tool_choice;
    }
    if (request.stop !== undefined) {
      data.stop = request.stop;
    }
    if (request.user !== undefined) {
      data.user = request.user;
    }
    if (request.response_format !== undefined) {
      data.response_format = request.response_format;
    }
    this.copyEnabledReasoningOption(request, data);
    this._debugLogRequest("/api/ai/v1/chat/completions", data, {
      purpose: request.requestPurpose,
    });
    // B13: when the caller supplied a per-call budget, bound both the
    // response-headers phase AND the response-body phase by passing an
    // AbortSignal to postJson. postJson spreads options into _fetchJSON →
    // fetch(baseUrl + endpoint, {...options, headers}); per the fetch spec an
    // AbortSignal aborts body reads too, and _fetchJSON awaits res.json() —
    // so a hosted provider that sends headers then stalls mid-body still
    // aborts within the budget. The timer fires once after callBudgetMs; the
    // resulting AbortError propagates as a thrown error the generation
    // service wraps into LlmTransportError (same envelope as the local path).
    // The small-model 404 retry shares the same signal so the aggregate
    // budget spans both attempts. Streaming is NOT altered here —
    // openAIChatCompletionStreamHosted honors the caller signal separately
    // and must not get a short body timeout.
    if (request.callBudgetMs !== undefined) {
      const controller = new AbortController();
      // T04: link the caller's signal into the B13 budget controller so an
      // external abort (Stop / checker deadline) cancels the budgeted fetch
      // immediately instead of waiting out the remaining budget. The listener
      // lives only for this call (detached in the finally below).
      const callerSignal = options?.signal;
      const abortFromCaller = (): void => controller.abort();
      if (callerSignal !== undefined) {
        if (callerSignal.aborted) {
          controller.abort();
        } else {
          callerSignal.addEventListener("abort", abortFromCaller, {
            once: true,
          });
        }
      }
      const timer = setTimeout(() => controller.abort(), request.callBudgetMs);
      try {
        return await this.withCompletionConnectRetry(
          () =>
            this.postHostedCompletionWithSmallModelRetry(
              request,
              data,
              controller.signal
            ),
          controller.signal
        );
      } finally {
        clearTimeout(timer);
        if (callerSignal !== undefined) {
          callerSignal.removeEventListener("abort", abortFromCaller);
        }
      }
    }
    // No per-call budget: the caller signal threads through to postJson
    // directly so an external abort still cancels the in-flight fetch (T04).
    return await this.withCompletionConnectRetry(
      () =>
        this.postHostedCompletionWithSmallModelRetry(
          request,
          data,
          options?.signal
        ),
      options?.signal
    );
  }

  /**
   * Bounded auto-retry wrapper for the hosted NON-streaming completion:
   * re-runs `operation` a few times when it fails with a pure CONNECTION
   * failure (no response ever received), so a transiently unreachable AI
   * server recovers automatically instead of surfacing "Could not connect
   * to the AI server." on the first attempt. The streaming path already
   * retries the identical condition via
   * {@link openAIChatCompletionStreamEventsHosted}; HTTP status envelopes,
   * auth/quota/cancellation, and timeouts are NOT retried here — they keep
   * their existing handling (401-refresh inside HttpClient, small-model 404
   * fallback, lightweight-service same-route retry) to avoid stacking
   * retry layers. The caller's abort signal cancels the in-flight fetch and
   * the backoff sleeps immediately.
   */
  private async withCompletionConnectRetry<T>(
    operation: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    let attempt = 1;
    for (;;) {
      try {
        return await operation();
      } catch (err) {
        if (
          !isRetryableConnectFailure(err) ||
          attempt >= COMPLETION_CONNECT_RETRY_MAX_ATTEMPTS
        ) {
          throw err;
        }
        const delayMs = computeCompletionConnectRetryDelayMs(attempt);
        console.warn(
          `[ai-chat-v2] hosted completion connection failure (${describeErrorDetail(
            err
          )}); retrying ${attempt}/${COMPLETION_CONNECT_RETRY_MAX_ATTEMPTS - 1} in ${delayMs}ms`
        );
        await this.sleepWithAbort(delayMs, signal);
        attempt += 1;
      }
    }
  }

  /**
   * POST the hosted completion, applying the small-model-alias 404 fallback
   * (retry once with `fallbackModel` or no model). When `signal` is supplied
   * the SAME signal threads through both the initial attempt and the retry so
   * a B13 aggregate budget spans both. Any other error — including a 404 for
   * a literal model id — propagates unchanged.
   */
  private async postHostedCompletionWithSmallModelRetry(
    request: OpenAIChatCompletionRequest,
    data: OpenAIChatCompletionRequest,
    signal: AbortSignal | undefined
  ): Promise<OpenAIChatCompletionResponse> {
    // Titles B05: single-dispatch requests never replay after auth refresh.
    const noReplay = request.requestPurpose === "chat_title";
    const options: NoReplayRequestInit | undefined = signal
      ? { signal, ...(noReplay ? { noAuthReplay: true } : {}) }
      : noReplay
      ? { noAuthReplay: true }
      : undefined;
    try {
      return await this._httpClient.postJson(
        "/api/ai/v1/chat/completions",
        data,
        options
      );
    } catch (err) {
      // Strict no-fallback policy (chat-titles design §8.2): propagate every
      // failure without retrying the fallback/default model.
      if (request.smallModelFallbackPolicy === "forbid") {
        throw err;
      }
      if (!isSmallModelAlias(data.model) || !isHttpNotFoundError(err)) {
        throw err;
      }
      const retry: OpenAIChatCompletionRequest = { ...data };
      if (
        typeof request.fallbackModel === "string" &&
        request.fallbackModel.length > 0
      ) {
        retry.model = request.fallbackModel;
      } else {
        delete retry.model;
      }
      this._debugLogRequest(
        "/api/ai/v1/chat/completions (small-model fallback)",
        retry
      );
      return await this._httpClient.postJson(
        "/api/ai/v1/chat/completions",
        retry,
        options
      );
    }
  }

  /**
   * Streaming chat completion using the OpenAI-compatible API.
   * POST /v1/chat/completions (stream: true)
   *
   * Recovery behavior: classified failures (network, timeout, 429, 5xx,
   * 529) are retried by `AIChatRetryPolicy` with exponential backoff and
   * 25% jitter. The legacy `onRetry` callback keeps emitting for backward
   * compatibility (the renderer's `retry_connect` badge). New callers can
   * also pass `onRecoveryStatus` to receive structured Layer 1/Layer 2
   * recovery events.
   *
   * @param request - Chat completion request with messages and optional parameters
   * @param onChunk - Callback invoked for each parsed streaming chunk
   * @param options - Optional abort signal, retry callback, and recovery callback.
   */
  /**
   * Stage B §5.1 (generator-streaming PRD FR-001): the callback API is a
   * compatibility FACADE over `openAIChatCompletionStreamEvents` — one
   * provider implementation, callbacks invoked in the iterator's causal
   * order. Legacy `onRetry`/`onRecoveryStatus` keep emitting for backward
   * compatibility (the renderer's `retry_connect` badge).
   */
  async openAIChatCompletionStream(
    request: OpenAIChatCompletionRequest,
    onChunk: (chunk: OpenAIChatCompletionChunk) => void,
    options?: {
      signal?: AbortSignal;
      onRetry?: (info: StreamRetryInfo) => void;
      /** Recovery profile (default: foreground). Background = 1 retry, persistent = 6h. */
      retryProfile?: AIChatRecoveryProfile;
      /** Structured recovery status callback (Layer 1/2). */
      onRecoveryStatus?: (info: StreamRecoveryInfo) => void;
    }
  ): Promise<void> {
    for await (const event of this.openAIChatCompletionStreamEvents(request, {
      signal: options?.signal,
      ...(options?.retryProfile !== undefined
        ? { retryProfile: options.retryProfile }
        : {}),
    })) {
      if (event.type === "chunk") {
        onChunk(event.chunk);
      } else if (event.type === "retry") {
        options?.onRetry?.(event.info);
      } else if (event.type === "recovery") {
        options?.onRecoveryStatus?.(event.info);
      }
    }
  }

  /**
   * Stage B §5.1 (FR-001): incremental provider events — chunks, retry
   * decisions, and recovery-status notifications in causal order. Cancelling
   * iteration aborts the underlying request and releases the body reader.
   */
  async *openAIChatCompletionStreamEvents(
    request: OpenAIChatCompletionRequest,
    options?: ChatProviderIterationOptions
  ): AsyncGenerator<ChatProviderStreamEvent, void, void> {
    if (!process.env.WORKER_TYPE) {
      const resolved = (await this.getProviderResolver()).resolveForChat();
      if (!resolved.canUse) {
        throw new Error(resolved.message);
      }
      if (resolved.kind === "local") {
        yield* this.localClient(resolved.config, resolved.apiKey).streamEvents(
          request,
          options
        );
        return;
      }
      yield* this.openAIChatCompletionStreamEventsHosted(request, options);
      return;
    }
    // Worker processes have no provider settings; keep the hosted-only gate.
    await this.ensureAIEnabled();
    yield* this.openAIChatCompletionStreamEventsHosted(request, options);
  }

  /**
   * Hosted aiFetchly streaming completion as a provider event generator
   * (Stage B §5.1/§7). Preserves the existing retry, legacy-endpoint
   * fallback, and SSE parsing behavior exactly — retry/recovery decisions
   * are yielded in their original causal order instead of callbacks.
   */
  private async *openAIChatCompletionStreamEventsHosted(
    request: OpenAIChatCompletionRequest,
    options?: ChatProviderIterationOptions
  ): AsyncGenerator<ChatProviderStreamEvent, void, void> {
    const data: OpenAIChatCompletionRequest = {
      messages: request.messages,
      stream: true,
    };
    if (request.model) {
      data.model = request.model;
    }
    if (request.temperature !== undefined) {
      data.temperature = request.temperature;
    }
    if (request.max_tokens !== undefined) {
      data.max_tokens = request.max_tokens;
    }
    if (request.tools && request.tools.length > 0) {
      data.tools = request.tools;
    }
    if (request.tool_choice !== undefined) {
      data.tool_choice = request.tool_choice;
    }
    if (request.stop !== undefined) {
      data.stop = request.stop;
    }
    if (request.user !== undefined) {
      data.user = request.user;
    }
    if (request.response_format !== undefined) {
      data.response_format = request.response_format;
    }
    this.copyEnabledReasoningOption(request, data);
    // Ask the server to include token usage in the final stream chunk so we
    // can display live context-usage percentage in the UI. Servers that do
    // not implement stream_options simply ignore it.
    data.stream_options = { include_usage: true };

    const fetchOptions: RequestInit = {};
    if (options?.signal) {
      fetchOptions.signal = options.signal;
    }

    const profileName: AIChatRecoveryProfile =
      options?.retryProfile ?? "foreground";
    const policy = new AIChatRetryPolicy(AI_CHAT_RECOVERY_DEFAULTS);
    const classifier = new AIChatRecoveryClassifier();
    const profile: AIChatRetryProfile = policy.profileOf(profileName);

    let response: Response | null = null;
    let lastError: unknown = null;
    let attempt = 1;
    let consecutiveOverload = 0;
    // Turn start for the persistent-profile hard-cap check. Wall-clock
    // epoch (Date.now()) would always exceed the 6h cap, so we anchor
    // here and pass elapsed delta into the policy.
    const turnStartedAt = Date.now();

    while (response === null) {
      let res: Response;
      try {
        this._debugLogRequest(
          `/api/ai/v1/chat/completions${
            attempt > 1 ? ` (retry ${attempt - 1})` : ""
          }`,
          data
        );
        res = await this._httpClient.postStream(
          "/api/ai/v1/chat/completions",
          data,
          fetchOptions
        );
      } catch (error) {
        // 404 → fall back to the legacy streaming endpoint (no retry).
        if (this.isNotFoundError(error)) {
          yield* this.openAIChatCompletionStreamEventsViaLegacyEndpoint(
            request,
            fetchOptions
          );
          return;
        }
        const classified = classifier.classifyThrown(error);
        // Never retry user-initiated aborts.
        if (classified.reason === "cancelled") {
          throw classified.originalError instanceof Error
            ? classified.originalError
            : error;
        }
        lastError = classified;
        const decision = policy.decide({
          reason: classified.reason,
          attempt,
          profile: profileName,
          retryAfterMs: classified.retryAfterMs,
          rateLimitResetMs: classified.rateLimitResetMs,
          consecutiveOverloadCount: consecutiveOverload,
          hasFallback: false,
          turnElapsedMs: Date.now() - turnStartedAt,
        });
        if (decision.type !== "retry") {
          throw classified;
        }
        const layer = "api_retry";
        yield {
          type: "recovery",
          info: {
            layer,
            reason: classified.reason,
            attempt: decision.attempt,
            maxAttempts: profile.maxAttempts + 1,
            delayMs: decision.delayMs,
            consecutiveOverloadCount: consecutiveOverload,
            message: classified.message,
          },
        };
        yield {
          type: "retry",
          info: {
            attempt: decision.attempt,
            maxAttempts: profile.maxAttempts + 1,
            delayMs: decision.delayMs,
            error: classified.message,
          },
        };
        await this.sleepWithAbort(decision.delayMs, options?.signal);
        attempt = decision.attempt;
        continue;
      }

      // HTTP-level retryable classification.
      if (!res.ok || res.status !== 200) {
        const bodyText = await this.readErrorBody(res);
        const classified = classifier.classifyHttpFailure({
          status: res.status,
          statusText: res.statusText,
          responseBody: bodyText,
          headers: res.headers,
        });
        // Drain the body so the connection can be reused/closed cleanly.
        // (readErrorBody already consumed it.)

        // Track consecutive overload even when we ultimately fall back.
        if (classified.reason === "overload") {
          consecutiveOverload += 1;
        } else if (classified.reason !== "rate_limit") {
          // Only overload/rate_limit are "consecutive" tracked; others reset.
          consecutiveOverload = 0;
        }

        const decision = policy.decide({
          reason: classified.reason,
          attempt,
          profile: profileName,
          retryAfterMs: classified.retryAfterMs,
          rateLimitResetMs: classified.rateLimitResetMs,
          consecutiveOverloadCount: consecutiveOverload,
          hasFallback: false,
        });
        if (decision.type !== "retry") {
          // Surface the typed error so the loop/coordinator can fall back.
          throw classified;
        }
        const layer =
          classified.reason === "overload" ? "overload_retry" : "api_retry";
        yield {
          type: "recovery",
          info: {
            layer,
            reason: classified.reason,
            attempt: decision.attempt,
            maxAttempts: profile.maxAttempts + 1,
            delayMs: decision.delayMs,
            consecutiveOverloadCount: consecutiveOverload,
            message: classified.message,
          },
        };
        yield {
          type: "retry",
          info: {
            attempt: decision.attempt,
            maxAttempts: profile.maxAttempts + 1,
            delayMs: decision.delayMs,
            error: `HTTP ${res.status}`,
          },
        };
        await this.sleepWithAbort(decision.delayMs, options?.signal);
        attempt = decision.attempt;
        continue;
      }

      // Non-retryable response — proceed with normal handling.
      response = res;
      break;
    }

    if (!response) {
      // Unreachable — the while loop only exits via return/throw/break-with-assign.
      throw lastError instanceof Error
        ? lastError
        : new Error("Failed to connect to the AI server after retries");
    }

    if (!response.body) {
      throw new Error("Response body is null");
    }

    for await (const chunk of this._iterateOpenAIStreamResponse(response)) {
      yield { type: "chunk", chunk };
    }
  }

  /**
   * Read up to 8KB of an error response body as text. Bounded so a
   * malicious or buggy server cannot OOM the client with a huge body.
   */
  private async readErrorBody(res: Response): Promise<string> {
    try {
      const buf = await res.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: false }).decode(
        buf.slice(0, 8000)
      );
      return text;
    } catch {
      return "";
    }
  }

  /**
   * Determine whether an HTTP status code should trigger a retry.
   * Server errors (5xx), rate limiting (429), and status 0 (network
   * failure in some environments) are retryable.
   */
  private isRetryableStreamStatus(status: number): boolean {
    return status === 0 || status === 429 || (status >= 500 && status < 600);
  }

  /**
   * Compute the delay before the next retry attempt using exponential
   * backoff: base * 2^attempt (1s, 2s, 4s).
   */
  private computeStreamRetryDelay(attempt: number): number {
    return STREAM_RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
  }

  /**
   * Promise-based delay that rejects immediately if the abort signal fires.
   * Prevents the retry backoff from blocking a user-initiated cancel.
   */
  private sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(
        new DOMException("The operation was aborted.", "AbortError")
      );
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(
              new DOMException("The operation was aborted.", "AbortError")
            );
          },
          { once: true }
        );
      }
    });
  }

  private async *openAIChatCompletionStreamEventsViaLegacyEndpoint(
    request: OpenAIChatCompletionRequest,
    fetchOptions: RequestInit
  ): AsyncGenerator<ChatProviderStreamEvent, void, void> {
    const legacyRequest = this.buildLegacyChatRequestFromOpenAI(request);
    this._debugLogRequest(
      "/api/ai/ask/stream (legacy fallback)",
      legacyRequest
    );
    const response = await this._httpClient.postStream(
      "/api/ai/ask/stream",
      legacyRequest,
      fetchOptions
    );

    if (!response.ok || response.status !== 200) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`Server returned ${response.status}: ${errorText}`);
    }

    let chunkIndex = 0;
    for await (const event of this._iterateStreamEvents(response)) {
      const eventType = String(event.event ?? "");
      const content =
        typeof event.data?.content === "string" ? event.data.content : "";

      if (eventType === StreamEventType.TOKEN && content) {
        yield {
          type: "chunk",
          chunk: {
            id: `legacy-${Date.now()}-${chunkIndex}`,
            object: "chat.completion.chunk",
            created: Date.now(),
            model: request.model ?? "",
            choices: [
              {
                index: chunkIndex++,
                delta: { content },
                finish_reason: null,
              },
            ],
          },
        };
        continue;
      }

      if (
        eventType === StreamEventType.DONE ||
        eventType === StreamEventType.COMPLETE ||
        eventType === StreamEventType.CONVERSATION_END
      ) {
        yield {
          type: "chunk",
          chunk: {
            id: `legacy-${Date.now()}-${chunkIndex}`,
            object: "chat.completion.chunk",
            created: Date.now(),
            model: request.model ?? "",
            choices: [
              {
                index: chunkIndex++,
                delta: {},
                finish_reason: "stop",
              },
            ],
          },
        };
        continue;
      }

      if (eventType === StreamEventType.ERROR) {
        const errorMessage =
          content ||
          (typeof event.data === "object" &&
          event.data &&
          "errorMessage" in event.data &&
          typeof event.data.errorMessage === "string"
            ? event.data.errorMessage
            : "Unknown error");
        throw new Error(errorMessage);
      }
    }
  }

  private buildLegacyChatRequestFromOpenAI(
    request: OpenAIChatCompletionRequest
  ): ChatApiRequestData {
    const systemPrompt = request.messages.find(
      (m) => m.role === "system"
    )?.content;
    const conversationText = request.messages
      .filter((m) => m.role !== "system")
      .map((m) =>
        `${this.getLegacyRoleLabel(m.role)}: ${openAIContentToString(
          m.content
        )}`.trim()
      )
      .join("\n\n");

    return {
      message:
        conversationText ||
        openAIContentToString(request.messages.at(-1)?.content),
      model: request.model,
      system_prompt:
        typeof systemPrompt === "string" ? systemPrompt : undefined,
    };
  }

  private getLegacyRoleLabel(role: OpenAIMessageRole): string {
    switch (role) {
      case "assistant":
        return "Assistant";
      case "system":
        return "System";
      case "tool":
        return "Tool";
      case "function":
        return "Function";
      case "user":
      default:
        return "User";
    }
  }

  private normalizeLegacyModelsResponse(
    response: unknown
  ): OpenAIModelsResponse {
    const payload =
      this.unwrapLegacyPayload<AvailableChatModelsResponse>(response);
    const models = Object.entries(payload?.models ?? {}).map(([id, model]) => ({
      id,
      object: "model",
      created: 0,
      owned_by: "legacy-ai-server",
      ...("name" in model && typeof model.name === "string" && model.name
        ? { id: model.name }
        : {}),
    }));
    const result: OpenAIModelsResponse = {
      object: "list",
      data: models,
    };
    if (this.isRecord(response)) {
      const defaultModel = this.getStringField(response, "default_model");
      if (defaultModel) {
        result.default_model = defaultModel;
      }
      const smallModel = this.extractSmallModelCapability(response);
      if (smallModel) {
        result.small_model = smallModel;
      }
    }
    return result;
  }

  private unwrapLegacyPayload<T>(response: unknown): T {
    if (
      response &&
      typeof response === "object" &&
      "data" in response &&
      (response as { data?: unknown }).data !== undefined
    ) {
      return (response as { data: T }).data;
    }
    return response as T;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object";
  }

  private getStringField(
    value: Record<string, unknown>,
    key: string
  ): string | undefined {
    const field = value[key];
    return typeof field === "string" ? field : undefined;
  }

  private getNumberField(
    value: Record<string, unknown>,
    key: string
  ): number | undefined {
    const field = value[key];
    return typeof field === "number" ? field : undefined;
  }

  private buildOpenAIStreamChunk(params: {
    id?: string;
    created?: number;
    model?: string;
    content?: string | null;
    finishReason?: string | null;
    usage?: OpenAIUsage;
    images?: OpenAIChatImage[];
    reasoning?: Partial<OpenAIStreamDelta>;
  }): OpenAIChatCompletionChunk {
    const reasoningFields = params.reasoning ?? {};
    const hasReasoning = Object.keys(reasoningFields).length > 0;
    const chunk: OpenAIChatCompletionChunk = {
      id: params.id ?? `normalized-${Date.now()}`,
      object: "chat.completion.chunk",
      created: params.created ?? Math.floor(Date.now() / 1000),
      model: params.model ?? "",
      choices: [
        {
          index: 0,
          delta:
            params.content !== undefined || params.images || hasReasoning
              ? {
                  ...reasoningFields,
                  ...(params.content !== undefined
                    ? { content: params.content }
                    : {}),
                  ...(params.images ? { images: params.images } : {}),
                }
              : {},
          finish_reason: params.finishReason ?? null,
        },
      ],
    };
    if (params.usage) {
      chunk.usage = params.usage;
    }
    return chunk;
  }

  /**
   * Extract usage info from a raw stream payload, if present. Used to surface
   * token counts from the final chunk emitted when stream_options.include_usage
   * is true.
   */
  private extractUsageFromPayload(
    payload: Record<string, unknown>
  ): OpenAIUsage | undefined {
    const usage = payload.usage;
    if (!this.isRecord(usage)) {
      return undefined;
    }
    const promptTokens = this.getNumberField(usage, "prompt_tokens");
    const completionTokens = this.getNumberField(usage, "completion_tokens");
    const totalTokens = this.getNumberField(usage, "total_tokens");
    if (
      promptTokens === undefined ||
      completionTokens === undefined ||
      totalTokens === undefined
    ) {
      return undefined;
    }
    return {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
    };
  }

  private isTerminalStreamEvent(eventType?: string): boolean {
    return (
      eventType === StreamEventType.DONE ||
      eventType === StreamEventType.COMPLETE ||
      eventType === StreamEventType.CONVERSATION_END
    );
  }

  /**
   * Copy provider reasoning aliases from a choice or message onto a delta.
   * Some proxies emit reasoning on `choice.message` (or the choice itself)
   * instead of `choice.delta`; dropping those fields hid the live panel.
   */
  private copyReasoningFields(
    source: Record<string, unknown>
  ): Partial<OpenAIStreamDelta> {
    const fields: (keyof OpenAIStreamDelta)[] = [
      "reasoning_delta",
      "reasoning_content",
      "reasoning_summary",
      "reasoning",
      "thinking",
      "thought",
      "reasoning_details",
    ];
    const copied: Partial<OpenAIStreamDelta> = {};
    for (const field of fields) {
      if (source[field] !== undefined) {
        (copied as Record<string, unknown>)[field] = source[field];
      }
    }
    return copied;
  }

  private normalizeOpenAIStreamPayload(
    payload: unknown,
    eventType?: string
  ): OpenAIChatCompletionChunk | null {
    if (!this.isRecord(payload)) {
      return null;
    }

    const id = this.getStringField(payload, "id");
    const object = this.getStringField(payload, "object");
    const created = this.getNumberField(payload, "created");
    const model = this.getStringField(payload, "model");
    const usage = this.extractUsageFromPayload(payload);

    if (Array.isArray(payload.choices) && payload.choices.length > 0) {
      const normalizedChoices: OpenAIStreamChoice[] = payload.choices.map(
        (choice, index) => {
          if (!this.isRecord(choice)) {
            return { index, delta: {}, finish_reason: null };
          }
          const choiceIndex = this.getNumberField(choice, "index") ?? index;
          const delta = choice.delta;
          const finishReason = this.resolveStreamChoiceFinishReason(choice, delta);
          if (this.isRecord(delta)) {
            return {
              index: choiceIndex,
              delta: {
                ...this.copyReasoningFields(payload),
                ...this.copyReasoningFields(choice),
                ...(delta as OpenAIStreamDelta),
              },
              finish_reason: finishReason,
            };
          }
          const message = choice.message;
          if (this.isRecord(message)) {
            const content = message.content;
            const images = this.normalizeOpenAIChatImages(message.images);
            const reasoningFields = {
              ...this.copyReasoningFields(payload),
              ...this.copyReasoningFields(choice),
              ...this.copyReasoningFields(message),
            };
            const hasReasoning = Object.keys(reasoningFields).length > 0;
            return {
              index: choiceIndex,
              delta:
                typeof content === "string" ||
                content === null ||
                images.length > 0 ||
                hasReasoning
                  ? {
                      ...(typeof content === "string" || content === null
                        ? { content }
                        : {}),
                      ...(images.length > 0 ? { images } : {}),
                      ...reasoningFields,
                    }
                  : {},
              finish_reason: finishReason,
            };
          }
          return {
            index: choiceIndex,
            delta: {},
            finish_reason: finishReason,
          };
        }
      );
      const chunk: OpenAIChatCompletionChunk = {
        id: id ?? `normalized-${Date.now()}`,
        object:
          object === "chat.completion.chunk" ? object : "chat.completion.chunk",
        created: created ?? Math.floor(Date.now() / 1000),
        model: model ?? "",
        choices: normalizedChoices,
      };
      if (usage) {
        chunk.usage = usage;
      }
      return this.attachStreamChunkError(chunk, payload);
    }

    // When stream_options.include_usage is true, the server emits a final
    // chunk with an empty (or missing) choices array and a top-level usage
    // object. Handle that here so the usage is not dropped.
    if (usage) {
      return this.buildOpenAIStreamChunk({
        id,
        created,
        model,
        usage,
      });
    }

    const payloadReasoning = this.copyReasoningFields(payload);
    const hasPayloadReasoning = Object.keys(payloadReasoning).length > 0;
    const directContent = payload.content;
    if (
      typeof directContent === "string" ||
      directContent === null ||
      hasPayloadReasoning
    ) {
      return this.buildOpenAIStreamChunk({
        id,
        created,
        model,
        ...(typeof directContent === "string" || directContent === null
          ? { content: directContent }
          : {}),
        finishReason: this.isTerminalStreamEvent(eventType) ? "stop" : null,
        images: this.normalizeOpenAIChatImages(payload.images),
        reasoning: hasPayloadReasoning ? payloadReasoning : undefined,
      });
    }

    const nestedData = payload.data;
    if (this.isRecord(nestedData)) {
      const nestedContent = nestedData.content;
      const nestedReasoning = {
        ...payloadReasoning,
        ...this.copyReasoningFields(nestedData),
      };
      const hasNestedReasoning = Object.keys(nestedReasoning).length > 0;
      if (
        typeof nestedContent === "string" ||
        nestedContent === null ||
        hasNestedReasoning
      ) {
        return this.buildOpenAIStreamChunk({
          id,
          created,
          model,
          ...(typeof nestedContent === "string" || nestedContent === null
            ? { content: nestedContent }
            : {}),
          finishReason: this.isTerminalStreamEvent(eventType) ? "stop" : null,
          images: this.normalizeOpenAIChatImages(nestedData.images),
          reasoning: hasNestedReasoning ? nestedReasoning : undefined,
        });
      }
    }

    return null;
  }

  private normalizeOpenAIChatImages(input: unknown): OpenAIChatImage[] {
    if (!Array.isArray(input)) {
      return [];
    }
    const images: OpenAIChatImage[] = [];
    for (const item of input) {
      if (!this.isRecord(item)) {
        continue;
      }
      const type = this.getStringField(item, "type");
      const url = this.getStringField(item, "url");
      const b64Json = this.getStringField(item, "b64_json");
      if (type !== "image" || (!url && !b64Json)) {
        continue;
      }
      images.push({
        type: "image",
        delivery: this.getStringField(item, "delivery"),
        url,
        original_url: this.getStringField(item, "original_url"),
        local_path: this.getStringField(item, "local_path"),
        file_name: this.getStringField(item, "file_name"),
        b64_json: b64Json,
        expires_at: this.getStringField(item, "expires_at"),
        download_required:
          typeof item.download_required === "boolean"
            ? item.download_required
            : undefined,
        mime_type: this.getStringField(item, "mime_type"),
        width:
          typeof item.width === "number" || item.width === null
            ? item.width
            : undefined,
        height:
          typeof item.height === "number" || item.height === null
            ? item.height
            : undefined,
        metadata: this.isRecord(item.metadata) ? item.metadata : undefined,
      });
    }
    return images;
  }

  private buildApiEnvelopeError(payload: unknown): Error | null {
    if (!this.isRecord(payload)) {
      return null;
    }

    // OpenAI's canonical error envelope is a bare {"error": {message, type,
    // param, code}} object — the message and code live NESTED inside the
    // `error` field, not at the top level. When an upstream proxy or the AI
    // server emits this shape on a 200 SSE stream (e.g. Gemini returns empty
    // STOP after tool calls), the top-level status/code/msg/message fields are
    // all absent, so the legacy envelope check below would return null and the
    // consumer would emit zero chunks ("ignored unrecognized payload"). That
    // masks the real error as a generic "transient empty response". Detect this
    // shape explicitly and surface the server's message.
    const nestedError = payload.error;
    if (
      this.isRecord(nestedError) &&
      !Array.isArray(payload.choices) &&
      // Only treat a non-empty `error` object as a real error signal — an
      // empty/nullish `error` field is not the canonical error envelope.
      (nestedError.message !== undefined ||
        nestedError.type !== undefined ||
        nestedError.code !== undefined)
    ) {
      const nestedMessage = this.getStringField(nestedError, "message");
      const nestedCode =
        this.getStringField(nestedError, "code") ??
        this.getStringField(nestedError, "type");
      const codeText = nestedCode ?? "unknown";
      const safeMessage = this.truncateForLog(
        nestedMessage ?? "AI server returned an error"
      );
      console.error(
        `[ai-chat-v2] openai-stream server envelope error code=${codeText} msg="${safeMessage}"`
      );
      return new Error(`AI server error code=${codeText}: ${safeMessage}`);
    }

    const hasEnvelopeShape =
      "status" in payload ||
      "code" in payload ||
      "msg" in payload ||
      "message" in payload;
    if (!hasEnvelopeShape || Array.isArray(payload.choices)) {
      return null;
    }

    const status = payload.status;
    const code = payload.code;
    const msg =
      this.getStringField(payload, "msg") ??
      this.getStringField(payload, "message") ??
      this.getStringField(payload, "error");
    const isErrorStatus = status === false;
    const numericCode = typeof code === "number" ? code : undefined;
    const stringCode = typeof code === "string" ? code : undefined;
    const isErrorCode =
      numericCode !== undefined
        ? numericCode >= 400
        : stringCode !== undefined && !["0", "200", "ok"].includes(stringCode);

    if (!isErrorStatus && !isErrorCode) {
      return null;
    }

    const codeText =
      numericCode !== undefined ? String(numericCode) : stringCode ?? "unknown";
    const safeMessage = this.truncateForLog(
      msg ?? "AI server returned an error"
    );
    const data = payload.data;
    const dataType = Array.isArray(data) ? "array" : typeof data;
    console.error(
      `[ai-chat-v2] openai-stream server envelope error status=${String(
        status
      )} code=${codeText} msg="${safeMessage}" dataType=${dataType}`
    );
    return new Error(`AI server error code=${codeText}: ${safeMessage}`);
  }

  private truncateForLog(value: string, maxLength = 500): string {
    if (value.length <= maxLength) {
      return value;
    }
    return `${value.slice(0, maxLength)}...`;
  }

  private describeOpenAIStreamPayload(
    payload: unknown,
    eventType?: string
  ): string {
    if (!this.isRecord(payload)) {
      return `event=${eventType ?? "message"} payload=${typeof payload}`;
    }
    const keys = Object.keys(payload).slice(0, 8).join(",");
    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    const firstChoice = choices[0];
    const choiceKeys = this.isRecord(firstChoice)
      ? Object.keys(firstChoice).slice(0, 8).join(",")
      : "";
    const delta = this.isRecord(firstChoice) ? firstChoice.delta : undefined;
    const deltaKeys = this.isRecord(delta)
      ? Object.keys(delta).slice(0, 8).join(",")
      : "";
    const message = this.isRecord(firstChoice)
      ? firstChoice.message
      : undefined;
    const messageContent =
      this.isRecord(message) && typeof message.content === "string"
        ? message.content
        : undefined;
    const directContent =
      typeof payload.content === "string" ? payload.content : undefined;
    const deltaContent =
      this.isRecord(delta) && typeof delta.content === "string"
        ? delta.content
        : undefined;
    const contentLen =
      directContent?.length ??
      deltaContent?.length ??
      messageContent?.length ??
      0;
    return `event=${
      eventType ?? "message"
    } keys=[${keys}] choiceKeys=[${choiceKeys}] deltaKeys=[${deltaKeys}] contentLen=${contentLen}`;
  }

  private isNotFoundError(error: unknown): boolean {
    return (
      error instanceof Error && /(^|[\s:])404\b|not found/i.test(error.message)
    );
  }

  /**
   * Consume an OpenAI-format SSE stream.
   * Parses `data: {json}` lines and emits parsed chunks.
   * Terminates on `data: [DONE]`.
   */
  private async _consumeOpenAIStreamResponse(
    response: Response,
    onChunk: (chunk: OpenAIChatCompletionChunk) => void
  ): Promise<void> {
    for await (const chunk of this._iterateOpenAIStreamResponse(response)) {
      onChunk(chunk);
    }
  }

  /**
   * Stage B §7 (FR-001): native incremental iteration of the hosted OpenAI
   * SSE body. Yields normalized chunks; error events and API envelopes
   * throw; the plain-JSON recovery path is preserved. Cancelling iteration
   * cancels the owned body and releases the reader lock in `finally`.
   */
  private async *_iterateOpenAIStreamResponse(
    response: Response
  ): AsyncGenerator<OpenAIChatCompletionChunk, void, void> {
    if (!response.body) {
      throw new Error("Response body is null");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let rawBody = "";
    let currentEventType: string | undefined;
    let loggedPayloadCount = 0;
    let emittedPayloadCount = 0;
    /** TODO-04: the protocol said [DONE] — stop parsing ANY later bytes. */
    let sawDoneMarker = false;
    /** Review F6: true only when the body reached physical EOF fully drained. */
    let completedNaturally = false;

    /** Validate + normalize one payload; throws for error payloads. */
    const processPayload = (
      payload: unknown,
      eventType?: string
    ): OpenAIChatCompletionChunk | null => {
      if (loggedPayloadCount < 8) {
        console.log(
          `[ai-chat-v2] openai-stream payload ${
            loggedPayloadCount + 1
          }: ${this.describeOpenAIStreamPayload(payload, eventType)}`
        );
        loggedPayloadCount += 1;
      }
      if (eventType === StreamEventType.ERROR) {
        const message =
          this.isRecord(payload) && typeof payload.content === "string"
            ? payload.content
            : "AI server returned a stream error";
        throw new Error(message);
      }
      const envelopeError = this.buildApiEnvelopeError(payload);
      if (envelopeError) {
        throw envelopeError;
      }
      const chunk = this.normalizeOpenAIStreamPayload(payload, eventType);
      if (!chunk) {
        console.warn(
          `[ai-chat-v2] openai-stream ignored unrecognized payload: ${this.describeOpenAIStreamPayload(
            payload,
            eventType
          )}`
        );
        return null;
      }
      return chunk;
    };

    try {
      let streamActive = true;
      while (streamActive) {
        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await reader.read();
        } catch (readError: unknown) {
          if (
            readError instanceof Error &&
            (readError.name === "AbortError" ||
              (readError instanceof DOMException &&
                readError.name === "AbortError"))
          ) {
            streamActive = false;
            throw readError;
          }
          console.error(
            `[ai-chat-v2] openai-stream read failed mid-stream (bytes=${
              rawBody.length
            }, payloads=${emittedPayloadCount}): ${describeErrorDetail(
              readError
            )}`
          );
          throw readError;
        }

        const { done, value } = result;
        if (done) {
          streamActive = false;
          continue;
        }

        const decoded = decoder.decode(value, { stream: true });
        buffer += decoded;
        rawBody += decoded;
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmedLine = line.trim();
          if (!trimmedLine) {
            currentEventType = undefined;
            continue;
          }

          if (trimmedLine.startsWith("event:")) {
            currentEventType = trimmedLine.substring(6).trim();
            continue;
          }

          if (trimmedLine.startsWith("data:")) {
            const jsonStr = trimmedLine.substring(5).trim();
            if (jsonStr === "[DONE]") {
              sawDoneMarker = true;
              streamActive = false;
              break;
            }
            let payload: unknown;
            try {
              payload = JSON.parse(jsonStr);
            } catch (err) {
              console.warn(
                `[ai-chat-v2] openai-stream failed to parse payload length=${jsonStr.length}:`,
                err
              );
              continue;
            }
            const chunk = processPayload(payload, currentEventType);
            if (chunk) {
              emittedPayloadCount += 1;
              yield chunk;
            }
          }
        }
      }

      completedNaturally = true;
      // Process any remaining data in buffer — but NEVER after the protocol
      // terminated with [DONE]: late buffered payload is not output (TODO-04).
      const trimmedBuffer = sawDoneMarker ? "" : buffer.trim();
      if (
        trimmedBuffer &&
        trimmedBuffer !== "data: [DONE]" &&
        trimmedBuffer !== "data:[DONE]" &&
        trimmedBuffer.startsWith("data:")
      ) {
        const jsonStr = trimmedBuffer.substring(5).trim();
        let payload: unknown;
        try {
          payload = JSON.parse(jsonStr);
        } catch (err) {
          console.warn(
            `[ai-chat-v2] openai-stream failed to parse final payload length=${jsonStr.length}:`,
            err
          );
          payload = undefined;
        }
        if (payload !== undefined) {
          const chunk = processPayload(payload, currentEventType);
          if (chunk) {
            emittedPayloadCount += 1;
            yield chunk;
          }
        }
      }

      // Recovery: if the server bypassed SSE framing and returned a plain
      // JSON body (no "data:" lines), the loop above emits zero chunks and
      // the accumulator reports finishReason=undefined — masking real
      // server-side errors like finish_reason="error". When nothing was
      // emitted and the body is non-empty, try to parse the entire body as
      // a single JSON payload and feed it through the normal normalization
      // path (which already handles the non-streaming "message" shape).
      if (emittedPayloadCount === 0 && !sawDoneMarker) {
        const trimmedBody = rawBody.trim();
        if (
          trimmedBody &&
          trimmedBody !== "data: [DONE]" &&
          trimmedBody !== "data:[DONE]" &&
          !trimmedBody.startsWith("data:")
        ) {
          let payload: unknown;
          try {
            payload = JSON.parse(trimmedBody);
            console.warn(
              `[ai-chat-v2] openai-stream recovered non-SSE JSON body (length=${trimmedBody.length}); treating as single payload.`
            );
          } catch (err) {
            console.warn(
              `[ai-chat-v2] openai-stream body was not valid JSON and emitted no SSE chunks (length=${trimmedBody.length}):`,
              err
            );
            payload = undefined;
          }
          if (payload !== undefined) {
            const chunk = processPayload(payload, currentEventType);
            if (chunk) {
              emittedPayloadCount += 1;
              yield chunk;
            }
          }
        }
      }
    } finally {
      // Review F6 (TODO-04 parity with the local parser): cancel the owned
      // body on early close, failure, or post-[DONE] (protocol completion is
      // not physical EOF; trailing bytes hold the socket).
      if (!completedNaturally || sawDoneMarker) {
        try {
          await reader.cancel().catch(() => undefined);
        } catch {
          // releaseLock below still runs.
        }
      }
      reader.releaseLock();
    }
  }

  // ==================== Rerank API ====================

  /**
   * Rerank documents by relevance to a query.
   * POST /v1/rerank
   *
   * @param request - Rerank request with query, documents, and optional parameters
   * @returns Ranked results with relevance scores
   */
  async rerank(request: RerankRequest): Promise<RerankResponse> {
    await this.ensureAIEnabled();
    const data: RerankRequest = {
      query: request.query,
      documents: request.documents,
    };
    if (request.model) {
      data.model = request.model;
    }
    if (request.top_n !== undefined) {
      data.top_n = request.top_n;
    }
    if (request.return_documents !== undefined) {
      data.return_documents = request.return_documents;
    }
    this._debugLogRequest("/api/ai/v1/rerank", data);
    return this._httpClient.postJson("/api/ai/v1/rerank", data);
  }

  /** Extract finish_reason from choice or nested delta for providers like Bifrost. */
  private resolveStreamChoiceFinishReason(
    choice: Record<string, unknown>,
    delta: unknown
  ): string | null {
    return (
      this.getStringField(choice, "finish_reason") ??
      (this.isRecord(delta)
        ? this.getStringField(delta, "finish_reason")
        : undefined) ??
      null
    );
  }

  /** Attach top-level stream error payload to normalized chunk when present. */
  private attachStreamChunkError(
    chunk: OpenAIChatCompletionChunk,
    payload: Record<string, unknown>
  ): OpenAIChatCompletionChunk {
    const raw = payload.error;
    if (!this.isRecord(raw)) {
      return chunk;
    }
    const message = this.getStringField(raw, "message");
    const type = this.getStringField(raw, "type");
    const code = this.getStringField(raw, "code");
    if (!message && !type && !code) {
      return chunk;
    }
    chunk.error = {
      message: message ?? "AI server error",
      ...(type ? { type } : {}),
      ...(code ? { code } : {}),
    };
    return chunk;
  }
}
