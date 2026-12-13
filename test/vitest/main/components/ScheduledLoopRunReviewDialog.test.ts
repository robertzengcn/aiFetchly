import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import ScheduledLoopRunReviewDialog from "@/views/components/aiChatV2/ScheduledLoopRunReviewDialog.vue";
import type { ScheduledLoopRunReviewItem } from "@/entityTypes/aiChatScheduledLoopTypes";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      aiChatV2: {
        scheduledLoop: {
          reviewRunsTitle: "Recent runs",
          reviewRunsEmpty: "No runs recorded yet.",
          circuitBreaker:
            "Loop paused: external content repeatedly tried to instruct the AI.",
          runFlagged: "External content warning",
          runClean: "No warning",
          runStatus: "Status",
          runStarted: "Started",
          safetySummary:
            "{sources} sources read, {warnings} warnings, {executed} executed, {blocked} blocked",
          close: "Close",
          resumeLoop: "Resume loop",
        },
      },
    },
  },
});

const RUNS: ScheduledLoopRunReviewItem[] = [
  {
    id: 11,
    status: "completed",
    startedAt: "2026-12-13T10:00:00.000Z",
    flagged: true,
    sourcesRead: 3,
    injectionWarnings: 2,
    executed: 1,
    blocked: 1,
  },
  {
    id: 12,
    status: "completed",
    startedAt: "2026-12-13T11:00:00.000Z",
    flagged: false,
    sourcesRead: 1,
    injectionWarnings: 0,
    executed: 0,
    blocked: 0,
  },
];

function mountDialog(props: {
  runs?: readonly ScheduledLoopRunReviewItem[];
  loading?: boolean;
  canResume?: boolean;
  circuitBreakerPaused?: boolean;
}) {
  return mount(ScheduledLoopRunReviewDialog, {
    props: {
      modelValue: true,
      runs: props.runs ?? RUNS,
      loading: props.loading ?? false,
      canResume: props.canResume ?? false,
      circuitBreakerPaused: props.circuitBreakerPaused ?? false,
    },
    global: {
      plugins: [i18n],
      stubs: {
        "v-dialog": { template: "<div><slot /></div>", props: ["modelValue"] },
        "v-card": { template: "<div><slot /></div>" },
        "v-card-title": { template: "<div><slot /></div>" },
        "v-card-text": { template: "<div><slot /></div>" },
        "v-card-actions": { template: "<div><slot /></div>" },
        "v-btn": {
          props: ["disabled", "loading", "icon"],
          emits: ["click"],
          template:
            '<button :data-icon="icon" @click="$emit(\'click\')"><slot /></button>',
        },
        "v-chip": { template: "<span><slot /></span>" },
        "v-icon": true,
        "v-divider": true,
        "v-spacer": true,
        "v-alert": { template: "<div><slot /></div>" },
        "v-progress-linear": true,
      },
    },
  });
}

describe("ScheduledLoopRunReviewDialog", () => {
  it("renders flagged and clean runs with their safety summaries", async () => {
    const wrapper = mountDialog({});
    expect(wrapper.find('[data-testid="scheduled-loop-run-list"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-testid="scheduled-loop-run-item"]')).toHaveLength(2);
    expect(wrapper.find('[data-testid="scheduled-loop-run-flagged-11"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="scheduled-loop-run-flagged-11"]').text()).toContain(
      "External content warning"
    );
    expect(wrapper.find('[data-testid="scheduled-loop-run-clean-12"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="scheduled-loop-run-clean-12"]').text()).toContain(
      "No warning"
    );
    const listText = wrapper.find('[data-testid="scheduled-loop-run-list"]').text();
    expect(listText).toContain("3 sources read, 2 warnings, 1 executed, 1 blocked");
    expect(listText).toContain("completed");
    await wrapper.unmount();
  });

  it("shows the empty state when no runs are recorded", async () => {
    const wrapper = mountDialog({ runs: [] });
    expect(wrapper.find('[data-testid="scheduled-loop-review-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="scheduled-loop-review-empty"]').text()).toContain(
      "No runs recorded yet."
    );
    await wrapper.unmount();
  });

  it("shows the circuit-breaker alert only when breaker-paused", async () => {
    const paused = mountDialog({ circuitBreakerPaused: true });
    expect(
      paused.find('[data-testid="scheduled-loop-review-circuit-breaker"]').exists()
    ).toBe(true);
    expect(
      paused.find('[data-testid="scheduled-loop-review-circuit-breaker"]').text()
    ).toContain("Loop paused");
    await paused.unmount();

    const active = mountDialog({ circuitBreakerPaused: false });
    expect(
      active.find('[data-testid="scheduled-loop-review-circuit-breaker"]').exists()
    ).toBe(false);
    await active.unmount();
  });

  it("emits resume only when resumable, and close always", async () => {
    const wrapper = mountDialog({ canResume: true });
    const resumeBtn = wrapper.find('[data-testid="scheduled-loop-review-resume"]');
    expect(resumeBtn.exists()).toBe(true);
    await resumeBtn.trigger("click");
    expect(wrapper.emitted("resume")).toHaveLength(1);

    await wrapper.find('[data-testid="scheduled-loop-review-close"]').trigger("click");
    const updates = wrapper.emitted("update:modelValue") ?? [];
    expect(updates[updates.length - 1]).toEqual([false]);
    await wrapper.unmount();

    const notResumable = mountDialog({ canResume: false });
    expect(
      notResumable.find('[data-testid="scheduled-loop-review-resume"]').exists()
    ).toBe(false);
    await notResumable.unmount();
  });
});
