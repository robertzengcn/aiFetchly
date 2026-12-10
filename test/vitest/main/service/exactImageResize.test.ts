import { describe, expect, it } from "vitest";
import type { DecodedImage, ImageCodec } from "@/service/AIImageNormalizer";
import {
  geometryResizeTarget,
  resizeImageBytes,
} from "@/service/exactImageResize";

const LOGGED_INSTRUCTION =
  "Resize this image to exactly 90x90 pixels. Keep the subject and red background unchanged, maintaining the full composition scaled down to the new dimensions.";

class FixedCodec implements ImageCodec {
  decode(buffer: Buffer): DecodedImage {
    const decoded: DecodedImage = {
      width: 320,
      height: 180,
      hasAlpha: buffer[0] === 1,
      resize(width: number, height: number): DecodedImage {
        return {
          width,
          height,
          hasAlpha: decoded.hasAlpha,
          resize: decoded.resize,
          toPng: () => Buffer.from(`png:${width}x${height}`),
          toJpeg: () => Buffer.from(`jpg:${width}x${height}`),
        };
      },
      toPng: () => Buffer.from("png:source"),
      toJpeg: () => Buffer.from("jpg:source"),
    };
    return decoded;
  }
}

describe("geometryResizeTarget", () => {
  it("reads the resize instruction the chat model sent", () => {
    expect(geometryResizeTarget(LOGGED_INSTRUCTION)).toEqual({
      width: 90,
      height: 90,
    });
  });

  it("reads a starred size from the user phrasing", () => {
    expect(geometryResizeTarget("please update image size to 90*90")).toEqual({
      width: 90,
      height: 90,
    });
  });

  it("leaves a background change on the generative path", () => {
    expect(
      geometryResizeTarget("resize to 90x90 and make the background white")
    ).toBeNull();
  });

  it("rejects a side outside the local resample limit", () => {
    expect(() => geometryResizeTarget("resize to 20000x20000")).toThrow(
      /8192/
    );
  });
});

describe("resizeImageBytes", () => {
  it("returns the measured pixel size from the codec", () => {
    const resized = resizeImageBytes(
      Buffer.from([0, 1, 2]),
      "image/jpeg",
      { width: 90, height: 90 },
      new FixedCodec()
    );

    expect(resized.width).toBe(90);
    expect(resized.height).toBe(90);
    expect(resized.mimeType).toBe("image/jpeg");
    expect(resized.buffer.toString()).toBe("jpg:90x90");
  });
});
