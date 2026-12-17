import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPackagedWorkerEnv } from "@/utils/packagedWorkerPath";

describe("packaged backend URL forwarding", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("forwards embedded website and API settings without changing user auth", () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.aifetchly.com");
    vi.stubEnv("VITE_LOGIN_URL", "https://www.aifetchly.com");
    const env = buildPackagedWorkerEnv({ extraEnv: { WORKER_AUTH_TOKEN: "synthetic-user-token" } });
    expect(env.VITE_API_BASE_URL).toBe("https://api.aifetchly.com");
    expect(env.VITE_LOGIN_URL).toBe("https://www.aifetchly.com");
    expect(env.WORKER_AUTH_TOKEN).toBe("synthetic-user-token");
    expect(env.NODE_OPTIONS).toBe("");
  });
  it("keeps explicitly injected test worker environments isolated", () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.aifetchly.com");
    const env = buildPackagedWorkerEnv({ processEnv: { VITE_API_BASE_URL: "http://localhost:8089", VITE_LOGIN_URL: "http://localhost:3000" } });
    expect(env.VITE_API_BASE_URL).toBe("http://localhost:8089");
    expect(env.VITE_LOGIN_URL).toBe("http://localhost:3000");
  });
});
