import {
  AiChatApi,
  openAIContentToString,
  type OpenAIChatCompletionRequest,
  type OpenAIChatCompletionResponse,
} from "@/api/aiChatApi";
import { log } from "@/modules/Logger";
import { AIProviderResolver } from "@/service/aiProvider/AIProviderResolver";
import { BrowserAiAvailabilityService } from "@/service/browserDecision/BrowserAiAvailabilityService";

export type VisualVerificationVerdict =
  | "confirmed"
  | "not_present"
  | "inconclusive";

export interface VisualVerificationCheckInput {
  readonly sessionId: string;
  readonly reason?: string | null;
  readonly challengeKind?: string | null;
  readonly url?: string | null;
  readonly evidenceCodes?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface VisualVerificationCheckResult {
  readonly verdict: VisualVerificationVerdict;
  readonly detail?: string;
}

export interface BrowserVerificationVisualCheckDeps {
  readonly isAiAvailable?: () => boolean;
  readonly isLocalVisionExplicitlyUnsupported?: () => boolean;
  readonly captureScreenshot: (
    sessionId: string
  ) => Promise<{ mimeType: string; base64: string }>;
  readonly completeChat: (
    request: OpenAIChatCompletionRequest,
    options?: { signal?: AbortSignal }
  ) => Promise<OpenAIChatCompletionResponse>;
  readonly timeoutMs?: number;
}

const DEFAULT_VISUAL_CHECK_TIMEOUT_MS = 15_000;

const VERIFICATION_SYSTEM_PROMPT =
  "You inspect browser screenshots to confirm whether the user must complete an active site verification challenge. " +
  "Rely ONLY on what is visibly rendered in the screenshot. " +
  'Reply with JSON only: {"has_verification": true|false, "reason": "short explanation"}.';

function buildVerificationUserPrompt(input: VisualVerificationCheckInput): string {
  const contextLines: string[] = [];
  if (input.challengeKind) {
    contextLines.push(`Heuristic signal: ${input.challengeKind}`);
  }
  if (input.url) {
    contextLines.push(`Page URL: ${input.url.slice(0, 300)}`);
  }
  const contextSuffix =
    contextLines.length > 0 ? `\n\nContext:\n${contextLines.join("\n")}` : "";

  return (
    "Look carefully at this browser screenshot. Is there an active, visible verification challenge that requires the user to interact before continuing " +
    "(such as a CAPTCHA image grid, slider puzzle, 'Verify you are human' / 'I am not a robot' checkbox, Cloudflare Turnstile challenge box, or a 2FA/OTP/security verification prompt)?\n\n" +
    "Answer has_verification=false if the screenshot only shows a normal website, normal login/signup form, article, search results, or loading/blank page with NO visible interactive verification widget. " +
    "Also answer has_verification=false if only a tiny passive corner badge (such as an invisible reCAPTCHA badge) is shown with no interactive challenge.\n\n" +
    'Return JSON only: {"has_verification": boolean, "reason": "brief description"}.' +
    contextSuffix
  );
}

/**
 * Parse a structured JSON verdict from model output. Tolerates markdown code
 * fences or short surrounding text. Returns null when unparseable.
 */
export function parseVisualVerificationVerdict(
  rawText: string
): { readonly hasVerification: boolean; readonly reason?: string } | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const tryParseObject = (candidate: string): { hasVerification: boolean; reason?: string } | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        typeof (parsed as { has_verification?: unknown }).has_verification === "boolean"
      ) {
        const obj = parsed as { has_verification: boolean; reason?: unknown };
        return {
          hasVerification: obj.has_verification,
          ...(typeof obj.reason === "string" && obj.reason.trim().length > 0
            ? { reason: obj.reason.trim().slice(0, 200) }
            : {}),
        };
      }
    } catch {
      // fall through to substring/regex fallback
    }
    return null;
  };

  const direct = tryParseObject(unfenced);
  if (direct) {
    return direct;
  }

  const firstBrace = unfenced.indexOf("{");
  const lastBrace = unfenced.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = tryParseObject(unfenced.slice(firstBrace, lastBrace + 1));
    if (sliced) {
      return sliced;
    }
  }

  const match = /"has_verification"\s*:\s*(true|false)/i.exec(unfenced);
  if (match) {
    return { hasVerification: match[1].toLowerCase() === "true" };
  }
  return null;
}

/**
 * Confirms heuristic site-verification / CAPTCHA detections by taking a browser
 * screenshot and asking the configured AI vision path (hosted `aifetchserver`
 * vision / `aifetch_answer_image` tool loop, or vision-capable local provider)
 * whether an interactive verification challenge is actually visible on screen.
 */
export class BrowserVerificationVisualCheckService {
  private readonly timeoutMs: number;

  constructor(private readonly deps: BrowserVerificationVisualCheckDeps) {
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_VISUAL_CHECK_TIMEOUT_MS;
  }

  public async check(
    input: VisualVerificationCheckInput
  ): Promise<VisualVerificationCheckResult> {
    const preflightFailure = this.checkPreflight(input);
    if (preflightFailure) {
      return preflightFailure;
    }

    const dataUrl = await this.captureScreenshotDataUrl(input.sessionId);
    if (!dataUrl) {
      return { verdict: "inconclusive", detail: "screenshot_failed" };
    }

    return this.evaluateScreenshotWithAi(input, dataUrl);
  }

  private checkPreflight(
    input: VisualVerificationCheckInput
  ): VisualVerificationCheckResult | null {
    const aiAvailable = this.deps.isAiAvailable
      ? this.deps.isAiAvailable()
      : new BrowserAiAvailabilityService().isAvailable();
    if (!aiAvailable) {
      return { verdict: "inconclusive", detail: "ai_unavailable" };
    }
    if (this.deps.isLocalVisionExplicitlyUnsupported?.()) {
      return { verdict: "inconclusive", detail: "local_vision_unsupported" };
    }
    if (input.signal?.aborted) {
      return { verdict: "inconclusive", detail: "aborted" };
    }
    return null;
  }

  private async captureScreenshotDataUrl(sessionId: string): Promise<string | null> {
    let shot: { mimeType: string; base64: string };
    try {
      shot = await this.deps.captureScreenshot(sessionId);
    } catch (error: unknown) {
      log.warn(
        `[BrowserVerificationVisualCheck] screenshot failed session=${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return null;
    }

    const base64 = shot.base64.trim();
    if (!base64) {
      return null;
    }
    return base64.startsWith("data:")
      ? base64
      : `data:${shot.mimeType || "image/jpeg"};base64,${base64}`;
  }

  private async evaluateScreenshotWithAi(
    input: VisualVerificationCheckInput,
    dataUrl: string
  ): Promise<VisualVerificationCheckResult> {
    const controller = new AbortController();
    const onOuterAbort = (): void => controller.abort();
    input.signal?.addEventListener("abort", onOuterAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      // Omit `tools`, `tool_choice`, and `response_format` so hosted aifetchserver
      // can seamlessly invoke its `aifetch_answer_image` vision function-call loop
      // when the primary chat model is text-only.
      const completion = await this.deps.completeChat(
        {
          messages: [
            { role: "system", content: VERIFICATION_SYSTEM_PROMPT },
            {
              role: "user",
              content: [
                { type: "text", text: buildVerificationUserPrompt(input) },
                {
                  type: "image_url",
                  image_url: { url: dataUrl, detail: "high" },
                },
              ],
            },
          ],
          stream: false,
          temperature: 0,
          max_tokens: 200,
          callBudgetMs: this.timeoutMs,
          requestPurpose: "browser_verification_visual_check",
        },
        { signal: controller.signal }
      );

      const rawContent = openAIContentToString(
        completion.choices?.[0]?.message?.content
      );
      const parsed = parseVisualVerificationVerdict(rawContent);
      if (!parsed) {
        log.warn(
          `[BrowserVerificationVisualCheck] unparseable AI response session=${input.sessionId}`
        );
        return { verdict: "inconclusive", detail: "unparseable_response" };
      }

      log.info(
        `[BrowserVerificationVisualCheck] session=${input.sessionId} hasVerification=${String(
          parsed.hasVerification
        )}${parsed.reason ? ` reason=${parsed.reason}` : ""}`
      );
      return {
        verdict: parsed.hasVerification ? "confirmed" : "not_present",
        ...(parsed.reason ? { detail: parsed.reason } : {}),
      };
    } catch (error: unknown) {
      log.warn(
        `[BrowserVerificationVisualCheck] AI check failed session=${input.sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return { verdict: "inconclusive", detail: "ai_check_failed" };
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onOuterAbort);
    }
  }
}

let defaultVisualCheckService: BrowserVerificationVisualCheckService | null =
  null;

export function getDefaultBrowserVerificationVisualCheckService(): BrowserVerificationVisualCheckService {
  if (!defaultVisualCheckService) {
    defaultVisualCheckService = new BrowserVerificationVisualCheckService({
      isAiAvailable: (): boolean =>
        new BrowserAiAvailabilityService().isAvailable(),
      isLocalVisionExplicitlyUnsupported: (): boolean => {
        const resolved = new AIProviderResolver().resolveForChat();
        return (
          resolved.canUse &&
          resolved.kind === "local" &&
          resolved.config.capabilities?.vision === "unsupported"
        );
      },
      captureScreenshot: async (
        sessionId: string
      ): Promise<{ mimeType: string; base64: string }> => {
        const { getDefaultManagedBrowserModule } = await import(
          "@/modules/ManagedBrowserModule"
        );
        return getDefaultManagedBrowserModule().captureScreenshot(sessionId);
      },
      completeChat: async (
        request: OpenAIChatCompletionRequest,
        options?: { signal?: AbortSignal }
      ): Promise<OpenAIChatCompletionResponse> => {
        return new AiChatApi().openAIChatCompletion(request, options);
      },
    });
  }
  return defaultVisualCheckService;
}
