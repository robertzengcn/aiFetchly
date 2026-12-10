/**
 * Runtime probe worker — Zod IPC schemas (design §13.3).
 *
 * The probe worker is a short-lived Electron utilityProcess spawned during
 * local-AI-runtime install/repair. Its job: load a staged runtime's native
 * addon, report whether the required exports are present, and — for a runtime
 * that declares a health graph (audit R06) — initialize every declared
 * execution provider on that graph (CPU always included), then exit.
 *
 * Per CLAUDE.md, cross-process IPC payloads are validated with Zod on the
 * receiving side. The worker validates the inbound `probe` request; the main
 * process validates the outbound `result`.
 */
import { z } from "zod/v4";

/** Bound on the number of export names the parent may ask the worker to check. */
export const RUNTIME_PROBE_MAX_EXPORTS = 32;
export const RUNTIME_PROBE_MAX_PROVIDERS = 16;
export const RUNTIME_PROBE_MAX_ID_LENGTH = 128;
export const RUNTIME_PROBE_MAX_PATH_LENGTH = 1024;

/** A contained relative path: no drive/absolute prefix, no `..` segment. */
const CONTAINED_RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9][A-Za-z0-9._/-]*$/;

// Main -> Worker -----------------------------------------------------------

export const runtimeProbeRequestSchema = z.object({
  type: z.literal("probe"),
  requestId: z.string().min(1).max(RUNTIME_PROBE_MAX_ID_LENGTH),
  /** Staged runtime root to load the native addon from. */
  runtimeRoot: z.string().min(1).max(RUNTIME_PROBE_MAX_PATH_LENGTH),
  /** Native module name to require() relative to <runtimeRoot>/package.json. */
  entryModule: z.string().min(1).max(RUNTIME_PROBE_MAX_ID_LENGTH),
  /** Export names that must be function-typed for the runtime to be usable. */
  requiredExports: z
    .array(z.string().min(1).max(RUNTIME_PROBE_MAX_ID_LENGTH))
    .max(RUNTIME_PROBE_MAX_EXPORTS)
    .default([]),
  /**
   * Audit R06: execution providers the package declares. Each one must
   * initialize on the health graph; `cpu` is always checked as the fallback.
   */
  executionProviders: z
    .array(z.string().min(1).max(RUNTIME_PROBE_MAX_ID_LENGTH))
    .max(RUNTIME_PROBE_MAX_PROVIDERS)
    .optional(),
  /**
   * Audit R06: contained relative path of the packaged health graph (e.g.
   * `health/add.onnx`). When present, providers are initialized ON it.
   */
  healthGraphPath: z
    .string()
    .regex(CONTAINED_RELATIVE_PATH, "Health graph path must be contained and relative.")
    .max(RUNTIME_PROBE_MAX_PATH_LENGTH)
    .optional(),
});
export type RuntimeProbeRequest = z.infer<typeof runtimeProbeRequestSchema>;

// Worker -> Main -----------------------------------------------------------

const runtimeProbeExportSchema = z.object({
  name: z.string().min(1).max(RUNTIME_PROBE_MAX_ID_LENGTH),
  present: z.boolean(),
});

const runtimeProbeProviderSchema = z.object({
  name: z.string().min(1).max(RUNTIME_PROBE_MAX_ID_LENGTH),
  initialized: z.boolean(),
});

export const runtimeProbeResultSchema = z.object({
  type: z.literal("result"),
  requestId: z.string().min(1).max(RUNTIME_PROBE_MAX_ID_LENGTH),
  ok: z.boolean(),
  errorMessage: z.string().max(RUNTIME_PROBE_MAX_PATH_LENGTH).optional(),
  exports: z.array(runtimeProbeExportSchema).max(RUNTIME_PROBE_MAX_EXPORTS),
  /** Audit R06: per-provider initialization outcome on the health graph. */
  providers: z.array(runtimeProbeProviderSchema).max(RUNTIME_PROBE_MAX_PROVIDERS).optional(),
});
export type RuntimeProbeResult = z.infer<typeof runtimeProbeResultSchema>;
