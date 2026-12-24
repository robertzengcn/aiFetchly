/**
 * GUI-Actor preprocessing (design §5.4): the exact `smart_resize` geometry
 * ported from Qwen2-VL, plus the transform record that lets the host map
 * normalized model output back to capture pixels.
 *
 * Values come from the pinned `preprocessor_config.json` of GUI-Actor-2B:
 * patch_size 14, merge_size 2 (factor 28), min_pixels 3136,
 * max_pixels 5,720,064. The pixel budget is the main latency lever and is a
 * RUNTIME parameter — changing it never changes the download identity.
 */
import {
  ComputerUseError,
  type GroundingTransform,
} from "@/entityTypes/computerUseTypes";

export interface SmartResizeConfig {
  /** patch_size × merge_size (default 28). */
  readonly factor: number;
  readonly minPixels: number;
  readonly maxPixels: number;
}

export const GUI_ACTOR_DEFAULT_SMART_RESIZE: SmartResizeConfig = {
  factor: 28,
  minPixels: 3_136,
  maxPixels: 5_720_064,
};

/** Reference `smart_resize` rejects sources whose aspect ratio exceeds this. */
export const GUI_ACTOR_MAX_ASPECT_RATIO = 200;

/** Tensor layout constants of the pinned GUI-Actor-2B export (§5.4). */
export const GUI_ACTOR_PATCH_SIZE = 14;
export const GUI_ACTOR_MERGE_SIZE = 2;
export const GUI_ACTOR_TEMPORAL_PATCH_SIZE = 2;
export const GUI_ACTOR_IMAGE_CHANNELS = 3;

/** Actual tensor geometry of one preprocessing transform (B08 evidence). */
export interface TensorGeometry {
  readonly modelWidth: number;
  readonly modelHeight: number;
  readonly pixelBudget: number;
  readonly patchSize: number;
  readonly mergeSize: number;
  readonly temporalPatchSize: number;
  /** Grid after the merge_size × merge_size patch merge (token grid). */
  readonly patchGridWidth: number;
  readonly patchGridHeight: number;
  readonly mergedTokenCount: number;
  /** [channels, temporal, height, width] of the pixel tensor the encoder eats. */
  readonly pixelTensorShape: readonly [number, number, number, number];
}

function invalidGeometry(message: string): ComputerUseError {
  return new ComputerUseError("coordinates_invalid", message);
}

function validateSmartResizeConfig(config: SmartResizeConfig): SmartResizeConfig {
  const { factor, minPixels, maxPixels } = config;
  if (
    !Number.isFinite(factor) ||
    factor <= 0 ||
    !Number.isFinite(minPixels) ||
    !Number.isFinite(maxPixels) ||
    minPixels <= 0
  ) {
    throw invalidGeometry(
      "smart_resize config requires a positive factor and finite pixel bounds"
    );
  }
  if (minPixels > maxPixels) {
    throw invalidGeometry(
      `pixel budget is degenerate: min_pixels ${minPixels} exceeds max_pixels ${maxPixels}`
    );
  }
  return config;
}

/**
 * Round each dimension independently to a multiple of `factor` within the
 * pixel budget (the reference `smart_resize`): nearest multiple first, then
 * floor-downscale when above `maxPixels` or ceil-upscale when below
 * `minPixels`. Each axis is rounded separately, so the resize is slightly
 * ANISOTROPIC; callers must store separate sx and sy (§11.2).
 *
 * B08: never returns a zero/negative or non-finite dimension. Sources beyond
 * the reference aspect-ratio limit, non-finite inputs and budgets that cannot
 * be satisfied fail closed with `coordinates_invalid`.
 */
export function smartResize(
  height: number,
  width: number,
  config: SmartResizeConfig = GUI_ACTOR_DEFAULT_SMART_RESIZE
): { height: number; width: number } {
  const { factor, minPixels, maxPixels } = validateSmartResizeConfig(config);
  if (!Number.isFinite(height) || !Number.isFinite(width) || height <= 0 || width <= 0) {
    throw invalidGeometry("smart_resize requires finite positive dimensions");
  }
  const aspectRatio = Math.max(height, width) / Math.min(height, width);
  if (aspectRatio > GUI_ACTOR_MAX_ASPECT_RATIO) {
    throw invalidGeometry(
      `smart_resize aspect ratio ${aspectRatio} exceeds the ${GUI_ACTOR_MAX_ASPECT_RATIO} limit`
    );
  }
  let hBar = Math.round(height / factor) * factor;
  let wBar = Math.round(width / factor) * factor;
  if (hBar * wBar > maxPixels) {
    const beta = Math.sqrt((height * width) / maxPixels);
    hBar = Math.floor(height / beta / factor) * factor;
    wBar = Math.floor(width / beta / factor) * factor;
  } else if (hBar * wBar < minPixels) {
    const beta = Math.sqrt(minPixels / (height * width));
    hBar = Math.ceil((height * beta) / factor) * factor;
    wBar = Math.ceil((width * beta) / factor) * factor;
  }
  if (hBar < factor || wBar < factor || hBar * wBar > maxPixels) {
    throw invalidGeometry(
      `pixel budget ${minPixels}..${maxPixels} yields a degenerate ${hBar}×${wBar} resize`
    );
  }
  return { height: hBar, width: wBar };
}

/**
 * Build the preprocessing transform for a capture/crop: smart_resize the
 * source to the model input, record per-axis scales and any padding.
 * B08: non-finite/negative crop origins, padding and pixel budgets are
 * rejected before any tensor work — an unsupported crop/budget combination
 * is a typed `coordinates_invalid`, never a silently wrong geometry.
 */
export function buildPreprocessingTransform(input: {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly pixelBudget: number;
  readonly padX?: number;
  readonly padY?: number;
}): GroundingTransform {
  const padX = input.padX ?? 0;
  const padY = input.padY ?? 0;
  const finite = [
    input.sourceWidth,
    input.sourceHeight,
    input.cropX,
    input.cropY,
    padX,
    padY,
  ].every((value) => Number.isFinite(value));
  if (!finite || input.cropX < 0 || input.cropY < 0 || padX < 0 || padY < 0) {
    throw invalidGeometry(
      "crop origins and padding must be finite and non-negative"
    );
  }
  if (!Number.isFinite(input.pixelBudget) || input.pixelBudget <= 0) {
    throw invalidGeometry("pixel budget must be finite and positive");
  }
  const resized = smartResize(input.sourceHeight, input.sourceWidth, {
    ...GUI_ACTOR_DEFAULT_SMART_RESIZE,
    maxPixels: input.pixelBudget,
  });
  return {
    modelWidth: resized.width,
    modelHeight: resized.height,
    cropX: input.cropX,
    cropY: input.cropY,
    scaleX: resized.width / input.sourceWidth,
    scaleY: resized.height / input.sourceHeight,
    padX,
    padY,
  };
}

/**
 * The actual tensor geometry of a transform (B08): the merged-token grid the
 * decoder sees and the pixel tensor the vision encoder consumes. Recorded on
 * every result/failure so traces carry real shapes, not proposed ones.
 */
export function computeTensorGeometry(
  transform: GroundingTransform,
  pixelBudget: number
): TensorGeometry {
  const merged = GUI_ACTOR_PATCH_SIZE * GUI_ACTOR_MERGE_SIZE;
  const patchGridWidth = transform.modelWidth / merged;
  const patchGridHeight = transform.modelHeight / merged;
  if (
    !Number.isInteger(patchGridWidth) ||
    !Number.isInteger(patchGridHeight) ||
    patchGridWidth <= 0 ||
    patchGridHeight <= 0
  ) {
    throw invalidGeometry(
      `model input ${transform.modelWidth}×${transform.modelHeight} is not a multiple of ${merged}`
    );
  }
  return {
    modelWidth: transform.modelWidth,
    modelHeight: transform.modelHeight,
    pixelBudget,
    patchSize: GUI_ACTOR_PATCH_SIZE,
    mergeSize: GUI_ACTOR_MERGE_SIZE,
    temporalPatchSize: GUI_ACTOR_TEMPORAL_PATCH_SIZE,
    patchGridWidth,
    patchGridHeight,
    mergedTokenCount: patchGridWidth * patchGridHeight,
    pixelTensorShape: [
      GUI_ACTOR_IMAGE_CHANNELS,
      GUI_ACTOR_TEMPORAL_PATCH_SIZE,
      transform.modelHeight,
      transform.modelWidth,
    ],
  };
}

/**
 * Full pixel preprocessing pipeline (rescale → normalize → temporal
 * duplication → patchify → merge order) is executed by the ONNX graphs or
 * by the adapter when golden fixtures demand host-side tensors. The host
 * record of that pipeline is the revision string below; it must match the
 * model package manifest before the adapter loads (§5.3).
 */
export const GUI_ACTOR_PREPROCESSING_REVISION = "qwen2vl-smartresize-v1";

/**
 * Normalize raw [0,255] RGBA/RGB pixels into the model's normalized planar
 * layout (CLIP mean/std). Used by the health probe and offline replay with
 * golden fixtures; production decoding stays graph-side.
 */
export function normalizeRgbPlanar(
  pixels: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4,
  mean: readonly [number, number, number],
  std: readonly [number, number, number]
): Float32Array {
  const out = new Float32Array(3 * width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * channels;
      const dst = (y * width + x);
      for (let c = 0; c < 3; c++) {
        out[c * width * height + dst] =
          (pixels[src + c] / 255 - mean[c]) / std[c];
      }
    }
  }
  return out;
}

/** CLIP mean/std from the pinned GUI-Actor-2B preprocessor config. */
export const GUI_ACTOR_CLIP_MEAN: readonly [number, number, number] = [
  0.4814546616895105,
  0.45782751560783386,
  0.4082107342675059,
];
export const GUI_ACTOR_CLIP_STD: readonly [number, number, number] = [
  0.2686295339669678,
  0.2613025965200948,
  0.2757711146893859,
];
