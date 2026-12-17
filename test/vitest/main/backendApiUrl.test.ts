import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBackendApiUrl, buildBackendWebSocketUrl, resolveBackendApiBase } from "@/config/backendApiUrl";

describe("separate website and native API configuration", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "");
    vi.stubEnv("VITE_LOGIN_URL", "https://www.aifetchly.com/");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("uses the dedicated API without changing the login origin", () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.aifetchly.com/");
    expect(buildBackendApiUrl("/api/auth/refresh")).toBe("https://api.aifetchly.com/api/auth/refresh");
    expect(buildBackendApiUrl("/api/desktop-auth/exchange")).toBe("https://api.aifetchly.com/api/desktop-auth/exchange");
    expect(buildBackendWebSocketUrl()).toBe("wss://api.aifetchly.com/api/ws/connect");
    expect(process.env.VITE_LOGIN_URL).toBe("https://www.aifetchly.com/");
  });
  it("retains legacy website routing when API configuration is absent", () => {
    expect(resolveBackendApiBase().source).toBe("VITE_LOGIN_URL");
    expect(buildBackendApiUrl("/api/auth/refresh")).toBe("https://www.aifetchly.com/apis/api/auth/refresh");
    expect(buildBackendWebSocketUrl()).toBe("wss://www.aifetchly.com/apis/api/ws/connect");
  });
  it("supports local Go endpoints and legacy local development", () => {
    vi.stubEnv("VITE_API_BASE_URL", "http://localhost:8089");
    expect(buildBackendWebSocketUrl()).toBe("ws://localhost:8089/api/ws/connect");
    vi.stubEnv("VITE_API_BASE_URL", "");
    vi.stubEnv("VITE_LOGIN_URL", "");
    expect(resolveBackendApiBase().source).toBe("development-fallback");
    expect(buildBackendApiUrl("/api/user/info")).toBe("http://localhost:3000/apis/api/user/info");
  });
  it("fails closed for invalid explicit configuration instead of falling back", () => {
    for (const value of ["undefined", "null", "/api", "http://api.example.com", "https://user:secret@api.example.com", "https://api.example.com/api", "https://api.example.com/apis", "https://api.example.com?token=value"]) {
      vi.stubEnv("VITE_API_BASE_URL", value);
      expect(() => buildBackendApiUrl("/api/user/info")).toThrow();
    }
  });
  it("normalizes quoted origins and rejects cross-origin/traversal paths", () => {
    vi.stubEnv("VITE_API_BASE_URL", ' "https://api.aifetchly.com/" ');
    expect(buildBackendApiUrl("/api/user/info?view=basic")).toBe("https://api.aifetchly.com/api/user/info?view=basic");
    for (const path of ["https://other.example/api/user", "//other.example/api/user", "/admin", "/api/../admin", "/api/%2e%2e/admin", "/api/a%2fb", "/api/%252fadmin"]) {
      expect(() => buildBackendApiUrl(path)).toThrow();
    }
  });
});
