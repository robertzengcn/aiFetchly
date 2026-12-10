/**
 * GuiActorOnnxAdapter (design §5.2–5.8).
 *
 * Wraps the pinned GUI-Actor ONNX export: one prefill forward pass with the
 * pointer head, without token-by-token generation. Host TypeScript performs
 * preprocessing geometry (GuiActorPreprocessor) and output decoding +
 * calibration (GuiActorPostprocessor); the exported graphs perform the
 * vision encoder / decoder / pointer-head computation.
 *
 * The graph I/O contract, tokenizer/template, pointer token, patch layout,
 * and output interpretation come from the reviewed manifest; the host must
 * reproduce the reference fixtures and record its processing revisions
 * (§5.3). Until the plugin repository publishes qualified model packages,
 * loading fails with typed `model_not_ready`/`backend_unavailable` — no
 * speculative inference on unqualified artifacts.
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ComputerUseError,
  type GroundingAdapterCapabilities,
  type GroundingModelIdentity,
} from "@/entityTypes/computerUseTypes";
import {
  buildPreprocessingTransform,
  computeTensorGeometry,
  GUI_ACTOR_PREPROCESSING_REVISION,
} from "@/childprocess/computer-use/GuiActorPreprocessor";
import {
  calibrationRevisionOf,
  GUI_ACTOR_DECODING_REVISION,
} from "@/childprocess/computer-use/GuiActorPostprocessor";
import {
  loadOnnxRuntimeFromRoot,
  OnnxRuntimeLoadError,
  type LoadedOnnxRuntime,
} from "@/childprocess/computer-use/OnnxRuntimeLoader";
import {
  ProviderSessionSet,
} from "@/childprocess/computer-use/grounding/ProviderSessionSet";
import {
  GroundingAdapterError,
  validateGroundRequest,
  type AdapterGroundRequest,
  type AdapterGroundResult,
  type AdapterLoadContext,
  type AdapterLoadResult,
  type GroundingModelAdapter,
} from "@/childprocess/computer-use/grounding/GroundingModelAdapter";
import {
  GUI_ACTOR_ADAPTER_ID,
  GUI_ACTOR_ADAPTER_VERSION,
  GUI_ACTOR_ARCHITECTURE,
  readGuiActorModelManifest,
  type GuiActorModelManifestView,
} from "@/childprocess/computer-use/grounding/GuiActorManifestIntake";

// The adapter identity constants live with the manifest intake so the worker
// has ONE definition of what this build implements (audit R06).
export {
  GUI_ACTOR_ADAPTER_ID,
  GUI_ACTOR_ADAPTER_VERSION,
  GUI_ACTOR_ARCHITECTURE,
} from "@/childprocess/computer-use/grounding/GuiActorManifestIntake";

/** Files the default GUI-Actor model package must contain (§7.5). */
const REQUIRED_MODEL_FILES = [
  "manifest.json",
  "graph/vision_encoder.onnx",
  "graph/decoder.onnx",
  "graph/pointer_head.onnx",
  "tokenizer/tokenizer.json",
  "preprocessing/preprocessor_config.json",
  "health/fixture.png",
  "health/expected.json",
] as const;

/** Graphs this adapter opens sessions for (drives the memory estimate). */
const SESSION_GRAPHS = ["graph/decoder.onnx", "graph/pointer_head.onnx"] as const;

export const GUI_ACTOR_CAPABILITIES: GroundingAdapterCapabilities = {
  id: GUI_ACTOR_ADAPTER_ID,
  version: GUI_ACTOR_ADAPTER_VERSION,
  architecture: GUI_ACTOR_ARCHITECTURE,
  contractVersion: 1,
  supportsCrops: true,
  supportsAttentionGrid: true,
  maxImagePixels: 8_294_400,
  requiredFiles: REQUIRED_MODEL_FILES,
};

interface GroundingModelManifest extends GuiActorModelManifestView {}

export class GuiActorOnnxAdapter implements GroundingModelAdapter {
  readonly capabilities = GUI_ACTOR_CAPABILITIES;

  private runtime: LoadedOnnxRuntime | null = null;
  private sessionSet: ProviderSessionSet | null = null;
  private loadContext: AdapterLoadContext | null = null;
  private modelManifest: GroundingModelManifest | null = null;
  private provider = "cpu";

  async load(context: AdapterLoadContext): Promise<AdapterLoadResult> {
    this.loadContext = context;
    const startedAt = Date.now();
    // 1. The SAME canonical manifest the installer validated must be present
    //    and bound to the validated identity tuple (audit R06, §5.3 evidence
    //    gate); the calibration in this request must be the qualified one.
    this.modelManifest = readQualifiedManifest(context);
    // 2. Load the ONNX Runtime binding from the leased version root.
    const runtime = loadRuntimeBinding(context);
    this.runtime = runtime;
    // 3. Open sessions per provider, preferring the first that initializes;
    //    a GPU provider failure falls back to CPU (§5.5). ProviderSessionSet
    //    releases the decoder when the pointer session fails, so a fallback
    //    never leaks a half-created provider (B08). The provider never
    //    changes mid-session: `ground` runs on the one chosen here.
    return this.openFirstProvider(context, runtime, startedAt);
  }

  private async openFirstProvider(
    context: AdapterLoadContext,
    runtime: LoadedOnnxRuntime,
    startedAt: number
  ): Promise<AdapterLoadResult> {
    let lastError: GroundingAdapterError | null = null;
    for (const provider of orderedProviders(context.preferredProviders)) {
      try {
        this.sessionSet = await ProviderSessionSet.create({
          provider,
          openDecoder: () =>
            runtime.binding.InferenceSession.create(
              join(context.modelRoot, "graph/decoder.onnx"),
              { executionProviders: [provider] }
            ),
          openPointer: () =>
            runtime.binding.InferenceSession.create(
              join(context.modelRoot, "graph/pointer_head.onnx"),
              { executionProviders: [provider] }
            ),
        });
        this.provider = provider;
        return {
          provider,
          availableProviders: runtime.availableProviders,
          loadMs: Date.now() - startedAt,
          memoryEstimateBytes: estimateGraphBytes(context.modelRoot),
        };
      } catch (error) {
        if (!(error instanceof GroundingAdapterError)) {
          throw error;
        }
        lastError = error;
        this.sessionSet = null;
      }
    }
    throw new GroundingAdapterError({
      code: "backend_unavailable",
      message: `no execution provider initialized: ${lastError?.adapterError.message ?? "unknown"}`,
    });
  }

  async ground(request: AdapterGroundRequest): Promise<AdapterGroundResult> {
    if (!this.sessionSet || !this.loadContext) {
      throw new GroundingAdapterError({
        code: "model_not_ready",
        message: "GUI-Actor adapter is not loaded",
      });
    }
    validateGroundRequest(request, this.capabilities);

    const crop = request.crop ?? {
      x: 0,
      y: 0,
      width: request.imageWidth,
      height: request.imageHeight,
    };
    // B08: geometry is computed and recorded BEFORE any session runs, and an
    // unsupported crop/budget combination is a typed request_invalid.
    let transform;
    let geometry;
    try {
      transform = buildPreprocessingTransform({
        sourceWidth: crop.width,
        sourceHeight: crop.height,
        cropX: crop.x,
        cropY: crop.y,
        pixelBudget: request.maxPixels,
      });
      geometry = computeTensorGeometry(transform, request.maxPixels);
    } catch (error) {
      if (error instanceof ComputerUseError) {
        throw new GroundingAdapterError(
          { code: "request_invalid", message: error.message },
          { stage: "preprocess" }
        );
      }
      throw error;
    }

    // B08: the pinned export's image decode → crop/resize → normalize →
    // patchify → tokenize/chat-template → vision encoder → decoder → pointer
    // pipeline is NOT implemented in this adapter yet (it requires the pinned
    // export and real weights, T06). Rather than send raw image bytes and
    // target text to the pointer session — which produces meaningless
    // activations — fail closed with an explicit typed error carrying the
    // actual tensor geometry. No speculative inference on unqualified inputs.
    throw new GroundingAdapterError(
      {
        code: "model_not_ready",
        message:
          "GUI-Actor pipeline stage not implemented for this export: image_decode..pointer_head (T06)",
      },
      { stage: "image_decode", tensorGeometry: geometry }
    );
  }

  cancel(_requestKey: string): void {
    // The onnxruntime-node binding does not support cancelling an in-flight
    // run(); the host kills the worker when a prompt stop is required
    // (design §5.6 — model reload is the cost of a guaranteed stop).
  }

  async unload(): Promise<void> {
    const sessionSet = this.sessionSet;
    this.sessionSet = null;
    this.runtime = null;
    if (sessionSet) {
      await sessionSet.release();
    }
  }

  identity(provider: string): GroundingModelIdentity {
    return {
      adapterId: GUI_ACTOR_ADAPTER_ID,
      adapterVersion: GUI_ACTOR_ADAPTER_VERSION,
      modelArchitecture: GUI_ACTOR_ARCHITECTURE,
      runtimeId: "grounding-onnxruntime",
      runtimeVersion: this.loadContext?.runtimeVersion ?? "0",
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      // Audit R06: repeat the manifest's qualified calibration revision when
      // the document declared one; otherwise derive it from the thresholds.
      calibrationRevision:
        this.modelManifest?.calibrationRevision ??
        calibrationRevisionOf({
          ambiguityRatio: this.loadContext?.calibration.ambiguityRatio ?? 0.85,
          absenceThreshold: this.loadContext?.calibration.absenceThreshold ?? 0.2,
        }),
      executionProvider: provider,
    };
  }

  /** The provider fixed at load time (CU-VISION-10). */
  get activeProvider(): string {
    return this.provider;
  }
}

/**
 * Every shipped file must exist, and the canonical `manifest.json` must be the
 * validated document bound to the request's identity and calibration (§5.3, R06).
 */
function readQualifiedManifest(context: AdapterLoadContext): GroundingModelManifest {
  for (const file of REQUIRED_MODEL_FILES) {
    if (!existsSync(join(context.modelRoot, file))) {
      throw new GroundingAdapterError({ code: "model_not_ready", message: `model package file missing: ${file}` });
    }
  }
  const manifest = readGuiActorModelManifest(context.modelRoot, context.modelIdentity);
  if (context.modelIdentity) {
    const requestCalibration = calibrationRevisionOf(context.calibration);
    if (requestCalibration !== context.modelIdentity.calibrationRevision) {
      throw new GroundingAdapterError({
        code: "model_not_ready",
        message: `load request calibration "${requestCalibration}" is not the manifest's qualified "${context.modelIdentity.calibrationRevision}"`,
      });
    }
  }
  return manifest;
}

function loadRuntimeBinding(context: AdapterLoadContext): LoadedOnnxRuntime {
  try {
    return loadOnnxRuntimeFromRoot(context.runtimeRoot, context.runtimeVersion);
  } catch (error) {
    if (error instanceof OnnxRuntimeLoadError) {
      throw new GroundingAdapterError({ code: "backend_unavailable", message: `ONNX Runtime unavailable (${error.code})` });
    }
    throw error;
  }
}

/** Preferred providers first, CPU always last as the fallback, deduplicated. */
function orderedProviders(preferred: readonly string[]): string[] {
  return [...new Set([...preferred, "cpu"])];
}

/** Weights bytes on disk for the graphs this adapter opens (B08 evidence). */
function estimateGraphBytes(modelRoot: string): number {
  return SESSION_GRAPHS.reduce(
    (total, graph) => total + statSync(join(modelRoot, graph)).size,
    0
  );
}
