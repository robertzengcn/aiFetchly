import { describe, expect, it, vi } from "vitest";
import { SkillExecutor } from "@/service/SkillExecutor";
import { ToolExecutor } from "@/service/ToolExecutor";

const resolveWorkspace = vi.hoisted(() => vi.fn());
vi.mock("@/service/ConversationFilesystemContextService", () => ({
  getDefaultFilesystemContextService: (): { resolve: typeof resolveWorkspace } => ({ resolve: resolveWorkspace }),
}));
vi.mock("@/service/ToolExecutor", () => ({
  ToolExecutor: { execute: vi.fn() },
}));
vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(): string { return ""; }
  },
}));

const context = { conversationId: "conv-files", toolCallId: "call-files" };

describe("workspace before file permission", () => {
  it.each(["file_edit", "file_write", "export_generated_artifacts"])(
    "requests a workspace before prompting for %s",
    async (name): Promise<void> => {
      resolveWorkspace.mockResolvedValueOnce({
        ok: false, code: "WORKSPACE_NOT_APPROVED", message: "No workspace",
      });
      const result = await SkillExecutor.execute(name, { path: "notes.txt" }, context);
      expect(resolveWorkspace).toHaveBeenCalledWith(context.conversationId);
      expect(result.success).toBe(false);
      expect(result.result.error_code).toBe("WORKSPACE_NOT_APPROVED");
      expect(result.result.needsPermissionPrompt).toBeUndefined();
      expect(ToolExecutor.execute).not.toHaveBeenCalled();
    }
  );

  it("still requires write permission once a folder is approved", async (): Promise<void> => {
    resolveWorkspace.mockResolvedValueOnce({ ok: true });
    const result = await SkillExecutor.execute("file_write", { path: "notes.txt" }, context);
    expect(result.result.needsPermissionPrompt).toBe(true);
    expect(ToolExecutor.execute).not.toHaveBeenCalled();
  });
});
