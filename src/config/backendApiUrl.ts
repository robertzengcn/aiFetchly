import { normalizeViteLoginUrlString, resolveViteLoginBase } from "@/config/viteLoginUrl";

export interface BackendApiBase {
  value: string;
  source: "VITE_API_BASE_URL" | "VITE_LOGIN_URL" | "development-fallback";
}

/** Invalid explicit API configuration must never send tokens to a fallback host. */
export function resolveConfiguredBackendApiBase(): string | undefined {
  const raw: string | undefined = process.env.VITE_API_BASE_URL;
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  let url: URL;
  try {
    url = new URL(normalizeViteLoginUrlString(raw));
  } catch {
    throw new Error("VITE_API_BASE_URL must be an absolute API origin");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("VITE_API_BASE_URL requires HTTPS outside localhost");
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("VITE_API_BASE_URL must contain only the API origin, without credentials, paths or queries");
  }
  return url.origin;
}

/** Config-only fallback keeps already supported website /apis routing intact. */
export function resolveBackendApiBase(): BackendApiBase {
  const configured = resolveConfiguredBackendApiBase();
  if (configured) return { value: configured, source: "VITE_API_BASE_URL" };
  const login = resolveViteLoginBase()?.value;
  if (!login) return { value: "http://localhost:3000/apis", source: "development-fallback" };
  let url: URL;
  try {
    url = new URL(login);
  } catch {
    throw new Error("VITE_LOGIN_URL must be a valid absolute website URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("VITE_LOGIN_URL must be an HTTP(S) website URL without credentials or queries");
  }
  return { value: `${url.href.replace(/\/+$/, "")}/apis`, source: "VITE_LOGIN_URL" };
}

export function buildBackendApiUrl(path: string): string {
  if (!/^\/api(?:\/|$)/.test(path) || path.includes("\\") || path.includes("#")) {
    throw new Error("Backend requests must use an application API path");
  }
  for (const segment of path.split("?", 1)[0].split("/")) {
    const decoded = decodeURIComponent(segment);
    if (decoded === "." || decoded === ".." || /[/%\\\0]/.test(decoded)) {
      throw new Error("Invalid application API path");
    }
  }
  return resolveBackendApiBase().value + path;
}

export function buildBackendWebSocketUrl(): string {
  const url = new URL(buildBackendApiUrl("/api/ws/connect"));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}
