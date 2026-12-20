import { beforeEach, describe, expect, it, vi } from "vitest";

const windowInvokeMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/utils/apirequest", () => ({
  windowInvoke: windowInvokeMock,
}));

import { setWorkspace } from "@/views/api/workspace";
import { AI_WORKSPACE_SET } from "@/config/channellist";
import type { WorkspaceRecord } from "@/entityTypes/workspaceTypes";

/**
 * Sidebar project actions TODO-01: the renderer API is the ONE place that
 * shapes the AI_WORKSPACE_SET wire payload, and the main-process Zod schema
 * accepts `label` only as a string or an omitted field. The sidebar passes
 * `group.displayName || null` (null for an unnamed folder) and
 * WorkspaceRequiredCard omits the label entirely, so every nullish/empty
 * variant must leave the payload WITHOUT a `label` key — otherwise `+` on an
 * unnamed project is rejected before any binding is attempted.
 */
const RECORD: WorkspaceRecord = {
  id: 3,
  conversationId: "v2-1",
  rootPath: "/tmp/project",
  label: null,
  approvalState: "pending",
  workspaceKey: "ws_a",
  createdAt: "2026-12-09T00:00:00.000Z",
  approvedAt: null,
  revokedAt: null,
};

beforeEach(() => {
  windowInvokeMock.mockReset();
  windowInvokeMock.mockResolvedValue(RECORD);
});

describe("setWorkspace — AI_WORKSPACE_SET payload contract", () => {
  it.each([
    ["omitted", undefined],
    ["null", null],
    ["empty", ""],
  ])("drops a %s label so the strict IPC schema accepts the binding", async (_name, label) => {
    await setWorkspace({
      conversationId: "v2-1",
      rootPath: "/tmp/project",
      ...(label === undefined ? {} : { label: label as string | null }),
    });

    expect(windowInvokeMock).toHaveBeenCalledTimes(1);
    expect(windowInvokeMock.mock.calls[0][0]).toBe(AI_WORKSPACE_SET);
    expect(windowInvokeMock.mock.calls[0][1]).toStrictEqual({
      conversationId: "v2-1",
      rootPath: "/tmp/project",
    });
    expect("label" in (windowInvokeMock.mock.calls[0][1] as object)).toBe(false);
  });

  it("forwards an explicit label unchanged", async () => {
    await setWorkspace({
      conversationId: "v2-1",
      rootPath: "/tmp/project",
      label: "Client Site",
    });

    expect(windowInvokeMock.mock.calls[0][1]).toStrictEqual({
      conversationId: "v2-1",
      rootPath: "/tmp/project",
      label: "Client Site",
    });
  });

  it("returns the binding record untouched", async () => {
    await expect(
      setWorkspace({ conversationId: "v2-1", rootPath: "/tmp/project" })
    ).resolves.toEqual(RECORD);
  });
});
