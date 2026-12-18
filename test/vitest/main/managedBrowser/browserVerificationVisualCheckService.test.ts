import { AiChatApi } from "@/api/aiChatApi";
import { AIProviderResolver } from "@/service/aiProvider/AIProviderResolver";
import { describe, expect, it, vi } from "vitest";
import {
  BrowserVerificationVisualCheckService,
  parseVisualVerificationVerdict,
} from "@/service/BrowserVerificationVisualCheckService";
import type {
  OpenAIChatCompletionRequest,
  OpenAIChatCompletionResponse,
} from "@/api/aiChatApi";

function completionWithText(text: string): OpenAIChatCompletionResponse {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1_700_000_000,
    model: "test-model",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  };
}

describe("parseVisualVerificationVerdict", (): void => {
  it("parses direct and code-fenced JSON verdicts", (): void => {
    expect(
      parseVisualVerificationVerdict(
        '{"has_verification": true, "reason": "reCAPTCHA grid visible"}'
      )
    ).toEqual({
      hasVerification: true,
      reason: "reCAPTCHA grid visible",
    });

    expect(
      parseVisualVerificationVerdict(
        '```json\n{"has_verification": false, "reason": "normal login form"}\n```'
      )
    ).toEqual({
      hasVerification: false,
      reason: "normal login form",
    });
  });

  it("extracts embedded JSON but rejects incomplete and contradictory verdicts", (): void => {
    expect(
      parseVisualVerificationVerdict(
        'Based on the image: {"has_verification": false, "reason": "no widget"}'
      )
    ).toEqual({
      hasVerification: false,
      reason: "no widget",
    });

    expect(
      parseVisualVerificationVerdict('Result: "has_verification": true')
    ).toBeNull();
    expect(parseVisualVerificationVerdict('{"has_verification":true} {"has_verification":false}')).toBeNull();
  });

  it("returns null for empty or unparseable output", (): void => {
    expect(parseVisualVerificationVerdict("")).toBeNull();
    expect(parseVisualVerificationVerdict("I cannot tell")).toBeNull();
  });
});

describe("BrowserVerificationVisualCheckService", (): void => {
  it("uses the hosted streaming image route and joins only visible answer chunks", async (): Promise<void> => {
    const provider = vi.spyOn(AIProviderResolver.prototype, "resolveForChat")
      .mockReturnValue({ canUse: true, kind: "hosted" });
    const stream = vi.spyOn(AiChatApi.prototype, "openAIChatCompletionStream")
      .mockImplementation(async (request, onChunk): Promise<void> => {
        expect(request.stream).toBe(true);
        expect(request.model).toBeUndefined();
        expect(JSON.stringify(request.messages)).not.toContain("private-token");
        for (const content of ['{"has_verification":', 'false}']) {
          onChunk({
            id: "vision", object: "chat.completion.chunk", model: "vision", created: 1,
            choices: [{ index: 0, delta: { content, reasoning_content: "ignore" }, finish_reason: null }],
          });
        }
      });
    try {
      const service = new BrowserVerificationVisualCheckService({
        isAiAvailable: (): boolean => true,
        captureScreenshot: async (): Promise<{ mimeType: string; base64: string }> => ({ mimeType: "image/jpeg", base64: "ZmFrZQ==" }),
      });
      expect(await service.check({ sessionId: "mb_1", url: "https://example.org/?token=private-token" }))
        .toMatchObject({ verdict: "not_present" });
      expect(stream).toHaveBeenCalledTimes(1);
    } finally {
      stream.mockRestore();
      provider.mockRestore();
    }
  });

  it("returns inconclusive without capturing screenshot when AI is unavailable", async (): Promise<void> => {
    const captureScreenshot = vi.fn();
    const completeChat = vi.fn();
    const service = new BrowserVerificationVisualCheckService({
      isAiAvailable: (): boolean => false,
      captureScreenshot,
      completeChat,
    });

    const result = await service.check({ sessionId: "mb_1" });
    expect(result).toEqual({ verdict: "inconclusive", detail: "ai_unavailable" });
    expect(captureScreenshot).not.toHaveBeenCalled();
    expect(completeChat).not.toHaveBeenCalled();
  });

  it("returns inconclusive when local provider explicitly marks vision unsupported", async (): Promise<void> => {
    const captureScreenshot = vi.fn();
    const completeChat = vi.fn();
    const service = new BrowserVerificationVisualCheckService({
      isAiAvailable: (): boolean => true,
      isLocalVisionExplicitlyUnsupported: (): boolean => true,
      captureScreenshot,
      completeChat,
    });

    const result = await service.check({ sessionId: "mb_1" });
    expect(result).toEqual({
      verdict: "inconclusive",
      detail: "local_vision_unsupported",
    });
    expect(captureScreenshot).not.toHaveBeenCalled();
    expect(completeChat).not.toHaveBeenCalled();
  });

  it("captures screenshot and sends image_url without tools/response_format so aifetchserver answer_image tool works", async (): Promise<void> => {
    const captureScreenshot = vi.fn(
      async (): Promise<{ mimeType: string; base64: string }> => ({
        mimeType: "image/jpeg",
        base64: "ZmFrZS1qcGVn",
      })
    );
    let capturedReq: OpenAIChatCompletionRequest | null = null;
    const completeChat = vi.fn(
      async (req: OpenAIChatCompletionRequest): Promise<OpenAIChatCompletionResponse> => {
        capturedReq = req;
        return completionWithText(
          '{"has_verification": false, "reason": "normal sign-in page"}'
        );
      }
    );
    const service = new BrowserVerificationVisualCheckService({
      isAiAvailable: (): boolean => true,
      captureScreenshot,
      completeChat,
    });

    const result = await service.check({
      sessionId: "mb_1",
      challengeKind: "captcha_image",
      url: "https://example.test/login",
    });

    expect(result).toEqual({
      verdict: "not_present",
      detail: "normal sign-in page",
    });
    expect(captureScreenshot).toHaveBeenCalledWith("mb_1");
    expect(completeChat).toHaveBeenCalledTimes(1);
    expect(capturedReq).not.toBeNull();
    expect(capturedReq!.tools).toBeUndefined();
    expect(capturedReq!.tool_choice).toBeUndefined();
    expect(capturedReq!.response_format).toBeUndefined();
    expect(capturedReq!.stream).toBe(false);
    const userContent = capturedReq!.messages[1]!.content as Array<{
      type: string;
      image_url?: { url: string; detail?: string };
    }>;
    expect(userContent[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/jpeg;base64,ZmFrZS1qcGVn", detail: "high" },
    });
  });

  it("returns confirmed when AI confirms a verification challenge is visible", async (): Promise<void> => {
    const service = new BrowserVerificationVisualCheckService({
      isAiAvailable: (): boolean => true,
      captureScreenshot: async (): Promise<{ mimeType: string; base64: string }> => ({
        mimeType: "image/jpeg",
        base64: "ZmFrZS1qcGVn",
      }),
      completeChat: async (): Promise<OpenAIChatCompletionResponse> =>
        completionWithText(
          '{"has_verification": true, "reason": "Cloudflare Turnstile checkbox visible"}'
        ),
    });

    const result = await service.check({ sessionId: "mb_1" });
    expect(result).toEqual({
      verdict: "confirmed",
      detail: "Cloudflare Turnstile checkbox visible",
    });
  });

  it("returns inconclusive when screenshot capture or AI completion fails", async (): Promise<void> => {
    const captureFail = new BrowserVerificationVisualCheckService({
      isAiAvailable: (): boolean => true,
      captureScreenshot: async (): Promise<{ mimeType: string; base64: string }> => {
        throw new Error("worker_exited");
      },
      completeChat: vi.fn(),
    });
    expect(await captureFail.check({ sessionId: "mb_1" })).toEqual({
      verdict: "inconclusive",
      detail: "screenshot_failed",
    });

    const aiFail = new BrowserVerificationVisualCheckService({
      isAiAvailable: (): boolean => true,
      captureScreenshot: async (): Promise<{ mimeType: string; base64: string }> => ({
        mimeType: "image/jpeg",
        base64: "ZmFrZS1qcGVn",
      }),
      completeChat: async (): Promise<OpenAIChatCompletionResponse> => {
        throw new Error("network_error");
      },
    });
    expect(await aiFail.check({ sessionId: "mb_1" })).toEqual({
      verdict: "inconclusive",
      detail: "ai_check_failed",
    });
  });
});
