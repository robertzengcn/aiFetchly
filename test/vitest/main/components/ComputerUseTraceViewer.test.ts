// test/vitest/main/components/ComputerUseTraceViewer.test.ts
//
// T08 (CU-DEBUG-03–08, CU-PERM-08):
// - ComputerUseTraceViewer lists retained redacted traces and displays step
//   details (observation, grounding, action, verification) without any
//   input-replay control.
// - Reviewed export stays disabled until the user checks the explicit review
//   consent checkbox, then invokes exportComputerUseReviewedTrace with
//   reviewedConsent: true.
// - Prune calls pruneComputerUseTraces and refreshes the list.
// - All trace viewer i18n keys exist across en, zh, es, fr, de, and ja.
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ComputerUseTraceViewer from "@/views/components/computerUse/ComputerUseTraceViewer.vue";
import {
  listComputerUseTraces,
  exportComputerUseReviewedTrace,
  pruneComputerUseTraces,
} from "@/views/api/computerUse";
import type { TraceManifestV1 } from "@/service/computerUse/ComputerUseTraceStore";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import fr from "@/views/lang/fr";
import de from "@/views/lang/de";
import ja from "@/views/lang/ja";

vi.mock("@/views/api/computerUse", () => ({
  listComputerUseTraces: vi.fn(),
  exportComputerUseReviewedTrace: vi.fn(),
  pruneComputerUseTraces: vi.fn(),
}));

const i18n = createI18n({
  legacy: false,
  locale: "en",
  missingWarn: false,
  fallbackWarn: false,
  messages: { en },
});

const STUBS = {
  VCard: { template: "<div><slot /></div>" },
  VCardTitle: { template: "<div><slot /></div>" },
  VCardText: { template: "<div><slot /></div>" },
  VSpacer: { template: "<span />" },
  VIcon: true,
  VAlert: { template: "<div data-test='alert'><slot /></div>" },
  VChip: { template: "<span data-test='chip'><slot /></span>" },
  VCheckbox: {
    props: ["modelValue", "label"],
    template: "<label><input type='checkbox' :checked='modelValue' @change=\"$emit('update:modelValue', !modelValue)\" />{{ label }}</label>",
  },
  VBtn: {
    props: ["disabled", "loading"],
    template: "<button :disabled='disabled'><slot /></button>",
  },
};

const TRACE: TraceManifestV1 = {
  schemaVersion: 1,
  traceId: "tr-demo-1",
  contractVersions: { tools: 1, desktop: 1, grounding: 1 },
  target: { windowTitle: "Leads.xlsx - Excel", consent: false },
  plannerMode: "local_only",
  steps: [
    {
      stepId: "step-1",
      observation: "obs-1 (3 elements)",
      grounding: "accessibility center (140, 215)",
      action: "click (within_task)",
      verification: "satisfied",
    },
  ],
  redacted: true,
};

describe("T08: ComputerUseTraceViewer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listComputerUseTraces).mockResolvedValue([TRACE]);
    vi.mocked(exportComputerUseReviewedTrace).mockResolvedValue({
      ...TRACE,
      target: { ...TRACE.target, consent: true },
    });
    vi.mocked(pruneComputerUseTraces).mockResolvedValue({ removedIds: ["tr-old"], retainedBytes: 512 });
  });

  it("renders retained redacted traces, requires explicit review consent before export, and supports prune", async () => {
    const wrapper = mount(ComputerUseTraceViewer, {
      global: { plugins: [i18n], stubs: STUBS },
    });
    await flushPromises();
    expect(listComputerUseTraces).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("tr-demo-1");
    expect(wrapper.text()).toContain("Leads.xlsx - Excel");
    expect(wrapper.text()).toContain("Redacted");
    expect(wrapper.text()).toContain("accessibility center (140, 215)");

    // Export button must be disabled until review consent checkbox is checked.
    const exportBtn = wrapper.find("[data-test='export-tr-demo-1']");
    expect(exportBtn.attributes("disabled")).toBeDefined();
    expect(exportComputerUseReviewedTrace).not.toHaveBeenCalled();

    // Check review consent -> export succeeds with reviewedConsent: true.
    await wrapper.find("[data-test='review-consent-tr-demo-1'] input").trigger("change");
    await flushPromises();
    expect(exportBtn.attributes("disabled")).toBeUndefined();
    await exportBtn.trigger("click");
    await flushPromises();
    expect(exportComputerUseReviewedTrace).toHaveBeenCalledWith({
      traceId: "tr-demo-1",
      reviewedConsent: true,
    });

    // Prune triggers pruneComputerUseTraces and refreshes.
    await wrapper.find("[data-test='cu-traces-prune']").trigger("click");
    await flushPromises();
    expect(pruneComputerUseTraces).toHaveBeenCalledTimes(1);
  });

  it("defines trace viewer i18n keys across all six locales", () => {
    const keys = [
      "traces_title",
      "traces_empty",
      "traces_redacted",
      "traces_export",
      "traces_review_confirm",
      "traces_prune",
    ] as const;
    for (const [locale, bundle] of Object.entries({ en, zh, es, fr, de, ja })) {
      const section = (bundle as { computerUse?: Record<string, unknown> }).computerUse ?? {};
      for (const key of keys) {
        expect(typeof section[key], `${locale}.computerUse.${key}`).toBe("string");
      }
    }
  });
});
