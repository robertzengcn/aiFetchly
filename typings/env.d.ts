// / <reference types="vite/client" />
interface ImportMetaEnv {
  readonly MODE: string;
  BASE_URL: string;
  PROD: boolean;
  SSR: boolean;
  readonly VITE_LOGIN_URL?: string;
  readonly VITE_LOGIN_URL_TEST?: string;
  /** Public website opened from the About page. Independent of the API host. */
  readonly VITE_WEBSITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
