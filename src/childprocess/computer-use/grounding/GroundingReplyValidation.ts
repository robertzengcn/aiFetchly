/**
 * Grounding worker reply validation (audit B09, design §5.6 / §5.9.2).
 *
 * One set of pure validators for BOTH boundaries: the worker validates what
 * it is about to send, the host client validates what it receives. Neither
 * side trusts the other's envelope shape.
 *
 *  - `loaded`: the full identity tuple (adapter, architecture, runtime,
 *    processing + calibration revisions) plus the active provider, finite
 *    timings/memory and a provider list. A bare provider string is not a
 *    loaded model.
 *  - `result`: request correlation fields, a valid outcome consistent with
 *    its candidates (`resolved` needs ≥1, `target_ambiguous` needs ≥2,
 *    `target_not_found` carries none — a typed absence), finite
 *    candidate geometry/scores in [0,1], a COMPLETE transform including crop
 *    origin and padding, finite non-negative timings, and an identity equal
 *    to the loaded tuple with the loaded execution provider.
 *
 * Failures are typed `GroundingAdapterError`s the caller maps to the shared
 * ComputerUseError codes.
 */
import type {
  GroundingModelIdentity,
  GroundingResult,
  GroundingTransform,
  GroundingWorkerLoadResult,
} from "@/entityTypes/computerUseTypes";
import {
  GroundingAdapterError,
} from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

/** The immutable tuple a loaded worker promised; results must repeat it. */
export interface LoadedBinding {
  readonly identity: GroundingModelIdentity;
  readonly provider: string;
}

const IDENTITY_STRING_FIELDS = [
  "adapterId",
  "adapterVersion",
  "modelArchitecture",
  "runtimeId",
  "runtimeVersion",
  "preprocessingRevision",
  "decodingRevision",
  "calibrationRevision",
] as const;

export type IdentityStringField = (typeof IDENTITY_STRING_FIELDS)[number];

const OUTCOMES = new Set(["resolved", "target_ambiguous", "target_not_found"]);

export class GroundingReplyValidationError extends GroundingAdapterError {
  constructor(message: string) {
    super({ code: "output_invalid", message });
    this.name = "GroundingReplyValidationError";
  }
}

function invalid(message: string): GroundingReplyValidationError {
  return new GroundingReplyValidationError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Structural identity check; every tuple field must be a non-empty string. */
export function parseGroundingIdentity(value: unknown): GroundingModelIdentity {
  if (!isRecord(value)) {
    throw invalid("identity must be an object");
  }
  for (const field of IDENTITY_STRING_FIELDS) {
    if (!isNonEmptyString(value[field])) {
      throw invalid(`identity.${field} must be a non-empty string`);
    }
  }
  if (!isNonEmptyString(value.executionProvider)) {
    throw invalid("identity.executionProvider must be a non-empty string");
  }
  return value as unknown as GroundingModelIdentity;
}

/** Whether two identities agree on the model/processing tuple and provider. */
export function identityMatches(
  actual: GroundingModelIdentity,
  expected: GroundingModelIdentity
): boolean {
  return (
    IDENTITY_STRING_FIELDS.every((field) => actual[field] === expected[field]) &&
    actual.executionProvider === expected.executionProvider
  );
}

/** Full transform: positive model size/scales, finite non-negative crop + padding. */
export function parseGroundingTransform(value: unknown): GroundingTransform {
  if (!isRecord(value)) {
    throw invalid("transform must be an object");
  }
  for (const field of ["modelWidth", "modelHeight", "scaleX", "scaleY"]) {
    if (typeof value[field] !== "number" || !Number.isFinite(value[field]) || (value[field] as number) <= 0) {
      throw invalid(`transform.${field} must be a positive finite number`);
    }
  }
  for (const field of ["cropX", "cropY", "padX", "padY"]) {
    if (!isNonNegativeFinite(value[field])) {
      throw invalid(`transform.${field} must be a finite non-negative number`);
    }
  }
  return value as unknown as GroundingTransform;
}

/** Validate a `loaded` payload and return the binding later results must match. */
export function validateLoadedReply(payload: unknown): { result: GroundingWorkerLoadResult; binding: LoadedBinding } {
  if (!isRecord(payload)) {
    throw invalid("loaded payload must be an object");
  }
  if (!isNonEmptyString(payload.adapterId)) {
    throw invalid("loaded payload adapterId must be a non-empty string");
  }
  if (!isNonEmptyString(payload.provider)) {
    throw invalid("loaded payload provider must be a non-empty string");
  }
  if (!Array.isArray(payload.availableProviders) || !payload.availableProviders.every(isNonEmptyString)) {
    throw invalid("loaded payload availableProviders must be an array of provider names");
  }
  if (!isNonNegativeFinite(payload.loadMs) || !isNonNegativeFinite(payload.memoryEstimateBytes)) {
    throw invalid("loaded payload loadMs and memoryEstimateBytes must be finite and non-negative");
  }
  const identity = parseGroundingIdentity(payload.identity);
  if (identity.executionProvider !== payload.provider) {
    throw invalid("loaded identity executionProvider does not match the active provider");
  }
  return {
    result: payload as unknown as GroundingWorkerLoadResult,
    binding: { identity, provider: payload.provider },
  };
}

/** Validate a `result` payload against the loaded binding. */
export function validateResultReply(payload: unknown, binding: LoadedBinding): GroundingResult {
  if (!isRecord(payload)) {
    throw invalid("result payload must be an object");
  }
  validateResultEnvelope(payload);
  const candidates = payload.candidates as unknown[];
  validateCandidates(candidates);
  validateOutcomeConsistency(payload.outcome as string, candidates.length);
  const transform = parseGroundingTransform(payload.transform);
  validateTimings(payload.timings);
  const identity = parseGroundingIdentity(payload.identity);
  if (!identityMatches(identity, binding.identity)) {
    throw new GroundingAdapterError({
      code: "model_not_ready",
      message: "grounding result identity does not match the loaded model/processing/provider tuple",
    });
  }
  return { ...(payload as unknown as GroundingResult), transform };
}

function validateResultEnvelope(payload: Record<string, unknown>): void {
  if (!isNonEmptyString(payload.requestKey)) {
    throw invalid("result requestKey must be a non-empty string");
  }
  if (!isNonEmptyString(payload.observationId)) {
    throw invalid("result observationId must be a non-empty string");
  }
  if (!Number.isInteger(payload.generation) || (payload.generation as number) <= 0) {
    throw invalid("result generation must be a positive integer");
  }
  if (typeof payload.outcome !== "string" || !OUTCOMES.has(payload.outcome)) {
    throw invalid("result outcome must be resolved | target_ambiguous | target_not_found");
  }
  if (!Array.isArray(payload.candidates)) {
    throw invalid("result candidates must be an array");
  }
}

function validateCandidates(candidates: readonly unknown[]): void {
  for (const [index, candidate] of candidates.entries()) {
    if (!isRecord(candidate)) {
      throw invalid(`candidate ${index} must be an object`);
    }
    for (const field of ["nx", "ny", "score"]) {
      const value = candidate[field];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        throw invalid(`candidate ${index} ${field} must be a finite number in [0,1]`);
      }
    }
  }
}

/** An outcome must agree with its candidate count: a typed absence carries none. */
function validateOutcomeConsistency(outcome: string, count: number): void {
  if (outcome === "resolved" && count === 0) {
    throw invalid("resolved outcome requires at least one candidate");
  }
  if (outcome === "target_ambiguous" && count < 2) {
    throw invalid("target_ambiguous outcome requires at least two candidates");
  }
  if (outcome === "target_not_found" && count !== 0) {
    // Audit R06: absence without candidates — a target_not_found that still
    // carries candidates is a contradiction, never a usable absence.
    throw invalid("target_not_found outcome must not carry candidates");
  }
}

function validateTimings(timings: unknown): void {
  if (!isRecord(timings)) {
    throw invalid("result timings must be an object");
  }
  for (const field of ["preprocessMs", "inferenceMs", "postprocessMs"]) {
    if (!isNonNegativeFinite(timings[field])) {
      throw invalid(`timings.${field} must be a finite non-negative number`);
    }
  }
}
