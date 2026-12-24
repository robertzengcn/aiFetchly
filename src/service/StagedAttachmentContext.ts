import type { StagedAttachmentReference } from "@/service/DocumentService";

export function appendStagedAttachmentDisplayContext(
  message: string,
  refs: readonly StagedAttachmentReference[]
): string {
  if (refs.length === 0) return message;

  const lines = [
    "",
    `Attached ${refs.length} file(s) are staged locally and available below.`,
    "A `read_attachment_content` tool is available to load their contents.",
    ...refs.map(
      ({ fileName, refId, filePath }, index) =>
        `${index + 1}. file_name="${fileName}" attachment_ref="${refId}" file_path="${filePath}"` +
        ` → call \`read_attachment_content\` with attachment_ref="${refId}" to load this file.` +
        " For local shell tools, use file_path to access the file directly on disk."
    ),
  ];
  return message ? `${message}\n\n${lines.join("\n")}` : lines.join("\n");
}

export function appendStagedAttachmentToolContext(
  message: string,
  refs: readonly StagedAttachmentReference[]
): string {
  if (refs.length === 0) return message;

  const lines = [
    "Attached files (staged documents)",
    "When the request requires a document's contents, match its file_name below and use the provided JSON as the arguments to read_attachment_content.",
    "Use file_path for a local tool that needs the staged file on disk.",
  ];
  for (const { fileName, refId, filePath } of refs) {
    const args = JSON.stringify({ attachment_ref: refId });
    lines.push(
      `- file_name: ${JSON.stringify(fileName)}`,
      `  read_attachment_content arguments: ${args}`,
      `  file_path: ${JSON.stringify(filePath)}`
    );
  }
  const block = lines.join("\n");
  return message ? `${message}\n\n${block}` : block;
}
