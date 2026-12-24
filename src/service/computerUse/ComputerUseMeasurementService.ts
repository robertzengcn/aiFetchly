/**
 * Computer Use measurement harness (design §10.5.5, CU-SESSION-13).
 *
 * Records the PRD §8 provisional-target metrics with one monotonic clock:
 * stop acknowledgment, last input after stop, stop completion, observation
 * latency, warm grounding latency, and worker cold start. Percentiles are
 * computed over recorded samples; the hard gate ("no input after stop
 * acknowledgment") is asserted by comparing dispatch timestamps with the
 * revocation timestamp, both captured through this service.
 */
import type {
  ComputerUseMeasurement,
  ComputerUseMetricName,
} from "@/entityTypes/computerUseTypes";

/** Clock seam; must be monotonic within a session's lifetime. */
export type MonotonicClock = () => number;

export interface MeasurementSample {
  readonly metric: ComputerUseMetricName;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly durationMs: number;
  readonly sessionId: string;
}

/** PRD §8 / T03 minimum trials per native stop metric before qualification. */
export const STOP_QUALIFICATION_MIN_TRIALS = 50;

/** PRD §8 / T03 provisional p95 latency targets (ms). */
export const STOP_QUALIFICATION_TARGETS_MS = {
  stop_acknowledgment_ms: 250,
  stop_completion_ms: 1_000,
  overlay_display_ms: 500,
} as const;

export type StopQualificationMetricName = keyof typeof STOP_QUALIFICATION_TARGETS_MS;

export interface StopQualificationMetricReport {
  readonly count: number;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly max: number | null;
  readonly targetP95Ms: number;
  readonly meetsMinTrials: boolean;
  readonly meetsTarget: boolean;
}

export interface StopQualificationReport {
  readonly qualified: boolean;
  readonly minTrials: number;
  readonly totalPostStopViolations: number;
  readonly metrics: Record<StopQualificationMetricName, StopQualificationMetricReport>;
}

export class ComputerUseMeasurementService {
  private readonly clock: MonotonicClock;
  private readonly samples = new Map<ComputerUseMetricName, MeasurementSample[]>();
  /** Revocation timestamps per session (stop-ack anchor). */
  private readonly stopAcknowledgedAt = new Map<string, number>();
  /** Last dispatch timestamp per session. */
  private readonly lastDispatchAt = new Map<string, number>();

  constructor(
    // Audit F17: performance.now() is monotonic — wall-clock adjustments
    // (NTP steps, manual clock changes) can never corrupt safety timings.
    clock: MonotonicClock = () => performance.now()
  ) {
    this.clock = clock;
  }

  /** Begin a timed measurement; call `.end()` on the returned handle. */
  begin(metric: ComputerUseMetricName, sessionId: string): { end: () => number } {
    const startedAt = this.clock();
    let ended = false;
    return {
      end: () => {
        if (ended) return -1;
        ended = true;
        const endedAt = this.clock();
        const sample: MeasurementSample = {
          metric,
          startedAt,
          endedAt,
          durationMs: endedAt - startedAt,
          sessionId,
        };
        this.recordSample(sample);
        return sample.durationMs;
      },
    };
  }

  /** Record a span whose endpoints were captured elsewhere. */
  recordSpan(
    metric: ComputerUseMetricName,
    sessionId: string,
    startedAt: number,
    endedAt: number
  ): void {
    this.recordSample({
      metric,
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      sessionId,
    });
  }

  /** Anchor: the stop was acknowledged (generation revoked) at `at`. */
  markStopAcknowledged(sessionId: string, at: number = this.clock()): void {
    this.stopAcknowledgedAt.set(sessionId, at);
  }

  /** Anchor: input was dispatched at `at` (adapter-reported monotonic ts). */
  markDispatch(sessionId: string, at: number = this.clock()): void {
    const previous = this.lastDispatchAt.get(sessionId);
    if (previous === undefined || at > previous) {
      this.lastDispatchAt.set(sessionId, at);
    }
  }

  /**
   * The PRD hard gate: no input dispatched after stop acknowledgment.
   * Violations are surfaced with the delta for the run report.
   */
  stopGateViolations(sessionId: string): Array<{ dispatchedAfterMs: number }> {
    const acknowledged = this.stopAcknowledgedAt.get(sessionId);
    if (acknowledged === undefined) return [];
    const last = this.lastDispatchAt.get(sessionId);
    if (last === undefined || last <= acknowledged) return [];
    return [{ dispatchedAfterMs: last - acknowledged }];
  }

  /** Percentile helper (nearest-rank). */
  static percentile(values: readonly number[], p: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const rank = Math.min(
      sorted.length,
      Math.max(1, Math.ceil((p / 100) * sorted.length))
    );
    return sorted[rank - 1];
  }

  /** Aggregated snapshot: p50/p95/max per metric. */
  snapshot(): Record<
    ComputerUseMetricName,
    { count: number; p50: number | null; p95: number | null; max: number | null }
  > {
    const out = {} as Record<
      ComputerUseMetricName,
      { count: number; p50: number | null; p95: number | null; max: number | null }
    >;
    for (const [metric, samples] of this.samples) {
      const durations = samples.map((s) => s.durationMs);
      out[metric] = {
        count: samples.length,
        p50: ComputerUseMeasurementService.percentile(durations, 50),
        p95: ComputerUseMeasurementService.percentile(durations, 95),
        max: durations.length ? Math.max(...durations) : null,
      };
    }
    return out;
  }

  /**
   * T03 / PRD §8 stop qualification gate: requires at least `minTrials` (50)
   * per metric, zero post-acknowledgement input violations across all sessions,
   * and p95 within the provisional targets (<=250 ms ack, <=1 s exit, <=500 ms overlay).
   */
  evaluateStopQualification(options: { readonly minTrials?: number } = {}): StopQualificationReport {
    const minTrials = options.minTrials ?? STOP_QUALIFICATION_MIN_TRIALS;
    const agg = this.snapshot();
    const metrics = {} as Record<StopQualificationMetricName, StopQualificationMetricReport>;
    let allMetricsPass = true;
    for (const metric of Object.keys(STOP_QUALIFICATION_TARGETS_MS) as StopQualificationMetricName[]) {
      const targetP95Ms = STOP_QUALIFICATION_TARGETS_MS[metric];
      const stats = agg[metric] ?? { count: 0, p50: null, p95: null, max: null };
      const meetsMinTrials = stats.count >= minTrials;
      const meetsTarget = stats.p95 !== null && stats.p95 <= targetP95Ms;
      if (!meetsMinTrials || !meetsTarget) {
        allMetricsPass = false;
      }
      metrics[metric] = {
        count: stats.count,
        p50: stats.p50,
        p95: stats.p95,
        max: stats.max,
        targetP95Ms,
        meetsMinTrials,
        meetsTarget,
      };
    }
    let totalPostStopViolations = 0;
    for (const sessionId of this.stopAcknowledgedAt.keys()) {
      totalPostStopViolations += this.stopGateViolations(sessionId).length;
    }
    return {
      qualified: allMetricsPass && totalPostStopViolations === 0,
      minTrials,
      totalPostStopViolations,
      metrics,
    };
  }

  /** Measurements in the renderer-safe record shape (no paths/secrets). */
  listMeasurements(): ComputerUseMeasurement[] {
    const out: ComputerUseMeasurement[] = [];
    for (const samples of this.samples.values()) {
      for (const sample of samples) {
        out.push({
          metric: sample.metric,
          sessionId: sample.sessionId,
          startedAt: sample.startedAt,
          endedAt: sample.endedAt,
          durationMs: sample.durationMs,
        });
      }
    }
    return out;
  }

  reset(): void {
    this.samples.clear();
    this.stopAcknowledgedAt.clear();
    this.lastDispatchAt.clear();
  }

  private recordSample(sample: SampleInput): void {
    const list = this.samples.get(sample.metric) ?? [];
    list.push(sample);
    this.samples.set(sample.metric, list);
  }
}

interface SampleInput {
  readonly metric: ComputerUseMetricName;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly durationMs: number;
  readonly sessionId: string;
}
