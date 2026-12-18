"use strict";
import { describe, test, expect, vi } from "vitest";

// Same transitive mock set as knowledgeLibraryAiToolPermissions.test.ts —
// importing SkillRegistry pulls in tool services whose modules touch electron
// or heavy singletons at import time.
vi.mock("electron", () => ({
  app: { getPath: vi.fn().mockReturnValue("/tmp/test-appdata") },
}));
vi.mock("@/service/VectorStoreService", () => ({
  VectorStoreService: vi.fn().mockImplementation(function () {
    return { initialize: vi.fn().mockResolvedValue(undefined) };
  }),
}));
vi.mock("@/modules/ConfigurationService", () => ({
  ConfigurationServiceImpl: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock("@/service/DocumentService", () => ({
  DocumentService: vi.fn().mockImplementation(function () {
    return { getDocuments: vi.fn().mockResolvedValue([]) };
  }),
}));
vi.mock("@/service/ChunkingService", () => ({
  ChunkingService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock("@/api/ragConfigApi", () => ({
  RagConfigApi: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock("@/modules/SystemSettingModule", () => ({
  SystemSettingModule: vi.fn().mockImplementation(function () {
    return { getDefaultEmbeddingModel: vi.fn().mockResolvedValue(null) };
  }),
}));
vi.mock("@/modules/SystemSettingGroupModule", () => ({
  SystemSettingGroupModule: vi.fn().mockImplementation(function () {
    return { getOrCreateEmbeddingGroup: vi.fn().mockResolvedValue({}) };
  }),
}));

import { SkillRegistry } from "@/config/skillsRegistry";

describe("durable user-memory tool registration", () => {
  test("all three memory tools are registered as confirmation-free built-ins", () => {
    for (const name of [
      "save_user_memory",
      "list_user_memories",
      "delete_user_memory",
      "save_workspace_memory",
      "list_workspace_memories",
      "delete_workspace_memory",
    ]) {
      const skill = SkillRegistry.getSkill(name);
      expect(skill, name).not.toBeNull();
      expect(skill!.permissionCategory).toBe("pure");
      expect(skill!.requiresConfirmation).toBe(false);
      expect(skill!.source).toBe("built-in");
      expect(skill!.tier).toBe("main");
    }
  });

  test("all three tools appear in getAllToolFunctions()", async () => {
    const tools = await SkillRegistry.getAllToolFunctions();
    const names = tools.map((t) => t.name);
    expect(names).toContain("save_user_memory");
    expect(names).toContain("list_user_memories");
    expect(names).toContain("delete_user_memory");
    expect(names).toContain("save_workspace_memory");
    expect(names).toContain("list_workspace_memories");
    expect(names).toContain("delete_workspace_memory");
  });

  test("save tool requires title and content and exposes the dedupe knobs", () => {
    const skill = SkillRegistry.getSkill("save_user_memory");
    const params = skill!.parameters as Record<string, unknown>;
    const properties = params.properties as Record<string, unknown>;
    expect(properties.title).toBeDefined();
    expect(properties.content).toBeDefined();
    expect(properties.memory_id).toBeDefined();
    expect(properties.update_if_same_title).toBeDefined();
    expect((params.required as string[]).sort()).toEqual(["content", "title"]);
  });

  test("delete tool archives (never a hard delete contract)", () => {
    const skill = SkillRegistry.getSkill("delete_user_memory");
    expect(skill!.description).toContain("Archive");
    const params = skill!.parameters as Record<string, unknown>;
    expect((params.required as string[])).toEqual(["memory_id"]);
  });
});
