/**
 * Deterministic pixel resize for image-edit requests.
 *
 * Generative image models redraw a picture and do not honor an exact pixel
 * size. A request that only asks to scale an existing image is resampled
 * from the bytes already on hand.
 */
import fs from "fs/promises";
import type { DecodedImage, ImageCodec } from "@/service/AIImageNormalizer";
import { detectImageSignature } from "@/service/AIImageSignature";
import { FilePathGuard } from "@/service/FilePathGuard";

export interface ExactPixelSize {
  readonly width: number;
  readonly height: number;
}

export interface ResizedImageBytes {
  readonly buffer: Buffer;
  readonly mimeType: "image/png" | "image/jpeg";
  readonly width: number;
  readonly height: number;
  readonly dataUrl: string;
}

const MIN_SIDE = 1;
const MAX_SIDE = 8192;

const SIZE_RE = /(?<!\d)(\d{1,5})\s*(?:x|×|\*|by)\s*(\d{1,5})(?!\d)/gi;
const SIZE_INTENT_RE =
  /\b(?:resize|resizing|resized|scale|scaled|scaling|size|sizes|dimension|dimensions|resolution|pixel|pixels)\b|像素|尺寸|大小|缩放|放大|缩小/i;
const SIZE_VERB_RE =
  /\b(?:make|set|change|update|adjust)\b[\s\S]{0,40}?(?:\d{1,5}\s*(?:x|×|\*|by)\s*\d{1,5})/i;
const PRESERVATION_RE =
  /\b(?:keep|keeping|preserve|preserving|maintain|maintaining|leave|leaving|retain|retaining)\b[\s\S]{0,80}?\b(?:unchanged|intact|same|as[- ]is)\b/gi;
const SEMANTIC_RE =
  /\b(?:add|remove|replace|erase|delete|insert|overlay|retouch|redraw|restyle|recolor|recolour|brighten|darken|blur|sharpen|crop|rotate|enhance|paint|draw|background|colour|color|style|logo|watermark|text|object)\b/i;

/** Return the target size when the instruction is only an exact resize.
 * `null` means the request should stay on the generative edit path.
 * Throws when the instruction is a pure resize whose sides are out of range.
 */
export function geometryResizeTarget(instruction: string): ExactPixelSize | null {
  const sizes = uniqueSizes(instruction);
  if (sizes.length !== 1 || !hasSizeIntent(instruction)) return null;
  const stripped = instruction.replace(PRESERVATION_RE, " ");
  if (SEMANTIC_RE.test(stripped)) return null;
  const [width, height] = sizes[0];
  if (
    width < MIN_SIDE ||
    height < MIN_SIDE ||
    width > MAX_SIDE ||
    height > MAX_SIDE
  ) {
    throw new Error(
      `Exact resize sides must be between ${MIN_SIDE} and ${MAX_SIDE} pixels.`
    );
  }
  return { width, height };
}

/** Resample `buffer` to the requested pixel size through `codec`. */
export function resizeImageBytes(
  buffer: Buffer,
  mimeType: string,
  target: ExactPixelSize,
  codec: ImageCodec
): ResizedImageBytes {
  const decoded = codec.decode(buffer);
  const resized: DecodedImage = decoded.resize(target.width, target.height);
  const keepPng = mimeType === "image/png" || decoded.hasAlpha;
  const output = keepPng ? resized.toPng() : resized.toJpeg(90);
  const outMime: ResizedImageBytes["mimeType"] = keepPng
    ? "image/png"
    : "image/jpeg";
  return {
    buffer: output,
    mimeType: outMime,
    width: resized.width,
    height: resized.height,
    dataUrl: `data:${outMime};base64,${output.toString("base64")}`,
  };
}

/** Decode a `data:image/...;base64,...` URL into its raw bytes. */
export function decodeDataImageUrl(dataUrl: string): {
  buffer: Buffer;
  mimeType: string;
} {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUrl);
  if (!match) {
    throw new Error("Exact resize requires a data:image URL.");
  }
  return {
    mimeType: match[1] ?? "application/octet-stream",
    buffer: Buffer.from(match[2] ?? "", "base64"),
  };
}

function uniqueSizes(instruction: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  const sizeRe = new RegExp(SIZE_RE.source, "gi");
  for (const match of instruction.matchAll(sizeRe)) {
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (
      found.some(
        ([knownWidth, knownHeight]) =>
          knownWidth === width && knownHeight === height
      )
    ) {
      continue;
    }
    found.push([width, height]);
  }
  return found;
}

function hasSizeIntent(instruction: string): boolean {
  return SIZE_INTENT_RE.test(instruction) || SIZE_VERB_RE.test(instruction);
}

/** Read one workspace image after the path jail check. */
export async function readWorkspaceImageBytes(
  workspaceRoot: string,
  relativePath: string
): Promise<{ buffer: Buffer; mimeType: string }> {
  const guard = new FilePathGuard([workspaceRoot]);
  const validation = guard.validate(relativePath);
  if (!validation.safe || validation.resolvedPath.length === 0) {
    throw new Error(validation.error ?? "Path is not allowed.");
  }
  const buffer = await fs.readFile(validation.resolvedPath);
  const detected = detectImageSignature(buffer);
  return {
    buffer,
    mimeType: detected?.mimeType ?? "application/octet-stream",
  };
}
