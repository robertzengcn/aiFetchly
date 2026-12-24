/**
 * GUI-Actor pointer-grid peak decoder (audit B04, design §5.7–§5.9).
 *
 * The pointer head emits a 2-D activation grid. This decoder turns it into
 * ranked candidates with ABSOLUTE activation scores, so the calibrated
 * absence threshold compares like with like: a lone 0.0001 activation is a
 * 0.0001 score (absent), never a 1.0 "resolved" peak. The previous decoder
 * divided every peak by the grid maximum and capped candidates before any
 * spatial suppression, which both erased absolute activation and let a
 * plateau of equal cells crowd out a genuinely distinct peak.
 *
 * Order of operations (each step is pure):
 *   1. validate the grid (finite values, integer positive dims, exact length);
 *   2. local maxima over the 8-neighbourhood;
 *   3. cluster maxima within one cell of each other into ONE region (a
 *      plateau or two adjacent peaks are one region at grid resolution);
 *   4. rank regions by absolute peak activation, THEN cap the list;
 *   5. cross-check accessibility evidence (§9 AX-first): a dominant peak
 *      outside the AX region with nothing comparable inside is a
 *      contradiction and is never resolved.
 *
 * Absent and ambiguous decodings carry candidates for diagnostics only —
 * `toDispatchableTarget` yields no target for them (CU-VISION-07).
 */
import type {
  GroundingCandidate,
  GroundingOutcome,
} from "@/entityTypes/computerUseTypes";
import {
  classifyGrounding,
  type GroundingCalibration,
} from "@/childprocess/computer-use/GuiActorPostprocessor";
import {
  GroundingAdapterError,
} from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

/** Raw pointer-head output: a 2-D grid in row-major order. */
export interface PointerGrid {
  readonly data: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}

/** Accessibility-located control, normalized over the same model input. */
export interface AccessibilityRegion {
  readonly nx: number;
  readonly ny: number;
  readonly regionWidthNormalized: number;
  readonly regionHeightNormalized: number;
}

export interface PeakDecodingOptions {
  readonly accessibility?: AccessibilityRegion;
  readonly maxCandidates?: number;
}

export interface PeakDecoding {
  readonly outcome: GroundingOutcome;
  /** Ranked by absolute activation; diagnostics only unless `resolved`. */
  readonly candidates: readonly GroundingCandidate[];
  /** The model's dominant peak contradicts the accessibility evidence. */
  readonly contradictsAccessibility: boolean;
}

/** Contract maximum (GroundingModelAdapter.validateGroundResult). */
export const PEAK_DECODER_MAX_CANDIDATES = 4;
/** Maxima within this Chebyshev distance (cells) form one region. */
const REGION_RADIUS_CELLS = 1;
/** Scores are rounded to 6 decimals so Float32 noise never leaks into ranks. */
const SCORE_DECIMALS = 6;

interface Cell { readonly x: number; readonly y: number; readonly value: number }

interface Region {
  readonly peak: number;
  readonly centroidX: number;
  readonly centroidY: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export function decodePointerGrid(
  grid: PointerGrid,
  calibration: GroundingCalibration,
  options: PeakDecodingOptions = {}
): PeakDecoding {
  validateGrid(grid);
  const maxima = localMaxima(grid);
  const regions = clusterIntoRegions(maxima);
  const candidates = rankAndCap(regions, grid, options.maxCandidates ?? PEAK_DECODER_MAX_CANDIDATES);
  return crossCheckAccessibility(candidates, calibration, options.accessibility);
}

/** The only dispatchable form of a decoding: a resolved, AX-consistent top candidate. */
export function toDispatchableTarget(
  decoding: PeakDecoding
): GroundingCandidate | null {
  if (decoding.outcome !== "resolved" || decoding.contradictsAccessibility) {
    return null;
  }
  return decoding.candidates[0] ?? null;
}

function outputInvalid(message: string): GroundingAdapterError {
  return new GroundingAdapterError({ code: "output_invalid", message });
}

function validateGrid(grid: PointerGrid): void {
  if (
    !Number.isInteger(grid.width) ||
    !Number.isInteger(grid.height) ||
    grid.width <= 0 ||
    grid.height <= 0
  ) {
    throw outputInvalid("pointer grid dimensions must be positive integers");
  }
  if (grid.data.length !== grid.width * grid.height) {
    throw outputInvalid("pointer grid data length does not match its dimensions");
  }
  for (let i = 0; i < grid.data.length; i++) {
    if (!Number.isFinite(grid.data[i])) {
      throw outputInvalid("pointer activation grid carries a non-finite value");
    }
  }
}

function at(grid: PointerGrid, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) {
    return 0;
  }
  return grid.data[y * grid.width + x];
}

/** Positive cells that are ≥ every 8-neighbour (plateau cells all qualify). */
function localMaxima(grid: PointerGrid): Cell[] {
  const maxima: Cell[] = [];
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const value = at(grid, x, y);
      if (value > 0 && dominatesNeighbours(grid, x, y, value)) {
        maxima.push({ x, y, value });
      }
    }
  }
  return maxima;
}

const NEIGHBOUR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1],
];

function dominatesNeighbours(grid: PointerGrid, x: number, y: number, value: number): boolean {
  return NEIGHBOUR_OFFSETS.every(([dx, dy]) => at(grid, x + dx, y + dy) <= value);
}

/**
 * Greedy single-link clustering: a maximum joins the first region that has a
 * member within REGION_RADIUS_CELLS, else starts a new region. Each region
 * records its activation-weighted centroid and bounding box.
 */
function clusterIntoRegions(maxima: readonly Cell[]): Region[] {
  const regions: Array<{ cells: Cell[] }> = [];
  for (const cell of maxima) {
    const target = regions.find((region) =>
      region.cells.some((member) => chebyshev(member, cell) <= REGION_RADIUS_CELLS)
    );
    if (target) {
      target.cells.push(cell);
    } else {
      regions.push({ cells: [cell] });
    }
  }
  return regions.map(toRegion);
}

function chebyshev(a: Cell, b: Cell): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function toRegion(cluster: { cells: Cell[] }): Region {
  const cells = cluster.cells;
  const weight = cells.reduce((sum, c) => sum + c.value, 0);
  const cx = cells.reduce((sum, c) => sum + c.x * c.value, 0) / weight;
  const cy = cells.reduce((sum, c) => sum + c.y * c.value, 0) / weight;
  return {
    peak: Math.max(...cells.map((c) => c.value)),
    centroidX: cx,
    centroidY: cy,
    minX: Math.min(...cells.map((c) => c.x)),
    maxX: Math.max(...cells.map((c) => c.x)),
    minY: Math.min(...cells.map((c) => c.y)),
    maxY: Math.max(...cells.map((c) => c.y)),
  };
}

/** Absolute-activation score in [0,1]; never relative to the grid maximum. */
function activationScore(peak: number): number {
  return Number(Math.min(1, Math.max(0, peak)).toFixed(SCORE_DECIMALS));
}

/** Rank by absolute activation (stable), then cap — suppression already happened. */
function rankAndCap(
  regions: readonly Region[],
  grid: PointerGrid,
  maxCandidates: number
): GroundingCandidate[] {
  return [...regions]
    .map((region, index) => ({ region, index }))
    .sort((a, b) => b.region.peak - a.region.peak || a.index - b.index)
    .slice(0, maxCandidates)
    .map(({ region }) => ({
      nx: (region.centroidX + 0.5) / grid.width,
      ny: (region.centroidY + 0.5) / grid.height,
      score: activationScore(region.peak),
      regionWidthNormalized: (region.maxX - region.minX + 1) / grid.width,
      regionHeightNormalized: (region.maxY - region.minY + 1) / grid.height,
    }));
}

function insideRegion(candidate: GroundingCandidate, ax: AccessibilityRegion): boolean {
  const halfW = ax.regionWidthNormalized / 2;
  const halfH = ax.regionHeightNormalized / 2;
  return (
    halfW > 0 &&
    halfH > 0 &&
    candidate.nx >= ax.nx - halfW &&
    candidate.nx <= ax.nx + halfW &&
    candidate.ny >= ax.ny - halfH &&
    candidate.ny <= ax.ny + halfH
  );
}

/**
 * AX-first selection (§9). When the dominant peak lies outside the AX region:
 * an inside peak within the calibrated ambiguity ratio of it means the two
 * are calibration-ambiguous and accessibility evidence selects the inside
 * one; no inside peak that strong is a genuine contradiction. With the
 * dominant peak inside, the ordinary calibrated classification applies.
 */
function crossCheckAccessibility(
  candidates: readonly GroundingCandidate[],
  calibration: GroundingCalibration,
  ax: AccessibilityRegion | undefined
): PeakDecoding {
  if (candidates.length === 0) {
    return { outcome: "target_not_found", candidates, contradictsAccessibility: false };
  }
  if (ax === undefined || insideRegion(candidates[0], ax)) {
    return {
      outcome: classifyGrounding(candidates, calibration).outcome,
      candidates,
      contradictsAccessibility: false,
    };
  }
  const top = candidates[0];
  const consistent = candidates.filter((candidate) => insideRegion(candidate, ax));
  if (consistent.length > 0 && consistent[0].score >= calibration.ambiguityRatio * top.score) {
    return {
      outcome: classifyGrounding(consistent, calibration).outcome,
      candidates: consistent,
      contradictsAccessibility: false,
    };
  }
  return { outcome: "target_ambiguous", candidates, contradictsAccessibility: true };
}
