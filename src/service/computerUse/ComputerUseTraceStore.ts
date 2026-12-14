/**
 * Opt-in Computer Use trace store (T08; CU-DEBUG-03–08, CU-PERM-08; design §13).
 *
 * Traces are strictly opt-in (off by default via `debugCaptureEnabled`),
 * bounded by retention days AND a disk byte cap, redacted by default
 * (typed content, paths, credentials and image data URIs stripped), and
 * exported ONLY after explicit user review (`reviewedConsent: true`) in the
 * canonical `trace-manifest-v1` shape. Never replays desktop input.
 *
 * Electron-free.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import { sanitizeHistoryText } from "@/service/computerUse/ComputerUseHistory";

const SAFE_TRACE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MS_PER_DAY = 24 * 60 * 60 * 1_000;

/** Canonical `trace-manifest-v1` document (plugin contracts/traces/trace-manifest-v1.schema.json). */
export interface TraceManifestV1 {
  readonly schemaVersion: 1;
  readonly traceId: string;
  readonly contractVersions: {
    readonly tools: number;
    readonly desktop: number;
    readonly grounding: number;
  };
  readonly configuration?: {
    readonly modelConfigurationId: string;
    readonly adapterId?: string;
    readonly adapterVersion?: string;
    readonly onnxRuntimeVersion?: string;
    readonly executionProvider?: "dml" | "coreml" | "cpu";
    readonly preprocessingRevision: string;
    readonly decodingRevision: string;
    readonly calibrationRevision: string;
    readonly modelManifestSha256?: string;
  };
  readonly target: {
    readonly windowTitle?: string;
    readonly appId?: string;
    readonly os?: string;
    readonly displayMetadata?: {
      readonly scaling: number;
      readonly locale?: string;
      readonly theme?: string;
    };
    readonly consent: boolean;
  };
  readonly plannerMode: "local_only" | "visual_planner";
  readonly steps: readonly {
    readonly stepId: string;
    readonly observation?: string;
    readonly grounding?: string;
    readonly action?: string;
    readonly verification?: string;
  }[];
  readonly annotations?: string;
  readonly redacted: boolean;
}

interface StoredTraceEnvelope {
  readonly recordedAtMs: number;
  readonly manifest: TraceManifestV1;
}

export interface RecordTraceInput {
  readonly traceId: string;
  readonly windowTitle?: string;
  readonly appId?: string;
  readonly os?: string;
  readonly plannerMode: "local_only" | "visual_planner";
  readonly configuration?: TraceManifestV1["configuration"];
  readonly steps: readonly {
    readonly stepId: string;
    readonly observation?: string;
    readonly grounding?: string;
    readonly action?: string;
    readonly verification?: string;
  }[];
  readonly annotations?: string;
}

export interface ComputerUseTraceStore {
  /** Record one trace bundle if opt-in is enabled; returns null when disabled. */
  recordTrace(input: RecordTraceInput): Promise<TraceManifestV1 | null>;
  /** List retained traces (newest first). */
  listTraces(): Promise<TraceManifestV1[]>;
  /** Export a trace bundle ONLY with explicit reviewed consent (`target.consent = true`). */
  exportReviewedTrace(input: {
    readonly traceId: string;
    readonly reviewedConsent: boolean;
  }): Promise<TraceManifestV1>;
  /** Enforce retention-day and byte-cap bounds, pruning oldest traces first. */
  prune(): Promise<{ readonly removedIds: readonly string[]; readonly retainedBytes: number }>;
}

export function createComputerUseTraceStore(deps: {
  readonly tracesDir: string;
  readonly isEnabled: () => boolean;
  readonly retentionDays: () => number;
  readonly maxTotalBytes?: number;
  readonly now?: () => number;
}): ComputerUseTraceStore {
  const now = deps.now ?? ((): number => Date.now());
  const maxTotalBytes = deps.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  const tracePath = (traceId: string): string => {
    if (!SAFE_TRACE_ID.test(traceId)) {
      throw new ComputerUseError("unknown_error", `Invalid trace id '${traceId}'`);
    }
    return path.join(deps.tracesDir, `${traceId}.json`);
  };

  const readAllEnvelopes = async (): Promise<
    Array<{ readonly file: string; readonly traceId: string; readonly bytes: number; readonly envelope: StoredTraceEnvelope }>
  > => {
    let entries: string[];
    try {
      entries = await fs.readdir(deps.tracesDir);
    } catch {
      return [];
    }
    const out: Array<{
      readonly file: string;
      readonly traceId: string;
      readonly bytes: number;
      readonly envelope: StoredTraceEnvelope;
    }> = [];
    for (const name of entries) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(deps.tracesDir, name);
      try {
        const raw = await fs.readFile(file, "utf8");
        const envelope = JSON.parse(raw) as StoredTraceEnvelope;
        if (typeof envelope?.recordedAtMs !== "number" || typeof envelope?.manifest?.traceId !== "string") {
          continue;
        }
        out.push({
          file,
          traceId: envelope.manifest.traceId,
          bytes: Buffer.byteLength(raw, "utf8"),
          envelope,
        });
      } catch {
        /* ignore unreadable/corrupt trace files */
      }
    }
    return out;
  };

  const prune = async (): Promise<{ readonly removedIds: readonly string[]; readonly retainedBytes: number }> => {
    const items = await readAllEnvelopes();
    const cutoff = now() - Math.max(1, deps.retentionDays()) * MS_PER_DAY;
    const removedIds: string[] = [];
    const live: typeof items = [];
    for (const item of items) {
      if (item.envelope.recordedAtMs < cutoff) {
        await fs.rm(item.file, { force: true }).catch(() => undefined);
        removedIds.push(item.traceId);
      } else {
        live.push(item);
      }
    }
    // Oldest first for byte-cap eviction.
    live.sort((a, b) => a.envelope.recordedAtMs - b.envelope.recordedAtMs);
    let totalBytes = live.reduce((sum, item) => sum + item.bytes, 0);
    while (totalBytes > maxTotalBytes && live.length > 0) {
      const oldest = live.shift()!;
      await fs.rm(oldest.file, { force: true }).catch(() => undefined);
      removedIds.push(oldest.traceId);
      totalBytes -= oldest.bytes;
    }
    return { removedIds, retainedBytes: totalBytes };
  };

  return {
    async recordTrace(input: RecordTraceInput): Promise<TraceManifestV1 | null> {
      if (!deps.isEnabled()) return null;
      const targetPath = tracePath(input.traceId);
      const manifest: TraceManifestV1 = {
        schemaVersion: 1,
        traceId: input.traceId,
        contractVersions: { tools: 1, desktop: 1, grounding: 1 },
        ...(input.configuration ? { configuration: input.configuration } : {}),
        target: {
          ...(input.windowTitle !== undefined
            ? { windowTitle: sanitizeHistoryText(input.windowTitle, 200) }
            : {}),
          ...(input.appId !== undefined ? { appId: sanitizeHistoryText(input.appId, 256) } : {}),
          ...(input.os !== undefined ? { os: sanitizeHistoryText(input.os, 64) } : {}),
          // Consent stays false until an explicit reviewed export.
          consent: false,
        },
        plannerMode: input.plannerMode,
        steps: input.steps.slice(0, 5_000).map((step) => ({
          stepId: step.stepId.slice(0, 128),
          ...(step.observation !== undefined
            ? { observation: sanitizeHistoryText(step.observation, 512) }
            : {}),
          ...(step.grounding !== undefined
            ? { grounding: sanitizeHistoryText(step.grounding, 512) }
            : {}),
          ...(step.action !== undefined ? { action: sanitizeHistoryText(step.action, 512) } : {}),
          ...(step.verification !== undefined
            ? { verification: sanitizeHistoryText(step.verification, 512) }
            : {}),
        })),
        ...(input.annotations !== undefined
          ? { annotations: sanitizeHistoryText(input.annotations, 512) }
          : {}),
        redacted: true,
      };
      await fs.mkdir(deps.tracesDir, { recursive: true });
      const envelope: StoredTraceEnvelope = { recordedAtMs: now(), manifest };
      await fs.writeFile(targetPath, JSON.stringify(envelope, null, 2), "utf8");
      await prune();
      return manifest;
    },

    async listTraces(): Promise<TraceManifestV1[]> {
      const items = await readAllEnvelopes();
      items.sort((a, b) => b.envelope.recordedAtMs - a.envelope.recordedAtMs);
      return items.map((item) => item.envelope.manifest);
    },

    async exportReviewedTrace(input: {
      readonly traceId: string;
      readonly reviewedConsent: boolean;
    }): Promise<TraceManifestV1> {
      if (!input.reviewedConsent) {
        throw new ComputerUseError(
          "permission_denied",
          "Exporting a Computer Use trace requires explicit user review and consent",
          "after_user_action"
        );
      }
      const raw = await fs.readFile(tracePath(input.traceId), "utf8").catch(() => null);
      if (!raw) {
        throw new ComputerUseError("unknown_error", `Trace '${input.traceId}' not found`);
      }
      const envelope = JSON.parse(raw) as StoredTraceEnvelope;
      return {
        ...envelope.manifest,
        target: { ...envelope.manifest.target, consent: true },
        redacted: true,
      };
    },

    prune,
  };
}
