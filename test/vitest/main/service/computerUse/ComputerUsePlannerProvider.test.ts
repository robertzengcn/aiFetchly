// T05 (CU-PLAN-01–03, CU-PERM-02; design §12): the B14 consent helper binds
// consent to the configured provider/model, but neither production call site
// supplied the provider. The reader below resolves the ACTUAL chat provider —
// the configured local provider in local mode, the hosted provider with the
// model the user selected for screenshots in hosted mode — and reports image
// capability conservatively (unknown model = not capable).
import { describe, it, expect } from "vitest";
import {
  createPlannerProviderReader,
  isImageCapableModel,
} from "@/service/computerUse/ComputerUsePlannerProvider";
import { DEFAULT_COMPUTER_USE_SETTINGS } from "@/entityTypes/computerUseTypes";
import type { PlannerProviderInfo } from "@/service/computerUse/ComputerUsePlannerConsent";
import type { LocalAIProviderConfig } from "@/entityTypes/aiProviderTypes";

const localConfig: LocalAIProviderConfig = {
  preset: "ollama",
  name: "Ollama",
  baseUrl: "http://127.0.0.1:11434/v1",
  defaultModel: "qwen2.5-vl:7b",
  apiKeyConfigured: false,
} as LocalAIProviderConfig;

describe("T05: isImageCapableModel", () => {
  it("recognizes known vision-capable model families and nothing else", () => {
    for (const capable of ["gpt-4o", "gpt-4.1-mini", "claude-sonnet-4-20250514", "claude-3-5-sonnet-latest", "gemini-2.5-flash", "gemini-1.5-pro", "qwen2.5-vl:7b", "qwen-vl-max", "glm-4v-plus", "llava-13b", "pixtral-12b", "internvl2-8b", "minicpm-v-2.6"]) {
      expect(isImageCapableModel(capable), capable).toBe(true);
    }
    for (const incapable of ["gpt-3.5-turbo", "deepseek-chat", "llama-3.1-8b-instruct", "qwen2.5-coder:7b", "claude-3-haiku-20230307", "text-embedding-3-small", "unknown-model"]) {
      expect(isImageCapableModel(incapable), incapable).toBe(false);
    }
    expect(isImageCapableModel("")).toBe(false);
  });
});

describe("T05: createPlannerProviderReader", () => {
  function reader(options: {
    mode: "hosted" | "local";
    local?: LocalAIProviderConfig | null;
    plannerModelId?: string | null;
    enabled?: boolean;
  }): () => PlannerProviderInfo | null {
    const settings = {
      ...DEFAULT_COMPUTER_USE_SETTINGS,
      visualPlannerModelId: options.plannerModelId ?? null,
    };
    return createPlannerProviderReader({
      getMode: () => options.mode,
      getLocalProviderConfig: () => options.local ?? null,
      getPlannerSettings: () => settings,
    });
  }

  it("local mode resolves the configured provider and its default model", () => {
    expect(reader({ mode: "local", local: localConfig })()).toEqual({
      provider: "ollama:127.0.0.1:11434",
      modelId: "qwen2.5-vl:7b",
      supportsImageInput: true,
    });
  });

  it("a local model without known image capability is reported as incapable (planner stays off)", () => {
    const info = reader({ mode: "local", local: { ...localConfig, defaultModel: "qwen2.5-coder:7b" } })();
    expect(info?.supportsImageInput).toBe(false);
  });

  it("local mode without a configured provider is null", () => {
    expect(reader({ mode: "local", local: null })()).toBeNull();
  });

  it("hosted mode resolves the hosted provider with the model the user selected for screenshots", () => {
    expect(reader({ mode: "hosted", plannerModelId: "gpt-4.1" })()).toEqual({
      provider: "aifetchly-hosted",
      modelId: "gpt-4.1",
      supportsImageInput: true,
    });
  });

  it("hosted mode without a selected model is null — consent cannot bind to an unknown model", () => {
    expect(reader({ mode: "hosted", plannerModelId: null })()).toBeNull();
  });

  it("the reader reflects the CURRENT configuration on every call (a provider change invalidates consent)", () => {
    let mode: "hosted" | "local" = "hosted";
    const read = createPlannerProviderReader({
      getMode: () => mode,
      getLocalProviderConfig: () => localConfig,
      getPlannerSettings: () => ({ ...DEFAULT_COMPUTER_USE_SETTINGS, visualPlannerModelId: "claude-sonnet-4-20250514" }),
    });
    expect(read()?.provider).toBe("aifetchly-hosted");
    mode = "local";
    expect(read()?.provider).toBe("ollama:127.0.0.1:11434");
  });

  it("a throwing configuration source is contained and reported as no provider", () => {
    const read = createPlannerProviderReader({
      getMode: () => {
        throw new Error("token store unreachable");
      },
      getLocalProviderConfig: () => null,
      getPlannerSettings: () => DEFAULT_COMPUTER_USE_SETTINGS,
    });
    expect(read()).toBeNull();
  });
});
