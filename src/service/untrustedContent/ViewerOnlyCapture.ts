/**
 * Viewer-only raw page capture (UCS-08). Saves the hygiene-processed page
 * markdown through the standard claim → capture → commit → publish protocol
 * with viewer_only=true, so the user can open it in the tool-result viewer
 * while model retrieval tools refuse it.
 */
import { ToolResultModule } from "@/modules/ToolResultModule";
import { ToolResultStorageService } from "@/service/toolResult/ToolResultStorageService";
import { getToolResultStorageRoot } from "@/service/toolResult/toolResultRoot";
import { toolResultIntegrityGate } from "@/service/toolResult/ToolResultIntegrityGate";
import type { StoredArtifact } from "@/service/toolResult/ToolResultStorageService";

const DEFAULT_PROFILE_ID = "default";

export interface ViewerCaptureInput {
  readonly conversationId: string;
  readonly text: string;
  readonly toolName: string;
  readonly toolCallId: string;
  readonly turnId?: string;
}

export interface ViewerCaptureResult {
  readonly outputId: string;
}

/**
 * Captures `text` as a viewer-only artifact and returns its output id, or
 * null when capture is disabled/refused (never throws into the tool flow).
 */
export async function captureViewerOnlyRaw(
  input: ViewerCaptureInput
): Promise<ViewerCaptureResult | null> {
  if (!input.conversationId || input.text.length === 0) {
    return null;
  }
  try {
    const module = new ToolResultModule();
    const outputEpoch = await module.currentEpoch(
      DEFAULT_PROFILE_ID,
      input.conversationId
    );
    const claim = await module.claimOutput({
      profileId: DEFAULT_PROFILE_ID,
      conversationId: input.conversationId,
      outputEpoch,
      executionId: `viewer-${input.toolCallId}`,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      streamKey: "viewer",
      format: "text",
      mediaType: "text/markdown",
      sourceCompleteness: "complete",
      viewerOnly: true,
      expectedBytes: Buffer.byteLength(input.text, "utf8"),
    });
    if (claim.kind !== "claimed") {
      return null;
    }
    const storage = new ToolResultStorageService({
      root: getToolResultStorageRoot(),
    });
    let stored: StoredArtifact;
    try {
      stored = await storage.captureText({
        outputId: claim.outputId,
        profileId: DEFAULT_PROFILE_ID,
        outputEpoch,
        text: input.text,
        sourceCompleteness: "complete",
      });
    } catch (error: unknown) {
      const code =
        (error as { code?: string }).code ?? "OUTPUT_WRITE_FAILED";
      await module.markOutputFailed(
        claim.outputId,
        code as Parameters<ToolResultModule["markOutputFailed"]>[1]
      );
      return null;
    }
    const committed = await module.commitOutput({
      outputId: claim.outputId,
      leaseFence: claim.leaseFence,
      storageKey: stored.storageKey,
      capturedBytes: stored.capturedBytes,
      originalBytes: stored.originalBytes,
      sha256: stored.sha256,
      preservation: stored.preservation,
      sourceCompleteness: "complete",
      receiptJson: "{}",
    });
    if (!committed) {
      return null;
    }
    await module.markReceiptPublished(claim.outputId);
    return { outputId: claim.outputId };
  } catch {
    // Viewer capture must never fail the tool flow.
    return null;
  }
}
