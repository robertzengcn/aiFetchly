import { SkillRegistry } from "@/config/skillsRegistry";
import { describeBuiltInToolForSchedule } from "@/service/ScheduledAiToolPolicy";
import type { SchedulableAiToolSummary } from "@/entityTypes/aiMessageTaskTypes";
import {
  isEscalationTool,
  isSinkTool,
  isUntrustedSourceTool,
} from "@/config/untrustedToolPolicy";

/**
 * Returns built-in tools annotated with schedulability metadata
 * for the AI message task creation UI. Each summary also carries the
 * untrusted-content-safety taxonomy flags (UCS-15).
 */
export function listSchedulableBuiltInTools(): SchedulableAiToolSummary[] {
  const builtIns = SkillRegistry.listBuiltInSkillDefinitions();
  return builtIns.map((skill) => {
    const summary = describeBuiltInToolForSchedule(skill);
    return {
      ...summary,
      isUntrustedSource: isUntrustedSourceTool(skill.name),
      isSink: isSinkTool(skill.name),
      isEscalation: isEscalationTool(skill.name),
    };
  });
}
