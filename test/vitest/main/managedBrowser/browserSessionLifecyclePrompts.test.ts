import { describe, expect, it, vi } from "vitest";
import { SkillRegistry } from "@/config/skillsRegistry";
import { buildBuiltInToolCapabilitiesSection } from "@/service/BuiltInToolCapabilitiesPromptSection";
import { AgentDefinitionRegistry } from "@/service/AgentDefinitionRegistry";
import {
  getBatchConfirmWaitRegistry,
  runBrowserTasks,
} from "@/service/agentTools/runBrowserTasksTool";
import { AgentTaskControlService } from "@/service/browserAgents/AgentTaskControlService";

describe("managed browser session lifecycle guidance", () => {
  it("does not tell the model to unconditionally ALWAYS close after interacting with a site", (): void => {
    const startSkill = SkillRegistry.getSkill("browser_start_session");
    const stopSkill = SkillRegistry.getSkill("browser_stop_session");
    const handoffSkill = SkillRegistry.getSkill("browser_request_handoff");

    expect(startSkill).not.toBeNull();
    expect(stopSkill).not.toBeNull();
    expect(handoffSkill).not.toBeNull();

    expect(startSkill!.description).not.toMatch(/ALWAYS call browser_stop_session/i);
    expect(startSkill!.description).toMatch(/handoff|blocked|incomplete/i);

    expect(stopSkill!.description).not.toMatch(/ALWAYS call this as soon as/i);
    expect(stopSkill!.description).toMatch(/incomplete|blocked|handoff|completely/i);

    expect(handoffSkill!.description).toMatch(/Do NOT call browser_stop_session/i);
  });

  it("includes incomplete/blocked keep-open guidance in BuiltInToolCapabilitiesPromptSection", (): void => {
    const section = buildBuiltInToolCapabilitiesSection({
      managedBrowser: true,
      runner: true,
      signIn: true,
      proxy: true,
    });
    expect(section).toMatch(/incomplete|blocked/i);
    expect(section).toContain("browser_stop_session");
  });

  it("tells agent-browser-operator and runBrowserTasks not to close blocked or needs_user sessions", async (): Promise<void> => {
    const operator = AgentDefinitionRegistry.getById("agent-browser-operator");
    expect(operator).not.toBeNull();
    expect(operator!.systemPrompt).not.toMatch(
      /^Stop your session at the end unless keep_open was requested\./m
    );
    expect(operator!.systemPrompt).toMatch(/needs_user|blocked|completed/i);

    const capturedPrompts: string[] = [];
    const runtime = {
      runSync: vi.fn(async (input: { prompt: string }) => {
        capturedPrompts.push(input.prompt);
        return {
          status: "completed",
          output: {
            status: "completed",
            summary: "ok",
            extracted: [],
            final_url: null,
            evidence: [],
          },
        };
      }),
    };
    getBatchConfirmWaitRegistry().setSink((request) => {
      const entry = getBatchConfirmWaitRegistry().consume({
        requestId: request.requestId,
        conversationId: request.conversationId,
      });
      entry?.resolve({ confirmed: true, cancelled: false });
    });
    try {
      await runBrowserTasks(
        [{ goal: "Check prompt wording" }],
        1,
        "conv-prompt-check",
        new AbortController().signal,
        {
          control: new AgentTaskControlService(),
          runAgent: () => runtime as never,
        }
      );
    } finally {
      getBatchConfirmWaitRegistry().setSink(null);
    }
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]).toMatch(/needs_user|incomplete|blocked/i);
    expect(capturedPrompts[0]).toMatch(/completed/i);
  });
});
