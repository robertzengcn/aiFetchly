/**
 * GroundingAdapterRegistry — the compile-time map from approved adapter IDs
 * to app-bundled implementations (design §5.9.1).
 *
 * Catalog metadata can NEVER introduce executable adapters: a model package
 * resolves only through an ID present in this table, and the worker rejects
 * every other ID with `adapter_not_found`. Adding an architecture requires
 * a host implementation and an app release (D-27, §7.4).
 */
import type { GroundingAdapterCapabilities } from "@/entityTypes/computerUseTypes";
import { GuiActorOnnxAdapter } from "@/childprocess/computer-use/grounding/GuiActorOnnxAdapter";
import { GUI_ACTOR_PREPROCESSING_REVISION } from "@/childprocess/computer-use/GuiActorPreprocessor";
import { GUI_ACTOR_DECODING_REVISION } from "@/childprocess/computer-use/GuiActorPostprocessor";
import {
  TestGroundingAdapter,
  TEST_GROUNDING_ADAPTER_ID,
} from "@/childprocess/computer-use/grounding/TestGroundingAdapter";
import type { GroundingModelAdapter } from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

export const GROUNDING_ADAPTER_IDS = [
  "gui-actor-onnx",
  TEST_GROUNDING_ADAPTER_ID,
] as const;

export type GroundingAdapterId = (typeof GROUNDING_ADAPTER_IDS)[number];

type AdapterConstructor = new () => GroundingModelAdapter;

const REGISTRY: Record<GroundingAdapterId, AdapterConstructor> = {
  "gui-actor-onnx": GuiActorOnnxAdapter,
  [TEST_GROUNDING_ADAPTER_ID]: TestGroundingAdapter,
};

/** Static capability table for selection/compatibility checks (§5.9.3). */
export function capabilitiesOf(
  adapterId: string
): GroundingAdapterCapabilities | null {
  const constructor = REGISTRY[adapterId as GroundingAdapterId];
  if (!constructor) return null;
  // Capabilities are static constants on every adapter implementation.
  return (new constructor() as unknown as {
    capabilities: GroundingAdapterCapabilities;
  }).capabilities;
}

/** Instantiate a registered adapter, or null for an unknown id. */
export function createAdapter(adapterId: string): GroundingModelAdapter | null {
  // Audit F08: own-property lookup — an inherited key (e.g. "toString" or
  // "constructor" from the Object prototype) must never mint an adapter.
  if (!Object.prototype.hasOwnProperty.call(REGISTRY, adapterId)) return null;
  const constructor = REGISTRY[adapterId as GroundingAdapterId];
  return constructor ? new constructor() : null;
}

/** Whether this app build knows the adapter at all (audit F08: own-property). */
export function isRegisteredAdapter(adapterId: string): boolean {
  return Object.prototype.hasOwnProperty.call(REGISTRY, adapterId);
}

/** The processing revisions a bundled adapter implements (audit B06 tuple check). */
export interface AdapterProcessingRevisions {
  readonly preprocessingRevision: string;
  readonly decodingRevision: string;
}

const PROCESSING_REVISIONS: Record<GroundingAdapterId, AdapterProcessingRevisions> = {
  "gui-actor-onnx": {
    preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
    decodingRevision: GUI_ACTOR_DECODING_REVISION,
  },
  [TEST_GROUNDING_ADAPTER_ID]: {
    preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
    decodingRevision: GUI_ACTOR_DECODING_REVISION,
  },
};

/**
 * Revisions this build actually implements for an adapter, or null for an
 * unknown id. A catalog model entry must declare exactly these: a model
 * packaged for a different preprocessing/decoding revision can never run on
 * this build even when its adapter id and version look right (audit B06).
 */
export function processingRevisionsOf(adapterId: string): AdapterProcessingRevisions | null {
  if (!Object.prototype.hasOwnProperty.call(PROCESSING_REVISIONS, adapterId)) return null;
  return PROCESSING_REVISIONS[adapterId as GroundingAdapterId];
}
