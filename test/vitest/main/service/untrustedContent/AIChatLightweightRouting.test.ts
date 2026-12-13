import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AI_SMALL_MODEL_ROUTING_ENV,
  isSmallModelRoutingEnabled,
  resetSmallModelRoutingCache,
} from "@/config/aiLightweightRouting";
import { getLightweightProfile } from "@/service/AIChatLightweightProfiles";
import {
  createLightweightCompletionService,
} from "@/service/AIChatLightweightCompletionFactory";
import type {
  AIChatLightweightCompletionDeps,
  AIChatLightweightCompletionService,
} from "@/service/AIChatLightweightCompletionService";
import type { AIChatLightweightCompletionInput } from "@/service/AIChatLightweightTypes";
import { HttpResponseError } from "@/modules/lib/httpResponseError";
import { log } from "@/modules/Logger";

describe("isSmallModelRoutingEnabled default (UCS-22)", () => {
  beforeEach(() => {
    resetSmallModelRoutingCache();
    delete process.env[AI_SMALL_MODEL_ROUTING_ENV];
  });

  it("defaults to enabled when the env var is absent", () => {
    expect(isSmallModelRoutingEnabled()).toBe(true);
  });

  it("treats empty string as default (enabled)", () => {
    process.env[AI_SMALL_MODEL_ROUTING_ENV] = "";
    expect(isSmallModelRoutingEnabled()).toBe(true);
  });

  it("disables on false/0", () => {
    for (const value of ["false", "0"]) {
      resetSmallModelRoutingCache();
      process.env[AI_SMALL_MODEL_ROUTING_ENV] = value;
      expect(isSmallModelRoutingEnabled()).toBe(false);
    }
  });

  it("enables on true/1 (case-insensitive)", () => {
    for (const value of ["true", "1", "TRUE", " True "]) {
      resetSmallModelRoutingCache();
      process.env[AI_SMALL_MODEL_ROUTING_ENV] = value;
      expect(isSmallModelRoutingEnabled()).toBe(true);
    }
  });

  it("resolves invalid values to the default (enabled) and logs once", () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    process.env[AI_SMALL_MODEL_ROUTING_ENV] = "garbage";
    expect(isSmallModelRoutingEnabled()).toBe(true);
    expect(isSmallModelRoutingEnabled()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("untrusted_content_extract profile", () => {
  it("registers the foreground_tool profile with exact values", () => {
    const profile = getLightweightProfile("untrusted_content_extract");
    expect(profile.temperature).toBe(0);
    expect(profile.maxOutputTokens).toBe(1500);
    expect(profile.criticality).toBe("foreground_tool");
    expect(profile.fallback).toBe("normal_once");
    expect(profile.requiresDiscoveredSmallContext).toBe(false);
  });
});

describe("foreground_tool cooldown routing (UCS-22 graceful degradation)", () => {
  function makeDeps() {
    const hostedCalls: unknown[] = [];
    const localCalls: unknown[] = [];
    const deps: AIChatLightweightCompletionDeps = {
      resolveProvider: vi
        .fn()
        .mockResolvedValue({ kind: "hosted", providerKind: "hosted" }),
      completeHosted: vi.fn().mockImplementation(
        async (request: { model?: string } & Record<string, unknown>) => {
          hostedCalls.push(request);
          if (request.model === "small") {
            throw new HttpResponseError(
              "small model route not configured",
              404,
              "not found",
              undefined,
              "small_model_unavailable"
            );
          }
          return {
            choices: [
              {
                message: {
                  role: "assistant",
                  content: '{"answer_found": false}',
                },
                finish_reason: "stop",
              },
            ],
          };
        }
      ),
      completeLocal: vi.fn().mockImplementation(async (request: unknown) => {
        localCalls.push(request);
        return {
          choices: [
            {
              message: { role: "assistant", content: '{"answer_found": false}' },
              finish_reason: "stop",
            },
          ],
        };
      }),
    };
    return { deps, hostedCalls, localCalls };
  }

  function makeInput(
    overrides: Partial<AIChatLightweightCompletionInput> = {},
  ): AIChatLightweightCompletionInput {
    return {
      workload: "untrusted_content_extract",
      messages: [{ role: "user", content: "QUESTION\n\n<document id=\"abc\">body</document>" }],
      manual: true,
      allowNormalFallback: true,
      ...overrides,
    };
  }

  it("routes foreground_tool straight to the normal model during cooldown", async () => {
    const { deps, hostedCalls, localCalls } = makeDeps();
    const service: AIChatLightweightCompletionService = createLightweightCompletionService(deps);
    // First attempt trips the small route (404) and falls back once to the
    // hosted NORMAL model over the same tool-less path.
    await service.complete(makeInput());
    expect(hostedCalls.length).toBe(2);
    expect(localCalls.length).toBe(0);
    // Cooldown is now active for the workload — a manual foreground_tool call
    // must NOT skip (no cooldown_skip failure); it routes directly to normal.
    const result = await service.complete(makeInput());
    expect(result.route).toBe("provider_normal");
    expect(result.routeReason).toBe("small_route_cooldown");
    expect(hostedCalls.length).toBe(3);
    expect(localCalls.length).toBe(0);
  });
});

describe("disabled small routing kill switch (U20)", () => {
  it("routes straight to the provider-normal model with no small attempt", async () => {
    const hostedCalls: Array<Record<string, unknown>> = [];
    const deps: AIChatLightweightCompletionDeps = {
      resolveProvider: vi.fn().mockResolvedValue({
        kind: "hosted",
        providerKind: "hosted",
        hostedModel: "small",
        normalModel: "gpt-x",
        supportsSmall: true,
      }),
      completeHosted: vi.fn().mockImplementation(async (request: unknown) => {
        hostedCalls.push(request as Record<string, unknown>);
        return {
          choices: [
            {
              message: {
                role: "assistant",
                content: '{"answer_found": false}',
              },
              finish_reason: "stop",
            },
          ],
        };
      }),
      completeLocal: vi.fn(),
    };
    process.env[AI_SMALL_MODEL_ROUTING_ENV] = "false";
    resetSmallModelRoutingCache();
    try {
      const service: AIChatLightweightCompletionService =
        createLightweightCompletionService(deps);
      const result = await service.complete({
        workload: "untrusted_content_extract",
        messages: [{ role: "user", content: "hi" }],
        manual: true,
        allowNormalFallback: true,
      });
      expect(result.route).toBe("provider_normal");
      expect(hostedCalls).toHaveLength(1);
      expect(hostedCalls[0]?.model).not.toBe("small");
      expect(hostedCalls[0]?.tools).toBeUndefined();
      expect(hostedCalls[0]?.tool_choice).toBeUndefined();
    } finally {
      delete process.env[AI_SMALL_MODEL_ROUTING_ENV];
      resetSmallModelRoutingCache();
    }
  });
});

describe("UCS-02 request shape — no tools on any route", () => {
  it("hosted small and normal-fallback requests carry no tools/tool_choice/images", async () => {
    const hostedBodies: unknown[] = [];
    const localBodies: unknown[] = [];
    const deps: AIChatLightweightCompletionDeps = {
      resolveProvider: vi.fn().mockResolvedValue({
        kind: "hosted",
        providerKind: "hosted",
        hostedModel: "small",
        normalModel: "gpt-x",
        supportsSmall: true,
      }),
      completeHosted: vi.fn().mockImplementation(async (request: unknown) => {
        hostedBodies.push(request);
        const model = (request as { model?: string }).model;
        if (model === "small") {
          throw new HttpResponseError(
            "small model route not configured",
            404,
            "not found",
            undefined,
            "small_model_unavailable"
          );
        }
        return {
          choices: [
            {
              message: {
                role: "assistant",
                content: '{"answer_found": false}',
              },
              finish_reason: "stop",
            },
          ],
        };
      }),
      completeLocal: vi.fn().mockImplementation(async (request: unknown) => {
        localBodies.push(request);
        return { text: '{"answer_found": false}' };
      }),
    };
    const service = createLightweightCompletionService(deps);
    await service.complete({
      workload: "untrusted_content_extract",
      messages: [{ role: "user", content: "hi" }],
      manual: true,
    });
    for (const body of [...hostedBodies, ...localBodies]) {
      const record = body as Record<string, unknown>;
      expect(record.tools).toBeUndefined();
      expect(record.tool_choice).toBeUndefined();
      expect(record.functions).toBeUndefined();
      const messages = record.messages as Array<{ content: unknown }>;
      for (const message of messages) {
        expect(Array.isArray(message.content)).toBe(false);
      }
    }
  });
});
