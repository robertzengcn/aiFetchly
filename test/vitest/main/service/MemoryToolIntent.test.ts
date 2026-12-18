import { describe, expect, it } from "vitest";
import {
  messageRequestsMemorySave,
  selectForcedMemorySaveTool,
} from "@/entityTypes/memoryToolIntent";

const REMEMBER =
  "please remember that record those article to a file, don't publish duplicate article, and please continue";

describe("memory save intent", () => {
  it("treats an explicit remember request as a required memory save", () => {
    expect(messageRequestsMemorySave(REMEMBER)).toBe(true);
    expect(
      selectForcedMemorySaveTool({
        message: REMEMBER,
        exposedToolNames: ["save_workspace_memory", "save_user_memory"],
        workspaceMemoryAvailable: true,
        alreadySaved: false,
      })
    ).toBe("save_workspace_memory");
  });

  it("uses personal memory when the chat has no workspace folder", () => {
    expect(
      selectForcedMemorySaveTool({
        message: REMEMBER,
        exposedToolNames: ["save_workspace_memory", "save_user_memory"],
        workspaceMemoryAvailable: false,
        alreadySaved: false,
      })
    ).toBe("save_user_memory");
  });

  it("does not force a save for a recall question or a file export", () => {
    expect(messageRequestsMemorySave("what do you remember about articles")).toBe(
      false
    );
    expect(
      messageRequestsMemorySave("record those articles to a csv file")
    ).toBe(false);
    expect(
      selectForcedMemorySaveTool({
        message: "what do you remember about articles",
        exposedToolNames: ["save_workspace_memory"],
        workspaceMemoryAvailable: true,
        alreadySaved: false,
      })
    ).toBeNull();
  });

  it("stops forcing after the memory has been saved", () => {
    expect(
      selectForcedMemorySaveTool({
        message: REMEMBER,
        exposedToolNames: ["save_workspace_memory"],
        workspaceMemoryAvailable: true,
        alreadySaved: true,
      })
    ).toBeNull();
  });
});
