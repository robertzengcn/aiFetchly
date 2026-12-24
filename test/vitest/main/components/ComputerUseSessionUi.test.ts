// test/vitest/main/components/ComputerUseSessionUi.test.ts
//
// T03 (CU-SESSION-04/08/09, CU-PLAN-01–04):
// - ComputerUseControlStrip renders target window, state, planner/permission
//   indicators, stop hotkey, interrupted recovery notice, and fires Stop,
//   Pause, Take over, and Resume controls.
// - ComputerUseWindowPicker lists selectable windows, validates stop hotkey,
//   starts a session on the selected window, and surfaces readiness/permissions.
// - All Computer Use UI strings exist across en, zh, es, fr, de, and ja.
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ComputerUseControlStrip from "@/views/components/computerUse/ComputerUseControlStrip.vue";
import ComputerUseWindowPicker from "@/views/components/computerUse/ComputerUseWindowPicker.vue";
import {
  listComputerUseWindows,
  startComputerUseSession,
  stopComputerUseSession,
  pauseComputerUseSession,
  resumeComputerUseSession,
  getComputerUseSettings,
  saveComputerUseSettings,
  validateComputerUseHotkey,
  getComputerUseGroundingReadiness,
} from "@/views/api/computerUse";
import { DEFAULT_COMPUTER_USE_SETTINGS } from "@/entityTypes/computerUseTypes";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import fr from "@/views/lang/fr";
import de from "@/views/lang/de";
import ja from "@/views/lang/ja";

vi.mock("@/views/api/computerUse", () => ({
  getComputerUseStatus: vi.fn(),
  listComputerUseWindows: vi.fn(),
  startComputerUseSession: vi.fn(),
  stopComputerUseSession: vi.fn(),
  pauseComputerUseSession: vi.fn(),
  resumeComputerUseSession: vi.fn(),
  getComputerUseSettings: vi.fn(),
  saveComputerUseSettings: vi.fn(),
  validateComputerUseHotkey: vi.fn(),
  getComputerUseGroundingReadiness: vi.fn(),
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
  VSwitch: {
    props: ["modelValue", "label"],
    template: "<label><input type='checkbox' :checked='modelValue' @change=\"$emit('update:modelValue', !modelValue)\" />{{ label }}</label>",
  },
  VTextField: {
    props: ["modelValue", "label"],
    template: "<input :value='modelValue' @input=\"$emit('update:modelValue', $event.target.value)\" />",
  },
  VBtn: {
    props: ["disabled", "loading"],
    template: "<button :disabled='disabled' @click=\"$emit('click')\"><slot /></button>",
  },
};

const SESSION = {
  sessionId: "cus_00000000-0000-4000-8000-000000000001",
  state: "READY" as const,
  generation: 1,
  targetWindow: {
    windowId: "win-1",
    title: "Book1 - Excel",
    processName: "EXCEL.EXE",
    processId: 4321,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  },
  plannerMode: "local_only" as const,
  groundingModelRuntimeId: null,
  startedAt: 1_000,
  updatedAt: 1_000,
  stopHotkey: "Ctrl+Alt+Shift+S",
};

describe("T03: ComputerUseControlStrip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(stopComputerUseSession).mockResolvedValue({ ...SESSION, state: "STOPPED" });
    vi.mocked(pauseComputerUseSession).mockResolvedValue({ ...SESSION, state: "PAUSED" });
    vi.mocked(resumeComputerUseSession).mockResolvedValue({ ...SESSION, state: "READY" });
  });

  it("displays target, planner/permission indicators, hotkey, and dispatches Stop, Pause, Take over, and Resume", async () => {
    const wrapper = mount(ComputerUseControlStrip, {
      props: {
        session: SESSION,
        permissions: { capture: true, input: true, debug: false, remoteImage: false },
      },
      global: { plugins: [i18n], stubs: STUBS },
    });

    expect(wrapper.text()).toContain("Book1 - Excel");
    expect(wrapper.text()).toContain("Ctrl+Alt+Shift+S");
    expect(wrapper.text()).toContain("Local-only");

    await wrapper.find("[data-test='cu-pause']").trigger("click");
    await flushPromises();
    expect(pauseComputerUseSession).toHaveBeenCalledWith(SESSION.sessionId, "user_request");

    await wrapper.find("[data-test='cu-takeover']").trigger("click");
    await flushPromises();
    expect(pauseComputerUseSession).toHaveBeenCalledWith(SESSION.sessionId, "handoff");

    await wrapper.find("[data-test='cu-stop']").trigger("click");
    await flushPromises();
    expect(stopComputerUseSession).toHaveBeenCalledWith(SESSION.sessionId);

    // Paused session exposes Resume.
    const paused = mount(ComputerUseControlStrip, {
      props: {
        session: { ...SESSION, state: "PAUSED" },
        permissions: { capture: true, input: false, debug: false, remoteImage: false },
        interruptedCount: 1,
      },
      global: { plugins: [i18n], stubs: STUBS },
    });
    expect(paused.text()).toContain("Locate-only");
    expect(paused.find("[data-test='alert']").exists()).toBe(true);
    await paused.find("[data-test='cu-resume']").trigger("click");
    await flushPromises();
    expect(resumeComputerUseSession).toHaveBeenCalledWith(SESSION.sessionId);
  });
});

describe("T03: ComputerUseWindowPicker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listComputerUseWindows).mockResolvedValue([SESSION.targetWindow]);
    vi.mocked(getComputerUseSettings).mockResolvedValue({ ...DEFAULT_COMPUTER_USE_SETTINGS });
    vi.mocked(getComputerUseGroundingReadiness).mockResolvedValue("not_installed");
    vi.mocked(validateComputerUseHotkey).mockResolvedValue({ valid: true });
    vi.mocked(startComputerUseSession).mockResolvedValue(SESSION);
    vi.mocked(saveComputerUseSettings).mockResolvedValue({ ...DEFAULT_COMPUTER_USE_SETTINGS, inputEnabled: false });
  });

  it("lists non-own windows, starts on user-selected target, and validates/saves settings", async () => {
    const wrapper = mount(ComputerUseWindowPicker, {
      global: { plugins: [i18n], stubs: STUBS },
    });
    await flushPromises();
    expect(listComputerUseWindows).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("Book1 - Excel");

    await wrapper.get("[data-test='select-window-win-1']").trigger("click");
    const start = wrapper.get<HTMLButtonElement>("[data-test='cu-start-session']");
    await vi.waitFor(() => expect(start.element.disabled).toBe(false));
    await start.trigger("click");
    await vi.waitFor(() => expect(startComputerUseSession).toHaveBeenCalledWith("win-1"));

    await wrapper.find("[data-test='cu-validate-hotkey']").trigger("click");
    await flushPromises();
    expect(validateComputerUseHotkey).toHaveBeenCalledWith("Ctrl+Alt+Shift+S");
  });
  it("only persists explicit input permission choices", async () => {
    const wrapper = mount(ComputerUseWindowPicker, {
      global: { plugins: [i18n], stubs: STUBS },
    });
    await flushPromises();
    const toggle = wrapper.getComponent(STUBS.VSwitch);
    toggle.vm.$emit("update:modelValue", null);
    await flushPromises();
    expect(saveComputerUseSettings).not.toHaveBeenCalled();
    toggle.vm.$emit("update:modelValue", true);
    await flushPromises();
    expect(saveComputerUseSettings).toHaveBeenCalledWith({ inputEnabled: true });
  });

});

describe("T03: 6-locale i18n coverage (en, zh, es, fr, de, ja)", () => {
  it("defines all computerUse UI keys across all six locales", () => {
    const keys = [
      "title",
      "select_window",
      "refresh_windows",
      "start_session",
      "stop",
      "pause",
      "take_over",
      "resume",
      "planner_local_only",
      "planner_visual",
      "permission_locate_only",
      "permission_input_enabled",
      "stop_hotkey",
      "validate_hotkey",
      "interrupted_notice",
      "no_windows",
    ] as const;
    for (const [locale, bundle] of Object.entries({ en, zh, es, fr, de, ja })) {
      const section = (bundle as { computerUse?: Record<string, unknown> }).computerUse ?? {};
      for (const key of keys) {
        expect(typeof section[key], `${locale}.computerUse.${key}`).toBe("string");
        expect((section[key] as string).length, `${locale}.computerUse.${key}`).toBeGreaterThan(0);
      }
    }
  });
});
