import { normalizeViteLoginUrlString } from "@/config/viteLoginUrl";

/**
 * Resolves the public website URL for the About page in the main process.
 *
 * Do NOT use `import.meta.env` here. In a packaged ASAR build, Vite's
 * `import.meta` transform emits `new URL(import.meta.url)`, which fails
 * because ASAR paths are not valid file URLs.
 *
 * `process.env.VITE_WEBSITE_URL` is embedded at build time via `define` in
 * `vite.main.config.mjs`. CI writes `VITE_WEBSITE_URL=<value>` into `.env`
 * before building, and `loadEnv()` populates `process.env` at build time.
 *
 * This is the site shown on About aiFetchly. It is independent of
 * `VITE_LOGIN_URL`, which is the API / login host.
 */

export type ViteWebsiteResolved = {
  value: string;
  source: "process.env.VITE_WEBSITE_URL";
};

/**
 * Returns the configured public website, or `undefined` when it is unset.
 *
 * `process.env.VITE_WEBSITE_URL` is replaced with a string literal at build
 * time, so the packaged app does not need a `.env` file at runtime.
 */
export function resolveViteWebsiteBase(): ViteWebsiteResolved | undefined {
  // Replaced at build time via vite.main.config.mjs
  // define: { 'process.env.VITE_WEBSITE_URL': JSON.stringify(...) }
  const raw: string | undefined = process.env.VITE_WEBSITE_URL;
  if (typeof raw !== "string") return undefined;
  const t = normalizeViteLoginUrlString(raw);
  if (t.length === 0 || t === "undefined" || t === "null") return undefined;
  return { value: t, source: "process.env.VITE_WEBSITE_URL" };
}
