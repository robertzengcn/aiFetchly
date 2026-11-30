// src/service/toolResultImageHarvest.ts
// Extracts generated/edited image descriptors that a tool result carries in
// `result.outputImages` — e.g. a run_subagent batch worker's persisted edited
// images. Pure + side-effect-free so the chat loop can call it per tool call
// and accumulate the results into the turn's image set (FR-4), which the
// engine then persists and renders like any other generated image. Kept in its
// own module so the unit test does not pull the heavy chat-loop import graph.
import type { OpenAIChatImage } from "@/api/aiChatApi";

const GENERATED_IMAGE_PROTOCOL_PREFIX = "aifetchly-generated-image:";
const GENERATED_IMAGE_URL_PATTERN =
  /aifetchly-generated-image:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/g;
const COMPLETE_GENERATED_IMAGE_URL =
  /^aifetchly-generated-image:\/\/local\/.+\.(?:png|jpe?g|webp|gif)$/i;

/**
 * Read the `outputImages` descriptors off a tool result. Returns an empty
 * array when the tool result has no well-formed `outputImages` array, so it is
 * safe to call for every tool result (non-batch tools contribute nothing).
 *
 * Descriptors are copied without inline bytes (`original_url` data URLs and
 * `b64_json`). Those fields are what made a two-image batch ~1.6MB and kept
 * the protocol URLs out of the assistant message the chat renders.
 */
export function extractToolResultImages(toolResult: {
  result?: Record<string, unknown>;
}): OpenAIChatImage[] {
  // outputImages can sit at two depths:
  //   - result.outputImages — foreground/sync tools, where `result` IS the
  //     tool's payload directly.
  //   - result.result.outputImages — async tools (e.g. run_subagent). Their
  //     execute() returns a bare SkillExecutionResult { success, result: {...} }
  //     that lacks tool_call_id/tool_name/execution_time_ms, so
  //     isToolExecutionResultLike returns false and pollAsyncJobToCompletion
  //     wraps the whole SkillExecutionResult under a SECOND `result` envelope
  //     (AIChatQueryLoop.ts). Reading only result.outputImages silently drops
  //     every async tool's images.
  // An empty array must not hide a populated one, and per-item outputImages
  // count even when the aggregate array was dropped.
  const arrays = imageArraysFrom(toolResult?.result, 0);
  const seen = new Set<string>();
  const out: OpenAIChatImage[] = [];
  for (const images of arrays) {
    for (const img of images) {
      if (!img || typeof img !== "object" || Array.isArray(img)) continue;
      if (!isImageDescriptorLike(img)) continue;
      const slim = slimHarvestedImage(img as OpenAIChatImage);
      const key = slim.url ?? slim.b64_json ?? slim.local_path ?? "";
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      out.push(slim);
    }
  }
  return out;
}

/**
 * Protocol URLs that survived in a tool-result string (including an
 * externalized receipt preview). Used when the structured payload no longer
 * carries `outputImages`. Incomplete truncations are ignored.
 */
export function extractGeneratedImageProtocolUrls(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(GENERATED_IMAGE_URL_PATTERN)) {
    const url = match[0];
    if (!COMPLETE_GENERATED_IMAGE_URL.test(url)) continue;
    seen.add(url);
  }
  return [...seen];
}

function imageArraysFrom(value: unknown, depth: number): unknown[][] {
  if (depth > 3 || !value || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  const record = value as Record<string, unknown>;
  const arrays: unknown[][] = [];
  if (Array.isArray(record.outputImages) && record.outputImages.length > 0) {
    arrays.push(record.outputImages);
  }
  if (Array.isArray(record.items)) {
    for (const item of record.items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const images = (item as Record<string, unknown>).outputImages;
      if (Array.isArray(images) && images.length > 0) arrays.push(images);
    }
  }
  arrays.push(...imageArraysFrom(record.result, depth + 1));
  return arrays;
}

function isImageDescriptorLike(value: object): boolean {
  const record = value as Record<string, unknown>;
  return (
    typeof record.url === "string" ||
    typeof record.b64_json === "string" ||
    typeof record.local_path === "string"
  );
}

function slimHarvestedImage(image: OpenAIChatImage): OpenAIChatImage {
  const slim: OpenAIChatImage = { type: "image" };
  if (image.delivery !== undefined) slim.delivery = image.delivery;
  if (image.url !== undefined) slim.url = image.url;
  if (image.local_path !== undefined) slim.local_path = image.local_path;
  if (image.file_name !== undefined) slim.file_name = image.file_name;
  if (image.mime_type !== undefined) slim.mime_type = image.mime_type;
  if (image.width !== undefined) slim.width = image.width;
  if (image.height !== undefined) slim.height = image.height;
  const hasProtocolUrl =
    typeof image.url === "string" &&
    image.url.startsWith(GENERATED_IMAGE_PROTOCOL_PREFIX);
  if (!hasProtocolUrl && typeof image.b64_json === "string") {
    slim.b64_json = image.b64_json;
  }
  if (
    typeof image.original_url === "string" &&
    !image.original_url.startsWith("data:")
  ) {
    slim.original_url = image.original_url;
  }
  return slim;
}
