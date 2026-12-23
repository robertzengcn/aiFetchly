import { describe, expect, it } from "vitest";
import {
  deleteProjectRequestSchema,
  openProjectFolderRequestSchema,
} from "@/schemas/ipc/aiChatWorkspace";

describe("openProjectFolderRequestSchema (design §3.3)", () => {
  it("accepts a workspace key only", () => {
    expect(
      openProjectFolderRequestSchema.safeParse({ workspaceKey: "ws_abc123" })
        .success
    ).toBe(true);
  });

  it("rejects a raw path travelling from the renderer (strict object)", () => {
    const result = openProjectFolderRequestSchema.safeParse({
      workspaceKey: "ws_abc123",
      rootPath: "/etc",
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty, oversized, missing and path-shaped keys", () => {
    for (const bad of ["", "/tmp/project", "a".repeat(256), "ws ../x"]) {
      expect(
        openProjectFolderRequestSchema.safeParse({ workspaceKey: bad }).success
      ).toBe(false);
    }
    expect(openProjectFolderRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe("deleteProjectRequestSchema (design §3.3)", () => {
  it("requires an explicit confirm: true", () => {
    expect(
      deleteProjectRequestSchema.safeParse({ workspaceKey: "ws_a", confirm: true, expectedConversationIds: [] })
        .success
    ).toBe(true);
    for (const bad of [false, "true", 1, undefined]) {
      expect(
        deleteProjectRequestSchema.safeParse({
          workspaceKey: "ws_a",
          confirm: bad,
        }).success
      ).toBe(false);
    }
  });

  it("requires the confirmed membership and accepts projects with over 5,000 chats", () => {
    const payload = { workspaceKey: "ws_a", confirm: true };
    expect(deleteProjectRequestSchema.safeParse(payload).success).toBe(false);
    expect(deleteProjectRequestSchema.safeParse({
      ...payload, expectedConversationIds: Array.from({ length: 5_001 }, (_, i) => `v2-${i}`),
    }).success).toBe(true);
  });

  it("rejects unknown fields such as a disk-delete flag", () => {
    expect(
      deleteProjectRequestSchema.safeParse({
        workspaceKey: "ws_a",
        confirm: true,
        alsoDeleteFiles: true,
      }).success
    ).toBe(false);
  });
});
