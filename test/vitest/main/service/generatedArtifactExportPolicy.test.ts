import { describe, expect, it } from "vitest";
import {
  coerceArtifactExportArguments,
  shouldKeepEditedImagesInChat,
  userAskedToOverwriteGeneratedArtifacts,
  userAskedToSaveGeneratedArtifacts,
} from "@/service/generatedArtifactExportPolicy";

describe("generated artifact export policy", () => {
  it("treats an edit request as chat-only", () => {
    const message = "please update the image background color to white";
    expect(userAskedToSaveGeneratedArtifacts(message)).toBe(false);
    expect(userAskedToOverwriteGeneratedArtifacts(message)).toBe(false);
    expect(
      shouldKeepEditedImagesInChat({
        toolName: "export_generated_artifacts",
        userMessage: message,
        collectedImageCount: 2,
        messages: [],
      })
    ).toBe(true);
  });

  it("allows a save and still refuses an unrequested overwrite", () => {
    const message = "save a copy of the edited images into the workspace";
    expect(userAskedToSaveGeneratedArtifacts(message)).toBe(true);
    expect(
      shouldKeepEditedImagesInChat({
        toolName: "export_generated_artifacts",
        userMessage: message,
        collectedImageCount: 2,
        messages: [],
      })
    ).toBe(false);
    const args: Record<string, unknown> = { collisionPolicy: "overwrite" };
    coerceArtifactExportArguments(args, message);
    expect(args.collisionPolicy).toBe("rename");
  });

  it("keeps overwrite when the user asked to replace the original files", () => {
    const message = "overwrite the original images with the white background";
    const args: Record<string, unknown> = { collisionPolicy: "overwrite" };
    coerceArtifactExportArguments(args, message);
    expect(args.collisionPolicy).toBe("overwrite");
  });

  it("does not block an export when this turn did not edit images", () => {
    expect(
      shouldKeepEditedImagesInChat({
        toolName: "export_generated_artifacts",
        userMessage: "export the last picture",
        collectedImageCount: 0,
        messages: [],
      })
    ).toBe(false);
  });
});
