import { describe, expect, it } from "vitest";

import { SkillRegistry } from "@/config/skillsRegistry";

/**
 * Registry-level contract for the managed-browser tools (design §15/§17):
 * all ten tools registered, automation permission category, confirmation
 * flags per risk, and async routing for long action programs.
 */

const MANAGED_BROWSER_TOOLS = [
  "browser_start_session",
  "browser_get_status",
  "browser_observe",
  "browser_navigate",
  "browser_run_actions",
  "browser_screenshot",
  "browser_request_handoff",
  "browser_stop_session",
  "browser_clear_cache",
  "browser_evaluate_script",
] as const;

function getTool(name: string) {
  const tool = SkillRegistry.getSkill
    ? SkillRegistry.getSkill(name)
    : (SkillRegistry as unknown as { tools?: Map<string, unknown> }).tools?.get(
        name
      );
  return tool as
    | {
        name: string;
        requiresConfirmation: boolean;
        permissionCategory: string;
        resolveTimeoutClass?: (args: Record<string, unknown>) => string;
        resolveAsync?: (args: Record<string, unknown>) => boolean;
        execute: (args: Record<string, unknown>, context: unknown) => Promise<{
          success: boolean;
          result: Record<string, unknown>;
        }>;
      }
    | undefined;
}

describe("managed-browser tool registration", () => {
  it("registers the browser tools with the automation permission category (E04: no model resume)", () => {
    for (const name of MANAGED_BROWSER_TOOLS) {
      const tool = getTool(name);
      expect(tool, name).toBeDefined();
      expect(tool?.permissionCategory, name).toBe("automation");
    }
  });

  it("E04/C-FR-03: resume is NOT a model tool", () => {
    expect(getTool("browser_resume_after_handoff") ?? null).toBeNull();
  });

  it("requires confirmation for session start, action programs, and cache clears", () => {
    expect(getTool("browser_start_session")?.requiresConfirmation).toBe(true);
    expect(getTool("browser_run_actions")?.requiresConfirmation).toBe(true);
    expect(getTool("browser_clear_cache")?.requiresConfirmation).toBe(true);
    for (const name of [
      "browser_get_status",
      "browser_observe",
      "browser_navigate",
      "browser_screenshot",
      "browser_request_handoff",
      "browser_stop_session",
    ]) {
      expect(getTool(name)?.requiresConfirmation, name).toBe(false);
    }
  });

  it("routes long action programs to the async job path", () => {
    const tool = getTool("browser_run_actions");
    expect(tool?.resolveTimeoutClass).toBeDefined();
    const actions = (n: number): { actions: unknown[] } => ({
      actions: Array.from({ length: n }, () => ({ type: "scroll" })),
    });
    expect(tool?.resolveTimeoutClass?.({ program: actions(7) })).toBe("browser");
    expect(tool?.resolveTimeoutClass?.({ program: actions(8) })).toBe("async");
    expect(tool?.resolveAsync?.({ program: actions(8) })).toBe(true);
    expect(tool?.resolveAsync?.({ program: actions(3) })).toBe(false);
    expect(tool?.resolveTimeoutClass?.(actions(8))).toBe("async");
    expect(tool?.resolveAsync?.(actions(8))).toBe(true);
  });

  it("executors surface the safe ai_disabled code when AI is off", async () => {
    // The wrapper catches ManagedBrowserAiToolError and flattens it into
    // { success:false, result:{ error } } — the loop never sees a throw.
    const tool = getTool("browser_get_status");
    // The service singleton's default gate reads the real Token; in the test
    // environment the store is absent, so isAiEnabled fails closed.
    const outcome = await tool?.execute(
      { session_id: "mb_test000000001" },
      { conversationId: "conv-1", toolCallId: "call-1" }
    );
    expect(outcome?.success).toBe(false);
    expect(outcome?.result.error).toBe("ai_disabled");
  });
});


it("advertises account-free browser startup to the model", () => {
  const tool = SkillRegistry.getSkill("browser_start_session");
  expect(tool?.parameters.required).toEqual(["purpose"]);
  expect(tool?.description).toContain("omit account_id");
  expect(tool?.description).toContain("ANY website");
  expect(tool?.description).toContain("Never refuse browser use");
});

it("advertises browser_run_actions program action schema and pageRevision fallback", () => {
  const tool = SkillRegistry.getSkill("browser_run_actions");
  expect(tool).toBeDefined();
  const params = tool?.parameters as {
    required?: string[];
    properties?: {
      page_revision?: { description?: string };
      intent?: { type?: string; description?: string };
      program?: {
        description?: string;
        required?: string[];
        properties?: {
          actions?: {
            type?: string;
            items?: {
              required?: string[];
              properties?: Record<string, { enum?: string[]; description?: string }>;
            };
          };
          intent?: { type?: string };
        };
      };
    };
  };
  expect(params.required).toEqual(["session_id", "page_revision", "program"]);
  expect(params.properties?.intent?.type).toBe("string");
  const program = params.properties?.program;
  expect(program?.required).toEqual(["actions"]);
  const actionProps = program?.properties?.actions?.items?.properties;
  expect(actionProps?.type?.enum).toEqual(
    expect.arrayContaining([
      "navigate",
      "click",
      "fill",
      "select",
      "press_key",
      "scroll",
      "wait_for",
      "extract",
      "hover",
      "clear",
      "go_back",
      "go_forward",
      "reload",
      "screenshot",
      "stop",
      "request_handoff",
      "if",
      "repeat",
    ])
  );
  expect(actionProps?.ref).toBeDefined();
  expect(actionProps?.pageRevision).toBeDefined();
  expect(actionProps?.value).toBeDefined();
  expect(actionProps?.values).toBeDefined();
  expect(actionProps?.timeoutMs).toBeDefined();
  expect(actionProps?.maxIterations).toBeDefined();
  expect(tool?.description).toContain("page_revision");
  expect(actionProps?.pageRevision?.description).toContain("page_revision");
});
