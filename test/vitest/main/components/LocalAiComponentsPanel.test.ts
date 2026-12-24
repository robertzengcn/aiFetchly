// test/vitest/main/components/LocalAiComponentsPanel.test.ts
//
// T07 / audit R07 (CU-INST-12–18): LocalAiComponentsPanel exposes both v1
// runtimes (embedding/voice) and the v2 Computer Use local-vision install set
// (grounding-onnxruntime + grounding model) with combined consent showing
// total download and storage, compatibility status, progress, cancellation,
// update, repair, removal, and localization across en/zh/es/fr/de/ja.
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LocalAiComponentsPanel from "@/views/components/settings/LocalAiComponentsPanel.vue";
import {
  listLocalAiRuntimes,
  listLocalAiRuntimeGroup,
  prepareLocalAiRuntimeInstall,
  installLocalAiRuntime,
  prepareLocalAiRuntimeInstallSet,
  installLocalAiRuntimeInstallSet,
  cancelLocalAiRuntimeInstall,
  checkLocalAiRuntimeUpdate,
  repairLocalAiRuntime,
  removeLocalAiRuntime,
  onLocalAiRuntimeProgress,
} from "@/views/api/localAiRuntime";
import type { LocalAiRuntimeDownloadProgress } from "@/entityTypes/localAiRuntimeTypes";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import fr from "@/views/lang/fr";
import de from "@/views/lang/de";
import ja from "@/views/lang/ja";

vi.mock("@/views/api/localAiRuntime", () => ({
  listLocalAiRuntimes: vi.fn(),
  listLocalAiRuntimeGroup: vi.fn(),
  prepareLocalAiRuntimeInstall: vi.fn(),
  installLocalAiRuntime: vi.fn(),
  prepareLocalAiRuntimeInstallSet: vi.fn(),
  installLocalAiRuntimeInstallSet: vi.fn(),
  cancelLocalAiRuntimeInstall: vi.fn(),
  checkLocalAiRuntimeUpdate: vi.fn(),
  repairLocalAiRuntime: vi.fn(),
  removeLocalAiRuntime: vi.fn(),
  onLocalAiRuntimeProgress: vi.fn(),
}));

const i18n = createI18n({
  legacy: false,
  locale: "en",
  missingWarn: false,
  fallbackWarn: false,
  messages: { en },
});

let progressListener: ((p: LocalAiRuntimeDownloadProgress) => void) | null = null;

function mountPanel(): VueWrapper {
  return mount(LocalAiComponentsPanel, {
    global: {
      plugins: [i18n],
      stubs: {
        VCard: { template: "<div><slot /></div>" },
        VCardTitle: { template: "<div><slot /></div>" },
        VCardText: { template: "<div><slot /></div>" },
        VCardActions: { template: "<div><slot /></div>" },
        VSpacer: { template: "<span />" },
        VIcon: true,
        VDivider: true,
        VAlert: { template: "<div data-test='alert'><slot /></div>" },
        VChip: { template: "<span data-test='chip'><slot /></span>" },
        VProgressLinear: { template: "<div data-test='progress' />" },
        VDialog: {
          props: ["modelValue"],
          template: "<div v-if='modelValue' data-test='confirm-dialog'><slot /></div>",
        },
        VBtn: {
          props: ["disabled", "loading"],
          template: "<button :disabled='disabled' @click=\"$emit('click')\"><slot /></button>",
        },
      },
    },
  });
}

describe("T07: LocalAiComponentsPanel v2 install-set view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    progressListener = null;
    vi.mocked(listLocalAiRuntimes).mockResolvedValue([
      { runtimeId: "embedding-xenova", state: "ready", installedVersion: "1.0.0", platform: "win32", arch: "x64" },
      { runtimeId: "voice-sherpa", state: "not_installed", platform: "win32", arch: "x64" },
    ]);
    vi.mocked(listLocalAiRuntimeGroup).mockResolvedValue([
      {
        runtimeId: "grounding-onnxruntime",
        state: "download_required",
        availableVersion: "1.2.0",
        archiveSizeBytes: 50 * 1024 * 1024,
        installedSizeBytes: 120 * 1024 * 1024,
        platform: "win32",
        arch: "x64",
      },
      {
        runtimeId: "grounding-model-gui-actor-2b-int4",
        state: "download_required",
        availableVersion: "0.9.0",
        archiveSizeBytes: 1500 * 1024 * 1024,
        installedSizeBytes: 1700 * 1024 * 1024,
        platform: "win32",
        arch: "x64",
      },
      {
        runtimeId: "grounding-model-gui-actor-2b-fp16",
        state: "incompatible",
        platform: "win32",
        arch: "x64",
      },
    ]);
    vi.mocked(checkLocalAiRuntimeUpdate).mockResolvedValue(null);
    vi.mocked(onLocalAiRuntimeProgress).mockImplementation((cb) => {
      progressListener = cb;
      return (): void => {
        progressListener = null;
      };
    });
    vi.mocked(prepareLocalAiRuntimeInstall).mockResolvedValue({
      operationId: "11111111-1111-4111-8111-111111111111",
      runtimeId: "voice-sherpa",
      runtimeVersion: "1.0.0",
      archiveSizeBytes: 1024,
      installedSizeBytes: 2048,
      consentToken: "22222222-2222-4222-8222-222222222222",
      expiresAt: "2026-12-30T00:00:00Z",
    });
    vi.mocked(installLocalAiRuntime).mockResolvedValue({
      operationId: "11111111-1111-4111-8111-111111111111",
      runtimeId: "voice-sherpa",
      runtimeVersion: "1.0.0",
      activated: true,
    });
    vi.mocked(prepareLocalAiRuntimeInstallSet).mockResolvedValue({
      operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      entries: [
        {
          runtimeId: "grounding-onnxruntime",
          runtimeVersion: "1.2.0",
          downloadSizeBytes: 50 * 1024 * 1024,
          installedSizeBytes: 120 * 1024 * 1024,
          identityHash: "a".repeat(64),
        },
        {
          runtimeId: "grounding-model-gui-actor-2b-int4",
          runtimeVersion: "0.9.0",
          downloadSizeBytes: 1500 * 1024 * 1024,
          installedSizeBytes: 1700 * 1024 * 1024,
          identityHash: "b".repeat(64),
        },
      ],
      totalDownloadBytes: 1550 * 1024 * 1024,
      totalInstalledBytes: 1820 * 1024 * 1024,
      consentToken: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      expiresAt: "2026-12-30T00:00:00Z",
    });
    vi.mocked(installLocalAiRuntimeInstallSet).mockResolvedValue({
      operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      installed: [
        { runtimeId: "grounding-onnxruntime", runtimeVersion: "1.2.0", activated: true },
        { runtimeId: "grounding-model-gui-actor-2b-int4", runtimeVersion: "0.9.0", activated: true },
      ],
    });
    vi.mocked(cancelLocalAiRuntimeInstall).mockResolvedValue({ cancelled: true });
    vi.mocked(repairLocalAiRuntime).mockResolvedValue({
      operationId: "33333333-3333-4333-8333-333333333333",
      runtimeId: "grounding-onnxruntime",
      runtimeVersion: "1.2.0",
      activated: true,
    });
    vi.mocked(removeLocalAiRuntime).mockResolvedValue({ removed: true });
  });

  it("loads both v1 runtimes and the computer-use v2 group with compatibility chips", async () => {
    const wrapper = mountPanel();
    await flushPromises();
    expect(listLocalAiRuntimes).toHaveBeenCalledTimes(1);
    expect(listLocalAiRuntimeGroup).toHaveBeenCalledWith("computer-use");
    const text = wrapper.text();
    expect(text).toContain("Local Embedding");
    expect(text).toContain("ONNX Runtime");
    expect(text).toContain("GUI-Actor 2B (INT4)");
    expect(text).toContain("Incompatible");
  });

  it("install-set requires combined consent showing total download and storage before installing", async () => {
    const wrapper = mountPanel();
    await flushPromises();

    const installSetBtn = wrapper.find("[data-test='install-set-grounding-model-gui-actor-2b-int4']");
    expect(installSetBtn.exists()).toBe(true);
    await installSetBtn.trigger("click");
    await flushPromises();

    expect(prepareLocalAiRuntimeInstallSet).toHaveBeenCalledWith([
      "grounding-onnxruntime",
      "grounding-model-gui-actor-2b-int4",
    ]);
    // Dialog must display combined download and storage before install runs.
    const dialog = wrapper.find("[data-test='confirm-dialog']");
    expect(dialog.exists()).toBe(true);
    expect(dialog.text()).toContain("1.5 GB");
    expect(dialog.text()).toContain("1.8 GB");
    expect(installLocalAiRuntimeInstallSet).not.toHaveBeenCalled();

    // Confirm installs with the exact operationId and consentToken.
    const confirmBtn = dialog.find("[data-test='confirm-accept']");
    await confirmBtn.trigger("click");
    await flushPromises();
    expect(installLocalAiRuntimeInstallSet).toHaveBeenCalledWith({
      operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      consentToken: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
  });

  it("surfaces progress and allows cancellation for an active v2 download", async () => {
    const wrapper = mountPanel();
    await flushPromises();

    progressListener?.({
      operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      runtimeId: "grounding-model-gui-actor-2b-int4",
      runtimeVersion: "0.9.0",
      phase: "downloading",
      downloadedBytes: 500 * 1024 * 1024,
      totalBytes: 1500 * 1024 * 1024,
      percent: 33,
    });
    await flushPromises();

    const cancelBtn = wrapper.find("[data-test='cancel-grounding-model-gui-actor-2b-int4']");
    expect(cancelBtn.exists()).toBe(true);
    await cancelBtn.trigger("click");
    expect(cancelLocalAiRuntimeInstall).toHaveBeenCalledWith("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  });

  it("surfaces per-entry failure and deferred activation cleanly", async () => {
    vi.mocked(installLocalAiRuntimeInstallSet).mockResolvedValueOnce({
      operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      installed: [{ runtimeId: "grounding-onnxruntime", runtimeVersion: "1.2.0", activated: false }],
      failedRuntimeId: "grounding-model-gui-actor-2b-int4",
      errorCode: "runtime_busy",
    });
    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find("[data-test='install-set-grounding-model-gui-actor-2b-int4']").trigger("click");
    await flushPromises();
    await wrapper.find("[data-test='confirm-accept']").trigger("click");
    await flushPromises();

    const alert = wrapper.find("[data-test='alert']");
    expect(alert.exists()).toBe(true);
    expect(alert.text().length).toBeGreaterThan(0);
  });

  it("supports repair and removal on installed v2 components", async () => {
    vi.mocked(listLocalAiRuntimeGroup).mockResolvedValue([
      { runtimeId: "grounding-onnxruntime", state: "ready", installedVersion: "1.2.0", platform: "win32", arch: "x64" },
      { runtimeId: "grounding-model-gui-actor-2b-int4", state: "corrupted", installedVersion: "0.9.0", platform: "win32", arch: "x64" },
    ]);
    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find("[data-test='repair-grounding-model-gui-actor-2b-int4']").trigger("click");
    await flushPromises();
    expect(repairLocalAiRuntime).toHaveBeenCalledWith("grounding-model-gui-actor-2b-int4");

    await wrapper.find("[data-test='remove-grounding-onnxruntime']").trigger("click");
    await flushPromises();
    await wrapper.find("[data-test='confirm-accept']").trigger("click");
    await flushPromises();
    expect(removeLocalAiRuntime).toHaveBeenCalledWith("grounding-onnxruntime", false);
  });

  it("provides all new v2 component i18n keys across en, zh, es, fr, de, and ja", () => {
    const requiredKeys = [
      "computer_use_section_title",
      "grounding_onnxruntime_title",
      "grounding_model_int4_title",
      "grounding_model_fp16_title",
      "install_set",
      "install_set_confirm",
      "total_download",
      "total_storage",
      "update",
      "deferred_activation",
    ] as const;
    for (const [locale, bundle] of Object.entries({ en, zh, es, fr, de, ja })) {
      const section = (bundle as { localAiRuntime?: Record<string, unknown> }).localAiRuntime ?? {};
      for (const key of requiredKeys) {
        expect(typeof section[key], `${locale}.localAiRuntime.${key}`).toBe("string");
        expect((section[key] as string).length, `${locale}.localAiRuntime.${key}`).toBeGreaterThan(0);
      }
    }
  });
});
