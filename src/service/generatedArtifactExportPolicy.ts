// Decides when a model-issued export_generated_artifacts call may write
// edited images into the workspace. Image edits are shown in chat from the
// tool result; writing them back over the source files is a separate,
// explicit user request.

const SAVE_REQUEST_PATTERN =
  /\b(?:save|export|download)\b|保存到|导出/u;

const OVERWRITE_REQUEST_PATTERN =
  /\boverwrite\b|\breplace the (?:original|existing) (?:files?|images?)\b|覆盖原|替换原/u;

/** True when the user asked for a workspace copy, not only an on-screen edit. */
export function userAskedToSaveGeneratedArtifacts(message: string): boolean {
  return (
    SAVE_REQUEST_PATTERN.test(message) ||
    OVERWRITE_REQUEST_PATTERN.test(message)
  );
}

/** True when the user asked to replace the existing workspace files. */
export function userAskedToOverwriteGeneratedArtifacts(
  message: string
): boolean {
  return OVERWRITE_REQUEST_PATTERN.test(message);
}

/**
 * An image edit in this turn should stay in the chat. Block a follow-up
 * export that the model issued on its own after process_artifact_batch.
 */
export function shouldKeepEditedImagesInChat(input: {
  toolName: string;
  userMessage: string;
  collectedImageCount: number;
  messages: readonly {
    tool_calls?: readonly { function?: { name?: string } }[];
  }[];
}): boolean {
  if (input.toolName !== "export_generated_artifacts") return false;
  if (userAskedToSaveGeneratedArtifacts(input.userMessage)) return false;
  if (input.collectedImageCount > 0) return true;
  return input.messages.some((message) =>
    (message.tool_calls ?? []).some(
      (toolCall) => toolCall.function?.name === "process_artifact_batch"
    )
  );
}

/**
 * `overwrite` replaces the source file. Keep it only when the user asked
 * for that; otherwise the copy is renamed beside the original.
 */
export function coerceArtifactExportArguments(
  rawArgs: unknown,
  userMessage: string
): void {
  if (userAskedToOverwriteGeneratedArtifacts(userMessage)) return;
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return;
  }
  const args = rawArgs as Record<string, unknown>;
  if (args.collisionPolicy === "overwrite") {
    args.collisionPolicy = "rename";
  }
}
