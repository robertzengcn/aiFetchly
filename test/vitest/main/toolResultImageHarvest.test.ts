import { describe, it, expect } from "vitest";
import {
  extractGeneratedImageProtocolUrls,
  extractToolResultImages,
} from "@/service/toolResultImageHarvest";
import type { OpenAIChatImage } from "@/api/aiChatApi";

const img = (path: string): OpenAIChatImage => ({
  type: "image",
  delivery: "local_file",
  local_path: path,
  url: `aifetchly-generated-image://local/u/c/m/${path}`,
  mime_type: "image/png",
});

describe("extractToolResultImages", () => {
  it("returns images from a well-formed outputImages array", () => {
    const out = extractToolResultImages({
      result: { outputImages: [img("/b1.png"), img("/b2.png")] },
    });
    expect(out.map((i) => i.local_path)).toEqual(["/b1.png", "/b2.png"]);
  });

  it("returns empty for missing or non-array outputImages", () => {
    expect(extractToolResultImages({ result: {} })).toEqual([]);
    expect(extractToolResultImages({ result: { outputImages: "no" } })).toEqual(
      []
    );
    expect(extractToolResultImages({ result: { outputImages: null } })).toEqual(
      []
    );
    expect(extractToolResultImages({})).toEqual([]);
  });

  it("skips non-object entries (null/string/number)", () => {
    const out = extractToolResultImages({
      result: { outputImages: [img("/b1.png"), null, "x", 5] },
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.local_path).toBe("/b1.png");
  });

  it("finds images nested under result.result.outputImages (async-tool envelope)", () => {
    // run_subagent is async; pollAsyncJobToCompletion wraps its bare
    // SkillExecutionResult under a second `result` envelope, so production
    // toolResults carry outputImages at result.result.outputImages — NOT
    // result.outputImages. This test locks that shape in.
    const out = extractToolResultImages({
      result: {
        success: true,
        result: {
          agentTaskId: "agt-1",
          outputImages: [img("/b1.png"), img("/b2.png")],
        },
      },
    });
    expect(out.map((i) => i.local_path)).toEqual(["/b1.png", "/b2.png"]);
  });

  it("rejects garbage objects that lack url/b64_json/local_path", () => {
    const out = extractToolResultImages({
      result: {
        outputImages: [
          img("/b1.png"),
          { type: "image" }, // no locator string -> rejected
          { foo: "bar", baz: 42 },
          [1, 2, 3], // array passes typeof object but has no locators
        ],
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.local_path).toBe("/b1.png");
  });

  it("skips an empty outputImages array and reads per-item images", () => {
    const out = extractToolResultImages({
      result: {
        outputImages: [],
        items: [
          { outputImages: [img("/b1.png")] },
          { outputImages: [img("/b2.png")] },
        ],
      },
    });
    expect(out.map((image) => image.local_path)).toEqual(["/b1.png", "/b2.png"]);
  });

  it("drops data-url bytes from harvested descriptors", () => {
    const protocol =
      "aifetchly-generated-image://local/u/agent-v2-x/agent-assistant-1/image-1.jpg";
    const out = extractToolResultImages({
      result: {
        outputImages: [
          {
            type: "image",
            delivery: "local_file",
            url: protocol,
            local_path: "/Users/me/image-1.jpg",
            original_url: `data:image/jpeg;base64,${"A".repeat(2000)}`,
            b64_json: "AAAA",
            file_name: "image-1.jpg",
          },
        ],
      },
    });
    expect(out).toEqual([
      {
        type: "image",
        delivery: "local_file",
        url: protocol,
        local_path: "/Users/me/image-1.jpg",
        file_name: "image-1.jpg",
      },
    ]);
    expect(JSON.stringify(out)).not.toContain("data:image/");
  });

  it("reads complete protocol URLs out of a truncated receipt preview", () => {
    const complete =
      "aifetchly-generated-image://local/u/agent-v2-x/agent-assistant-1/image-1.jpg";
    const text =
      `{"preview":"${complete}","original_url":"data:image/jpeg;base64,AAAA` +
      `… [preview truncated]`;
    expect(extractGeneratedImageProtocolUrls(text)).toEqual([complete]);
    expect(
      extractGeneratedImageProtocolUrls(
        "aifetchly-generated-image://local/u/agent-v2-x/image-1"
      )
    ).toEqual([]);
  });
});
