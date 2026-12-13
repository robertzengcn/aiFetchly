/**
 * Per-run safety tracker for scheduled loops (technical design §12.4, UCS-17c
 * and UCS-18). Tracks sources read, injection warnings, executed/blocked/paused
 * sinks, enforces the per-run caps, and builds the localized safety digest.
 */
import type {
  InjectionCategory,
  SafetyDigest,
} from "@/entityTypes/untrustedContentTypes";

export interface ScheduledRunSafetyLimits {
  readonly emailCap: number;
  readonly fileCap: number;
}

export type SinkExecutionKind = "emailActions" | "fileWrites" | "other";

export class ScheduledRunSafetyTracker {
  private limits: ScheduledRunSafetyLimits;
  private sourcesRead = 0;
  private readonly sourceOrigins = new Set<string>();
  private injectionWarnings = 0;
  private readonly injectionCategories: InjectionCategory[] = [];
  private executed = { emailActions: 0, fileWrites: 0, other: 0 };
  private readonly sinksBlocked: { toolName: string; reason: string }[] = [];
  private readonly sinksPaused: { toolName: string; reason: string }[] = [];
  private provenanceBlocks = 0;

  constructor(limits: ScheduledRunSafetyLimits) {
    this.limits = limits;
  }

  recordSourceRead(origin: string): void {
    this.sourcesRead += 1;
    if (origin.length > 0) {
      this.sourceOrigins.add(origin);
    }
  }

  recordInjectionWarning(category: InjectionCategory): void {
    this.injectionWarnings += 1;
    if (category !== "none") {
      this.injectionCategories.push(category);
    }
  }

  recordSinkExecuted(kind: SinkExecutionKind, count: number = 1): void {
    this.executed[kind] += Math.max(0, Math.floor(count));
  }

  recordSinkBlocked(toolName: string, reason: string): void {
    this.sinksBlocked.push({ toolName, reason });
    if (reason === "provenance") {
      this.provenanceBlocks += 1;
    }
  }

  recordSinkPaused(toolName: string, reason: string): void {
    this.sinksPaused.push({ toolName, reason });
  }

  canRunEmailSink(): boolean {
    return this.executed.emailActions < this.limits.emailCap;
  }

  canRunFileSink(): boolean {
    return this.executed.fileWrites < this.limits.fileCap;
  }

  hadSecuritySignal(): boolean {
    return this.injectionWarnings > 0 || this.provenanceBlocks > 0;
  }

  buildDigest(): SafetyDigest {
    return {
      sourcesRead: this.sourcesRead,
      sourceOrigins: [...this.sourceOrigins],
      injectionWarnings: this.injectionWarnings,
      injectionCategories: [...this.injectionCategories],
      sinksExecuted: {
        emailActions: this.executed.emailActions,
        fileWrites: this.executed.fileWrites,
        other: this.executed.other,
      },
      sinksBlocked: [...this.sinksBlocked],
      sinksPaused: [...this.sinksPaused],
    };
  }
}
