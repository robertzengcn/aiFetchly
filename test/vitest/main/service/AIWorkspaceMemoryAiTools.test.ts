import { describe, expect, it, vi } from "vitest";
import { AIWorkspaceMemoryAiTools } from "@/service/AIWorkspaceMemoryAiTools";
import { WORKSPACE_MEMORY_NO_WORKSPACE_MESSAGE } from "@/service/AIWorkspaceMemoryService";
import type { WorkspaceMemoryToolGateway } from "@/service/AIWorkspaceMemoryAiTools";
import type { AIWorkspaceMemoryView } from "@/entityTypes/aiWorkspaceMemoryTypes";
import type { SkillExecutionContext } from "@/entityTypes/skillTypes";

function view(overrides: Partial<AIWorkspaceMemoryView> = {}): AIWorkspaceMemoryView {
  return {
    id: 1,
    memoryId: "wmem-1",
    workspaceKey: "ws_trusted",
    workspaceRoot: "/trusted/repo",
    type: "workflow",
    title: "Article publishing rules",
    content: "Record published articles to a file.",
    status: "active",
    confidence: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function gateway(): WorkspaceMemoryToolGateway {
  return {
    list: vi.fn().mockResolvedValue([]),
    getMemory: vi.fn().mockResolvedValue(null),
    createChatMemory: vi.fn().mockImplementation(
      async (input: {
        title: string;
        content: string;
        type: AIWorkspaceMemoryView["type"];
      }) =>
        view({
          title: input.title,
          content: input.content,
          type: input.type,
        })
    ),
    update: vi.fn().mockImplementation(
      async (input: {
        memoryId: string;
        title: string;
        content: string;
        type?: AIWorkspaceMemoryView["type"];
      }) =>
        view({
          memoryId: input.memoryId,
          title: input.title,
          content: input.content,
          type: input.type ?? "workflow",
        })
    ),
    archive: vi.fn().mockResolvedValue(undefined),
  };
}

const context = { conversationId: "conv-1" } as SkillExecutionContext;

describe("AIWorkspaceMemoryAiTools", () => {
  it("creates a folder memory and tells the model to continue other work", async () => {
    const fake = gateway();
    const tools = new AIWorkspaceMemoryAiTools({ gateway: fake });

    const result = await tools.saveMemory(
      {
        title: "Article publishing rules",
        content: "Record published articles to a file. Never publish duplicates.",
      },
      context
    );

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.action).toBe("created");
    expect(result.folderMemory).toBe(true);
    expect(result.instruction).toMatch(/continue/i);
    expect(fake.createChatMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        title: "Article publishing rules",
        type: "workflow",
      })
    );
  });

  it("updates an existing memory when the title matches", async () => {
    const fake = gateway();
    vi.mocked(fake.list).mockResolvedValue([view()]);
    const tools = new AIWorkspaceMemoryAiTools({ gateway: fake });

    const result = await tools.saveMemory(
      {
        title: "article publishing rules",
        content: "Also skip drafts that were already published.",
      },
      context
    );

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.action).toBe("updated");
    expect(result.matchedExistingByTitle).toBe(true);
    expect(fake.createChatMemory).not.toHaveBeenCalled();
    expect(fake.update).toHaveBeenCalledWith(
      expect.objectContaining({ memoryId: "wmem-1" })
    );
  });

  it("returns NOT_FOUND when the id does not exist", async () => {
    const tools = new AIWorkspaceMemoryAiTools({ gateway: gateway() });
    const result = await tools.saveMemory(
      {
        memory_id: "missing",
        title: "Article publishing rules",
        content: "Record published articles to a file.",
      },
      context
    );
    expect(result).toMatchObject({ success: false, code: "NOT_FOUND" });
  });

  it("rejects an empty title", async () => {
    const tools = new AIWorkspaceMemoryAiTools({ gateway: gateway() });
    const result = await tools.saveMemory(
      { title: "   ", content: "A rule." },
      context
    );
    expect(result).toMatchObject({ success: false, code: "INVALID_INPUT" });
  });

  it("truncates a list page and reports that more rows exist", async () => {
    const fake = gateway();
    vi.mocked(fake.list).mockResolvedValue([
      view({ memoryId: "a" }),
      view({ memoryId: "b", title: "Second" }),
    ]);
    const tools = new AIWorkspaceMemoryAiTools({ gateway: fake });
    const result = await tools.listMemories({ limit: 1 }, context);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.returned).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.memories[0]?.memoryId).toBe("a");
  });

  it("archives a memory instead of deleting the row", async () => {
    const fake = gateway();
    vi.mocked(fake.getMemory).mockResolvedValue(view());
    const tools = new AIWorkspaceMemoryAiTools({ gateway: fake });
    const result = await tools.deleteMemory({ memory_id: "wmem-1" }, context);
    expect(result).toMatchObject({
      success: true,
      action: "archived",
      memoryId: "wmem-1",
    });
    expect(fake.archive).toHaveBeenCalledWith("conv-1", "wmem-1");
  });

  it("tells the model to use personal memory when no workspace is bound", async () => {
    const fake = gateway();
    vi.mocked(fake.list).mockRejectedValue(
      new Error(WORKSPACE_MEMORY_NO_WORKSPACE_MESSAGE)
    );
    const tools = new AIWorkspaceMemoryAiTools({ gateway: fake });
    const result = await tools.saveMemory(
      {
        title: "Article publishing rules",
        content: "Record published articles to a file.",
      },
      context
    );
    expect(result).toMatchObject({ success: false, code: "NO_WORKSPACE" });
    if (result.success) return;
    expect(result.error).toMatch(/save_user_memory/);
  });
});
