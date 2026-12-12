import { describe, expect, it } from "vitest";
import {
  createAiMessageTaskSchema,
  updateAiMessageTaskSchema,
} from "@/entityTypes/aiMessageTaskAiToolTypes";
import {
  createScheduleSchema,
  updateScheduleSchema,
} from "@/entityTypes/scheduleAiToolTypes";

const VALID_CREATE_TASK = {
  name: "Hourly lead check",
  message: "check new leads",
};

const VALID_UPDATE_TASK = {
  task_id: 1,
  message: "updated prompt",
};

const VALID_CREATE_SCHEDULE = {
  name: "Loop",
  task_type: "ai_message" as const,
  task_id: 1,
  cron_expression: "0 9 * * *",
};

const VALID_UPDATE_SCHEDULE = {
  schedule_id: 1,
  is_active: true,
};

describe("UCS-16 AI-tool schema boundary (strict, no opt-in fields)", () => {
  it("createAiMessageTaskSchema accepts valid args", () => {
    expect(createAiMessageTaskSchema.safeParse(VALID_CREATE_TASK).success).toBe(true);
  });

  it("createAiMessageTaskSchema rejects an AI attempt to set the opt-in", () => {
    const result = createAiMessageTaskSchema.safeParse({
      ...VALID_CREATE_TASK,
      untrusted_sink_opt_in: { confirmedPhrase: "ALLOW", sinkTools: ["send_email_reply"] },
    });
    expect(result.success).toBe(false);
  });

  it("createAiMessageTaskSchema rejects the renderer field name too", () => {
    const result = createAiMessageTaskSchema.safeParse({
      ...VALID_CREATE_TASK,
      untrustedSinkOptIn: { confirmedPhrase: "ALLOW", sinkTools: [] },
    });
    expect(result.success).toBe(false);
  });

  it("updateAiMessageTaskSchema accepts valid args", () => {
    expect(updateAiMessageTaskSchema.safeParse(VALID_UPDATE_TASK).success).toBe(true);
  });

  it("updateAiMessageTaskSchema rejects opt-in fields", () => {
    for (const key of ["untrusted_sink_opt_in", "untrustedSinkOptIn"]) {
      const result = updateAiMessageTaskSchema.safeParse({
        ...VALID_UPDATE_TASK,
        [key]: { confirmedPhrase: "ALLOW", sinkTools: ["file_write"] },
      });
      expect(result.success).toBe(false);
    }
  });

  it("createScheduleSchema accepts valid args and rejects opt-in fields", () => {
    expect(createScheduleSchema.safeParse(VALID_CREATE_SCHEDULE).success).toBe(true);
    const result = createScheduleSchema.safeParse({
      ...VALID_CREATE_SCHEDULE,
      untrusted_sink_opt_in: { confirmedPhrase: "ALLOW", sinkTools: [] },
    });
    expect(result.success).toBe(false);
  });

  it("updateScheduleSchema accepts valid args and rejects opt-in fields", () => {
    expect(updateScheduleSchema.safeParse(VALID_UPDATE_SCHEDULE).success).toBe(true);
    const result = updateScheduleSchema.safeParse({
      ...VALID_UPDATE_SCHEDULE,
      untrustedSinkOptIn: { confirmedPhrase: "ALLOW", sinkTools: [] },
    });
    expect(result.success).toBe(false);
  });

  it("updateAiMessageTaskSchema rejects unrelated unknown fields", () => {
    const result = updateAiMessageTaskSchema.safeParse({
      ...VALID_UPDATE_TASK,
      sneaky_extra: true,
    });
    expect(result.success).toBe(false);
  });
});
