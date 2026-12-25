/**
 * Packaged Electron launches from Finder, LaunchServices, and the Mac App
 * Store do not set NODE_ENV. Treating a missing NODE_ENV as development
 * disables GPU acceleration and applies the looser Vite CSP in production.
 */
export interface RuntimeModeInput {
  isPackaged: boolean;
  nodeEnv: string | undefined;
}

export function resolveRuntimeIsDevelopment(
  input: RuntimeModeInput
): boolean {
  if (input.isPackaged) {
    return false;
  }
  return input.nodeEnv !== "production";
}
