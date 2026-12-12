import { describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { ToolResultStorageService } from "@/service/toolResult/ToolResultStorageService";
import { ToolResultRetrievalService } from "@/service/toolResult/ToolResultRetrievalService";
import type { RetrievalTarget } from "@/service/toolResult/ToolResultRetrievalService";

async function makeTarget(
  viewerOnly: boolean
): Promise<{ service: ToolResultRetrievalService; target: RetrievalTarget; root: string }> {
  const root = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), "uc-vieweronly-")
  );
  const storage = new ToolResultStorageService({ root });
  const stored = await storage.captureText({
    outputId: "out_uc_viewer",
    profileId: "default",
    outputEpoch: "ep1",
    text: "secret raw page markdown",
    sourceCompleteness: "complete",
  });
  const service = new ToolResultRetrievalService(storage);
  const target: RetrievalTarget = {
    outputId: "out_uc_viewer",
    revision: 1,
    storageKey: stored.storageKey,
    format: "text",
    capturedBytes: stored.capturedBytes,
    sourceCompleteness: "complete",
    viewerOnly,
  };
  return { service, target, root };
}

describe("ToolResultRetrievalService viewer-only quarantine (UCS-08)", () => {
  it("refuses model_tool reads of viewerOnly raw pages", async () => {
    const { service, target } = await makeTarget(true);
    const outcome = await service.read({
      target,
      caller: "model_tool",
      maxTokens: 1000,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("viewer_only_restricted");
    }
  });

  it("refuses model_tool searches of viewerOnly raw pages", async () => {
    const { service, target } = await makeTarget(true);
    const outcome = await service.search({
      target,
      query: "secret",
      caller: "model_tool",
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("viewer_only_restricted");
    }
  });

  it("allows renderer_ui reads of viewerOnly raw pages", async () => {
    const { service, target } = await makeTarget(true);
    const outcome = await service.read({
      target,
      caller: "renderer_ui",
      maxBytes: 4096,
    });
    expect(outcome.ok).toBe(true);
  });

  it("leaves non-viewerOnly targets unrestricted for both callers", async () => {
    const { service, target } = await makeTarget(false);
    const modelRead = await service.read({
      target,
      caller: "model_tool",
      maxTokens: 1000,
    });
    expect(modelRead.ok).toBe(true);
    const uiRead = await service.read({
      target,
      caller: "renderer_ui",
      maxBytes: 4096,
    });
    expect(uiRead.ok).toBe(true);
  });
});
