import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { createI18n } from "vue-i18n";

const getloginUserInfoMock = vi.fn();
const signoutMock = vi.fn();
const openWebsiteMock = vi.fn();
const getAppNameMock = vi.fn();

vi.mock("@/views/api/users", () => ({
  GetloginUserInfo: (...args: unknown[]): unknown => getloginUserInfoMock(...args),
  Signout: (...args: unknown[]): unknown => signoutMock(...args),
}));

vi.mock("@/views/api/app", () => ({
  getAppName: (...args: unknown[]): unknown => getAppNameMock(...args),
  openWebsite: (...args: unknown[]): unknown => openWebsiteMock(...args),
}));

vi.mock("@/views/api/layout", () => ({
  receiveSystemMessage: vi.fn(),
}));

vi.mock("@/views/api/language", () => ({
  getLanguagePreference: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/views/api/aiChatWorkspace", () => ({
  isWorkspaceRedesignEnabled: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/views/api/aiChatWorkspaceActions", () => ({
  recordWorkspaceActionCount: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/views/utils/initializeFontScale", () => ({
  initializeSavedFontScale: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/views/utils/browserLanguageDetection", () => ({
  initializeLanguageDetection: vi.fn(),
}));

vi.mock("@/views/utils/languageSynchronization", () => ({
  initializeLanguageSynchronization: vi.fn().mockResolvedValue(undefined),
  syncLanguageChange: vi.fn().mockResolvedValue(undefined),
}));

import Layout from "@/views/layout/layout.vue";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  missingWarn: false,
  fallbackWarn: false,
  messages: {
    en: {
      route: { dashboard: "Dashboard" },
      layout: {
        platform_subtitle: "AI Agent",
        upgrade_plan: "Upgrade",
        system_setting: "System Setting",
        login_out: "Login Out",
        try_new_shell: "New navigation",
        pricing_url_missing: "Pricing page URL is not configured",
      },
      about: {
        open_website_failed: "Could not open the website. Try again later.",
      },
    },
  },
});

async function mountLayout(): Promise<{ wrapper: VueWrapper }> {
  const pinia = createPinia();
  setActivePinia(pinia);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/login", component: { template: "<div />" } },
      { path: "/systemsetting/index", component: { template: "<div />" } },
      { path: "/dashboard/home", component: { template: "<div />" } },
      { path: "/aiworkspace", name: "AI_Chat_Workspace", component: { template: "<div />" } },
    ],
  });
  const wrapper = mount(Layout, {
    global: {
      plugins: [pinia, i18n, router],
      stubs: {
        "v-layout": { template: "<div><slot /></div>" },
        "v-navigation-drawer": { template: "<aside><slot /></aside>" },
        "v-divider": true,
        "v-list": { template: "<div><slot /></div>" },
        "v-list-subheader": { template: "<div><slot /></div>" },
        "v-list-group": { template: '<div><slot name="activator" /><slot /></div>' },
        "v-list-item": {
          template:
            '<button v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>',
          emits: ["click"],
        },
        "v-list-item-title": { template: "<div><slot /></div>" },
        "v-list-item-subtitle": { template: "<div><slot /></div>" },
        "v-menu": { template: '<div><slot name="activator" /><slot /></div>' },
        "v-avatar": { template: "<div><slot /></div>" },
        "v-icon": true,
        "v-btn": { template: "<button><slot /></button>" },
        "v-spacer": true,
        Breadcrumbs: true,
        NoticeSnackbar: true,
        AiChatV2: true,
        AppCenterRouteHost: true,
        AppNoticeHost: true,
        AppConfirmHost: true,
        AiArtifactWorkspace: true,
      },
    },
  });
  await router.isReady();
  await flushPromises();
  return { wrapper };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAppNameMock.mockResolvedValue("AiFetchly");
  signoutMock.mockResolvedValue(undefined);
  openWebsiteMock.mockResolvedValue(undefined);
  getloginUserInfoMock.mockResolvedValue({
    name: "Test User",
    email: "t@example.com",
    plans: [{ planName: "Plus", planId: "PLUS", status: "active" }],
  });
});

describe("layout.vue legacy account plan item", () => {
  it("opens the official website when clicking plan_menu_item on a paid plan", async () => {
    const { wrapper } = await mountLayout();
    const planItem = wrapper.get(".plan_menu_item");
    await planItem.trigger("click");
    await flushPromises();
    expect(openWebsiteMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("opens the official website when clicking plan_menu_item on a free plan", async () => {
    getloginUserInfoMock.mockResolvedValue({
      name: "Test User",
      email: "t@example.com",
      plans: [{ planName: "Community", status: "active" }],
    });
    const { wrapper } = await mountLayout();
    const planItem = wrapper.get(".plan_menu_item");
    await planItem.trigger("click");
    await flushPromises();
    expect(openWebsiteMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("shows an error message if opening the official website fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    openWebsiteMock.mockRejectedValueOnce(new Error("OPEN_WEBSITE_FAILED"));
    const { wrapper } = await mountLayout();

    await wrapper.get(".plan_menu_item").trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Could not open the website. Try again later.");
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
    wrapper.unmount();
  });
});
