/**
 * Grounding model activation probe (design §5.6, §7.7; audit B07 / D05 / D06 / R06).
 *
 * The local runtime module runs this before an installed model becomes
 * active. Loading the model is necessary but not sufficient (D06): the probe
 * also grounds the packaged health fixture (`health/fixture.png` against
 * `health/expected.json`) through a FRESH worker and passes only when the
 * result is a resolved top candidate inside the expected normalized point
 * tolerance (and the declared region, when present), within the design's
 * 180 s budget.
 *
 * ONE manifest path (R06): the validated canonical record is handed in and
 * its identity tuple travels with the load request, so the worker reads the
 * SAME `manifest.json` the installer validated (the version directory still
 * holds the producer's document at probe time) and binds it to that identity.
 * The load calibration is the manifest's qualified `calibrationRevision`, never
 * a constant; a revision this build does not implement never loads.
 *
 * Health expectation contract (`health-expected-v1`, owned by the plugin's
 * `contracts/models/health-expected-v1.schema.json`):
 *   { schemaVersion: 1, targetDescription, expectedPointNormalized: [x, y],
 *     toleranceNormalized?, expectedRegionNormalized?: { x, y, width, height } }
 * Points and regions are normalized to the fixture image.
 *
 * Electron-free: the worker factory is injected by the composition root.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { InstalledGroundingModelManifest } from "@/entityTypes/localAiRuntimeTypes";
import type { GroundingWorkerLoadRequest } from "@/entityTypes/computerUseTypes";
import {
  calibrationForRevision,
} from "@/childprocess/computer-use/GuiActorPostprocessor";
import {
  ComputerUseGroundingClient,
  type GroundingWorkerFactory,
} from "@/service/computerUse/ComputerUseGroundingClient";

export interface GroundingModelProbeInput {
  readonly runtimeRoot: string;
  readonly runtimeVersion: string;
  readonly modelRoot: string;
  readonly modelVersion: string;
  /** The validated candidate record (D05): identity comes from here. */
  readonly manifest: InstalledGroundingModelManifest;
}

/** Design §7.7: the full CPU fixture inference must finish within 180 s. */
export const GROUNDING_PROBE_BUDGET_MS = 180_000;
/** Default tolerance around the expected point (normalized). */
export const DEFAULT_REGION_TOLERANCE = 0.05;
const MAX_FIXTURE_BYTES = 16 * 1024 * 1024;
const MAX_TARGET_DESCRIPTION_CHARS = 4_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export interface NormalizedRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GroundingHealthFixture {
  readonly imageBytes: ArrayBuffer;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly targetDescription: string;
  readonly expectedPointNormalized: NormalizedPoint;
  readonly expectedRegionNormalized: NormalizedRegion | null;
  readonly toleranceNormalized: number;
}

function probeError(message: string): Error {
  return new Error(`[grounding-probe] ${message}`);
}

function isUnitInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function parseNormalizedPoint(value: unknown, what: string): NormalizedPoint {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !isUnitInterval(value[0]) ||
    !isUnitInterval(value[1])
  ) {
    throw probeError(`health expected ${what} must be a normalized [x, y] point inside [0,1]`);
  }
  return { x: value[0] as number, y: value[1] as number };
}

function parseNormalizedRegion(value: unknown): NormalizedRegion {
  const region = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  if (
    !region ||
    !["x", "y", "width", "height"].every((key) => isUnitInterval(region[key])) ||
    (region.width as number) <= 0 ||
    (region.height as number) <= 0 ||
    (region.x as number) + (region.width as number) > 1 + 1e-9 ||
    (region.y as number) + (region.height as number) > 1 + 1e-9
  ) {
    throw probeError("health expectedRegionNormalized must be a normalized rectangle inside [0,1]");
  }
  return {
    x: region.x as number,
    y: region.y as number,
    width: region.width as number,
    height: region.height as number,
  };
}

/** Read the packaged health fixture: PNG dimensions from the header, expectation from JSON. */
export async function readGroundingHealthFixture(modelRoot: string): Promise<GroundingHealthFixture> {
  const image = await readFixturePng(modelRoot);
  const expectation = await parseFixtureExpectation(modelRoot);
  return { ...image, ...expectation };
}

async function readFixturePng(modelRoot: string): Promise<{
  readonly imageBytes: ArrayBuffer;
  readonly imageWidth: number;
  readonly imageHeight: number;
}> {
  let image: Buffer;
  try {
    image = await readFile(path.join(modelRoot, "health", "fixture.png"));
  } catch {
    throw probeError("health fixture.png is missing or unreadable");
  }
  if (image.length > MAX_FIXTURE_BYTES) throw probeError("health fixture exceeds the size cap");
  if (image.length < 24 || !image.subarray(0, 8).equals(PNG_SIGNATURE) || image.toString("ascii", 12, 16) !== "IHDR") {
    throw probeError("health fixture is not a PNG with an IHDR header");
  }
  const imageWidth = image.readUInt32BE(16);
  const imageHeight = image.readUInt32BE(20);
  if (imageWidth === 0 || imageHeight === 0) throw probeError("health fixture has zero dimensions");
  const imageBytes = new ArrayBuffer(image.byteLength);
  new Uint8Array(imageBytes).set(image);
  return { imageBytes, imageWidth, imageHeight };
}

/** The shared `health-expected-v1` document (producer-owned, versioned). */
async function parseFixtureExpectation(modelRoot: string): Promise<{
  readonly targetDescription: string;
  readonly expectedPointNormalized: NormalizedPoint;
  readonly expectedRegionNormalized: NormalizedRegion | null;
  readonly toleranceNormalized: number;
}> {
  let expected: unknown;
  try {
    expected = JSON.parse(await readFile(path.join(modelRoot, "health", "expected.json"), "utf8"));
  } catch {
    throw probeError("health expected.json is missing or unreadable");
  }
  const record = typeof expected === "object" && expected !== null ? (expected as Record<string, unknown>) : {};
  if (record.schemaVersion !== 1) {
    throw probeError("health expected.json must declare schemaVersion 1 (health-expected-v1)");
  }
  const targetDescription =
    typeof record.targetDescription === "string" ? record.targetDescription.trim() : "";
  if (!targetDescription || targetDescription.length > MAX_TARGET_DESCRIPTION_CHARS) {
    throw probeError("health expected.json must declare a targetDescription of 1..4000 chars");
  }
  const point = parseNormalizedPoint(record.expectedPointNormalized, "expectedPointNormalized");
  const region =
    record.expectedRegionNormalized === undefined || record.expectedRegionNormalized === null
      ? null
      : parseNormalizedRegion(record.expectedRegionNormalized);
  const tolerance = record.toleranceNormalized;
  if (tolerance !== undefined && !isUnitInterval(tolerance)) {
    throw probeError("health expected toleranceNormalized must be in [0,1]");
  }
  return {
    targetDescription,
    expectedPointNormalized: point,
    expectedRegionNormalized: region,
    toleranceNormalized: (tolerance as number | undefined) ?? DEFAULT_REGION_TOLERANCE,
  };
}

function withinTolerance(
  nx: number,
  ny: number,
  point: NormalizedPoint,
  tolerance: number
): boolean {
  return Math.abs(nx - point.x) <= tolerance && Math.abs(ny - point.y) <= tolerance;
}

function insideRegion(
  nx: number,
  ny: number,
  region: NormalizedRegion,
  tolerance: number
): boolean {
  return (
    nx >= region.x - tolerance &&
    nx <= region.x + region.width + tolerance &&
    ny >= region.y - tolerance &&
    ny <= region.y + region.height + tolerance
  );
}

/** Whether a top candidate satisfies the shared health expectation. */
export function matchesHealthExpectation(
  candidate: { readonly nx: number; readonly ny: number },
  fixture: Pick<GroundingHealthFixture, "expectedPointNormalized" | "expectedRegionNormalized" | "toleranceNormalized">
): boolean {
  if (!withinTolerance(candidate.nx, candidate.ny, fixture.expectedPointNormalized, fixture.toleranceNormalized)) {
    return false;
  }
  return (
    fixture.expectedRegionNormalized === null ||
    insideRegion(candidate.nx, candidate.ny, fixture.expectedRegionNormalized, fixture.toleranceNormalized)
  );
}

/**
 * Audit R06: the ONE load request every path builds from a validated manifest
 * — the activation probe here, the deferred/restart probe, and the live
 * session worker. The calibration is the manifest's qualified revision (null
 * when this build implements none) and the validated identity travels along
 * so the worker binds the on-disk document to it.
 */
export function buildGroundingLoadRequest(
  input: GroundingModelProbeInput,
  preferredProviders: readonly string[] = ["cpu"]
): GroundingWorkerLoadRequest | null {
  const calibration = calibrationForRevision(input.manifest.calibrationRevision);
  if (!calibration) return null;
  return {
    adapterId: input.manifest.groundingAdapterId,
    adapterVersion: input.manifest.groundingAdapterVersion,
    runtimeRoot: input.runtimeRoot,
    runtimeVersion: input.runtimeVersion,
    modelRoot: input.modelRoot,
    modelVersion: input.modelVersion,
    preferredProviders,
    calibration,
    maxPixels: 2_000_000,
    modelIdentity: {
      groundingContractVersion: input.manifest.groundingContractVersion,
      groundingAdapterId: input.manifest.groundingAdapterId,
      groundingAdapterVersion: input.manifest.groundingAdapterVersion,
      modelArchitecture: input.manifest.modelArchitecture,
      preprocessingRevision: input.manifest.preprocessingRevision,
      decodingRevision: input.manifest.decodingRevision,
      calibrationRevision: input.manifest.calibrationRevision,
    },
  };
}

/**
 * Load the model in a fresh worker, ground the health fixture, unload.
 * True only when the worker loaded with a bound identity AND the fixture
 * resolved inside the expected point (and region); every failure is a failed probe.
 */
export async function probeGroundingModel(
  factory: GroundingWorkerFactory,
  input: GroundingModelProbeInput,
  options: { readonly replyTimeoutMs?: number } = {}
): Promise<boolean> {
  // Audit R06: an unqualified calibration revision never loads a worker.
  const loadRequest = buildGroundingLoadRequest(input);
  if (!loadRequest) return false;
  let fixture: GroundingHealthFixture;
  try {
    fixture = await readGroundingHealthFixture(input.modelRoot);
  } catch {
    return false;
  }
  const client = new ComputerUseGroundingClient(factory, {
    replyTimeoutMs: options.replyTimeoutMs ?? GROUNDING_PROBE_BUDGET_MS,
  });
  try {
    await client.load(loadRequest);
    if (client.loadedIdentity === null) return false;
    const result = await client.ground({
      requestKey: "health-probe",
      generation: 1,
      observationId: "health-probe",
      imageBytes: fixture.imageBytes,
      imageWidth: fixture.imageWidth,
      imageHeight: fixture.imageHeight,
      targetDescription: fixture.targetDescription,
      maxPixels: 2_000_000,
    });
    // Outcome and candidate count must agree: a resolved result carries a
    // top candidate; an absent/ambiguous result never qualifies.
    const top = result.candidates[0];
    if (result.outcome !== "resolved" || !top) return false;
    return matchesHealthExpectation(top, fixture);
  } catch {
    return false;
  } finally {
    await client.unload().catch(() => undefined);
  }
}
